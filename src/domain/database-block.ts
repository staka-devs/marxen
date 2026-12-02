// Embedded database view blocks (domain).
//
// A fenced `database` block names where its rows come from and how to show them:
//
//   sqlite: data/tasks.db    (a SQLite file inside the workspace)
//   table: tasks             (SQLite table; default: the CREATE TABLE name, else `items`)
//   folder: tasks            (or: Markdown notes; frontmatter keys are columns)
//   view: board              (table | board | gallery | list | calendar | timeline | chart | form)
//   group: status            (board columns; table, list and chart groups)
//   date: due                (calendar day, timeline start)
//   end: finish              (timeline end)
//   sort: due desc, name     (columns in order, each optionally asc/desc)
//   filter: status != done; due < 2027-01-01 || flag = 1
//                            (`;` all of a group, `||` any group: = != ~ (contains) !~ ^= (starts) $= (ends) > < >= <=)
//   calc: price = sum        (table footer: count, filled, empty, unique, sum, average, min, max)
//   template: status = todo  (cells every new row starts with)
//   colors: done = green     (select option colors)
//   format: price = yen      (number: comma, percent, yen, dollar, euro, bar; date: full, short, relative)
//   widths: name = 240       (column widths in pixels)
//   chart: price sum         (chart bars: count rows, or a calculation of a column, per group)
//   formula: total = prop("price") * prop("count")     (one line per formula column)
//   relation: owner -> people <- tasks                 (one line per relation column; `<- name` also links back)
//   rollup: hours = owner.estimate sum                 (one line per rollup column)
//   CREATE TABLE tasks (...) (optional SQL after the keys: creates the table when missing)
//
// Paths are relative to the document, or to the workspace root with `/`.

import type { DatabaseSource } from "../contracts/contracts";
import type { Translator } from "../contracts/localization";
import { japaneseTranslator } from "./localization";

/** Ways one database block can be shown. */
export const DATABASE_VIEWS = ["table", "board", "gallery", "list", "calendar", "timeline", "chart", "form"] as const;
/** One database view kind. */
export type DatabaseViewKind = typeof DATABASE_VIEWS[number];

/** How the block asks its rows to be shown; every field is optional in the block. */
export interface DatabaseOptions {
  view: DatabaseViewKind;
  /** Columns hidden from every view (`hide: a, b`). */
  hide?: string[];
  group?: string;
  date?: string;
  /** Timeline end column. */
  end?: string;
  sort?: string;
  filter?: string;
  /** Footer calculations `column = function; ...`. */
  calc?: string;
  /** Cells new rows start with, `column = value; ...`. */
  template?: string;
  /** Option colors `option = color; ...`. */
  colors?: string;
  /** Display formats `column = format; ...`. */
  format?: string;
  /** Column widths `column = pixels; ...`. */
  widths?: string;
  /** Chart bars `column calculation`; empty counts rows. */
  chart?: string;
  /** `name = expression` lines of formula columns. */
  formula?: string[];
  /** `column -> table or folder` lines of relation columns. */
  relation?: string[];
  /** `name = relation.property function` lines of rollup columns. */
  rollup?: string[];
}

/** Keys that may repeat, one line per column they define. */
const LIST_KEYS = ["formula", "relation", "rollup"] as const;
/** One repeatable key. */
type ListKey = typeof LIST_KEYS[number];
/** Keys written as one line. */
type LineKey = "view" | "sort" | "group" | "date" | "end" | "filter" | "hide" | "calc" | "template" | "colors" | "format" | "widths" | "chart";

/** Parsed block: a source to query and how to show it, or a message for the error box. */
type DatabaseBlock = { ok: true; source: DatabaseSource; options: DatabaseOptions } | { ok: false; message: string };

const CREATE_TABLE = /^\s*CREATE\s+TABLE\b/i;

/** Table name a `CREATE TABLE` statement defines, quoted or bare. */
function createdTable(sql: string): string | null {
  const match = /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([^\s(]+))/i.exec(sql);
  return match ? (match[1] ?? match[2] ?? match[3] ?? match[4]) : null;
}

/** View settings the database UI saves back into its block; null or "" removes the line. */
export type DatabaseOptionUpdate = Partial<Record<LineKey, string | null> & Record<ListKey, string[] | null>>;

