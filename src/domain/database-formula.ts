// Formula columns of database views (domain).
//
// A small, safe expression language that follows Notion formulas 2.0. Nothing
// is evaluated with `eval`; the parser builds a tree and the evaluator walks it.
//
//   prop("Price") * prop("Count")
//   if(prop("Done"), "✓", dateBetween(prop("Due"), today(), "days") + " days left")
//   prop("Tags").filter(current != "old").map(upper(current)).join(" / ")
//   lets(total, prop("Price") * prop("Count"), tax, total * 0.1, total + tax)
//
// Values are numbers, text, booleans and lists; dates are `YYYY-MM-DD[ HH:MM]`
// text and a date range is `start → end`. Multi-selects, relations and people
// read as lists. Operators, loosest first: `? :`, `||`, `&&`, `== !=`,
// `> < >= <=`, `+ -`, `* / %`, `^`, prefix `- !`, then `.method()` calls.
// `and`, `or`, `not` and a single `=` work as well; `/* */` is a comment.
// Inside map, filter, find, findIndex, some, every and sort, `current` is the
// item and `index` its position.

/** One formula value. */
export type FormulaValue = number | string | boolean | FormulaValue[];

/** Reads a property of the current row as a typed value; undefined for an unknown name. */
type PropertyReader = (name: string) => FormulaValue | undefined;

/** What a formula runs against: the row's properties, its id and the current time. */
interface FormulaContext {
  read: PropertyReader;
  now: Date;
  id: string;
}

/** A parsed formula that can run against any row, or the reason it cannot be parsed. */
type CompiledFormula =
  | {
      ok: true;
      /** Evaluate for one row. */
      run: (context: FormulaContext) => FormulaValue;
    }
  | { ok: false; message: string };

type Token = { kind: "number"; value: number } | { kind: "string"; value: string } | { kind: "name"; value: string } | { kind: "op"; value: string };

type Tree =
  | { kind: "value"; value: FormulaValue }
  | { kind: "name"; name: string }
  | { kind: "list"; items: Tree[] }
  | { kind: "call"; name: string; args: Tree[] }
  | { kind: "let"; bindings: Array<{ name: string; value: Tree }>; body: Tree }
  | { kind: "ternary"; test: Tree; yes: Tree; no: Tree }
  | { kind: "unary"; op: string; operand: Tree }
  | { kind: "binary"; op: string; left: Tree; right: Tree };

/** A formula that cannot be read or run; its message is shown to the user. */
class FormulaError extends Error {}

const OPERATORS = ["==", "!=", ">=", "<=", "&&", "||", ">", "<", "+", "-", "*", "/", "%", "^", "!", "(", ")", "[", "]", ",", ".", "?", ":", "="];

