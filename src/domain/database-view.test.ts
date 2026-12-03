import { describe, expect, it } from "vitest";
import type { DatabaseTable } from "../contracts/contracts";
import { columnKind, columnOptions, dateColumn, groupColumn, groupColumns, groupRows, initialMonth, isChecked, monthGrid, noteTitle, optionColor, OPTION_COLORS, calculate, formatFilters, parseFilters, parsePairs, parseSorts, formatSorts, renamedColumnOptions, replacedOption, timelineBars, shiftMonth, splitValues, titleColumn, visibleRows, aggregate } from "./database-view";

describe("select properties", () => {
  const tagged: DatabaseTable = {
    columns: [
      { name: "名前", editable: true, kind: "TEXT" },
      { name: "優先度", editable: true, kind: "TEXT_SELECT" },
      { name: "タグ", editable: true, kind: "TEXT_MULTI_SELECT" },
      { name: "メモ", editable: true, kind: "TEXT" },
      { name: "リンク", editable: true, kind: "TEXT_URL" },
    ],
    rows: [
      { id: "1", path: null, cells: { 名前: "a", 優先度: "高", タグ: "仕事, 急ぎ" } },
      { id: "2", path: null, cells: { 名前: "b", 優先度: "低", タグ: "急ぎ,家" } },
    ],
    truncated: false,
  };

  it("types select columns, lists their options and colors them stably", () => {
    expect(tagged.columns.map((column) => columnKind(column, tagged.rows))).toEqual(["text", "select", "multiSelect", "text", "url"]);
    expect(columnKind({ name: "x", editable: true, kind: "STATUS" }, [])).toBe("status");
    expect(splitValues(" 仕事 , ,急ぎ ")).toEqual(["仕事", "急ぎ"]);
    expect(columnOptions(tagged, "タグ")).toEqual(["仕事", "急ぎ", "家"]);
    expect(optionColor("急ぎ")).toBe(optionColor("急ぎ"));
    expect(OPTION_COLORS).toContain(optionColor("仕事"));
  });

  it("groups boards by select columns before text columns", () => {
    expect(groupColumns(tagged)).toEqual(["優先度", "メモ"]);
    expect(groupColumn(tagged)).toBe("優先度");
    expect(groupColumn(tagged, "メモ")).toBe("メモ");
    expect(groupColumn(tagged, "タグ")).toBe("優先度");
  });
});

const table: DatabaseTable = {
  columns: [
    { name: "名前", editable: true, kind: "TEXT" },
    { name: "状態", editable: true, kind: "" },
    { name: "期限", editable: true, kind: "" },
    { name: "点数", editable: true, kind: "INTEGER" },
    { name: "完了", editable: true, kind: "BOOLEAN" },
  ],
  rows: [
    { id: "1", path: null, cells: { 名前: "買い物", 状態: "未着手", 期限: "2026-12-03", 点数: "10", 完了: "0" } },
    { id: "2", path: null, cells: { 名前: "掃除", 状態: "完了", 期限: "2026-11-30", 点数: "9", 完了: "1" } },
    { id: "3", path: null, cells: { 名前: "読書", 状態: "", 期限: "", 点数: "", 完了: "" } },
  ],
  truncated: false,
};

