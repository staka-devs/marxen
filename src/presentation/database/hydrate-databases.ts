// Database views for fenced `database` blocks (presentation).
//
// Notion-style views over one source: table, board, gallery, list and
// calendar, switched with tabs, with search and typed cells. Built with DOM
// APIs only (no HTML strings from data). Rows come from the injected viewer,
// which the shell binds to one document; without a viewer (browser demo) the
// block shows its source. With `save`, view settings chosen in the UI (tab,
// sort, board and calendar columns) are written back into the block, so the
// block's text never needs to be edited by hand.

import type { DatabaseEdit, DatabaseSource, DatabaseTable } from "../../contracts/contracts";
import type { LabelKey, Translator } from "../../contracts/localization";
import { DATABASE_VIEWS, parseDatabaseBlock, type DatabaseOptionUpdate, type DatabaseOptions, type DatabaseViewKind } from "../../domain/database-block";
import { columnKind, dateColumn, groupColumn, groupRows, initialMonth, isChecked, monthGrid, shiftMonth, titleColumn, visibleRows, type ColumnKind } from "../../domain/database-view";
import { japaneseTranslator } from "../../domain/localization";

/** Document-bound access to database views. */
export interface DatabaseViewer {
  /** Read the rows of a view. */
  query(source: DatabaseSource): Promise<DatabaseTable>;
  /** Apply one edit and return the refreshed rows. */
  edit(source: DatabaseSource, edit: DatabaseEdit): Promise<DatabaseTable>;
  /** Open a folder-view note in the editor. */
  openNote?(path: string): void;
}

const VIEW_LABELS: Record<DatabaseViewKind, LabelKey> = { table: "表", board: "ボード", gallery: "ギャラリー", list: "リスト", calendar: "カレンダー" };
const KIND_LABELS: Record<ColumnKind, LabelKey> = { text: "テキスト", number: "数値", date: "日付", checkbox: "チェック" };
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

/** Note file name without folders or the Markdown extension. */
function noteTitle(path: string): string {
  return (path.split("/").at(-1) ?? path).replace(/\.(md|markdown)$/i, "");
}

/** Mutable state of one hydrated view. */
interface View {
  container: HTMLElement;
  source: DatabaseSource;
  viewer: DatabaseViewer;
  t: Translator;
  signal?: AbortSignal;
  options: DatabaseOptions;
  /** Shown view; starts at the block's `view:` and follows the tabs. */
  kind: DatabaseViewKind;
  search: string;
  /** Calendar month `YYYY-MM`, set on first calendar draw. */
  month?: string;
  table?: DatabaseTable;
  /** Write chosen view settings back into the block; absent in read-only previews. */
  save?: (update: DatabaseOptionUpdate) => void;
}

/** Remember a view setting locally and in the block when the block can be written. */
function setOptions(view: View, update: DatabaseOptionUpdate): void {
  for (const [key, value] of Object.entries(update) as Array<[keyof DatabaseOptionUpdate, string | null]>) {
    if (key === "view") view.kind = (value as DatabaseViewKind | null) ?? "table";
    else view.options[key] = value || undefined;
  }
  view.save?.(update);
}

/**
 * Run an edit, then redraw. The cell that has focus when the rows come back
 * keeps focus and any text typed into it meanwhile; `focusNewRow` instead
 * focuses the first cell of the row the edit added.
 */
