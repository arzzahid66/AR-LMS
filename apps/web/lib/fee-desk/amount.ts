// Typed rupees <-> whole paisa for the real fee screens. String and integer math only, never floats.
import { parseRupees } from "@/lib/money";

export type AmountError = "empty" | "digits" | "negative" | "decimals" | "invalid" | "zero";
export type Amount = { ok: true; minor: number } | { ok: false; error: AmountError };

// Plain digits, or comma groups in thousands (1,500,000) or lakhs (15,00,000).
const SHAPE = /^(\d+|\d{1,3}(,\d{3})+|\d{1,2}(,\d{2})*,\d{3})(\.\d{1,2})?$/;

export function readAmount(text: string, { allowZero = false } = {}): Amount {
  const clean = text.trim();
  const fail = (error: AmountError): Amount => ({ ok: false, error });
  if (clean === "") return fail("empty");
  if (/(?![0-9])\p{Nd}|[٫٬]/u.test(clean)) return fail("digits"); // Urdu / Arabic digits and separators
  if (clean.startsWith("-") || clean.startsWith("−")) return fail("negative");
  if (/^[\d,]*\.\d{3,}$/.test(clean)) return fail("decimals");
  const minor = SHAPE.test(clean) ? parseRupees(clean) : null; // null also above Rs 999,999,999.99
  if (minor === null) return fail("invalid");
  if (minor === 0 && !allowZero) return fail("zero");
  return { ok: true, minor };
}

/** Paisa as text for an input box: 150000 -> "1500", 150050 -> "1500.50". */
export function amountInput(minor: number): string {
  const paisa = minor % 100;
  const rupees = (minor - paisa) / 100;
  return paisa === 0 ? String(rupees) : `${rupees}.${String(paisa).padStart(2, "0")}`;
}
