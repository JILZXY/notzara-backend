import { centavosToPeyAmountNumber, peyPesosToCentavos } from "./money";
import { normalizeMxPhoneNumber } from "./phone";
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
  bankAccountId?: string;
  fetchImpl?: typeof fetch;
}

interface PeyTransactionItem {
  id: string;
  status: string;
  amountCentavos: number | null;
  payableType: string | null;
  payableId: string | null;
  paidAt: Date | null;
  metadata: Record<string, unknown> | null;
}

interface PeyTransactionPage {
  items: PeyTransactionItem[];
  nextToken: string | null;
  requestId: string | null;
}

const PUSH_DEFAULT_EXPIRATION_SECONDS = 360;
const RECONCILE_MAX_PAGES = 3;
const TRANSACTION_PAGE_CACHE_MS = 15_000;

function readHeaderRequestId(response: Response): string | null {
  return (
    response.headers.get("x-request-id") ??
    response.headers.get("request-id") ??
    response.headers.get("x-pey-request-id") ??
    null
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function unixSecondsToDate(value: unknown): Date | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  const milliseconds = value > 1_000_000_000_000 ? value : value * 1000;
  const parsed = new Date(milliseconds);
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

function readProviderError(body: Record<string, unknown>): { code: string | null; requestId: string | null } {
  const nested = asRecord(body.error);
  const code =
    readString(nested?.type) ??
    readString(body.code) ??
    (typeof body.error === "string" ? readString(body.error) : null);
  return { code, requestId: readString(nested?.requestId) };
}

function readTransactionItem(raw: unknown): PeyTransactionItem | null {
  const record = asRecord(raw);
  const id = readString(record?.id);
  const status = readString(record?.status);
  if (!record || !id || !status) {
    return null;
  }

  let amountCentavos: number | null = null;
  if (typeof record.amount === "number" || typeof record.amount === "string") {
    try {
      amountCentavos = peyPesosToCentavos(record.amount);
    } catch {
      amountCentavos = null;
    }
  }

  return {
    id,
    status,
    amountCentavos,
    payableType: readString(record.payableType),
    payableId: readString(record.payableId),
    paidAt: unixSecondsToDate(record.datePaid),
    metadata: asRecord(record.metadata),
  };
}

function readPaymentRequestId(metadata: Record<string, unknown> | null): string | null {
  const external = asRecord(metadata?.externalMetadata);
  return readString(external?.paymentRequestId) ?? readString(metadata?.paymentRequestId);
}

export class RealPeyClient implements PeyClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly bankAccountId: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly transactionPageCache = new Map<string, { storedAt: number; page: PeyTransactionPage }>();

  constructor(config: RealPeyClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs;
    this.bankAccountId = config.bankAccountId?.trim() || undefined;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private bankAccountField(): { bankAccountId?: string } {
    return this.bankAccountId ? { bankAccountId: this.bankAccountId } : {};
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

      const headerRequestId = readHeaderRequestId(response);
      const rawText = await response.text();

      let parsedBody: Record<string, unknown> = {};
      if (rawText.trim().length > 0) {
        try {
          parsedBody = asRecord(JSON.parse(rawText) as unknown) ?? {};
        } catch {
          parsedBody = {};
        }
      }

      const providerError = readProviderError(parsedBody);
      const requestId = headerRequestId ?? providerError.requestId;

      if (response.status === 408 || response.status === 504) {
        throw new PeyTimeoutError(`Pey upstream timed out with HTTP ${response.status}`, requestId);
      }

      if (!response.ok) {
        throw new PeyApiError(`Pey API returned HTTP ${response.status}`, {
          statusCode: response.status,
          providerCode: providerError.code,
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
        ...this.bankAccountField(),
        ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
      },
    });

    const peyResourceId = readString(json.id);
    const qrString = typeof json.qrString === "string" ? json.qrString : "";

    if (!peyResourceId || qrString.length === 0) {
      throw new PeyApiError("Pey QR response missing required id or qrString", {
        statusCode: 502,
        providerCode: "INVALID_PEY_RESPONSE",
        requestId,
      });
    }

    return {
      peyResourceId,
      qrString,
      paymentUrl: null,
      expiresAt: null,
      requestId,
    };
  }

  async createPush(input: CreatePeyPushInput): Promise<PeyPushResult> {
    const parsed = createPeyPushInputSchema.parse(input);
    const phoneNumber = normalizeMxPhoneNumber(parsed.phoneE164);
    if (phoneNumber === null) {
      throw new PeyApiError("Payer phone number is not a valid Mexican number", {
        statusCode: 422,
        providerCode: "INVALID_PHONE_NUMBER",
      });
    }

    const startedAt = Date.now();
    const noExpiration = parsed.expirationSeconds === 0;
    const { json, requestId } = await this.requestJson("/codi/pn", {
      method: "POST",
      body: {
        amount: centavosToPeyAmountNumber(parsed.amountCentavos),
        phoneNumber,
        concept: parsed.concept,
        ...(noExpiration ? {} : { expiration: parsed.expirationSeconds }),
        numRef: parsed.numRef,
        ...this.bankAccountField(),
        ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
      },
    });

    const peyResourceId = readString(json.transactionId);
    if (!peyResourceId) {
      throw new PeyApiError("Pey push response missing required transactionId", {
        statusCode: 502,
        providerCode: "INVALID_PEY_RESPONSE",
        requestId,
      });
    }

    return {
      peyResourceId,
      codiId: readString(json.codiId),
      paymentUrl: null,
      expiresAt: noExpiration ? new Date(startedAt + PUSH_DEFAULT_EXPIRATION_SECONDS * 1000) : null,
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

    const { json, requestId } = await this.requestJson(`/transaction/${encodeURIComponent(cleanId)}`, {
      method: "GET",
    });

    const item = readTransactionItem(json);
    if (!item) {
      throw new PeyApiError("Pey transaction response missing required id or status", {
        statusCode: 502,
        providerCode: "INVALID_PEY_RESPONSE",
        requestId,
      });
    }
    if (item.id.toLowerCase() !== cleanId.toLowerCase()) {
      throw new PeyApiError("Pey transaction response id does not match the requested transaction", {
        statusCode: 502,
        providerCode: "TRANSACTION_ID_MISMATCH",
        requestId,
      });
    }

    return {
      peyTransactionId: item.id,
      peyResourceId: item.payableId,
      payableType: item.payableType,
      bankAccountId: null,
      amountCentavos: item.amountCentavos,
      numRef: null,
      status: item.status.toLowerCase(),
      rawStatus: item.status,
      confirmedAt: item.paidAt,
      requestId,
    };
  }

  async verifyTransaction(
    peyTransactionId: string,
    _options?: PeyVerifyTransactionOptions,
  ): Promise<PeyTransactionResult> {
    return this.getTransaction(peyTransactionId);
  }

  private async listApiKeyTransactions(nextToken: string | null): Promise<PeyTransactionPage> {
    const cacheKey = nextToken ?? "";
    const now = Date.now();
    const cached = this.transactionPageCache.get(cacheKey);
    if (cached && now - cached.storedAt < TRANSACTION_PAGE_CACHE_MS) {
      return cached.page;
    }

    const query = nextToken ? `?nextToken=${encodeURIComponent(nextToken)}` : "";
    const { json, requestId } = await this.requestJson(`/transaction/api-key${query}`, { method: "GET" });

    const items: PeyTransactionItem[] = [];
    for (const raw of Array.isArray(json.items) ? json.items : []) {
      const item = readTransactionItem(raw);
      if (item) {
        items.push(item);
      }
    }

    const page: PeyTransactionPage = { items, nextToken: readString(json.nextToken), requestId };
    for (const [key, entry] of this.transactionPageCache) {
      if (now - entry.storedAt >= TRANSACTION_PAGE_CACHE_MS) {
        this.transactionPageCache.delete(key);
      }
    }
    this.transactionPageCache.set(cacheKey, { storedAt: now, page });
    return page;
  }

  async reconcileRequest(input: ReconcilePeyRequestInput): Promise<PeyReconcileResult> {
    try {
      let nextToken: string | null = null;
      for (let pageIndex = 0; pageIndex < RECONCILE_MAX_PAGES; pageIndex += 1) {
        const page: PeyTransactionPage = await this.listApiKeyTransactions(nextToken);
        for (const item of page.items) {
          if (readPaymentRequestId(item.metadata) !== input.paymentRequestId) {
            continue;
          }

          if (item.status.toLowerCase() === "paid" && item.amountCentavos !== null) {
            return {
              state: "found_paid",
              peyResourceId:
                item.payableType === "API_CODI_QR" && item.payableId ? item.payableId : item.id,
              peyTransactionId: item.id,
              amountCentavos: item.amountCentavos,
              numRef: input.numRef,
              bankAccountId: null,
              confirmedAt: item.paidAt,
              requestId: page.requestId,
            };
          }

          if (item.status.toLowerCase() === "pending" && item.payableType === "API_CODI_PN") {
            return {
              state: "found_requested",
              peyResourceId: item.id,
              qrString: null,
              paymentUrl: null,
              expiresAt: null,
              requestId: page.requestId,
            };
          }

          return { state: "unknown", requestId: page.requestId };
        }

        if (!page.nextToken) {
          break;
        }
        nextToken = page.nextToken;
      }
      return { state: "unknown", requestId: null };
    } catch (error) {
      if (
        error instanceof PeyTimeoutError ||
        (error instanceof PeyApiError && (error.statusCode >= 500 || error.statusCode === 429))
      ) {
        return { state: "unknown", requestId: error.requestId };
      }
      throw error;
    }
  }
}
