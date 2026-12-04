import type { Translator } from "../../contracts/localization";
import { japaneseTranslator } from "../../domain/localization";
// Inline live preview for the CodeMirror editor (Issue #6, ADR-0061).
//
// A CodeMirror StateField maps shared-AST block ranges to replacement
// decorations: inactive blocks render as widgets INSIDE `.cm-content` while
// the block holding the selection (or cursor) stays raw source. Positions
// are UTF-16 offsets into the original Markdown, so the cursor and every
// edit stay tied to the real document: widgets never reserialize anything.
//
// Interactions emit the existing range-edit callbacks (native Neovim
// revisions on the backend): task checkboxes toggle in place, table-cell
// clicks select the exact source span for raw editing, and clicks on other
// rich content move the cursor into the matching source span. Special views
// (Mermaid / maps / 3D) hydrate inside widgets with the same abort/dispose
// lifecycles as the read preview; destroying a widget aborts its pass and
// disposes its maps and GL resources.

import { Decoration, EditorView, GutterMarker, WidgetType, lineNumberWidgetMarker, type BlockInfo, type DecorationSet } from "@codemirror/view";
import { StateField, type Extension, type Range } from "@codemirror/state";
import { computeLiveBlocks, extractLinkDefinitions, findTableCellRange, plainCodeLines } from "../../domain/render/blocks";
import { withDatabaseOptions } from "../../domain/database-block";
import { renderMarkdownDocument } from "../../domain/render/pipeline";
import { toggleCheckbox } from "../../domain/markdown-gui";
import { disposeMarkdownView, hydrateMarkdownView } from "../preview/hydrate";
import { hydrateLocalImages } from "../images/hydrate-images";
import { inlineMarks } from "../../domain/render/inline-marks";
import { lineMarkers, type LineMarker } from "../../domain/render/line-markers";
import { setPropertyEdit } from "../../domain/frontmatter";
import { hydrateDatabases, type DatabaseViewer } from "../database/hydrate-databases";
import { blockHandles } from "./blockMenu";
import type { ImageResolver } from "../../domain/image-sources";
import type { TextEdit } from "../../contracts/contracts";
import type { CodeHighlighter } from "../../domain/render/types";

export interface LivePreviewCallbacks {
  translator?: Translator;
  /** Code highlighter from the composition root; absent keeps code plain. */
  highlighter?: CodeHighlighter;
  language?: import("../../contracts/language").Language;
  /** Forward widget commits as wire range edits. */
  onGuiEdits?: (edits: TextEdit[]) => void;
  /** Move the editor cursor into a source span (activates its block). */
  focusSource?: (from: number, to: number) => void;
  /** Local-image resolver shared with read previews (ADR-0063). */
  resolveImage?: ImageResolver;
  /** Database view access for the edited document; absent when the feature is off. */
  database?: DatabaseViewer;
}

/** Rendered HTML by block key (`kind + text + definitions`). */
const htmlCache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();
const MAX_CACHE_ENTRIES = 300;

/** Cache key pinning exact block text and link definitions. */ function cacheKey(kind: string, blockText: string, defs: string, language: string): string {
  return `${language}\n${kind}\n${blockText}<DEFS>${defs}`;
}

/** Remember rendered HTML with LRU eviction at 300 entries. */ function rememberHtml(key: string, html: string): void {
  htmlCache.set(key, html);
  if (htmlCache.size > MAX_CACHE_ENTRIES) {
    const oldest = htmlCache.keys().next();
    if (!oldest.done) htmlCache.delete(oldest.value);
  }
}

/** Render one block to HTML with cache and inflight dedup, never throwing. */ function renderBlockHtml(key: string, blockText: string, defs: string, t: Translator = japaneseTranslator, highlighter?: CodeHighlighter): Promise<string> {
  const hit = htmlCache.get(key);
  if (hit !== undefined) return Promise.resolve(hit);
  const running = inflight.get(key);
  if (running) return running;
  const task = renderMarkdownDocument(blockText + (defs === "" ? "" : `\n\n${defs}`), t, highlighter)
    .then((result) => {
      rememberHtml(key, result.html);
      return result.html;
    })
    .catch(() => {
      const fallback = t("<div class=\"marxen-error\" role=\"alert\">描画できませんでした。Markdownは保持されています。</div>");
      rememberHtml(key, fallback);
      return fallback;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, task);
  return task;
}

/** Nearest occurrence of a vanished block's text (cell commits relocate). */
/** Find nearest occurrence of vanished block text for cell commits. */ function relocateBlock(docText: string, blockText: string, hint: number): number {
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  let at = docText.indexOf(blockText);
  while (at >= 0) {
    const distance = Math.abs(at - hint);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = at;
    }
    at = docText.indexOf(blockText, at + 1);
  }
  return best;
}

