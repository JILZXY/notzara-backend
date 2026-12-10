import { z } from "zod";
import { normalizeMxPhoneNumber } from "./phone";

export const peyExpirationSecondsSchema = z
  .number()
  .int()
  .refine((value) => value === 0 || value >= 360, {
    message: "expirationSeconds must be 0 (no expiration) or >= 360 seconds (e.g. 600)",
  });

export const createPeyQrInputSchema = z.object({
  bankAccountId: z.string().trim().min(1),
  amountCentavos: z.number().int().positive(),
  concept: z.string().trim().min(1).max(40),
  numRef: z.string().regex(/^[0-9]{1,7}$/),
  expirationSeconds: peyExpirationSecondsSchema.default(600),
  metadata: z.record(z.string(), z.string()).optional(),
});

export const createPeyPushInputSchema = createPeyQrInputSchema.extend({
  phoneE164: z.string().refine((value) => normalizeMxPhoneNumber(value) !== null, {
    message: "phone must be a Mexican number of 10 digits (optionally prefixed with +52)",
  }),
});

export type CreatePeyQrInput = z.input<typeof createPeyQrInputSchema>;
export type CreatePeyPushInput = z.input<typeof createPeyPushInputSchema>;

export interface PeyQrResult {
  peyResourceId: string;
  qrString: string;
  paymentUrl: string | null;
  expiresAt: Date | null;
  requestId: string | null;
}

export interface PeyPushResult {
  peyResourceId: string;
  codiId: string | null;
  paymentUrl: string | null;
  expiresAt: Date | null;
  requestId: string | null;
}

export interface PeyTransactionResult {
  peyTransactionId: string;
  peyResourceId: string | null;
  payableType: string | null;
  bankAccountId: string | null;
  amountCentavos: number | null;
  numRef: string | null;
  status: string;
  rawStatus: string;
  confirmedAt: Date | null;
  requestId: string | null;
}

export interface PeyVerifyTransactionOptions {
  source?: "webhook" | "reprocess";
  hint?: {
    peyResourceId?: string | null;
    bankAccountId?: string | null;
    amountCentavos?: number | null;
    numRef?: string | null;
    confirmedAt?: Date | null;
  };
}

export interface ReconcilePeyRequestInput {
  paymentRequestId: string;
  peyResourceId?: string | null;
  bankAccountId: string;
  amountCentavos: number;
  numRef: string;
  concept: string;
  expirationSeconds: number;
}

export type PeyReconcileResult =
  | {
      state: "found_requested";
      peyResourceId: string;
      qrString: string | null;
      paymentUrl: string | null;
      expiresAt: Date | null;
      requestId: string | null;
    }
  | {
      state: "found_paid";
      peyResourceId: string;
      peyTransactionId: string;
      amountCentavos: number;
      numRef: string;
      bankAccountId: string | null;
      confirmedAt: Date | null;
      requestId: string | null;
    }
  | {
      state: "not_found";
      requestId: string | null;
    }
  | {
      state: "unknown";
      requestId: string | null;
    };

export class PeyTimeoutError extends Error {
  readonly requestId: string | null;

  constructor(message = "Pey request timed out; outcome unknown", requestId: string | null = null) {
    super(message);
    this.name = "PeyTimeoutError";
    this.requestId = requestId;
  }
}

export class PeyApiError extends Error {
  readonly statusCode: number;
  readonly providerCode: string | null;
  readonly requestId: string | null;

  constructor(
    message: string,
    options: { statusCode: number; providerCode?: string | null; requestId?: string | null },
  ) {
    super(message);
    this.name = "PeyApiError";
    this.statusCode = options.statusCode;
    this.providerCode = options.providerCode ?? null;
    this.requestId = options.requestId ?? null;
  }
}

export interface PeyClient {
  createQr(input: CreatePeyQrInput): Promise<PeyQrResult>;
  createPush(input: CreatePeyPushInput): Promise<PeyPushResult>;
  getTransaction(peyTransactionId: string): Promise<PeyTransactionResult>;
  verifyTransaction(
    peyTransactionId: string,
    options?: PeyVerifyTransactionOptions,
  ): Promise<PeyTransactionResult>;
  reconcileRequest(input: ReconcilePeyRequestInput): Promise<PeyReconcileResult>;
}
