"use client";

import { useEffect, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { pdfErrorKey, pdfHref, safePdfName, type PdfTarget } from "@/lib/fee-desk/pdf";
import { getT } from "@/lib/i18n";

type State = { kind: "idle" } | { kind: "working" } | { kind: "ready"; url: string; name: string } | { kind: "error"; message: string };

type Variant = "default" | "outline";

/** An office fee PDF. */
export function PdfButton({ target, label, variant = "outline" }: { target: PdfTarget; label: string; variant?: Variant }) {
  const t = getT();
  return (
    <PdfDownload
      href={pdfHref(target)}
      label={label}
      variant={variant}
      waitText={t("pdf.wait")}
      errorText={(status) => t(pdfErrorKey(status, target.kind))}
      slowText={t("pdf.err.slow")}
    />
  );
}

/**
 * Download one PDF. It is fetched in the page (no new tab), saved at once, and stays as a "Save" link
 * in case the phone did not save it by itself.
 */
export function PdfDownload({
  href,
  label,
  variant,
  waitText,
  retryLabel,
  errorText,
  slowText,
}: {
  href: string;
  label: string;
  variant: Variant;
  waitText: string;
  /** The button's text after a failure; the label when not given. */
  retryLabel?: string;
  errorText: (status: number) => string;
  slowText: string;
}) {
  const t = getT();
  const [state, setState] = useState<State>({ kind: "idle" });
  const busy = useRef(false); // a second tap before the button is redrawn must not start a second file
  const url = state.kind === "ready" ? state.url : null;
  useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.kind === "idle") return;
    // What the button says is under it: bring it up on a small phone. The disabled button also drops the focus.
    if (document.activeElement === document.body) box.current?.querySelector("button")?.focus({ preventScroll: true });
    box.current?.scrollIntoView({ block: "nearest" });
  }, [state.kind]);

  const run = async () => {
    if (busy.current) return;
    busy.current = true;
    setState({ kind: "working" });
    try {
      const res = await fetch(href, { cache: "no-store", signal: AbortSignal.timeout(150_000) });
      const isPdf = res.headers.get("content-type")?.startsWith("application/pdf");
      if (res.ok && isPdf) {
        const file = { url: URL.createObjectURL(await res.blob()), name: safePdfName(res.headers.get("content-disposition")) };
        const link = document.createElement("a");
        link.href = file.url;
        link.download = file.name;
        link.click();
        setState({ kind: "ready", ...file });
      } else {
        // A page instead of a file means the sign-in ran out.
        setState({ kind: "error", message: errorText(res.ok ? 401 : res.status) });
      }
    } catch (e) {
      setState({ kind: "error", message: e instanceof Error && e.name === "TimeoutError" ? slowText : t("pdf.err.network") });
    } finally {
      busy.current = false;
    }
  };

  const working = state.kind === "working";
  return (
    <div ref={box} className="flex scroll-my-2 flex-col gap-2 print:hidden">
      <Button type="button" variant={variant} disabled={working} aria-busy={working} onClick={run}>
        {working ? <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : null}
        {working ? t("pdf.working") : state.kind === "error" ? (retryLabel ?? label) : label}
      </Button>
      {working ? (
        <p role="status" className="text-sm text-muted-foreground">
          {waitText}
        </p>
      ) : null}
      {state.kind === "ready" ? (
        <>
          <p role="status" className="text-sm text-muted-foreground">
            {t("pdf.ready")}
          </p>
          <a href={state.url} download={state.name} className={buttonVariants({ variant: "outline" })}>
            {t("pdf.save")}
          </a>
        </>
      ) : null}
      {state.kind === "error" ? (
        <p role="alert" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
