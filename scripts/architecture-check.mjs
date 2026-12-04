/** Verify the five product layers, documentation on handwritten named operations, unused exports and copied code. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { API } from "typescript/unstable/sync";
import {
  SyntaxKind,
  getLeadingCommentRanges,
  isArrowFunction,
  isAsExpression,
  isCallExpression,
  isClassDeclaration,
  isConstructorDeclaration,
  isExportAssignment,
  isExportDeclaration,
  isFunctionDeclaration,
  isFunctionExpression,
  isFunctionTypeNode,
  isGetAccessorDeclaration,
  isIdentifier,
  isImportDeclaration,
  isImportTypeNode,
  isLiteralTypeNode,
  isMethodDeclaration,
  isMethodSignatureDeclaration,
  isNamedExports,
  isNamedImports,
  isNamespaceImport,
  isNewExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isPropertySignatureDeclaration,
  isSatisfiesExpression,
  isSetAccessorDeclaration,
  isSourceFile,
  isStringLiteral,
  isTypeAliasDeclaration,
  isVariableDeclaration,
  isVariableStatement,
} from "typescript/unstable/ast";

// Bound the native compiler's worker pool while respecting explicit caller settings.
process.env.GOMAXPROCS ??= "2";
process.env.GOMEMLIMIT ??= "512MiB";

export const LAYERS = ["domain", "application", "contracts", "infrastructure", "presentation"];
const ALLOWED = {
  contracts: new Set(["contracts"]),
  domain: new Set(["domain", "contracts"]),
  application: new Set(["application", "domain", "contracts"]),
  infrastructure: new Set(["infrastructure", "application", "domain", "contracts"]),
  presentation: new Set(["presentation", "application", "domain", "contracts"]),
};
const EFFECT_PACKAGES = /^(?:react(?:-dom)?|@tauri-apps\/|@codemirror\/|leaflet$|three$|(?:node:)?(?:fs|child_process|net|http|https|os|readline|process|worker_threads)(?:$|\/))/;
const RUST_EFFECTS = new Set(["tauri", "tauri_plugin_dialog", "reqwest", "keyring", "arboard", "clipboard_win", "windows_sys", "objc2_app_kit", "objc2_foundation"]);
// Reads that make a result depend on when or how often it runs; pure layers take these values as arguments.
const AMBIENT_READS = new Map([["Date", ["now"]], ["Math", ["random"]], ["performance", ["now"]], ["crypto", ["randomUUID", "getRandomValues"]]]);
const RUST_CLOCKS = new Set(["SystemTime", "Instant", "Utc", "Local"]);
const RUST_SHARED_STATE = /^(?:Atomic\w+|Mutex|RwLock|OnceLock|OnceCell|LazyLock|LazyCell|Cell|RefCell)$/;
const DOM_GLOBALS = new Set(["window", "document", "navigator", "localStorage", "sessionStorage", "fetch", "WebSocket", "XMLHttpRequest", "EventSource", "Worker", "ClipboardItem", "FileReader", "MutationObserver", "ResizeObserver", "getComputedStyle", "Document", "HTMLElement", "Element", "Node", "Range", "Selection", "DOMParser", "XMLSerializer", "KeyboardEvent", "MouseEvent"]);

/** Normalize paths so layer checks behave identically on Windows and POSIX hosts. */
function portable(path) {
  return path.split(sep).join("/").replaceAll("\\", "/");
}

/** Identify production layer ownership while leaving explicit composition and test roots outside it. */
export function layerOf(path) {
  const normalized = portable(path);
  const match = normalized.match(/^(?:src|src-tauri\/src)\/([^/]+)\//);
  return match && LAYERS.includes(match[1]) ? match[1] : null;
}

/** Exclude tests from dependency restrictions; their helpers still require documentation. */
function isTest(path) {
  return /(?:^|\/)(?:tests|test)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(portable(path));
}

/** Collect handwritten source files without traversing downloaded resources or build outputs. */
function sourceFiles(root, directory) {
  return readdirSync(resolve(root, directory), { withFileTypes: true }).flatMap(entry => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(root, path);
    return /\.(?:rs|[cm]?[jt]sx?)$/.test(path) ? [path] : [];
  });
}

/** Recognize generated IPC bindings by their explicit generator header, not their directory. */
function generated(source) {
  return /^\/\/ Generated from src-tauri\//.test(source);
}

