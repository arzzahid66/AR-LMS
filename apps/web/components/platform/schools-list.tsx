"use client";

import { useState } from "react";
import Link from "next/link";
import { StatusBadge } from "@/components/platform/status-badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatCount, formatDateTime } from "@/lib/format";
import { getT } from "@/lib/i18n";
import type { TenantStatus } from "@/mocks/tenants";

export type SchoolRow = {
  slug: string;
  name: string;
  status: TenantStatus;
  logoUrl: string;
  plan: string;
  branches: number;
  students: number;
  staff: number;
  lastActivityAt: string;
};

/** Search box + list: cards on phones, a table from md up. */
export function SchoolsList({ rows }: { rows: SchoolRow[] }) {
  const t = getT();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q ? rows.filter((r) => r.name.toLowerCase().includes(q) || r.slug.includes(q)) : rows;

  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t("schools.search")}
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("schools.searchPlaceholder")}
          className="min-h-11 w-full rounded-md border bg-background px-3 text-base font-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:max-w-sm"
        />
      </label>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {t("schools.count", { count: String(shown.length), total: String(rows.length) })}
      </p>

      {shown.length === 0 ? (
        <Card className="flex flex-col items-start gap-3">
          <p className="text-sm">{t("schools.empty", { query: query.trim() })}</p>
          <Button variant="outline" onClick={() => setQuery("")}>
            {t("schools.clearSearch")}
          </Button>
        </Card>
      ) : (
        <>
          <ul className="flex flex-col gap-3 lg:hidden">
            {shown.map((r) => (
              <li key={r.slug}>
                <Link href={`/platform/schools/${r.slug}`} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Card className="flex flex-col gap-2 hover:bg-muted">
                    <div className="flex items-center gap-3">
                      <Logo src={r.logoUrl} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold">{r.name}</p>
                        <p className="truncate text-xs text-muted-foreground">{r.slug}</p>
                      </div>
                      <StatusBadge status={r.status} />
                    </div>
                    <p className="text-sm">
                      {t("schools.plan", { plan: r.plan })} · {t("schools.branches", { count: formatCount(r.branches) })}
                    </p>
                    <p className="text-sm">
                      {t("schools.studentsStaff", { students: formatCount(r.students), staff: formatCount(r.staff) })}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t("schools.lastActivity", { time: formatDateTime(r.lastActivityAt) })}
                    </p>
                  </Card>
                </Link>
              </li>
            ))}
          </ul>

          <div className="hidden overflow-x-auto rounded-xl border lg:block">
            <table className="w-full text-sm">
              <thead className="bg-muted text-start">
                <tr>
                  {(["school", "status", "plan", "branches", "students", "staff", "lastActivity"] as const).map((col) => (
                    <th key={col} scope="col" className="px-3 py-2 text-start font-medium">
                      {t(`schools.col.${col}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.slug} className="border-t hover:bg-muted">
                    <td className="px-3 py-2">
                      <Link href={`/platform/schools/${r.slug}`} className="flex min-h-11 items-center gap-3 font-medium hover:underline">
                        <Logo src={r.logoUrl} />
                        <span>
                          {r.name}
                          <span className="block text-xs font-normal text-muted-foreground">{r.slug}</span>
                        </span>
                      </Link>
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge status={r.status} />
                    </td>
                    <td className="px-3 py-2">{r.plan}</td>
                    <td className="px-3 py-2 tabular-nums">{formatCount(r.branches)}</td>
                    <td className="px-3 py-2 tabular-nums">{formatCount(r.students)}</td>
                    <td className="px-3 py-2 tabular-nums">{formatCount(r.staff)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(r.lastActivityAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function Logo({ src }: { src: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- small school logo from branding
  return <img src={src} alt="" width={36} height={36} className="size-9 shrink-0 rounded-md" />;
}
