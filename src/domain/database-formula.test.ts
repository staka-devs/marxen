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
    expect(run('replace("a-b-c", "-", "/") + format(1) + toNumber("2")')).toEqual({ value: "a/b/c12" });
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