/** Reject empty and placeholder documentation while allowing concise Japanese or English descriptions. */
function usefulDoc(text) {
  const content = text.replace(/\/\*\*?|\*\/|^\s*\*|^\s*\/\/\//gm, "").trim();
  return content.length > 3 && !/^(?:TODO|FIXME|TBD|undocumented)[.!\s]*$/i.test(content);
}

/** Return direct or declaration-level JSDoc for variable-bound functions and members. */
function jsdocFor(node, sourceFile) {
  const candidates = [node];
  if (isVariableDeclaration(node)) candidates.push(node.parent, node.parent.parent);
  for (const candidate of candidates) {
    const docs = candidate.jsDoc ?? [];
    if (docs.some(doc => usefulDoc(doc.getText(sourceFile)))) return true;
    const comments = getLeadingCommentRanges(sourceFile.text, candidate.getFullStart()) ?? [];
    if (comments.some(comment => {
      const text = sourceFile.text.slice(comment.pos, comment.end);
      return text.startsWith("/**") && usefulDoc(text);
    })) return true;
  }
  return false;
}

/** Detect functions held by a binding, including callbacks wrapped by React hooks or test factories. */
function functionInitializer(node) {
  if (!node) return false;
  if (isArrowFunction(node) || isFunctionExpression(node)) return true;
  if (isAsExpression(node) || isParenthesizedExpression(node) || isSatisfiesExpression(node)) return functionInitializer(node.expression);
  if (!isCallExpression(node)) return false;
  const callee = isPropertyAccessExpression(node.expression) ? node.expression.name.text : isIdentifier(node.expression) ? node.expression.text : "";
  return ["useCallback", "forwardRef", "memo", "fn"].includes(callee) && node.arguments.some(argument => isArrowFunction(argument) || isFunctionExpression(argument));
}

/** Find named implementations and callable declarations, excluding anonymous inline callbacks. */
function operationName(node, sourceFile) {
  if (isConstructorDeclaration(node)) return "constructor";
  if (isFunctionDeclaration(node)) return node.name?.text ?? "default function";
  if (isMethodDeclaration(node) || isMethodSignatureDeclaration(node) || isGetAccessorDeclaration(node) || isSetAccessorDeclaration(node)) return node.name.getText(sourceFile);
  if (isVariableDeclaration(node) && functionInitializer(node.initializer)) return node.name.getText(sourceFile);
  if ((isPropertyAssignment(node) || isPropertyDeclaration(node)) && functionInitializer(node.initializer)) return node.name.getText(sourceFile);
  if (isPropertySignatureDeclaration(node) && node.type && isFunctionTypeNode(node.type)) return node.name.getText(sourceFile);
  if (isTypeAliasDeclaration(node) && isFunctionTypeNode(node.type)) return node.name.text;
  return null;
}

/** Resolve one relative TypeScript import to its repository layer through the native project program. */
function importTarget(specifier, containingPath, root, project) {
  if (typeof specifier !== "string") return null;
  if (!specifier.startsWith(".") && !specifier.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(specifier)) return null;
  const base = resolve(dirname(resolve(root, containingPath)), specifier);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${base}.cts`, `${base}.d.ts`, join(base, "index.ts"), join(base, "index.tsx"), join(base, "index.d.ts")];
  for (const candidate of candidates) {
    let found = false;
    if (project?.program) {
      try {
        if (project.program.getSourceFile(candidate)) found = true;
      } catch {
        found = false;
      }
    }
    if (!found && existsSync(candidate)) found = true;
    if (found) return portable(relative(root, candidate));
  }
  return null;
}

/** Report a forbidden import at its original location rather than at an adapter facade. */
function checkEdge(path, line, layer, target, issues) {
  if (target && !ALLOWED[layer].has(target)) issues.push({ path, line, rule: "dependency", detail: `${layer} must not depend on ${target}` });
}

/** Name what one import or re-export reads from its module; "*" means it may read every export. */
function importedNames(node) {
  if (isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return [];
    const names = clause.name ? ["default"] : [];
    const bindings = clause.namedBindings;
    if (bindings && isNamespaceImport(bindings)) names.push("*");
    if (bindings && isNamedImports(bindings)) names.push(...bindings.elements.map(element => (element.propertyName ?? element.name).text));
    return names;
  }
  if (isExportDeclaration(node)) return node.exportClause && isNamedExports(node.exportClause) ? node.exportClause.elements.map(element => (element.propertyName ?? element.name).text) : ["*"];
  return ["*"];
}

/** List the names a module exports itself, with their lines, so unread ones can be reported. */
function exportedNames(sourceFile) {
  const names = [];
  for (const statement of sourceFile.statements) {
    const line = sourceFile.getLineAndCharacterOfPosition(statement.getStart(sourceFile)).line + 1;
    if (isExportAssignment(statement)) names.push({ name: "default", line });
    else if (isExportDeclaration(statement)) {
      if (statement.exportClause && isNamedExports(statement.exportClause)) names.push(...statement.exportClause.elements.map(element => ({ name: element.name.text, line })));
    } else if (statement.modifiers?.some(modifier => modifier.kind === SyntaxKind.ExportKeyword)) {
      if (statement.modifiers.some(modifier => modifier.kind === SyntaxKind.DefaultKeyword)) names.push({ name: "default", line });
      else if (isVariableStatement(statement)) names.push(...statement.declarationList.declarations.filter(declaration => isIdentifier(declaration.name)).map(declaration => ({ name: declaration.name.text, line })));
      else if (statement.name) names.push({ name: statement.name.text, line });
    }
  }
  return names;
}

/**
 * Describe why one node breaks the purity of domain rules or contract types, or return null.
 *
 * Pure layers take time, randomness and shared state as arguments; contracts also hold no behavior.
 * Shortcut: a module-level `const` holding a mutable Map is not caught; reviews cover it.
 */
function impurity(node, layer, sourceFile) {
  /** Whether a statement sits directly in the module body. */
  const topLevel = (statement) => statement.parent !== undefined && isSourceFile(statement.parent);
  if (isVariableStatement(node) && topLevel(node) && /^(?:let|var)\b/.test(node.declarationList.getText(sourceFile))) return `${layer} keeps module-level mutable state; pass it in or hold it in an outer layer`;
  if (isCallExpression(node) && isPropertyAccessExpression(node.expression) && isIdentifier(node.expression.expression)) {
    const reads = AMBIENT_READS.get(node.expression.expression.text);
    if (reads?.includes(node.expression.name.text)) return `${layer} reads ${node.expression.expression.text}.${node.expression.name.text}(); take the value as an argument`;
  }
  if (isNewExpression(node) && isIdentifier(node.expression) && node.expression.text === "Date" && !node.arguments?.length) return `${layer} reads the clock with new Date(); take the time as an argument`;
  if (layer === "contracts" && topLevel(node) && (isFunctionDeclaration(node) || isClassDeclaration(node) || (isVariableStatement(node) && node.declarationList.declarations.some(declaration => functionInitializer(declaration.initializer))))) return "contracts holds shared types and data only; put behavior in domain";
  return null;
}

/** Inspect one bound native source file while preserving docs, edges, and resolved global identity. */
function inspectBoundSource(path, source, root, checker, sourceFile, project) {
  const issues = [];
  const imports = [];
  let methods = 0;
  let documented = 0;
  const layer = !isTest(path) ? layerOf(path) : null;
  const inner = layer === "domain" || layer === "application" || layer === "contracts";
  const pure = layer === "domain" || layer === "contracts";
  /** Inspect one AST node while preserving declaration documentation and resolved global identity. */
  function visit(node) {
    const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
    const impure = pure && !generated(source) ? impurity(node, layer, sourceFile) : null;
    if (impure) issues.push({ path, line, rule: "purity", detail: impure });
    const name = operationName(node, sourceFile);
    if (name) {
      methods += 1;
      if (jsdocFor(node, sourceFile)) documented += 1;
      else issues.push({ path, line, rule: "documentation", detail: `JSDoc required: ${name}` });
    }
    let imported = null;
    if ((isImportDeclaration(node) || isExportDeclaration(node)) && node.moduleSpecifier && isStringLiteral(node.moduleSpecifier)) imported = node.moduleSpecifier.text;
    if (isImportTypeNode(node) && isLiteralTypeNode(node.argument) && isStringLiteral(node.argument.literal)) imported = node.argument.literal.text;
    if (isCallExpression(node) && (node.expression.kind === SyntaxKind.ImportKeyword || (isIdentifier(node.expression) && node.expression.text === "require")) && node.arguments[0] && isStringLiteral(node.arguments[0])) imported = node.arguments[0].text;
    if (imported) {
      const target = importTarget(imported, path, root, project);
      if (target) imports.push({ target, names: importedNames(node) });
    }
    if (layer && imported) {
      if (inner && EFFECT_PACKAGES.test(imported)) issues.push({ path, line, rule: "effect", detail: `${layer} imports platform/UI package ${imported}` });
      const target = importTarget(imported, path, root, project);
      checkEdge(path, line, layer, target && layerOf(target), issues);
      if (target?.startsWith("src/") && !layerOf(target) && !isTest(target) && !target.endsWith(".d.ts")) issues.push({ path, line, rule: "dependency", detail: `layer imports unclassified/composition module ${target}` });
    }
    if (inner && checker && isIdentifier(node) && DOM_GLOBALS.has(node.text)) {
      let symbol = null;
      try {
        symbol = checker.getSymbolAtLocation(node);
      } catch {
        symbol = null;
      }
      const declarations = symbol?.declarations ?? [];
      let isDom = false;
      for (const declaration of declarations) {
        let fileName = null;
        try {
          if (declaration && typeof declaration.resolve === "function") {
            const resolved = project ? declaration.resolve(project) : declaration.resolve();
            fileName = resolved?.getSourceFile?.()?.fileName ?? null;
          } else if (declaration && typeof declaration.getSourceFile === "function") {
            fileName = declaration.getSourceFile()?.fileName ?? null;
          }
        } catch {
          fileName = null;
        }
        if (fileName && /(?:^|[\\/])lib\.dom\.d\.ts$/.test(fileName)) {
          isDom = true;
          break;
        }
      }
      if (isDom) issues.push({ path, line, rule: "effect", detail: `${layer} accesses browser global ${node.text}` });
    }
    node.forEachChild(visit);
  }
  if (generated(source)) return { methods, documented, issues, imports, exports: [] };
  visit(sourceFile);
  return { methods, documented, issues, imports, exports: layer ? exportedNames(sourceFile) : [] };
}

/** Inspect TypeScript declarations, import/export edges, and references to actual browser globals. */
export function inspectTypeScript(path, source, options = {}) {
  const { root = process.cwd(), checker = null, sourceFile: existing = null, project = null } = options;
  if (generated(source)) return { methods: 0, documented: 0, issues: [], imports: [], exports: [] };
  if (existing) return inspectBoundSource(path, source, root, checker, existing, project);
  const absolute = resolve(root, path);
  if (existsSync(absolute)) {
    const api = new API({});
    try {
      const snapshot = api.updateSnapshot({ openFiles: [absolute] });
      const ownedProject = snapshot.getDefaultProjectForFile(absolute);
      const ownedSource = ownedProject.program.getSourceFile(absolute);
      return inspectBoundSource(path, source, root, ownedProject.checker, ownedSource, ownedProject);
    } finally {
      api.close();
    }
  }
  const temporaryRoot = mkdtempSync(join(tmpdir(), "marxen-architecture-"));
  try {
    const staged = join(temporaryRoot, path);
    mkdirSync(dirname(staged), { recursive: true });
    writeFileSync(staged, source);
    const api = new API({});
    try {
      const snapshot = api.updateSnapshot({ openFiles: [staged] });
      const ownedProject = snapshot.getDefaultProjectForFile(staged);
      const ownedSource = ownedProject.program.getSourceFile(staged);
      return inspectBoundSource(path, source, temporaryRoot, ownedProject.checker, ownedSource, ownedProject);
    } finally {
      api.close();
    }
  } finally {
    if (resolve(temporaryRoot).startsWith(resolve(tmpdir()) + sep) && basename(temporaryRoot).startsWith("marxen-architecture-")) rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

/** Tokenize Rust code while retaining outer documentation and skipping nested comments and strings. */
export function rustTokens(source) {
  const tokens = [];
  let offset = 0;
  let line = 1;
  /** Consume a source span and maintain accurate diagnostic line numbers. */
  function advance(end) {
    line += source.slice(offset, end).split("\n").length - 1;
    offset = end;
  }
  while (offset < source.length) {
    const rest = source.slice(offset);
    if (/^\s/.test(rest)) { advance(offset + 1); continue; }
    if (rest.startsWith("//")) {
      const end = source.indexOf("\n", offset);
      const text = source.slice(offset, end < 0 ? source.length : end);
      if (text.startsWith("///") && !text.startsWith("////")) tokens.push({ value: text, kind: "doc", line, offset });
      advance(end < 0 ? source.length : end);
      continue;
    }
    if (rest.startsWith("/*")) {
      let depth = 1;
      let end = offset + 2;
      while (end < source.length && depth) {
        if (source.startsWith("/*", end)) { depth += 1; end += 2; }
        else if (source.startsWith("*/", end)) { depth -= 1; end += 2; }
        else end += 1;
      }
      if (rest.startsWith("/**") && !rest.startsWith("/***")) tokens.push({ value: source.slice(offset, end), kind: "doc", line, offset });
      advance(end);
      continue;
    }
    const raw = rest.match(/^(?:b|c)?r(#{0,255})"/);
    if (raw) {
      const close = source.indexOf(`"${raw[1]}`, offset + raw[0].length);
      advance(close < 0 ? source.length : close + raw[1].length + 1);
      continue;
    }
    if (rest[0] === '"') {
      let end = offset + 1;
      while (end < source.length) {
        if (source[end] === "\\") end += 2;
        else if (source[end++] === '"') break;
      }
      advance(end);
      continue;
    }
    const character = rest.match(/^'(?:\\(?:x[\da-fA-F]{2}|u\{[\da-fA-F_]+\}|.)|[^'\\\r\n])'/u);
    if (character) { advance(offset + character[0].length); continue; }
    const identifier = rest.match(/^(?:r#)?(?:_|\p{XID_Start})(?:_|\p{XID_Continue})*/u);
    const value = identifier?.[0] ?? (rest.startsWith("::") ? "::" : rest[0]);
    tokens.push({ value, kind: identifier ? "identifier" : "symbol", line, offset });
    advance(offset + value.length);
  }
  return tokens;
}