async function apply(view: View, edit: DatabaseEdit, focusNewRow = false): Promise<void> {
  const before = new Set(view.table?.rows.map((row) => row.id));
  try {
    const table = await view.viewer.edit(view.source, edit);
    if (view.signal?.aborted || !view.container.isConnected) return;
    const active = document.activeElement;
    const typing = active instanceof HTMLInputElement && view.container.contains(active) && active.dataset.row ? { row: active.dataset.row, column: active.dataset.column ?? "", value: active.value, at: active.type === "text" ? active.selectionStart : null } : null;
    draw(view, table);
    const added = focusNewRow ? table.rows.find((row) => !before.has(row.id)) : undefined;
    if (added) {
      view.container.querySelector<HTMLInputElement>(`input[data-row="${CSS.escape(added.id)}"]`)?.focus();
      return;
    }
    if (!typing) return;
    const input = view.container.querySelector<HTMLInputElement>(`input[data-row="${CSS.escape(typing.row)}"][data-column="${CSS.escape(typing.column)}"]`);
    if (!input) return;
    if (input.type !== "checkbox") input.value = typing.value;
    input.focus();
    if (typing.at !== null) input.setSelectionRange(typing.at, typing.at);
  } catch (cause) {
    if (view.signal?.aborted) return;
    showError(view, view.t("データベースを更新できません。{{value0}}", { value0: failure(cause) }));
  }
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
function moveFocus(view: View, from: HTMLInputElement, step: "left" | "right" | "up" | "down"): void {
  const cells = [...view.container.querySelectorAll<HTMLInputElement>("table input[data-row]")];
  const index = cells.indexOf(from);
  let target: HTMLInputElement | undefined;
  if (step === "left" || step === "right") target = cells[index + (step === "right" ? 1 : -1)];
  else {
    const rows = [...new Set(cells.map((cell) => cell.dataset.row))];
    const row = rows[rows.indexOf(from.dataset.row) + (step === "down" ? 1 : -1)];
    target = cells.find((cell) => cell.dataset.row === row && cell.dataset.column === from.dataset.column);
  }
  if (target) {
    target.focus();
    if (target.type === "text") target.select();
  } else from.blur();
}

/** One typed cell editor; changes commit on blur, Escape restores the stored value. */
function cellInput(view: View, table: DatabaseTable, rowIndex: number, column: string, kind: ColumnKind): HTMLInputElement {
  const row = table.rows[rowIndex];
  const stored = row.cells[column] ?? "";
  const input = node("input", "marxen-database-input");
  input.dataset.row = row.id;
  input.dataset.column = column;
  input.setAttribute("aria-label", `${column} ${rowIndex + 1}`);
  /** Send the value when it changed. */
  const commit = (value: string) => { if (value !== stored) void apply(view, { kind: "setCell", id: row.id, column, value }); };
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      if (input.type !== "checkbox") input.value = stored;
      input.blur();
    } else if (event.key === "Tab" || (event.key === "Enter" && input.type !== "checkbox")) {
      event.preventDefault();
      moveFocus(view, input, event.key === "Tab" ? (event.shiftKey ? "left" : "right") : event.shiftKey ? "up" : "down");
    }
  });
  if (kind === "checkbox") {
    input.type = "checkbox";
    input.checked = isChecked(stored);
    input.addEventListener("change", () => commit(checkboxValue(view, input.checked)));
    return input;
  }
  input.type = kind === "number" ? "number" : kind === "date" ? "date" : "text";
  input.value = kind === "date" ? stored.slice(0, 10) : stored;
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
  if (current?.dataset.panel === id) return null;
  const panel = node("div", "marxen-database-popover");
  panel.dataset.panel = id;
  view.container.querySelector(".marxen-database-toolbar")?.after(panel);
  return panel;
}

/** Name field and kind choice for a new column; Enter adds it, Escape cancels. */
function columnForm(view: View): void {
  const { t } = view;
  const form = openPanel(view, "add");
  if (!form) return;
  const name = node("input", "marxen-database-input marxen-database-new-column");
  name.placeholder = t("新しい列の名前");
  name.setAttribute("aria-label", t("新しい列の名前"));
  const kind = select(t("列の種類"), Object.entries(KIND_LABELS).map(([value, label]) => [value, t(label)]), "text", () => name.focus());
  if (view.source.kind === "folder") kind.hidden = true;
  /** Add the column when it has a name. */
  const add = () => { if (name.value.trim()) void apply(view, { kind: "addColumn", name: name.value.trim(), columnType: kind.value }); };
  form.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") form.remove();
    if (event.key === "Enter") add();
  });
  form.append(name, kind, button("marxen-database-button", t("列を追加"), add));
  name.focus();
}

/** Options naming `from` now name `to`, so a renamed column keeps its sort, board and calendar role. */
function renamedOptions(view: View, from: string, to: string): DatabaseOptionUpdate {
  const update: DatabaseOptionUpdate = {};
  const sort = /^\s*(.+?)(\s+(?:asc|desc))?\s*$/i.exec(view.options.sort ?? "");
  if (sort?.[1] === from) update.sort = `${to}${sort[2] ?? ""}`;
  if (view.options.group === from) update.group = to;
  if (view.options.date === from) update.date = to;
  return update;
}

/** Rename and delete for one SQLite column; deleting asks for a second press. */
function columnMenu(view: View, column: string): void {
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
    const update = renamedOptions(view, column, next);
    void apply(view, { kind: "renameColumn", column, name: next }).then(() => { if (Object.keys(update).length) setOptions(view, update); });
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
    void apply(view, { kind: "deleteColumn", column });
  });
  menu.append(name, button("marxen-database-button", t("名前を変更"), rename), remove);
  name.select();
}

