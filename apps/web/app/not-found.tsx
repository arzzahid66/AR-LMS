import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { getT } from "@/lib/i18n";

export default function NotFound() {
  const t = getT();
  return (
    <div className="mx-auto max-w-md p-6">
      <h1 className="text-lg font-semibold">{t("app.notFoundTitle")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("app.notFoundBody")}</p>
      <Link href="/" className={buttonVariants({ className: "mt-4" })}>
        {t("app.goHome")}
      </Link>
    </div>
  );
}