/** Expand grouped Rust use trees so braces and aliases cannot conceal forbidden edges. */
function rustUsePaths(tokens, start) {
  const paths = [];
  let index = start;
  /** Expand one use tree with its inherited namespace prefix. */
  function tree(prefix) {
    const path = [...prefix];
    while (index < tokens.length) {
      const token = tokens[index++].value;
      if (token === "{") {
        while (index < tokens.length && tokens[index].value !== "}") {
          tree(path);
          if (tokens[index]?.value === ",") index += 1;
          else if (tokens[index]?.value !== "}") break;
        }
        if (tokens[index]?.value === "}") index += 1;
        return;
      }
      if (token === "::") continue;
      path.push(token);
      if (tokens[index]?.value === "::") { index += 1; continue; }
      paths.push(path);
      if (tokens[index]?.value === "as") index += 2;
      return;
    }
  }
  tree([]);
  return paths;
}

/** Resolve crate/self/super-qualified Rust namespaces against the current source module. */
function rustNamespace(path, parts) {
  const module = portable(path).replace(/^src-tauri\/src\//, "").replace(/\.rs$/, "").split("/");
  if (module.at(-1) === "mod") module.pop();
  if (parts[0] === "crate") return parts.slice(1);
  if (parts[0] === "self") return [...module, ...parts.slice(1)];
  if (parts[0] === "super") {
    let index = 0;
    while (parts[index] === "super") { module.pop(); index += 1; }
    return [...module, ...parts.slice(index)];
  }
  return null;
}

/** Locate outer Rustdoc adjacent to a function, including intervening attributes and visibility. */
function rustDocumentation(tokens, index) {
  const docs = [];
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const token = tokens[cursor];
    if ([";", "{", "}"].includes(token.value)) break;
    if (token.kind === "doc") docs.unshift(token.value);
  }
  return usefulDoc(docs.join("\n"));
}

