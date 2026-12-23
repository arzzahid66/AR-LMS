import Link from "next/link";
import { PlatformUnavailable } from "@/components/platform/unavailable";
import { StatusBadge } from "@/components/platform/status-badge";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { load } from "@/lib/platform/api";

const STATUSES = ["active", "trial", "suspended"] as const;

/** API-mode overview: school totals by status and the flag stages. */
export async function ApiHome() {
  const t = getT();
  const [all, ...byStatus] = await Promise.all([
    load((c) => c.GET("/platform/v1/schools", { params: { query: { limit: 1 } }, cache: "no-store" })),
    ...STATUSES.map((status) => load((c) => c.GET("/platform/v1/schools", { params: { query: { limit: 1, status } }, cache: "no-store" }))),
  ]);
  const flags = await load((c) => c.GET("/platform/v1/flags", { cache: "no-store" }));
  if (!all || byStatus.some((r) => !r) || !flags) return <PlatformUnavailable />;
  const inPilot = flags.filter((f) => f.stage === "pilot").length;

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold">{t("platform.home.title")}</h1>
      <div className="grid gap-4 md:grid-cols-2">
        <Link href="/platform/schools" className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Card className="h-full hover:bg-muted">
            <CardTitle>{t("platform.home.schools")}</CardTitle>
            <CardDescription>{t("platform.home.schoolsTotal", { count: String(all.total) })}</CardDescription>
            <ul className="mt-3 flex flex-wrap gap-3 text-sm">
              {STATUSES.map((status, i) => (
                <li key={status} className="flex items-center gap-1.5">
                  <StatusBadge status={status} />
                  <span className="font-semibold">{byStatus[i]?.total}</span>
                </li>
              ))}
            </ul>
          </Card>
        </Link>
        <Link href="/platform/feature-flags" className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Card className="h-full hover:bg-muted">
            <CardTitle>{t("platform.home.flags")}</CardTitle>
            <CardDescription>{t("platform.home.flagsTotal", { count: String(flags.length) })}</CardDescription>
            <p className="mt-3 text-sm font-semibold">{t("platform.home.flagsInPilot", { count: String(inPilot) })}</p>
          </Card>
        </Link>
      </div>
    </div>
  );
}
