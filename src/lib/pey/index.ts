import { getPeyRealEnv } from "../env";
import { RealPeyClient } from "./real-pey-client";
import type { PeyClient } from "./types";

export * from "./money";
export * from "./phone";
export * from "./types";
export * from "./verification";
export * from "./webhooks";
export { RealPeyClient } from "./real-pey-client";

export function getPeyClient(): PeyClient {
  const realEnv = getPeyRealEnv();
  return new RealPeyClient({
    baseUrl: realEnv.PEY_API_BASE_URL,
    apiKey: realEnv.PEY_API_KEY,
    timeoutMs: realEnv.PEY_TIMEOUT_MS,
    bankAccountId: realEnv.PEY_BANK_ACCOUNT_ID,
  });
}
