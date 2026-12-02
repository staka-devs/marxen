import { describe, expect, it } from "vitest";
import { barShare, formattedValue, type RelativeWords } from "./cell-format";

const words: RelativeWords = {
  today: "今日",
  tomorrow: "明日",
  yesterday: "昨日",
  /** Days ahead. */
  later: (days) => `${days} 日後`,
  /** Days back. */
  ago: (days) => `${days} 日前`,
};
const NOW = new Date(2026, 11, 3, 9, 0);

describe("cell display formats", () => {
  it("formats numbers and leaves other text alone", () => {
    expect(formattedValue("1234.5", "comma", NOW, words)).toBe(new Intl.NumberFormat().format(1234.5));
    expect(formattedValue("0.25", "percent", NOW, words)).toBe(new Intl.NumberFormat(undefined, { style: "percent" }).format(0.25));
    expect(formattedValue("1200", "yen", NOW, words)).toBe(new Intl.NumberFormat(undefined, { style: "currency", currency: "JPY" }).format(1200));
    expect(formattedValue("abc", "yen", NOW, words)).toBe("abc");
    expect(formattedValue("12", undefined, NOW, words)).toBe("12");
  });

  it("formats dates and relative days", () => {
    expect(formattedValue("2026-12-03 10:05", "short", NOW, words)).toBe("2026/12/03 10:05");
    expect(formattedValue("2026-12-03", "relative", NOW, words)).toBe("今日");
    expect(formattedValue("2026-12-04", "relative", NOW, words)).toBe("明日");
    expect(formattedValue("2026-12-02", "relative", NOW, words)).toBe("昨日");
    expect(formattedValue("2026-12-10", "relative", NOW, words)).toBe("7 日後");
    expect(formattedValue("2026-11-30", "relative", NOW, words)).toBe("3 日前");
    expect(formattedValue("2026-12-03", "yen", NOW, words)).toBe("2026-12-03");
  });

  it("fills bars by the share of 100", () => {
    expect(barShare("40", "bar")).toBe(0.4);
    expect(barShare("140", "bar")).toBe(1);
    expect(barShare("40", "comma")).toBeNull();
  });
});
