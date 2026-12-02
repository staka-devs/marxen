import { describe, expect, it } from "vitest";
import { listMove, movedIndex } from "./list-keys";

/** A key event on `target` without modifiers unless given. */
const press = (key: string, target: EventTarget | null = document.body, ctrlKey = false) => ({ key, ctrlKey, metaKey: false, altKey: false, target });

describe("list keys", () => {
  it("moves with arrows, Ctrl+N/P and, outside text fields, j/k", () => {
    expect(listMove(press("ArrowDown"))).toBe(1);
    expect(listMove(press("n", document.body, true))).toBe(1);
    expect(listMove(press("p", document.body, true))).toBe(-1);
    expect(listMove(press("j"))).toBe(1);
    expect(listMove(press("k"))).toBe(-1);
    expect(listMove(press("End"))).toBe("last");
    const input = document.createElement("input");
    expect(listMove(press("j", input))).toBeNull();
    expect(listMove(press("n", input, true))).toBe(1);
    expect(listMove({ ...press("j"), altKey: true })).toBeNull();
  });

  it("wraps steps, or clamps them when asked", () => {
    expect(movedIndex(1, 2, 3)).toBe(0);
    expect(movedIndex(-1, 0, 3)).toBe(2);
    expect(movedIndex(1, 2, 3, true)).toBe(2);
    expect(movedIndex("first", 2, 3)).toBe(0);
    expect(movedIndex(1, 0, 0)).toBe(0);
  });
});
