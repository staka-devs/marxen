import type { LabelKey } from "../../contracts/localization";
import type { Translator } from "../../contracts/localization";
import { japaneseTranslator } from "../localization";
// Shared remark/rehype rendering pipeline (Issue #6).
//
// One pipeline serves live and read modes so both views share the same
// syntax tree and source ranges. All libraries run locally (no CDN):
// GFM (remark-gfm), five GitHub alerts, footnotes, Shiki, MathJax (SVG,
// compile time), Mermaid / Leaflet / Three.js (client hydration of trusted
// placeholders). Raw HTML passes through rehype-raw + an extended
// GitHub sanitize schema. Malformed special blocks keep their raw source
// with a visible Japanese error and never block editing.

import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkGithubAlert from "remark-github-blockquote-alert";
import remarkRehype from "remark-rehype";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import { visit } from "unist-util-visit";
import type { Element, Properties, Root } from "hast";
import type { Root as MdastRoot } from "mdast";
import type { VFile } from "vfile";
import { escapeHtml } from "./html";
import { alertKind, mdastText } from "./mdast";
import { rehypeBlankLines, remarkKeepWhitespace } from "./whitespace";
import { normalizeMathDelimiters } from "./math-delimiters";
import { CLOBBER_PREFIX, marxenSanitizeSchema } from "./sanitize-schema";
import { parseDatabaseBlock } from "../database-block";
import { listItems, maskFrontmatter, parseFrontmatter, propertyType, type Frontmatter, type FrontmatterProperty, type PropertyType } from "../frontmatter";
import { isSpecialLanguage, type CodeHighlighter, type RenderDiagnostic, type RenderResult, type SourceBlock } from "./types";
import {
  validateGeoJson,
  validateMathContent,
  validateMermaidStructure,
  validateTopoJson,
  validateAsciiStl,
  type BlockValidation,
} from "./validate";

const DIAGNOSTICS_KEY = "marxenDiagnostics";

/**
 * Append a render diagnostic to the file's data without overwriting others.
 *
 * Collects malformed math/special-block errors for the result diagnostics.
 */
function pushDiagnostic(file: VFile, diagnostic: RenderDiagnostic): void {
  const existing = file.data[DIAGNOSTICS_KEY];
  if (Array.isArray(existing)) existing.push(diagnostic);
  else file.data[DIAGNOSTICS_KEY] = [diagnostic];
}

/**
 * Read collected diagnostics from a processed file, defaulting to empty.
 *
 * Returns the array pushed by `pushDiagnostic` during rehype passes.
 */
function readDiagnostics(file: VFile): RenderDiagnostic[] {
  const value = file.data[DIAGNOSTICS_KEY];
  return Array.isArray(value) ? (value as RenderDiagnostic[]) : [];
}

/**
 * Read class names from hast properties as a string array.
 *
 * Handles array, single-string, and missing shapes for language detection.
 */
function classList(properties: Properties | undefined): string[] {
  const value = properties?.className;
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") return [value];
  return [];
}

/**
 * Check whether an element carries a CSS class for language/feature gating.
 *
 * Used for `language-*` code detection and special-block routing.
 */
function hasClass(node: Element, name: string): boolean {
  return classList(node.properties).includes(name);
}

/** Concatenated text of an element subtree (code content is plain text). */
function elementText(node: Element): string {
  let out = "";
  /**
   * Walk a hast subtree accumulating text values into the outer buffer.
   *
   * Recurses through children; element tags contribute only via descendants.
   */
  const walk = (current: Element | { type: string; value?: string; children?: unknown[] }): void => {
    if (current.type === "text" && typeof current.value === "string") out += current.value;
    const children = (current as { children?: unknown[] }).children;
    if (Array.isArray(children)) for (const child of children) walk(child as Element);
  };
  walk(node);
  return out;
}

/**
 * Read 1-based source lines from a hast node position, null when absent.
 *
 * Used for diagnostics and `data-source-*` range stamping.
 */
function positionOf(node: { position?: { start: { line: number }; end: { line: number } } | undefined }): {
  startLine: number | null;
  endLine: number | null;
} {
  const position = node.position;
  if (!position) return { startLine: null, endLine: null };
  return { startLine: position.start.line, endLine: position.end.line };
}

interface RawNode {
  type: "raw";
  value: string;
}

/**
 * Create a hast text node for raw source and error messages.
 *
 * Thin constructor keeping block builders free of inline shapes.
 */
