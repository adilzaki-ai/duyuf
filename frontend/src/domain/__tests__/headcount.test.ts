import { describe, expect, it } from "vitest";
import cases from "../../../../sample/headcount_cases.json";
import { cardIn, tally } from "../headcount";

describe("headcount rules, shared with the platform", () => {
  it("finds a Rafeeq card in what the camera read", () => {
    for (const c of cases.cards) expect(cardIn(c.text), c.text).toBe(c.card);
  });
  it("counts who is here and who is missing", () => {
    for (const c of cases.tallies) {
      const t = tally(c.expected, c.marked);
      expect([t.here, t.missing]).toEqual([c.here, c.missing]);
    }
  });
});
