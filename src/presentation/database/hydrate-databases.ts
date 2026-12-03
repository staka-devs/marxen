// Database views for fenced `database` blocks (presentation).
//
// Notion-style views over one source: table, board, gallery, list,
// calendar, timeline, chart and form, switched with tabs, with search,
// grouped filters, sorts, grouping, hidden properties, display formats,
// typed cells (including colored options and two-way relations), bulk
// edits, CSV copy and paste, and a row panel that edits every property from
// any view. Built with DOM APIs only (no
// HTML strings from data). Rows come from the injected viewer, which the shell
// binds to one document; without a viewer (browser demo) the block shows its
// source. With `save`, view settings chosen in the UI (tab, sort, filter,
// hidden properties, board and calendar columns) are written back into the
// block, so the block's text never needs to be edited by hand.

import type { DatabaseEdit, DatabaseSource, DatabaseTable } from "../../contracts/contracts";
import type { LabelKey, Translator } from "../../contracts/localization";
import { DATABASE_VIEWS, VIEW_KEYS, optionsForView, parseDatabaseBlock, type DatabaseOptionUpdate, type DatabaseOptions, type DatabaseViewConfig, type DatabaseViewKind, type ViewKey } from "../../domain/database-block";
import { COMPUTED_ERROR, ROLLUPS, backLinks, computedTable, parseFormulaLine, parseRelationLine, relationSource, rowTitle } from "../../domain/database-columns";
import { csvRecords, toCsv } from "../../domain/database-csv";
import { compileFormula } from "../../domain/database-formula";
import { CALCULATIONS, COLUMN_KINDS, COMPUTED_KINDS, MULTI_KINDS, OPTION_COLORS, OPTION_KINDS, STAMP_KINDS, calculate, columnKind, columnOptions, dateColumn, formatFilters, formatPairs, groupColumn, groupColumns, groupRows, initialMonth, isChecked, monthGrid, noteTitle, optionColor, parseFilters, parsePairs, parseSorts, formatSorts, renamedColumnOptions, replacedOption, shiftMonth, splitValues, timelineBars, titleColumn, visibleRows, type ColumnKind, type DatabaseFilter, type DatabaseSort } from "../../domain/database-view";
import { japaneseTranslator } from "../../domain/localization";
import { listMove, movedIndex } from "../ui/list-keys";
import { DATE_FORMATS, NUMBER_FORMATS, barShare, formattedValue, type RelativeWords } from "./cell-format";

/** Document-bound access to database views. */
export interface DatabaseViewer {
  /** Read the rows of a view. */
  query(source: DatabaseSource): Promise<DatabaseTable>;
  /** Apply one edit and return the refreshed rows. */
  edit(source: DatabaseSource, edit: DatabaseEdit): Promise<DatabaseTable>;
  /** Open a folder-view note in the editor. */
  openNote?(path: string): void;
}

const VIEW_LABELS: Record<DatabaseViewKind, LabelKey> = { table: "表", board: "ボード", gallery: "ギャラリー", list: "リスト", calendar: "カレンダー", timeline: "タイムライン", chart: "グラフ", form: "フォーム" };
const KIND_LABELS: Record<ColumnKind, LabelKey> = { text: "テキスト", number: "数値", select: "セレクト", multiSelect: "マルチセレクト", status: "ステータス", date: "日付", checkbox: "チェック", url: "URL", email: "メール", phone: "電話", person: "ユーザー", files: "ファイル", relation: "リレーション", formula: "数式", rollup: "ロールアップ", createdTime: "作成日時", editedTime: "更新日時", createdBy: "作成者", editedBy: "最終更新者", uniqueId: "ID" };
const FILTER_LABELS: ReadonlyArray<[string, LabelKey]> = [["=", "と等しい"], ["!=", "と等しくない"], ["~", "を含む"], ["!~", "を含まない"], ["^=", "で始まる"], ["$=", "で終わる"], [">", "より大きい"], ["<", "より小さい"], [">=", "以上"], ["<=", "以下"]];
const CALC_LABELS: Record<typeof CALCULATIONS[number], LabelKey> = { count: "すべて数える", filled: "値あり", empty: "空欄", unique: "一意の値", percentFilled: "値ありの割合", percentEmpty: "空欄の割合", sum: "合計", average: "平均", median: "中央値", min: "最小", max: "最大", range: "範囲", earliest: "最も早い日付", latest: "最も遅い日付", dateRange: "日付の範囲", checked: "チェックあり", unchecked: "チェックなし", percentChecked: "チェックありの割合", percentUnchecked: "チェックなしの割合" };
const ROLLUP_LABELS: Record<typeof ROLLUPS[number], LabelKey> = { show: "値を並べる", showUnique: "一意の値を並べる", ...CALC_LABELS };
const FORMAT_LABELS: Record<typeof NUMBER_FORMATS[number] | typeof DATE_FORMATS[number], LabelKey> = { comma: "桁区切り", percent: "パーセント", yen: "円", dollar: "ドル", euro: "ユーロ", bar: "バー", full: "年月日", short: "スラッシュ区切り", relative: "今日からの日数" };
/** Footer calculations whose result is a value of the column, so it takes the column's display format. */
const FORMATTED_CALCULATIONS = new Set<string>(["sum", "average", "median", "min", "max", "range", "earliest", "latest"]);
/** Stages a status column offers before any row uses them. */
const STATUS_DEFAULTS: readonly LabelKey[] = ["未着手", "進行中", "完了"];
const COLOR_LABELS: Record<typeof OPTION_COLORS[number], LabelKey> = { gray: "灰", brown: "茶", orange: "橙", yellow: "黄", green: "緑", blue: "青", purple: "紫", pink: "桃", red: "赤" };
/** Kinds a folder of notes can add: frontmatter text, or columns the view defines. */
const FOLDER_KINDS: readonly ColumnKind[] = ["text", "relation", "formula", "rollup"];
const ROW_MIME = "application/x-marxen-row";

/** Create an element with a class and optional text. */
function node<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/** A button that runs `onClick`. */
function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
  const element = node("button", className, text);
  element.type = "button";
  element.addEventListener("click", onClick);
  return element;
}

/** A labelled `<select>` over `values` that calls `onChange` with the chosen value. */
function select(label: string, values: ReadonlyArray<[string, string]>, current: string, onChange: (value: string) => void): HTMLSelectElement {
  const element = node("select", "marxen-database-input marxen-database-select");
  element.setAttribute("aria-label", label);
  element.title = label;
  for (const [value, text] of values) element.append(Object.assign(node("option", "", text), { value }));
  element.value = current;
  element.addEventListener("change", () => onChange(element.value));
  return element;
}

/** A colored option pill, as Notion draws select values, in the block's chosen color if any. */
function pill(view: View, value: string): HTMLSpanElement {
  const element = node("span", "marxen-option", value);
  element.dataset.color = optionColor(value, view.options.colors);
  return element;
}

/** Read the block's raw fenced source. */
function sourceText(block: Element): string {
  return block.querySelector("details.marxen-source pre code, pre.marxen-raw > code")?.textContent?.replace(/\n$/, "") ?? "";
}

/** Error text from an IPC failure or thrown error. */
function failure(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (cause && typeof cause === "object") return JSON.stringify(cause);
  return String(cause);
}

/** Mutable state of one hydrated view. */
interface View {
  container: HTMLElement;
  source: DatabaseSource;
  viewer: DatabaseViewer;
  t: Translator;
  signal?: AbortSignal;
  /** Block options with the shown view's own settings in place. */
  options: DatabaseOptions;
  /** Index of the shown view in `options.views`. */
  active: number;
  /** Layout of the shown view. */
  kind: DatabaseViewKind;
  search: string;
  /** Calendar month `YYYY-MM`, set on first calendar draw. */
  month?: string;
  /** Rows as stored, before rollup and formula columns are added. */
  stored?: DatabaseTable;
  /** Shown rows: the stored ones with computed columns. */
  table?: DatabaseTable;
  /** Rows of each relation target, by the target named in its `relation:` line. */
  related: Map<string, DatabaseTable>;
  /** First failure of each computed column, shown on its cells. */
  errors: Map<string, string>;
  /** Row shown in the row panel; it stays open across redraws. */
  openRow?: string;
  /** Rows checked in the table for bulk edits. */
  selected: Set<string>;
  /** Write chosen view settings back into the block; absent in read-only previews. */
  save?: (update: DatabaseOptionUpdate) => void;
}

/** A block-wide setting, one of the shown view's own settings, or every view; null removes it. */
type SettingUpdate = DatabaseOptionUpdate & Partial<Record<ViewKey, string | null>>;

/**
 * Shown view per source, kept for this session only like Notion's last-opened
 * view: saving a setting rewrites the block, which draws the database again.
 */
const shownViews = new Map<string, number>();

/** Key of a database source for `shownViews`. */
function sourceKey(source: DatabaseSource): string {
  return source.kind === "sqlite" ? `sqlite:${source.path}#${source.table}` : `folder:${source.path}`;
}

/** Show the view at `index` without writing the block. */
function activate(view: View, index: number): void {
  view.active = Math.min(Math.max(index, 0), view.options.views.length - 1);
  view.options = optionsForView(view.options, view.active);
  view.kind = view.options.view;
  shownViews.set(sourceKey(view.source), view.active);
}

/** Replace the views, show the one at `index`, and write them into the block. */
function setViews(view: View, views: DatabaseViewConfig[], index: number): void {
  view.options = { ...view.options, views };
  activate(view, index);
  view.save?.({ views });
}

/** Remember a setting locally and in the block when the block can be written. */
function setOptions(view: View, update: SettingUpdate): void {
  const { views, ...rest } = update;
  if (views) setViews(view, views, view.active);
  const own = { ...view.options.views[view.active].settings };
  const blockWide: DatabaseOptionUpdate = {};
  let viewChanged = false;
  for (const [key, value] of Object.entries(rest) as Array<[Exclude<keyof SettingUpdate, "views">, string | string[] | null]>) {
    if ((VIEW_KEYS as readonly string[]).includes(key)) {
      if (value) own[key as ViewKey] = value as string;
      else delete own[key as ViewKey];
      viewChanged = true;
      continue;
    }
    if (key === "formula" || key === "relation" || key === "rollup") view.options[key] = Array.isArray(value) && value.length ? value : undefined;
    else view.options[key as "calc"] = (value as string | null) || undefined;
    Object.assign(blockWide, { [key]: value });
  }
  if (viewChanged) setViews(view, view.options.views.map((config, index) => (index === view.active ? { ...config, settings: own } : config)), view.active);
  if (Object.keys(blockWide).length) view.save?.(blockWide);
}

