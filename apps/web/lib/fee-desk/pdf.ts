// Fee PDFs through our own server. The route asks the API for one of three fixed files; the browser only
// chooses checked ids and a month. No "use client": the route, the buttons and the tests share this.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import type { MessageKey } from "@/messages/en";

export type PdfTarget =
  | { kind: "challan"; challan_id: string }
  | { kind: "class"; class_id: string; period: string; section_id?: string }
  | { kind: "family"; student_id: string };

const PERIOD = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;

/** The file asked for, or null when the kind or any value is not exactly what we expect. */
export function readPdfTarget(kind: string, q: URLSearchParams): PdfTarget | null {
  const id = (name: string) => (UUID_RE.test(q.get(name) ?? "") ? q.get(name)! : null);
  if (kind === "challan") {
    const challan_id = id("id");
    return challan_id ? { kind, challan_id } : null;
  }
  if (kind === "family") {
    const student_id = id("id");
    return student_id ? { kind, student_id } : null;
  }
  if (kind !== "class") return null;
  const class_id = id("class_id");
  const period = q.get("period") ?? "";
  const section_id = id("section_id");
  if (!class_id || !PERIOD.test(period) || (q.get("section_id") && !section_id)) return null;
  return { kind, class_id, period, ...(section_id ? { section_id } : {}) };
}

export function pdfHref(target: PdfTarget): string {
  const q = new URLSearchParams();
  if (target.kind === "class") {
    q.set("class_id", target.class_id);
    q.set("period", target.period);
    if (target.section_id) q.set("section_id", target.section_id);
  } else q.set("id", target.kind === "challan" ? target.challan_id : target.student_id);
  return `/admin/fees/pdf/${target.kind}?${q}`;
}

/** The API's file name when it is a plain one, else our own. */
export function safePdfName(disposition: string | null): string {
  return /filename="([A-Za-z0-9-]{1,100}\.pdf)"/.exec(disposition ?? "")?.[1] ?? "fees.pdf";
}

/** Only statuses the screen can explain are passed on. */
export const pdfStatus = (upstream: number) => ([401, 403, 404, 422, 429, 503].includes(upstream) ? upstream : 502);

export function pdfErrorKey(status: number, kind: PdfTarget["kind"]): MessageKey {
  if (status === 401) return "pdf.err.signedOut";
  if (status === 403) return "sch.err.forbidden";
  if (status === 404) return "pdf.err.none";
  if (status === 422) return kind === "family" ? "pdf.err.family" : "pdf.err.tooMany";
  if (status === 429 || status === 503) return "pdf.err.busy";
  if (status === 504) return "pdf.err.slow";
  return "pdf.err.failed";
}