function textNode(value: string): { type: "text"; value: string } {
  return { type: "text", value };
}

/**
 * Create a hast element with the given tag, properties, and children.
 *
 * Casts children to element children for trusted post-sanitize Shiki nodes.
 */
function element(tagName: string, properties: Properties, children: Array<Element | RawNode | { type: "text"; value: string }>): Element {
  return { type: "element", tagName, properties, children: children as Element["children"] };
}

/**
 * Wrap special-block content in a `marxen-special` div with kind and source lines.
 *
 * Carries `data-marxen-kind` for hydration plus optional validation flags.
 */
function wrapperDiv(kind: string, source: { startLine: number | null; endLine: number | null }, extra: Properties, children: Element["children"]): Element {
  const properties: Properties = { className: ["marxen-special"], dataMarxenKind: kind, ...extra };
  if (source.startLine !== null) properties.dataSourceStartLine = source.startLine;
  if (source.endLine !== null) properties.dataSourceEndLine = source.endLine;
  return { type: "element", tagName: "div", properties, children };
}

const KIND_LABEL: Record<string, string> = {
  mermaid: "Mermaid 図",
  geojson: "地図 (GeoJSON)",
  topojson: "地図 (TopoJSON)",
  stl: "3D (STL)",
  math: "数式",
  database: "データベース",
};

/**
 * Build a raw source block (`pre > code`) preserving the author's exact text.
 *
 * Used for invalid special blocks and collapsed source details.
 */
function rawSourceBlock(source: string): Element {
  return element("pre", { className: ["marxen-raw"] }, [
    element("code", { className: ["marxen-raw-text"] }, [textNode(source)]),
  ]);
}

/**
 * Build a visible Japanese error box with `role="alert"` for invalid blocks.
 *
 * Malformed input keeps raw source alongside this message and never blocks editing.
 */
function errorBox(message: string): Element {
  return element("div", { className: ["marxen-error"], role: "alert" }, [textNode(message)]);
}

/**
 * Build a collapsed `<details>` source viewer for valid special blocks.
 *
 * Keeps the author's exact source inspectable alongside hydrated output.
 */
function rawDetails(source: string, t: Translator = japaneseTranslator): Element {
  return element("details", { className: ["marxen-source"] }, [
    element("summary", {}, [textNode(t("コードを表示"))]),
    rawSourceBlock(source),
  ]);
}

/** Pre-MathJax pass: malformed TeX keeps raw text with a visible error. */
function rehypeValidateMath(t: Translator = japaneseTranslator) {
  return (tree: Root, file: VFile) => {
    const replacements: Array<{ parent: Element | Root; index: number; node: Element; inline: boolean; source: string }> = [];
    visit(tree, "element", (node: Element, index: number | undefined, parent: Element | Root | undefined) => {
      if (!parent || index === undefined) return;
      if (node.tagName === "pre") {
        const children = node.children.filter((child) => child.type === "element") as Element[];
        if (children.length === 1 && children[0].tagName === "code" && hasClass(children[0], "language-math")) {
          replacements.push({ parent, index, node, inline: false, source: elementText(children[0]) });
        }
        return;
      }
      if (node.tagName === "code" && hasClass(node, "language-math") && (parent as Element).tagName !== "pre") {
        replacements.push({ parent, index, node, inline: true, source: elementText(node) });
      }
    });
    // Reverse order keeps collected indices valid within shared parents.
    for (const item of replacements.reverse()) {
      const validation = validateMathContent(item.source, t);
      if (validation.ok) continue;
      const lines = positionOf(item.node);
      pushDiagnostic(file, { code: "math-invalid", message: validation.message ?? t("数式が不正です。"), startLine: lines.startLine, endLine: lines.endLine });
      const siblings = (item.parent as Element).children ?? (item.parent as Root).children;
      if (item.inline) {
        siblings.splice(
          item.index,
          1,
          element("span", { className: ["marxen-error"], role: "alert" }, [textNode(validation.message ?? t("数式が不正です。"))]) as never,
          element("code", { className: ["marxen-raw-text"] }, [textNode(item.source)]) as never,
        );
      } else {
        siblings.splice(
          item.index,
          1,
          wrapperDiv("math", lines, { dataInvalid: "true" }, [
            errorBox(validation.message ?? t("数式が不正です。")),
            rawSourceBlock(item.source),
          ]) as never,
        );
      }
    }
  };
}