/** Split a formula into numbers, quoted text, names and operators, dropping comments. */
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < source.length) {
    const rest = source.slice(at);
    const space = /^(?:\s+|\/\*[\s\S]*?\*\/)/.exec(rest);
    if (space) { at += space[0].length; continue; }
    const number = /^\d+(?:\.\d+)?(?:e[+-]?\d+)?/i.exec(rest);
    if (number) { tokens.push({ kind: "number", value: Number(number[0]) }); at += number[0].length; continue; }
    if (rest[0] === '"' || rest[0] === "'" || rest[0] === "“") {
      const close = rest[0] === "“" ? "”" : rest[0];
      let text = "";
      let index = 1;
      while (index < rest.length && rest[index] !== close) {
        if (rest[index] === "\\" && index + 1 < rest.length) {
          index += 1;
          text += rest[index] === "n" ? "\n" : rest[index];
        } else text += rest[index];
        index += 1;
      }
      if (index >= rest.length) throw new FormulaError("closing quote missing");
      tokens.push({ kind: "string", value: text });
      at += index + 1;
      continue;
    }
    const name = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(rest);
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
/** Functions whose arguments after the list see `current` and `index`. */
const LAMBDAS = new Set(["map", "filter", "find", "findindex", "some", "every", "sort"]);
/** Calls the evaluator handles itself: they read the row, choose a branch or bind names. */
const SPECIAL = new Set(["prop", "if", "ifs", ...LAMBDAS]);

/** Parse tokens into a tree with the usual operator precedence; names must be bound by let or a list function. */
function parse(tokens: Token[]): Tree {
  let at = 0;
  const scope: string[] = [];
  /** The operator at the cursor, with word operators read as symbols. */
  const peekOp = (offset = 0): string | null => {
    const token = tokens[at + offset];
    if (token?.kind === "op") return token.value;
    if (token?.kind === "name" && WORD_OPERATORS[token.value.toLowerCase()]) return WORD_OPERATORS[token.value.toLowerCase()];
    return null;
  };
  /** Consume the expected operator or fail. */
  const expect = (op: string) => {
    if (peekOp() !== op) throw new FormulaError(`"${op}" expected`);
    at += 1;
  };
  /** Parse a whole expression: a ternary over the binary levels. */
  const expression = (): Tree => {
    const test = level(0);
    if (peekOp() !== "?") return test;
    at += 1;
    const yes = expression();
    expect(":");
    return { kind: "ternary", test, yes, no: expression() };
  };
  /** Parse one precedence level, left to right. */
  const level = (index: number): Tree => {
    if (index === LEVELS.length) return power();
    let left = level(index + 1);
    for (let op = peekOp(); op && LEVELS[index].includes(op); op = peekOp()) {
      at += 1;
      left = { kind: "binary", op: op === "=" ? "==" : op, left, right: level(index + 1) };
    }
    return left;
  };
  /** Parse `^`, which binds right to left. */
  const power = (): Tree => {
    const base = unary();
    if (peekOp() !== "^") return base;
    at += 1;
    return { kind: "binary", op: "^", left: base, right: power() };
  };
  /** Parse a prefix `-` or `!`, then a primary with its method calls. */
  const unary = (): Tree => {
    const op = peekOp();
    if (op === "-" || op === "!") {
      at += 1;
      return { kind: "unary", op, operand: unary() };
    }
    let tree = primary();
    while (peekOp() === "." && tokens[at + 1]?.kind === "name") {
      const name = String(tokens[at + 1].value);
      at += 2;
      expect("(");
      tree = call(name, [tree]);
    }
    return tree;
  };
  /** Parse a call's arguments after its `(`; list functions bind `current` and `index` after the list. */
  const call = (written: string, args: Tree[]): Tree => {
    const name = written.toLowerCase();
    if (name === "let" || name === "lets") return bindings(written, args);
    if (!FUNCTIONS[name] && !SPECIAL.has(name)) throw new FormulaError(`unknown function "${written}"`);
    /** Parse one argument, with the item names bound when it is a list function's expression. */
    const argument = () => {
      const lambda = LAMBDAS.has(name) && args.length >= 1;
      if (lambda) scope.push("current", "index");
      args.push(expression());
      if (lambda) scope.splice(-2, 2);
    };
    if (peekOp() !== ")") {
      argument();
      while (peekOp() === ",") { at += 1; argument(); }
    }
    expect(")");
    return { kind: "call", name, args };
  };
  /** Parse `let(name, value, body)` or `lets(name, value, ..., body)`. */
  const bindings = (written: string, receiver: Tree[]): Tree => {
    if (receiver.length) throw new FormulaError(`${written} cannot be called as a method`);
    const bound: Array<{ name: string; value: Tree }> = [];
    while (tokens[at]?.kind === "name" && peekOp(1) === ",") {
      const name = String(tokens[at].value);
      at += 2;
      bound.push({ name, value: expression() });
      scope.push(name);
      expect(",");
    }
    if (!bound.length) throw new FormulaError(`${written} needs a name, a value and an expression`);
    const body = expression();
    scope.splice(-bound.length, bound.length);
    expect(")");
    return { kind: "let", bindings: bound, body };
  };
  /** Parse a literal, a list, a name, a call or a parenthesized expression. */
  const primary = (): Tree => {
    const token = tokens[at];
    if (!token) throw new FormulaError("formula ends too early");
    at += 1;
    if (token.kind === "number" || token.kind === "string") return { kind: "value", value: token.value };
    if (token.kind === "op") {
      if (token.value === "[") {
        const items: Tree[] = [];
        if (peekOp() !== "]") {
          items.push(expression());
          while (peekOp() === ",") { at += 1; items.push(expression()); }
        }
        expect("]");
        return { kind: "list", items };
      }
      if (token.value !== "(") throw new FormulaError(`unexpected "${token.value}"`);
      const inner = expression();
      expect(")");
      return inner;
    }
    const lower = token.value.toLowerCase();
    if (peekOp() === "(") {
      at += 1;
      return call(token.value, []);
    }
    if (scope.includes(token.value)) return { kind: "name", name: token.value };
    if (lower === "true" || lower === "false") return { kind: "value", value: lower === "true" };
    throw new FormulaError(`unknown name "${token.value}"`);
  };
  const tree = expression();
  if (at < tokens.length) throw new FormulaError("extra text after the formula");
  return tree;
}

/** Number value of anything: text is parsed, true is 1. */
function toNumber(value: FormulaValue): number {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (Array.isArray(value)) throw new FormulaError("a list is not a number");
  const number = Number(value.trim());
  if (value.trim() === "" || !Number.isFinite(number)) throw new FormulaError(`"${value}" is not a number`);
  return number;
}

/** Truth of a value: non-zero numbers, non-empty text and non-empty lists are true. */
function truthy(value: FormulaValue): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "string" ? value !== "" : Boolean(value);
}

