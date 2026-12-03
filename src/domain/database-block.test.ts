import { describe, expect, it } from "vitest";
import { optionsForView, parseDatabaseBlock, withDatabaseOptions } from "./database-block";

describe("parseDatabaseBlock", () => {
  it("reads a folder source", () => {
    expect(parseDatabaseBlock("folder: tasks")).toMatchObject({ ok: true, source: { kind: "folder", path: "tasks" }, options: { view: "table" } });
    expect(parseDatabaseBlock("folder:")).toMatchObject({ ok: true, source: { kind: "folder", path: "" } });
  });

  it("reads a SQLite source with a default table", () => {
    expect(parseDatabaseBlock("sqlite: /data/tasks.db\n")).toMatchObject({ ok: true, source: { kind: "sqlite", path: "/data/tasks.db", table: "items", schema: null } });
    expect(parseDatabaseBlock("sqlite: a.sqlite\ntable: タスク")).toMatchObject({ source: { table: "タスク" } });
  });

  it("takes the table and schema from trailing CREATE TABLE SQL", () => {
    const block = "sqlite: data.db\nview: board\ngroup: 状態\nCREATE TABLE タスク (\n  名前 TEXT,\n  状態: TEXT\n);";
    expect(parseDatabaseBlock(block)).toMatchObject({
      ok: true,
      source: { kind: "sqlite", path: "data.db", table: "タスク", schema: "CREATE TABLE タスク (\n  名前 TEXT,\n  状態: TEXT\n);" },
      options: { view: "board", group: "状態" },
    });
    expect(parseDatabaseBlock("CREATE TABLE \"本 一覧\" (題名 TEXT)")).toMatchObject({ source: { path: "database.db", table: "本 一覧" } });
    expect(parseDatabaseBlock("sqlite: a.db\ntable: x\nCREATE TABLE y (a)").ok).toBe(false);
    expect(parseDatabaseBlock("folder: .\nCREATE TABLE y (a)").ok).toBe(false);
  });

  it("reads view options and falls back to a table view", () => {
    expect(parseDatabaseBlock("folder: .\nview: Calendar\ndate: 期限\nsort: 期限 desc\nfilter: 状態 != 完了")).toMatchObject({
      options: { view: "calendar", date: "期限", sort: "期限 desc", filter: "状態 != 完了" },
    });
    expect(parseDatabaseBlock("folder: .\nview: pie")).toMatchObject({ options: { view: "table" } });
    expect(parseDatabaseBlock("folder: .\nhide: 期限 , メモ,")).toMatchObject({ options: { hide: ["期限", "メモ"] } });
  });

  it("rejects missing, doubled or non-database sources", () => {
    expect(parseDatabaseBlock("").ok).toBe(false);
    expect(parseDatabaseBlock("folder: a\nsqlite: b.db").ok).toBe(false);
    expect(parseDatabaseBlock("sqlite: notes.md").ok).toBe(false);
  });
});

describe("database views", () => {
  it("reads each added view with its own indented settings", () => {
    const parsed = parseDatabaseBlock("sqlite: a.db\nview: すべて (table)\n  sort: 期限\nview: 進行中 (board)\n  group: 状態\n  filter: 状態 != 完了\nview: calendar\ncalc: 金額 = sum");
    expect(parsed).toMatchObject({ ok: true, options: { view: "table", sort: "期限", calc: "金額 = sum" } });
    if (!parsed.ok) return;
    expect(parsed.options.views).toEqual([
      { name: "すべて", kind: "table", settings: { sort: "期限" } },
      { name: "進行中", kind: "board", settings: { group: "状態", filter: "状態 != 完了" } },
      { name: "", kind: "calendar", settings: {} },
    ]);
    expect(optionsForView(parsed.options, 1)).toMatchObject({ view: "board", group: "状態", filter: "状態 != 完了", sort: undefined, calc: "金額 = sum" });
  });

  it("starts with one table view and gives older unindented settings to the first view", () => {
    expect(parseDatabaseBlock("folder: .")).toMatchObject({ options: { views: [{ name: "", kind: "table", settings: {} }] } });
    expect(parseDatabaseBlock("folder: .\nview: board\ngroup: 状態")).toMatchObject({ options: { views: [{ kind: "board", settings: { group: "状態" } }] } });
    expect(parseDatabaseBlock("folder: .\nview: 買い物")).toMatchObject({ options: { views: [{ name: "買い物", kind: "table" }] } });
  });
});

describe("withDatabaseOptions", () => {
  const block = ["```database", "view: board", "group: 状態", "calc: 金額 = sum", "CREATE TABLE タスク (", "  view: TEXT", ")", "```"].join("\n");

  it("rewrites every view line in place and keeps the rest", () => {
    const views = [{ name: "", kind: "board" as const, settings: { group: "状態" } }, { name: "今月", kind: "calendar" as const, settings: { date: "期限", filter: "完了 = false" } }];
    expect(withDatabaseOptions(block, { views })).toBe(["```database", "view: board", "  group: 状態", "view: 今月 (calendar)", "  date: 期限", "  filter: 完了 = false", "calc: 金額 = sum", "CREATE TABLE タスク (", "  view: TEXT", ")", "```"].join("\n"));
    const body = withDatabaseOptions(block, { views }).split("\n").slice(1, -1).join("\n");
    expect(parseDatabaseBlock(body)).toMatchObject({ options: { views } });
  });

  it("replaces, adds and removes block-wide lines before the SQL or closing fence", () => {
    expect(withDatabaseOptions(block, { calc: null, widths: "名前 = 200" })).toBe(["```database", "view: board", "group: 状態", "widths: 名前 = 200", "CREATE TABLE タスク (", "  view: TEXT", ")", "```"].join("\n"));
    expect(withDatabaseOptions("```database\nfolder: .\n```", { views: [{ name: "a\nb", kind: "list", settings: {} }] })).toBe("```database\nfolder: .\nview: a b (list)\n```");
  });
});
