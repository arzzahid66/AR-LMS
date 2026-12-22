import { describe, expect, it } from "vitest";
import { getT } from "./i18n";

describe("getT", () => {
  it("returns the string and fills placeholders", () => {
    const t = getT("en");
    expect(t("nav.students")).toBe("Students");
    expect(t("app.poweredBy", { name: "X" })).toBe("Powered by X");
  });
});
