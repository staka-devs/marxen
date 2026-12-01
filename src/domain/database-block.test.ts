import { describe, expect, it } from "vitest";
import { parseDatabaseBlock } from "./database-block";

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
  });

  it("rejects missing, doubled or non-database sources", () => {
    expect(parseDatabaseBlock("").ok).toBe(false);
    expect(parseDatabaseBlock("folder: a\nsqlite: b.db").ok).toBe(false);
    expect(parseDatabaseBlock("sqlite: notes.md").ok).toBe(false);
  });
});