/** Tab name of a view: its own name, or its layout's. */
function viewName(view: View, config: DatabaseViewConfig): string {
  return config.name || view.t(VIEW_LABELS[config.kind]);
}

/** Layout choices for a new view, Notion's "+": each adds a view named after its layout. */
function addViewMenu(view: View): void {
  const panel = openPanel(view, "add-view");
  if (!panel) return;
  panel.setAttribute("aria-label", view.t("ビューを追加"));
  for (const kind of DATABASE_VIEWS) {
    panel.append(button("marxen-database-button", view.t(VIEW_LABELS[kind]), () => {
      setViews(view, [...view.options.views, { name: view.t(VIEW_LABELS[kind]), kind, settings: {} }], view.options.views.length);
      draw(view);
    }));
  }
}

/** The shown view's menu: rename, change its layout, duplicate or delete it. */
function viewMenu(view: View): void {
  const { t } = view;
  const panel = openPanel(view, "view");
  if (!panel) return;
  const config = view.options.views[view.active];
  /** Replace the shown view and draw it. */
  const update = (next: DatabaseViewConfig) => {
    setViews(view, view.options.views.map((item, index) => (index === view.active ? next : item)), view.active);
    draw(view);
  };
  const name = field(t("ビューの名前"), viewName(view, config));
  name.addEventListener("keydown", (event) => { if (event.key === "Enter") update({ ...config, name: name.value.trim() }); });
  const layout = select(t("レイアウト"), DATABASE_VIEWS.map((kind): [string, string] => [kind, t(VIEW_LABELS[kind])]), config.kind, (value) => update({ ...config, kind: value as DatabaseViewKind }));
  const duplicate = button("marxen-database-button", t("ビューを複製"), () => {
    const copy = { ...config, name: t("{{value0}}のコピー", { value0: viewName(view, config) }), settings: { ...config.settings } };
    setViews(view, [...view.options.views.slice(0, view.active + 1), copy, ...view.options.views.slice(view.active + 1)], view.active + 1);
    draw(view);
  });
  const remove = button("marxen-database-button marxen-database-danger", t("ビューを削除"), () => {
    setViews(view, view.options.views.filter((_, index) => index !== view.active), view.active - 1);
    draw(view);
  });
  remove.disabled = view.options.views.length < 2;
  panel.append(name, button("marxen-database-button", t("名前を変更"), () => update({ ...config, name: name.value.trim() })), layout, duplicate, remove);
  name.focus();
}

/** Selector for the editor of one cell in the grid or in the row panel. */
function cellSelector(place: string, row: string, column: string): string {
  return `[data-place="${place}"][data-row="${CSS.escape(row)}"][data-column="${CSS.escape(column)}"]`;
}

/**
 * Run an edit, then redraw. The cell that has focus when the rows come back
 * keeps focus and any text typed into it meanwhile.
 */
async function apply(view: View, edit: DatabaseEdit): Promise<void> {
  try {
    const table = await view.viewer.edit(view.source, edit);
    if (view.signal?.aborted || !view.container.isConnected) return;
    redraw(view, table);
  } catch (cause) {
    if (view.signal?.aborted) return;
    showError(view, view.t("データベースを更新できません。{{value0}}", { value0: failure(cause) }));
  }
}

/** Draw fresh rows, carrying focus and in-progress text from the old cell to its new copy. */
function redraw(view: View, table: DatabaseTable): void {
  const active = document.activeElement;
  const focused = active instanceof HTMLElement && view.container.contains(active) && active.dataset.row ? active : null;
  const typing = focused instanceof HTMLInputElement && focused.type !== "checkbox" ? { value: focused.value, at: focused.type === "text" ? focused.selectionStart : null } : null;
  draw(view, table);
  if (!focused) return;
  const again = view.container.querySelector<HTMLElement>(cellSelector(focused.dataset.place ?? "", focused.dataset.row ?? "", focused.dataset.column ?? ""));
  if (!again) return;
  if (typing && again instanceof HTMLInputElement) again.value = typing.value;
  again.focus();
  if (typing?.at != null && again instanceof HTMLInputElement) again.setSelectionRange(typing.at, typing.at);
}

/**
 * Add a row with some cells already set (a board lane's value), then start
 * editing it: its first cell in the table, the row panel in other views.
 */
async function addRow(view: View, cells: Record<string, string> = {}): Promise<void> {
  const before = new Set(view.table?.rows.map((row) => row.id));
  try {
    let table = await view.viewer.edit(view.source, { kind: "addRow" });
    const added = table.rows.find((row) => !before.has(row.id));
    // The block's template fills cells first; a board lane's value wins over it.
    const known = new Set(table.columns.map((column) => column.name));
    for (const [column, value] of Object.entries({ ...Object.fromEntries(parsePairs(view.options.template)), ...cells })) {
      if (!known.has(column)) continue;
      if (added && value) table = await view.viewer.edit(view.source, { kind: "setCell", id: added.id, column, value });
    }
    if (view.signal?.aborted || !view.container.isConnected) return;
    if (added && view.kind !== "table" && view.kind !== "form") view.openRow = added.id;
    draw(view, table);
    if (added) view.container.querySelector<HTMLElement>(`[data-place="${view.kind === "table" ? "grid" : "panel"}"][data-row="${CSS.escape(added.id)}"]`)?.focus();
  } catch (cause) {
    if (view.signal?.aborted) return;
    showError(view, view.t("データベースを更新できません。{{value0}}", { value0: failure(cause) }));
  }
}

/**
 * Read every relation target's rows. A target naming this same table uses the
 * view's own rows, so they stay current after edits; one that cannot be read
 * is left out and its rollups show an error.
 */
async function loadRelated(view: View): Promise<void> {
  const targets = [...new Set(relationTargets(view))].filter((target) => !isSelf(view, target));
  const loaded = await Promise.all(targets.map(async (target) => {
    try {
      return [target, await view.viewer.query(relationSource(view.source, target))] as const;
    } catch {
      return [target, undefined] as const;
    }
  }));
  view.related = new Map(loaded.flatMap(([target, table]) => (table ? [[target, table] as const] : [])));
}

/** Rows of a relation target: this view's own rows, or the loaded target's. */
function relatedTable(view: View, target: string): DatabaseTable | undefined {
  return isSelf(view, target) ? view.stored : view.related.get(target);
}

/** Words the relative date format uses, in the view's language. */
function relativeWords(view: View): RelativeWords {
  const { t } = view;
  return {
    today: t("今日"),
    tomorrow: t("明日"),
    yesterday: t("昨日"),
    /** A day this many days ahead. */
    later: (days) => t("{{value0}} 日後", { value0: days }),
    /** A day this many days back. */
    ago: (days) => t("{{value0}} 日前", { value0: days }),
  };
}

/** A column's display format from the block's `format:` line. */
function formatOf(view: View, column: string): string | undefined {
  return parsePairs(view.options.format).find(([name]) => name === column)?.[1];
}

/** A cell's text in its column's display format. */
function shown(view: View, column: string, value: string): string {
  return formattedValue(value, formatOf(view, column), new Date(), relativeWords(view));
}

/** Draw a number shown as a bar behind its element, filled by its share of 100. */
function showBar(view: View, element: HTMLElement, column: string, value: string): void {
  const share = barShare(value, formatOf(view, column));
  if (share === null) return;
  element.classList.add("marxen-database-bar");
  element.style.setProperty("--marxen-share", `${Math.round(share * 100)}%`);
}

/** A read-only value in its display format; a failed formula or rollup shows its reason on hover. */
function readOnlyValue(view: View, value: string, column: string): HTMLSpanElement {
  const element = node("span", "marxen-database-readonly", shown(view, column, value));
  if (value === COMPUTED_ERROR) element.title = view.errors.get(column) ?? "";
  showBar(view, element, column, value);
  return element;
}

/** Options to offer for a select-like column: a status column's default stages first, then every value in use. */
function optionsFor(view: View, table: DatabaseTable, column: string): string[] {
  const status = table.columns.some((item) => item.name === column && columnKind(item, table.rows) === "status");
  return [...new Set([...(status ? STATUS_DEFAULTS.map((key) => view.t(key)) : []), ...columnOptions(table, column)])];
}

/**
 * Save a relation cell. A relation line with `<- name` keeps the linked rows'
 * `name` column in step, as Notion's two-way relations do: rows newly linked
 * get this row's title and rows unlinked lose it.
 */
async function setRelation(view: View, table: DatabaseTable, rowId: string, column: string, value: string): Promise<void> {
  const relation = (view.options.relation ?? []).map(parseRelationLine).find((item) => item?.column === column);
  const row = table.rows.find((item) => item.id === rowId);
  const target = relation?.back ? relatedTable(view, relation.target) : undefined;
  if (relation?.back && row && target) {
    const back = relation.back;
    const source = isSelf(view, relation.target) ? view.source : relationSource(view.source, relation.target);
    const changes = backLinks(target, back, rowTitle(table, row), splitValues(row.cells[column]), splitValues(value));
    try {
      if (changes.length && !target.columns.some((item) => item.name === back)) await view.viewer.edit(source, { kind: "addColumn", name: back, columnType: source.kind === "folder" ? "text" : "relation" });
      for (const change of changes) await view.viewer.edit(source, { kind: "setCell", id: change.id, column: back, value: change.value });
    } catch (cause) {
      showError(view, view.t("データベースを更新できません。{{value0}}", { value0: failure(cause) }));
    }
    await loadRelated(view);
  }
  await apply(view, { kind: "setCell", id: rowId, column, value });
}

/** Targets named by the block's `relation:` lines. */
function relationTargets(view: View): string[] {
  return (view.options.relation ?? []).map(parseRelationLine).flatMap((relation) => (relation ? [relation.target] : []));
}

/** True when a relation target is this view's own table or folder. */
function isSelf(view: View, target: string): boolean {
  const source = relationSource(view.source, target);
  return view.source.kind === "sqlite" ? source.kind === "sqlite" && source.table === view.source.table : source.kind === "folder" && source.path.replace(/\/+$/, "") === view.source.path.replace(/\/+$/, "");
}

/** Show one alert above the view, replacing an earlier one. */
function showError(view: View, message: string): void {
  view.container.querySelector(":scope > .marxen-error")?.remove();
  const box = node("div", "marxen-error", message);
  box.setAttribute("role", "alert");
  view.container.prepend(box);
}