/** Mark explicit Rust test-only item bodies; documentation still applies inside these fixtures. */
function rustTestMask(tokens) {
  const mask = new Set();
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== "#" || tokens[index + 1]?.value !== "[") continue;
    let end = index + 2;
    let brackets = 1;
    while (end < tokens.length && brackets) {
      if (tokens[end].value === "[") brackets += 1;
      if (tokens[end].value === "]") brackets -= 1;
      end += 1;
    }
    const attribute = tokens.slice(index + 2, end - 1).map(token => token.value).join("");
    const testOnly = attribute === "test" || attribute.endsWith("::test") || attribute === "cfg(test)" || (/^cfg\(all\(/.test(attribute) && /(?:[(,])test(?:[),])/.test(attribute) && !attribute.includes("not("));
    if (!testOnly) continue;
    let body = end;
    while (body < tokens.length && !["{", ";"].includes(tokens[body].value)) body += 1;
    let finish = body + 1;
    if (tokens[body]?.value === "{") {
      let braces = 1;
      while (finish < tokens.length && braces) {
        if (tokens[finish].value === "{") braces += 1;
        if (tokens[finish].value === "}") braces -= 1;
        finish += 1;
      }
    }
    for (let cursor = end; cursor < finish; cursor += 1) mask.add(cursor);
  }
  return mask;
}

