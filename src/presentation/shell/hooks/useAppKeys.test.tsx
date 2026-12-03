import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { useAppKeys } from "./useAppKeys";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

/** Press one key on `target`, as the browser does. */
const press = (target: Element, key: string) => fireEvent.keyDown(target, { key, code: key === " " ? "Space" : `Key${key.toUpperCase()}` });

describe("app keys outside the editor", () => {
  it("runs vimrc mappings from a database that stops its key events", () => {
    document.body.innerHTML = '<div class="cm-content" contenteditable="true"><div data-own-keys><button>行を追加</button></div></div>';
    const database = document.querySelector("[data-own-keys]")!;
    database.addEventListener("keydown", (event) => event.stopPropagation());
    const run = vi.fn();
    renderHook(() => useAppKeys({ "<Space>f": "hints", "<Space>e": "view-explorer" }, run));
    const button = document.querySelector("button")!;
    press(button, " ");
    press(button, "f");
    expect(run).toHaveBeenLastCalledWith("hints");
    press(button, " ");
    press(button, "e");
    expect(run).toHaveBeenLastCalledWith("view-explorer");
  });

  it("leaves the editor text and fields to Vim and typing", () => {
    document.body.innerHTML = '<div class="cm-content" contenteditable="true" tabindex="0"></div><input>';
    const run = vi.fn();
    renderHook(() => useAppKeys({ "<Space>f": "hints" }, run));
    for (const target of [document.querySelector(".cm-content")!, document.querySelector("input")!]) {
      press(target, " ");
      press(target, "f");
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("still presses a focused button when Space starts no mapping", () => {
    vi.useFakeTimers();
    document.body.innerHTML = "<button>開く</button>";
    const button = document.querySelector("button")!;
    const click = vi.fn();
    button.addEventListener("click", click);
    const run = vi.fn();
    renderHook(() => useAppKeys({ "<Space>f": "hints" }, run));
    press(button, " ");
    expect(click).not.toHaveBeenCalled();
    press(button, "x");
    expect(click).toHaveBeenCalledTimes(1);
    press(button, " ");
    vi.advanceTimersByTime(1000);
    expect(click).toHaveBeenCalledTimes(2);
    expect(run).not.toHaveBeenCalled();
  });
});
