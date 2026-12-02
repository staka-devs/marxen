// Rules shared by every database view: typed columns, filtering, sorting,
// grouping and the calendar grid (domain). Rows come from the native side
// already capped; everything here is pure and works on one loaded page.

import type { DatabaseColumn, DatabaseRow, DatabaseTable } from "../contracts/contracts";
import type { DatabaseOptionUpdate, DatabaseOptions } from "./database-block";
import { renamedFormula } from "./database-formula";

/** How a column's values are edited and compared; the add-column menu lists them in this order. */
export const COLUMN_KINDS = ["text", "number", "select", "multiSelect", "date", "checkbox", "url", "email", "phone", "relation", "formula", "rollup", "createdTime", "editedTime"] as const;
/** How a column's values are edited and compared. */
export type ColumnKind = typeof COLUMN_KINDS[number];
/** Kinds whose values are computed in the view rather than stored. */
export const COMPUTED_KINDS: readonly ColumnKind[] = ["formula", "rollup"];
/** Kinds the database fills in itself; people never type them. */
export const STAMP_KINDS: readonly ColumnKind[] = ["createdTime", "editedTime"];

/** Colors given to select options, as Notion does: the same value always gets the same color. */
export const OPTION_COLORS = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"] as const;
/** One option color. */
type OptionColor = typeof OPTION_COLORS[number];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

