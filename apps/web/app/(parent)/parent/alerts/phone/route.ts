import { NextResponse, type NextRequest } from "next/server";
import { savePhone } from "@/lib/parent/alert-actions";
import { isApiMode } from "@/lib/tenant";

// Only for the service worker's `pushsubscriptionchange` (public/sw.js): a page can use the server
// action. Same-origin only, and only while the login that turned alerts on is still the one signed in.
const reply = (status: number) => new NextResponse(null, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  if (!isApiMode()) return reply(404);
  const origin = request.headers.get("origin");
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get("host")) return reply(403);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return reply(415);
  // One push address and two keys: anything bigger, or of unknown size, is not read at all.
  const size = Number(request.headers.get("content-length") ?? NaN);
  if (!(size <= 8000)) return reply(413);
  const body = (await request.json().catch(() => null)) as Record<string, string> | null;
  if (!body) return reply(400);
  const result = await savePhone({ endpoint: body.endpoint, p256dh: body.p256dh, auth: body.auth }, body.owner);
  return reply(result === "ok" ? 204 : result === "other_login" ? 403 : 502);
}
