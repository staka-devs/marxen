// @vitest-environment jsdom
import { describe, expect, it, vi, type Mock } from "vitest";
import type { DatabaseSource, DatabaseTable } from "../../contracts/contracts";
import { hydrateDatabases } from "./hydrate-databases";

const table: DatabaseTable = {
  columns: [{ name: "status", editable: true, kind: "" }],
  rows: [
    { id: "tasks/a.md", cells: { status: "todo" }, path: "tasks/a.md" },
    { id: "tasks/b.md", cells: {}, path: "tasks/b.md" },
  ],
  truncated: false,
};

/** Settings of one view in the views the database last wrote into its block. */
function saved(save: Mock, index = 0): Record<string, string> {
  const views = [...save.mock.calls].reverse().map((call) => call[0]?.views).find(Boolean);
  return views?.[index]?.settings;
}

/** Click the tab, or the add-view menu entry, with this text. */
function choose(root: HTMLElement, selector: string, text: string): void {
  [...root.querySelectorAll<HTMLButtonElement>(selector)].find((item) => item.textContent === text)!.click();
}

/** Mount one database block the way the render pipeline emits it. */
function mount(source: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = `<div class="marxen-special" data-marxen-kind="database"><div class="marxen-database"></div><details class="marxen-source"><pre><code></code></pre></details></div>`;
  root.querySelector("code")!.textContent = source;
  document.body.append(root);
  return root;
}

describe("hydrateDatabases", () => {
  it("shows the source without explanations when no viewer is given", async () => {
    const root = mount("folder: tasks");
    await hydrateDatabases(root, undefined);
    expect(root.querySelector(".marxen-database")).toBeNull();
    expect(root.querySelector("details")?.hasAttribute("open")).toBe(true);
  });

  it("draws note rows and sends cell edits, row adds and note opens", async () => {
    const root = mount("folder: tasks");
    const viewer = { query: vi.fn().mockResolvedValue(table), edit: vi.fn().mockResolvedValue(table), openNote: vi.fn() };
    await hydrateDatabases(root, viewer);
    expect(viewer.query).toHaveBeenCalledWith({ kind: "folder", path: "tasks" });
    const inputs = root.querySelectorAll<HTMLInputElement>("table input.marxen-database-input");
    expect([...inputs].map((input) => input.value)).toEqual(["todo", ""]);

    inputs[1].value = "done";
    inputs[1].dispatchEvent(new Event("change"));
    expect(viewer.edit).toHaveBeenCalledWith({ kind: "folder", path: "tasks" }, { kind: "setCell", id: "tasks/b.md", column: "status", value: "done" });

    root.querySelector<HTMLButtonElement>(".marxen-database-link")!.click();
    expect(viewer.openNote).toHaveBeenCalledWith("tasks/a.md");
    root.querySelector<HTMLButtonElement>(".marxen-database-toolbar .marxen-database-primary")!.click();
    expect(viewer.edit).toHaveBeenLastCalledWith({ kind: "folder", path: "tasks" }, { kind: "addRow" });
  });

  it("draws a board grouped by the property and moves cards between columns", async () => {
    const root = mount("folder: tasks\nview: board");
    const viewer = { query: vi.fn().mockResolvedValue(table), edit: vi.fn().mockResolvedValue(table), openNote: vi.fn() };
    await hydrateDatabases(root, viewer);
    const lanes = [...root.querySelectorAll<HTMLElement>(".marxen-board-lane")];
    expect(lanes.map((lane) => lane.dataset.value)).toEqual(["todo", ""]);
    expect(lanes.map((lane) => lane.querySelectorAll(".marxen-board-card").length)).toEqual([1, 1]);

    // jsdom has no DataTransfer: a minimal stand-in carries the row id like a real drag.
    const data = new Map<string, string>();
    const transfer = {
      types: ["application/x-marxen-row"],
      /** Store the dragged value. */
      setData: (type: string, value: string) => data.set(type, value),
      /** Read the dragged value back on drop. */
      getData: (type: string) => data.get(type) ?? "",
    };
    /** Fire a drag event carrying the shared transfer. */
    const fire = (target: Element, type: string) => target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: transfer }));
    fire(lanes[1].querySelector(".marxen-board-card")!, "dragstart");
    fire(lanes[0], "drop");
    expect(viewer.edit).toHaveBeenCalledWith({ kind: "folder", path: "tasks" }, { kind: "setCell", id: "tasks/b.md", column: "status", value: "todo" });
  });

  it("shows a calendar, switches views with tabs and searches rows", async () => {
    const dated: DatabaseTable = {
      columns: [{ name: "名前", editable: true, kind: "TEXT" }, { name: "期限", editable: true, kind: "DATE" }],
      rows: [
        { id: "1", path: null, cells: { 名前: "買い物", 期限: "2026-12-03" } },
        { id: "2", path: null, cells: { 名前: "掃除", 期限: "2026-12-24" } },
      ],
      truncated: false,
    };
    const root = mount("sqlite: a.db\nview: calendar");
    const viewer = { query: vi.fn().mockResolvedValue(dated), edit: vi.fn().mockResolvedValue(dated) };
    await hydrateDatabases(root, viewer);
    const days = [...root.querySelectorAll<HTMLElement>(".marxen-calendar-day")];
    expect(days.filter((day) => day.querySelector(".marxen-board-card")).map((day) => day.querySelector(".marxen-calendar-date")!.textContent)).toEqual(["3", "24"]);

    expect([...root.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(["カレンダー"]);
    root.querySelector<HTMLButtonElement>('[aria-label="ビューを追加"]')!.click();
    choose(root, ".marxen-database-popover button", "ギャラリー");
    expect([...root.querySelectorAll('[role="tab"]')].map((tab) => [tab.textContent, tab.getAttribute("aria-selected")])).toEqual([["カレンダー", "false"], ["ギャラリー", "true"]]);
    expect(root.querySelectorAll(".marxen-gallery .marxen-board-card").length).toBe(2);
    choose(root, '[role="tab"]', "カレンダー");
    expect(root.querySelector(".marxen-calendar-day")).not.toBeNull();
    choose(root, '[role="tab"]', "ギャラリー");
    const search = root.querySelector<HTMLInputElement>(".marxen-database-search")!;
    search.value = "掃";
    search.dispatchEvent(new Event("input"));
    expect([...root.querySelectorAll(".marxen-gallery .marxen-board-title")].map((title) => title.textContent)).toEqual(["掃除"]);
  });

  it("keeps cell keys away from the surrounding editor", async () => {
    const root = mount("sqlite: a.db");
    const viewer = { query: vi.fn().mockResolvedValue({ ...table, rows: [{ id: "1", cells: { status: "x" }, path: null }] }), edit: vi.fn() };
    const outer = vi.fn();
    root.addEventListener("keydown", outer);
    await hydrateDatabases(root, viewer);
    root.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
    expect(outer).not.toHaveBeenCalled();
  });

  it("shows a load failure next to the block", async () => {
    const root = mount("folder: missing");
    await hydrateDatabases(root, { query: vi.fn().mockRejectedValue(new Error("NotFound")), edit: vi.fn() });
    expect(root.querySelector("[role=alert]")?.textContent).toContain("NotFound");
  });
});

