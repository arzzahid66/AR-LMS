/**
 * Shared money formatter (RULES R4.1): amounts are whole paisa (Rs 1 = 100 paisa).
 * Uses bigint integer math only; never floats.
 * 125000 -> "Rs 1,250", 125050 -> "Rs 1,250.50", -5000 -> "-Rs 50".
 */
export function formatRupees(amountMinor: bigint | number): string {
  if (typeof amountMinor === "number" && !Number.isSafeInteger(amountMinor)) {
    throw new RangeError("amountMinor must be a whole number of paisa");
  }
  const minor = BigInt(amountMinor);
  const negative = minor < BigInt(0);
  const abs = negative ? -minor : minor;
  const rupees = abs / BigInt(100);
  const paisa = abs % BigInt(100);
  const grouped = rupees.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = paisa === BigInt(0) ? "" : `.${paisa.toString().padStart(2, "0")}`;
  return `${negative ? "-" : ""}Rs ${grouped}${fraction}`;
}

/**
 * Parse what a user typed in rupees ("1,250" or "1250.5") into whole paisa, with string math only.
 * Returns null when the text is not a plain amount with at most 2 decimals.
 */
export function parseRupees(text: string): number | null {
  const clean = text.trim().replaceAll(",", "");
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}
