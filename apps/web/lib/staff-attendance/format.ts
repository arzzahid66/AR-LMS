import type { Translate } from "@/lib/i18n";

/** 75 -> "1 h 15 min"; 5 -> "5 min". */
export function duration(t: Translate, total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h === 0 ? t("sta.min", { m: String(m) }) : t("sta.hourMin", { h: String(h), m: String(m) });
}