describe("hydrateDatabases editing without the block source", () => {
  const tasks: DatabaseTable = {
    columns: [{ name: "名前", editable: true, kind: "TEXT" }, { name: "状態", editable: true, kind: "TEXT" }, { name: "担当", editable: true, kind: "TEXT" }],
    rows: [{ id: "1", path: null, cells: { 名前: "買い物", 状態: "todo", 担当: "A" } }, { id: "2", path: null, cells: { 名前: "掃除", 状態: "", 担当: "B" } }],
    truncated: false,
  };

  it("names the table, moves between cells like a spreadsheet and adds rows from the grid", async () => {
    const root = mount("sqlite: a.db\ntable: タスク");
    root.querySelector(".marxen-special")!.prepend(Object.assign(document.createElement("p"), { className: "marxen-special-title", textContent: "データベース" }));
    const added = { ...tasks, rows: [...tasks.rows, { id: "3", path: null, cells: {} }] };
    const viewer = { query: vi.fn().mockResolvedValue(tasks), edit: vi.fn().mockResolvedValue(added) };
    await hydrateDatabases(root, viewer);
    expect(root.querySelector(".marxen-special-title")?.textContent).toBe("タスク");
    const cells = [...root.querySelectorAll<HTMLInputElement>("table input[data-row]")];
    cells[0].focus();
    cells[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(cells[1]);
    cells[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(cells[4]);
    cells[4].dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(cells[3]);

    root.querySelector<HTMLButtonElement>(".marxen-database-add-row")!.click();
    await vi.waitFor(() => expect(document.activeElement).toMatchObject({ dataset: { row: "3", column: "名前" } }));
    expect(viewer.edit).toHaveBeenCalledWith(expect.anything(), { kind: "addRow" });
  });

  it("saves tabs, sorting and the board column into the block instead of asking for code", async () => {
    const root = mount("sqlite: a.db");
    const save = vi.fn();
    await hydrateDatabases(root, { query: vi.fn().mockResolvedValue(tasks), edit: vi.fn() }, undefined, undefined, save);
    /** Read the header buttons as currently drawn. */
    const header = () => [...root.querySelectorAll<HTMLButtonElement>(".marxen-database-column")];
    header()[0].click();
    expect(saved(save)).toEqual({ sort: "名前" });
    header()[0].click();
    expect(saved(save)).toEqual({ sort: "名前 desc" });
    expect([...root.querySelectorAll<HTMLInputElement>('input[data-column="名前"]')].map((input) => input.value)).toEqual(["買い物", "掃除"]);
    header()[0].click();
    expect(saved(save)).toEqual({});
    root.querySelector<HTMLButtonElement>('[aria-label="ビューを追加"]')!.click();
    choose(root, ".marxen-database-popover button", "ボード");
    expect(save).toHaveBeenLastCalledWith({ views: [{ name: "", kind: "table", settings: {} }, { name: "ボード", kind: "board", settings: {} }] });
    const group = root.querySelector<HTMLSelectElement>(".marxen-database-select")!;
    group.value = "担当";
    group.dispatchEvent(new Event("change"));
    expect(saved(save, 1)).toEqual({ group: "担当" });
    expect([...root.querySelectorAll<HTMLElement>(".marxen-board-lane")].map((lane) => lane.dataset.value)).toEqual(["A", "B", ""]);
  });

  it("renames, changes, duplicates and deletes the shown view from its tab", async () => {
    const root = mount("sqlite: views.db\nview: すべて (table)\n  sort: 名前\nview: board");
    const save = vi.fn();
    await hydrateDatabases(root, { query: vi.fn().mockResolvedValue(tasks), edit: vi.fn() }, undefined, undefined, save);
    /** Open the shown tab's own menu. */
    const menu = () => {
      root.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!.click();
      return root.querySelector<HTMLElement>(".marxen-database-popover")!;
    };
    const name = menu().querySelector("input")!;
    name.value = "名前順";
    name.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(save).toHaveBeenLastCalledWith({ views: [{ name: "名前順", kind: "table", settings: { sort: "名前" } }, { name: "", kind: "board", settings: {} }] });
    const layout = menu().querySelector("select")!;
    layout.value = "list";
    layout.dispatchEvent(new Event("change"));
    expect(root.querySelector(".marxen-list")).not.toBeNull();
    choose(menu(), "button", "ビューを複製");
    expect([...root.querySelectorAll('[role="tab"]')].map((tab) => [tab.textContent, tab.getAttribute("aria-selected")])).toEqual([["名前順", "false"], ["名前順のコピー", "true"], ["ボード", "false"]]);
    expect(saved(save, 1)).toEqual({ sort: "名前" });
    choose(menu(), "button", "ビューを削除");
    expect(save.mock.lastCall![0].views.map((view: { name: string }) => view.name)).toEqual(["名前順", ""]);
    choose(root, '[role="tab"]', "ボード");
    choose(menu(), "button", "ビューを削除");
    expect(save.mock.lastCall![0].views).toHaveLength(1);
    expect(menu().querySelector<HTMLButtonElement>(".marxen-database-danger")!.disabled).toBe(true);
  });

  it("adds typed columns, renames them with their view settings and deletes only on a second press", async () => {
    const root = mount("sqlite: a.db\nview: board\n  group: 状態\nview: table");
    const save = vi.fn();
    const viewer = { query: vi.fn().mockResolvedValue(tasks), edit: vi.fn().mockResolvedValue(tasks) };
    await hydrateDatabases(root, viewer, undefined, undefined, save);
    choose(root, '[role="tab"]', "表");

    root.querySelector<HTMLButtonElement>("th.marxen-database-actions button")!.click();
    const form = root.querySelector(".marxen-database-popover")!;
    form.querySelector("input")!.value = "期限";
    form.querySelector("select")!.value = "date";
    form.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(viewer.edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "addColumn", name: "期限", columnType: "date" });
    await vi.waitFor(() => expect(root.querySelector(".marxen-database-popover")).toBeNull());

    root.querySelectorAll<HTMLButtonElement>(".marxen-database-more")[1].click();
    const menu = root.querySelector(".marxen-database-popover")!;
    menu.querySelector("input")!.value = "段階";
    menu.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(viewer.edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "renameColumn", column: "状態", name: "段階" });
    await vi.waitFor(() => expect(saved(save)).toEqual({ group: "段階" }));

    root.querySelectorAll<HTMLButtonElement>(".marxen-database-more")[0].click();
    const remove = root.querySelector<HTMLButtonElement>(".marxen-database-danger")!;
    remove.click();
    expect(viewer.edit).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: "deleteColumn" }));
    remove.click();
    expect(viewer.edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "deleteColumn", column: "名前" });
  });
});

