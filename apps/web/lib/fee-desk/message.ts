import "server-only";
import { getT } from "@/lib/i18n";
import { feeErrorKey } from "@/lib/fee-desk/errors";
import type { SResult } from "@/lib/school/api";
import { writeProblemKey } from "@/lib/school/write";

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

/** For a write: with no answer we cannot say it did not happen. */
export function writeMessage(r: Exclude<SResult<unknown>, { kind: "ok" }>): string {
  return r.kind === "unavailable" ? getT()(writeProblemKey(r, "fd.err.noAnswer")) : feeMessage(r);
}
