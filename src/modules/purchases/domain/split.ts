export function splitAmountEqually(totalCentavos: bigint, partsCount: number): bigint[] {
  if (!Number.isInteger(partsCount) || partsCount < 1) {
    throw new Error("partsCount must be a positive integer");
  }
  if (totalCentavos < BigInt(partsCount)) {
    throw new Error("totalCentavos must be at least partsCount so every part is >= 1 centavo");
  }

  const divisor = BigInt(partsCount);
  const baseShare = totalCentavos / divisor;
  const remainder = totalCentavos % divisor;

  const shares: bigint[] = [];
  for (let i = 0; i < partsCount; i += 1) {
    if (i === partsCount - 1) {
      shares.push(baseShare + remainder);
    } else {
      shares.push(baseShare);
    }
  }
  return shares;
}
