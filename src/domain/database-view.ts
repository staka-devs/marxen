// Rules shared by every database view: typed columns, filtering, sorting,
// grouping and the calendar grid (domain). Rows come from the native side
// already capped; everything here is pure and works on one loaded page.

import type { DatabaseColumn, DatabaseRow, DatabaseTable } from "../contracts/contracts";
import type { DatabaseOptionUpdate, DatabaseOptions } from "./database-block";

/** How a column's values are edited and compared; the add-column menu lists them in this order. */
export const COLUMN_KINDS = ["text", "number", "select", "multiSelect", "date", "checkbox", "url", "email", "phone"] as const;
/** How a column's values are edited and compared. */
export type ColumnKind = typeof COLUMN_KINDS[number];

/** Colors given to select options, as Notion does: the same value always gets the same color. */
export const OPTION_COLORS = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"] as const;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

/** Kind from the declared SQLite type, or from the values when there is none (note folders). */
export function columnKind(column: DatabaseColumn, rows: readonly DatabaseRow[]): ColumnKind {
  const declared = column.kind.toUpperCase();
  if (/MULTI_?SELECT|TAGS/.test(declared)) return "multiSelect";
  if (/SELECT|STATUS/.test(declared)) return "select";
  if (/URL/.test(declared)) return "url";
  if (/EMAIL/.test(declared)) return "email";
  if (/PHONE/.test(declared)) return "phone";
  if (/BOOL/.test(declared)) return "checkbox";
  if (/DATE|TIME/.test(declared)) return "date";
  if (/INT|REAL|NUM|FLOA|DOUB|DEC/.test(declared)) return "number";
  if (declared !== "") return "text";
  const values = rows.map((row) => row.cells[column.name] ?? "").filter((value) => value !== "");
  if (values.length === 0) return "text";
  if (values.every((value) => /^(true|false)$/i.test(value))) return "checkbox";
  if (values.every((value) => ISO_DATE.test(value))) return "date";
  return values.every((value) => value.trim() !== "" && Number.isFinite(Number(value))) ? "number" : "text";
}

/** Options of a multi-select cell, which stores them comma-separated (options never contain commas). */
export function splitValues(value: string | undefined): string[] {
  return (value ?? "").split(",").map((part) => part.trim()).filter(Boolean);
}

/** Every option used in a select or multi-select column, in first-seen order. */
export function columnOptions(table: DatabaseTable, column: string): string[] {
  return [...new Set(table.rows.flatMap((row) => splitValues(row.cells[column])))];
}

/** Stable color for an option: a hash of its text picks one of `OPTION_COLORS`. */
export function optionColor(value: string): typeof OPTION_COLORS[number] {
  let hash = 0;
  for (const char of value) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return OPTION_COLORS[hash % OPTION_COLORS.length];
}

/** True for checked cells: `true`, `1`, `yes` (any case). */
export function isChecked(value: string | undefined): boolean {
  return /^(true|1|yes)$/i.test((value ?? "").trim());
}

/** Column whose value names a row: a title-like name, else the first editable text column. */
export function titleColumn(table: DatabaseTable): string | null {
  const preferred = table.columns.find((column) => /^(title|name|名前|タイトル|題名|件名)$/i.test(column.name));
  if (preferred) return preferred.name;
  return table.columns.find((column) => column.editable && columnKind(column, table.rows) === "text")?.name ?? null;
}

/** Column `preferred` if it exists, else the first column the predicate accepts. */
function pickColumn(table: DatabaseTable, preferred: string | undefined, accept: (column: DatabaseColumn) => boolean): string | null {
  if (preferred && table.columns.some((column) => column.name === preferred)) return preferred;
  return table.columns.find(accept)?.name ?? null;
}

const STATUS_NAME = /^(status|state|状態|ステータス|段階)$/i;

/** Columns a board can group by: editable selects, then other editable text columns except the title (a status-like name always counts). */
export function groupColumns(table: DatabaseTable): string[] {
  const title = titleColumn(table);
  const editable = table.columns.filter((column) => column.editable && (column.name !== title || STATUS_NAME.test(column.name)));
  return [
    ...editable.filter((column) => columnKind(column, table.rows) === "select"),
    ...editable.filter((column) => columnKind(column, table.rows) === "text"),
  ].map((column) => column.name);
}

/** Board columns: the `group:` column, a status-like column, or the first select or text column. */
export function groupColumn(table: DatabaseTable, preferred?: string): string | null {
  const candidates = groupColumns(table);
  if (preferred && candidates.includes(preferred)) return preferred;
  return candidates.find((name) => STATUS_NAME.test(name)) ?? candidates[0] ?? null;
}

/** Calendar day: the `date:` column, or the first date column. */
export function dateColumn(table: DatabaseTable, preferred?: string): string | null {
  return pickColumn(table, preferred, (column) => columnKind(column, table.rows) === "date");
}

/** Compare two cell values as numbers when both are numeric, else as text. */
function compareValues(a: string, b: string): number {
  const x = Number(a);
  const y = Number(b);
  if (a.trim() !== "" && b.trim() !== "" && Number.isFinite(x) && Number.isFinite(y)) return x - y;
  return a.localeCompare(b, "ja");
}

