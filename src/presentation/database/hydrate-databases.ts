// Database views for fenced `database` blocks (presentation).
//
// Notion-style views over one source: table, board, gallery, list and
// calendar, switched with tabs, with search, a filter, hidden properties,
// typed cells (including colored select and multi-select options) and a row
// panel that edits every property from any view. Built with DOM APIs only (no
// HTML strings from data). Rows come from the injected viewer, which the shell
// binds to one document; without a viewer (browser demo) the block shows its
// source. With `save`, view settings chosen in the UI (tab, sort, filter,
// hidden properties, board and calendar columns) are written back into the
// block, so the block's text never needs to be edited by hand.

import type { DatabaseEdit, DatabaseSource, DatabaseTable } from "../../contracts/contracts";
import type { LabelKey, Translator } from "../../contracts/localization";
import { DATABASE_VIEWS, parseDatabaseBlock, type DatabaseOptionUpdate, type DatabaseOptions, type DatabaseViewKind } from "../../domain/database-block";
import { COLUMN_KINDS, columnKind, columnOptions, dateColumn, groupColumn, groupColumns, groupRows, initialMonth, isChecked, monthGrid, optionColor, shiftMonth, splitValues, titleColumn, visibleRows, type ColumnKind } from "../../domain/database-view";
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
const KIND_LABELS: Record<ColumnKind, LabelKey> = { text: "テキスト", number: "数値", select: "セレクト", multiSelect: "マルチセレクト", date: "日付", checkbox: "チェック", url: "URL", email: "メール", phone: "電話" };
const FILTER_LABELS: ReadonlyArray<[string, LabelKey]> = [["=", "と等しい"], ["!=", "と等しくない"], ["~", "を含む"], [">", "より大きい"], ["<", "より小さい"]];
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

/** A colored option pill, as Notion draws select values. */
function pill(value: string): HTMLSpanElement {
  const element = node("span", "marxen-option", value);
  element.dataset.color = optionColor(value);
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
  /** Row shown in the row panel; it stays open across redraws. */
  openRow?: string;
  /** Write chosen view settings back into the block; absent in read-only previews. */
  save?: (update: DatabaseOptionUpdate) => void;
}

/** Remember a view setting locally and in the block when the block can be written. */
function setOptions(view: View, update: DatabaseOptionUpdate): void {
  for (const [key, value] of Object.entries(update) as Array<[keyof DatabaseOptionUpdate, string | null]>) {
    if (key === "view") view.kind = (value as DatabaseViewKind | null) ?? "table";
    else if (key === "hide") view.options.hide = value ? splitValues(value) : undefined;
    else view.options[key] = value || undefined;
  }
  view.save?.(update);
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
    for (const [column, value] of Object.entries(cells)) {
      if (added && value) table = await view.viewer.edit(view.source, { kind: "setCell", id: added.id, column, value });
    }
    if (view.signal?.aborted || !view.container.isConnected) return;
    if (added && view.kind !== "table") view.openRow = added.id;
    draw(view, table);
    if (added) view.container.querySelector<HTMLElement>(`[data-place="${view.kind === "table" ? "grid" : "panel"}"][data-row="${CSS.escape(added.id)}"]`)?.focus();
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
function optionPicker(view: View, table: DatabaseTable, anchor: HTMLElement, rowId: string, column: string, multi: boolean): void {
  const { t } = view;
  view.container.querySelector(".marxen-option-picker")?.remove();
  const row = table.rows.find((item) => item.id === rowId);
  if (!row) return;
  const stored = row.cells[column] ?? "";
  const chosen = new Set(multi ? splitValues(stored) : stored ? [stored] : []);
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
    if (commit && multi && value !== splitValues(stored).join(", ")) void apply(view, { kind: "setCell", id: rowId, column, value });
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
    if (value !== stored) void apply(view, { kind: "setCell", id: rowId, column, value });
  };
  /** List matching options, the chosen ones marked, plus a create entry for new text. */
  const render = () => {
    const typed = query.value.replace(/,/g, " ").trim();
    const options = [...new Set([...columnOptions(table, column), ...chosen])].filter((option) => option.toLowerCase().includes(typed.toLowerCase()));
    const entries: Array<[string, HTMLElement]> = options.map((option) => [option, pill(option)]);
    if (typed && !options.includes(typed)) entries.push([typed, Object.assign(node("span", "marxen-option-create"), { textContent: t("「{{value0}}」を作成", { value0: typed }) })]);
    active = Math.min(active, Math.max(entries.length - 1, 0));
    list.replaceChildren(...entries.map(([option, label], index) => {
      const item = button("marxen-option-item", "", () => choose(option));
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(chosen.has(option)));
      item.dataset.active = String(index === active);
      item.tabIndex = -1;
      item.append(label);
      if (chosen.has(option)) item.append(node("span", "marxen-option-check", "✓"));
      return item;
    }));
  };
  query.addEventListener("input", () => { active = 0; render(); });
  query.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const items = [...list.children] as HTMLButtonElement[];
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      active = (active + (event.key === "ArrowDown" ? 1 : items.length - 1)) % Math.max(items.length, 1);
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
 * One typed editor for a cell, in the grid (`place` "grid") or the row panel.
 * Text-like inputs commit on blur and Escape restores the stored value;
 * selects open the option list.
 */
