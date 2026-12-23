import "server-only";
import { headers } from "next/headers";
import { isPlatformHost } from "@/lib/platform/host";
import { isApiMode } from "@/lib/tenant";

/** API mode and this request came in on PLATFORM_HOST (the Super Admin console's own host). */
export async function isPlatformRequest(): Promise<boolean> {
  return isApiMode() && isPlatformHost((await headers()).get("host"));
}

/** Next sets this header when it forwards a server action to another worker; the Host is then the server's own, so host guards can't be trusted. */
export async function isForwardedAction(): Promise<boolean> {
  return (await headers()).has("x-action-forwarded");
}