/** A block filter `column op value`. */
export interface DatabaseFilter { column: string; op: string; value: string }
/** A block sort `column [asc|desc]`. */
export interface DatabaseSort { column: string; descending: boolean }

/** Read a block filter; null when it is empty or unreadable. */
export function parseFilter(filter: string | undefined): DatabaseFilter | null {
  const match = /^\s*(.+?)\s*(!=|=|~|>=|<=|>|<)\s*(.*?)\s*$/.exec(filter ?? "");
  return match ? { column: match[1], op: match[2], value: match[3] } : null;
}

/** Read a block sort; null when it is empty. */
export function parseSort(sort: string | undefined): DatabaseSort | null {
  const match = /^\s*(.+?)(?:\s+(asc|desc))?\s*$/i.exec(sort ?? "");
  return match ? { column: match[1], descending: match[2]?.toLowerCase() === "desc" } : null;
}

/** Test one row against `column op value`; an unreadable filter keeps every row. */
function matchesFilter(row: DatabaseRow, filter: string): boolean {
  const parsed = parseFilter(filter);
  if (!parsed) return true;
  const { column, op, value: expected } = parsed;
  const value = row.cells[column] ?? "";
  const order = compareValues(value, expected);
  switch (op) {
    case "=": return value === expected;
    case "!=": return value !== expected;
    case "~": return value.toLowerCase().includes(expected.toLowerCase());
    case ">": return order > 0;
    case "<": return order < 0;
    case ">=": return order >= 0;
    default: return order <= 0;
  }
}

/** Indexes of the rows to show: block filter, then free-text search, then `column [asc|desc]` sort. */
export function visibleRows(table: DatabaseTable, options: { filter?: string; search?: string; sort?: string }): number[] {
  const search = options.search?.trim().toLowerCase() ?? "";
  const indexes = table.rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => !options.filter || matchesFilter(row, options.filter))
    .filter(({ row }) => search === "" || Object.values(row.cells).concat(row.path ?? "").some((value) => value.toLowerCase().includes(search)))
    .map(({ index }) => index);
  const sort = parseSort(options.sort);
  if (!sort) return indexes;
  const { column } = sort;
  const sign = sort.descending ? -1 : 1;
  // Empty values always sink to the end, whatever the direction.
  return indexes.sort((a, b) => {
    const x = table.rows[a].cells[column] ?? "";
    const y = table.rows[b].cells[column] ?? "";
    if (x === "" || y === "") return (x === "" ? 1 : 0) - (y === "" ? 1 : 0);
    return sign * compareValues(x, y);
  });
}

/** Group row indexes by one column's value, in first-seen order, with the empty value last. */
export function groupRows(table: DatabaseTable, rows: readonly number[], column: string): Array<[string, number[]]> {
  const groups = new Map<string, number[]>();
  for (const index of rows) {
    const value = table.rows[index].cells[column] ?? "";
    groups.set(value, [...(groups.get(value) ?? []), index]);
  }
  const empty = groups.get("");
  groups.delete("");
  return [...groups, ...(empty ? [["", empty] as [string, number[]]] : [])];
}

/** `YYYY-MM` of the first dated row, or of `today`. */
export function initialMonth(table: DatabaseTable, column: string, today: Date): string {
  const first = table.rows.map((row) => row.cells[column] ?? "").find((value) => ISO_DATE.test(value));
  return first ? first.slice(0, 7) : `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`;
}

/** Month `YYYY-MM` shifted by `delta` months. */
export function shiftMonth(month: string, delta: number): string {
  const [year, index] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, index - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Weeks (Monday first) covering the month, as `YYYY-MM-DD` days; days outside the month included. */
export function monthGrid(month: string): string[][] {
  const [year, index] = month.split("-").map(Number);
  const first = new Date(Date.UTC(year, index - 1, 1));
  const start = new Date(first);
  start.setUTCDate(1 - ((first.getUTCDay() + 6) % 7));
  const weeks: string[][] = [];
  const day = new Date(start);
  do {
    const week: string[] = [];
    for (let offset = 0; offset < 7; offset += 1) {
      week.push(day.toISOString().slice(0, 10));
      day.setUTCDate(day.getUTCDate() + 1);
    }
    weeks.push(week);
  } while (day.getUTCMonth() === index - 1);
  return weeks;
}

/** Option changes that keep a renamed column's sort, filter, board, calendar and hidden roles. */
export function renamedColumnOptions(options: DatabaseOptions, from: string, to: string): DatabaseOptionUpdate {
  const update: DatabaseOptionUpdate = {};
  const sort = parseSort(options.sort);
  if (sort?.column === from) update.sort = sort.descending ? `${to} desc` : to;
  const filter = parseFilter(options.filter);
  if (filter?.column === from) update.filter = `${to} ${filter.op} ${filter.value}`;
  if (options.group === from) update.group = to;
  if (options.date === from) update.date = to;
  if (options.hide?.includes(from)) update.hide = options.hide.map((name) => (name === from ? to : name)).join(", ");
  return update;
}

/** Note file name without folders or the Markdown extension. */
export function noteTitle(path: string): string {
  return (path.split("/").at(-1) ?? path).replace(/\.(md|markdown)$/i, "");
}
