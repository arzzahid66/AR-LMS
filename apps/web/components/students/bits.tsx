import { Fragment } from "react";
import { Pill } from "@/components/school/bits";
import { getT } from "@/lib/i18n";

export const fullName = (p: { first_name: string; last_name?: string | null }) => [p.first_name, p.last_name].filter(Boolean).join(" ");

/** Round initials badge in the school's primary colour. */
export function Avatar({ name, size = "md" }: { name: string; size?: "md" | "lg" }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-primary/10 font-semibold text-primary ${size === "lg" ? "size-14 text-lg" : "size-10 text-sm"}`}
    >
      {initials}
    </span>
  );
}

export function StatusPill({ status }: { status: "active" | "inactive" | "alumni" }) {
  const t = getT();
  return <Pill tone={status === "active" ? "good" : status === "inactive" ? "warn" : "muted"}>{t(`acd.status.${status}`)}</Pill>;
}

/** "a · b · c" from names and numbers, each kept in its own text direction (Urdu names). Empty ones are left out. */
export function Joined({ parts }: { parts: (string | null | undefined)[] }) {
  return parts.filter(Boolean).map((part, i) => (
    <Fragment key={i}>
      {i > 0 ? " · " : null}
      <bdi>{part}</bdi>
    </Fragment>
  ));
}

/** Label/value pair used on detail cards. */
export function Fact({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null;
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm font-medium">
        <bdi>{value}</bdi>
      </dd>
    </div>
  );
}
