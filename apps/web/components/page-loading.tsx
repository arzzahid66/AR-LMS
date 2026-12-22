import { getT } from "@/lib/i18n";

export function PageLoading() {
  return (
    <p role="status" className="p-6 text-sm text-muted-foreground">
      {getT()("app.loading")}
    </p>
  );
}