/** Locate a footnote definition offset without swallowing newlines. */ function findFootnoteDefinition(docText: string, label: string): number {
  // NOTE: horizontal whitespace only -- `\s` would swallow the preceding
  // newline and report the previous blank line instead of the definition.
  const match = new RegExp(`^[ \t]{0,3}\\[\\^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]:`, "m").exec(docText);
  return match?.index ?? -1;
}

interface HostBinding {
  from: number;
  text: string;
  defs: string;
  /** Read current callbacks without closing over stale props. */
  getCallbacks: () => LivePreviewCallbacks;
}

/** Read the live binding stored on a widget host. */ function readBinding(host: HTMLElement): HostBinding | null {
  return (host as unknown as { __liveBinding?: HostBinding }).__liveBinding ?? null;
}

/** Store the live binding on a widget host for delegated handlers. */ function writeBinding(host: HTMLElement, binding: HostBinding): void {
  (host as unknown as { __liveBinding?: HostBinding }).__liveBinding = binding;
}

/** Abort the widget hydration controller idempotently. */ function abortHost(host: HTMLElement): void {
  const controller = (host as unknown as { __liveController?: AbortController }).__liveController;
  (host as unknown as { __liveController?: AbortController }).__liveController = undefined;
  try {
    controller?.abort();
  } catch {
    // Already settled: teardown stays idempotent.
  }
}

/** Widget content that handles its own pointer and key events instead of revealing source; a working database counts as a whole. */
const INTERACTIVE = 'input,td,th,a,button,summary,select,.marxen-database,[data-marxen-kind="database"][data-hydrated="true"]';

class LiveBlockWidget extends WidgetType {
  /** Create a widget pinning exact text and position for identity. */ constructor(
    readonly key: string,
    readonly kind: string,
    readonly blockFrom: number,
    readonly blockText: string,
    readonly defs: string,
    readonly getCallbacks: () => LivePreviewCallbacks,
  ) {
    super();
  }

  /** Identity pins text and position so shifts never reuse stale offsets. */ eq(other: LiveBlockWidget): boolean {
    // Identity pins exact text AND position: inserting text before an
    // identical retained block must not reuse stale offsets or handlers.
    return other instanceof LiveBlockWidget && other.key === this.key && other.blockFrom === this.blockFrom;
  }

  /** Refresh binding in place without redrawing when possible. */ updateDOM(dom: HTMLElement, view: EditorView): boolean {
    // Same widget type, shifted or recontextualized content: refresh the
    // binding in place instead of redrawing. Delegated listeners read the
    // binding at event time, so no stale closure can survive.
    if (!(dom instanceof HTMLElement) || !dom.classList.contains("marxen-live-widget")) return false;
    dom.dataset.liveKey = this.key;
    dom.dataset.liveFrom = String(this.blockFrom);
    dom.dataset.liveTo = String(this.blockFrom + this.blockText.length);
    writeBinding(dom, { from: this.blockFrom, text: this.blockText, defs: this.defs, getCallbacks: this.getCallbacks });
    if (dom.dataset.liveFilled !== this.key) {
      abortHost(dom);
      disposeMarkdownView(dom);
      dom.innerHTML = `<div class="marxen-live-loading" aria-hidden="true">${(this.getCallbacks().translator ?? japaneseTranslator)("描画しています…")}</div>`;
      void this.fillAsync(dom, view);
    }
    return true;
  }

  /** Let interactive descendants handle their own events scoped to the widget. */ ignoreEvent(event: Event): boolean {
    const target = event.target as HTMLElement | null;
    const host = target?.closest?.(".marxen-live-widget");
    if (!host) return false;
    // Interactive content handles itself, but only when it lives inside this
    // widget: an unscoped closest() would climb past the widget and match the
    // editor root itself (contenteditable), swallowing every gesture.
    const interactive = target?.closest?.(INTERACTIVE);
    return !!interactive && host.contains(interactive);
  }

