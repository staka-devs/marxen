// Dev-only harness for live-widget browser tests (never shipped: no build
// entry references it, so `vite build` and Tauri packages exclude it).
import { useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CodeMirrorEditor, type EditorSelection, type ExternalCursor } from "../../../src/presentation/editor/CodeMirrorEditor";
import type { DatabaseEdit, DatabaseSource, DatabaseTable, TextEdit } from "../../../src/contracts/contracts";
import type { DatabaseViewer } from "../../../src/presentation/database/hydrate-databases";
import { DEFAULT_EDITOR_PREFERENCES, type EditorPreferences } from "../../../src/domain/editor-preferences";
import "../../../src/styles.css";
import type { Language } from "../../../src/contracts/language";
import { I18nProvider } from "../../../src/presentation/i18n/I18nProvider";
import { createTranslator } from "../../../src/infrastructure/localization/i18next-translator";
import { CodeHighlightProvider } from "../../../src/presentation/preview/CodeHighlightProvider";
import { shikiHighlighter } from "../../../src/infrastructure/render/shiki-highlighter";

export const SAMPLE = [
  "# ライブ見出し",
  "",
  "段落の **太字** と `code`。",
  "",
  "- [ ] 未完了タスク",
  "- [x] 完了タスク",
  "",
  "| 項目 | 値 |",
  "| --- | --- |",
  "| 日本語 | **太字** |",
  "| A\\|B | `x|y` |",
  "",
  "> [!NOTE]",
  "> 補足情報。",
  "",
  "脚注の参照[^live]。",
  "",
  "[^live]: 脚注の定義文。",
  "",
  "```mermaid",
  "flowchart LR",
  "    A --> [",
  "```",
  "",
  '<div id="location">利用者HTML</div>',
  "",
  "末尾の段落。",
  "",
].join("\n");

/**
 * Apply wire range edits tail-first for the harness round-trip simulation.
 *
 * Sorts descending so earlier offsets stay valid while applying.
 */
function applyEditsToText(before: string, edits: TextEdit[]): string {
  const ordered = [...edits].sort((a, b) => b.range.start - a.range.start);
  let out = before;
  for (const edit of ordered) {
    out = out.slice(0, edit.range.start) + edit.text + out.slice(edit.range.end);
  }
  return out;
}

/** Column names and declared types from a CREATE TABLE body (`name TYPE,` lines). */
function schemaColumns(schema: string | null): Array<{ name: string; kind: string }> {
  const body = schema?.slice(schema.indexOf("(") + 1, schema.lastIndexOf(")")) ?? "id INTEGER, title TEXT";
  return body.split(",").map((part) => part.trim().split(/\s+/)).filter((words) => words[0]).map(([name, kind = ""]) => ({ name, kind }));
}

/** Declared SQLite type the native store gives each column kind. */
const DECLARED: Record<string, string> = { text: "TEXT", number: "NUMERIC", date: "DATE", checkbox: "BOOLEAN", select: "TEXT_SELECT", multiSelect: "TEXT_MULTI_SELECT", url: "TEXT_URL", email: "TEXT_EMAIL", phone: "TEXT_PHONE", relation: "TEXT_RELATION", status: "TEXT_STATUS", person: "TEXT_PERSON", files: "TEXT_FILES", createdTime: "TEXT_CREATED_TIME", editedTime: "TEXT_EDITED_TIME", createdBy: "TEXT_CREATED_BY", editedBy: "TEXT_EDITED_BY", uniqueId: "UNIQUE_ID" };

/**
 * In-memory stand-in for the native SQLite store, so browser tests can drive
 * every database view. Tables are created from the block's schema on first read.
 */
function memoryDatabase(): DatabaseViewer {
  const tables = new Map<string, DatabaseTable>();
  let nextId = 1;
  /** Table for a source, created on first use. */
  const tableFor = (source: DatabaseSource): DatabaseTable => {
    const key = JSON.stringify([source.path, source.kind === "sqlite" ? source.table : ""]);
    if (!tables.has(key)) {
      const columns = schemaColumns(source.kind === "sqlite" ? source.schema : null).map((column) => ({ ...column, editable: true }));
      tables.set(key, { columns, rows: [], truncated: false });
    }
    return tables.get(key)!;
  };
  return {
    /** Copy the current rows. */
    query: async (source) => structuredClone(tableFor(source)),
    /** Apply one edit and return the rows. */
    edit: async (source, edit: DatabaseEdit) => {
      const table = tableFor(source);
      if (edit.kind === "addRow") table.rows.push({ id: String(nextId++), path: null, cells: {} });
      if (edit.kind === "deleteRow") table.rows = table.rows.filter((row) => row.id !== edit.id);
      if (edit.kind === "setCell") table.rows.find((row) => row.id === edit.id)!.cells[edit.column] = edit.value;
      if (edit.kind === "addColumn") table.columns.push({ name: edit.name, editable: true, kind: DECLARED[edit.columnType] ?? "TEXT" });
      if (edit.kind === "changeColumnType") table.columns.find((column) => column.name === edit.column)!.kind = DECLARED[edit.columnType] ?? "TEXT";
      if (edit.kind === "renameColumn") {
        table.columns.find((column) => column.name === edit.column)!.name = edit.name;
        for (const row of table.rows) { row.cells[edit.name] = row.cells[edit.column]; delete row.cells[edit.column]; }
      }
      if (edit.kind === "deleteColumn") table.columns = table.columns.filter((column) => column.name !== edit.column);
      return structuredClone(table);
    },
  };
}