/** Check Rust named functions, qualified dependencies, and effectful standard/external modules. */
export function inspectRust(path, source) {
  const tokens = rustTokens(source);
  const testTokens = rustTestMask(tokens);
  const issues = [];
  const layer = !isTest(path) ? layerOf(path) : null;
  let methods = 0;
  let documented = 0;
  const seen = new Set();
  /** Classify one Rust namespace and avoid duplicate diagnostics from an expanded use tree. */
  function dependency(parts, token) {
    if (!layer) return;
    const key = `${token.line}:${parts.join("::")}`;
    if (seen.has(key)) return;
    seen.add(key);
    const target = rustNamespace(path, parts);
    if (target) {
      checkEdge(path, token.line, layer, LAYERS.includes(target[0]) ? target[0] : null, issues);
      if (!LAYERS.includes(target[0])) issues.push({ path, line: token.line, rule: "dependency", detail: `layer references unclassified/composition namespace ${parts.join("::")}` });
    }
    if (["domain", "contracts"].includes(layer) && (parts[0] === "rand" || parts.some((part, at) => part === "now" && RUST_CLOCKS.has(parts[at - 1])))) issues.push({ path, line: token.line, rule: "purity", detail: `${layer} reads ${parts.join("::")}; take the value as an argument` });
    if (["domain", "application", "contracts"].includes(layer) && (RUST_EFFECTS.has(parts[0]) || (parts[0] === "std" && ["fs", "io", "net", "process", "env"].includes(parts[1])) || (parts[0] === "tokio" && ["fs", "net", "process"].includes(parts[1])))) issues.push({ path, line: token.line, rule: "effect", detail: `${layer} accesses platform module ${parts.join("::")}` });
  }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === "doc") continue;
    if (token.value === "fn" && tokens[index + 1]?.kind === "identifier") {
      methods += 1;
      if (rustDocumentation(tokens, index)) documented += 1;
      else issues.push({ path, line: token.line, rule: "documentation", detail: `Rustdoc required: ${tokens[index + 1].value}` });
    }
    if (token.value === "static" && ["domain", "contracts"].includes(layer) && !testTokens.has(index)) {
      let cursor = index + 1;
      while (tokens[cursor] && !["=", ";"].includes(tokens[cursor].value) && !RUST_SHARED_STATE.test(tokens[cursor].value)) cursor += 1;
      if (tokens[index + 1]?.value === "mut" || RUST_SHARED_STATE.test(tokens[cursor]?.value ?? "")) issues.push({ path, line: token.line, rule: "purity", detail: `${layer} keeps process-wide mutable state in a static; hold it in an outer layer` });
    }
    if (token.value === "use" && !testTokens.has(index)) {
      for (const parts of rustUsePaths(tokens, index + 1)) dependency(parts, token);
    }
    if (!testTokens.has(index) && tokens[index + 1]?.value === "::" && tokens[index - 1]?.value !== "::") {
      const parts = [token.value];
      let cursor = index + 1;
      while (tokens[cursor]?.value === "::" && tokens[cursor + 1]?.kind === "identifier") {
        parts.push(tokens[cursor + 1].value);
        cursor += 2;
      }
      if (parts.length > 1 && !["{", "*"].includes(tokens[cursor]?.value)) dependency(parts, token);
    }
  }
  return { methods, documented, issues };
}

