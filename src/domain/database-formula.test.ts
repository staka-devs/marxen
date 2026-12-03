import { describe, expect, it } from "vitest";
import { compileFormula, renamedFormula, runFormula, type FormulaValue } from "./database-formula";

const NOW = new Date(2026, 11, 3, 9, 5);

/** Run a formula against fixed properties and return its cell text or error. */
function run(source: string, properties: Record<string, FormulaValue> = {}) {
  return runFormula(compileFormula(source), (name) => properties[name], NOW);
}

describe("formulas", () => {
  it("computes with properties, precedence and text", () => {
    expect(run('prop("価格") * prop("数") + 1', { 価格: 120, 数: 3 })).toEqual({ value: "361" });
    expect(run("(1 + 2) * 3 - 4 / 8")).toEqual({ value: "8.5" });
    expect(run('prop("名前") + " 様"', { 名前: "山田" })).toEqual({ value: "山田 様" });
    expect(run("0.1 + 0.2")).toEqual({ value: "0.3" });
    expect(run("-2 * -3 % 4")).toEqual({ value: "2" });
  });

  it("compares and chooses with if, and/or and not", () => {
    expect(run('if(prop("完了"), "✓", "…")', { 完了: true })).toEqual({ value: "✓" });
    expect(run('if(prop("数") >= 10 and not prop("止"), "多い", "少ない")', { 数: 12, 止: false })).toEqual({ value: "多い" });
    expect(run('prop("状態") = "完了" || false', { 状態: "完了" })).toEqual({ value: "true" });
    // Only the branch taken runs, so the other may fail.
    expect(run('if(true, 1, prop("無い"))')).toEqual({ value: "1" });
  });

  it("works with dates relative to now", () => {
    expect(run("today()")).toEqual({ value: "2026-12-03" });
    expect(run("now()")).toEqual({ value: "2026-12-03 09:05" });
    expect(run('dateBetween(prop("期限"), today(), "days")', { 期限: "2026-12-10" })).toEqual({ value: "7" });
    expect(run('dateAdd("2026-01-31", 1, "months")')).toEqual({ value: "2026-03-03" });
    expect(run('year("2026-12-03") + month("2026-12-03") + date("2026-12-03")')).toEqual({ value: "2041" });
  });

  it("offers text and number functions", () => {
    expect(run('concat(upper("a"), lower("B"), length("あいう"))')).toEqual({ value: "Ab3" });
    expect(run('round(2.345, 2) + floor(1.9) + ceil(0.1) + abs(-1) + min(3, 2) + max(1, 4)')).toEqual({ value: "11.35" });
    expect(run('contains("Marxen", "XEN") && empty("") && !empty("x")')).toEqual({ value: "true" });
    expect(run('replace("a-b-c", "-", "/") + replaceAll("a-b-c", "-", "/") + format(1) + toNumber("2")')).toEqual({ value: "a/b-ca/b/c12" });
  });

  it("handles lists with methods, lambdas and list properties", () => {
    const tags = { タグ: ["仕事", "急ぎ", "仕事"] };
    expect(run('prop("タグ").unique().map(current + index).join("/")', tags)).toEqual({ value: "仕事0/急ぎ1" });
    expect(run('prop("タグ").filter(current == "仕事").length()', tags)).toEqual({ value: "2" });
    expect(run('[3, 1, 2].sort() + [1, 2].reverse() + ["b", "a"].sort(current)')).toEqual({ value: "1, 2, 32, 1a, b" });
    expect(run('[1, 2, 3].some(current > 2) && [1, 2].every(current > 0) && [1, 2].includes(2)')).toEqual({ value: "true" });
    expect(run('[5, 6].find(current > 5) + [5, 6].findIndex(current > 5) + [4, 5].at(-1) + [4, 5].first() + [4, 5].last()')).toEqual({ value: "21" });
    expect(run('sum([1, 2], 3) + mean([2, 4]) + median([5, 1, 3]) + max([1, 9]) + concat([1], [2]).length()')).toEqual({ value: "23" });
    expect(run('"a,b".split(",").slice(1) + [[1], [2]].flat().length() + "x".contains("X")')).toEqual({ value: "b2true" });
  });

  it("binds names with let and lets and chooses with ifs and ? :", () => {
    expect(run("let(x, 2, x * x)")).toEqual({ value: "4" });
    expect(run('lets(price, prop("価格"), tax, price * 0.1, price + tax)', { 価格: 100 })).toEqual({ value: "110" });
    expect(run('ifs(prop("数") > 10, "多", prop("数") > 5, "中", "少")', { 数: 7 })).toEqual({ value: "中" });
    expect(run('prop("数") > 5 ? "多" : "少"', { 数: 3 })).toEqual({ value: "少" });
    expect(compileFormula("let(x, 1, y)")).toEqual({ ok: false, message: 'unknown name "y"' });
    expect(compileFormula("current")).toEqual({ ok: false, message: 'unknown name "current"' });
  });

  it("offers Notion's text, math and date functions", () => {
    expect(run('test("abc123", "\\\\d+") + match("a1b22", "\\\\d+").join("-") + " x ".trim() + "ab".repeat(2) + "7".padStart(3, "0")')).toEqual({ value: "true1-22xabab007" });
    expect(run('"marxen".substring(1, 3) + link("ラベル", "https://x") + style("s", "b") + upper(unstyle("u"))')).toEqual({ value: "arラベルsU" });
    expect(run("2 ^ 3 ^ 2 + pow(2, 2) + mod(7, 3) + sign(-3) + round(pi(), 2) + abs(cbrt(-8)) + log10(100) + log2(8) + ln(e())")).toEqual({ value: "527.14" });
    expect(run("add(1, 2) + subtract(5, 1) + multiply(2, 3) + divide(9, 3)")).toEqual({ value: "16" });
    expect(run('and(true, 1) && or(false, "x") && not(false) && equal(1, 1) && unequal(1, 2) && larger(2, 1) && largerEq(2, 2) && smaller(1, 2) && smallerEq(1, 1)')).toEqual({ value: "true" });
    expect(run('day("2026-12-06") + week("2026-12-03") + hour("2026-12-03 09:05") + minute("2026-12-03 09:05")')).toEqual({ value: "70" });
    expect(run('dateSubtract("2026-03-01", 1, "days") + " " + dateBetween("2026-12-03", "2026-01-01", "quarters")')).toEqual({ value: "2026-02-28 3" });
    expect(run('formatDate("2026-12-03 09:05", "YYYY年M月D日 HH:mm") + " " + parseDate("2026-12-03T10:00")')).toEqual({ value: "2026年12月3日 09:05 2026-12-03 10:00" });
    expect(run('dateEnd(dateRange("2026-12-01", "2026-12-03")) + "|" + dateStart(dateRange("2026-12-01", "2026-12-03"))')).toEqual({ value: "2026-12-03|2026-12-01" });
    expect(run('fromTimestamp(timestamp("2026-12-03 09:05")) + " " + id() + /* comment */ ""')).toEqual({ value: "2026-12-03 09:05 " });
    expect(run('test("a", "(")')).toEqual({ error: '"(" is not a valid pattern' });
    expect(run("1 / 0")).toEqual({ error: "the result is not a finite number" });
  });

  it("reports what cannot be read or run", () => {
    expect(compileFormula("1 +").ok).toBe(false);
    expect(compileFormula("eval(1)")).toEqual({ ok: false, message: 'unknown function "eval"' });
    expect(compileFormula("window")).toEqual({ ok: false, message: 'unknown name "window"' });
    expect(compileFormula('"open').ok).toBe(false);
    expect(compileFormula("1 2").ok).toBe(false);
    expect(run('prop("無い")')).toEqual({ error: 'no property "無い"' });
    expect(run('"a" * 2')).toEqual({ error: '"a" is not a number' });
  });

  it("follows a renamed property", () => {
    expect(renamedFormula('prop("状態") + prop("状態2") + prop(\'状態\')', "状態", "段階")).toBe('prop("段階") + prop("状態2") + prop(\'段階\')');
  });
});
