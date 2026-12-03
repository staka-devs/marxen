import { describe, expect, it } from "vitest";
import type { DatabaseTable } from "../contracts/contracts";
import { COMPUTED_ERROR, backLinks, computedTable, parseRelationLine, parseRollupLine, relationSource, rowTitle } from "./database-columns";

const tasks: DatabaseTable = {
  columns: [{ name: "名前", editable: true, kind: "TEXT" }, { name: "担当", editable: true, kind: "TEXT" }, { name: "数", editable: true, kind: "NUMERIC" }],
  rows: [
    { id: "1", cells: { 名前: "設計", 担当: "佐藤, 鈴木", 数: "2" }, path: null },
    { id: "2", cells: { 名前: "実装", 担当: "鈴木", 数: "" }, path: null },
  ],
  truncated: false,
};
const people: DatabaseTable = {
  columns: [{ name: "名前", editable: true, kind: "TEXT" }, { name: "時間", editable: true, kind: "NUMERIC" }],
  rows: [{ id: "1", cells: { 名前: "佐藤", 時間: "3" }, path: null }, { id: "2", cells: { 名前: "鈴木", 時間: "5" }, path: null }],
  truncated: false,
};

describe("computed columns", () => {
  it("marks relations and adds rollups, then formulas that may use them", () => {
    const { table, errors } = computedTable(tasks, {
      view: "table",
      relation: ["担当 -> people", "親 -> tasks"],
      rollup: ["時間計 = 担当.時間 sum", "人数 = 担当.名前 count", "名簿 = 担当.名前 show"],
      formula: ['倍 = prop("数") * 2', '表示 = prop("名前") + "(" + prop("時間計") + "h)"', "壊れ = 1 +"],
    }, new Map([["people", people]]), new Date(2026, 11, 3));
    expect(table.columns.map((column) => [column.name, column.kind, column.editable])).toEqual([
      ["名前", "TEXT", true], ["担当", "TEXT_RELATION", true], ["数", "NUMERIC", true], ["親", "TEXT_RELATION", true],
      ["時間計", "ROLLUP", false], ["人数", "ROLLUP", false], ["名簿", "ROLLUP", false], ["倍", "FORMULA", false], ["表示", "FORMULA", false], ["壊れ", "FORMULA", false],
    ]);
    expect(table.rows[0].cells).toMatchObject({ 時間計: "8", 人数: "2", 名簿: "佐藤, 鈴木", 倍: "4", 表示: "設計(8h)", 壊れ: COMPUTED_ERROR });
    expect(table.rows[1].cells).toMatchObject({ 時間計: "5", 人数: "1", 倍: COMPUTED_ERROR });
    expect(errors.get("壊れ")).toBeTruthy();
    expect(errors.get("倍")).toBe('"" is not a number');
    // The stored page is never changed.
    expect(tasks.rows[0].cells).not.toHaveProperty("倍");
  });

  it("fails a rollup without its relation and a column that hides a stored one", () => {
    const { table, errors } = computedTable(tasks, { view: "table", rollup: ["x = 無い.時間 sum"], formula: ["名前 = 1"] }, new Map(), new Date());
    expect(table.rows[0].cells.x).toBe(COMPUTED_ERROR);
    expect(errors.get("名前")).toBe("a column with this name already exists");
    expect(table.rows[0].cells.名前).toBe("設計");
  });

  it("keeps a two-way relation in step and reads its back column", () => {
    expect(parseRelationLine("担当 -> people <- 作業")).toEqual({ column: "担当", target: "people", back: "作業" });
    expect(parseRelationLine("担当 -> people")).toEqual({ column: "担当", target: "people" });
    const linked: DatabaseTable = { ...people, rows: [{ id: "1", cells: { 名前: "佐藤", 作業: "設計, 実装" }, path: null }, { id: "2", cells: { 名前: "鈴木" }, path: null }] };
    expect(backLinks(linked, "作業", "設計", ["佐藤"], ["鈴木"])).toEqual([{ id: "1", value: "実装" }, { id: "2", value: "設計" }]);
    expect(backLinks(linked, "作業", "", ["佐藤"], [])).toEqual([]);
  });

  it("reads list properties as lists in formulas", () => {
    const { table } = computedTable(tasks, { view: "table", relation: ["担当 -> people"], formula: ['人数 = prop("担当").length()', "番号 = id()"] }, new Map([["people", people]]), new Date());
    expect(table.rows.map((row) => [row.cells.人数, row.cells.番号])).toEqual([["2", "1"], ["1", "2"]]);
  });

  it("reads rollup lines and relation targets", () => {
    expect(parseRollupLine("合計 = 担当.見積 SUM")).toEqual({ name: "合計", relation: "担当", property: "見積", calculation: "sum" });
    expect(parseRollupLine("合計 = 担当.見積 median")?.calculation).toBe("median");
    expect(parseRollupLine("合計 = 担当.見積 percentchecked")?.calculation).toBe("percentChecked");
    expect(parseRollupLine("合計 = 担当.見積 mode")).toBeNull();
    expect(relationSource({ kind: "sqlite", path: "a.db", table: "t", schema: "CREATE TABLE t (x)" }, "people")).toEqual({ kind: "sqlite", path: "a.db", table: "people", schema: null });
    expect(relationSource({ kind: "folder", path: "tasks" }, "../people")).toEqual({ kind: "folder", path: "../people" });
    expect(rowTitle(people, people.rows[0])).toBe("佐藤");
    expect(rowTitle(people, { id: "x", cells: {}, path: "people/山田.md" })).toBe("山田");
  });
});
