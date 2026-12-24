// Fee report filters. Dates are plain "YYYY-MM-DD" strings in the school's time zone ("today" comes from
// the API), so no local clock is involved. Whole paisa only.
import { z } from "zod";

/** Same limit as the API. */
export const MAX_DAYS = 366;

export const REPORTS = ["collection", "month", "fee-list"] as const;
export type ReportKey = (typeof REPORTS)[number];

const day = z.iso.date();
const monthSchema = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/);

const utc = (date: string) => Date.parse(`${date}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export type Range = { ok: true; from: string; to: string } | { ok: false; error: "date" | "order" | "long"; from: string; to: string };

/** An empty box means today. */
export function readRange(from: string | undefined, to: string | undefined, today: string): Range {
  const range = { from: from || today, to: to || today };
  if (!day.safeParse(range.from).success || !day.safeParse(range.to).success) return { ok: false, error: "date", ...range };
  const days = (utc(range.to) - utc(range.from)) / 86_400_000 + 1;
  if (days < 1) return { ok: false, error: "order", ...range };
  if (days > MAX_DAYS) return { ok: false, error: "long", ...range };
  return { ok: true, ...range };
}

export function quickRanges(today: string) {
  const first = `${today.slice(0, 7)}-01`;
  const lastEnd = iso(utc(first) - 86_400_000);
  return [
    { key: "today", from: today, to: today },
    { key: "thisMonth", from: first, to: today },
    { key: "lastMonth", from: `${lastEnd.slice(0, 7)}-01`, to: lastEnd },
  ] as const;
}

export const readMonth = (value: string | undefined, fallback: string) => (monthSchema.safeParse(value).success ? value! : fallback);

export const readPage = (value: string | undefined) => Math.min(Math.max(Math.trunc(Number(value)) || 1, 1), 10000);

/** Whole percent, rounded down (100 only when everything is in); null when nothing was billed. */
export function collectedPercent(collectedMinor: number, billedMinor: number): number | null {
  if (billedMinor <= 0) return null;
  return Number((BigInt(collectedMinor) * BigInt(100)) / BigInt(billedMinor));
}

/** The query string of the given filters; empty values are left out. */
export function query(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  return q.toString();
}

/** The page of a report (collection is the first tab). */
export const reportPath = (report: ReportKey) => (report === "collection" ? "/admin/fees/reports" : `/admin/fees/reports/${report}`);
