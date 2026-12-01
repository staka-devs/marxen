// LaTeX `\( … \)` and `\[ … \]` delimiters for the Markdown math parser (domain).
//
// remark-math only knows `$` and `$$`. The rewrite keeps every UTF-16
// offset and line: `\[` and `\]` become `$$`, `\(` becomes ` $` and `\)`
// becomes `$ `. Code fences and inline code are left alone, and a lone
// `\[` inside prose stays a Markdown-escaped bracket.

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/** Rewrite one non-code stretch of a line. */
function rewriteProse(text: string): string {
  // A line that is only `\[`, only `\]`, or `\[ … \]` is display math.
  const display = /^(\s*)\\\[(.*)\\\](\s*)$/.exec(text);
  if (display) return `${display[1]}$$${display[2]}$$${display[3]}`;
  const lone = /^(\s*)\\[[\]](\s*)$/.exec(text);
  if (lone) return `${lone[1]}$$${lone[2]}`;
  return text.replace(/\\\(((?:(?!\\\)).)+?)\\\)/g, (_match, body: string) => ` $${body}$ `);
}

/** Rewrite a line outside fences, skipping inline code spans. */
function rewriteLine(line: string): string {
  return line.split(/(`+[^`]*`+)/).map((part, index) => (index % 2 === 1 ? part : rewriteProse(part))).join("");
}

/** Same-length source where LaTeX delimiters read as Markdown math. */
export function normalizeMathDelimiters(source: string): string {
  if (!source.includes("\\(") && !source.includes("\\[")) return source;
  let fence: string | null = null;
  return source.split("\n").map((line) => {
    const marker = FENCE.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      return line;
    }
    if (marker) {
      fence = marker;
      return line;
    }
    return rewriteLine(line);
  }).join("\n");
}