/** Text of a value as a cell shows it; a list joins its items with ", ". */
function formulaText(value: FormulaValue): string {
  if (Array.isArray(value)) return value.map(formulaText).join(", ");
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(10)));
  return String(value);
}

/** A value as a list: lists stay, empty text is no items, anything else is one item. */
function toList(value: FormulaValue): FormulaValue[] {
  if (Array.isArray(value)) return value;
  return value === "" ? [] : [value];
}

/** A value with every nested list flattened into its items. */
function flatten(value: FormulaValue): FormulaValue[] {
  return Array.isArray(value) ? value.flatMap(flatten) : [value];
}

/** Every number in the arguments, with lists flattened and empty items skipped. */
function numbers(args: FormulaValue[]): number[] {
  return args.flatMap(flatten).filter((item) => item !== "").map(toNumber);
}

/** A regular expression from a formula's pattern text. */
function pattern(source: FormulaValue, flags = ""): RegExp {
  try {
    return new RegExp(formulaText(source), flags);
  } catch {
    throw new FormulaError(`"${formulaText(source)}" is not a valid pattern`);
  }
}

/** Two-digit zero padding. */
const pad = (value: number) => String(value).padStart(2, "0");

/** `YYYY-MM-DD` of a local date, with ` HH:MM` when `time` is set. */
function dateText(date: Date, time = false): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return time ? `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}` : day;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/;
const RANGE = " → ";

/** Local date from text starting `YYYY-MM-DD[ HH:MM]` (a range gives its start); null for other text. */
export function localDate(text: string): Date | null {
  const match = DATE.exec(text);
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4] ?? 0), Number(match[5] ?? 0)) : null;
}

/** Local date of a formula value, or a readable error. */
function toDate(value: FormulaValue): Date {
  const date = localDate(formulaText(value));
  if (!date) throw new FormulaError(`"${formulaText(value)}" is not a date`);
  return date;
}

/** Whether date text carries a time of day. */
const hasTime = (value: FormulaValue) => /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(formulaText(value));

const UNITS: Record<string, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 };

/** A date moved by `count` units; months and years follow the calendar. */
function shifted(value: FormulaValue, count: number, unit: FormulaValue): FormulaValue {
  const next = toDate(value);
  const name = formulaText(unit).toLowerCase();
  if (name === "months" || name === "quarters") next.setMonth(next.getMonth() + count * (name === "quarters" ? 3 : 1));
  else if (name === "years") next.setFullYear(next.getFullYear() + count);
  else if (UNITS[name]) next.setTime(next.getTime() + count * UNITS[name]);
  else throw new FormulaError(`unknown unit "${formulaText(unit)}"`);
  return dateText(next, hasTime(value));
}

