// Formula columns of database views (domain).
//
// A small, safe expression language in the spirit of Notion formulas. Nothing
// is evaluated with `eval`; the parser builds a tree and the evaluator walks it.
//
//   prop("Price") * prop("Count")
//   if(prop("Done"), "✓", dateBetween(prop("Due"), today(), "days") + " days left")
//
// Values are numbers, text and booleans; dates are `YYYY-MM-DD[ HH:MM]` text.
// Operators: + (adds numbers, joins text) - * / % == != > < >= <= && || ! and
// parentheses; `and`, `or`, `not` and a single `=` work as well.

/** One formula value. */
export type FormulaValue = number | string | boolean;

/** Reads a property of the current row as a typed value; undefined for an unknown name. */
type PropertyReader = (name: string) => FormulaValue | undefined;

/** A parsed formula that can run against any row, or the reason it cannot be parsed. */
type CompiledFormula =
  | {
      ok: true;
      /** Evaluate for one row. */
      run: (read: PropertyReader, now: Date) => FormulaValue;
    }
  | { ok: false; message: string };

type Token = { kind: "number"; value: number } | { kind: "string"; value: string } | { kind: "name"; value: string } | { kind: "op"; value: string };

type Tree =
  | { kind: "value"; value: FormulaValue }
  | { kind: "call"; name: string; args: Tree[] }
  | { kind: "unary"; op: string; operand: Tree }
  | { kind: "binary"; op: string; left: Tree; right: Tree };

/** A formula that cannot be read or run; its message is shown to the user. */
class FormulaError extends Error {}

const OPERATORS = ["==", "!=", ">=", "<=", "&&", "||", ">", "<", "+", "-", "*", "/", "%", "!", "(", ")", ",", "="];

/** Split a formula into numbers, quoted text, names and operators. */
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < source.length) {
    const rest = source.slice(at);
    const space = /^\s+/.exec(rest);
    if (space) { at += space[0].length; continue; }
    const number = /^\d+(?:\.\d+)?/.exec(rest);
    if (number) { tokens.push({ kind: "number", value: Number(number[0]) }); at += number[0].length; continue; }
    if (rest[0] === '"' || rest[0] === "'" || rest[0] === "“") {
      const close = rest[0] === "“" ? "”" : rest[0];
      let text = "";
      let index = 1;
      while (index < rest.length && rest[index] !== close) {
        if (rest[index] === "\\" && index + 1 < rest.length) index += 1;
        text += rest[index];
        index += 1;
      }
      if (index >= rest.length) throw new FormulaError("closing quote missing");
      tokens.push({ kind: "string", value: text });
      at += index + 1;
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (name) { tokens.push({ kind: "name", value: name[0] }); at += name[0].length; continue; }
    const op = OPERATORS.find((candidate) => rest.startsWith(candidate));
    if (!op) throw new FormulaError(`unexpected "${rest[0]}"`);
    tokens.push({ kind: "op", value: op });
    at += op.length;
  }
  return tokens;
}

const WORD_OPERATORS: Record<string, string> = { and: "&&", or: "||", not: "!" };
const LEVELS: string[][] = [["||"], ["&&"], ["==", "!=", "="], [">", "<", ">=", "<="], ["+", "-"], ["*", "/", "%"]];

/** Parse tokens into a tree with the usual operator precedence. */
function parse(tokens: Token[]): Tree {
  let at = 0;
  /** The operator at the cursor, with word operators read as symbols. */
  const peekOp = (): string | null => {
    const token = tokens[at];
    if (token?.kind === "op") return token.value;
    if (token?.kind === "name" && WORD_OPERATORS[token.value.toLowerCase()]) return WORD_OPERATORS[token.value.toLowerCase()];
    return null;
  };
  /** Consume the expected operator or fail. */
  const expect = (op: string) => {
    if (peekOp() !== op) throw new FormulaError(`"${op}" expected`);
    at += 1;
  };
  /** Parse one precedence level, left to right. */
  const level = (index: number): Tree => {
    if (index === LEVELS.length) return unary();
    let left = level(index + 1);
    for (let op = peekOp(); op && LEVELS[index].includes(op); op = peekOp()) {
      at += 1;
      left = { kind: "binary", op: op === "=" ? "==" : op, left, right: level(index + 1) };
    }
    return left;
  };
  /** Parse a prefix `-` or `!`, then a primary. */
  const unary = (): Tree => {
    const op = peekOp();
    if (op === "-" || op === "!") {
      at += 1;
      return { kind: "unary", op, operand: unary() };
    }
    return primary();
  };
  /** Parse a literal, a call or a parenthesized expression. */
  const primary = (): Tree => {
    const token = tokens[at];
    if (!token) throw new FormulaError("formula ends too early");
    at += 1;
    if (token.kind === "number" || token.kind === "string") return { kind: "value", value: token.value };
    if (token.kind === "op") {
      if (token.value !== "(") throw new FormulaError(`unexpected "${token.value}"`);
      const inner = level(0);
      expect(")");
      return inner;
    }
    const name = token.value.toLowerCase();
    if (name === "true" || name === "false") return { kind: "value", value: name === "true" };
    if (peekOp() !== "(") throw new FormulaError(`unknown name "${token.value}"`);
    at += 1;
    const args: Tree[] = [];
    if (peekOp() !== ")") {
      args.push(level(0));
      while (peekOp() === ",") { at += 1; args.push(level(0)); }
    }
    expect(")");
    // `prop` and `if` are evaluated specially: one reads the row, the other runs one branch only.
    if (!FUNCTIONS[name] && name !== "prop" && name !== "if") throw new FormulaError(`unknown function "${token.value}"`);
    return { kind: "call", name, args };
  };
  const tree = level(0);
  if (at < tokens.length) throw new FormulaError("extra text after the formula");
  return tree;
}