const SPECIAL_CONTAINER_CLASS: Record<string, string> = {
  mermaid: "marxen-mermaid-output",
  geojson: "marxen-map",
  topojson: "marxen-map",
  stl: "marxen-stl",
  database: "marxen-database",
};

/**
 * Repoint same-document `#fragment` links to their clobber-prefixed ids.
 * Sanitization prefixes every id/name with `marxen-` but leaves hrefs
 * alone, so without this pass footnote forward/back links and author
 * anchors (`<h2 id="x">` + `<a href="#x">`) would dangle.
 */
function rehypeMatchFragmentLinks() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element) => {
      if (node.tagName !== "a") return;
      const href = node.properties.href;
      if (typeof href !== "string" || !href.startsWith("#") || href.length < 2) return;
      const target = href.slice(1);
      if (target.startsWith(CLOBBER_PREFIX)) return;
      node.properties.href = `#${CLOBBER_PREFIX}${target}`;
    });
  };
}

/** Dangerous URL schemes, rejected anywhere a URL can execute. */
const EXECUTABLE_SCHEME = /^\s*(javascript|vbscript|data)\s*:/i;

/**
 * Scrub executable links MathJax may emit (e.g. `\href{javascript:…}`).
 * MathJax output is generated after sanitization, so its links need the
 * same treatment author HTML gets from the sanitize pass.
 */
function rehypeScrubMathLinks() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element) => {
      if (node.tagName !== "a") return;
      const href = node.properties.href;
      if (typeof href === "string" && EXECUTABLE_SCHEME.test(href)) {
        node.properties.href = undefined;
      }
    });
  };
}

/** Post-MathJax pass: special fenced blocks and Shiki highlighting. */
function rehypeMarxenBlocks(t: Translator = japaneseTranslator) {
  return async (tree: Root, file: VFile) => {
    const targets: Array<{ parent: Element | Root; index: number; pre: Element; code: Element; lang: string }> = [];
    visit(tree, "element", (node: Element, index: number | undefined, parent: Element | Root | undefined) => {
      if (node.tagName !== "pre" || !parent || index === undefined) return;
      const children = node.children.filter((child) => child.type === "element") as Element[];
      if (children.length !== 1 || children[0].tagName !== "code") return;
      const code = children[0];
      const langClass = classList(code.properties).find((name) => name.startsWith("language-"));
      if (!langClass) return;
      targets.push({ parent, index, pre: node, code, lang: langClass.slice("language-".length).toLowerCase() });
    });

    for (const target of targets) {
      const siblings = (target.parent as Element).children ?? (target.parent as Root).children;
      const source = elementText(target.code);
      // Strip one trailing newline that remark keeps for fenced blocks so
      // validators and hydration see the author's exact content.
      const normalized = source.replace(/\n$/, "");
      const lines = positionOf(target.pre);
      const startProp = lines.startLine !== null ? { dataSourceStartLine: lines.startLine } : {};
      const endProp = lines.endLine !== null ? { dataSourceEndLine: lines.endLine } : {};

      if (isSpecialLanguage(target.lang)) {
        let validation: BlockValidation;
        let topoObject: string | undefined;
        switch (target.lang) {
          case "mermaid":
            validation = validateMermaidStructure(normalized, t);
            break;
          case "geojson":
            validation = validateGeoJson(normalized, t);
            break;
          case "topojson": {
            const topo = validateTopoJson(normalized, t);
            validation = topo;
            topoObject = topo.ok ? topo.objectNames?.[0] : undefined;
            break;
          }
          case "database": {
            const parsed = parseDatabaseBlock(normalized, t);
            validation = parsed.ok ? { ok: true } : { ok: false, message: parsed.message };
            break;
          }
          default:
            validation = validateAsciiStl(normalized, t);
            break;
        }
        if (!validation.ok) {
          pushDiagnostic(file, {
            code: `${target.lang}-invalid` as RenderDiagnostic["code"],
            message: validation.message ?? t("ブロックが不正です。"),
            startLine: lines.startLine,
            endLine: lines.endLine,
          });
        }
        const extra: Properties = validation.ok ? {} : { dataInvalid: "true" };
        if (topoObject) {
          extra.dataTopoObject = topoObject;
        }
        const children: Element["children"] = [
          element("p", { className: ["marxen-special-title"] }, [textNode(KIND_LABEL[target.lang] ? t(KIND_LABEL[target.lang] as LabelKey) : target.lang)]),
        ];
        if (validation.ok) {
          children.push(element("div", { className: [SPECIAL_CONTAINER_CLASS[target.lang]] }, []));
          children.push(rawDetails(normalized, t));
        } else {
          children.push(errorBox(validation.message ?? t("ブロックが不正です。")));
          children.push(rawSourceBlock(normalized));
        }
        siblings.splice(target.index, 1, wrapperDiv(target.lang, lines, extra, children) as never);
        continue;
      }

      if (target.lang === "math") {
        // Validated earlier; MathJax already rendered valid math. Anything
        // left here is defensive: keep the raw text visible.
        siblings.splice(target.index, 1, wrapperDiv("math", lines, {}, [rawSourceBlock(normalized)]) as never);
        continue;
      }

      const highlighter = (file.data as { highlighter?: CodeHighlighter }).highlighter;
      const highlighted = highlighter ? await highlighter.highlight(normalized, target.lang) : null;
      if (highlighted) {
        const holder = element("div", { className: ["marxen-codeblock"], ...startProp, ...endProp }, [
          { type: "raw", value: highlighted } as RawNode as never,
        ]);
        siblings.splice(target.index, 1, holder as never);
      } else {
        // Unknown languages read as plain code; no notice clutters the note.
        const holder = element("div", { className: ["marxen-codeblock"], ...startProp, ...endProp }, [
          element("pre", {}, [element("code", { className: [`language-${target.lang}`] }, [textNode(normalized)])]),
        ]);
        siblings.splice(target.index, 1, holder as never);
      }
    }
  };
}

