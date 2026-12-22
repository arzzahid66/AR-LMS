import { ImageResponse } from "next/og";
import { resolveTenant } from "@/lib/tenant";

// PNG app icons for install (Android needs 192/512 PNG + maskable; iOS home screen needs a PNG).
// Full-bleed school colour with initials kept inside the maskable safe zone.
// Prototype: drawn from branding; from Phase 0B these are resized from the school's uploaded logo.
const SIZES = new Set([180, 192, 512]);

function initials(shortName: string): string {
  return shortName
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join("");
}

export async function GET(_request: Request, { params }: { params: Promise<{ school: string; size: string }> }) {
  const { school, size: sizeParam } = await params;
  const size = Number(sizeParam);
  if (!SIZES.has(size)) return new Response("Not found", { status: 404 });
  const result = await resolveTenant(school); // same tenant source as the shell (API or mocks)
  if (result.kind !== "ok") return new Response(result.kind, { status: result.kind === "unavailable" ? 503 : 404 });

  const { branding } = result.school;
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: branding.primary_color,
          color: branding.primary_foreground_color,
          fontSize: size * 0.34,
          fontWeight: 700,
        }}
      >
        {initials(branding.short_name)}
      </div>
    ),
    { width: size, height: size, headers: { "Cache-Control": "public, max-age=86400" } },
  );
}
