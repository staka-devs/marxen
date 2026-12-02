// Vimium-style hints (presentation): every visible control gets a short
// letter label; typing a label clicks or focuses that control.

/** Home-row first, as Vimium does, so most labels stay under the fingers. */
const ALPHABET = "asdfjklghqwertyuiopzxcvbnm";
/** Controls a hint can reach. */
const TARGETS = 'button:not(:disabled),a[href],input:not([type="hidden"]):not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[role="tab"],[role="option"],[role="menuitem"],[tabindex]:not([tabindex="-1"])';

/**
 * Labels for `count` targets, all the same length so no label is a prefix of
 * another and every keystroke narrows the choice.
 */
export function hintLabels(count: number, alphabet: string = ALPHABET): string[] {
  let length = 1;
  while (alphabet.length ** length < count) length += 1;
  return Array.from({ length: count }, (_, index) => {
    let label = "";
    for (let rest = index, place = 0; place < length; place += 1, rest = Math.floor(rest / alphabet.length)) label = alphabet[rest % alphabet.length] + label;
    return label;
  });
}

/** Controls drawn inside the window and not hidden. */
function visibleTargets(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TARGETS)].filter((element) => {
    if (element.closest("[inert],[aria-hidden=true]")) return false;
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < window.innerHeight && box.left < window.innerWidth;
  });
}

/** Focus text fields; click everything else. */
function activate(element: HTMLElement): void {
  element.focus();
  if (!element.matches("input:not([type=checkbox]):not([type=radio]),select,textarea")) element.click();
}

/**
 * Show hints over `root` until a label is typed, Escape is pressed or the
 * pointer is used. Keys are taken in the capture phase so neither Vim nor the
 * focused control sees them. Returns a function that removes the hints.
 */
export function showHints(root: ParentNode = document): () => void {
  const targets = visibleTargets(root);
  const labels = hintLabels(targets.length);
  const layer = document.createElement("div");
  layer.className = "marxen-hints";
  layer.setAttribute("aria-hidden", "true");
  const marks = targets.map((target, index) => {
    const mark = document.createElement("span");
    mark.className = "marxen-hint";
    mark.textContent = labels[index];
    const box = target.getBoundingClientRect();
    mark.style.left = `${Math.max(0, Math.round(box.left))}px`;
    mark.style.top = `${Math.max(0, Math.round(box.top))}px`;
    layer.append(mark);
    return mark;
  });
  let typed = "";
  /** Remove the layer and stop listening. */
  const close = () => {
    layer.remove();
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("pointerdown", close, true);
  };
  /** Narrow the labels by one key; a full label activates its control. */
  function key(event: KeyboardEvent): void {
    if (event.isComposing || ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return close();
    typed = event.key === "Backspace" ? typed.slice(0, -1) : typed + event.key.toLowerCase();
    const index = labels.indexOf(typed);
    if (index >= 0) {
      close();
      activate(targets[index]);
      return;
    }
    let shown = 0;
    marks.forEach((mark, at) => {
      const match = labels[at].startsWith(typed);
      mark.hidden = !match;
      if (match) shown += 1;
    });
    if (shown === 0) close();
  }
  if (targets.length === 0) return close;
  document.body.append(layer);
  window.addEventListener("keydown", key, true);
  window.addEventListener("pointerdown", close, true);
  return close;
}
