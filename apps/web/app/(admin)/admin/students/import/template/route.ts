import { csvDownload } from "@/lib/students/import-route";
import { isApiMode } from "@/lib/tenant";

// The blank CSV template (API mode). The API checks the module and `students.manage`.
export async function GET() {
  if (!isApiMode()) return new Response(null, { status: 404 });
  return csvDownload((c, init) => c.GET("/api/v1/students/imports/template.csv", init), "/admin/students/import");
}