interface HarnessApi {
  /** Replace the editor text. */
  setValue: (text: string) => void;
  /** Read the current editor text. */
  getValue: () => string;
  /** Read captured GUI edit batches. */
  getEdits: () => TextEdit[][];
  /** Clear captured edit batches. */
  clearEdits: () => void;
  /** Read the last reported selection. */
  getSelection: () => EditorSelection | null;
  /** Shell cursor echo with its own sequence (ExternalCursor seq seam). */
  echoCursor: (anchor: number, head: number) => void;
  /** Relative sources the fake image resolver was asked for. */
  imageCalls: () => string[];
  /** Merge partial preferences into the harness state. */
  setPreferences: (preferences: Partial<EditorPreferences>) => void;
  /** Switch the harness Vim mode. */
  setVimMode: (mode: string) => void;
  /** Switch the explicit fixture locale without replacing document state. */
  setLanguage: (language: Language) => void;
}

declare global {
  interface Window {
    __harness: HarnessApi;
  }
}

/**
 * Dev-only harness shell for live-widget browser tests.
 *
 * Hosts one live-preview editor with fake image loading and exposes control
 * hooks on `window.__harness` for Playwright assertions.
 */
function Harness() {
  const [value, setValue] = useState(SAMPLE);
  const [edits, setEdits] = useState<TextEdit[][]>([]);
  const [selection, setSelection] = useState<EditorSelection | null>(null);
  const [cursor, setCursor] = useState<ExternalCursor | null>(null);
  const [preferences, setPreferences] = useState(DEFAULT_EDITOR_PREFERENCES);
  const [vimMode, setVimMode] = useState("insert");
  const [language, setLanguage] = useState<Language>("ja-JP");
  const valueRef = useRef(value);
  valueRef.current = value;
  const editsRef = useRef(edits);
  editsRef.current = edits;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const seqRef = useRef(0);
  const imageCallsRef = useRef<string[]>([]);
  const database = useRef(memoryDatabase()).current;
  // Stand-in for the UI-owned Rust loader: resolves after a delay so stale
  // passes can be observed, and records every requested relative source.
  /**
   * Fake image resolver recording sources and resolving after a delay.
   *
   * Returns null for `missing` sources so stale-pass behavior stays observable.
   */
  const resolveImage = useCallback((src: string) => {
    imageCallsRef.current.push(src);
    return new Promise<string | null>((done) => {
      setTimeout(() => done(src.includes("missing") ? null : "data:image/png;base64,aG9uZXk="), 400);
    });
  }, []);

  window.__harness = {
    /** Replace the editor text. */
    setValue: (text: string) => setValue(text),
    /** Read the current editor text. */
    getValue: () => valueRef.current,
    /** Read captured GUI edit batches. */
    getEdits: () => editsRef.current,
    /** Clear captured edit batches. */
    clearEdits: () => setEdits([]),
    /** Read the last reported selection. */
    getSelection: () => selectionRef.current,
    /** Echo a cursor with a harness-owned sequence. */
    echoCursor: (anchor: number, head: number) => {
      seqRef.current += 1;
      setCursor({ anchor, head, seq: seqRef.current });
    },
    /** List relative sources the fake resolver was asked for. */
    imageCalls: () => [...imageCallsRef.current],
    /** Merge partial preferences into the harness state. */
    setPreferences: (next) => setPreferences((previous) => ({ ...previous, ...next })),
    setVimMode,
    setLanguage,
  };

  return (
    <I18nProvider language={language} createTranslator={createTranslator}>
    <CodeHighlightProvider highlighter={shikiHighlighter}>
    <div style={{ padding: 16, maxWidth: 900 }}>
      <CodeMirrorEditor
        value={value}
        ariaLabel="ライブハーネス"
        testId="harness-editor"
        livePreview
        preferences={preferences}
        vimMode={vimMode}
        allowTextInput={vimMode === "insert" || vimMode === "replace"}
        externalCursor={cursor}
        resolveImage={resolveImage}
        database={database}
        onGuiEdits={(list) => {
          setEdits((prev) => [...prev, list]);
          // Simulate the backend round-trip synchronously for tests.
          setValue((prev) => applyEditsToText(prev, list));
        }}
        onSelectionChange={setSelection}
      />
    </div>
    </CodeHighlightProvider>
    </I18nProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Harness />);
