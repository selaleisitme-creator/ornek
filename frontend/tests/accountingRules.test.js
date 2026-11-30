import { describe, expect, it } from "vitest";
import { accountingAmount, accountingPeriod } from "../src/modules/muhasebe/accountingRules";

describe("accountingPeriod", () => {
  it("falls back to the current month before the earliest entry year", () => {
    expect(accountingPeriod({ month: "1995-01" }, "2026-11-28", "2021-08-01").month).toBe("2026-11");
  });

  it("uses the selected month and normalizes search and pagination", () => {
    expect(accountingPeriod({ year: "2021", periodMonth: "08", q: " kira ", page: "0", filter: "expense" },
      "2026-11-28", "2021-08-01")).toMatchObject({ month: "2021-08", page: 1, filter: "expense", search: "kira" });
  });
});

describe("accountingAmount", () => {
  it("accepts Turkish decimal format and rejects invalid amounts", () => {
    expect(accountingAmount("1.234,50")).toBe(1234.5);
    expect(accountingAmount("0")).toBeNull();
    expect(accountingAmount("10000000000")).toBeNull();
  });
});