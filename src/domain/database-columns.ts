// Relation, rollup and formula columns of database views (domain).
//
// A relation column stores the titles of rows in another table (or notes in
// another folder), comma-separated like a multi-select. A rollup column
// summarizes one property of those related rows. A formula column computes a
// value from the row's own properties. Rollups and formulas are not stored:
// they are added to each loaded page here, so sorting, filtering and every
// view treat them like other read-only columns.

import type { DatabaseColumn, DatabaseRow, DatabaseSource, DatabaseTable } from "../contracts/contracts";
import type { DatabaseOptions } from "./database-block";
import { compileFormula, runFormula, type FormulaValue } from "./database-formula";
import { CALCULATIONS, MULTI_KINDS, aggregate, columnKind, isChecked, noteTitle, splitValues, titleColumn } from "./database-view";

/** `name = expression` of one formula column. */
interface FormulaColumn { name: string; expression: string }
/** `column -> target [<- back]` of one relation column; `back` is the target's column that links back. */
interface RelationColumn { column: string; target: string; back?: string }
/** `name = relation.property calculation` of one rollup column. */
interface RollupColumn { name: string; relation: string; property: string; calculation: string }

/** How a rollup summarizes the related rows' property. */
export const ROLLUPS = ["show", "showUnique", ...CALCULATIONS] as const;

/** Text a computed cell shows when its formula or rollup fails. */
export const COMPUTED_ERROR = "#ERROR";

/** Read a `formula:` line; null without a name and `=`. */
export function parseFormulaLine(line: string): FormulaColumn | null {
  const at = line.indexOf("=");
  const name = line.slice(0, at).trim();
  return at > 0 && name ? { name, expression: line.slice(at + 1).trim() } : null;
}

/** Read a `relation:` line, `column -> target` with an optional `<- back`; null without `->`. */
export function parseRelationLine(line: string): RelationColumn | null {
  const match = /^\s*(.+?)\s*->\s*(.+?)(?:\s*<-\s*(.+?))?\s*$/.exec(line);
  if (!match) return null;
  return match[3] ? { column: match[1], target: match[2], back: match[3] } : { column: match[1], target: match[2] };
}

/**
 * Cells that keep a two-way relation in step: after `row` (titled `title`)
 * changes its links from `before` to `after`, each target row that was linked
 * or unlinked gets its `back` column with `title` added or removed.
 */
export function backLinks(target: DatabaseTable, back: string, title: string, before: readonly string[], after: readonly string[]): Array<{ id: string; value: string }> {
  if (!title) return [];
  return target.rows.flatMap((row) => {
    const name = rowTitle(target, row);
    const linked = after.includes(name);
    if (linked === before.includes(name)) return [];
    const others = splitValues(row.cells[back]).filter((value) => value !== title);
    return [{ id: row.id, value: (linked ? [...others, title] : others).join(", ") }];
  });
}

/** Read a `rollup:` line; null unless it names a relation, a property and a known calculation. */
export function parseRollupLine(line: string): RollupColumn | null {
  const match = /^\s*(.+?)\s*=\s*(.+?)\.(.+?)\s+([A-Za-z]+)\s*$/.exec(line);
  const calculation = ROLLUPS.find((name) => name.toLowerCase() === match?.[4].toLowerCase());
  return match && calculation ? { name: match[1], relation: match[2], property: match[3], calculation } : null;
}

/** The source a relation target names: a table in the same SQLite file, or a folder of notes. */
export function relationSource(source: DatabaseSource, target: string): DatabaseSource {
  return source.kind === "sqlite" ? { kind: "sqlite", path: source.path, table: target, schema: null } : { kind: "folder", path: target };
}

/** Title other rows use to link to this row: the note name in a folder, else its title cell. */
export function rowTitle(table: DatabaseTable, row: DatabaseRow): string {
  if (row.path) return noteTitle(row.path);
  const title = titleColumn(table);
  return (title && row.cells[title]) || "";
}