/** Text written for a checkbox: the folder's YAML booleans or SQLite's 1/0. */
function checkboxValue(view: View, checked: boolean): string {
  if (view.source.kind === "folder") return checked ? "true" : "false";
  return checked ? "1" : "0";
}

/**
 * Move focus like a spreadsheet: Tab / Shift+Tab to the next or previous
 * cell, Enter / Shift+Enter to the same column one row down or up. Leaving
 * the edge blurs the cell, which commits it.
 */
function moveFocus(view: View, from: HTMLElement, step: "left" | "right" | "up" | "down"): void {
  const cells = [...view.container.querySelectorAll<HTMLElement>('table [data-place="grid"][data-row]')];
  const index = cells.indexOf(from);
  let target: HTMLElement | undefined;
  if (step === "left" || step === "right") target = cells[index + (step === "right" ? 1 : -1)];
  else {
    const rows = [...new Set(cells.map((cell) => cell.dataset.row))];
    const row = rows[rows.indexOf(from.dataset.row) + (step === "down" ? 1 : -1)];
    target = cells.find((cell) => cell.dataset.row === row && cell.dataset.column === from.dataset.column);
  }
  if (target) {
    target.focus();
    if (target instanceof HTMLInputElement && target.type === "text") target.select();
  } else from.blur();
}

/** Tab and Enter move between grid cells; the row panel keeps the browser's own Tab order. */
function navigate(view: View, element: HTMLElement, event: KeyboardEvent): void {
  if (element.dataset.place !== "grid" || event.isComposing) return;
  if (event.key === "Tab" || (event.key === "Enter" && !(element instanceof HTMLInputElement && element.type === "checkbox") && !(element instanceof HTMLButtonElement))) {
    event.preventDefault();
    moveFocus(view, element, event.key === "Tab" ? (event.shiftKey ? "left" : "right") : event.shiftKey ? "up" : "down");
  }
}

/**
 * Pick options for a select or multi-select cell from a list under it, as in
 * Notion: type to filter or create an option (commas are not allowed in one),
 * click or Enter to choose. A select commits at once; a multi-select commits
 * the chosen set when the list closes (Escape, a click outside, Enter on
 * nothing new).
 */
function optionPicker(view: View, table: DatabaseTable, anchor: HTMLElement, rowId: string, column: string, multi: boolean, related?: DatabaseTable): void {
  const { t } = view;
  view.container.querySelector(".marxen-option-picker")?.remove();
  const row = table.rows.find((item) => item.id === rowId);
  if (!row) return;
  const stored = row.cells[column] ?? "";
  const chosen = new Set(multi ? splitValues(stored) : stored ? [stored] : []);
  /** Options to list: a relation links to existing rows of its target and never creates options. */
  const choices = () => (related ? related.rows.map((item) => rowTitle(related, item).replace(/,/g, " ")).filter(Boolean) : optionsFor(view, table, column));
  /** Store the cell; a relation also updates the rows it links back to. */
  const save = (value: string) => void (related ? setRelation(view, table, rowId, column, value) : apply(view, { kind: "setCell", id: rowId, column, value }));
  const picker = node("div", "marxen-option-picker");
  picker.setAttribute("role", "listbox");
  const box = anchor.getBoundingClientRect();
  // Fixed position escapes the table's horizontal scroll box, which would clip the list.
  picker.style.left = `${Math.round(box.left)}px`;
  picker.style.top = `${Math.round(box.bottom + 2)}px`;
  const query = node("input", "marxen-database-input");
  query.placeholder = t("選択肢を検索または作成");
  query.setAttribute("aria-label", t("選択肢を検索または作成"));
  const list = node("div", "marxen-option-list");
  let active = 0;
  /** Commit the chosen set for a multi-select and close the list. */
  const close = (commit: boolean) => {
    document.removeEventListener("mousedown", outside, true);
    picker.remove();
    const value = [...chosen].join(", ");
    if (commit && multi && value !== splitValues(stored).join(", ")) save(value);
    else anchor.focus();
  };
  /** Close (committing) when a press lands outside the list. */
  const outside = (event: MouseEvent) => { if (!picker.contains(event.target as Node)) close(true); };
  /** Choose or unchoose one option. */
  const choose = (option: string) => {
    if (multi) {
      if (chosen.has(option)) chosen.delete(option);
      else chosen.add(option);
      query.value = "";
      render();
      query.focus();
      return;
    }
    document.removeEventListener("mousedown", outside, true);
    picker.remove();
    const value = stored === option ? "" : option;
    if (value !== stored) save(value);
  };
  /** List matching options, the chosen ones marked, plus a create entry for new text. */
  const render = () => {
    const typed = query.value.replace(/,/g, " ").trim();
    const options = [...new Set([...choices(), ...chosen])].filter((option) => option.toLowerCase().includes(typed.toLowerCase()));
    const entries: Array<[string, HTMLElement]> = options.map((option) => [option, pill(view, option)]);
    if (typed && !options.includes(typed) && !related) entries.push([typed, Object.assign(node("span", "marxen-option-create"), { textContent: t("「{{value0}}」を作成", { value0: typed }) })]);
    active = Math.min(active, Math.max(entries.length - 1, 0));
    list.replaceChildren(...entries.map(([option, label], index) => {
      const line = node("div", "marxen-option-line");
      const item = button("marxen-option-item", "", () => choose(option));
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(chosen.has(option)));
      item.dataset.active = String(index === active);
      item.tabIndex = -1;
      item.append(label);
      if (chosen.has(option)) item.append(node("span", "marxen-option-check", "✓"));
      line.append(item);
      if (!related && options.includes(option)) {
        const edit = button("marxen-database-button marxen-database-more", "⋯", () => optionEditor(view, table, column, multi, option, () => { document.removeEventListener("mousedown", outside, true); picker.remove(); }));
        edit.setAttribute("aria-label", t("「{{value0}}」を編集", { value0: option }));
        edit.tabIndex = -1;
        line.append(edit);
      }
      return line;
    }));
  };
  query.addEventListener("input", () => { active = 0; render(); });
  query.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const items = [...list.querySelectorAll<HTMLButtonElement>(".marxen-option-item")];
    const move = listMove(event);
    if (typeof move === "number") {
      event.preventDefault();
      active = movedIndex(move, active, items.length);
      render();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (items[active] && (query.value.trim() || !multi)) items[active].click();
      else close(true);
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      close(true);
    }
  });
  picker.append(query, list);
  view.container.append(picker);
  render();
  query.focus();
  document.addEventListener("mousedown", outside, true);
}

/**
 * Rename, recolor or delete one select option everywhere it is used, as in
 * Notion's option menu. Renaming and deleting rewrite each row that has the
 * option; the color is saved in the block's `colors:` line.
 */
function optionEditor(view: View, table: DatabaseTable, column: string, multi: boolean, option: string, closePicker: () => void): void {
  const { t } = view;
  closePicker();
  const panel = openPanel(view, `option:${column}:${option}`);
  if (!panel) return;
  const name = node("input", "marxen-database-input");
  name.value = option;
  name.setAttribute("aria-label", t("選択肢の名前"));
  const colors = parsePairs(view.options.colors).filter(([value]) => value !== option);
  /** Save the colors line with this option's entry replaced. */
  const saveColor = (value: string, color: string | null) => {
    setOptions(view, { colors: formatPairs(color ? [...colors, [value, color]] : colors) });
    draw(view);
  };
  const color = select(t("色"), OPTION_COLORS.map((value): [string, string] => [value, t(COLOR_LABELS[value])]), optionColor(option, view.options.colors), (value) => saveColor(option, value));
  /** Rewrite every row that uses the option, then show the result. */
  const replace = async (to: string) => {
    let latest: DatabaseTable | undefined;
    try {
      for (const row of table.rows) {
        const next = replacedOption(row.cells[column], option, to, multi);
        if (next !== (row.cells[column] ?? "")) latest = await view.viewer.edit(view.source, { kind: "setCell", id: row.id, column, value: next });
      }
    } catch (cause) {
      showError(view, view.t("データベースを更新できません。{{value0}}", { value0: failure(cause) }));
    }
    const chosen = parsePairs(view.options.colors).find(([value]) => value === option)?.[1];
    setOptions(view, { colors: formatPairs(to && chosen ? [...colors, [to, chosen]] : colors) });
    if (!view.signal?.aborted && view.container.isConnected) draw(view, latest);
  };
  /** Rename when the name changed; commas are not allowed in an option. */
  const rename = () => {
    const next = name.value.replace(/,/g, " ").trim();
    if (next && next !== option) void replace(next);
    else panel.remove();
  };
  name.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") rename();
    if (event.key === "Escape") panel.remove();
  });
  const remove = button("marxen-database-button marxen-database-danger", t("選択肢を削除"), () => {
    if (remove.dataset.armed !== "true") {
      remove.dataset.armed = "true";
      remove.textContent = t("もう一度押すと削除します");
      return;
    }
    void replace("");
  });
  panel.append(name, button("marxen-database-button", t("名前を変更"), rename), color, remove);
  name.select();
}

/**
 * One typed editor for a cell, in the grid (`place` "grid") or the row panel.
 * Text-like inputs commit on blur and Escape restores the stored value;
 * selects open the option list.
 */
