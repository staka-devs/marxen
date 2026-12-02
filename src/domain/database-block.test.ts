import { describe, expect, it } from "vitest";
import { parseDatabaseBlock, withDatabaseOptions } from "./database-block";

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

describe("withDatabaseOptions", () => {
  const block = ["```database", "view: table", "sort: 期限", "CREATE TABLE タスク (", "  view: TEXT", ")", "```"].join("\n");

  it("replaces, adds and removes option lines before the SQL and keeps the rest", () => {
    expect(withDatabaseOptions(block, { view: "board", group: "状態", sort: null })).toBe(["```database", "view: board", "group: 状態", "CREATE TABLE タスク (", "  view: TEXT", ")", "```"].join("\n"));
    expect(parseDatabaseBlock(withDatabaseOptions(block, { sort: "期限 desc" }).split("\n").slice(1, -1).join("\n"))).toMatchObject({ options: { sort: "期限 desc" } });
  });

  it("adds options before the closing fence of a block without SQL", () => {
    expect(withDatabaseOptions("```database\nfolder: .\n```", { date: "日付" })).toBe("```database\nfolder: .\ndate: 日付\n```");
    expect(withDatabaseOptions("folder: .", { view: "list\nsqlite: x.db" })).toBe("folder: .\nview: list sqlite: x.db");
  });
});
