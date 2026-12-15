import { getResendEnv } from "@/lib/env";

type SendEmailInput = {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
};

type ResendResponse = { id?: unknown };

export class EmailDeliveryError extends Error {
  constructor(readonly code: "EMAIL_NOT_CONFIGURED" | "EMAIL_PROVIDER_UNAVAILABLE" | "EMAIL_PROVIDER_REJECTED") {
    super(code);
    this.name = "EmailDeliveryError";
  }
}

export async function sendTransactionalEmail(input: SendEmailInput): Promise<{ id: string }> {
  if (!input.to.trim() || !input.subject.trim() || !input.idempotencyKey.trim() || input.idempotencyKey.length > 256) {
    throw new TypeError("Invalid transactional email input");
  }

  let env;
  try {
    env = getResendEnv();
  } catch {
    throw new EmailDeliveryError("EMAIL_NOT_CONFIGURED");
  }

  let response: Response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": input.idempotencyKey,
      },
      body: JSON.stringify({
        from: `${env.RESEND_FROM_NAME} <${env.RESEND_FROM_EMAIL}>`,
        to: [input.to],
        subject: input.subject,
        html: input.html,
        text: input.text,
      }),
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
  } catch {
    throw new EmailDeliveryError("EMAIL_PROVIDER_UNAVAILABLE");
  }

  if (!response.ok) {
    // Do not expose or log Resend's response body; it may contain personal data.
    throw new EmailDeliveryError("EMAIL_PROVIDER_REJECTED");
  }

  let payload: ResendResponse;
  try {
    payload = (await response.json()) as ResendResponse;
  } catch {
    throw new EmailDeliveryError("EMAIL_PROVIDER_REJECTED");
  }

  if (typeof payload.id !== "string" || payload.id.length < 1) {
    throw new EmailDeliveryError("EMAIL_PROVIDER_REJECTED");
  }

  return { id: payload.id };
}