/** Number value of anything: text is parsed, true is 1. */
function toNumber(value: FormulaValue): number {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  const number = Number(value.trim());
  if (value.trim() === "" || !Number.isFinite(number)) throw new FormulaError(`"${value}" is not a number`);
  return number;
}

/** Truth of a value: non-zero numbers and non-empty text are true. */
function truthy(value: FormulaValue): boolean {
  return typeof value === "string" ? value !== "" : Boolean(value);
}

/** Text of a value as a cell shows it. */
function formulaText(value: FormulaValue): string {
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(10)));
  return String(value);
}

/** Two-digit zero padding. */
const pad = (value: number) => String(value).padStart(2, "0");

/** `YYYY-MM-DD` of a local date. */
function day(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local date from `YYYY-MM-DD[ HH:MM]` text. */
function toDate(value: FormulaValue): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(String(value));
  if (!match) throw new FormulaError(`"${formulaText(value)}" is not a date`);
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4] ?? 0), Number(match[5] ?? 0));
}

const UNITS: Record<string, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 };

/** Functions callable from formulas; each gets evaluated arguments. */
const FUNCTIONS: Record<string, (args: FormulaValue[], now: Date) => FormulaValue> = {
  /** Join every argument as text. */
  concat: (args) => args.map(formulaText).join(""),
  /** Number of characters in the text. */
  length: ([value = ""]) => formulaText(value).length,
  /** Text in lower case. */
  lower: ([value = ""]) => formulaText(value).toLowerCase(),
  /** Text in upper case. */
  upper: ([value = ""]) => formulaText(value).toUpperCase(),
  /** Whether the text contains the part, ignoring case. */
  contains: ([text = "", part = ""]) => formulaText(text).toLowerCase().includes(formulaText(part).toLowerCase()),
  /** Text with every occurrence of `from` replaced by `to`. */
  replace: ([text = "", from = "", to = ""]) => formulaText(text).split(formulaText(from)).join(formulaText(to)),
  /** Whether the value is empty text or false. */
  empty: ([value = ""]) => value === "" || value === false,
  /** The value as text. */
  format: ([value = ""]) => formulaText(value),
  /** The value as a number. */
  tonumber: ([value = ""]) => toNumber(value),
  /** Number rounded to the given decimal places. */
  round: ([value = 0, digits = 0]) => {
    const scale = 10 ** toNumber(digits);
    return Math.round(toNumber(value) * scale) / scale;
  },
  /** Largest whole number not above the value. */
  floor: ([value = 0]) => Math.floor(toNumber(value)),
  /** Smallest whole number not below the value. */
  ceil: ([value = 0]) => Math.ceil(toNumber(value)),
  /** Absolute value. */
  abs: ([value = 0]) => Math.abs(toNumber(value)),
  /** Square root. */
  sqrt: ([value = 0]) => Math.sqrt(toNumber(value)),
  /** Smallest of the numbers. */
  min: (args) => Math.min(...args.map(toNumber)),
  /** Largest of the numbers. */
  max: (args) => Math.max(...args.map(toNumber)),
  /** Current local date and time (`YYYY-MM-DD HH:MM`). */
  now: (_args, now) => `${day(now)} ${pad(now.getHours())}:${pad(now.getMinutes())}`,
  /** Current local date (`YYYY-MM-DD`). */
  today: (_args, now) => day(now),
  /** Year of a date. */
  year: ([date = ""]) => toDate(date).getFullYear(),
  /** Month (1-12) of a date. */
  month: ([date = ""]) => toDate(date).getMonth() + 1,
  /** Day of the month of a date. */
  date: ([date = ""]) => toDate(date).getDate(),
  /** Date moved by an amount of minutes, hours, days, weeks, months or years. */
  dateadd: ([date = "", amount = 0, unit = "days"]) => {
    const next = toDate(date);
    const count = toNumber(amount);
    const name = formulaText(unit).toLowerCase();
    if (name === "months") next.setMonth(next.getMonth() + count);
    else if (name === "years") next.setFullYear(next.getFullYear() + count);
    else if (UNITS[name]) next.setTime(next.getTime() + count * UNITS[name]);
    else throw new FormulaError(`unknown unit "${formulaText(unit)}"`);
    return /\d{2}:\d{2}/.test(formulaText(date)) ? `${day(next)} ${pad(next.getHours())}:${pad(next.getMinutes())}` : day(next);
  },
  /** Whole units from the second date to the first. */
  datebetween: ([left = "", right = "", unit = "days"]) => {
    const name = formulaText(unit).toLowerCase();
    const a = toDate(left);
    const b = toDate(right);
    if (name === "months" || name === "years") {
      const months = (a.getFullYear() - b.getFullYear()) * 12 + a.getMonth() - b.getMonth();
      return name === "years" ? Math.trunc(months / 12) : months;
    }
    if (!UNITS[name]) throw new FormulaError(`unknown unit "${formulaText(unit)}"`);
    return Math.trunc((a.getTime() - b.getTime()) / UNITS[name]);
  },
};