function cellEditor(view: View, table: DatabaseTable, rowIndex: number, column: string, kind: ColumnKind, place: "grid" | "panel"): HTMLElement {
  const row = table.rows[rowIndex];
  const stored = row.cells[column] ?? "";
  if (OPTION_KINDS.includes(kind)) {
    const relation = kind === "relation" ? (view.options.relation ?? []).map(parseRelationLine).find((item) => item?.column === column) : undefined;
    const related = relation ? relatedTable(view, relation.target) : undefined;
    const cell = button("marxen-database-select-cell", "", () => {
      if (kind === "relation" && !related) return showError(view, view.t("関連先の「{{value0}}」を読み込めません。", { value0: relation?.target ?? column }));
      optionPicker(view, table, cell, row.id, column, MULTI_KINDS.includes(kind), related);
    });
    cell.append(...(MULTI_KINDS.includes(kind) ? splitValues(stored) : stored ? [stored] : []).map((value) => pill(view, value)));
    Object.assign(cell.dataset, { row: row.id, column, place });
    cell.setAttribute("aria-label", `${column} ${rowIndex + 1}`);
    cell.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") return;
      navigate(view, cell, event);
    });
    return cell;
  }
  const input = node("input", "marxen-database-input");
  Object.assign(input.dataset, { row: row.id, column, place });
  input.setAttribute("aria-label", `${column} ${rowIndex + 1}`);
  /** Send the value when it changed. */
  const commit = (value: string) => { if (value !== stored) void apply(view, { kind: "setCell", id: row.id, column, value }); };
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      if (input.type !== "checkbox") input.value = stored;
      input.blur();
    } else navigate(view, input, event);
  });
  if (kind === "checkbox") {
    input.type = "checkbox";
    input.checked = isChecked(stored);
    input.addEventListener("change", () => commit(checkboxValue(view, input.checked)));
    return input;
  }
  input.type = { number: "number", date: "date", url: "url", email: "email", phone: "tel" }[kind as string] ?? "text";
  input.value = kind === "date" ? stored.slice(0, 10) : stored;
  if (kind === "number" && formatOf(view, column)) {
    // Formatted text while idle; the stored number while editing.
    input.type = "text";
    input.inputMode = "decimal";
    input.value = shown(view, column, stored);
    showBar(view, input, column, stored);
    input.addEventListener("focus", () => { input.value = stored; input.select(); });
    input.addEventListener("blur", () => { if (input.value === stored) input.value = shown(view, column, stored); });
  }
  input.addEventListener("change", () => commit(input.value));
  return input;
}

/**
 * Open a panel under the toolbar, replacing another one; the same `id` again closes it.
 * Panels sit in the flow rather than over the grid, so the scrolling table never clips them.
 */
function openPanel(view: View, id: string): HTMLElement | null {
  const current = view.container.querySelector<HTMLElement>(".marxen-database-popover");
  current?.remove();
  if (current?.dataset.panel?.startsWith("row:")) view.openRow = undefined;
  if (current?.dataset.panel === id) return null;
  const panel = node("div", "marxen-database-popover");
  panel.dataset.panel = id;
  view.container.querySelector(".marxen-database-toolbar")?.after(panel);
  return panel;
}

/** A text field with a placeholder that doubles as its accessible name. */
function field(placeholder: string, value = ""): HTMLInputElement {
  const input = node("input", "marxen-database-input");
  input.placeholder = placeholder;
  input.setAttribute("aria-label", placeholder);
  input.value = value;
  return input;
}

/**
 * Name field and kind choice for a new column; Enter adds it, Escape cancels.
 * Stored kinds add a SQLite column (or a frontmatter key); a relation also
 * names its target; formulas and rollups are lines of the block only.
 */
function columnForm(view: View, table: DatabaseTable): void {
  const { t } = view;
  const form = openPanel(view, "add");
  if (!form) return;
  const name = field(t("新しい列の名前"));
  name.classList.add("marxen-database-new-column");
  const kinds = view.source.kind === "folder" ? FOLDER_KINDS : COLUMN_KINDS;
  const relations = (view.options.relation ?? []).map(parseRelationLine).flatMap((relation) => (relation ? [relation.column] : []));
  const expression = field(t("数式（例: prop(\"価格\") * 2）"));
  const target = field(view.source.kind === "sqlite" ? t("関連先の表の名前") : t("関連先のフォルダー"));
  const back = field(t("相手側の列（双方向にするとき）"));
  const via = select(t("リレーションの列"), relations.map((value): [string, string] => [value, value]), relations[0] ?? "", () => property.focus());
  const property = field(t("集計するプロパティ"));
  const rollup = select(t("集計の方法"), ROLLUPS.map((value): [string, string] => [value, t(ROLLUP_LABELS[value])]), "count", () => name.focus());
  const extras: Partial<Record<ColumnKind, HTMLElement[]>> = { formula: [expression], relation: [target, back], rollup: [via, property, rollup] };
  const kind = select(t("列の種類"), kinds.map((value) => [value, t(KIND_LABELS[value])]), "text", () => {
    for (const element of [expression, target, back, via, property, rollup]) element.hidden = !extras[kind.value as ColumnKind]?.includes(element);
    name.focus();
  });
  for (const element of [expression, target, back, via, property, rollup]) element.hidden = true;
  /** Add the column when everything it needs is filled in. */
  const add = async () => {
    const column = name.value.trim();
    if (!column || table.columns.some((item) => item.name === column)) return name.focus();
    if (kind.value === "formula") {
      const compiled = compileFormula(expression.value);
      if (!compiled.ok) return showError(view, t("数式を読めません。{{value0}}", { value0: compiled.message }));
      setOptions(view, { formula: [...(view.options.formula ?? []), `${column} = ${expression.value.trim()}`] });
      return draw(view);
    }
    if (kind.value === "rollup") {
      if (!via.value || !property.value.trim()) return (via.value ? property : via).focus();
      setOptions(view, { rollup: [...(view.options.rollup ?? []), `${column} = ${via.value}.${property.value.trim()} ${rollup.value}`] });
      return draw(view);
    }
    if (kind.value === "relation") {
      if (!target.value.trim()) return target.focus();
      setOptions(view, { relation: [...(view.options.relation ?? []), `${column} -> ${target.value.trim()}${back.value.trim() ? ` <- ${back.value.trim()}` : ""}`] });
      await loadRelated(view);
    }
    await apply(view, { kind: "addColumn", name: column, columnType: view.source.kind === "folder" ? "text" : kind.value });
  };
  form.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") form.remove();
    if (event.key === "Enter") void add();
  });
  form.append(name, kind, expression, target, back, via, property, rollup, button("marxen-database-button", t("列を追加"), () => void add()));
  name.focus();
}

/**
 * Menu of a formula or rollup column: a formula's expression can be edited;
 * either can be renamed or deleted. Both only change the block's lines.
 */
function computedMenu(view: View, column: string, kind: "formula" | "rollup"): void {
  const { t } = view;
  const menu = openPanel(view, `column:${column}`);
  if (!menu) return;
  const key = kind;
  const lines = view.options[key] ?? [];
  const index = lines.findIndex((line) => (kind === "formula" ? parseFormulaLine(line)?.name : line.slice(0, line.indexOf("=")).trim()) === column);
  const body = index >= 0 ? lines[index].slice(lines[index].indexOf("=") + 1).trim() : "";
  const name = field(t("名前を変更"), column);
  const definition = field(kind === "formula" ? t("数式（例: prop(\"価格\") * 2）") : t("リレーションの列.プロパティ 集計の方法"), body);
  /** Save the edited line (or drop it), carrying view settings that use a new name. */
  const save = (remove: boolean) => {
    const next = name.value.trim() || column;
    if (!remove && kind === "formula") {
      const compiled = compileFormula(definition.value);
      if (!compiled.ok) return showError(view, t("数式を読めません。{{value0}}", { value0: compiled.message }));
    }
    const updated = lines.flatMap((line, at) => (at !== index ? [line] : remove ? [] : [`${next} = ${definition.value.trim()}`]));
    setOptions(view, { [key]: updated });
    if (!remove && next !== column) setOptions(view, renamedColumnOptions(view.options, column, next));
    draw(view);
  };
  menu.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") save(false);
    if (event.key === "Escape") menu.remove();
  });
  menu.append(name, definition, ...[formatChoice(view, column, kind)].filter((item) => item !== null), button("marxen-database-button", t("保存"), () => save(false)), button("marxen-database-button marxen-database-danger", t("列を削除"), () => save(true)));
  definition.focus();
}

/** Rename, retype and delete for one SQLite column; deleting asks for a second press. */
function columnMenu(view: View, column: string, kind: ColumnKind): void {
  const { t } = view;
  const menu = openPanel(view, `column:${column}`);
  if (!menu) return;
  const name = node("input", "marxen-database-input");
  name.value = column;
  name.setAttribute("aria-label", t("名前を変更"));
  /** Rename when the name changed, carrying view settings that use it. */
  const rename = () => {
    const next = name.value.trim();
    if (!next || next === column) return menu.remove();
    const update = renamedColumnOptions(view.options, column, next);
    // Settings follow the new name before the rows come back, so computed columns read it at once.
    if (Object.keys(update).length) setOptions(view, update);
    void apply(view, { kind: "renameColumn", column, name: next });
  };
  name.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") rename();
    if (event.key === "Escape") menu.remove();
  });
  const remove = button("marxen-database-button marxen-database-danger", t("列を削除"), () => {
    if (remove.dataset.armed !== "true") {
      remove.dataset.armed = "true";
      remove.textContent = t("もう一度押すと削除します");
      return;
    }
    const relations = view.options.relation?.filter((line) => parseRelationLine(line)?.column !== column);
    if (relations?.length !== view.options.relation?.length) setOptions(view, { relation: relations ?? null });
    void apply(view, { kind: "deleteColumn", column });
  });
  // A relation keeps its own kind: changing it would drop the link to its target.
  const current = kind === "relation" ? null : select(t("列の種類"), COLUMN_KINDS.filter((value) => !COMPUTED_KINDS.includes(value) && value !== "relation").map((value): [string, string] => [value, t(KIND_LABELS[value])]), kind, (value) => {
    if (value !== kind) void apply(view, { kind: "changeColumnType", column, columnType: value });
  });
  menu.append(name, button("marxen-database-button", t("名前を変更"), rename), ...[current, formatChoice(view, column, kind)].filter((item) => item !== null), remove);
  name.select();
}

/** Display format choice for a number or date column, saved in the block's `format:` line; null for other kinds. */
function formatChoice(view: View, column: string, kind: ColumnKind): HTMLSelectElement | null {
  const { t } = view;
  const numbers = ["number", "formula", "rollup", "uniqueId"].includes(kind);
  const dates = ["date", "createdTime", "editedTime", "formula", "rollup"].includes(kind);
  if (!numbers && !dates) return null;
  const formats = [...(numbers ? NUMBER_FORMATS : []), ...(dates ? DATE_FORMATS : [])];
  return select(t("表示形式"), [["", t("そのまま")], ...formats.map((value): [string, string] => [value, t(FORMAT_LABELS[value])])], formatOf(view, column) ?? "", (value) => {
    const pairs = parsePairs(view.options.format).filter(([name]) => name !== column);
    setOptions(view, { format: formatPairs(value ? [...pairs, [column, value]] : pairs) });
    draw(view);
  });
}

/**
 * Condition groups `column operator value`: a row must meet every condition
 * of one group, and any group will do. Saved as the block's `filter:` line.
 */