/** ISO 8601 week number of a date. */
function isoWeek(date: Date): number {
  const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  return Math.ceil(((day.getTime() - Date.UTC(day.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
}

/** Compare two values: numbers as numbers, everything else as text. */
function compare(left: FormulaValue, right: FormulaValue): number {
  if (typeof left === "number" && typeof right === "number") return left - right;
  return formulaText(left).localeCompare(formulaText(right), "ja");
}

/** The middle number, or the mean of the two middle ones. */
function median(values: number[]): number {
  if (!values.length) throw new FormulaError("median of no numbers");
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Functions callable from formulas; each gets evaluated arguments. */
const FUNCTIONS: Record<string, (args: FormulaValue[], context: FormulaContext) => FormulaValue> = {
  /** Lists joined into one list, or every argument joined as text. */
  concat: (args) => (args.length && args.every(Array.isArray) ? args.flat(1) : args.map(formulaText).join("")),
  /** Number of characters in the text, or items in the list. */
  length: ([value = ""]) => (Array.isArray(value) ? value.length : formulaText(value).length),
  /** Text in lower case. */
  lower: ([value = ""]) => formulaText(value).toLowerCase(),
  /** Text in upper case. */
  upper: ([value = ""]) => formulaText(value).toUpperCase(),
  /** Text without surrounding spaces. */
  trim: ([value = ""]) => formulaText(value).trim(),
  /** Text repeated a number of times. */
  repeat: ([value = "", count = 1]) => formulaText(value).repeat(Math.max(0, toNumber(count))),
  /** Text padded at the start to a length. */
  padstart: ([value = "", width = 0, filler = " "]) => formulaText(value).padStart(toNumber(width), formulaText(filler)),
  /** Text padded at the end to a length. */
  padend: ([value = "", width = 0, filler = " "]) => formulaText(value).padEnd(toNumber(width), formulaText(filler)),
  /** Part of the text from `start` up to, not including, `end`. */
  substring: ([value = "", start = 0, end]) => formulaText(value).substring(toNumber(start), end === undefined ? undefined : toNumber(end)),
  /** Part of a text or list from `start` up to, not including, `end`. */
  slice: ([value = "", start = 0, end]) => {
    const to = end === undefined ? undefined : toNumber(end);
    return Array.isArray(value) ? value.slice(toNumber(start), to) : formulaText(value).slice(toNumber(start), to);
  },
  /** Text split at every separator into a list. */
  split: ([value = "", separator = ""]) => formulaText(value).split(formulaText(separator)),
  /** List items joined as text with a separator. */
  join: ([list = [], separator = ""]) => toList(list).map(formulaText).join(formulaText(separator)),
  /** Whether the text contains the part (case ignored), or the list contains the item. */
  contains: ([value = "", part = ""]) => (Array.isArray(value) ? value.some((item) => compare(item, part) === 0) : formulaText(value).toLowerCase().includes(formulaText(part).toLowerCase())),
  /** Whether the text matches a regular expression. */
  test: ([value = "", source = ""]) => pattern(source).test(formulaText(value)),
  /** Every match of a regular expression in the text. */
  match: ([value = "", source = ""]) => formulaText(value).match(pattern(source, "g")) ?? [],
  /** Text with the first match of a regular expression replaced. */
  replace: ([value = "", source = "", to = ""]) => formulaText(value).replace(pattern(source), formulaText(to)),
  /** Text with every match of a regular expression replaced. */
  replaceall: ([value = "", source = "", to = ""]) => formulaText(value).replace(pattern(source, "g"), formulaText(to)),
  /** A link's label; cells show plain text. */
  link: ([label = "", url = ""]) => formulaText(label) || formulaText(url),
  /** The text; cells show no styles. */
  style: ([value = ""]) => formulaText(value),
  /** The text without styles. */
  unstyle: ([value = ""]) => formulaText(value),
  /** Whether the value is empty text, zero, false or an empty list. */
  empty: ([value = ""]) => value === "" || value === false || value === 0 || (Array.isArray(value) && !value.length),
  /** The value as text. */
  format: ([value = ""]) => formulaText(value),
  /** The value as a number; a date gives its timestamp. */
  tonumber: ([value = ""]) => (typeof value === "string" && DATE.test(value) ? toDate(value).getTime() : toNumber(value)),
  /** Both values are true. */
  and: (args) => args.every(truthy),
  /** Either value is true. */
  or: (args) => args.some(truthy),
  /** The opposite truth. */
  not: ([value = false]) => !truthy(value),
  /** Whether the values are equal. */
  equal: ([left = "", right = ""]) => compare(left, right) === 0,
  /** Whether the values differ. */
  unequal: ([left = "", right = ""]) => compare(left, right) !== 0,
  /** Whether the first value is larger. */
  larger: ([left = "", right = ""]) => compare(left, right) > 0,
  /** Whether the first value is larger or equal. */
  largereq: ([left = "", right = ""]) => compare(left, right) >= 0,
  /** Whether the first value is smaller. */
  smaller: ([left = "", right = ""]) => compare(left, right) < 0,
  /** Whether the first value is smaller or equal. */
  smallereq: ([left = "", right = ""]) => compare(left, right) <= 0,
  /** Sum of two numbers, or of every number given. */
  add: (args) => numbers(args).reduce((sum, value) => sum + value, 0),
  /** First number minus the second. */
  subtract: ([left = 0, right = 0]) => toNumber(left) - toNumber(right),
  /** Product of the numbers. */
  multiply: (args) => numbers(args).reduce((product, value) => product * value, 1),
  /** First number divided by the second. */
  divide: ([left = 0, right = 1]) => toNumber(left) / toNumber(right),
  /** Sum of every number, lists included. */
  sum: (args) => numbers(args).reduce((sum, value) => sum + value, 0),
  /** Average of every number, lists included. */
  mean: (args) => {
    const values = numbers(args);
    if (!values.length) throw new FormulaError("mean of no numbers");
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  },
  /** Middle of every number, lists included. */
  median: (args) => median(numbers(args)),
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
  /** Cube root. */
  cbrt: ([value = 0]) => Math.cbrt(toNumber(value)),
  /** The base raised to the power. */
  pow: ([base = 0, exponent = 1]) => toNumber(base) ** toNumber(exponent),
  /** Remainder of a division, with the sign of the dividend. */
  mod: ([left = 0, right = 1]) => toNumber(left) % toNumber(right),
  /** -1, 0 or 1 by the sign of the number. */
  sign: ([value = 0]) => Math.sign(toNumber(value)),
  /** e raised to the number. */
  exp: ([value = 0]) => Math.exp(toNumber(value)),
  /** Natural logarithm. */
  ln: ([value = 1]) => Math.log(toNumber(value)),
  /** Base-10 logarithm. */
  log10: ([value = 1]) => Math.log10(toNumber(value)),
  /** Base-2 logarithm. */
  log2: ([value = 1]) => Math.log2(toNumber(value)),
  /** The number pi. */
  pi: () => Math.PI,
  /** Euler's number. */
  e: () => Math.E,
  /** Smallest of the numbers, lists included. */
  min: (args) => Math.min(...numbers(args)),
  /** Largest of the numbers, lists included. */
  max: (args) => Math.max(...numbers(args)),
  /** Item at a position; negative positions count from the end. */
  at: ([list = [], position = 0]) => toList(list).at(toNumber(position)) ?? "",
  /** First item of a list. */
  first: ([list = []]) => toList(list)[0] ?? "",
  /** Last item of a list. */
  last: ([list = []]) => toList(list).at(-1) ?? "",
  /** List in reverse order. */
  reverse: ([list = []]) => [...toList(list)].reverse(),
  /** List without repeated items, in first-seen order. */
  unique: ([list = []]) => toList(list).filter((item, index, all) => all.findIndex((other) => compare(other, item) === 0) === index),
  /** Whether the list has the item. */
  includes: ([list = [], item = ""]) => toList(list).some((other) => compare(other, item) === 0),
  /** Nested lists flattened by one level. */
  flat: ([list = []]) => toList(list).flat(1),
  /** The row's id. */
  id: (_args, { id }) => id,
  /** Current local date and time (`YYYY-MM-DD HH:MM`). */
  now: (_args, { now }) => dateText(now, true),
  /** Current local date (`YYYY-MM-DD`). */
  today: (_args, { now }) => dateText(now),
  /** Minute of a date. */
  minute: ([date = ""]) => toDate(date).getMinutes(),
  /** Hour of a date. */
  hour: ([date = ""]) => toDate(date).getHours(),
  /** Day of the week, 1 (Monday) to 7 (Sunday). */
  day: ([date = ""]) => toDate(date).getDay() || 7,
  /** Day of the month of a date. */
  date: ([date = ""]) => toDate(date).getDate(),
  /** ISO week of the year. */
  week: ([date = ""]) => isoWeek(toDate(date)),
  /** Month (1-12) of a date. */
  month: ([date = ""]) => toDate(date).getMonth() + 1,
  /** Year of a date. */
  year: ([date = ""]) => toDate(date).getFullYear(),
  /** Date moved forward by minutes, hours, days, weeks, months, quarters or years. */
  dateadd: ([date = "", amount = 0, unit = "days"]) => shifted(date, toNumber(amount), unit),
  /** Date moved back by minutes, hours, days, weeks, months, quarters or years. */
  datesubtract: ([date = "", amount = 0, unit = "days"]) => shifted(date, -toNumber(amount), unit),
  /** Whole units from the second date to the first. */
  datebetween: ([left = "", right = "", unit = "days"]) => {
    const name = formulaText(unit).toLowerCase();
    const a = toDate(left);
    const b = toDate(right);
    if (name === "months" || name === "quarters" || name === "years") {
      const months = (a.getFullYear() - b.getFullYear()) * 12 + a.getMonth() - b.getMonth();
      return Math.trunc(months / (name === "years" ? 12 : name === "quarters" ? 3 : 1));
    }
    if (!UNITS[name]) throw new FormulaError(`unknown unit "${formulaText(unit)}"`);
    return Math.trunc((a.getTime() - b.getTime()) / UNITS[name]);
  },
  /** A date range `start → end`. */
  daterange: ([start = "", end = ""]) => `${formatDay(start)}${RANGE}${formatDay(end)}`,
  /** Start of a date range (a single date is its own start). */
  datestart: ([range = ""]) => formulaText(range).split(RANGE)[0],
  /** End of a date range (a single date is its own end). */
  dateend: ([range = ""]) => formulaText(range).split(RANGE).at(-1) ?? "",
  /** Milliseconds since 1970 of a date. */
  timestamp: ([date = ""]) => toDate(date).getTime(),
  /** Local date and time of a millisecond timestamp. */
  fromtimestamp: ([value = 0]) => dateText(new Date(toNumber(value)), true),
  /** Date written with YYYY, YY, MM, M, DD, D, HH, H and mm. */
  formatdate: ([date = "", layout = "YYYY-MM-DD"]) => {
    const at = toDate(date);
    const parts: Record<string, string> = { YYYY: String(at.getFullYear()), YY: String(at.getFullYear()).slice(-2), MM: pad(at.getMonth() + 1), M: String(at.getMonth() + 1), DD: pad(at.getDate()), D: String(at.getDate()), HH: pad(at.getHours()), H: String(at.getHours()), mm: pad(at.getMinutes()) };
    // shortcut: numeric tokens only (no month or weekday names); add them when someone needs them.
    return formulaText(layout).replace(/YYYY|YY|MM|M|DD|D|HH|H|mm/g, (token) => parts[token]);
  },
  /** Date from ISO 8601 text. */
  parsedate: ([value = ""]) => dateText(toDate(value), hasTime(value)),
};

/** Date text kept as written when it already is one, so ranges keep their times. */
function formatDay(value: FormulaValue): string {
  return dateText(toDate(value), hasTime(value));
}

/** Run a list function: each item is bound to `current` and its position to `index`. */
function runList(name: string, args: Tree[], context: FormulaContext, scope: ReadonlyMap<string, FormulaValue>): FormulaValue {
  const list = toList(evaluate(args[0] ?? { kind: "value", value: [] }, context, scope));
  const body = args[1];
  /** Value of the expression for one item. */
  const each = (item: FormulaValue, index: number) => {
    if (!body) throw new FormulaError(`${name} needs an expression`);
    return evaluate(body, context, new Map(scope).set("current", item).set("index", index));
  };
  switch (name) {
    case "map": return list.map(each);
    case "filter": return list.filter((item, index) => truthy(each(item, index)));
    case "find": return list.find((item, index) => truthy(each(item, index))) ?? "";
    case "findindex": return list.findIndex((item, index) => truthy(each(item, index)));
    case "some": return list.some((item, index) => truthy(each(item, index)));
    case "every": return list.every((item, index) => truthy(each(item, index)));
    default: {
      const keys = list.map((item, index) => (body ? each(item, index) : item));
      return list.map((item, index) => ({ item, key: keys[index] })).sort((a, b) => compare(a.key, b.key)).map(({ item }) => item);
    }
  }
}

/** Evaluate a tree for one row. `if`, `ifs` and `? :` evaluate only the branch they take. */
function evaluate(tree: Tree, context: FormulaContext, scope: ReadonlyMap<string, FormulaValue>): FormulaValue {
  switch (tree.kind) {
    case "value": return tree.value;
    case "name": {
      const value = scope.get(tree.name);
      if (value === undefined) throw new FormulaError(`"${tree.name}" has no value here`);
      return value;
    }
    case "list": return tree.items.map((item) => evaluate(item, context, scope));
    case "let": {
      const inner = new Map(scope);
      for (const { name, value } of tree.bindings) inner.set(name, evaluate(value, context, inner));
      return evaluate(tree.body, context, inner);
    }
    case "ternary": return evaluate(truthy(evaluate(tree.test, context, scope)) ? tree.yes : tree.no, context, scope);
    case "unary": {
      const value = evaluate(tree.operand, context, scope);
      return tree.op === "-" ? -toNumber(value) : !truthy(value);
    }
    case "call": {
      if (tree.name === "prop") {
        const name = formulaText(evaluate(tree.args[0] ?? { kind: "value", value: "" }, context, scope));
        const value = context.read(name);
        if (value === undefined) throw new FormulaError(`no property "${name}"`);
        return value;
      }
      if (tree.name === "if" || tree.name === "ifs") {
        if (tree.args.length < 2) throw new FormulaError(`${tree.name} needs a condition and a value`);
        for (let index = 0; index + 1 < tree.args.length; index += 2) {
          if (truthy(evaluate(tree.args[index], context, scope))) return evaluate(tree.args[index + 1], context, scope);
        }
        return tree.args.length % 2 ? evaluate(tree.args[tree.args.length - 1], context, scope) : "";
      }
      if (LAMBDAS.has(tree.name)) return runList(tree.name, tree.args, context, scope);
      return FUNCTIONS[tree.name](tree.args.map((arg) => evaluate(arg, context, scope)), context);
    }
    case "binary": {
      if (tree.op === "&&") return truthy(evaluate(tree.left, context, scope)) && truthy(evaluate(tree.right, context, scope));
      if (tree.op === "||") return truthy(evaluate(tree.left, context, scope)) || truthy(evaluate(tree.right, context, scope));
      const left = evaluate(tree.left, context, scope);
      const right = evaluate(tree.right, context, scope);
      switch (tree.op) {
        case "+": return typeof left === "string" || typeof right === "string" || Array.isArray(left) || Array.isArray(right) ? formulaText(left) + formulaText(right) : toNumber(left) + toNumber(right);
        case "-": return toNumber(left) - toNumber(right);
        case "*": return toNumber(left) * toNumber(right);
        case "/": return toNumber(left) / toNumber(right);
        case "%": return toNumber(left) % toNumber(right);
        case "^": return toNumber(left) ** toNumber(right);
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
      run: (context) => evaluate(tree, context, new Map()),
    };
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** Run a compiled formula for one row, turning a run-time error into its message. */
export function runFormula(formula: CompiledFormula, read: PropertyReader, now: Date, id = ""): { value: string } | { error: string } {
  if (!formula.ok) return { error: formula.message };
  try {
    const value = formula.run({ read, now, id });
    if (typeof value === "number" && !Number.isFinite(value)) throw new FormulaError("the result is not a finite number");
    return { value: formulaText(value) };
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** The same formula with `prop("from")` references renamed to `to`. */
export function renamedFormula(source: string, from: string, to: string): string {
  return source.replace(/prop\(\s*(["'“])(.*?)(["'”])\s*\)/g, (whole, open: string, name: string) => (name === from ? `prop(${open}${to}${open === "“" ? "”" : open})` : whole));
}
