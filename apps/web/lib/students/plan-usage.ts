import "server-only";
import { scall, signal } from "@/lib/school/api";

/** For users with `students.manage`. Any failure means no notice; the page never depends on it. */
export async function loadPlanUsage() {
  const r = await scall((c) => c.GET("/api/v1/students/plan-usage", { cache: "no-store", signal: signal() }));
  return r.kind === "ok" ? r.data : null;
}
