import { resolveTenant } from "@/lib/tenant";

const STATUS = { not_found: 404, suspended: 403, unavailable: 503 } as const;

// Per-school PWA manifest (RULES R5.4). The school is in the URL so the browser
// does not need cookies to fetch it. Same tenant source as the shell (API or mocks).
export async function GET(_request: Request, { params }: { params: Promise<{ school: string }> }) {
  const { school } = await params;
  const result = await resolveTenant(school);
  if (result.kind !== "ok") return new Response(result.kind, { status: STATUS[result.kind] });

  const { tenant, branding } = result.school;
  const manifest = {
    id: `/?school=${tenant.slug}`,
    name: tenant.name,
    short_name: branding.short_name,
    start_url: `/?school=${tenant.slug}`,
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: branding.primary_color,
    icons: [
      ...(branding.logo_url ? [{ src: branding.logo_url, sizes: "any", type: "image/svg+xml", purpose: "any" }] : []),
      { src: `/manifest/${tenant.slug}/icon/192`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `/manifest/${tenant.slug}/icon/512`, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: `/manifest/${tenant.slug}/icon/512`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    headers: { "Content-Type": "application/manifest+json" },
  });
}
