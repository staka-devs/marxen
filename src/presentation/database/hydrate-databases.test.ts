// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { DatabaseTable } from "../../contracts/contracts";
import { hydrateDatabases } from "./hydrate-databases";

const table: DatabaseTable = {
  columns: [{ name: "status", editable: true, kind: "" }],
  rows: [
    { id: "tasks/a.md", cells: { status: "todo" }, path: "tasks/a.md" },
    { id: "tasks/b.md", cells: {}, path: "tasks/b.md" },
  ],
  truncated: false,
};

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
    [...root.querySelectorAll<HTMLButtonElement>(".marxen-database-toolbar button")][0].click();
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

    [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === "ギャラリー")!.click();
    expect(root.querySelectorAll(".marxen-gallery .marxen-board-card").length).toBe(2);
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
    columns: [{ name: "名前", editable: true, kind: "TEXT" }, { name: "状態", editable: true, kind: "TEXT" }],
    rows: [{ id: "1", path: null, cells: { 名前: "買い物", 状態: "todo" } }, { id: "2", path: null, cells: { 名前: "掃除", 状態: "" } }],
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
    expect(document.activeElement).toBe(cells[3]);
    cells[3].dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(cells[2]);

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
    expect(save).toHaveBeenLastCalledWith({ sort: "名前" });
    header()[0].click();
    expect(save).toHaveBeenLastCalledWith({ sort: "名前 desc" });
    expect([...root.querySelectorAll<HTMLInputElement>('input[data-column="名前"]')].map((input) => input.value)).toEqual(["買い物", "掃除"]);
    header()[0].click();
    expect(save).toHaveBeenLastCalledWith({ sort: null });
    [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === "ボード")!.click();
    expect(save).toHaveBeenLastCalledWith({ view: "board" });
    const group = root.querySelector<HTMLSelectElement>(".marxen-database-select")!;
    group.value = "名前";
    group.dispatchEvent(new Event("change"));
    expect(save).toHaveBeenLastCalledWith({ group: "名前" });
    expect(root.querySelectorAll(".marxen-board-lane")).toHaveLength(2);
  });

  it("adds typed columns, renames them with their view settings and deletes only on a second press", async () => {
    const root = mount("sqlite: a.db\nview: board\ngroup: 状態");
    const save = vi.fn();
    const viewer = { query: vi.fn().mockResolvedValue(tasks), edit: vi.fn().mockResolvedValue(tasks) };
    await hydrateDatabases(root, viewer, undefined, undefined, save);
    [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === "表")!.click();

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
    await vi.waitFor(() => expect(save).toHaveBeenLastCalledWith({ group: "段階" }));

    root.querySelectorAll<HTMLButtonElement>(".marxen-database-more")[0].click();
    const remove = root.querySelector<HTMLButtonElement>(".marxen-database-danger")!;
    remove.click();
    expect(viewer.edit).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: "deleteColumn" }));
    remove.click();
    expect(viewer.edit).toHaveBeenLastCalledWith(expect.anything(), { kind: "deleteColumn", column: "名前" });
  });
});