  /** Build the widget host with delegated handlers and async fill. */ toDOM(view: EditorView): HTMLElement {
    const host = document.createElement("div");
    host.className = "marxen-live-widget";
    host.dataset.liveKey = this.key;
    // Source range for the extension-level mousedown activation below.
    host.dataset.liveFrom = String(this.blockFrom);
    host.dataset.liveTo = String(this.blockFrom + this.blockText.length);
    writeBinding(host, { from: this.blockFrom, text: this.blockText, defs: this.defs, getCallbacks: this.getCallbacks });
    // Delegated once per host: later updateDOM refreshes only rebind the
    // data above, so handlers can never close over stale offsets.
    host.addEventListener("change", (event) => this.onHostChange(host, view, event));
    host.addEventListener("click", (event) => this.onHostClick(host, view, event));
    host.addEventListener("keydown", (event) => this.onHostKey(host, event));
    // Hydrated content (database rows, diagrams, images) changes height after CodeMirror measured the block.
    if (typeof ResizeObserver !== "undefined") {
      const resize = new ResizeObserver(() => view.requestMeasure());
      resize.observe(host);
      (host as unknown as { __liveResize?: ResizeObserver }).__liveResize = resize;
    }
    const cached = htmlCache.get(this.key);
    if (cached !== undefined) {
      this.fill(host, cached);
    } else {
      host.innerHTML = `<div class="marxen-live-loading" aria-hidden="true">${(this.getCallbacks().translator ?? japaneseTranslator)("描画しています…")}</div>`;
      void this.fillAsync(host, view);
    }
    return host;
  }

  /** Abort hydration, stop watching its size and dispose maps/GL on widget removal. */ destroy(dom: HTMLElement): void {
    abortHost(dom);
    (dom as unknown as { __liveResize?: ResizeObserver }).__liveResize?.disconnect();
    disposeMarkdownView(dom);
  }

  /** Fill asynchronously with stale guards for replaced views. */ private async fillAsync(host: HTMLElement, view: EditorView): Promise<void> {
    const html = await renderBlockHtml(this.key, this.blockText, this.defs, this.getCallbacks().translator ?? japaneseTranslator, this.getCallbacks().highlighter);
    // Stale guard: the widget may have been replaced or the view destroyed
    // while rendering. The key pins exact block text, so a connected node
    // with this key is always current.
    if (!host.isConnected) return;
    if (!view.contentDOM.contains(host)) return;
    if (host.dataset.liveKey !== this.key) return;
    this.fill(host, html);
  }

