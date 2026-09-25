import { describe, expect, it } from "vitest";
import { freeFormDedup, validateFreeForm } from "./free-form";

const NOW = 1_790_150_400; // 2026-09-23T08:00:00Z

describe("free form markets", () => {
  it("cleans the question and keeps the end date 1 hour to 60 days ahead", () => {
    const v = validateFreeForm(
      "  Will the Geneva summit   end with a signed ceasefire?  ",
      NOW + 7 * 86_400,
      NOW,
    );
    expect(v).toEqual({
      ok: true,
      question: "Will the Geneva summit end with a signed ceasefire?",
      resolveAt: NOW + 7 * 86_400,
    });
    expect(validateFreeForm("Will it happen soon?", NOW + 3_600, NOW).ok).toBe(true);
    expect(validateFreeForm("Will it happen soon?", NOW + 3_599, NOW).ok).toBe(false);
    expect(validateFreeForm("Will it happen soon?", NOW + 60 * 86_400, NOW).ok).toBe(true);
    expect(validateFreeForm("Will it happen soon?", NOW + 60 * 86_400 + 1, NOW).ok).toBe(false);
    expect(validateFreeForm("Will it happen soon?", NOW + 1.5, NOW).ok).toBe(false);
  });

  it("refuses a question that is too short or too long", () => {
    expect(validateFreeForm("Rain?", NOW + 86_400, NOW).ok).toBe(false);
    expect(validateFreeForm("x".repeat(301), NOW + 86_400, NOW).ok).toBe(false);
  });

  it("dedups the same question for the same end day, whatever the spelling", () => {
    const a = freeFormDedup("Will the summit end with a ceasefire?", NOW + 86_400);
    expect(freeFormDedup("will the SUMMIT end with a ceasefire", NOW + 86_400 + 60)).toBe(a);
    expect(freeFormDedup("Will the summit end with a ceasefire?", NOW + 2 * 86_400)).not.toBe(a);
  });
});
