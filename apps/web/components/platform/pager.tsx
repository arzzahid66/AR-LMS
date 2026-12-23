import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { getT } from "@/lib/i18n";

/** Previous / next links for an offset-paged list. `href(offset)` builds the page URL (keeps the filters). */
export function Pager({ offset, limit, total, href }: { offset: number; limit: number; total: number; href: (offset: number) => string }) {
  const t = getT();
  if (total <= limit) return null;
  const from = Math.min(offset + 1, total);
  const to = Math.min(offset + limit, total);
  return (
    <nav aria-label={t("platform.pager")} className="flex items-center justify-between gap-2">
      {offset > 0 ? (
        <Link href={href(Math.max(0, offset - limit))} className={buttonVariants({ variant: "outline" })}>
          {t("platform.prev")}
        </Link>
      ) : (
        <span />
      )}
      <p className="text-sm text-muted-foreground">{t("platform.pageOf", { from: String(from), to: String(to), total: String(total) })}</p>
      {offset + limit < total ? (
        <Link href={href(offset + limit)} className={buttonVariants({ variant: "outline" })}>
          {t("platform.next")}
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}
