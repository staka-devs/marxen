// Keyboard movement shared by every list, menu and picker (presentation).

/** Where a key moves the highlight: one step, or to an end. */
export type ListMove = 1 | -1 | "first" | "last";

/** The parts of a key event that decide a list movement. */
interface ListKey {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
}

/**
 * Read a list movement: arrows, Home/End and Ctrl+N/Ctrl+P everywhere, and
 * j/k as in Vim and Vimium unless a text field owns the typed letters.
 */
export function listMove(event: ListKey): ListMove | null {
  if (event.metaKey || event.altKey) return null;
  if (event.ctrlKey) return event.key === "n" ? 1 : event.key === "p" ? -1 : null;
  if (event.key === "ArrowDown") return 1;
  if (event.key === "ArrowUp") return -1;
  if (event.key === "Home") return "first";
  if (event.key === "End") return "last";
  const typing = event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable=true],.cm-content") !== null;
  if (typing) return null;
  return event.key === "j" ? 1 : event.key === "k" ? -1 : null;
}

/** Index after `move` from `at` in a list of `length`; steps wrap around unless `clamp`. */
export function movedIndex(move: ListMove, at: number, length: number, clamp = false): number {
  if (move === "first") return 0;
  if (move === "last") return length - 1;
  if (clamp) return Math.max(0, Math.min(length - 1, at + move));
  return (at + move + length) % Math.max(length, 1);
}