function filterPanel(view: View, table: DatabaseTable): void {
  const { t } = view;
  const panel = openPanel(view, "filter");
  if (!panel) return;
  panel.classList.add("marxen-database-filter-panel");
  const groups = node("div", "marxen-database-conditions");
  const columns = table.columns.map((item): [string, string] => [item.name, item.name]);
  /** A new condition on the first column. */
  const blank = (): DatabaseFilter => ({ column: table.columns[0]?.name ?? "", op: "=", value: "", group: 0 });
  /** One group box: its conditions and its own add button; later boxes read "or". */
  const group = () => {
    const box = node("div", "marxen-database-filter-group");
    box.dataset.or = t("または");
    const list = node("div", "marxen-database-group-conditions");
    box.append(list, button("marxen-database-button", `+ ${t("条件を追加")}`, () => line(list, blank()).focus()));
    groups.append(box);
    return list;
  };
  /** One editable condition line with its remove button; removing a group's last line removes the group. */
  const line = (list: HTMLElement, condition: DatabaseFilter) => {
    const row = node("div", "marxen-database-condition");
    const value = node("input", "marxen-database-input");
    const column = select(t("列"), columns, condition.column, () => value.focus());
    const operator = select(t("条件"), FILTER_LABELS.map(([op, label]): [string, string] => [op, t(label)]), condition.op, () => value.focus());
    value.value = condition.value;
    value.placeholder = t("値（空なら空欄の行）");
    value.setAttribute("aria-label", t("値（空なら空欄の行）"));
    const remove = button("marxen-database-button", "×", () => {
      row.remove();
      if (!list.children.length && groups.children.length > 1) list.parentElement?.remove();
    });
    remove.setAttribute("aria-label", t("条件を削除"));
    row.append(column, operator, value, remove);
    list.append(row);
    return value;
  };
  /** Conditions as currently written in the panel, numbered by group. */
  const written = (): DatabaseFilter[] => [...groups.children].flatMap((box, index) => [...box.querySelectorAll(".marxen-database-condition")].map((row) => {
    const [column, operator] = row.querySelectorAll("select");
    return { column: column.value, op: operator.value, value: row.querySelector("input")?.value.trim() ?? "", group: index };
  }));
  /** Save and show the conditions; none clears the filter. */
  const set = (filters: DatabaseFilter[]) => {
    setOptions(view, { filter: formatFilters(filters) });
    panel.remove();
    draw(view);
  };
  const existing = parseFilters(view.options.filter);
  const lists: HTMLElement[] = [];
  for (const condition of existing.length ? existing : [blank()]) line((lists[condition.group] ??= group()), condition);
  panel.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) set(written());
    if (event.key === "Escape") panel.remove();
  });
  const or = button("marxen-database-button", `+ ${t("「または」の条件グループを追加")}`, () => line(group(), blank()).focus());
  panel.append(node("span", "marxen-database-note-text", t("グループ内のすべての条件に一致する行（グループはどれか 1 つ）")), groups, or, button("marxen-database-button", t("適用"), () => set(written())));
  if (view.options.filter) panel.append(button("marxen-database-button", t("解除"), () => set([])));
  groups.querySelector("input")?.focus();
}

/** Sort keys in order, each a column and a direction, saved as the block's `sort:` line. */
function sortPanel(view: View, table: DatabaseTable): void {
  const { t } = view;
  const panel = openPanel(view, "sort");
  if (!panel) return;
  panel.classList.add("marxen-database-filter-panel");
  const keys = node("div", "marxen-database-conditions");
  const columns = table.columns.map((item): [string, string] => [item.name, item.name]);
  /** One sort key line with its remove button. */
  const line = (sort: DatabaseSort) => {
    const row = node("div", "marxen-database-condition");
    const remove = button("marxen-database-button", "×", () => row.remove());
    remove.setAttribute("aria-label", t("並べ替えを削除"));
    row.append(select(t("列"), columns, sort.column, () => undefined), select(t("順序"), [["asc", t("昇順")], ["desc", t("降順")]], sort.descending ? "desc" : "asc", () => undefined), remove);
    keys.append(row);
  };
  /** Save and show the keys; none clears the sort. */
  const set = (sorts: DatabaseSort[]) => {
    setOptions(view, { sort: formatSorts(sorts) });
    panel.remove();
    draw(view);
  };
  const existing = parseSorts(view.options.sort);
  for (const sort of existing.length ? existing : [{ column: table.columns[0]?.name ?? "", descending: false }]) line(sort);
  const add = button("marxen-database-button", `+ ${t("並べ替えを追加")}`, () => line({ column: table.columns[0]?.name ?? "", descending: false }));
  /** Keys as currently written in the panel. */
  const written = () => [...keys.children].map((row): DatabaseSort => {
    const [column, order] = row.querySelectorAll("select");
    return { column: column.value, descending: order.value === "desc" };
  });
  panel.append(node("span", "marxen-database-note-text", t("上の並べ替えから順に使います")), keys, add, button("marxen-database-button", t("適用"), () => set(written())));
  if (view.options.sort) panel.append(button("marxen-database-button", t("解除"), () => set([])));
  keys.querySelector("select")?.focus();
}

/** Checkboxes that show or hide each property in every view, saved as the block's `hide:`. */
function propertiesPanel(view: View, table: DatabaseTable): void {
  const panel = openPanel(view, "properties");
  if (!panel) return;
  for (const column of table.columns) {
    const label = node("label", "marxen-database-property");
    const box = node("input", "");
    box.type = "checkbox";
    box.checked = !view.options.hide?.includes(column.name);
    box.addEventListener("change", () => {
      const hidden = table.columns.map((item) => item.name).filter((name) => (name === column.name ? !box.checked : view.options.hide?.includes(name)));
      setOptions(view, { hide: hidden.join(", ") || null });
      const body = view.container.querySelector<HTMLElement>(".marxen-database-body");
      if (body) drawBody(view, table, body);
    });
    label.append(box, document.createTextNode(column.name));
    panel.append(label);
  }
  if (view.options.template) {
    const template = node("span", "marxen-database-note-text", `${view.t("新しい行の既定")}: ${view.options.template}`);
    panel.append(template, button("marxen-database-button", view.t("解除"), () => {
      setOptions(view, { template: null });
      template.remove();
    }));
  }
}

/** Cells of a row that a template can repeat: stored, typed by people, and not empty. */
function templateCells(table: DatabaseTable, rowIndex: number): Array<[string, string]> {
  const row = table.rows[rowIndex];
  const title = titleColumn(table);
  return table.columns
    .filter((column) => column.editable && column.name !== title && !STAMP_KINDS.includes(columnKind(column, table.rows)))
    .flatMap((column) => ((row.cells[column.name] ?? "") !== "" ? [[column.name, row.cells[column.name]] as [string, string]] : []));
}

/** Every property of one row, editable, shown from any view (Notion's side peek). */
function rowPanel(view: View, table: DatabaseTable): void {
  const { t } = view;
  const rowIndex = table.rows.findIndex((row) => row.id === view.openRow);
  if (rowIndex < 0) {
    view.openRow = undefined;
    return;
  }
  const row = table.rows[rowIndex];
  const panel = node("div", "marxen-database-popover marxen-database-row-panel");
  panel.dataset.panel = `row:${row.id}`;
  const title = titleColumn(table);
  const header = node("div", "marxen-database-row-header");
  header.append(row.path ? button("marxen-database-link", noteTitle(row.path), () => view.viewer.openNote?.(row.path!)) : node("strong", "", (title && row.cells[title]) || t("無題")));
  header.append(button("marxen-database-button", t("閉じる"), () => { view.openRow = undefined; panel.remove(); }));
  panel.append(header);
  const grid = node("div", "marxen-database-row-fields");
  for (const column of table.columns) {
    grid.append(node("span", "marxen-database-row-label", column.name));
    const field = node("div", "");
    if (column.editable) field.append(cellEditor(view, table, rowIndex, column.name, columnKind(column, table.rows), "panel"));
    else field.append(readOnlyValue(view, row.cells[column.name] ?? "", column.name));
    grid.append(field);
  }
  panel.append(grid);
  const cells = templateCells(table, rowIndex);
  if (cells.length) {
    const save = button("marxen-database-button", t("この行の値を新しい行の既定にする"), () => {
      setOptions(view, { template: formatPairs(cells) });
      save.textContent = t("新しい行の既定にしました");
    });
    panel.append(save);
  }
  view.container.querySelector(".marxen-database-toolbar")?.after(panel);
}

/**
 * Redraw the whole view: tabs, toolbar, an open row panel and the chosen
 * layout. `stored` replaces the rows when they were just read; rollup and
 * formula columns are computed again either way.
 */
