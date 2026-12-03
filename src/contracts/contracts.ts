// Generated from src-tauri/src/contracts/mod.rs. Run npm run contracts:generate.
// Do not edit by hand. Global offsets count UTF-16 code units; ranges are [start, end).
export type DocumentId = string;
export type RootId = string;
export type RootScope = { rootId: RootId, generation: string, };
export type DocumentLocation = { scope: RootScope, path: string | null, position: number, };
export type RootEvent = { scope: RootScope, event: WorkspaceEvent, };
export type Revision = number;
export type Utf16Offset = number;
export type Utf8ByteOffset = number;
export type DocumentSnapshot = {
/**
 * Absent only for standalone actors and legacy recovery v1 snapshots.
 */
location?: DocumentLocation, documentId: DocumentId, revision: Revision, text: string, dirty: boolean, };
export type Utf16Range = { start: Utf16Offset, end: Utf16Offset, };
export type TextEdit = { range: Utf16Range, text: string, };
export type EditSource = "gui" | "neovim" | "ai";
export type EditRequest = { documentId: DocumentId, baseRevision: Revision, source: EditSource, edits: Array<TextEdit>, };
export type SaveRequest = {
/**
 * Internal standalone actors may omit this; document IPC requires a location.
 */
location?: DocumentLocation, documentId: DocumentId, baseRevision: Revision, };
export type SaveResult = { documentId: DocumentId, revision: Revision, dirty: boolean, };
export type CursorUpdate = { documentId: DocumentId, revision: Revision, anchor: Utf16Offset, head: Utf16Offset, };
export type EditorMapping = { lhs: string, rhs: string, };
export type EditorPresentation = {
/**
 * True only when Neovim permits modification and the buffer is not marked read-only.
 */
editable: boolean, selectionToolbar: boolean, mappings: Array<EditorMapping>, };
export type EditorContext = { cursor: CursorUpdate, mode: VimMode, presentation: EditorPresentation, };
export type VimMode = "normal" | "insert" | "replace" | "visual" | "visual_line" | "visual_block" | "command_line" | "terminal";
export type VimCommandLine = { text: string, cursor: number, };
export type VimCompletionItem = { word: string, kind: string, menu: string, };
export type VimCompletion = { items: Array<VimCompletionItem>, selected: number | null, };
export type QuickfixEntry = { path: string, line: number, col: number, text: string, };
export type QuickfixList = { items: Array<QuickfixEntry>, total: number, };
export type ExReport = { command: string, text: string, };
export type SearchCount = { current: number, total: number, exact: boolean, };
export type ModeUpdate = { documentId: DocumentId, revision: Revision, mode: VimMode,
/**
 * Native command line, including its prompt and UTF-16 cursor position.
 */
commandLine?: VimCommandLine,
/**
 * Native completion popup (command-line Tab and friends), if visible.
 */
completion?: VimCompletion,
/**
 * Fresh quickfix results from a command-line search, taken once.
 */
quickfix?: QuickfixList,
/**
 * One command-line execution report (`:s`, `:g`, `/`), taken once.
 */
exReport?: ExReport,
/**
 * Current `/` match position, refreshed on search navigation.
 */
searchCount?: SearchCount,
/**
 * Last native Ex output or error, without interpreting Vimscript in the GUI.
 */
message?: string,
/**
 * Application commands requested by the user's Vim mappings.
 */
commands?: Array<string>,
/**
 * Neovim holds typed keys that may still become a mapping (`timeoutlen`).
 */
waiting?: boolean, };
export type DocumentEvent = { "type": "snapshot", "payload": DocumentSnapshot } | { "type": "saved", "payload": SaveResult } | { "type": "cursor", "payload": CursorUpdate } | { "type": "mode", "payload": ModeUpdate };
export type ConnectionState = "disconnected" | "connecting" | "connected" | "error";
export type RuntimeStatus = { contractVersion: number, connection: ConnectionState, detail: string, };
export type ContractError = { "code": "invalid_document_id" } | { "code": "wrong_document" } | { "code": "stale_revision", expected: Revision, received: Revision, } | { "code": "revision_exhausted" } | { "code": "offset_out_of_bounds" } | { "code": "split_surrogate_pair" } | { "code": "not_utf8_boundary" } | { "code": "reversed_range" } | { "code": "overlapping_edits" } | { "code": "empty_edits" };
export type WorkspaceError = { "code": "unknown_root" } | { "code": "stale_root" } | { "code": "wrong_owner" } | { "code": "stale_location" } | { "code": "invalid_path" } | { "code": "outside_workspace" } | { "code": "not_markdown" } | { "code": "not_text" } | { "code": "folder_open_documents" } | { "code": "folder_working_copy" } | { "code": "invalid_utf8" } | { "code": "already_exists" } | { "code": "not_found" } | { "code": "no_workspace" } | { "code": "unknown_document" } | { "code": "unsaved_changes", snapshot: DocumentSnapshot, } | { "code": "conflict", path: string, } | { "code": "io", detail: string, } | { "code": "neovim", detail: string, } | { "code": "contract", error: ContractError, } | { "code": "invalid_image" } | { "code": "search_pattern" } | { "code": "stale_search" } | { "code": "search_incomplete" };
export type WorkspaceInfo = { scope: RootScope, root: string, };
export type WorkspaceFileKind = "markdown" | "text" | "image";
export type WorkspaceEntry = { path: string, name: string, directory: boolean, markdown: boolean, kind?: WorkspaceFileKind, };
export type OpenDocument = { path: string | null, snapshot: DocumentSnapshot, };
export type SearchMatch = { location?: DocumentLocation, scope?: RootScope, path: string, documentId: DocumentId | null, revision: Revision | null, range: Utf16Range, line: number, preview: string,
/**
 * Visible portion of this match, relative to the bounded preview in UTF-16.
 */
previewRange: Utf16Range,
/**
 * Fingerprint of the complete searched text, including closed files.
 */
contentToken: string, };
export type SearchOptions = { caseSensitive: boolean, wholeWord: boolean, regex: boolean, };
export type SearchLimit = "matches" | "file_bytes" | "workspace_bytes" | "files" | "time";
export type SearchResults = { matches: Array<SearchMatch>, limit: SearchLimit | null, };
export type SearchReplaceRequest = { location?: DocumentLocation, documentId?: DocumentId, scope?: RootScope, root: string, path: string, query: string, options: SearchOptions, replacement: string, contentToken: string, revision: Revision | null,
/**
 * Null plans all matches in this unchanged file; otherwise selects the exact hit.
 */
range: Utf16Range | null, };
export type SearchReplacePlan = { document: OpenDocument, edits: Array<TextEdit>, };
export type CloseAction = "save" | "discard" | "cancel";
export type RecoveryEntry = { location: DocumentLocation, documentId: DocumentId, path: string | null, revision: Revision, conflict: boolean, };
export type WorkspaceEvent = { "type": "external_change", "payload": { documentId: DocumentId, path: string, dirty: boolean, deleted: boolean, } } | { "type": "snapshot", "payload": DocumentSnapshot } | { "type": "saved", "payload": SaveResult } | { "type": "error", "payload": { documentId: DocumentId, error: WorkspaceError, } };
export type ImageData = { mime: string, bytes: Array<number>, fingerprint: string, };
export type PasteResult = { path: string, snapshot: DocumentSnapshot, };
export type NvimConfig = { path: string | null, errors: Array<string>,
/**
 * Copy selectors read from the active vimrc. Values use Neovim key
 * notation (for example `<F6>`), so the shell can compare them with its
 * serialized DOM key events without inventing a second mapping language.
 */
copyKeys: { [key in string]: string },
/**
 * Normal-mode keys mapped to `:Marxen <command>` in Neovim key notation
 * (for example `<Space>f` to `hints`); the GUI runs them outside the editor too.
 */
appKeys: { [key in string]: string }, };
export type CopyFormat = "markdown" | "text" | "rich" | "html";
export type YankCopy = { format: CopyFormat,
/**
 * Exact native TextYankPost contents, including linewise newlines.
 */
text: string, };
export type VimInputResult = { snapshot: DocumentSnapshot, copy: YankCopy | null, copyReady: boolean, };
export type GridUpdate = { documentId: DocumentId, revision: Revision, updates: unknown[], };
export type GitChange = { path: string,
/**
 * Porcelain code: `M` modified, `A` added, `D` deleted, `R` renamed, `U` conflicted, `?` untracked.
 */
status: string, };
export type GitStatus = { repository: boolean, branch: string | null, changes: Array<GitChange>, };
export type DatabaseSource = { "kind": "folder", path: string, } | { "kind": "sqlite", path: string, table: string, schema: string | null, };
export type DatabaseEdit = { "kind": "addRow" } | { "kind": "deleteRow", id: string, } | { "kind": "setCell", id: string, column: string, value: string, } | { "kind": "addColumn", name: string, columnType: string, } | { "kind": "renameColumn", column: string, name: string, } | { "kind": "deleteColumn", column: string, } | { "kind": "changeColumnType", column: string, columnType: string, };
export type DatabaseColumn = { name: string, editable: boolean,
/**
 * Declared SQLite type (`TEXT`, `DATE`, `INTEGER`, ...); empty for note folders.
 */
kind: string, };
export type DatabaseRow = { id: string, cells: { [key in string]: string }, path: string | null, };
export type DatabaseTable = { columns: Array<DatabaseColumn>, rows: Array<DatabaseRow>, truncated: boolean, };
