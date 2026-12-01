// Database views for fenced `database` blocks (presentation).
//
// Notion-style views over one source: table, board, gallery, list and
// calendar, switched with tabs, with search and typed cells. Built with DOM
// APIs only (no HTML strings from data). Rows come from the injected viewer,
// which the shell binds to one document; without a viewer (browser demo) the
// block shows its source.

import type { DatabaseEdit, DatabaseSource, DatabaseTable } from "../../contracts/contracts";
import type { LabelKey, Translator } from "../../contracts/localization";
import { DATABASE_VIEWS, parseDatabaseBlock, type DatabaseOptions, type DatabaseViewKind } from "../../domain/database-block";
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
}

/** Run an edit, then redraw; focus returns to the same row and column when they still exist. */
async function apply(view: View, edit: DatabaseEdit, focus?: { row: string; column: string }): Promise<void> {
  try {
    const table = await view.viewer.edit(view.source, edit);
    if (view.signal?.aborted || !view.container.isConnected) return;
    draw(view, table);
    if (focus) view.container.querySelector<HTMLInputElement>(`input[data-row="${CSS.escape(focus.row)}"][data-column="${CSS.escape(focus.column)}"]`)?.focus();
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

/** One typed cell editor; Enter commits (text) and Escape restores the stored value. */
function cellInput(view: View, table: DatabaseTable, rowIndex: number, column: string, kind: ColumnKind): HTMLInputElement {
  const row = table.rows[rowIndex];
  const stored = row.cells[column] ?? "";
  const input = node("input", "marxen-database-input");
  input.dataset.row = row.id;
  input.dataset.column = column;
  input.setAttribute("aria-label", `${column} ${rowIndex + 1}`);
  /** Send the value when it changed. */
  const commit = (value: string) => { if (value !== stored) void apply(view, { kind: "setCell", id: row.id, column, value }, { row: row.id, column }); };
  if (kind === "checkbox") {
    input.type = "checkbox";
    input.checked = isChecked(stored);
    input.addEventListener("change", () => commit(checkboxValue(view, input.checked)));
    return input;
  }
  input.type = kind === "number" ? "number" : kind === "date" ? "date" : "text";
  input.value = kind === "date" ? stored.slice(0, 10) : stored;
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      input.value = stored;
      input.blur();
    } else if (event.key === "Enter") {
      event.preventDefault();
      input.blur();
    }
  });
  input.addEventListener("change", () => commit(input.value));
  return input;
}

/** Inline name field for a new column; Enter adds it, Escape cancels. */
function columnForm(view: View, toolbar: HTMLElement): void {
  if (toolbar.querySelector("input.marxen-database-new-column")) return;
  const input = node("input", "marxen-database-input marxen-database-new-column");
  input.placeholder = view.t("新しい列の名前");
  input.setAttribute("aria-label", view.t("新しい列の名前"));
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") input.remove();
    if (event.key === "Enter" && input.value.trim()) void apply(view, { kind: "addColumn", name: input.value.trim() });
  });
  toolbar.append(input);
  input.focus();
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
      view.kind = kind;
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
  toolbar.append(
    search,
    button("marxen-database-button", t("新規"), () => void apply(view, { kind: "addRow" })),
    button("marxen-database-button", t("列を追加"), () => columnForm(view, toolbar)),
  );
  container.append(tabs, toolbar, body);
  drawBody(view, table, body);
  if (table.truncated) container.append(node("p", "marxen-database-note-text", t("先頭 1000 行だけを表示しています。")));
}

/** Fill the layout area for the current view, search and block options. */
function drawBody(view: View, table: DatabaseTable, body: HTMLElement): void {
  const rows = visibleRows(table, { filter: view.options.filter, sort: view.options.sort, search: view.search });
  body.replaceChildren();
  if (table.rows.length === 0) body.append(node("p", "marxen-database-note-text", view.source.kind === "folder" ? view.t("このフォルダーにノートがありません。") : view.t("行がありません。「新規」で追加できます。")));
  else if (rows.length === 0) body.append(node("p", "marxen-database-note-text", view.t("一致する行がありません。")));
  if (table.rows.length === 0) return;
  if (view.kind === "board") drawBoard(view, table, rows, body);
  else if (view.kind === "gallery") drawCards(view, table, rows, body, "marxen-gallery");
  else if (view.kind === "list") drawCards(view, table, rows, body, "marxen-list");
  else if (view.kind === "calendar") drawCalendar(view, table, rows, body);
  else drawTable(view, table, rows, body);
}

/** Editable grid: one typed input per cell, a note link for folders, and row deletion. */
function drawTable(view: View, table: DatabaseTable, rows: readonly number[], body: HTMLElement): void {
  const { t } = view;
  const folder = view.source.kind === "folder";
  const kinds = new Map(table.columns.map((column) => [column.name, columnKind(column, table.rows)]));
  const grid = node("table", "marxen-database-table");
  const head = grid.createTHead().insertRow();
  if (folder) head.append(node("th", "", t("ノート")));
  for (const column of table.columns) head.append(node("th", "", column.name));
  head.append(node("th", "marxen-database-actions"));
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
 * Without a viewer (browser demo) each block shows its source. No DOM is written after `signal` aborts.
 */
export async function hydrateDatabases(root: HTMLElement, viewer: DatabaseViewer | undefined, signal?: AbortSignal, t: Translator = japaneseTranslator): Promise<void> {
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
      block.querySelector("details")?.setAttribute("open", "");
      container.remove();
      return;
    }
    const view: View = { container, source: parsed.source, viewer, t, signal, options: parsed.options, kind: parsed.options.view, search: "" };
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
