import { PeyApiError, PeyTimeoutError } from "./types";

export type PeyVerificationFailure = "transient" | "not_found" | "rejected";

export function classifyPeyVerificationError(error: unknown): PeyVerificationFailure {
  if (error instanceof PeyTimeoutError) {
    return "transient";
  }
  if (error instanceof PeyApiError) {
    if (error.statusCode >= 500 || error.statusCode === 429) {
      return "transient";
    }
    if (error.statusCode === 404) {
      return "not_found";
    }
  }
  return "rejected";
}