function draw(view: View, stored?: DatabaseTable): void {
  const { container, t } = view;
  if (stored) view.stored = stored;
  const related = new Map(view.related);
  for (const target of relationTargets(view)) if (isSelf(view, target) && view.stored) related.set(target, view.stored);
  const computed = computedTable(view.stored ?? { columns: [], rows: [], truncated: false }, view.options, related, new Date());
  const table = computed.table;
  view.table = table;
  view.errors = computed.errors;
  container.replaceChildren();
  const tabs = node("div", "marxen-database-tabs");
  tabs.setAttribute("role", "tablist");
  view.options.views.forEach((config, index) => {
    // Like Notion, the shown tab opens its own menu.
    const tab = button("marxen-database-tab", viewName(view, config), () => {
      if (index === view.active) return viewMenu(view);
      activate(view, index);
      draw(view);
    });
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(index === view.active));
    if (index === view.active) tab.title = t("ビューを編集");
    tabs.append(tab);
  });
  const add = button("marxen-database-tab marxen-database-add-view", "+", () => addViewMenu(view));
  add.setAttribute("aria-label", t("ビューを追加"));
  add.title = t("ビューを追加");
  tabs.append(add);
  const toolbar = node("div", "marxen-database-toolbar");
  const search = node("input", "marxen-database-input marxen-database-search");
  search.type = "search";
  search.placeholder = t("検索");
  search.setAttribute("aria-label", t("検索"));
  search.value = view.search;
  const body = node("div", "marxen-database-body");
  search.addEventListener("input", () => {
    view.search = search.value;
    drawBody(view, table, body);
  });
  toolbar.append(search);
  // Board and calendar pick their column here instead of a `group:` / `date:` line.
  const groups = groupColumns(table).map((name): [string, string] => [name, name]);
  const dates = table.columns.filter((column) => columnKind(column, table.rows) === "date").map((column): [string, string] => [column.name, column.name]);
  const group = groupColumn(table, view.options.group);
  const date = dateColumn(table, view.options.date);
  if (view.kind === "board" && group && groups.length > 1) toolbar.append(select(t("ボードの列"), groups, group, (value) => { setOptions(view, { group: value }); drawBody(view, table, body); }));
  if (["table", "list", "gallery"].includes(view.kind) && groups.length) toolbar.append(select(t("グループ"), [["", t("グループなし")], ...groups], view.options.group ?? "", (value) => { setOptions(view, { group: value || null }); drawBody(view, table, body); }));
  if (view.kind === "chart" && group) {
    const amounts = table.columns.filter((column) => ["number", "formula", "rollup"].includes(columnKind(column, table.rows))).map((column) => column.name);
    const values: Array<[string, string]> = [["", t("件数")], ...amounts.flatMap((name) => (["sum", "average", "min", "max"] as const).map((calculation): [string, string] => [`${name} ${calculation}`, `${name}: ${t(CALC_LABELS[calculation])}`]))];
    toolbar.append(select(t("グループ"), groups, group, (value) => { setOptions(view, { group: value }); drawBody(view, table, body); }), select(t("グラフの値"), values, view.options.chart ?? "", (value) => { setOptions(view, { chart: value || null }); drawBody(view, table, body); }));
  }
  if ((view.kind === "calendar" || view.kind === "timeline") && date && dates.length > 1) toolbar.append(select(view.kind === "timeline" ? t("開始日") : t("カレンダーの日付"), dates, date, (value) => { setOptions(view, { date: value }); drawBody(view, table, body); }));
  if (view.kind === "timeline" && date) toolbar.append(select(t("終了日"), [["", t("なし")], ...dates.filter(([name]) => name !== date)], view.options.end ?? "", (value) => { setOptions(view, { end: value || null }); drawBody(view, table, body); }));
  const filter = button("marxen-database-button", view.options.filter ? `${t("絞り込み")}: ${view.options.filter}` : t("絞り込み"), () => filterPanel(view, table));
  if (view.options.filter) filter.dataset.active = "true";
  const hidden = view.options.hide?.filter((name) => table.columns.some((column) => column.name === name)).length ?? 0;
  const properties = button("marxen-database-button", hidden ? `${t("プロパティ")} (${t("{{value0}} 件非表示", { value0: hidden })})` : t("プロパティ"), () => propertiesPanel(view, table));
  const sorted = parseSorts(view.options.sort).length;
  const sortButton = button("marxen-database-button", sorted ? `${t("並べ替え")} (${sorted})` : t("並べ替え"), () => sortPanel(view, table));
  if (sorted) sortButton.dataset.active = "true";
  toolbar.append(filter, sortButton, properties, button("marxen-database-button", "CSV", () => csvPanel(view, table)), button("marxen-database-button marxen-database-primary", t("新規"), () => void addRow(view)));
  container.append(tabs, toolbar, body);
  if (view.openRow) rowPanel(view, table);
  drawBody(view, table, body);
  if (table.truncated) container.append(node("p", "marxen-database-note-text", t("先頭 1000 行だけを表示しています。")));
}

/** Columns every view shows: all but the hidden ones. */
function shownColumns(view: View, table: DatabaseTable): DatabaseTable["columns"] {
  return table.columns.filter((column) => !view.options.hide?.includes(column.name));
}

/** Fill the layout area for the current view, search and block options. */
function drawBody(view: View, table: DatabaseTable, body: HTMLElement): void {
  const rows = visibleRows(table, { filter: view.options.filter, sort: view.options.sort, search: view.search });
  body.replaceChildren();
  if (view.kind === "form") return drawForm(view, table, body);
  if (view.kind === "table") return drawTable(view, table, rows, body);
  if (table.rows.length === 0) body.append(node("p", "marxen-database-note-text", view.source.kind === "folder" ? view.t("このフォルダーにノートがありません。") : view.t("行がありません。「新規」で追加できます。")));
  else if (rows.length === 0) body.append(node("p", "marxen-database-note-text", view.t("一致する行がありません。")));
  if (table.rows.length === 0 && view.kind !== "board") return;
  if (view.kind === "board") drawBoard(view, table, rows, body);
  else if (view.kind === "gallery") drawCards(view, table, rows, body, "marxen-gallery");
  else if (view.kind === "list") drawCards(view, table, rows, body, "marxen-list");
  else if (view.kind === "timeline") drawTimeline(view, table, rows, body);
  else if (view.kind === "chart") drawChart(view, table, rows, body);
  else drawCalendar(view, table, rows, body);
}

/** Header cell: the name sorts (ascending, descending, off); SQLite columns get a menu. */
function headerCell(view: View, table: DatabaseTable, body: HTMLElement, column: DatabaseTable["columns"][number]): HTMLTableCellElement {
  const { t } = view;
  const cell = node("th", "");
  const sorts = parseSorts(view.options.sort);
  const sort = sorts.find((key) => key.column === column.name);
  const direction = sort ? (sort.descending ? "desc" : "asc") : null;
  const label = button("marxen-database-column", `${column.name}${direction === "asc" ? " ↑" : direction === "desc" ? " ↓" : ""}`, () => {
    // The clicked column goes first (ascending), then turns descending, then leaves the sort; other keys stay.
    const others = sorts.filter((key) => key.column !== column.name);
    setOptions(view, { sort: formatSorts(direction === null ? [{ column: column.name, descending: false }, ...others] : direction === "asc" ? sorts.map((key) => (key === sort ? { ...key, descending: true } : key)) : others) });
    drawBody(view, table, body);
  });
  label.title = `${t(KIND_LABELS[columnKind(column, table.rows)])} · ${t("並べ替え")}`;
  if (direction) cell.setAttribute("aria-sort", direction === "asc" ? "ascending" : "descending");
  cell.append(label);
  const kind = columnKind(column, table.rows);
  const computed = kind === "formula" || kind === "rollup" ? kind : null;
  if (computed || (view.source.kind === "sqlite" && (column.editable || STAMP_KINDS.includes(kind)))) {
    const more = button("marxen-database-button marxen-database-more", "⋯", () => (computed ? computedMenu(view, column.name, computed) : columnMenu(view, column.name, kind)));
    more.setAttribute("aria-label", t("列のメニュー"));
    more.title = t("列のメニュー");
    cell.append(more);
  }
  return cell;
}

/** Editable grid: one typed editor per cell, a note link for folders, open and delete per row, and add buttons for rows and columns. */
function drawTable(view: View, table: DatabaseTable, rows: readonly number[], body: HTMLElement): void {
  const { t } = view;
  const folder = view.source.kind === "folder";
  const columns = shownColumns(view, table);
  const kinds = new Map(table.columns.map((column) => [column.name, columnKind(column, table.rows)]));
  const grid = node("table", "marxen-database-table");
  const head = grid.createTHead().insertRow();
  if (folder) head.append(node("th", "", t("ノート")));
  for (const column of columns) {
    const cell = headerCell(view, table, body, column);
    sizeColumn(view, cell, column.name);
    head.append(cell);
  }
  const addColumn = node("th", "marxen-database-actions");
  const plus = button("marxen-database-button", "+", () => columnForm(view, table));
  plus.setAttribute("aria-label", t("列を追加"));
  plus.title = t("列を追加");
  addColumn.append(plus);
  head.append(addColumn);
  const tbody = grid.createTBody();
  const span = columns.length + (folder ? 2 : 1);
  const grouping = groupingOf(view, table);
  const order: Array<number | [string, number]> = grouping ? groupRows(table, rows, grouping).flatMap(([value, members]) => [[value, members.length] as [string, number], ...members]) : [...rows];
  for (const item of order) {
    if (typeof item !== "number") {
      const heading = node("td", "");
      heading.colSpan = span;
      heading.append(groupHeading(view, ...item));
      tbody.insertRow().append(heading);
      continue;
    }
    const rowIndex = item;
    const row = table.rows[rowIndex];
    const tr = tbody.insertRow();
    if (folder && row.path) {
      const cell = node("td", "marxen-database-note");
      const path = row.path;
      cell.append(button("marxen-database-link", noteTitle(path), () => view.viewer.openNote?.(path)));
      tr.append(cell);
    }
    for (const column of columns) {
      const cell = node("td", "");
      if (column.editable) cell.append(cellEditor(view, table, rowIndex, column.name, kinds.get(column.name) ?? "text", "grid"));
      else cell.append(readOnlyValue(view, row.cells[column.name] ?? "", column.name));
      tr.append(cell);
    }
    const actions = node("td", "marxen-database-actions");
    const open = button("marxen-database-button", "⤢", () => { view.openRow = row.id; draw(view); });
    open.setAttribute("aria-label", t("行を開く"));
    open.title = t("行を開く");
    const remove = button("marxen-database-button", "×", () => void apply(view, { kind: "deleteRow", id: row.id }));
    remove.setAttribute("aria-label", t("行を削除"));
    remove.title = t("行を削除");
    const pick = node("input", "marxen-database-pick");
    pick.type = "checkbox";
    pick.checked = view.selected.has(row.id);
    pick.setAttribute("aria-label", t("行を選択"));
    pick.addEventListener("change", () => {
      if (pick.checked) view.selected.add(row.id);
      else view.selected.delete(row.id);
      drawBody(view, table, body);
    });
    const copy = button("marxen-database-button", "⧉", () => void duplicateRow(view, table, row.id));
    copy.setAttribute("aria-label", t("行を複製"));
    copy.title = t("行を複製");
    actions.append(pick, open, copy, remove);
    tr.append(actions);
  }
  if (table.rows.length > 0 && rows.length === 0) {
    const empty = node("td", "marxen-database-note-text", t("一致する行がありません。"));
    empty.colSpan = span;
    tbody.insertRow().append(empty);
  }
  const foot = grid.createTFoot();
  const footer = node("td", "marxen-database-footer");
  footer.colSpan = span;
  footer.append(button("marxen-database-add-row", `+ ${t("新規")}`, () => void addRow(view)));
  foot.insertRow().append(footer);
  // Notion's "Calculate" row: one chosen summary per column over the shown rows.
  const calculations = new Map(parsePairs(view.options.calc));
  const totals = foot.insertRow();
  totals.className = "marxen-database-calc";
  if (folder) totals.append(node("td", ""));
  for (const column of columns) {
    const cell = node("td", "");
    const chosen = calculations.get(column.name) ?? "";
    const choice = select(t("{{value0}} の計算", { value0: column.name }), [["", t("計算")], ...CALCULATIONS.map((value): [string, string] => [value, t(CALC_LABELS[value])])], chosen, (value) => {
      calculations.delete(column.name);
      if (value) calculations.set(column.name, value);
      setOptions(view, { calc: formatPairs([...calculations]) });
      drawBody(view, table, body);
    });
    cell.append(choice);
    const total = chosen ? calculate(table, rows, column.name, chosen) : "";
    if (chosen) cell.append(node("span", "marxen-database-calc-value", FORMATTED_CALCULATIONS.has(chosen) ? shown(view, column.name, total) : total));
    totals.append(cell);
  }
  totals.append(node("td", ""));
  const checked = [...view.selected].filter((id) => table.rows.some((row) => row.id === id));
  if (checked.length) body.append(bulkBar(view, table, checked));
  body.append(grid);
}