/** Redraw the whole view: tabs, toolbar and the chosen layout. */
function draw(view: View, table: DatabaseTable): void {
  const { container, t } = view;
  view.table = table;
  container.replaceChildren();
  const tabs = node("div", "marxen-database-tabs");
  tabs.setAttribute("role", "tablist");
  for (const kind of DATABASE_VIEWS) {
    const tab = button("marxen-database-tab", t(VIEW_LABELS[kind]), () => {
      setOptions(view, { view: kind });
      draw(view, table);
    });
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(kind === view.kind));
    tabs.append(tab);
  }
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
  const texts = table.columns.filter((column) => column.editable && columnKind(column, table.rows) === "text").map((column): [string, string] => [column.name, column.name]);
  const dates = table.columns.filter((column) => columnKind(column, table.rows) === "date").map((column): [string, string] => [column.name, column.name]);
  const group = groupColumn(table, view.options.group);
  const date = dateColumn(table, view.options.date);
  if (view.kind === "board" && group && texts.length > 1) toolbar.append(select(t("ボードの列"), texts, group, (value) => { setOptions(view, { group: value }); drawBody(view, table, body); }));
  if (view.kind === "calendar" && date && dates.length > 1) toolbar.append(select(t("カレンダーの日付"), dates, date, (value) => { setOptions(view, { date: value }); drawBody(view, table, body); }));
  toolbar.append(button("marxen-database-button marxen-database-primary", t("新規"), () => void apply(view, { kind: "addRow" }, true)));
  container.append(tabs, toolbar, body);
  drawBody(view, table, body);
  if (table.truncated) container.append(node("p", "marxen-database-note-text", t("先頭 1000 行だけを表示しています。")));
}

/** Fill the layout area for the current view, search and block options. */
function drawBody(view: View, table: DatabaseTable, body: HTMLElement): void {
  const rows = visibleRows(table, { filter: view.options.filter, sort: view.options.sort, search: view.search });
  body.replaceChildren();
  if (view.kind === "table") return drawTable(view, table, rows, body);
  if (table.rows.length === 0) body.append(node("p", "marxen-database-note-text", view.source.kind === "folder" ? view.t("このフォルダーにノートがありません。") : view.t("行がありません。「新規」で追加できます。")));
  else if (rows.length === 0) body.append(node("p", "marxen-database-note-text", view.t("一致する行がありません。")));
  if (table.rows.length === 0) return;
  if (view.kind === "board") drawBoard(view, table, rows, body);
  else if (view.kind === "gallery") drawCards(view, table, rows, body, "marxen-gallery");
  else if (view.kind === "list") drawCards(view, table, rows, body, "marxen-list");
  else drawCalendar(view, table, rows, body);
}

/** Header cell: the name sorts (ascending, descending, off); SQLite columns get a menu. */
function headerCell(view: View, table: DatabaseTable, body: HTMLElement, column: DatabaseTable["columns"][number]): HTMLTableCellElement {
  const { t } = view;
  const cell = node("th", "");
  const sort = /^\s*(.+?)(?:\s+(asc|desc))?\s*$/i.exec(view.options.sort ?? "");
  const direction = sort?.[1] === column.name ? (sort[2]?.toLowerCase() === "desc" ? "desc" : "asc") : null;
  const label = button("marxen-database-column", `${column.name}${direction === "asc" ? " ↑" : direction === "desc" ? " ↓" : ""}`, () => {
    setOptions(view, { sort: direction === null ? column.name : direction === "asc" ? `${column.name} desc` : null });
    drawBody(view, table, body);
  });
  label.title = t("並べ替え");
  if (direction) cell.setAttribute("aria-sort", direction === "asc" ? "ascending" : "descending");
  cell.append(label);
  if (view.source.kind === "sqlite" && column.editable) {
    const more = button("marxen-database-button marxen-database-more", "⋯", () => columnMenu(view, column.name));
    more.setAttribute("aria-label", t("列のメニュー"));
    more.title = t("列のメニュー");
    cell.append(more);
  }
  return cell;
}

