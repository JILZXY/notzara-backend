import { getPeyClientMode, getPeyRealEnv } from "../env";
import { FakePeyClient } from "./fake-pey-client";
import { RealPeyClient } from "./real-pey-client";
import type { PeyClient } from "./types";

export * from "./money";
export * from "./types";
export * from "./webhooks";
export { FakePeyClient } from "./fake-pey-client";
export { RealPeyClient } from "./real-pey-client";

export function getPeyClient(): PeyClient {
  if (getPeyClientMode() === "real") {
    const realEnv = getPeyRealEnv();
    return new RealPeyClient({
      baseUrl: realEnv.PEY_API_BASE_URL,
      apiKey: realEnv.PEY_API_KEY,
      timeoutMs: realEnv.PEY_TIMEOUT_MS,
    });
  }
  return new FakePeyClient();
}