describe("hydrateDatabases with Notion-style properties", () => {
  const items: DatabaseTable = {
    columns: [
      { name: "名前", editable: true, kind: "TEXT" },
      { name: "優先度", editable: true, kind: "TEXT_SELECT" },
      { name: "タグ", editable: true, kind: "TEXT_MULTI_SELECT" },
    ],
    rows: [
      { id: "1", path: null, cells: { 名前: "買い物", 優先度: "高", タグ: "家, 急ぎ" } },
      { id: "2", path: null, cells: { 名前: "掃除", 優先度: "", タグ: "" } },
    ],
    truncated: false,
  };
  /** Press a key on `target` the way a user would. */
  const press = (target: Element, key: string) => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

  it("shows options as pills and picks, creates and clears select values from a list", async () => {
    const root = mount("sqlite: a.db");
    const viewer = { query: vi.fn().mockResolvedValue(items), edit: vi.fn().mockResolvedValue(items) };
    await hydrateDatabases(root, viewer);
    /** Read the select cells as currently drawn. */
    const cells = () => [...root.querySelectorAll<HTMLButtonElement>(".marxen-database-select-cell")];
    expect(cells().map((cell) => [...cell.querySelectorAll(".marxen-option")].map((option) => option.textContent))).toEqual([["高"], ["家", "急ぎ"], [], []]);

    cells()[2].click();
    let picker = root.querySelector(".marxen-option-picker")!;
    expect([...picker.querySelectorAll(".marxen-option-item")].map((item) => item.textContent)).toEqual(["高"]);
    const query = picker.querySelector("input")!;
    query.value = "低, 中";
    query.dispatchEvent(new Event("input"));
    expect(picker.querySelector(".marxen-option-create")?.textContent).toBe("「低  中」を作成");
    query.value = "低";
    query.dispatchEvent(new Event("input"));
    press(query, "Enter");
    expect(viewer.edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "setCell", id: "2", column: "優先度", value: "低" });
    await vi.waitFor(() => expect(root.querySelector(".marxen-option-picker")).toBeNull());

    cells()[0].click();
    [...root.querySelectorAll<HTMLButtonElement>(".marxen-option-item")].find((item) => item.textContent?.startsWith("高"))!.click();
    expect(viewer.edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "setCell", id: "1", column: "優先度", value: "" });
  });

  it("collects several multi-select options and saves them once the list closes", async () => {
    const root = mount("sqlite: a.db");
    const viewer = { query: vi.fn().mockResolvedValue(items), edit: vi.fn().mockResolvedValue(items) };
    await hydrateDatabases(root, viewer);
    root.querySelectorAll<HTMLButtonElement>(".marxen-database-select-cell")[3].click();
    const picker = root.querySelector(".marxen-option-picker")!;
    for (const name of ["急ぎ", "家"]) [...picker.querySelectorAll<HTMLButtonElement>(".marxen-option-item")].find((item) => item.textContent?.startsWith(name))!.click();
    expect(viewer.edit).not.toHaveBeenCalled();
    press(picker.querySelector("input")!, "Escape");
    expect(viewer.edit).toHaveBeenCalledWith(expect.anything(), { kind: "setCell", id: "2", column: "タグ", value: "急ぎ, 家" });
  });

  it("filters rows, hides properties and saves both into the block", async () => {
    const root = mount("sqlite: a.db");
    const save = vi.fn();
    await hydrateDatabases(root, { query: vi.fn().mockResolvedValue(items), edit: vi.fn() }, undefined, undefined, save);
    [...root.querySelectorAll<HTMLButtonElement>(".marxen-database-toolbar button")].find((item) => item.textContent === "絞り込み")!.click();
    const [column, operator] = [...root.querySelectorAll<HTMLSelectElement>(".marxen-database-popover select")];
    column.value = "タグ";
    operator.value = "~";
    const value = root.querySelector<HTMLInputElement>(".marxen-database-popover input")!;
    value.value = "急ぎ";
    press(value, "Enter");
    expect(saved(save).filter).toBe("タグ ~ 急ぎ");
    expect([...root.querySelectorAll<HTMLInputElement>('input[data-column="名前"]')].map((input) => input.value)).toEqual(["買い物"]);

    [...root.querySelectorAll<HTMLButtonElement>(".marxen-database-toolbar button")].find((item) => item.textContent === "プロパティ")!.click();
    const boxes = [...root.querySelectorAll<HTMLInputElement>(".marxen-database-property input")];
    boxes[2].click();
    expect(saved(save).hide).toBe("タグ");
    expect([...root.querySelectorAll(".marxen-database-column")].map((head) => head.textContent)).toEqual(["名前", "優先度"]);
  });

  it("opens a card's row panel to edit every property and adds rows inside a board column", async () => {
    const root = mount("sqlite: a.db\nview: board");
    const added = { ...items, rows: [...items.rows, { id: "3", path: null, cells: {} }] };
    let current = items;
    /** Return the rows as they stand after the edit: a row appears only once one is added. */
    const edit = vi.fn(async (_source: unknown, change: { kind: string }) => (current = change.kind === "addRow" ? added : current));
    const viewer = { query: vi.fn().mockResolvedValue(items), edit };
    await hydrateDatabases(root, viewer);
    expect([...root.querySelectorAll<HTMLElement>(".marxen-board-lane")].map((lane) => lane.dataset.value)).toEqual(["高", ""]);
    root.querySelector<HTMLElement>(".marxen-board-card")!.click();
    const panel = root.querySelector(".marxen-database-row-panel")!;
    expect([...panel.querySelectorAll(".marxen-database-row-label")].map((label) => label.textContent)).toEqual(["名前", "優先度", "タグ"]);
    const name = panel.querySelector<HTMLInputElement>('input[data-column="名前"]')!;
    name.value = "買い出し";
    name.dispatchEvent(new Event("change"));
    expect(viewer.edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "setCell", id: "1", column: "名前", value: "買い出し" });
    await vi.waitFor(() => expect(root.querySelector(".marxen-database-row-panel")).not.toBeNull());

    root.querySelector<HTMLButtonElement>('.marxen-board-lane[data-value="高"] .marxen-database-add-row')!.click();
    await vi.waitFor(() => expect(viewer.edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "setCell", id: "3", column: "優先度", value: "高" }));
    await vi.waitFor(() => expect(root.querySelector(".marxen-database-row-panel")?.getAttribute("data-panel")).toBe("row:3"));
  });

  /** Click the toolbar button whose text starts with `label`. */
  const toolbar = (root: Element, label: string) => [...root.querySelectorAll<HTMLButtonElement>(".marxen-database-toolbar button")].find((item) => item.textContent?.startsWith(label))!.click();

  it("filters by several conditions and totals columns in the footer", async () => {
    const root = mount("sqlite: a.db");
    const save = vi.fn();
    const viewer = { query: vi.fn().mockResolvedValue(items), edit: vi.fn().mockResolvedValue(items) };
    await hydrateDatabases(root, viewer, undefined, undefined, save);
    toolbar(root, "絞り込み");
    root.querySelector<HTMLInputElement>(".marxen-database-condition input")!.value = "買";
    root.querySelectorAll<HTMLSelectElement>(".marxen-database-condition select")[1].value = "~";
    [...root.querySelectorAll<HTMLButtonElement>(".marxen-database-popover button")].find((item) => item.textContent?.includes("条件を追加"))!.click();
    const second = root.querySelectorAll(".marxen-database-condition")[1];
    second.querySelector<HTMLSelectElement>("select")!.value = "優先度";
    second.querySelector<HTMLInputElement>("input")!.value = "高";
    press(second.querySelector("input")!, "Enter");
    expect(saved(save).filter).toBe("名前 ~ 買; 優先度 = 高");
    expect(root.querySelectorAll("tbody tr").length).toBe(1);

    const calc = root.querySelector<HTMLSelectElement>(".marxen-database-calc select")!;
    calc.value = "filled";
    calc.dispatchEvent(new Event("change"));
    expect(save).toHaveBeenLastCalledWith({ calc: "名前 = filled" });
    expect(root.querySelector(".marxen-database-calc-value")?.textContent).toBe("1");
  });

  it("computes formula and rollup columns over a relation and edits the relation from its target's rows", async () => {
    const people: DatabaseTable = { columns: [{ name: "名前", editable: true, kind: "TEXT" }, { name: "時間", editable: true, kind: "NUMERIC" }], rows: [{ id: "1", path: null, cells: { 名前: "佐藤", 時間: "3" } }, { id: "2", path: null, cells: { 名前: "鈴木", 時間: "4" } }], truncated: false };
    const tasks: DatabaseTable = { columns: [{ name: "名前", editable: true, kind: "TEXT" }, { name: "担当", editable: true, kind: "TEXT_RELATION" }], rows: [{ id: "1", path: null, cells: { 名前: "設計", 担当: "佐藤, 鈴木" } }], truncated: false };
    const root = mount('sqlite: a.db\ntable: tasks\nrelation: 担当 -> people\nrollup: 時間計 = 担当.時間 sum\nformula: 日数 = prop("時間計") / 8');
    const viewer = {
      /** People rows for the relation target, tasks for the block itself. */
      query: vi.fn(async (source: DatabaseSource) => (source.kind === "sqlite" && source.table === "people" ? people : tasks)),
      edit: vi.fn().mockResolvedValue(tasks),
    };
    await hydrateDatabases(root, viewer);
    expect(viewer.query).toHaveBeenCalledWith({ kind: "sqlite", path: "a.db", table: "people", schema: null });
    expect([...root.querySelectorAll(".marxen-database-column")].map((head) => head.textContent)).toEqual(["名前", "担当", "時間計", "日数"]);
    expect([...root.querySelectorAll("tbody .marxen-database-readonly")].map((cell) => cell.textContent)).toEqual(["7", "0.875"]);

    root.querySelector<HTMLButtonElement>('.marxen-database-select-cell[data-column="担当"]')!.click();
    expect([...root.querySelectorAll(".marxen-option-item")].map((item) => item.querySelector(".marxen-option")?.textContent)).toEqual(["佐藤", "鈴木"]);
    // A relation only links to existing rows: typing offers no new option.
    const query = root.querySelector<HTMLInputElement>(".marxen-option-picker input")!;
    query.value = "田中";
    query.dispatchEvent(new Event("input"));
    expect(root.querySelector(".marxen-option-create")).toBeNull();
  });

  it("adds formula columns from the form and changes a stored column's type from its menu", async () => {
    const root = mount("sqlite: a.db");
    const save = vi.fn();
    const viewer = { query: vi.fn().mockResolvedValue(items), edit: vi.fn().mockResolvedValue(items) };
    await hydrateDatabases(root, viewer, undefined, undefined, save);
    root.querySelector<HTMLButtonElement>('thead [aria-label="列を追加"]')!.click();
    root.querySelector<HTMLInputElement>(".marxen-database-new-column")!.value = "長さ";
    const kind = root.querySelector<HTMLSelectElement>('.marxen-database-popover select[aria-label="列の種類"]')!;
    kind.value = "formula";
    kind.dispatchEvent(new Event("change"));
    const expression = [...root.querySelectorAll<HTMLInputElement>(".marxen-database-popover input")].find((input) => !input.hidden && input.placeholder.startsWith("数式"))!;
    expression.value = 'length(prop("名前"))';
    press(expression, "Enter");
    await vi.waitFor(() => expect(save).toHaveBeenLastCalledWith({ formula: ['長さ = length(prop("名前"))'] }));
    expect([...root.querySelectorAll("tbody .marxen-database-readonly")].map((cell) => cell.textContent)).toEqual(["3", "2"]);
    expect(viewer.edit).not.toHaveBeenCalled();

    root.querySelector<HTMLButtonElement>('th:nth-child(1) [aria-label="列のメニュー"]')!.click();
    const type = root.querySelector<HTMLSelectElement>('.marxen-database-popover select[aria-label="列の種類"]')!;
    type.value = "number";
    type.dispatchEvent(new Event("change"));
    expect(viewer.edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "changeColumnType", column: "名前", columnType: "number" });
  });

  it("renames a select option on every row that uses it and saves its color", async () => {
    const root = mount("sqlite: a.db");
    const save = vi.fn();
    const viewer = { query: vi.fn().mockResolvedValue(items), edit: vi.fn().mockResolvedValue(items) };
    await hydrateDatabases(root, viewer, undefined, undefined, save);
    root.querySelector<HTMLButtonElement>('.marxen-database-select-cell[data-column="タグ"]')!.click();
    root.querySelector<HTMLButtonElement>('.marxen-option-line [aria-label="「急ぎ」を編集"]')!.click();
    const color = root.querySelector<HTMLSelectElement>('.marxen-database-popover select[aria-label="色"]')!;
    color.value = "red";
    color.dispatchEvent(new Event("change"));
    expect(save).toHaveBeenLastCalledWith({ colors: "急ぎ = red" });
    root.querySelector<HTMLButtonElement>('.marxen-database-select-cell[data-column="タグ"]')!.click();
    root.querySelector<HTMLButtonElement>('.marxen-option-line [aria-label="「急ぎ」を編集"]')!.click();
    const name = root.querySelector<HTMLInputElement>('.marxen-database-popover input[aria-label="選択肢の名前"]')!;
    name.value = "至急";
    press(name, "Enter");
    await vi.waitFor(() => expect(viewer.edit).toHaveBeenCalledWith(expect.anything(), { kind: "setCell", id: "1", column: "タグ", value: "家, 至急" }));
    expect(viewer.edit).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(save).toHaveBeenLastCalledWith({ colors: "至急 = red" }));
  });

  it("starts new rows from the template and lays dated rows on a timeline", async () => {
    const dated: DatabaseTable = { columns: [{ name: "名前", editable: true, kind: "TEXT" }, { name: "開始", editable: true, kind: "DATE" }, { name: "終了", editable: true, kind: "DATE" }, { name: "状態", editable: true, kind: "TEXT_SELECT" }], rows: [{ id: "1", path: null, cells: { 名前: "設計", 開始: "2026-12-01", 終了: "2026-12-03", 状態: "" } }, { id: "2", path: null, cells: { 名前: "未定", 開始: "", 終了: "", 状態: "" } }], truncated: false };
    const withRow = { ...dated, rows: [...dated.rows, { id: "3", path: null, cells: {} }] };
    const root = mount("sqlite: a.db\nview: timeline\ndate: 開始\nend: 終了\ntemplate: 状態 = 未着手; 無い列 = x");
    const edit = vi.fn().mockResolvedValue(withRow);
    await hydrateDatabases(root, { query: vi.fn().mockResolvedValue(dated), edit });
    const bar = root.querySelector<HTMLButtonElement>(".marxen-timeline-bar")!;
    expect(bar.textContent).toBe("設計");
    expect(bar.style.gridColumn).toBe("2 / span 3");
    expect(root.querySelectorAll(".marxen-timeline-day").length).toBe(3);
    expect(root.querySelector(".marxen-list .marxen-board-title")?.textContent).toBe("未定");
    toolbar(root, "新規");
    await vi.waitFor(() => expect(edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "setCell", id: "3", column: "状態", value: "未着手" }));
    expect(edit).toHaveBeenCalledTimes(2);
  });

  /** Click the popover button whose text starts with `label`. */
  const panelButton = (root: Element, label: string) => [...root.querySelectorAll<HTMLButtonElement>(".marxen-database-popover button")].find((item) => item.textContent?.startsWith(label))!.click();
  /** Pick a value in a select and announce the change. */
  const choose = (element: HTMLSelectElement, value: string) => {
    element.value = value;
    element.dispatchEvent(new Event("change"));
  };

  it("filters by any of several condition groups, sorts by several columns and groups the table", async () => {
    const root = mount("sqlite: a.db");
    const save = vi.fn();
    await hydrateDatabases(root, { query: vi.fn().mockResolvedValue(items), edit: vi.fn().mockResolvedValue(items) }, undefined, undefined, save);
    toolbar(root, "絞り込み");
    root.querySelector<HTMLInputElement>(".marxen-database-condition input")!.value = "買い物";
    panelButton(root, "+ 「または」");
    const second = root.querySelectorAll(".marxen-database-condition")[1];
    second.querySelector<HTMLInputElement>("input")!.value = "掃除";
    press(second.querySelector("input")!, "Enter");
    expect(saved(save).filter).toBe("名前 = 買い物 || 名前 = 掃除");
    expect(root.querySelectorAll("tbody tr").length).toBe(2);

    toolbar(root, "並べ替え");
    panelButton(root, "+ 並べ替えを追加");
    const keys = root.querySelectorAll(".marxen-database-popover .marxen-database-condition");
    keys[0].querySelectorAll("select")[0].value = "優先度";
    keys[0].querySelectorAll("select")[1].value = "desc";
    keys[1].querySelectorAll("select")[0].value = "名前";
    panelButton(root, "適用");
    expect(saved(save).sort).toBe("優先度 desc, 名前");

    choose(root.querySelector<HTMLSelectElement>('.marxen-database-toolbar select[aria-label="グループ"]')!, "優先度");
    expect(saved(save).group).toBe("優先度");
    expect([...root.querySelectorAll(".marxen-database-group-heading")].map((heading) => heading.textContent)).toEqual(["高1", "未設定1"]);
  });

  it("shows number formats, duplicates rows and edits checked rows together", async () => {
    /** Yen text as this machine formats it. */
    const yen = (value: number) => new Intl.NumberFormat(undefined, { style: "currency", currency: "JPY" }).format(value);
    const priced: DatabaseTable = { columns: [{ name: "名前", editable: true, kind: "TEXT" }, { name: "価格", editable: true, kind: "NUMERIC" }, { name: "進捗", editable: true, kind: "NUMERIC" }], rows: [{ id: "1", path: null, cells: { 名前: "a", 価格: "1200", 進捗: "40" } }, { id: "2", path: null, cells: { 名前: "b", 価格: "", 進捗: "" } }], truncated: false };
    const root = mount("sqlite: a.db\nformat: 価格 = yen; 進捗 = bar\ncalc: 価格 = sum");
    const edit = vi.fn().mockResolvedValue({ ...priced, rows: [...priced.rows, { id: "3", path: null, cells: {} }] });
    await hydrateDatabases(root, { query: vi.fn().mockResolvedValue(priced), edit });
    const price = root.querySelector<HTMLInputElement>('[data-place="grid"][data-row="1"][data-column="価格"]')!;
    expect(price.value).toBe(yen(1200));
    price.dispatchEvent(new Event("focus"));
    expect(price.value).toBe("1200");
    expect(root.querySelector<HTMLInputElement>('[data-place="grid"][data-row="1"][data-column="進捗"]')!.style.getPropertyValue("--marxen-share")).toBe("40%");
    expect(root.querySelector(".marxen-database-calc-value")?.textContent).toBe(yen(1200));

    root.querySelector<HTMLButtonElement>('tbody [aria-label="行を複製"]')!.click();
    await vi.waitFor(() => expect(edit).toHaveBeenCalledWith(expect.anything(), { kind: "setCell", id: "3", column: "価格", value: "1200" }));
    for (const index of [0, 1]) {
      const pick = root.querySelectorAll<HTMLInputElement>(".marxen-database-pick")[index];
      pick.checked = true;
      pick.dispatchEvent(new Event("change"));
    }
    const bulk = root.querySelector(".marxen-database-bulk")!;
    expect(bulk.textContent).toContain("2 行を選択中");
    bulk.querySelector("select")!.value = "名前";
    bulk.querySelector("input")!.value = "x";
    [...bulk.querySelectorAll("button")].find((item) => item.textContent === "まとめて設定")!.click();
    await vi.waitFor(() => expect(edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "setCell", id: "2", column: "名前", value: "x" }));
    expect(edit).toHaveBeenCalledWith(expect.anything(), { kind: "setCell", id: "1", column: "名前", value: "x" });
    expect(root.querySelector(".marxen-database-bulk")).toBeNull();
  });

  it("charts rows per group and copies and pastes CSV", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const root = mount("sqlite: a.db\nview: chart\ngroup: 優先度");
    const edit = vi.fn().mockResolvedValue({ ...items, rows: [...items.rows, { id: "3", path: null, cells: {} }] });
    await hydrateDatabases(root, { query: vi.fn().mockResolvedValue(items), edit });
    expect([...root.querySelectorAll(".marxen-chart-row")].map((row) => row.textContent)).toEqual(["高1", "未設定1"]);
    toolbar(root, "CSV");
    panelButton(root, "表示中の行を CSV でコピー");
    expect(writeText).toHaveBeenCalledWith('名前,優先度,タグ\r\n買い物,高,"家, 急ぎ"\r\n掃除,,');
    root.querySelector<HTMLTextAreaElement>(".marxen-database-csv")!.value = "名前,不明,優先度\n洗剤,x,低";
    panelButton(root, "CSV の行を追加");
    await vi.waitFor(() => expect(edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "setCell", id: "3", column: "優先度", value: "低" }));
    expect(edit).toHaveBeenCalledWith(expect.anything(), { kind: "setCell", id: "3", column: "名前", value: "洗剤" });
  });

  it("adds a row from the form view without opening it", async () => {
    const root = mount("sqlite: a.db\nview: form");
    const edit = vi.fn().mockResolvedValue({ ...items, rows: [...items.rows, { id: "3", path: null, cells: {} }] });
    await hydrateDatabases(root, { query: vi.fn().mockResolvedValue(items), edit });
    root.querySelector<HTMLInputElement>('.marxen-database-form input[aria-label="名前"]')!.value = "洗濯";
    root.querySelector<HTMLSelectElement>('.marxen-database-form select[aria-label="優先度"]')!.value = "高";
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "setCell", id: "3", column: "優先度", value: "高" }));
    expect(edit).toHaveBeenCalledWith(expect.anything(), { kind: "setCell", id: "3", column: "名前", value: "洗濯" });
    expect(root.querySelector(".marxen-database-popover")).toBeNull();
    expect(root.querySelector<HTMLInputElement>('.marxen-database-form input[aria-label="名前"]')!.value).toBe("");
  });

  it("keeps the other side of a two-way relation in step", async () => {
    const people: DatabaseTable = { columns: [{ name: "名前", editable: true, kind: "TEXT" }], rows: [{ id: "1", path: null, cells: { 名前: "佐藤" } }], truncated: false };
    const tasks: DatabaseTable = { columns: [{ name: "名前", editable: true, kind: "TEXT" }, { name: "担当", editable: true, kind: "TEXT_RELATION" }], rows: [{ id: "1", path: null, cells: { 名前: "設計", 担当: "" } }], truncated: false };
    /** People rows for the relation target, tasks for the block itself. */
    const rowsOf = async (source: DatabaseSource) => (source.kind === "sqlite" && source.table === "people" ? people : tasks);
    const edit = vi.fn(rowsOf);
    const root = mount("sqlite: a.db\ntable: tasks\nrelation: 担当 -> people <- 作業");
    await hydrateDatabases(root, { query: vi.fn(rowsOf), edit });
    root.querySelector<HTMLButtonElement>('.marxen-database-select-cell[data-column="担当"]')!.click();
    [...root.querySelectorAll<HTMLButtonElement>(".marxen-option-item")].find((item) => item.textContent?.includes("佐藤"))!.click();
    press(root.querySelector(".marxen-option-picker input")!, "Escape");
    await vi.waitFor(() => expect(edit).toHaveBeenLastCalledWith(expect.objectContaining({ table: "tasks" }), { kind: "setCell", id: "1", column: "担当", value: "佐藤" }));
    expect(edit).toHaveBeenCalledWith(expect.objectContaining({ table: "people" }), { kind: "addColumn", name: "作業", columnType: "relation" });
    expect(edit).toHaveBeenCalledWith(expect.objectContaining({ table: "people" }), { kind: "setCell", id: "1", column: "作業", value: "設計" });
  });
});