/** Editable grid: one typed input per cell, a note link for folders, row deletion, and add buttons for rows and columns. */
function drawTable(view: View, table: DatabaseTable, rows: readonly number[], body: HTMLElement): void {
  const { t } = view;
  const folder = view.source.kind === "folder";
  const kinds = new Map(table.columns.map((column) => [column.name, columnKind(column, table.rows)]));
  const grid = node("table", "marxen-database-table");
  const head = grid.createTHead().insertRow();
  if (folder) head.append(node("th", "", t("ノート")));
  for (const column of table.columns) head.append(headerCell(view, table, body, column));
  const addColumn = node("th", "marxen-database-actions");
  const plus = button("marxen-database-button", "+", () => columnForm(view));
  plus.setAttribute("aria-label", t("列を追加"));
  plus.title = t("列を追加");
  addColumn.append(plus);
  head.append(addColumn);
  const tbody = grid.createTBody();
  for (const rowIndex of rows) {
    const row = table.rows[rowIndex];
    const tr = tbody.insertRow();
    if (folder && row.path) {
      const cell = node("td", "marxen-database-note");
      const path = row.path;
      cell.append(button("marxen-database-link", noteTitle(path), () => view.viewer.openNote?.(path)));
      tr.append(cell);
    }
    for (const column of table.columns) {
      const cell = node("td", "");
      if (column.editable) cell.append(cellInput(view, table, rowIndex, column.name, kinds.get(column.name) ?? "text"));
      else cell.textContent = row.cells[column.name] ?? "";
      tr.append(cell);
    }
    const actions = node("td", "marxen-database-actions");
    const remove = button("marxen-database-button", "×", () => void apply(view, { kind: "deleteRow", id: row.id }));
    remove.setAttribute("aria-label", t("行を削除"));
    remove.title = t("行を削除");
    actions.append(remove);
    tr.append(actions);
  }
  if (table.rows.length > 0 && rows.length === 0) {
    const empty = node("td", "marxen-database-note-text", t("一致する行がありません。"));
    empty.colSpan = table.columns.length + (folder ? 2 : 1);
    tbody.insertRow().append(empty);
  }
  const footer = node("td", "marxen-database-footer");
  footer.colSpan = table.columns.length + (folder ? 2 : 1);
  footer.append(button("marxen-database-add-row", `+ ${t("新規")}`, () => void apply(view, { kind: "addRow" }, true)));
  grid.createTFoot().insertRow().append(footer);
  body.append(grid);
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

/** One draggable card: the note or title column as heading, then up to three other values. */
function card(view: View, table: DatabaseTable, index: number, hidden: ReadonlyArray<string | null>): HTMLElement {
  const row = table.rows[index];
  const title = titleColumn(table);
  const element = node("article", "marxen-board-card");
  element.draggable = true;
  element.addEventListener("dragstart", (event) => {
    event.dataTransfer?.setData(ROW_MIME, row.id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  });
  if (row.path) {
    const path = row.path;
    element.append(button("marxen-database-link", noteTitle(path), () => view.viewer.openNote?.(path)));
  } else element.append(node("strong", "marxen-board-title", (title && row.cells[title]) || view.t("無題")));
  const fields = table.columns.filter((column) => column.name !== title && !hidden.includes(column.name) && (row.cells[column.name] ?? "") !== "");
  for (const column of fields.slice(0, 3)) {
    const value = row.cells[column.name];
    const shown = columnKind(column, table.rows) === "checkbox" ? (isChecked(value) ? "✓" : "—") : value;
    element.append(node("div", "marxen-board-field", `${column.name}: ${shown}`));
  }
  return element;
}

/** Cards grouped into one column per value of the group property; dragging moves them. */
function drawBoard(view: View, table: DatabaseTable, rows: readonly number[], body: HTMLElement): void {
  const group = groupColumn(table, view.options.group);
  if (!group) {
    body.append(node("p", "marxen-database-note-text", view.t("ボードにする列がありません。group: で列を指定してください。")));
    return;
  }
  const board = node("div", "marxen-board");
  for (const [value, indexes] of groupRows(table, rows, group)) {
    const lane = node("section", "marxen-board-lane");
    lane.dataset.value = value;
    const title = node("header", "marxen-board-lane-title", value || view.t("未設定"));
    title.append(node("span", "marxen-board-count", String(indexes.length)));
    lane.append(title, ...indexes.map((index) => card(view, table, index, [group])));
    dropZone(view, table, lane, group, value);
    board.append(lane);
  }
  body.append(board);
}

/** Gallery (grid of cards) or list (one line per row). */
function drawCards(view: View, table: DatabaseTable, rows: readonly number[], body: HTMLElement, className: string): void {
  const holder = node("div", className);
  holder.append(...rows.map((index) => card(view, table, index, [])));
  body.append(holder);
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
    // Keys typed into cells belong to the cells, not to the surrounding editor or Vim.
    for (const type of ["keydown", "keyup", "keypress", "compositionstart", "compositionend", "input", "paste"]) {
      container.addEventListener(type, (event) => event.stopPropagation());
    }
    if (!viewer) {
      block.dataset.hydrated = "source";
      block.querySelector("details")?.setAttribute("open", "");
      container.remove();
      return;
    }
    const title = block.querySelector(".marxen-special-title");
    if (title) title.textContent = parsed.source.kind === "sqlite" ? parsed.source.table : /^[./]*$/.test(parsed.source.path) ? t("ノート") : noteTitle(parsed.source.path.replace(/\/+$/, ""));
    const view: View = { container, source: parsed.source, viewer, t, signal, options: parsed.options, kind: parsed.options.view, search: "", save };
    container.replaceChildren(node("p", "marxen-database-note-text", t("読み込んでいます…")));
    try {
      const table = await viewer.query(parsed.source);
      if (signal?.aborted || !container.isConnected) return;
      draw(view, table);
    } catch (cause) {
      if (signal?.aborted) return;
      container.replaceChildren();
      showError(view, t("データベースを読み込めません。{{value0}}", { value0: failure(cause) }));
    }
  }));
}