const RANGE_TAGS = new Set([
  "h1", "h2", "h3", "h4", "h5", "h6",
  "p", "ul", "ol", "li", "table", "blockquote", "pre", "hr", "section", "details", "div",
]);

/** Stamp shared source ranges so live/read map blocks toMarkdown lines. */
function rehypeSourceRanges() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element) => {
      if (!RANGE_TAGS.has(node.tagName)) return;
      if (!node.position) return;
      if (node.properties.dataSourceStartLine === undefined) {
        node.properties.dataSourceStartLine = node.position.start.line;
      }
      if (node.properties.dataSourceEndLine === undefined) {
        node.properties.dataSourceEndLine = node.position.end.line;
      }
    });
  };
}

export type { RenderResult } from "./types";

const processors = new WeakMap<Translator, ReturnType<typeof buildProcessor>>();

/** Load local MathJax only when sanitized content contains a mathematical expression. */
function rehypeLazyMathjax() {
  return async (tree: Root, file: VFile): Promise<void> => {
    let containsMath = false;
    visit(tree, "element", (node) => {
      if (["language-math", "math-inline", "math-display"].some((name) => hasClass(node, name))) containsMath = true;
    });
    if (!containsMath) return;
    const { default: rehypeMathjax } = await import("rehype-mathjax");
    rehypeMathjax()(tree, file);
  };
}

/**
 * Build the shared unified processor with all remark/rehype passes in order.
 *
 * Parse → GFM/math/alerts → rehype → raw → sanitize → fragment links →
 * math validation → MathJax → link scrub → special blocks/Shiki → ranges →
 * stringify. Local-only libraries, no CDN.
 */
function buildProcessor(t: Translator) {
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMath)
    .use(remarkGithubAlert)
    .use(remarkKeepWhitespace)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(rehypeSanitize, marxenSanitizeSchema() as never)
    .use(rehypeMatchFragmentLinks)
    .use(rehypeValidateMath, t)
    .use(rehypeLazyMathjax)
    .use(rehypeScrubMathLinks)
    .use(rehypeMarxenBlocks, t)
    .use(rehypeSourceRanges)
    .use(rehypeBlankLines)
    // Trusted `raw` nodes are generated after sanitization from escaped
    // source (Shiki); dangerous author HTML stays disabled upstream.
    .use(rehypeStringify, { allowDangerousHtml: true });
}

/**
 * Get the singleton processor, building once for live/read reuse.
 *
 * Both views share the same syntax tree and source ranges through this.
 */
function getProcessor(t: Translator): ReturnType<typeof buildProcessor> {
  const existing = processors.get(t);
  if (existing) return existing;
  const processor = buildProcessor(t);
  processors.set(t, processor);
  return processor;
}

const PROPERTY_ICONS: Record<PropertyType, string> = { text: "Aa", number: "#", date: "◷", checkbox: "☑", list: "☰" };

