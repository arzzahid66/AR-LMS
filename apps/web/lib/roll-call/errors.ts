// The attendance module's plain-English refusals (403 / 409 / 422) as friendly messages.
import type { MessageKey } from "@/messages/en";

const KNOWN: Record<string, MessageKey> = {
  "no current academic session is set": "rc.err.noSession",
  "date is outside the current session": "rc.err.outside",
  "date is in the future": "rc.err.future",
  "month is in the future": "rc.err.future",
  "only today's attendance can be changed": "rc.err.pastDay",
  "every student needs a status": "rc.err.listChanged",
  "a student is not in this section": "rc.err.listChanged",
  "a student appears twice": "rc.err.listChanged",
  "a student was already marked for this day in their previous section; reload the sheet": "rc.err.markedElsewhere",
};

export function attendanceErrorKey(detail: string): MessageKey | null {
  return KNOWN[detail.trim().toLowerCase()] ?? null;
}