function cellEditor(view: View, table: DatabaseTable, rowIndex: number, column: string, kind: ColumnKind, place: "grid" | "panel"): HTMLElement {
  const row = table.rows[rowIndex];
  const stored = row.cells[column] ?? "";
  if (kind === "select" || kind === "multiSelect") {
    const cell = button("marxen-database-select-cell", "", () => optionPicker(view, table, cell, row.id, column, kind === "multiSelect"));
    cell.append(...(kind === "select" ? (stored ? [stored] : []) : splitValues(stored)).map(pill));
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

/** Name field and kind choice for a new column; Enter adds it, Escape cancels. */
function columnForm(view: View): void {
  const { t } = view;
  const form = openPanel(view, "add");
  if (!form) return;
  const name = node("input", "marxen-database-input marxen-database-new-column");
  name.placeholder = t("新しい列の名前");
  name.setAttribute("aria-label", t("新しい列の名前"));
  const kind = select(t("列の種類"), COLUMN_KINDS.map((value) => [value, t(KIND_LABELS[value])]), "text", () => name.focus());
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

/** Options naming `from` now name `to`, so a renamed column keeps its sort, filter, board, calendar and hidden roles. */
function renamedOptions(view: View, from: string, to: string): DatabaseOptionUpdate {
  const update: DatabaseOptionUpdate = {};
  const sort = /^\s*(.+?)(\s+(?:asc|desc))?\s*$/i.exec(view.options.sort ?? "");
  if (sort?.[1] === from) update.sort = `${to}${sort[2] ?? ""}`;
  const filter = /^\s*(.+?)(\s*(?:!=|=|~|>=|<=|>|<).*)$/.exec(view.options.filter ?? "");
  if (filter?.[1] === from) update.filter = `${to}${filter[2]}`;
  if (view.options.group === from) update.group = to;
  if (view.options.date === from) update.date = to;
  if (view.options.hide?.includes(from)) update.hide = view.options.hide.map((name) => (name === from ? to : name)).join(", ");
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

/** One condition `column operator value`, applied at once and saved as the block's `filter:`. */
function filterPanel(view: View, table: DatabaseTable): void {
  const { t } = view;
  const panel = openPanel(view, "filter");
  if (!panel) return;
  const current = /^\s*(.+?)\s*(!=|=|~|>=|<=|>|<)\s*(.*?)\s*$/.exec(view.options.filter ?? "");
  const column = select(t("列"), table.columns.map((item): [string, string] => [item.name, item.name]), current?.[1] ?? table.columns[0]?.name ?? "", () => value.focus());
  const operator = select(t("条件"), FILTER_LABELS.map(([op, label]): [string, string] => [op, t(label)]), current?.[2] ?? "=", () => value.focus());
  const value = node("input", "marxen-database-input");
  value.value = current?.[3] ?? "";
  value.placeholder = t("値（空なら空欄の行）");
  value.setAttribute("aria-label", t("値（空なら空欄の行）"));
  /** Save and show the filter, or clear it. */
  const set = (filter: string | null) => {
    setOptions(view, { filter });
    panel.remove();
    draw(view, table);
  };
  value.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") set(`${column.value} ${operator.value} ${value.value.trim()}`);
    if (event.key === "Escape") panel.remove();
  });
  panel.append(column, operator, value, button("marxen-database-button", t("適用"), () => set(`${column.value} ${operator.value} ${value.value.trim()}`)));
  if (view.options.filter) panel.append(button("marxen-database-button", t("解除"), () => set(null)));
  value.focus();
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
    else field.textContent = row.cells[column.name] ?? "";
    grid.append(field);
  }
  panel.append(grid);
  view.container.querySelector(".marxen-database-toolbar")?.after(panel);
}

/** Redraw the whole view: tabs, toolbar, an open row panel and the chosen layout. */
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
  const groups = groupColumns(table).map((name): [string, string] => [name, name]);
  const dates = table.columns.filter((column) => columnKind(column, table.rows) === "date").map((column): [string, string] => [column.name, column.name]);
  const group = groupColumn(table, view.options.group);
  const date = dateColumn(table, view.options.date);
  if (view.kind === "board" && group && groups.length > 1) toolbar.append(select(t("ボードの列"), groups, group, (value) => { setOptions(view, { group: value }); drawBody(view, table, body); }));
  if (view.kind === "calendar" && date && dates.length > 1) toolbar.append(select(t("カレンダーの日付"), dates, date, (value) => { setOptions(view, { date: value }); drawBody(view, table, body); }));
  const filter = button("marxen-database-button", view.options.filter ? `${t("絞り込み")}: ${view.options.filter}` : t("絞り込み"), () => filterPanel(view, table));
  if (view.options.filter) filter.dataset.active = "true";
  const hidden = view.options.hide?.filter((name) => table.columns.some((column) => column.name === name)).length ?? 0;
  const properties = button("marxen-database-button", hidden ? `${t("プロパティ")} (${t("{{value0}} 件非表示", { value0: hidden })})` : t("プロパティ"), () => propertiesPanel(view, table));
  toolbar.append(filter, properties, button("marxen-database-button marxen-database-primary", t("新規"), () => void addRow(view)));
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
  if (view.kind === "table") return drawTable(view, table, rows, body);
  if (table.rows.length === 0) body.append(node("p", "marxen-database-note-text", view.source.kind === "folder" ? view.t("このフォルダーにノートがありません。") : view.t("行がありません。「新規」で追加できます。")));
  else if (rows.length === 0) body.append(node("p", "marxen-database-note-text", view.t("一致する行がありません。")));
  if (table.rows.length === 0 && view.kind !== "board") return;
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
  label.title = `${t(KIND_LABELS[columnKind(column, table.rows)])} · ${t("並べ替え")}`;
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

/** Editable grid: one typed editor per cell, a note link for folders, open and delete per row, and add buttons for rows and columns. */
function drawTable(view: View, table: DatabaseTable, rows: readonly number[], body: HTMLElement): void {
  const { t } = view;
  const folder = view.source.kind === "folder";
  const columns = shownColumns(view, table);
  const kinds = new Map(table.columns.map((column) => [column.name, columnKind(column, table.rows)]));
  const grid = node("table", "marxen-database-table");
  const head = grid.createTHead().insertRow();
  if (folder) head.append(node("th", "", t("ノート")));
  for (const column of columns) head.append(headerCell(view, table, body, column));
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
    for (const column of columns) {
      const cell = node("td", "");
      if (column.editable) cell.append(cellEditor(view, table, rowIndex, column.name, kinds.get(column.name) ?? "text", "grid"));
      else cell.textContent = row.cells[column.name] ?? "";
      tr.append(cell);
    }
    const actions = node("td", "marxen-database-actions");
    const open = button("marxen-database-button", "⤢", () => { view.openRow = row.id; draw(view, table); });
    open.setAttribute("aria-label", t("行を開く"));
    open.title = t("行を開く");
    const remove = button("marxen-database-button", "×", () => void apply(view, { kind: "deleteRow", id: row.id }));
    remove.setAttribute("aria-label", t("行を削除"));
    remove.title = t("行を削除");
    actions.append(open, remove);
    tr.append(actions);
  }
  const span = columns.length + (folder ? 2 : 1);
  if (table.rows.length > 0 && rows.length === 0) {
    const empty = node("td", "marxen-database-note-text", t("一致する行がありません。"));
    empty.colSpan = span;
    tbody.insertRow().append(empty);
  }
  const footer = node("td", "marxen-database-footer");
  footer.colSpan = span;
  footer.append(button("marxen-database-add-row", `+ ${t("新規")}`, () => void addRow(view)));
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
  const open = () => { view.openRow = row.id; draw(view, table); };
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
    if (kind === "select" || kind === "multiSelect") field.append(...(kind === "select" ? [value] : splitValues(value)).map(pill));
    else field.textContent = `${column.name}: ${kind === "checkbox" ? (isChecked(value) ? "✓" : "—") : value}`;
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
  for (const option of columnOptions(table, group)) if (!lanes.has(option)) lanes.set(option, []);
  const empty = lanes.get("") ?? [];
  lanes.delete("");
  lanes.set("", empty);
  const board = node("div", "marxen-board");
  for (const [value, indexes] of lanes) {
    const lane = node("section", "marxen-board-lane");
    lane.dataset.value = value;
    const title = node("header", "marxen-board-lane-title");
    title.append(value ? pill(value) : node("span", "", t("未設定")), node("span", "marxen-board-count", String(indexes.length)));
    lane.append(title, ...indexes.map((index) => card(view, table, index, [group])));
    lane.append(button("marxen-database-add-row", `+ ${t("新規")}`, () => void addRow(view, { [group]: value })));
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