/** One property value: list chips, a check mark, or text; flat scalars become inputs in live widgets. */
function propertyValueHtml(property: FrontmatterProperty, type: PropertyType): string {
  if (type === "list") return listItems(property.value).map((item) => `<span class="marxen-property-chip">${escapeHtml(item)}</span>`).join("");
  if (type === "checkbox") return property.value.trim().toLowerCase() === "true" ? "✓" : "—";
  return escapeHtml(property.value);
}

/** Properties panel for leading frontmatter: a titled card with one typed row per key. */
function propertiesHtml(front: Frontmatter, endLine: number, t: Translator): string {
  const rows = front.properties.map((property) => {
    const type = propertyType(property);
    const editable = property.editable && type !== "list" ? " data-editable=\"true\"" : "";
    return `<tr data-type="${type}"><th scope="row"><span class="marxen-property-icon" aria-hidden="true">${PROPERTY_ICONS[type]}</span>${escapeHtml(property.key)}</th><td data-property="${escapeHtml(property.key)}" data-value-from="${property.valueFrom}" data-stored="${escapeHtml(property.value)}"${editable}>${propertyValueHtml(property, type)}</td></tr>`;
  }).join("");
  const empty = front.properties.length === 0 ? `<p class="marxen-properties-empty">${escapeHtml(t("プロパティはありません"))}</p>` : "";
  return `<section class="marxen-properties-panel" data-source-start-line="1" data-source-end-line="${endLine}"><div class="marxen-properties-title">${escapeHtml(t("プロパティ"))}</div><table class="marxen-properties"><tbody>${rows}</tbody></table>${empty}</section>`;
}

/**
 * Render Markdown to sanitized local-only HTML with diagnostics and blocks. Never throws.
 *
 * Without `highlighter`, fenced code stays plain `<pre><code>`.
 */
export async function renderMarkdownDocument(source: string, t: Translator = japaneseTranslator, highlighter?: CodeHighlighter): Promise<RenderResult> {
  const blocks = parseMarkdownBlocks(source);
  try {
    const front = parseFrontmatter(source);
    const file = await getProcessor(t).process({ value: normalizeMathDelimiters(maskFrontmatter(source)), data: { highlighter } });
    const properties = front ? propertiesHtml(front, source.slice(0, front.end).split("\n").length - 1, t) : "";
    return { html: properties + String(file), diagnostics: readDiagnostics(file), blocks };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return {
      html: t("<div class=\"marxen-error\" role=\"alert\">描画できませんでした。Markdownは保持されています。{{value0}}</div><pre>{{value1}}</pre>", { value0: (escapeHtml(message)), value1: (escapeHtml(source)) }),
      diagnostics: [],
      blocks,
    };
  }
}

/** Top-level source blocks with 1-based lines for live/read mapping. */
export function parseMarkdownBlocks(source: string): SourceBlock[] {
  try {
    const tree = unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(normalizeMathDelimiters(maskFrontmatter(source))) as MdastRoot;
    const blocks: SourceBlock[] = [];
    const front = parseFrontmatter(source);
    if (front) blocks.push({ kind: "frontmatter", startLine: 1, endLine: source.slice(0, front.end).split("\n").length - 1 });
    for (const node of tree.children) {
      const position = node.position;
      if (!position) continue;
      const startLine = position.start.line;
      const endLine = position.end.line;
      switch (node.type) {
        case "heading":
          blocks.push({ kind: "heading", startLine, endLine, title: mdastText(node).slice(0, 60) });
          break;
        case "code": {
          const lang = node.lang ? `code:${node.lang.toLowerCase()}` : "code";
          blocks.push({ kind: lang, startLine, endLine });
          break;
        }
        case "math":
          blocks.push({ kind: "math", startLine, endLine });
          break;
        case "table":
          blocks.push({ kind: "table", startLine, endLine });
          break;
        case "list":
          blocks.push({ kind: "list", startLine, endLine });
          break;
        case "blockquote": {
          const kind = alertKind(node);
          blocks.push({ kind: kind ? `alert:${kind}` : "blockquote", startLine, endLine });
          break;
        }
        case "paragraph":
          blocks.push({ kind: "paragraph", startLine, endLine, title: mdastText(node).slice(0, 60) });
          break;
        case "thematicBreak":
          blocks.push({ kind: "rule", startLine, endLine });
          break;
        case "footnoteDefinition":
          blocks.push({ kind: "footnote", startLine, endLine });
          break;
        default:
          blocks.push({ kind: node.type, startLine, endLine });
          break;
      }
    }
    return blocks;
  } catch {
    return [];
  }
}
