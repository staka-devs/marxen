// Show line breaks and spaces as typed (domain).
//
// CommonMark folds a single newline inside a paragraph into a space, runs of
// spaces into one, and any number of blank lines into one paragraph gap.
// Notes written in Marxen expect what they typed, so the rendered view keeps
// all three. The Markdown source is never changed.

import type { Element, Root } from "hast";
import type { Break, Parent, PhrasingContent, Root as MdastRoot, Text } from "mdast";
import { visit, SKIP } from "unist-util-visit";

const NBSP = "\u00a0";

/** Keep runs of spaces: every space but the last becomes non-breaking, so lines can still wrap. */
function keepSpaces(value: string): string {
  return value.replace(/ {2,}/g, (run) => NBSP.repeat(run.length - 1) + " ");
}

/** Remark pass: soft line breaks become `<br>` and repeated spaces survive HTML collapsing. */
export function remarkKeepWhitespace() {
  return (tree: MdastRoot) => {
    visit(tree, "text", (node: Text, index, parent: Parent | undefined) => {
      if (!parent || index === undefined) return;
      const lines = node.value.split(/\r?\n/);
      if (lines.length === 1) {
        node.value = keepSpaces(node.value);
        return;
      }
      const pieces: PhrasingContent[] = [];
      lines.forEach((line, offset) => {
        if (offset > 0) pieces.push({ type: "break" } satisfies Break);
        if (line !== "") pieces.push({ type: "text", value: keepSpaces(line) } satisfies Text);
      });
      parent.children.splice(index, 1, ...(pieces as never[]));
      return [SKIP, index + pieces.length];
    });
  };
}

/**
 * Rehype pass: for every blank line beyond the first between two top-level
 * blocks, add one empty line-height spacer. Runs after sanitization, so the
 * spacer class is trusted output.
 */
export function rehypeBlankLines() {
  return (tree: Root) => {
    const children = tree.children;
    let previous: Element | null = null;
    for (let index = 0; index < children.length; index += 1) {
      const node = children[index];
      if (node.type !== "element" || !node.position) continue;
      if (previous?.position) {
        const extra = node.position.start.line - previous.position.end.line - 2;
        if (extra > 0) {
          const spacers: Element[] = Array.from({ length: extra }, () => ({ type: "element", tagName: "div", properties: { className: ["marxen-blank-line"], ariaHidden: "true" }, children: [] }));
          children.splice(index, 0, ...spacers);
          index += extra;
        }
      }
      previous = node;
    }
  };
}
