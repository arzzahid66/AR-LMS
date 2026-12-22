// Shared display formatters (money is in lib/money.ts). Fixed time zone so server and browser render
// the same text (no hydration mismatch). Planned: the school's own `tenants.timezone`.

const count = new Intl.NumberFormat("en-PK");
const dateTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi" });
const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Asia/Karachi" });

export const formatCount = (n: number) => count.format(n);
export const formatDateTime = (iso: string) => dateTime.format(new Date(iso));
export const formatDate = (isoDate: string) => date.format(new Date(`${isoDate}T00:00:00+05:00`));
const month = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "Asia/Karachi" });
/** "2026-12" -> "December 2026" */
export const formatMonth = (period: string) => month.format(new Date(`${period}-15T12:00:00+05:00`));