const CLONE_TOKENS = 40;
const KEYWORDS = new Set("as async await break case catch class const continue crate default do else enum export extends false fn for from function if impl import in instanceof interface let loop match mod move mut new null of pub return self Self static struct super switch this throw trait true try type typeof undefined use var void where while yield Some None Ok Err".split(" "));

/** Whether the identifier at `index` names a key or field (`name:` or optional `name?:`), which a copy keeps. */
function isKey(tokens, index) {
  return tokens[index + 1]?.value === ":" || (tokens[index + 1]?.value === "?" && tokens[index + 2]?.value === ":");
}

/** Reduce code to its shape: local names become "$", while keywords, members, keys, type names and literals stay. */
export function codeShape(path, source) {
  let raw;
  if (extname(path) === ".rs") {
    const tokens = rustTokens(source);
    const tests = rustTestMask(tokens);
    raw = [];
    for (let index = 0; index < tokens.length; index += 1) {
      if (tokens[index].value === "use") while (index < tokens.length && tokens[index].value !== ";") index += 1;
      else if (tokens[index].kind !== "doc" && !tests.has(index)) raw.push(tokens[index]);
    }
  } else {
    // Imports only list names, so blank them while keeping line numbers.
    const text = source.replace(/^import\b[^;]*;/gm, match => match.replace(/[^\n]/g, " "));
    raw = [];
    let line = 1;
    for (const match of text.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|[A-Za-z_$][\w$]*|\d[\w.]*|\n|\S/g)) {
      const value = match[0];
      if (value === "\n") { line += 1; continue; }
      if (!value.startsWith("//") && !value.startsWith("/*")) raw.push({ value, kind: /^[A-Za-z_$]/.test(value) ? "identifier" : "symbol", line });
      line += value.split("\n").length - 1;
    }
  }
  return raw.map((token, index) => ({
    line: token.line,
    value: token.kind === "identifier" && !KEYWORDS.has(token.value) && !/^[A-Z]/.test(token.value) && raw[index - 1]?.value !== "." && !isKey(raw, index) ? "$" : token.value,
  }));
}