/**
 * Block text with `key: value` lines replaced, added or removed. Works on the
 * fenced block (with ``` lines) or its body; new lines go before any SQL and
 * the closing fence, and every other line stays as written.
 */
export function withDatabaseOptions(text: string, update: DatabaseOptionUpdate): string {
  const lines = text.split("\n");
  const fenced = /^\s*(`{3,}|~{3,})/.test(lines[0] ?? "");
  const start = fenced ? 1 : 0;
  let end = lines.findIndex((line, index) => index >= start && (CREATE_TABLE.test(line) || (fenced && index > 0 && /^\s*(`{3,}|~{3,})\s*$/.test(line))));
  if (end < 0) end = lines.length;
  for (const [key, value] of Object.entries(update)) {
    const pattern = new RegExp(`^\\s*${key}\\s*:`, "i");
    const next = (Array.isArray(value) ? value : value ? [value] : []).map((item) => `${key}: ${item.replace(/[\r\n]+/g, " ")}`);
    // Every old line of the key goes; the new ones take the first one's place.
    let at = -1;
    for (let index = end - 1; index >= start; index -= 1) {
      if (!pattern.test(lines[index])) continue;
      lines.splice(index, 1);
      end -= 1;
      at = index;
    }
    if (at < 0) at = end;
    lines.splice(at, 0, ...next);
    end += next.length;
  }
  return lines.join("\n");
}

/** Read the block's `key: value` lines and optional trailing SQL into a source and view options. */
export function parseDatabaseBlock(text: string, t: Translator = japaneseTranslator): DatabaseBlock {
  const lines = text.split(/\r?\n/);
  const sqlStart = lines.findIndex((line) => CREATE_TABLE.test(line));
  const schema = sqlStart < 0 ? null : lines.slice(sqlStart).join("\n").trim();
  const fields = new Map<string, string>();
  const lists = new Map<string, string[]>();
  for (const line of sqlStart < 0 ? lines : lines.slice(0, sqlStart)) {
    const match = /^\s*([A-Za-z]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    fields.set(key, match[2]);
    if (match[2]) lists.set(key, [...(lists.get(key) ?? []), match[2]]);
  }
  const requested = fields.get("view")?.toLowerCase() ?? "table";
  const options: DatabaseOptions = {
    view: (DATABASE_VIEWS as readonly string[]).includes(requested) ? requested as DatabaseViewKind : "table",
    group: fields.get("group") || undefined,
    date: fields.get("date") || undefined,
    end: fields.get("end") || undefined,
    sort: fields.get("sort") || undefined,
    filter: fields.get("filter") || undefined,
    hide: fields.get("hide")?.split(",").map((name) => name.trim()).filter(Boolean),
    calc: fields.get("calc") || undefined,
    template: fields.get("template") || undefined,
    colors: fields.get("colors") || undefined,
    format: fields.get("format") || undefined,
    widths: fields.get("widths") || undefined,
    chart: fields.get("chart") || undefined,
  };
  for (const key of LIST_KEYS) if (lists.has(key)) options[key] = lists.get(key);
  const folder = fields.get("folder");
  // SQL alone is enough: it creates its table in the note folder's `database.db`.
  const sqlite = fields.get("sqlite") || (schema && folder === undefined ? "database.db" : undefined);
  if (folder !== undefined && sqlite === undefined) {
    if (schema) return { ok: false, message: t("CREATE TABLE は sqlite: のデータベースにだけ書けます。") };
    return { ok: true, source: { kind: "folder", path: folder }, options };
  }
  if (sqlite && folder === undefined) {
    if (!/\.(sqlite3?|db)$/i.test(sqlite)) return { ok: false, message: t("SQLite のファイル名は .sqlite、.sqlite3、.db で終えてください。") };
    const table = fields.get("table") || (schema ? createdTable(schema) : null) || "items";
    if (schema && createdTable(schema) !== table) return { ok: false, message: t("CREATE TABLE の表の名前を table: と同じにしてください。") };
    return { ok: true, source: { kind: "sqlite", path: sqlite, table, schema }, options };
  }
  return { ok: false, message: t("folder: か sqlite: のどちらか一つを書いてください。") };
}
