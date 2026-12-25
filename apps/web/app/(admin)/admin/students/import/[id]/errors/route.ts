import { UUID_RE } from "@/lib/school/api";
import { csvDownload } from "@/lib/students/import-route";
import { isApiMode } from "@/lib/tenant";

// The rows with errors of an open import (API mode). The API checks the module, `students.manage` and the branch.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isApiMode() || !UUID_RE.test(id)) return new Response(null, { status: 404 });
  return csvDownload(
    (c, init) => c.GET("/api/v1/students/imports/{import_id}/errors.csv", { ...init, params: { path: { import_id: id } } }),
    `/admin/students/import/${id}`,
  );
}
