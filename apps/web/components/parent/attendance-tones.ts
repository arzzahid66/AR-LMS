import type { components } from "@fss/api-client";

export type Mark = NonNullable<components["schemas"]["ParentToday"]["status"]>;

export const MARKS: readonly Mark[] = ["P", "A", "L", "LV", "HD"];

export const MARK_TONE: Record<Mark, string> = {
  P: "bg-success text-success-foreground",
  A: "bg-danger text-danger-foreground",
  L: "bg-warning text-warning-foreground",
  LV: "bg-muted text-foreground",
  HD: "bg-muted text-foreground",
};
