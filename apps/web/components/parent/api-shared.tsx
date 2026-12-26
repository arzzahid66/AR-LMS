import Link from "next/link";
import { LinkPending } from "@/components/parent/link-pending";
import { LoadProblem } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { getChildren, parentUser, type Child } from "@/lib/parent/data";
import { pickChild } from "@/lib/parent/views";
import { cn } from "@/lib/utils";

export const childName = (c: Child) => [c.first_name, c.last_name].filter(Boolean).join(" ");

/** The signed-in parent's children and the one asked for; `stop` is what to show when there is none. */
export async function loadChild(path: string, id: string | undefined) {
  await parentUser(path);
  const result = await getChildren();
  if (result.kind === "forbidden") return { stop: null }; // the layout says why
  if (result.kind !== "ok") return { stop: <LoadProblem result={result} /> };
  const child = pickChild(result.data, id);
  if (!child) {
    const t = getT();
    return {
      stop: (
        <Card>
          <CardTitle>{t("parent.noChildTitle")}</CardTitle>
          <CardDescription>{t("parent.noChildBody")}</CardDescription>
        </Card>
      ),
    };
  }
  return { child, items: result.data };
}

/** Links, so the chosen child stays in the address: nothing is kept in the browser. */
export function ChildSwitch({ items, current, path }: { items: Child[]; current: string; path: string }) {
  if (items.length < 2) return null;
  return (
    <nav aria-label={getT()("parent.chooseChild")} className="flex flex-wrap gap-2">
      {items.map((c) => (
        <Link
          key={c.id}
          href={`${path}?child=${c.id}`}
          aria-current={c.id === current ? "true" : undefined}
          className={cn(
            "relative flex min-h-11 items-center rounded-xl border px-4 py-2 text-sm font-semibold",
            c.id === current ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
          )}
        >
          <bdi>{childName(c)}</bdi>
          <LinkPending />
        </Link>
      ))}
    </nav>
  );
}

/** One part of a page that failed to load; the rest of the page stays. */
export function PartFailed() {
  return (
    <p role="alert" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
      {getT()("pp.partFailed")}
    </p>
  );
}
