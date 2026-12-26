"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";

type Item = { href: string; label: string };

export function NavLinks({ items, label, vertical, keepParam }: { items: Item[]; label: string; vertical?: boolean; keepParam?: string }) {
  const pathname = usePathname();
  const kept = useSearchParams().get(keepParam ?? "");
  const query = keepParam && kept ? `?${new URLSearchParams({ [keepParam]: kept })}` : "";
  const navRef = useRef<HTMLElement>(null);
  // Phone menu row scrolls sideways: keep the current page's pill in view (e.g. "Settings" at the end).
  useEffect(() => {
    if (vertical) return;
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pathname, vertical]);
  return (
    <nav ref={navRef} aria-label={label}>
      <ul className={cn("flex gap-1", vertical ? "flex-col" : "overflow-x-auto px-2 py-2")}>
        {items.map((item) => {
          // Sub-pages (e.g. /platform/schools/al-noor) keep their section active; area homes match exactly.
          const isSection = item.href.split("/").length > 2;
          const active = pathname === item.href || (isSection && pathname.startsWith(`${item.href}/`));
          return (
            <li key={item.href} className="shrink-0">
              <Link
                href={`${item.href}${query}`}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-11 items-center rounded-md px-3 text-sm font-medium",
                  active ? "bg-primary text-primary-foreground" : "hover:bg-muted",
                )}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
