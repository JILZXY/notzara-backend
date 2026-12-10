import crypto from "node:crypto";
import { centavosToPeyPesos } from "./money";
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

export class FakePeyClient implements PeyClient {
  async createQr(input: CreatePeyQrInput): Promise<PeyQrResult> {
    const parsed = createPeyQrInputSchema.parse(input);
    const requestId = `fake_req_${crypto.randomUUID().slice(0, 12)}`;

    if (parsed.concept.includes("SIM_TIMEOUT")) {
      throw new PeyTimeoutError("Simulated Pey timeout during CoDi QR creation", requestId);
    }

    if (parsed.concept.includes("SIM_FAIL")) {
      throw new PeyApiError("Simulated Pey validation rejection", {
        statusCode: 422,
        providerCode: "FAKE_REJECTED",
        requestId,
      });
    }

    const peyResourceId = `fake_qr_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const amountPesos = centavosToPeyPesos(parsed.amountCentavos);
    const qrString = JSON.stringify({
      TYP: 20,
      VER: 1,
      RES: peyResourceId,
      AMT: amountPesos,
      REF: parsed.numRef,
      DES: parsed.concept,
      EXP: parsed.expirationSeconds,
    });
    const expiresAt =
      parsed.expirationSeconds === 0
        ? null
        : new Date(Date.now() + parsed.expirationSeconds * 1000);

    return {
      peyResourceId,
      qrString,
      paymentUrl: null,
      expiresAt,
      requestId,
    };
  }

  async createPush(input: CreatePeyPushInput): Promise<PeyPushResult> {
    const parsed = createPeyPushInputSchema.parse(input);
    const requestId = `fake_req_${crypto.randomUUID().slice(0, 12)}`;

    if (parsed.concept.includes("SIM_TIMEOUT")) {
      throw new PeyTimeoutError("Simulated Pey timeout during CoDi push creation", requestId);
    }

    if (parsed.concept.includes("SIM_FAIL")) {
      throw new PeyApiError("Simulated Pey push rejection", {
        statusCode: 422,
        providerCode: "FAKE_REJECTED",
        requestId,
      });
    }

    const peyResourceId = `fake_push_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const expiresAt =
      parsed.expirationSeconds === 0
        ? null
        : new Date(Date.now() + parsed.expirationSeconds * 1000);

    return {
      peyResourceId,
      codiId: null,
      paymentUrl: null,
      expiresAt,
      requestId,
    };
  }

  async getTransaction(peyTransactionId: string): Promise<PeyTransactionResult> {
    return this.verifyTransaction(peyTransactionId);
  }

  async verifyTransaction(
    peyTransactionId: string,
    options?: PeyVerifyTransactionOptions,
  ): Promise<PeyTransactionResult> {
    const requestId = `fake_req_${crypto.randomUUID().slice(0, 12)}`;

    if (peyTransactionId.includes("SIM_PEY_DOWN") || peyTransactionId.includes("SIM_TIMEOUT")) {
      throw new PeyTimeoutError("Simulated Pey verification timeout", requestId);
    }

    if (peyTransactionId.includes("SIM_RETRY_OK") && options?.source === "webhook") {
      throw new PeyTimeoutError("Simulated temporary Pey verification timeout", requestId);
    }

    const hint = options?.hint;
    const status = peyTransactionId.includes("SIM_UNPAID") ? "pending" : "paid";

    let amountCentavos = hint?.amountCentavos ?? null;
    const amountMatch = /SIM_AMOUNT_(\d+)/.exec(peyTransactionId);
    if (amountMatch?.[1]) {
      amountCentavos = Number(amountMatch[1]);
    }

    let bankAccountId = hint?.bankAccountId ?? null;
    const bankMatch = /SIM_BANK_([A-Za-z0-9-]+)/.exec(peyTransactionId);
    if (bankMatch?.[1]) {
      bankAccountId = bankMatch[1];
    }

    let numRef = hint?.numRef ?? null;
    const refMatch = /SIM_REF_([0-9]{1,7})/.exec(peyTransactionId);
    if (refMatch?.[1]) {
      numRef = refMatch[1];
    }

    return {
      peyTransactionId,
      peyResourceId: hint?.peyResourceId ?? null,
      payableType: null,
      bankAccountId,
      amountCentavos,
      numRef,
      status,
      rawStatus: status,
      confirmedAt: hint?.confirmedAt ?? new Date(),
      requestId,
    };
  }

  async reconcileRequest(input: ReconcilePeyRequestInput): Promise<PeyReconcileResult> {
    const requestId = `fake_req_${crypto.randomUUID().slice(0, 12)}`;

    if (input.concept.includes("SIM_RECONCILE_PAID")) {
      const peyResourceId =
        input.peyResourceId ?? `fake_rec_qr_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
      return {
        state: "found_paid",
        peyResourceId,
        peyTransactionId: `fake_rec_tx_${input.paymentRequestId.replace(/-/g, "").slice(0, 12)}`,
        amountCentavos: input.amountCentavos,
        numRef: input.numRef,
        bankAccountId: input.bankAccountId,
        confirmedAt: new Date(),
        requestId,
      };
    }

    if (input.concept.includes("SIM_RECONCILE_FOUND")) {
      const peyResourceId =
        input.peyResourceId ?? `fake_rec_qr_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
      const qrString = JSON.stringify({
        TYP: 20,
        VER: 1,
        RES: peyResourceId,
        AMT: centavosToPeyPesos(input.amountCentavos),
        REF: input.numRef,
        DES: input.concept,
        EXP: input.expirationSeconds,
      });
      return {
        state: "found_requested",
        peyResourceId,
        qrString,
        paymentUrl: null,
        expiresAt:
          input.expirationSeconds === 0
            ? null
            : new Date(Date.now() + input.expirationSeconds * 1000),
        requestId,
      };
    }

    if (input.concept.includes("SIM_RECONCILE_NOT_FOUND")) {
      return { state: "not_found", requestId };
    }

    return { state: "unknown", requestId };
  }
}