  /** Fill idempotently per key with checkbox and hydration setup. */ private fill(host: HTMLElement, html: string): void {
    // Idempotent per key: rebuilds may hand a fresh widget instance the same
    // reused DOM (eq match), and every pending fill races to populate it.
    // The first fill wins; the rest (same key, same content) stand down.
    if (host.dataset.liveFilled === this.key) return;
    if (host.dataset.liveKey !== this.key) return;
    host.dataset.liveFilled = this.key;
    host.innerHTML = `<div class="marxen-md marxen-live-body">${html}</div>`;
    const body = host.firstElementChild as HTMLElement | null;
    if (!body) return;
    // Pipeline HTML disables task boxes; live widgets own them instead.
    body.querySelectorAll('li.task-list-item > input[type="checkbox"]').forEach((box) => box.removeAttribute("disabled"));
    // Cells stay keyboard-reachable for jump activation.
    body.querySelectorAll("td,th").forEach((cell) => {
      if (!cell.hasAttribute("tabindex")) cell.setAttribute("tabindex", "0");
    });
    // Frontmatter values edit in place; nested YAML stays read-only text.
    body.querySelectorAll<HTMLElement>("table.marxen-properties td[data-editable]").forEach((cell) => {
      const input = document.createElement("input");
      input.className = "marxen-property-input";
      const type = cell.parentElement?.dataset.type;
      if (type === "checkbox") {
        input.type = "checkbox";
        input.checked = (cell.dataset.stored ?? "").trim().toLowerCase() === "true";
      } else if (type === "date") input.type = "date";
      if (type !== "checkbox") input.value = cell.dataset.stored ?? "";
      input.dataset.property = cell.dataset.property ?? "";
      input.setAttribute("aria-label", cell.dataset.property ?? "");
      for (const type of ["compositionstart", "compositionend", "paste"]) input.addEventListener(type, (event) => event.stopPropagation());
      input.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.isComposing) return;
        if (event.key === "Enter") input.blur();
        if (event.key === "Escape") {
          input.value = cell.dataset.stored ?? "";
          input.blur();
        }
      });
      cell.replaceChildren(input);
    });
    abortHost(host);
    const controller = new AbortController();
    (host as unknown as { __liveController?: AbortController }).__liveController = controller;
    void hydrateMarkdownView(body, controller.signal, this.getCallbacks().translator ?? japaneseTranslator);
    // Local images resolve on the same widget lifecycle: abort and dispose
    // (via destroy) also cancel or detach their late bytes. The binding
    // carries the current resolver so rebinds never use a stale loader.
    const resolveImage = readBinding(host)?.getCallbacks().resolveImage;
    if (resolveImage) void hydrateLocalImages(body, resolveImage, controller.signal);
    const callbacks = readBinding(host)?.getCallbacks();
    void hydrateDatabases(body, callbacks?.database, controller.signal, callbacks?.translator ?? japaneseTranslator, (update) => {
      // View settings chosen in the database UI are rewritten into the block as one range edit.
      const binding = readBinding(host);
      if (!binding) return;
      const text = withDatabaseOptions(binding.text, update);
      if (text !== binding.text) binding.getCallbacks().onGuiEdits?.([{ range: { start: binding.from, end: binding.from + binding.text.length }, text }]);
    });
  }

  /** Source offsets of task markers in document order. */ private taskOffsets(binding: HostBinding): number[] {
    // Source offsets of each `- [ ]` / `- [x]` marker, in document order to
    // match the rendered checkboxes.
    const offsets: number[] = [];
    const pattern = /^(\s*(?:[-*]|\d+[.)])\s+)\[([ xX])\]/gm;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(binding.text)) !== null) {
      offsets.push(binding.from + match.index + match[1].length + 1);
    }
    return offsets;
  }

  /** Toggle checkboxes via range edits, reverting optimistic flips. */ private onHostChange(host: HTMLElement, view: EditorView, event: Event): void {
    const target = event.target as HTMLElement | null;
    if (target instanceof HTMLInputElement && target.classList.contains("marxen-property-input") && host.contains(target)) {
      this.commitProperty(host, view, target);
      return;
    }
    const box = target?.closest?.('li.task-list-item > input[type="checkbox"]') as HTMLInputElement | null;
    if (!box || !host.contains(box)) return;
    const binding = readBinding(host);
    if (!binding) return;
    const boxes = [...host.querySelectorAll('li.task-list-item > input[type="checkbox"]')];
    const index = boxes.indexOf(box);
    if (index < 0) return;
    // Revert the optimistic flip: the authoritative state arrives with
    // the Neovim snapshot, and a rejected edit must never stick.
    box.checked = !box.checked;
    const docText = view.state.doc.toString();
    const at = relocateBlock(docText, binding.text, binding.from);
    if (at < 0) return;
    const marker = this.taskOffsets(binding)[index];
    if (marker === undefined) return;
    // Relocated markers shift with the block; the marker index stays.
    const shifted = at - binding.from + marker;
    try {
      binding.getCallbacks().onGuiEdits?.(toggleCheckbox(docText, shifted));
    } catch {
      // Invalid marker positions never reach the backend.
    }
  }

  /** Send one frontmatter value as a range edit; the snapshot redraws the widget. */ private commitProperty(host: HTMLElement, view: EditorView, input: HTMLInputElement): void {
    const binding = readBinding(host);
    if (!binding) return;
    const docText = view.state.doc.toString();
    const at = relocateBlock(docText, binding.text, binding.from);
    if (at < 0) return;
    const value = input.type === "checkbox" ? String(input.checked) : input.value;
    const edit = setPropertyEdit(binding.text, input.dataset.property ?? "", value, at);
    if (edit) binding.getCallbacks().onGuiEdits?.([edit]);
  }

  /** Select table cells or reveal link sources without navigation. */ private onHostClick(host: HTMLElement, view: EditorView, event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    const binding = readBinding(host);
    if (!binding) return;
    // Database views own their cells and buttons; they never map to Markdown source.
    if (target?.closest?.(".marxen-database")) return;
    // Read-only properties (lists, nested YAML) open their raw value in Vim.
    const property = target?.closest?.("table.marxen-properties td,table.marxen-properties th") as HTMLElement | null;
    if (property && host.contains(property)) {
      event.stopPropagation();
      if (property.querySelector("input")) return;
      const from = Number(property.closest("tr")?.querySelector("td")?.dataset.valueFrom ?? binding.from);
      binding.getCallbacks().focusSource?.(from, from);
      return;
    }
    const cell = target?.closest?.("td,th") as HTMLTableCellElement | null;
    if (cell && host.contains(cell)) {
      event.stopPropagation();
      // View-only cells: select the exact source span (escaped pipes and
      // code spans intact) so typing replaces just the cell through the
      // normal range callbacks.
      const table = cell.closest("table");
      const tr = cell.parentElement as HTMLTableRowElement | null;
      if (!table || !tr) return;
      const rows = [...table.rows];
      const rowIndex = rows.indexOf(tr);
      const colIndex = [...tr.cells].indexOf(cell);
      if (rowIndex < 0 || colIndex < 0) return;
      const docText = view.state.doc.toString();
      const at = relocateBlock(docText, binding.text, binding.from);
      if (at < 0) return;
      const span = findTableCellRange(docText.slice(at, at + binding.text.length), at, rowIndex, colIndex);
      if (!span) return;
      binding.getCallbacks().focusSource?.(span.from, span.to);
      return;
    }
    const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (anchor && host.contains(anchor)) {
      event.preventDefault();
      event.stopPropagation();
      const href = anchor.getAttribute("href") ?? "";
      const docText = view.state.doc.toString();
      if (href.startsWith("#")) {
        // Footnote refs jump to their definition; other anchors reveal the block.
        const footnote = /fn(?:ref)?-(.+)$/.exec(href.slice(1));
        if (footnote) {
          const at = findFootnoteDefinition(docText, footnote[1]);
          if (at >= 0) {
            binding.getCallbacks().focusSource?.(at, at);
            return;
          }
        }
      }
      // Links never navigate inside the editor: reveal the source instead.
      binding.getCallbacks().focusSource?.(binding.from, binding.from);
    }
  }

  /** Activate keyboard-reachable cells and suppress editor keys. */ private onHostKey(host: HTMLElement, event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest?.(".marxen-database")) return;
    const cell = target?.closest?.("td,th");
    if (!cell || !host.contains(cell)) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      cell.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    } else {
      event.stopPropagation();
    }
  }
}

