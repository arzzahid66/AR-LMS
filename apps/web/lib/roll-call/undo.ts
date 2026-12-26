import { z } from "zod";
import type { Translate } from "@/lib/i18n";

/** The same rule as the API: whole minutes, 0 to 30. */
export const undoSchema = (t: Translate) =>
  z.object({
    undo_minutes: z
      .string()
      .trim()
      .refine((v) => /^\d{1,2}$/.test(v) && Number(v) <= 30, t("al.office.undoBad")),
  });
