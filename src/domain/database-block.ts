// Embedded database view blocks (domain).
//
// A fenced `database` block names where its rows come from and how to show them:
//
//   sqlite: data/tasks.db    (a SQLite file inside the workspace)
//   table: tasks             (SQLite table; default: the CREATE TABLE name, else `items`)
//   folder: tasks            (or: Markdown notes; frontmatter keys are columns)
//   view: 進行中 (board)     (one line per view the user added, `name (layout)` or a bare layout:
//                            table | board | gallery | list | calendar | timeline | chart | form;
//                            the view's own settings follow it, indented)
//     group: status          (board columns; table, list and chart groups)
//     date: due              (calendar day, timeline start)
//     end: finish            (timeline end)
//     sort: due desc, name   (columns in order, each optionally asc/desc)
//     filter: status != done; due < 2027-01-01 || flag = 1
//                            (`;` all of a group, `||` any group: = != ~ (contains) !~ ^= (starts) $= (ends) > < >= <=)
//     hide: memo, url        (columns the view leaves out)
//     chart: price sum       (chart bars: count rows, or a calculation of a column, per group)
//   Unindented view settings (older blocks) belong to the first view.
//   calc: price = sum        (table footer: count, filled, empty, unique, sum, average, min, max)
//   template: status = todo  (cells every new row starts with)
//   colors: done = green     (select option colors)
//   format: price = yen      (number: comma, percent, yen, dollar, euro, bar; date: full, short, relative)
//   widths: name = 240       (column widths in pixels)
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

/** Settings each view keeps for itself, written indented under its `view:` line. */
export const VIEW_KEYS = ["group", "date", "end", "sort", "filter", "hide", "chart"] as const;
/** One per-view setting. */
export type ViewKey = typeof VIEW_KEYS[number];

/** One view the user added to the database: its name, layout and own settings as written. */
export interface DatabaseViewConfig {
  /** Tab name; empty shows the layout's name. */
  name: string;
  kind: DatabaseViewKind;
  settings: Partial<Record<ViewKey, string>>;
}