/**
 * Line numbers beside a rendered block, which replaces several source lines.
 *
 * `code` puts each number on its rendered code line. Other blocks show the
 * first and last numbers at their top and bottom edges (with a bar between
 * them when there is room), or only the first when two would not fit.
 */
class BlockLinesMarker extends GutterMarker {
  /** Pin the first number, how many follow it, and their layout. */ constructor(readonly first: number, readonly count: number, readonly layout: "code" | "ends" | "first") {
    super();
  }

  /** Same numbers and layout keep the DOM. */ eq(other: BlockLinesMarker): boolean {
    return other.first === this.first && other.count === this.count && other.layout === this.layout;
  }

  /** Stack the numbers for the layout; `ends` joins the first and last with a bar. */ toDOM(): Node {
    const column = document.createElement("div");
    column.className = "marxen-block-lines";
    column.dataset.layout = this.layout;
    const last = this.first + this.count - 1;
    const numbers = this.layout === "ends" ? [this.first, last] : this.layout === "first" ? [this.first] : Array.from({ length: this.count }, (_, index) => this.first + index);
    for (const number of numbers) {
      const label = document.createElement("span");
      label.textContent = String(number);
      column.append(label);
    }
    return column;
  }
}

/** Gutter marker for a live widget covering `block`; null for other widgets. */
function blockLines(view: EditorView, widget: WidgetType, block: BlockInfo): GutterMarker | null {
  if (!(widget instanceof LiveBlockWidget)) return null;
  const first = view.state.doc.lineAt(block.from).number;
  const count = view.state.doc.lineAt(block.to).number - first + 1;
  const code = widget.kind === "code" ? plainCodeLines(widget.blockText) : null;
  if (code) return new BlockLinesMarker(first + code.skip, code.count, "code");
  return new BlockLinesMarker(first, count, count > 1 && block.height >= 2 * view.defaultLineHeight ? "ends" : "first");
}