/** The `group:` column when the table has it, for grouped tables, lists and galleries. */
function groupingOf(view: View, table: DatabaseTable): string | null {
  const group = view.options.group;
  return group && table.columns.some((column) => column.name === group) ? group : null;
}

/** Heading of one group: its value (or "not set") and how many rows it has. */
function groupHeading(view: View, value: string, count: number): HTMLElement {
  const heading = node("div", "marxen-database-group-heading");
  heading.append(value ? pill(view, value) : node("span", "marxen-database-note-text", view.t("未設定")), node("span", "marxen-database-group-count", String(count)));
  return heading;
}

/** Apply a column's saved width and add a handle that drags it wider or narrower, saved in `widths:`. */
function sizeColumn(view: View, cell: HTMLTableCellElement, column: string): void {
  const saved = Number(parsePairs(view.options.widths).find(([name]) => name === column)?.[1]);
  if (saved > 0) {
    cell.style.width = `${saved}px`;
    cell.style.minWidth = `${saved}px`;
  }
  const handle = node("span", "marxen-database-resize");
  handle.setAttribute("aria-hidden", "true");
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    const start = event.clientX;
    const from = cell.getBoundingClientRect().width;
    /** Follow the pointer. */
    const move = (moved: PointerEvent) => {
      const width = Math.max(60, Math.round(from + moved.clientX - start));
      cell.style.width = `${width}px`;
      cell.style.minWidth = `${width}px`;
    };
    /** Save the width where the drag ended. */
    const end = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", end);
      const pairs = parsePairs(view.options.widths).filter(([name]) => name !== column);
      setOptions(view, { widths: formatPairs([...pairs, [column, String(Math.round(cell.getBoundingClientRect().width))]]) });
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", end);
  });
  cell.append(handle);
}

/** Add a copy of a row: every stored cell people can edit. */
function duplicateRow(view: View, table: DatabaseTable, id: string): Promise<void> {
  const row = table.rows.find((item) => item.id === id);
  return addRow(view, Object.fromEntries(table.columns.filter((column) => column.editable && row?.cells[column.name]).map((column) => [column.name, row?.cells[column.name] ?? ""])));
}

/** Run one edit after another, then show the last rows; a failure stops and is shown. */
async function applyAll(view: View, edits: readonly DatabaseEdit[]): Promise<void> {
  let latest: DatabaseTable | undefined;
  try {
    for (const edit of edits) latest = await view.viewer.edit(view.source, edit);
  } catch (cause) {
    showError(view, view.t("データベースを更新できません。{{value0}}", { value0: failure(cause) }));
  }
  if (latest && !view.signal?.aborted && view.container.isConnected) draw(view, latest);
}

/** Actions on the checked rows: set one column for all of them, or delete them. */
function bulkBar(view: View, table: DatabaseTable, ids: readonly string[]): HTMLElement {
  const { t } = view;
  const bar = node("div", "marxen-database-bulk");
  const editable = table.columns.filter((column) => column.editable);
  const value = field(t("新しい値"));
  const column = select(t("列"), editable.map((item): [string, string] => [item.name, item.name]), editable[0]?.name ?? "", () => value.focus());
  /** Clear the checks and run the edits. */
  const run = (edits: DatabaseEdit[]) => {
    view.selected.clear();
    void applyAll(view, edits);
  };
  bar.append(
    node("span", "marxen-database-note-text", t("{{value0}} 行を選択中", { value0: ids.length })),
    column,
    value,
    button("marxen-database-button", t("まとめて設定"), () => run(ids.map((id) => ({ kind: "setCell", id, column: column.value, value: value.value })))),
    button("marxen-database-button marxen-database-danger", t("まとめて削除"), () => run(ids.map((id) => ({ kind: "deleteRow", id })))),
    button("marxen-database-button", t("選択を解除"), () => { view.selected.clear(); draw(view); }),
  );
  return bar;
}

/** Bars per group: how many rows, or one column's calculation from `chart:`, each with its value. */
function drawChart(view: View, table: DatabaseTable, rows: readonly number[], body: HTMLElement): void {
  const { t } = view;
  const group = groupColumn(table, view.options.group);
  if (!group) {
    body.append(node("p", "marxen-database-note-text", t("グラフにするグループの列がありません。")));
    return;
  }
  const [column, calculation] = (view.options.chart ?? "").trim().split(/\s+(?=\S+$)/);
  const bars = groupRows(table, rows, group).map(([value, members]) => ({ value, amount: column && calculation ? Number(calculate(table, members, column, calculation)) || 0 : members.length }));
  const most = Math.max(1, ...bars.map(({ amount }) => Math.abs(amount)));
  const chart = node("div", "marxen-chart");
  chart.setAttribute("role", "list");
  for (const { value, amount } of bars) {
    const line = node("div", "marxen-chart-row");
    line.setAttribute("role", "listitem");
    const track = node("span", "marxen-chart-track");
    const bar = node("span", "marxen-chart-bar marxen-option");
    bar.style.width = `${(Math.abs(amount) / most) * 100}%`;
    bar.dataset.color = optionColor(value, view.options.colors);
    track.append(bar);
    line.append(node("span", "marxen-chart-label", value || t("未設定")), track, node("span", "marxen-chart-value", column && calculation ? shown(view, column, String(amount)) : String(amount)));
    chart.append(line);
  }
  body.append(chart);
}

/** A form that adds one row: a field per property people can edit; sending adds the row and clears the form. */
function drawForm(view: View, table: DatabaseTable, body: HTMLElement): void {
  const { t } = view;
  const form = node("form", "marxen-database-form");
  const fields = shownColumns(view, table).filter((column) => column.editable).map((column) => {
    const kind = columnKind(column, table.rows);
    const label = node("label", "marxen-database-form-field");
    const single = (kind === "select" || kind === "status") ? optionsFor(view, table, column.name) : null;
    const input = single ? select(column.name, [["", "—"], ...single.map((option): [string, string] => [option, option])], "", () => undefined) : node("input", "marxen-database-input");
    if (input instanceof HTMLInputElement) {
      input.type = { number: "number", date: "date", checkbox: "checkbox", url: "url", email: "email", phone: "tel" }[kind as string] ?? "text";
      input.setAttribute("aria-label", column.name);
      if (MULTI_KINDS.includes(kind)) input.placeholder = t("カンマ区切りで複数");
    }
    label.append(node("span", "marxen-database-form-label", column.name), input);
    form.append(label);
    return { column: column.name, input };
  });
  const send = node("button", "marxen-database-button marxen-database-primary", t("送信"));
  send.type = "submit";
  form.append(send);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const cells = Object.fromEntries(fields.flatMap(({ column, input }) => {
      const value = input instanceof HTMLInputElement && input.type === "checkbox" ? (input.checked ? checkboxValue(view, true) : "") : input.value.trim();
      return value ? [[column, value]] : [];
    }));
    void addRow(view, cells);
  });
  body.append(form);
}

/** Copy the shown rows as CSV, or add rows from pasted CSV whose header names existing columns. */
function csvPanel(view: View, table: DatabaseTable): void {
  const { t } = view;
  const panel = openPanel(view, "csv");
  if (!panel) return;
  panel.classList.add("marxen-database-filter-panel");
  const columns = shownColumns(view, table);
  const rows = visibleRows(table, { filter: view.options.filter, sort: view.options.sort, search: view.search });
  const copy = button("marxen-database-button", t("表示中の行を CSV でコピー"), () => {
    const text = toCsv(columns.map((column) => column.name), rows.map((index) => columns.map((column) => table.rows[index].cells[column.name] ?? "")));
    navigator.clipboard.writeText(text).then(() => { copy.textContent = t("コピーしました"); }, (cause) => showError(view, failure(cause)));
  });
  const area = node("textarea", "marxen-database-input marxen-database-csv");
  area.placeholder = t("1 行目に列の名前がある CSV を貼り付け");
  area.setAttribute("aria-label", t("1 行目に列の名前がある CSV を貼り付け"));
  const known = new Set(table.columns.filter((column) => column.editable).map((column) => column.name));
  const add = button("marxen-database-button", t("CSV の行を追加"), () => void importRows(view, csvRecords(area.value, known)));
  panel.append(copy, area, add);
}

/** Add one row per record and fill its cells, then show the result. */
async function importRows(view: View, records: ReadonlyArray<Record<string, string>>): Promise<void> {
  let latest = view.stored;
  try {
    for (const cells of records) {
      const before = new Set(latest?.rows.map((row) => row.id));
      latest = await view.viewer.edit(view.source, { kind: "addRow" });
      const added = latest.rows.find((row) => !before.has(row.id));
      for (const [column, value] of Object.entries(cells)) if (added) latest = await view.viewer.edit(view.source, { kind: "setCell", id: added.id, column, value });
    }
  } catch (cause) {
    showError(view, view.t("データベースを更新できません。{{value0}}", { value0: failure(cause) }));
  }
  if (latest && !view.signal?.aborted && view.container.isConnected) draw(view, latest);
}

/** Make `target` accept dropped cards and set their `column` to `value`. */
function dropZone(view: View, table: DatabaseTable, target: HTMLElement, column: string, value: string): void {
  target.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types.includes(ROW_MIME)) return;
    event.preventDefault();
    target.classList.add("marxen-board-over");
  });
  target.addEventListener("dragleave", () => target.classList.remove("marxen-board-over"));
  target.addEventListener("drop", (event) => {
    target.classList.remove("marxen-board-over");
    const row = table.rows.find((item) => item.id === event.dataTransfer?.getData(ROW_MIME));
    if (!row) return;
    event.preventDefault();
    if ((row.cells[column] ?? "") !== value) void apply(view, { kind: "setCell", id: row.id, column, value });
  });
}

