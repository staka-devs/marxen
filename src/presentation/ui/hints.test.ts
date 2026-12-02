import { afterEach, describe, expect, it, vi } from "vitest";
import { hintLabels, showHints } from "./hints";

/** Give an element a drawn box, as jsdom draws nothing. */
function placed<T extends HTMLElement>(element: T, left: number): T {
  element.getBoundingClientRect = () => DOMRect.fromRect({ x: left, y: 10, width: 20, height: 20 });
  return element;
}

/** Dispatch one key in the capture phase the hints listen to. */
const key = (value: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));

afterEach(() => { document.body.replaceChildren(); });

describe("hints", () => {
  it("gives labels of one length so none is a prefix of another", () => {
    expect(hintLabels(3, "ab")).toEqual(["aa", "ab", "ba"]);
    expect(hintLabels(2, "ab")).toEqual(["a", "b"]);
    const many = hintLabels(30);
    expect(new Set(many).size).toBe(30);
    expect(many.every((label) => label.length === 2)).toBe(true);
  });

  it("clicks the control whose label is typed and ignores hidden ones", () => {
    const first = placed(document.createElement("button"), 0);
    const second = placed(document.createElement("button"), 40);
    const hidden = document.createElement("button");
    const clicked = vi.fn();
    second.addEventListener("click", clicked);
    document.body.append(first, second, hidden);
    showHints();
    expect([...document.querySelectorAll(".marxen-hint")].map((mark) => mark.textContent)).toEqual(["a", "s"]);
    key("s");
    expect(clicked).toHaveBeenCalledOnce();
    expect(document.querySelector(".marxen-hints")).toBeNull();
  });

  it("focuses a text field instead of clicking it, and Escape leaves everything as it was", () => {
    const field = placed(document.createElement("input"), 0);
    document.body.append(field);
    showHints();
    key("Escape");
    expect(document.querySelector(".marxen-hints")).toBeNull();
    expect(document.activeElement).not.toBe(field);
    showHints();
    key("a");
    expect(document.activeElement).toBe(field);
  });
});
