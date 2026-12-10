const PEY_PESOS_REGEX = /^\d+(?:\.\d{1,2})?$/;

function toPositiveCentavosBigInt(centavos: number | bigint): bigint {
  if (typeof centavos === "bigint") {
    if (centavos <= 0n) {
      throw new RangeError("centavos must be a positive integer");
    }
    return centavos;
  }
  if (!Number.isSafeInteger(centavos) || centavos <= 0) {
    throw new RangeError("centavos must be a positive safe integer");
  }
  return BigInt(centavos);
}

/**
 * Converts positive integer centavos into a two-decimal pesos string using exact integer arithmetic.
 * Only the Pey adapter is allowed to format decimal pesos.
 */
export function centavosToPeyPesos(centavos: number | bigint): string {
  const value = toPositiveCentavosBigInt(centavos);
  const pesos = value / 100n;
  const remainder = value % 100n;
  return `${pesos}.${remainder.toString().padStart(2, "0")}`;
}

/**
 * Converts positive integer centavos into a JSON number in pesos (2 decimal places).
 */
export function centavosToPeyAmountNumber(centavos: number | bigint): number {
  const pesosString = centavosToPeyPesos(centavos);
  const parsed = Number(pesosString);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new RangeError("Unable to represent centavos as positive finite number");
  }
  return parsed;
}

/**
 * Parses a decimal pesos string or number returned by Pey into integer centavos without floating-point drift.
 */
export function peyPesosToCentavos(amount: string | number): number {
  const normalized =
    typeof amount === "number"
      ? Number.isFinite(amount) && Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6
        ? amount.toFixed(2)
        : ""
      : amount.trim();

  if (!PEY_PESOS_REGEX.test(normalized)) {
    throw new RangeError("Invalid Pey decimal pesos amount");
  }

  const parts = normalized.split(".");
  const whole = parts[0] ?? "0";
  const frac = (parts[1] ?? "").padEnd(2, "0");
  const centavos = Number(BigInt(whole) * 100n + BigInt(frac));
  if (!Number.isSafeInteger(centavos) || centavos <= 0) {
    throw new RangeError("Pey amount must represent a positive integer count of centavos");
  }
  return centavos;
}