/** How the block asks its rows to be shown; every field is optional in the block. */
export interface DatabaseOptions {
  /** Views in tab order; never empty. The fields below hold the first view's settings. */
  views: DatabaseViewConfig[];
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
/** Keys written as one line for the whole block. */
type LineKey = "calc" | "template" | "colors" | "format" | "widths";

/** Parsed block: a source to query and how to show it, or a message for the error box. */
type DatabaseBlock = { ok: true; source: DatabaseSource; options: DatabaseOptions } | { ok: false; message: string };

const CREATE_TABLE = /^\s*CREATE\s+TABLE\b/i;

/** Table name a `CREATE TABLE` statement defines, quoted or bare. */
function createdTable(sql: string): string | null {
  const match = /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([^\s(]+))/i.exec(sql);
  return match ? (match[1] ?? match[2] ?? match[3] ?? match[4]) : null;
}

/**
 * Settings the database UI saves back into its block; null or "" removes the line.
 * `views` rewrites every view line, older unindented view settings included.
 */
export type DatabaseOptionUpdate = Partial<Record<LineKey, string | null> & Record<ListKey, string[] | null>> & { views?: DatabaseViewConfig[] };

/** `view:` line text for one view. */
function viewLine(view: DatabaseViewConfig): string {
  const name = view.name.replace(/[\r\n]+/g, " ").trim();
  return `view: ${name ? `${name} (${view.kind})` : view.kind}`;
}

/** Block lines for views: each `view:` line with its settings indented under it. */
function viewLines(views: readonly DatabaseViewConfig[]): string[] {
  return views.flatMap((view) => [viewLine(view), ...VIEW_KEYS.flatMap((key) => view.settings[key] ? [`  ${key}: ${view.settings[key]!.replace(/[\r\n]+/g, " ")}`] : [])]);
}

/** Read `name (layout)`, a bare layout, or a bare name as one view. */
function parseViewLine(value: string): DatabaseViewConfig {
  const named = /^(.*?)\s*\(\s*([A-Za-z]+)\s*\)$/.exec(value);
  /** The layout for a written word, when it names one. */
  const layout = (word: string) => (DATABASE_VIEWS as readonly string[]).find((kind) => kind === word.toLowerCase()) as DatabaseViewKind | undefined;
  if (named && layout(named[2])) return { name: named[1], kind: layout(named[2])!, settings: {} };
  return layout(value) ? { name: "", kind: layout(value)!, settings: {} } : { name: value, kind: "table", settings: {} };
}

/** A `key: value` line split into its lowercased key, value and indentation. */
function keyLine(line: string): { key: string; value: string; indented: boolean } | null {
  const match = /^(\s*)([A-Za-z]+)\s*:\s*(.*?)\s*$/.exec(line);
  return match ? { key: match[2].toLowerCase(), value: match[3], indented: match[1].length > 0 } : null;
}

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
  const { views, ...keys } = update;
  if (views) {
    // Views own every `view:` line, the settings under them and older unindented view settings.
    let at = -1;
    let inView = false;
    for (let index = start; index < end;) {
      const line = keyLine(lines[index]);
      const isView = line?.key === "view";
      if (isView) inView = true;
      else if (!line?.indented) inView = false;
      if (isView || (line && (VIEW_KEYS as readonly string[]).includes(line.key) && (inView || !line.indented))) {
        lines.splice(index, 1);
        end -= 1;
        if (at < 0) at = index;
      } else index += 1;
    }
    const next = viewLines(views);
    lines.splice(at < 0 ? end : at, 0, ...next);
    end += next.length;
  }
  for (const [key, value] of Object.entries(keys)) {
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

/** One view's layout and settings in the shape `DatabaseOptions` shows them. */
function settingsOf(view: DatabaseViewConfig): Pick<DatabaseOptions, "view" | ViewKey> {
  const { settings } = view;
  return {
    view: view.kind,
    group: settings.group, date: settings.date, end: settings.end, sort: settings.sort,
    filter: settings.filter, chart: settings.chart,
    hide: settings.hide?.split(",").map((name) => name.trim()).filter(Boolean),
  };
}

/** Options showing the view at `index`, keeping every block-wide setting. */
export function optionsForView(options: DatabaseOptions, index: number): DatabaseOptions {
  return { ...options, ...settingsOf(options.views[index] ?? options.views[0]) };
}

/** Read the block's `key: value` lines and optional trailing SQL into a source and view options. */
export function parseDatabaseBlock(text: string, t: Translator = japaneseTranslator): DatabaseBlock {
  const lines = text.split(/\r?\n/);
  const sqlStart = lines.findIndex((line) => CREATE_TABLE.test(line));
  const schema = sqlStart < 0 ? null : lines.slice(sqlStart).join("\n").trim();
  const fields = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const views: DatabaseViewConfig[] = [];
  /** Unindented view settings of older blocks, given to the first view. */
  const loose: DatabaseViewConfig["settings"] = {};
  for (const text of sqlStart < 0 ? lines : lines.slice(0, sqlStart)) {
    const line = keyLine(text);
    if (!line) continue;
    const { key, value } = line;
    if (key === "view") {
      views.push(parseViewLine(value));
      continue;
    }
    if ((VIEW_KEYS as readonly string[]).includes(key)) {
      const owner = line.indented && views.length ? views[views.length - 1].settings : loose;
      if (value) owner[key as ViewKey] = value;
      continue;
    }
    fields.set(key, value);
    if (value) lists.set(key, [...(lists.get(key) ?? []), value]);
  }
  if (!views.length) views.push({ name: "", kind: "table", settings: {} });
  views[0].settings = { ...loose, ...views[0].settings };
  const options: DatabaseOptions = {
    ...settingsOf(views[0]),
    views,
    calc: fields.get("calc") || undefined,
    template: fields.get("template") || undefined,
    colors: fields.get("colors") || undefined,
    format: fields.get("format") || undefined,
    widths: fields.get("widths") || undefined,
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
