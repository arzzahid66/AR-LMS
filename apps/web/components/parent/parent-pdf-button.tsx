"use client";

import { PdfDownload } from "@/components/fee-desk/pdf-button";
import { getT } from "@/lib/i18n";
import { challanPdfHref, parentPdfErrorKey } from "@/lib/parent/views";

export function ParentPdfButton({ child, challan }: { child: string; challan: string }) {
  const t = getT();
  return (
    <PdfDownload
      href={challanPdfHref(child, challan)}
      label={t("pdf.challan")}
      variant="default"
      waitText={t("pp.pdf.wait")}
      retryLabel={t("pp.pdf.retry")}
      errorText={(status) => t(parentPdfErrorKey(status))}
      slowText={t("pp.pdf.slow")}
    />
  );
}