/** One draggable card that opens its row panel: the note or title as heading, then up to three other shown values. */
function card(view: View, table: DatabaseTable, index: number, hidden: ReadonlyArray<string | null>): HTMLElement {
  const row = table.rows[index];
  const title = titleColumn(table);
  const element = node("article", "marxen-board-card");
  element.draggable = true;
  element.tabIndex = 0;
  element.addEventListener("dragstart", (event) => {
    event.dataTransfer?.setData(ROW_MIME, row.id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  });
  /** Show this row's properties for editing. */
  const open = () => { view.openRow = row.id; draw(view); };
  element.addEventListener("click", (event) => { if (!(event.target as HTMLElement).closest("button")) open(); });
  element.addEventListener("keydown", (event) => { if (event.key === "Enter" && event.target === element) open(); });
  if (row.path) {
    const path = row.path;
    element.append(button("marxen-database-link", noteTitle(path), () => view.viewer.openNote?.(path)));
  } else element.append(node("strong", "marxen-board-title", (title && row.cells[title]) || view.t("無題")));
  const fields = shownColumns(view, table).filter((column) => column.name !== title && !hidden.includes(column.name) && (row.cells[column.name] ?? "") !== "");
  for (const column of fields.slice(0, 3)) {
    const value = row.cells[column.name];
    const kind = columnKind(column, table.rows);
    const field = node("div", "marxen-board-field");
    if (OPTION_KINDS.includes(kind)) field.append(...(MULTI_KINDS.includes(kind) ? splitValues(value) : [value]).map((option) => pill(view, option)));
    else field.textContent = `${column.name}: ${kind === "checkbox" ? (isChecked(value) ? "✓" : "—") : shown(view, column.name, value)}`;
    element.append(field);
  }
  return element;
}

/** Cards grouped into one column per value of the group property; dragging moves them, and each column adds rows with its value. */
function drawBoard(view: View, table: DatabaseTable, rows: readonly number[], body: HTMLElement): void {
  const { t } = view;
  const group = groupColumn(table, view.options.group);
  if (!group) {
    body.append(node("p", "marxen-database-note-text", t("ボードにする列がありません。group: で列を指定してください。")));
    return;
  }
  const lanes = new Map(groupRows(table, rows, group));
  // Select options with no card yet still get their (empty) column, as in Notion.
  for (const option of optionsFor(view, table, group)) if (!lanes.has(option)) lanes.set(option, []);
  const empty = lanes.get("") ?? [];
  lanes.delete("");
  lanes.set("", empty);
  const board = node("div", "marxen-board");
  for (const [value, indexes] of lanes) {
    const lane = node("section", "marxen-board-lane");
    lane.dataset.value = value;
    const title = node("header", "marxen-board-lane-title");
    title.append(value ? pill(view, value) : node("span", "", t("未設定")), node("span", "marxen-board-count", String(indexes.length)));
    lane.append(title, ...indexes.map((index) => card(view, table, index, [group])));
    lane.append(button("marxen-database-add-row", `+ ${t("新規")}`, () => void addRow(view, { [group]: value })));
    dropZone(view, table, lane, group, value);
    board.append(lane);
  }
  body.append(board);
}

/** Gallery (grid of cards) or list (one line per row). */
function drawCards(view: View, table: DatabaseTable, rows: readonly number[], body: HTMLElement, className: string): void {
  const grouping = groupingOf(view, table);
  for (const [value, members] of grouping ? groupRows(table, rows, grouping) : [["", [...rows]] as [string, number[]]]) {
    if (grouping) body.append(groupHeading(view, value, members.length));
    const holder = node("div", className);
    holder.append(...members.map((index) => card(view, table, index, [])));
    body.append(holder);
  }
}

/** Month grid with rows on their date; dragging a card to a day changes its date. */
function drawCalendar(view: View, table: DatabaseTable, rows: readonly number[], body: HTMLElement): void {
  const { t } = view;
  const column = dateColumn(table, view.options.date);
  if (!column) {
    body.append(node("p", "marxen-database-note-text", t("カレンダーにする日付の列がありません。date: で列を指定してください。")));
    return;
  }
  view.month ??= initialMonth(table, column, new Date());
  const month = view.month;
  const header = node("div", "marxen-calendar-header");
  /** Show another month. */
  const go = (delta: number) => {
    view.month = shiftMonth(month, delta);
    drawBody(view, table, body);
  };
  const previous = button("marxen-database-button", "‹", () => go(-1));
  previous.setAttribute("aria-label", t("前の月"));
  const next = button("marxen-database-button", "›", () => go(1));
  next.setAttribute("aria-label", t("次の月"));
  header.append(previous, node("strong", "", month), next);
  const grid = node("div", "marxen-calendar");
  const weekday = new Intl.DateTimeFormat(document.documentElement.lang || undefined, { weekday: "short", timeZone: "UTC" });
  for (const day of monthGrid(month)[0]) grid.append(node("div", "marxen-calendar-weekday", weekday.format(new Date(`${day}T00:00:00Z`))));
  for (const day of monthGrid(month).flat()) {
    const cell = node("div", `marxen-calendar-day${day.startsWith(month) ? "" : " marxen-calendar-outside"}`);
    cell.append(node("span", "marxen-calendar-date", String(Number(day.slice(8)))));
    for (const index of rows.filter((rowIndex) => (table.rows[rowIndex].cells[column] ?? "").startsWith(day))) cell.append(card(view, table, index, [column]));
    dropZone(view, table, cell, column, day);
    grid.append(cell);
  }
  body.append(header, grid);
}

/**
 * Rows as bars across days, from the `date:` column to the `end:` column (or
 * one day). Clicking a bar opens its row panel; rows without a start date are
 * listed below the chart so they are not lost.
 */
function drawTimeline(view: View, table: DatabaseTable, rows: readonly number[], body: HTMLElement): void {
  const { t } = view;
  const start = dateColumn(table, view.options.date);
  if (!start) {
    body.append(node("p", "marxen-database-note-text", t("タイムラインにする日付の列がありません。date: で列を指定してください。")));
    return;
  }
  const end = view.options.end && view.options.end !== start ? view.options.end : undefined;
  const { days, bars } = timelineBars(table, rows, start, end);
  const title = titleColumn(table);
  /** Name a row is shown with. */
  const label = (index: number) => rowTitle(table, table.rows[index]) || (title && table.rows[index].cells[title]) || t("無題");
  const chart = node("div", "marxen-timeline");
  chart.style.gridTemplateColumns = `minmax(8rem, max-content) repeat(${days.length}, 1.6rem)`;
  chart.append(node("div", "marxen-timeline-corner"));
  for (const day of days) {
    const head = node("div", "marxen-timeline-day", day.endsWith("-01") || day === days[0] ? `${Number(day.slice(5, 7))}/${Number(day.slice(8))}` : String(Number(day.slice(8))));
    head.title = day;
    chart.append(head);
  }
  bars.forEach(({ row, offset, span }, line) => {
    const name = node("div", "marxen-timeline-label", label(row));
    name.style.gridRow = String(line + 2);
    const bar = button("marxen-timeline-bar", label(row), () => { view.openRow = table.rows[row].id; draw(view); });
    bar.style.gridRow = String(line + 2);
    bar.style.gridColumn = `${offset + 2} / span ${span}`;
    bar.title = `${table.rows[row].cells[start]}${end && table.rows[row].cells[end] ? ` → ${table.rows[row].cells[end]}` : ""}`;
    chart.append(name, bar);
  });
  if (bars.length) body.append(chart);
  const undated = rows.filter((index) => !bars.some((bar) => bar.row === index));
  if (undated.length) {
    body.append(node("p", "marxen-database-note-text", t("日付のない行")));
    drawCards(view, table, undated, body, "marxen-list");
  }
}

/**
 * Hydrate every database block under `root`.
 *
 * Without a viewer (browser demo) each block shows its source. With one, the
 * source stays hidden and the block's title names its table or folder; `save`
 * writes view settings chosen in the UI back into the block. No DOM is
 * written after `signal` aborts.
 */
export async function hydrateDatabases(root: HTMLElement, viewer: DatabaseViewer | undefined, signal?: AbortSignal, t: Translator = japaneseTranslator, save?: (update: DatabaseOptionUpdate) => void): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>('[data-marxen-kind="database"]:not([data-invalid]):not([data-hydrated])')];
  await Promise.all(blocks.map(async (block) => {
    const container = block.querySelector<HTMLElement>(".marxen-database");
    const parsed = parseDatabaseBlock(sourceText(block), t);
    if (!container || !parsed.ok || signal?.aborted) return;
    block.dataset.hydrated = "true";
    // Keys typed into cells belong to the cells, not to the surrounding editor or
    // Vim; the shell's capture-phase Vim router skips `data-own-keys` hosts.
    container.dataset.ownKeys = "";
    for (const type of ["keydown", "keyup", "keypress", "compositionstart", "compositionend", "input", "paste"]) {
      container.addEventListener(type, (event) => event.stopPropagation());
    }
    // Escape outside a text field hands the keyboard back to the editor and Vim.
    container.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || (event.target instanceof Element && event.target.closest("input,textarea,select"))) return;
      block.closest(".cm-editor")?.querySelector<HTMLElement>(".cm-content")?.focus();
    });
    if (!viewer) {
      block.dataset.hydrated = "source";
      block.querySelector("details")?.setAttribute("open", "");
      container.remove();
      return;
    }
    const title = block.querySelector(".marxen-special-title");
    if (title) title.textContent = parsed.source.kind === "sqlite" ? parsed.source.table : /^[./]*$/.test(parsed.source.path) ? t("ノート") : noteTitle(parsed.source.path.replace(/\/+$/, ""));
    const view: View = { container, source: parsed.source, viewer, t, signal, options: parsed.options, active: 0, kind: parsed.options.view, search: "", save, related: new Map(), errors: new Map(), selected: new Set() };
    activate(view, shownViews.get(sourceKey(parsed.source)) ?? 0);
    container.replaceChildren(node("p", "marxen-database-note-text", t("読み込んでいます…")));
    try {
      const [table] = await Promise.all([viewer.query(parsed.source), loadRelated(view)]);
      if (signal?.aborted || !container.isConnected) return;
      draw(view, table);
    } catch (cause) {
      if (signal?.aborted) return;
      container.replaceChildren();
      showError(view, t("データベースを読み込めません。{{value0}}", { value0: failure(cause) }));
    }
  }));
}
