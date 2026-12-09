import { centavosToPeyAmountNumber, peyPesosToCentavos } from "./money";
import {
  PeyApiError,
  PeyTimeoutError,
  createPeyPushInputSchema,
  createPeyQrInputSchema,
  type CreatePeyPushInput,
  type CreatePeyQrInput,
  type PeyClient,
  type PeyPushResult,
  type PeyQrResult,
  type PeyReconcileResult,
  type PeyTransactionResult,
  type PeyVerifyTransactionOptions,
  type ReconcilePeyRequestInput,
} from "./types";

interface RealPeyClientConfig {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

function readHeaderRequestId(response: Response): string | null {
  return (
    response.headers.get("x-request-id") ??
    response.headers.get("request-id") ??
    response.headers.get("x-pey-request-id") ??
    null
  );
}

function parseOptionalDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isAbortOrTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const err = error as { name?: unknown; code?: unknown; message?: unknown };
  if (err.name === "AbortError" || err.name === "TimeoutError") {
    return true;
  }
  if (err.code === "ETIMEDOUT" || err.code === "UND_ERR_HEADERS_TIMEOUT" || err.code === "UND_ERR_BODY_TIMEOUT") {
    return true;
  }
  return false;
}

export class RealPeyClient implements PeyClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: RealPeyClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private async requestJson(
    path: string,
    init: { method: "GET" | "POST"; body?: Record<string, unknown> },
  ): Promise<{ json: Record<string, unknown>; requestId: string | null }> {
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: "application/json",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });

      const requestId = readHeaderRequestId(response);
      const rawText = await response.text();

      let parsedBody: Record<string, unknown> = {};
      if (rawText.trim().length > 0) {
        try {
          const decoded = JSON.parse(rawText) as unknown;
          if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
            parsedBody = decoded as Record<string, unknown>;
          }
        } catch {
          parsedBody = {};
        }
      }

      if (response.status === 408 || response.status === 504) {
        throw new PeyTimeoutError(`Pey upstream timed out with HTTP ${response.status}`, requestId);
      }

      if (!response.ok) {
        const providerCode =
          typeof parsedBody.code === "string"
            ? parsedBody.code
            : typeof parsedBody.error === "string"
              ? parsedBody.error
              : null;
        throw new PeyApiError(`Pey API returned HTTP ${response.status}`, {
          statusCode: response.status,
          providerCode,
          requestId,
        });
      }

      return { json: parsedBody, requestId };
    } catch (error) {
      if (error instanceof PeyTimeoutError || error instanceof PeyApiError) {
        throw error;
      }
      if (isAbortOrTimeoutError(error)) {
        throw new PeyTimeoutError("Pey HTTP request timed out before confirmation");
      }
      throw new PeyApiError("Pey upstream transport failure", {
        statusCode: 502,
        providerCode: "UPSTREAM_TRANSPORT_ERROR",
      });
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  async createQr(input: CreatePeyQrInput): Promise<PeyQrResult> {
    const parsed = createPeyQrInputSchema.parse(input);
    const { json, requestId } = await this.requestJson("/codi/qr", {
      method: "POST",
      body: {
        amount: centavosToPeyAmountNumber(parsed.amountCentavos),
        concept: parsed.concept,
        expiration: parsed.expirationSeconds,
        numRef: parsed.numRef,
        bankAccountId: parsed.bankAccountId,
        ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
      },
    });

    const data =
      json.data && typeof json.data === "object" && !Array.isArray(json.data)
        ? (json.data as Record<string, unknown>)
        : json;

    const peyResourceId =
      typeof data.id === "string"
        ? data.id
        : typeof data.qrId === "string"
          ? data.qrId
          : typeof data.peyResourceId === "string"
            ? data.peyResourceId
            : "";

    const qrString = typeof data.qrString === "string" ? data.qrString : "";

    if (!peyResourceId || !qrString) {
      throw new PeyApiError("Pey QR response missing required id or qrString", {
        statusCode: 502,
        providerCode: "INVALID_PEY_RESPONSE",
        requestId,
      });
    }

    const paymentUrl = typeof data.paymentUrl === "string" ? data.paymentUrl : null;
    const expiresAt = parseOptionalDate(data.expiresAt ?? data.expirationDate);

    return {
      peyResourceId,
      qrString,
      paymentUrl,
      expiresAt,
      requestId,
    };
  }

  async createPush(input: CreatePeyPushInput): Promise<PeyPushResult> {
    const parsed = createPeyPushInputSchema.parse(input);
    const { json, requestId } = await this.requestJson("/codi/push", {
      method: "POST",
      body: {
        amount: centavosToPeyAmountNumber(parsed.amountCentavos),
        concept: parsed.concept,
        expiration: parsed.expirationSeconds,
        numRef: parsed.numRef,
        bankAccountId: parsed.bankAccountId,
        phoneNumber: parsed.phoneE164,
        ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
      },
    });

    const data =
      json.data && typeof json.data === "object" && !Array.isArray(json.data)
        ? (json.data as Record<string, unknown>)
        : json;

    const peyResourceId =
      typeof data.id === "string"
        ? data.id
        : typeof data.pushId === "string"
          ? data.pushId
          : typeof data.peyResourceId === "string"
            ? data.peyResourceId
            : "";

    if (!peyResourceId) {
      throw new PeyApiError("Pey push response missing required resource id", {
        statusCode: 502,
        providerCode: "INVALID_PEY_RESPONSE",
        requestId,
      });
    }

    const paymentUrl = typeof data.paymentUrl === "string" ? data.paymentUrl : null;
    const expiresAt = parseOptionalDate(data.expiresAt ?? data.expirationDate);

    return {
      peyResourceId,
      paymentUrl,
      expiresAt,
      requestId,
    };
  }

  async getTransaction(peyTransactionId: string): Promise<PeyTransactionResult> {
    const cleanId = peyTransactionId.trim();
    if (!cleanId) {
      throw new PeyApiError("Transaction ID is required", {
        statusCode: 400,
        providerCode: "INVALID_TRANSACTION_ID",
      });
    }

    const { json, requestId } = await this.requestJson(`/transactions/${encodeURIComponent(cleanId)}`, {
      method: "GET",
    });

    const data =
      json.data && typeof json.data === "object" && !Array.isArray(json.data)
        ? (json.data as Record<string, unknown>)
        : json;

    const rawStatus = typeof data.status === "string" ? data.status : "unknown";
    let amountCentavos: number | null = null;
    if (typeof data.amount === "number" || typeof data.amount === "string") {
      try {
        amountCentavos = peyPesosToCentavos(data.amount);
      } catch {
        amountCentavos = null;
      }
    }

    const confirmedAt = parseOptionalDate(data.confirmedAt ?? data.paidAt);

    return {
      peyTransactionId: typeof data.id === "string" ? data.id : cleanId,
      peyResourceId:
        typeof data.qrId === "string"
          ? data.qrId
          : typeof data.peyResourceId === "string"
            ? data.peyResourceId
            : null,
      bankAccountId: typeof data.bankAccountId === "string" ? data.bankAccountId : null,
      amountCentavos,
      numRef: typeof data.numRef === "string" ? data.numRef : null,
      status: rawStatus.toLowerCase(),
      rawStatus,
      confirmedAt,
      requestId,
    };
  }

  async verifyTransaction(
    peyTransactionId: string,
    _options?: PeyVerifyTransactionOptions,
  ): Promise<PeyTransactionResult> {
    return this.getTransaction(peyTransactionId);
  }

  async reconcileRequest(input: ReconcilePeyRequestInput): Promise<PeyReconcileResult> {
    const query = new URLSearchParams({
      numRef: input.numRef,
      bankAccountId: input.bankAccountId,
    });
    try {
      const { json, requestId } = await this.requestJson(`/codi/requests?${query.toString()}`, {
        method: "GET",
      });

      const payload =
        json.data && typeof json.data === "object" && !Array.isArray(json.data)
          ? (json.data as Record<string, unknown>)
          : Array.isArray(json.items) && json.items[0] && typeof json.items[0] === "object"
            ? (json.items[0] as Record<string, unknown>)
            : json;

      const rawStatus = typeof payload.status === "string" ? payload.status.toLowerCase() : "";
      const peyResourceId =
        typeof payload.id === "string"
          ? payload.id
          : typeof payload.qrId === "string"
            ? payload.qrId
            : typeof payload.peyResourceId === "string"
              ? payload.peyResourceId
              : "";

      if (
        (rawStatus === "paid" || rawStatus === "completed" || rawStatus === "settled") &&
        typeof payload.transactionId === "string"
      ) {
        const amountCentavos =
          typeof payload.amount === "number" || typeof payload.amount === "string"
            ? peyPesosToCentavos(payload.amount)
            : input.amountCentavos;
        return {
          state: "found_paid",
          peyResourceId: peyResourceId || input.peyResourceId || `pey_rec_${input.paymentRequestId}`,
          peyTransactionId: payload.transactionId,
          amountCentavos,
          numRef: typeof payload.numRef === "string" ? payload.numRef : input.numRef,
          bankAccountId:
            typeof payload.bankAccountId === "string"
              ? payload.bankAccountId
              : input.bankAccountId,
          confirmedAt: parseOptionalDate(payload.confirmedAt ?? payload.paidAt),
          requestId,
        };
      }

      if (peyResourceId && rawStatus !== "cancelled" && rawStatus !== "not_found") {
        return {
          state: "found_requested",
          peyResourceId,
          qrString: typeof payload.qrString === "string" ? payload.qrString : null,
          paymentUrl: typeof payload.paymentUrl === "string" ? payload.paymentUrl : null,
          expiresAt: parseOptionalDate(payload.expiresAt ?? payload.expirationDate),
          requestId,
        };
      }

      return { state: "not_found", requestId };
    } catch (error) {
      if (error instanceof PeyApiError && error.statusCode === 404) {
        return { state: "not_found", requestId: error.requestId };
      }
      if (error instanceof PeyTimeoutError || (error instanceof PeyApiError && error.statusCode >= 500)) {
        return {
          state: "unknown",
          requestId: error.requestId,
        };
      }
      throw error;
    }
  }
}