/** Find code of one shape copied between two production files, reporting each file pair once. */
export function duplicatePairs(files, size = CLONE_TOKENS) {
  const first = new Map();
  const pairs = new Map();
  for (const { path, source } of files) {
    const shape = codeShape(path, source);
    for (let index = 0; index + size <= shape.length; index += 1) {
      // Copies start at statements, so only windows after a statement boundary are compared.
      if (index && ![";", "{", "}"].includes(shape[index - 1].value)) continue;
      const key = shape.slice(index, index + size).map(token => token.value).join(" ");
      const seen = first.get(key);
      if (!seen) first.set(key, { path, line: shape[index].line });
      else if (seen.path !== path) {
        const pair = [seen.path, path].sort().join(" <-> ");
        if (!pairs.has(pair)) pairs.set(pair, { pair, path, line: shape[index].line, other: `${seen.path}:${seen.line}` });
      }
    }
  }
  return [...pairs.values()];
}

/** Report exported names that no module imports: unused code, or an export that should be file-private. */
export function unusedExports(results) {
  const read = new Map();
  for (const { imports } of results) for (const { target, names } of imports) {
    if (!read.has(target)) read.set(target, new Set());
    for (const name of names) read.get(target).add(name);
  }
  return results.flatMap(({ path, exports }) => {
    const names = read.get(path);
    if (names?.has("*")) return [];
    return exports.filter(({ name }) => !names?.has(name)).map(({ name, line }) => ({ path, line, rule: "unused-export", detail: `nothing imports ${name}; delete it or drop export` }));
  });
}

const BASELINE = "scripts/architecture-baseline.json";

/** Fail on new copies, and on baseline pairs that are already shared, so the baseline can only shrink. */
export function duplicationIssues(root, production) {
  const known = new Set(existsSync(resolve(root, BASELINE)) ? JSON.parse(readFileSync(resolve(root, BASELINE), "utf8")).duplicates : []);
  const found = duplicatePairs(production);
  const current = new Set(found.map(({ pair }) => pair));
  return [
    ...found.filter(({ pair }) => !known.has(pair)).map(({ path, line, other }) => ({ path, line, rule: "duplication", detail: `same code as ${other}; share one implementation` })),
    ...[...known].filter(pair => !current.has(pair)).map(pair => ({ path: BASELINE, line: 1, rule: "duplication", detail: `${pair} is no longer duplicated; remove it from the baseline` })),
  ];
}

