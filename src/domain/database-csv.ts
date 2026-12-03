// CSV of database rows (domain): export of the shown rows and columns, and
// rows read from pasted CSV for import. RFC 4180 quoting: fields with a comma,
// quote or line break are quoted, and quotes inside are doubled.

/** One CSV field, quoted when it has to be. */
function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** CSV text: a header line, then one line per row. */
export function toCsv(header: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  return [header, ...rows].map((line) => line.map(csvField).join(",")).join("\r\n");
}

/** Lines of fields from CSV text; quoted fields may hold commas, quotes and line breaks. Blank lines are skipped. */
function parseCsv(text: string): string[][] {
  const lines: string[][] = [];
  let line: string[] = [];
  let field = "";
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) {
      if (char === '"' && text[at + 1] === '"') { field += '"'; at += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === ",") { line.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at += 1;
      line.push(field);
      if (line.some((value) => value !== "")) lines.push(line);
      line = [];
      field = "";
    } else field += char;
  }
  line.push(field);
  if (line.some((value) => value !== "")) lines.push(line);
  return lines;
}

/** Cells of each data line keyed by the header names, keeping only `known` columns. */
export function csvRecords(text: string, known: ReadonlySet<string>): Array<Record<string, string>> {
  const [header = [], ...rows] = parseCsv(text);
  const names = header.map((name) => name.trim());
  return rows.map((row) => Object.fromEntries(names.flatMap((name, index) => (known.has(name) && row[index] ? [[name, row[index]]] : []))));
}