/** Compare two values: numbers as numbers, everything else as text. */
function compare(left: FormulaValue, right: FormulaValue): number {
  if (typeof left === "number" && typeof right === "number") return left - right;
  return formulaText(left).localeCompare(formulaText(right), "ja");
}

/** Evaluate a tree for one row. `if` evaluates only the branch it takes. */
function evaluate(tree: Tree, read: PropertyReader, now: Date): FormulaValue {
  switch (tree.kind) {
    case "value": return tree.value;
    case "unary": {
      const value = evaluate(tree.operand, read, now);
      return tree.op === "-" ? -toNumber(value) : !truthy(value);
    }
    case "call": {
      if (tree.name === "prop") {
        const name = formulaText(evaluate(tree.args[0] ?? { kind: "value", value: "" }, read, now));
        const value = read(name);
        if (value === undefined) throw new FormulaError(`no property "${name}"`);
        return value;
      }
      if (tree.name === "if") {
        const [test, yes, no] = tree.args;
        if (!test || !yes) throw new FormulaError("if needs a condition and a value");
        return truthy(evaluate(test, read, now)) ? evaluate(yes, read, now) : no ? evaluate(no, read, now) : "";
      }
      return FUNCTIONS[tree.name](tree.args.map((arg) => evaluate(arg, read, now)), now);
    }
    case "binary": {
      if (tree.op === "&&") return truthy(evaluate(tree.left, read, now)) && truthy(evaluate(tree.right, read, now));
      if (tree.op === "||") return truthy(evaluate(tree.left, read, now)) || truthy(evaluate(tree.right, read, now));
      const left = evaluate(tree.left, read, now);
      const right = evaluate(tree.right, read, now);
      switch (tree.op) {
        case "+": return typeof left === "string" || typeof right === "string" ? formulaText(left) + formulaText(right) : toNumber(left) + toNumber(right);
        case "-": return toNumber(left) - toNumber(right);
        case "*": return toNumber(left) * toNumber(right);
        case "/": return toNumber(left) / toNumber(right);
        case "%": return toNumber(left) % toNumber(right);
        case "==": return compare(left, right) === 0;
        case "!=": return compare(left, right) !== 0;
        case ">": return compare(left, right) > 0;
        case "<": return compare(left, right) < 0;
        case ">=": return compare(left, right) >= 0;
        default: return compare(left, right) <= 0;
      }
    }
  }
}

/** Parse a formula once; the result runs it for each row. Errors at run time are thrown with a readable message. */
export function compileFormula(source: string): CompiledFormula {
  try {
    const tree = parse(tokenize(source));
    return {
      ok: true,
      /** Evaluate the parsed tree for one row. */
      run: (read, now) => evaluate(tree, read, now),
    };
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** Run a compiled formula, turning a run-time error into its message. */
export function runFormula(formula: CompiledFormula, read: PropertyReader, now: Date): { value: string } | { error: string } {
  if (!formula.ok) return { error: formula.message };
  try {
    return { value: formulaText(formula.run(read, now)) };
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** The same formula with `prop("from")` references renamed to `to`. */
export function renamedFormula(source: string, from: string, to: string): string {
  return source.replace(/prop\(\s*(["'“])(.*?)(["'”])\s*\)/g, (whole, open: string, name: string) => (name === from ? `prop(${open}${to}${open === "“" ? "”" : open})` : whole));
}