/** Kind from the declared SQLite type, or from the values when there is none (note folders). */
export function columnKind(column: DatabaseColumn, rows: readonly DatabaseRow[]): ColumnKind {
  const declared = column.kind.toUpperCase();
  if (declared === "FORMULA") return "formula";
  if (declared === "ROLLUP") return "rollup";
  if (/CREATED_TIME/.test(declared)) return "createdTime";
  if (/EDITED_TIME/.test(declared)) return "editedTime";
  if (/RELATION/.test(declared)) return "relation";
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

/**
 * A select or multi-select cell with one option renamed to `to`, or removed
 * when `to` is "". A multi-select keeps its other options and never repeats one.
 */
export function replacedOption(value: string | undefined, from: string, to: string, multi: boolean): string {
  if (!multi) return value === from ? to : value ?? "";
  return [...new Set(splitValues(value).map((option) => (option === from ? to : option)).filter(Boolean))].join(", ");
}

/** `key = value` pairs of a `calc:`, `template:` or `colors:` line, separated by `;`. */
export function parsePairs(text: string | undefined): Array<[string, string]> {
  return (text ?? "").split(";").flatMap((part) => {
    const at = part.indexOf("=");
    const key = part.slice(0, at).trim();
    return at > 0 && key ? [[key, part.slice(at + 1).trim()] as [string, string]] : [];
  });
}

/** Pairs written back as one line; null when there are none, which removes the line. */
export function formatPairs(pairs: ReadonlyArray<[string, string]>): string | null {
  return pairs.length ? pairs.map(([key, value]) => `${key} = ${value}`).join("; ") : null;
}

/** Color for an option: the `colors:` choice, else a hash of its text picks one of `OPTION_COLORS`. */
export function optionColor(value: string, colors?: string): OptionColor {
  const chosen = parsePairs(colors).find(([option]) => option === value)?.[1];
  if (chosen && (OPTION_COLORS as readonly string[]).includes(chosen)) return chosen as OptionColor;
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

/** One condition of a block filter, `column op value`. */
export interface DatabaseFilter { column: string; op: string; value: string }
/** A block sort `column [asc|desc]`. */
interface DatabaseSort { column: string; descending: boolean }

/** Read the conditions of a block filter, separated by `;`; unreadable ones are left out. */
export function parseFilters(filter: string | undefined): DatabaseFilter[] {
  return (filter ?? "").split(";").flatMap((part) => {
    const match = /^\s*(.+?)\s*(!=|=|~|>=|<=|>|<)\s*(.*?)\s*$/.exec(part);
    return match ? [{ column: match[1], op: match[2], value: match[3] }] : [];
  });
}

/** Conditions written back as one `filter:` line; null when there are none. */
export function formatFilters(filters: readonly DatabaseFilter[]): string | null {
  return filters.length ? filters.map(({ column, op, value }) => `${column} ${op} ${value}`.trimEnd()).join("; ") : null;
}

/** Read a block sort; null when it is empty. */
export function parseSort(sort: string | undefined): DatabaseSort | null {
  const match = /^\s*(.+?)(?:\s+(asc|desc))?\s*$/i.exec(sort ?? "");
  return match ? { column: match[1], descending: match[2]?.toLowerCase() === "desc" } : null;
}

/** Test one row against every condition of a filter; an unreadable filter keeps every row. */
function matchesFilter(row: DatabaseRow, filter: string): boolean {
  return parseFilters(filter).every((condition) => matchesCondition(row, condition));
}

/** Test one row against `column op value`. */
function matchesCondition(row: DatabaseRow, { column, op, value: expected }: DatabaseFilter): boolean {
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
  const filters = parseFilters(options.filter);
  if (filters.some(({ column }) => column === from)) update.filter = formatFilters(filters.map((filter) => (filter.column === from ? { ...filter, column: to } : filter)));
  if (options.group === from) update.group = to;
  if (options.date === from) update.date = to;
  if (options.end === from) update.end = to;
  if (options.hide?.includes(from)) update.hide = options.hide.map((name) => (name === from ? to : name)).join(", ");
  for (const key of ["calc", "template"] as const) {
    const pairs = parsePairs(options[key]);
    if (pairs.some(([column]) => column === from)) update[key] = formatPairs(pairs.map(([column, value]) => [column === from ? to : column, value]));
  }
  const formulas = options.formula?.map((line) => {
    const at = line.indexOf("=");
    const name = line.slice(0, at).trim();
    return `${name === from ? to : name} = ${renamedFormula(line.slice(at + 1).trim(), from, to)}`;
  });
  if (formulas && formulas.join("\n") !== options.formula?.join("\n")) update.formula = formulas;
  const relations = options.relation?.map((line) => line.replace(/^\s*(.+?)\s*->/, (whole, name: string) => (name === from ? `${to} ->` : whole)));
  if (relations && relations.join("\n") !== options.relation?.join("\n")) update.relation = relations;
  const rollups = options.rollup?.map((line) => line.replace(/^\s*(.+?)\s*=\s*(.+?)\./, (_whole, name: string, relation: string) => `${name === from ? to : name} = ${relation === from ? to : relation}.`));
  if (rollups && rollups.join("\n") !== options.rollup?.join("\n")) update.rollup = rollups;
  return update;
}

/** Footer calculations offered for every column, as in Notion's "Calculate". */
export const CALCULATIONS = ["count", "filled", "empty", "unique", "sum", "average", "min", "max"] as const;

/** Result of one footer calculation over the shown rows. */
export function calculate(table: DatabaseTable, rows: readonly number[], column: string, calculation: string): string {
  return aggregate(rows.map((index) => table.rows[index].cells[column] ?? ""), calculation);
}

/** One footer or rollup calculation over cell texts; numeric ones skip non-numbers and give "" for none. */
export function aggregate(values: readonly string[], calculation: string): string {
  const filled = values.filter((value) => value.trim() !== "");
  const numbers = filled.map(Number).filter(Number.isFinite);
  /** Text of a number, rounded to two places. */
  const text = (value: number) => String(Math.round(value * 100) / 100);
  switch (calculation) {
    case "count": return String(values.length);
    case "filled": return String(filled.length);
    case "empty": return String(values.length - filled.length);
    case "unique": return String(new Set(filled).size);
    case "sum": return numbers.length ? text(numbers.reduce((sum, value) => sum + value, 0)) : "";
    case "average": return numbers.length ? text(numbers.reduce((sum, value) => sum + value, 0) / numbers.length) : "";
    case "min": return numbers.length ? text(Math.min(...numbers)) : filled.length ? [...filled].sort((a, b) => a.localeCompare(b, "ja"))[0] : "";
    case "max": return numbers.length ? text(Math.max(...numbers)) : filled.length ? [...filled].sort((a, b) => b.localeCompare(a, "ja"))[0] : "";
    default: return "";
  }
}

/** One row on the timeline: its day offset from the first shown day and how many days it spans. */
interface TimelineBar { row: number; offset: number; span: number }

/** Days shown on a timeline at most, so a stray far-off date cannot make it endless. */
const MAX_TIMELINE_DAYS = 366;

/**
 * Lay rows out on a timeline from their start (`start` column) to their end
 * (`end` column, or the start). Rows without a start date are left out; an end
 * before the start counts as the start. The days run from the earliest start
 * to the latest end, capped at `MAX_TIMELINE_DAYS`.
 */
export function timelineBars(table: DatabaseTable, rows: readonly number[], start: string, end?: string): { days: string[]; bars: TimelineBar[] } {
  /** Days since the epoch of a `YYYY-MM-DD` value, or null. */
  const dayNumber = (value: string | undefined) => (value && ISO_DATE.test(value) ? Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10))) / 86_400_000 : null);
  const spans = rows.flatMap((row) => {
    const from = dayNumber(table.rows[row].cells[start]);
    if (from === null) return [];
    const to = Math.max(from, (end ? dayNumber(table.rows[row].cells[end]) : null) ?? from);
    return [{ row, from, to }];
  });
  if (spans.length === 0) return { days: [], bars: [] };
  const first = Math.min(...spans.map(({ from }) => from));
  const last = Math.min(Math.max(...spans.map(({ to }) => to)), first + MAX_TIMELINE_DAYS - 1);
  const days = Array.from({ length: last - first + 1 }, (_, index) => new Date((first + index) * 86_400_000).toISOString().slice(0, 10));
  const bars = spans.filter(({ from }) => from <= last).map(({ row, from, to }) => ({ row, offset: from - first, span: Math.min(to, last) - from + 1 }));
  return { days, bars };
}

/** Note file name without folders or the Markdown extension. */
export function noteTitle(path: string): string {
  return (path.split("/").at(-1) ?? path).replace(/\.(md|markdown)$/i, "");
}
