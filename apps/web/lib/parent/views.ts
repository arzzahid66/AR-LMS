// Parent screens: the pure rules (no Next.js imports). No money is added up here: every figure is the API's.
import type { MessageKey } from "@/messages/en";

const MONTH = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One value of a search param, or undefined (repeated params are ignored). */
export const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
export const monthParam = (v: string | undefined) => (v && MONTH.test(v) ? v : undefined);
export const pageParam = (v: string | undefined) => (v && /^[1-9]\d{0,2}$/.test(v) ? Number(v) : 1);
export const isUuid = (v: string) => UUID.test(v);

/** The child asked for; the first one when none or one that is not in the parent's own list. */
export const pickChild = <T extends { id: string }>(items: readonly T[], id: string | undefined): T | undefined => items.find((c) => c.id === id) ?? items[0];

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

/** Every date of a month, and the empty cells before day 1 (Monday first). */
export function monthGrid(month: string): { lead: number; dates: string[] } {
  const [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    lead: (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7,
    dates: Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`),
  };
}

export const pageCount = (total: number, size: number) => Math.max(1, Math.ceil(total / size));

export const challanPdfHref = (child: string, challan: string) => `/parent/fees/pdf?${new URLSearchParams({ child, challan })}`;

export function parentPdfErrorKey(status: number): MessageKey {
  if (status === 401) return "pdf.err.signedOut";
  if (status === 403) return "pp.pdf.off";
  if (status === 404) return "pp.pdf.gone";
  if (status === 429) return "pp.pdf.running";
  if (status === 503) return "pp.pdf.busy";
  if (status === 504) return "pp.pdf.slow";
  return "pdf.err.failed";
}