/** Bullet, number or task box drawn over a list marker on a line without the cursor. */
class MarkerWidget extends WidgetType {
  /** Pin the marker kind, text, state and its line offset. */ constructor(
    readonly kind: LineMarker["kind"],
    readonly label: string,
    readonly checked: boolean,
    readonly at: number,
    readonly getCallbacks: () => LivePreviewCallbacks,
  ) {
    super();
  }

  /** Same marker at the same line keeps its DOM. */ eq(other: MarkerWidget): boolean {
    return other.kind === this.kind && other.label === this.label && other.checked === this.checked && other.at === this.at;
  }

  /** Draw a bullet glyph, the item number, or a clickable task box. */ toDOM(view: EditorView): HTMLElement {
    if (this.kind !== "task") {
      const span = document.createElement("span");
      span.className = this.kind === "ordered" ? "marxen-live-number" : "marxen-live-bullet";
      span.textContent = this.kind === "ordered" ? `${this.label} ` : "•";
      return span;
    }
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "marxen-live-task";
    box.checked = this.checked;
    box.addEventListener("mousedown", (event) => event.preventDefault());
    box.addEventListener("click", (event) => {
      event.preventDefault();
      this.getCallbacks().onGuiEdits?.(toggleCheckbox(view.state.doc.toString(), this.at));
    });
    return box;
  }

  /** The box handles its own clicks; CodeMirror never moves the cursor for them. */ ignoreEvent(): boolean {
    return true;
  }
}

const QUOTE_LINE = Decoration.line({ class: "marxen-live-quote-line" });

/**
 * Draw list bullets, numbers, task boxes and quote bars on active-block lines
 * the selection does not touch; the cursor line stays raw Markdown.
 */
function lineMarkerDecorations(decorations: Range<Decoration>[], text: string, base: number, selFrom: number, selTo: number, getCallbacks: () => LivePreviewCallbacks): void {
  for (const marker of lineMarkers(text)) {
    const lineStart = base + marker.lineFrom;
    const lineEnd = base + (text.indexOf("\n", marker.lineFrom) < 0 ? text.length : text.indexOf("\n", marker.lineFrom));
    if (selFrom <= lineEnd && selTo >= lineStart) continue;
    const from = base + marker.markerFrom;
    const to = base + marker.markerTo;
    if (marker.kind === "quote") {
      decorations.push(QUOTE_LINE.range(lineStart), HIDDEN.range(from, to));
    } else {
      decorations.push(Decoration.replace({ widget: new MarkerWidget(marker.kind, marker.label ?? "", marker.checked ?? false, lineStart, getCallbacks) }).range(from, to));
    }
  }
}

const HIDDEN = Decoration.replace({});
const MARKER = Decoration.mark({ class: "marxen-live-marker" });
/**
 * Style inline spans of the raw active block and hide their markers.
 *
 * Markers stay visible (muted) while the selection touches their span, so
 * Vim motions always land on real characters. Offsets are never changed.
 */
function inlineDecorations(decorations: Range<Decoration>[], text: string, base: number, selFrom: number, selTo: number): void {
  for (const mark of inlineMarks(text)) {
    const from = base + mark.from;
    const to = base + mark.to;
    const contentFrom = base + mark.contentFrom;
    const contentTo = base + mark.contentTo;
    if (contentTo > contentFrom) decorations.push(Decoration.mark({ class: `marxen-live-${mark.kind}` }).range(contentFrom, contentTo));
    const markers = selFrom <= to && selTo >= from ? MARKER : HIDDEN;
    if (contentFrom > from) decorations.push(markers.range(from, contentFrom));
    if (to > contentTo) decorations.push(markers.range(contentTo, to));
  }
}