/** Require every production implementation to live in a layer or the small explicit composition root. */
function placement(path) {
  if (isTest(path) || layerOf(path)) return null;
  if (path.startsWith("src/") && !["src/App.tsx", "src/main.tsx", "src/composition.ts", "src/composition.tsx"].includes(path) && !path.startsWith("src/composition/") && !path.endsWith(".d.ts")) return "production TypeScript must belong to one of the five layers";
  if (path.startsWith("src-tauri/src/") && !["src-tauri/src/lib.rs", "src-tauri/src/main.rs"].includes(path) && !path.startsWith("src-tauri/src/bin/")) return "production Rust must belong to one of the five layers";
  return null;
}

/** Audit real repository source using native TypeScript snapshots and Rust lexical inspection. */
export function auditRepository(root) {
  const files = ["src", "src-tauri/src", "src-tauri/tests", "scripts", "tests"].flatMap(directory => sourceFiles(root, directory));
  files.push("src-tauri/build.rs");
  files.push(...readdirSync(root).filter(name => /^(?:vite(?:\.live)?|vitest|playwright(?:\.live)?)\.config\.ts$/.test(name)));
  const api = new API({});
  try {
    const tsconfigPath = resolve(root, "tsconfig.json");
    const typescriptPaths = files.filter(path => /\.[jt]sx?$/.test(path));
    const absoluteTargets = typescriptPaths.map(path => resolve(root, path));
    const snapshot = api.updateSnapshot({ openProjects: [tsconfigPath], openFiles: absoluteTargets });
    const mainProject = snapshot.getProject(tsconfigPath) ?? snapshot.getProjects()[0];
    const issues = [];
    const modules = [];
    const production = [];
    let methods = 0;
    let documented = 0;
    for (const path of files.sort()) {
      const source = readFileSync(resolve(root, path), "utf8");
      const location = placement(path);
      if (location) issues.push({ path, line: 1, rule: "placement", detail: location });
      if (layerOf(path) && !isTest(path) && !generated(source)) production.push({ path, source });
      if (extname(path) === ".rs") {
        const result = inspectRust(path, source);
        methods += result.methods;
        documented += result.documented;
        issues.push(...result.issues);
        continue;
      }
      const absolute = resolve(root, path);
      const owner = absoluteTargets.includes(absolute) ? (snapshot.getDefaultProjectForFile(absolute) ?? mainProject) : mainProject;
      const sourceFile = owner?.program.getSourceFile(absolute);
      const checker = owner?.checker ?? null;
      const result = inspectTypeScript(path, source, { root, checker, sourceFile: sourceFile ?? undefined, project: owner ?? undefined });
      methods += result.methods;
      documented += result.documented;
      issues.push(...result.issues);
      modules.push({ path, imports: result.imports, exports: result.exports });
    }
    issues.push(...unusedExports(modules));
    issues.push(...duplicationIssues(root, production));
    for (const base of ["src", "src-tauri/src"]) {
      const directories = new Set(readdirSync(resolve(root, base), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name));
      for (const layer of LAYERS) if (!directories.has(layer)) issues.push({ path: base, line: 1, rule: "placement", detail: `missing layer directory ${layer}` });
    }
    return { files: files.length, methods, documented, issues };
  } finally {
    api.close();
  }
}

/** Print bounded diagnostics and return a failing exit code when any architecture rule is broken. */
function main() {
  const rootIndex = process.argv.indexOf("--root");
  if (rootIndex >= 0 && (!process.argv[rootIndex + 1] || process.argv[rootIndex + 1].startsWith("--"))) throw new Error("--root requires a checkout path");
  const root = rootIndex >= 0 ? resolve(process.argv[rootIndex + 1]) : resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const result = auditRepository(root);
  if (process.argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`Architecture: ${result.files} files, ${result.documented}/${result.methods} named operations documented, ${result.issues.length} violations`);
    for (const issue of result.issues.slice(0, 60)) console.error(`${issue.path}:${issue.line} [${issue.rule}] ${issue.detail}`);
    if (result.issues.length > 60) console.error(`${result.issues.length - 60} further diagnostics; use --json for the full result.`);
  }
  if (result.issues.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
