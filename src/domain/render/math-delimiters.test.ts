import { describe, expect, it } from "vitest";
import { normalizeMathDelimiters } from "./math-delimiters";

describe("normalizeMathDelimiters", () => {
  it("turns LaTeX delimiters into Markdown math without moving offsets", () => {
    const source = ["式 \\(a+b\\) と", "\\[", "x^2", "\\]", "\\[ y \\]", "注 \\[1\\] は角括弧"].join("\n");
    const result = normalizeMathDelimiters(source);
    expect(result.length).toBe(source.length);
    expect(result.split("\n")).toEqual(["式  $a+b$  と", "$$", "x^2", "$$", "$$ y $$", "注 \\[1\\] は角括弧"]);
  });

  it("leaves code fences and inline code untouched", () => {
    const source = ["```", "\\(not\\)", "```", "`\\(code\\)` \\(m\\)"].join("\n");
    expect(normalizeMathDelimiters(source).split("\n")).toEqual(["```", "\\(not\\)", "```", "`\\(code\\)`  $m$ "]);
  });
});
