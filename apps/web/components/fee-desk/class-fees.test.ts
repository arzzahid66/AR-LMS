import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ClassFees } from "@/components/fee-desk/class-fees";

vi.mock("@/components/fee-desk/setup-forms", () => ({ ClassFeesForm: () => createElement("form") }));

describe("ClassFees", () => {
  it("builds nothing inside a class that has not been opened", () => {
    const cls = { class_id: "c", class_name: "Class 1", branch_id: "b", editable: true, items: [{ fee_head_id: "h", amount_minor: 100 }] };
    const heads = [{ id: "h", name: "Tuition", frequency: "monthly" as const, kind: "primary" as const, is_active: true }];
    const out = renderToStaticMarkup(createElement(ClassFees, { cls, heads, manage: true }));
    expect(out).toContain("<summary");
    expect(out).not.toContain("<form");
    expect(out).not.toContain("Tuition");
  });
});
