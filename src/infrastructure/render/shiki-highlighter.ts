// Local Shiki highlighting (Issue #6, ADR-0109, ADR-0175). Themes and
// languages ship in the bundle; nothing is fetched from a CDN. Dual
// light/dark variables are emitted so `styles.css` can follow the app theme
// via `[data-theme]`.

import type { CodeHighlighter } from "../../domain/render/types";
import { createHighlighterCore, type HighlighterCore, type LanguageInput } from "shiki/core";
import { createOnigurumaEngine } from "shiki/engine/oniguruma";

// Common languages, each in its own lazy chunk loaded the first time a
// document uses it. Special fenced blocks (mermaid / geojson / topojson /
// stl / math) never reach Shiki. Anything else falls back to plain text.
const LANGUAGES = new Map<string, () => Promise<{ default: LanguageInput }>>([
  ["bash", () => import("shiki/langs/bash.mjs")],
  ["bat", () => import("shiki/langs/bat.mjs")],
  ["c", () => import("shiki/langs/c.mjs")],
  ["cpp", () => import("shiki/langs/cpp.mjs")],
  ["csharp", () => import("shiki/langs/csharp.mjs")],
  ["css", () => import("shiki/langs/css.mjs")],
  ["csv", () => import("shiki/langs/csv.mjs")],
  ["dart", () => import("shiki/langs/dart.mjs")],
  ["diff", () => import("shiki/langs/diff.mjs")],
  ["dockerfile", () => import("shiki/langs/dockerfile.mjs")],
  ["dotenv", () => import("shiki/langs/dotenv.mjs")],
  ["elixir", () => import("shiki/langs/elixir.mjs")],
  ["fsharp", () => import("shiki/langs/fsharp.mjs")],
  ["go", () => import("shiki/langs/go.mjs")],
  ["graphql", () => import("shiki/langs/graphql.mjs")],
  ["haskell", () => import("shiki/langs/haskell.mjs")],
  ["html", () => import("shiki/langs/html.mjs")],
  ["http", () => import("shiki/langs/http.mjs")],
  ["ini", () => import("shiki/langs/ini.mjs")],
  ["java", () => import("shiki/langs/java.mjs")],
  ["javascript", () => import("shiki/langs/javascript.mjs")],
  ["json", () => import("shiki/langs/json.mjs")],
  ["jsonc", () => import("shiki/langs/jsonc.mjs")],
  ["jsx", () => import("shiki/langs/jsx.mjs")],
  ["kotlin", () => import("shiki/langs/kotlin.mjs")],
  ["latex", () => import("shiki/langs/latex.mjs")],
  ["lua", () => import("shiki/langs/lua.mjs")],
  ["make", () => import("shiki/langs/make.mjs")],
  ["markdown", () => import("shiki/langs/markdown.mjs")],
  ["nginx", () => import("shiki/langs/nginx.mjs")],
  ["objective-c", () => import("shiki/langs/objective-c.mjs")],
  ["perl", () => import("shiki/langs/perl.mjs")],
  ["php", () => import("shiki/langs/php.mjs")],
  ["powershell", () => import("shiki/langs/powershell.mjs")],
  ["proto", () => import("shiki/langs/proto.mjs")],
  ["python", () => import("shiki/langs/python.mjs")],
  ["r", () => import("shiki/langs/r.mjs")],
  ["regex", () => import("shiki/langs/regex.mjs")],
  ["ruby", () => import("shiki/langs/ruby.mjs")],
  ["rust", () => import("shiki/langs/rust.mjs")],
  ["scala", () => import("shiki/langs/scala.mjs")],
  ["scss", () => import("shiki/langs/scss.mjs")],
  ["sql", () => import("shiki/langs/sql.mjs")],
  ["svelte", () => import("shiki/langs/svelte.mjs")],
  ["swift", () => import("shiki/langs/swift.mjs")],
  ["toml", () => import("shiki/langs/toml.mjs")],
  ["tsx", () => import("shiki/langs/tsx.mjs")],
  ["typescript", () => import("shiki/langs/typescript.mjs")],
  ["vim", () => import("shiki/langs/vim.mjs")],
  ["vue", () => import("shiki/langs/vue.mjs")],
  ["xml", () => import("shiki/langs/xml.mjs")],
  ["yaml", () => import("shiki/langs/yaml.mjs")],
  ["zig", () => import("shiki/langs/zig.mjs")],
]);

/** Fence names people write for the languages above. */
const ALIASES: Record<string, string> = {
  sh: "bash", shell: "bash", zsh: "bash", shellscript: "bash", console: "bash",
  cmd: "bat", batch: "bat", "c++": "cpp", hpp: "cpp", cc: "cpp", h: "c", cs: "csharp", "c#": "csharp",
  docker: "dockerfile", env: "dotenv", ex: "elixir", exs: "elixir", "f#": "fsharp", golang: "go", gql: "graphql",
  hs: "haskell", htm: "html", conf: "ini", js: "javascript", mjs: "javascript", cjs: "javascript", kt: "kotlin", kts: "kotlin",
  tex: "latex", makefile: "make", md: "markdown", objc: "objective-c", pl: "perl", ps1: "powershell", ps: "powershell", pwsh: "powershell",
  protobuf: "proto", py: "python", rb: "ruby", rs: "rust", ts: "typescript", mts: "typescript", cts: "typescript",
  vimscript: "vim", viml: "vim", svg: "xml", yml: "yaml",
};

/** Bundled language id for a fence name, or null when it has none. */
function shikiLanguage(name: string): string | null {
  const normalized = name.trim().toLowerCase();
  const id = ALIASES[normalized] ?? normalized;
  return LANGUAGES.has(id) ? id : null;
}

let cached: Promise<HighlighterCore> | null = null;

/**
 * Get the cached Shiki highlighter with both themes and no languages yet.
 *
 * Resets the cache on failure so the next call retries instead of hanging.
 */
function highlighter(): Promise<HighlighterCore> {
  if (!cached) {
    cached = createHighlighterCore({
      themes: [import("shiki/themes/github-light.mjs"), import("shiki/themes/github-dark.mjs")],
      langs: [],
      engine: createOnigurumaEngine(import("shiki/wasm")),
    }).catch((cause) => {
      cached = null;
      throw cause;
    });
  }
  return cached;
}

/**
 * Highlight `code` as `lang`. Returns the Shiki `<pre>` HTML, or null when
 * the language is unknown or highlighting fails (caller shows plain text).
 */
async function highlightCode(code: string, lang: string): Promise<string | null> {
  const plain = ["text", "plaintext", "txt"].includes(lang.trim().toLowerCase());
  const id = plain ? "text" : shikiLanguage(lang);
  if (!id) return null;
  try {
    const hl = await highlighter();
    if (!plain && !hl.getLoadedLanguages().includes(id)) await hl.loadLanguage((await LANGUAGES.get(id)!()).default);
    return hl.codeToHtml(code, { lang: id, themes: { light: "github-light", dark: "github-dark" }, defaultColor: false });
  } catch {
    return null;
  }
}

/** Bundled Shiki engine behind the render pipeline's highlighter interface. */
export const shikiHighlighter: CodeHighlighter = { highlight: highlightCode };
