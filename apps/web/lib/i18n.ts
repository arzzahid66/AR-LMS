import { en, type MessageKey } from "@/messages/en";

export type Locale = "en";

// Urdu ("ur", rtl) is added here later with its own message file.
const messages: Record<Locale, Record<MessageKey, string>> = { en };
const directions: Record<Locale, "ltr" | "rtl"> = { en: "ltr" };

export function getLocale(): Locale {
  return "en";
}

export function getDir(locale: Locale): "ltr" | "rtl" {
  return directions[locale];
}

export type Translate = (key: MessageKey, vars?: Record<string, string>) => string;

export function getT(locale: Locale = getLocale()): Translate {
  return (key, vars) => {
    let text = messages[locale][key];
    for (const [name, value] of Object.entries(vars ?? {})) {
      text = text.replaceAll(`{${name}}`, value);
    }
    return text;
  };
}
