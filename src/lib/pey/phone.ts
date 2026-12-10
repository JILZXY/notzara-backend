const MX_PHONE_PATTERNS = [/^(\d{10})$/, /^\+?52(\d{10})$/, /^\+?521(\d{10})$/];

export function normalizeMxPhoneNumber(value: string): string | null {
  const compact = value.trim().replace(/[\s().-]/g, "");
  for (const pattern of MX_PHONE_PATTERNS) {
    const match = pattern.exec(compact);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}
