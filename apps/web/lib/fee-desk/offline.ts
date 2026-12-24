// For forms using useActionState: a dropped connection rejects the server action itself, which would
// replace the page with the error screen and lose what was typed. Return it as a form error instead.
import { unstable_rethrow } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { getT } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

type Action = (prev: AuthFormState, fd: FormData) => Promise<AuthFormState>;

export const keepOnFailure =
  (action: Action, message: MessageKey = "sch.err.unavailable"): Action =>
  async (prev, fd) => {
    try {
      return await action(prev, fd);
    } catch (e) {
      unstable_rethrow(e);
      const values = Object.fromEntries([...fd].filter((x): x is [string, string] => typeof x[1] === "string"));
      return { error: getT()(message), values };
    }
  };
