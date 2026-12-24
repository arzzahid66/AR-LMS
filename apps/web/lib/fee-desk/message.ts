import "server-only";
import { getT } from "@/lib/i18n";
import { feeErrorKey } from "@/lib/fee-desk/errors";
import type { SResult } from "@/lib/school/api";

/** The API's refusal as a sentence a person can read. */
export function feeMessage(r: Exclude<SResult<unknown>, { kind: "ok" }>): string {
  const t = getT();
  if (r.kind === "unavailable") return t("sch.err.unavailable");
  if (r.kind === "not_found") return t("sch.err.notFound");
  const key = feeErrorKey(r.detail);
  if (key) return t(key);
  if (r.kind === "forbidden") return t("sch.err.forbidden");
  return r.detail ? t("sch.err.rejected", { detail: r.detail }) : t("sch.err.generic");
}