/** Render inactive blocks, style active headings, and compact unselected separator lines without changing source offsets. */ function buildDecorations(docText: string, selFrom: number, selTo: number, defs: string, getCallbacks: () => LivePreviewCallbacks): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const blocks = computeLiveBlocks(docText);
  for (const block of blocks) {
    if (block.to <= block.from) continue;
    // The block holding the selection (or cursor) stays raw source so every
    // keystroke lands on the original Markdown through normal callbacks.
    // A working database stays a database: its settings are edited in its own UI.
    const database = block.kind === "code" && block.lang === "database" && getCallbacks().database !== undefined;
    if (!database && selFrom <= block.to && selTo >= block.from) {
      const text = docText.slice(block.from, block.to);
      if (block.kind === "heading") {
        const atx = /^(#{1,6})[ \t]+/.exec(text);
        const level = atx?.[1].length ?? (/\n[ \t]*=+[ \t]*$/.test(text) ? 1 : 2);
        decorations.push(Decoration.line({ class: "marxen-live-heading", attributes: { "data-heading-level": String(level) } }).range(block.from));
        if (atx) decorations.push(Decoration.mark({ class: "marxen-live-heading-marker" }).range(block.from, block.from + atx[0].length));
      } else if (block.kind === "code") {
        let offset = block.from;
        for (const line of text.split("\n")) {
          decorations.push(Decoration.line({ class: "marxen-live-code-line" }).range(offset));
          offset += line.length + 1;
        }
      }
      if (block.kind !== "code" && block.kind !== "math" && block.kind !== "html" && block.kind !== "frontmatter") inlineDecorations(decorations, text, block.from, selFrom, selTo);
      if (block.kind === "list" || block.kind === "blockquote" || block.kind.startsWith("alert:")) lineMarkerDecorations(decorations, text, block.from, selFrom, selTo, getCallbacks);
      continue;
    }
    const text = docText.slice(block.from, block.to);
    decorations.push(Decoration.replace({
        widget: new LiveBlockWidget(cacheKey(block.kind, text, defs, getCallbacks().language ?? "ja-JP"), block.kind, block.from, text, defs, getCallbacks),
        block: true,
      }).range(block.from, block.to));
  }
  return Decoration.set(decorations, true);
}

/** Create the live-preview CodeMirror extension with widget activation. */ export function createLivePreview(getCallbacks: () => LivePreviewCallbacks): Extension {
  const field = StateField.define<DecorationSet>({
    /** Build initial widget decorations for the document. */
    create(state) {
      const sel = state.selection.main;
      return buildDecorations(state.doc.toString(), sel.from, sel.to, extractLinkDefinitions(state.doc.toString()), getCallbacks);
    },
    /** Rebuild decorations only when text or selection moved. */
    update(decos, tr) {
      const sel = tr.state.selection.main;
      const before = tr.startState.selection.main;
      if (!tr.docChanged && sel.eq(before)) return decos;
      return buildDecorations(
        tr.state.doc.toString(),
        sel.from,
        sel.to,
        extractLinkDefinitions(tr.state.doc.toString()),
        getCallbacks,
      );
    },
    /** Provide decorations to the editor view. */
    provide: (f) => EditorView.decorations.from(f),
  });
  // Widget-chrome activation at CodeMirror's own event gate. A plain click
  // on rendered content moves the cursor into that block (revealing raw
  // source): handling it here runs before any rebuild, so coordinates are
  // still valid -- a later click-phase correction would map onto the
  // neighbouring newline left behind by the layout shift. Returning true
  // suppresses CodeMirror's default placement for exactly this gesture.
  const activation = EditorView.domEventHandlers({
    /** Reveal raw source on widget-chrome clicks before layout shifts. */
    mousedown(event, view) {
      if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey) return false;
      const target = event.target as HTMLElement | null;
      const host = target?.closest?.(".marxen-live-widget") as HTMLElement | null;
      if (!host) return false;
      // Interactive descendants manage themselves (checkboxes, cells, links):
      // scoped to this widget so the editor root (contenteditable) never
      // matches and swallows widget-chrome gestures.
      const interactive = target?.closest?.(INTERACTIVE);
      if (interactive && host.contains(interactive)) return false;
      const from = Number(host.dataset.liveFrom ?? "-1");
      const to = Number(host.dataset.liveTo ?? "-1");
      if (!Number.isInteger(from) || !Number.isInteger(to) || to <= from) return false;
      event.preventDefault();
      let at: number | null = null;
      try {
        at = view.posAtCoords({ x: event.clientX, y: event.clientY });
      } catch {
        at = null;
      }
      if (at === null || at < from || at > to) at = from;
      getCallbacks().focusSource?.(at, at);
      return true;
    },
  });
  return [field, activation, lineNumberWidgetMarker.of(blockLines), blockHandles(() => getCallbacks().translator ?? japaneseTranslator, () => getCallbacks().database !== undefined)];
}