describe("database views", () => {
  it("types columns from declarations or values", () => {
    expect(table.columns.map((column) => columnKind(column, table.rows))).toEqual(["text", "text", "date", "number", "checkbox"]);
    expect(isChecked("1")).toBe(true);
    expect(isChecked("false")).toBe(false);
    expect(titleColumn(table)).toBe("名前");
    expect(groupColumn(table)).toBe("状態");
    expect(dateColumn(table)).toBe("期限");
  });

  it("filters, searches and sorts with empty values last", () => {
    expect(visibleRows(table, { filter: "状態 != 完了" })).toEqual([0, 2]);
    expect(visibleRows(table, { filter: "点数 > 9" })).toEqual([0]);
    expect(visibleRows(table, { search: "掃" })).toEqual([1]);
    expect(visibleRows(table, { sort: "点数" })).toEqual([1, 0, 2]);
    expect(visibleRows(table, { sort: "期限 desc" })).toEqual([0, 1, 2]);
  });

  it("groups rows with the empty group last", () => {
    expect(groupRows(table, [0, 1, 2], "状態")).toEqual([["未着手", [0]], ["完了", [1]], ["", [2]]]);
  });

  it("builds Monday-first month grids", () => {
    expect(initialMonth(table, "期限", new Date(2030, 0, 1))).toBe("2026-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    const weeks = monthGrid("2026-12");
    expect(weeks[0][0]).toBe("2026-11-30");
    expect(weeks.at(-1)!.at(-1)).toBe("2027-01-03");
    expect(weeks.every((week) => week.length === 7)).toBe(true);
  });
});

describe("block option grammar", () => {
  it("reads filters and sorts once for every view", () => {
    expect(parseFilters("状態 != 完了; 期限 <= 2027-01-01")).toEqual([{ column: "状態", op: "!=", value: "完了", group: 0 }, { column: "期限", op: "<=", value: "2027-01-01", group: 0 }]);
    expect(parseFilters("")).toEqual([]);
    expect(formatFilters(parseFilters("a = ; b ~ x"))).toBe("a =; b ~ x");
    expect(formatFilters([])).toBeNull();
    expect(parseSorts("期限 DESC, 名前")).toEqual([{ column: "期限", descending: true }, { column: "名前", descending: false }]);
    expect(formatSorts(parseSorts("期限 DESC, 名前"))).toBe("期限 desc, 名前");
    expect(formatSorts([])).toBeNull();
    expect(formatFilters(parseFilters("a = 1; b !~ x || c ^= y || d $= z"))).toBe("a = 1; b !~ x || c ^= y || d $= z");
    expect(parseFilters("壊れ || c = 1").map(({ group }) => group)).toEqual([0]);
  });

  it("keeps rows that meet every filter condition", () => {
    const table: DatabaseTable = { columns: [{ name: "状態", editable: true, kind: "" }, { name: "数", editable: true, kind: "" }], rows: [{ id: "1", cells: { 状態: "完了", 数: "3" }, path: null }, { id: "2", cells: { 状態: "未着手", 数: "5" }, path: null }, { id: "3", cells: { 状態: "未着手", 数: "1" }, path: null }], truncated: false };
    expect(visibleRows(table, { filter: "状態 = 未着手; 数 >= 2" })).toEqual([1]);
    expect(visibleRows(table, { filter: "状態 = 完了 || 数 < 2" })).toEqual([0, 2]);
    expect(visibleRows(table, { filter: "状態 !~ 完 ; 状態 ^= 未 ; 状態 $= 手" })).toEqual([1, 2]);
    expect(visibleRows(table, { sort: "状態 desc, 数" })).toEqual([2, 1, 0]);
  });

  it("keeps a renamed column's roles and leaves other columns alone", () => {
    const own = { sort: "状態 desc, メモ", filter: "状態 = 完了; メモ ~ a", group: "状態", date: "期限", hide: "状態, メモ" };
    const views = [{ name: "", kind: "table" as const, settings: own }, { name: "ボード", kind: "board" as const, settings: { group: "状態" } }];
    const options = { view: "table" as const, views, calc: "状態 = count", template: "状態 = 未着手", formula: ['表示 = prop("状態") + "!"'], relation: ["状態 -> 段階"], rollup: ["件数 = 状態.名前 count"] };
    expect(renamedColumnOptions(options, "状態", "進み")).toEqual({
      views: [{ ...views[0], settings: { ...own, sort: "進み desc, メモ", filter: "進み = 完了; メモ ~ a", group: "進み", hide: "進み, メモ" } }, { ...views[1], settings: { group: "進み" } }],
      calc: "進み = count", template: "進み = 未着手",
      formula: ['表示 = prop("進み") + "!"'], relation: ["進み -> 段階"], rollup: ["件数 = 進み.名前 count"],
    });
    expect(renamedColumnOptions(options, "メモ", "備考")).toEqual({ views: [{ ...views[0], settings: { ...own, sort: "状態 desc, 備考", filter: "状態 = 完了; 備考 ~ a", hide: "状態, 備考" } }, views[1]] });
  });

  it("totals a column, renames options and colors them", () => {
    const table: DatabaseTable = { columns: [{ name: "数", editable: true, kind: "" }], rows: ["2", "", "4", "4"].map((value, index) => ({ id: String(index), cells: { 数: value }, path: null })), truncated: false };
    const rows = [0, 1, 2, 3];
    expect(["count", "filled", "empty", "unique", "sum", "average", "min", "max"].map((calc) => calculate(table, rows, "数", calc))).toEqual(["4", "3", "1", "2", "10", "3.33", "2", "4"]);
    expect(["percentFilled", "percentEmpty", "median", "range"].map((calc) => calculate(table, rows, "数", calc))).toEqual(["75%", "25%", "4", "2"]);
    expect(["checked", "unchecked", "percentChecked", "percentUnchecked"].map((calc) => aggregate(["true", "", "yes", "no"], calc))).toEqual(["2", "2", "50%", "50%"]);
    expect(["earliest", "latest", "dateRange"].map((calc) => aggregate(["2026-12-05", "", "2026-12-01 09:00"], calc))).toEqual(["2026-12-01 09:00", "2026-12-05", "2026-12-01 09:00 → 2026-12-05"]);
    expect(["TEXT_STATUS", "TEXT_PERSON", "TEXT_FILES", "TEXT_CREATED_BY", "TEXT_EDITED_BY", "UNIQUE_ID"].map((kind) => columnKind({ name: "x", editable: true, kind }, []))).toEqual(["status", "person", "files", "createdBy", "editedBy", "uniqueId"]);
    expect(replacedOption("a, b, c", "b", "c", true)).toBe("a, c");
    expect(replacedOption("b", "b", "", false)).toBe("");
    expect(replacedOption("x", "b", "y", false)).toBe("x");
    expect(parsePairs("完了 = green; 未着手=blue; 壊れ")).toEqual([["完了", "green"], ["未着手", "blue"]]);
    expect(optionColor("完了", "完了 = green")).toBe("green");
    expect(optionColor("完了", "完了 = plaid")).toBe(optionColor("完了"));
  });

  it("lays rows out on a timeline and leaves undated rows off", () => {
    const table: DatabaseTable = { columns: [], rows: [{ id: "1", cells: { 開始: "2026-12-30", 終了: "2027-01-02" }, path: null }, { id: "2", cells: { 開始: "2027-01-01", 終了: "2026-12-01" }, path: null }, { id: "3", cells: {}, path: null }], truncated: false };
    const { days, bars } = timelineBars(table, [0, 1, 2], "開始", "終了");
    expect(days).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(bars).toEqual([{ row: 0, offset: 0, span: 4 }, { row: 1, offset: 2, span: 1 }]);
  });

  it("names a note by its file", () => {
    expect(noteTitle("notes/日記.md")).toBe("日記");
  });
});
