import { getT } from "@/lib/i18n";

export function PrototypeNote() {
  return (
    <p role="note" className="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">
      {getT()("platform.prototypeNote")}
    </p>
  );
}