/** Typed value of a stored cell for formulas: numbers, checkboxes as booleans, several values as a list, empty as "". */
function typedValue(column: DatabaseColumn, rows: readonly DatabaseRow[], value: string): FormulaValue {
  const kind = columnKind(column, rows);
  if (kind === "checkbox") return isChecked(value);
  if (MULTI_KINDS.includes(kind)) return splitValues(value);
  const computed = kind === "formula" || kind === "rollup";
  if (computed && /^(true|false)$/.test(value)) return value === "true";
  if ((kind === "number" || computed) && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return value;
}

/** One rollup over the related rows' values: `show` lists them, the rest count or total like the table footer. */
function rollupValue(values: readonly string[], calculation: string): string {
  if (calculation === "show") return values.filter(Boolean).join(", ");
  if (calculation === "showUnique") return [...new Set(values.filter(Boolean))].join(", ");
  return aggregate(values, calculation);
}

/**
 * The page with relation columns marked (and added when no row has them yet),
 * then rollup and formula columns appended in that order, so formulas can use
 * rollups and earlier formulas. `related` holds each relation target's rows.
 * `errors` has the first failure of each computed column.
 */
export function computedTable(table: DatabaseTable, options: Pick<DatabaseOptions, "relation" | "rollup" | "formula">, related: ReadonlyMap<string, DatabaseTable>, now: Date): { table: DatabaseTable; errors: Map<string, string> } {
  const errors = new Map<string, string>();
  const relations = (options.relation ?? []).map(parseRelationLine).filter((item): item is RelationColumn => item !== null);
  const columns: DatabaseColumn[] = table.columns.map((column) => (relations.some((relation) => relation.column === column.name) ? { ...column, kind: "TEXT_RELATION" } : column));
  for (const relation of relations) if (!columns.some((column) => column.name === relation.column)) columns.push({ name: relation.column, editable: true, kind: "TEXT_RELATION" });
  const rows: DatabaseRow[] = table.rows.map((row) => ({ ...row, cells: { ...row.cells } }));
  /** Add a computed column unless a stored one already has the name. */
  const addColumn = (name: string, kind: "FORMULA" | "ROLLUP") => {
    if (columns.some((column) => column.name === name)) {
      errors.set(name, "a column with this name already exists");
      return false;
    }
    columns.push({ name, editable: false, kind });
    return true;
  };
  for (const line of options.rollup ?? []) {
    const rollup = parseRollupLine(line);
    if (!rollup || !addColumn(rollup.name, "ROLLUP")) continue;
    const relation = relations.find((item) => item.column === rollup.relation);
    const target = relation ? related.get(relation.target) : undefined;
    if (!target) errors.set(rollup.name, `no related table for "${rollup.relation}"`);
    const byTitle = new Map(target?.rows.map((row) => [rowTitle(target, row), row]));
    for (const row of rows) {
      const linked = splitValues(row.cells[rollup.relation]).map((title) => byTitle.get(title)).filter((item): item is DatabaseRow => item !== undefined);
      row.cells[rollup.name] = target ? rollupValue(linked.map((item) => (rollup.property === "title" && !(rollup.property in item.cells) ? rowTitle(target, item) : item.cells[rollup.property] ?? "")), rollup.calculation) : COMPUTED_ERROR;
    }
  }
  for (const line of options.formula ?? []) {
    const formula = parseFormulaLine(line);
    if (!formula || !addColumn(formula.name, "FORMULA")) continue;
    const compiled = compileFormula(formula.expression);
    const readable = [...columns];
    for (const row of rows) {
      /** A property of this row, typed for the formula. */
      const read = (name: string) => {
        const column = readable.find((item) => item.name === name);
        return column ? typedValue(column, rows, row.cells[name] ?? "") : undefined;
      };
      const result = runFormula(compiled, read, now, row.id);
      if ("error" in result && !errors.has(formula.name)) errors.set(formula.name, result.error);
      row.cells[formula.name] = "value" in result ? result.value : COMPUTED_ERROR;
    }
  }
  return { table: { ...table, columns, rows }, errors };
}
