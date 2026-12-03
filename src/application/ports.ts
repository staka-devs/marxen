// Narrow application ports (application).
//
// Interface boundary between use cases and concrete adapters. Domain types
// only; no Tauri, DOM, React, or browser globals. The composition root
// injects infrastructure implementations, so presentation never imports
// infrastructure directly and domain/application never pull singletons.

import type {
  CloseAction,
  DatabaseEdit,
  DatabaseSource,
  DatabaseTable,
  CursorUpdate,
  EditorContext,
  DocumentId,
  DocumentSnapshot,
  DocumentLocation,
  GridUpdate,
  ImageData,
  ModeUpdate,
  NvimConfig,
  OpenDocument,
  PasteResult,
  RecoveryEntry,
  SaveRequest,
  SaveResult,
  SearchOptions,
  SearchResults,
  SearchReplaceRequest,
  SearchReplacePlan,
  TextEdit,
  Utf16Range,
  VimInputResult,
  WorkspaceEntry,
  WorkspaceEvent,
  WorkspaceInfo,
  YankCopy,
} from "../contracts/contracts";
import type {
  AiPromptRequest,
  AiProviderConfig,
  AiTestResult,
  CredentialRef,
  AiProviderKind,
  AiStreamEvent,
  AiRunId,
} from "../contracts/ai-contracts";
import type {
  ApproveResult,
  IsolationDiff,
  IsolatedCopyInfo,
  StagedImportOutcome,
  StagedProposal,
} from "../contracts/isolation-contracts";
import type { PromptContext, PromptMode, ProposalText, IsolatedCopyId } from "../contracts/ai-contracts";
import type { ImageResolver } from "../domain/image-sources";
import type { WorkspaceMetadata } from "../contracts/workspace-metadata";

/** Persist layout metadata independently from Rust-owned unsaved recovery. */
export interface WorkspaceMetadataStore {
  /** Read supported metadata, returning null to retain corrupt or newer bytes. */
  load(): WorkspaceMetadata | null;
  /** Store a supported layout without deleting unavailable roots. */
  save(value: WorkspaceMetadata): boolean;
}

/** Revision-aware document gateway owned by the registry transport. */
export interface DocumentGateway {
  /** Select the authoritative whole buffer only while captured native context remains current. */
  selectAll(context: EditorContext): Promise<CursorUpdate>;
  /** Format only a captured native selection at its exact source and revision. */
  formatEditorSelection(cursor: CursorUpdate, beforeText: string, kind: import("../domain/markdown-gui").FormatKind): Promise<DocumentSnapshot>;
  /** Capture authoritative menu data at queue execution. */
  fetchEditorContext(documentId: DocumentId): Promise<EditorContext>;
  /** Run one guarded menu action against the captured native cursor/revision. */
  editorAction(cursor: CursorUpdate, action: EditorAction): Promise<DocumentSnapshot>;
  /** Record an authoritative snapshot (newer-or-equal wins). */
  noteSnapshot(snapshot: DocumentSnapshot): void;
  /** Apply GUI edits serially, resyncing once on stale. */
  applyEdits(request: SaveRequest, edits: TextEdit[], current?: () => boolean): Promise<DocumentSnapshot>;
  /** Commit a locally captured GUI change only against its exact source text. */
  applyGuiEdits(request: SaveRequest, beforeText: string, edits: TextEdit[], selection?: { anchor: number; head: number }): Promise<DocumentSnapshot>;
  /** Insert committed text at the native cursor after queued mode transitions. */
  insertNativeText(documentId: DocumentId, text: string): Promise<DocumentSnapshot>;
  /** Feed keys through real Neovim, binding the revision at execution time. */
  vimInput(documentId: DocumentId, keys: string): Promise<DocumentSnapshot>;
  /** Feed keys natively with copy side effects in queue order. */
  vimInputWithCopy(documentId: DocumentId, keys: string, onCopy: (copy: YankCopy) => Promise<void>): Promise<VimInputResult>;
  /** Route Enter with an optional Markdown hard break at the queued native cursor. */
  routeEditorEnter(documentId: DocumentId, hardBreak: boolean, hasSelection: boolean, onCopy: (copy: YankCopy) => Promise<void>, continueList?: boolean): Promise<VimInputResult>;
  /** Navigate source table cells in Insert mode while preserving actual Tab mappings. */
  routeTableTab(documentId: DocumentId, backwards: boolean, onCopy?: (copy: YankCopy) => Promise<void>): Promise<VimInputResult | { cursor: CursorUpdate }>;
  /** Route one printable char using native mode and optional captured GUI source. */
  routeCharKey(
    documentId: DocumentId,
    key: string,
    range: { start: number; end: number },
    onCopy?: (copy: YankCopy) => Promise<void>,
    beforeText?: string,
  ): Promise<{ action: "vim"; snapshot: DocumentSnapshot; copyReady?: boolean; waiting?: boolean } | { action: "gui"; snapshot: DocumentSnapshot }>;
  /** Apply one captured paste as a single serial task. */
  routeCapturedPaste(
    documentId: DocumentId,
    keyNotation: string | null,
    text: string,
    range: { start: number; end: number },
    beforeText?: string,
    nativeCursor?: boolean,
  ): Promise<{ action: "vim"; snapshot: DocumentSnapshot } | { action: "gui"; snapshot: DocumentSnapshot }>;
  /** Undo through the native stack. */
  undo(documentId: DocumentId): Promise<DocumentSnapshot>;
  /** Redo through the native stack. */
  redo(documentId: DocumentId): Promise<DocumentSnapshot>;
  /** Save at the queued revision. */
  save(request: SaveRequest): Promise<SaveResult>;
  /** Reload from disk. */
  reload(request: SaveRequest): Promise<DocumentSnapshot>;
  /** Rename a document. */
  rename(request: SaveRequest, path: string): Promise<OpenDocument>;
  /** Apply a Neovim config and restart the actor. */
  configure(request: SaveRequest, path: string | null): Promise<NvimConfig>;
  /** Insert a workspace image reference. */
  insertWorkspaceImage(request: SaveRequest, path: string, range: Utf16Range): Promise<DocumentSnapshot>;
  /** Import an external image into a document-relative folder under the given name and insert a reference. */
  importExternalImage(request: SaveRequest, path: string, range: Utf16Range, folder: string, name: string): Promise<PasteResult>;
  /** Paste image bytes into a document-relative folder, replacing the exact range. */
  pasteImage(args: { request: SaveRequest; folder: string; name: string; bytes: Uint8Array; range: Utf16Range }): Promise<PasteResult>;
  /** Fetch the authoritative snapshot. */
  fetchSnapshot(documentId: DocumentId): Promise<DocumentSnapshot>;
  /** Fetch the native mode with revision. */
  fetchMode(documentId: DocumentId): Promise<Omit<ModeUpdate, "documentId">>;
  /** Fetch the native cursor. */
  fetchCursor(documentId: DocumentId): Promise<CursorUpdate>;
  /** Stage a GUI selection, coalescing rapid gestures. */
  stageCursor(documentId: DocumentId, anchor: number, head: number, block?: boolean): Promise<CursorUpdate | null>;
  /** Report an explicit jump at the execution revision. */
  reportCursorNow(documentId: DocumentId, anchor: number, head: number): Promise<CursorUpdate>;
  /** Report a cursor update directly without queueing. */
  reportCursor(update: CursorUpdate): Promise<CursorUpdate>;
  /** Fetch a grid screen batch. */
  fetchGrid(documentId: DocumentId, width?: number, height?: number): Promise<GridUpdate>;
  /** Make a Vim pattern the native last search so `n`/`N` follow the GUI find bar; desktop only. */
  setSearchPattern?(documentId: DocumentId, pattern: string): Promise<void>;
  /** Read the rows of a database view embedded in a document; desktop only. */
  queryDatabase?(documentId: DocumentId, source: DatabaseSource): Promise<DatabaseTable>;
  /** Apply one database view edit and return the refreshed rows; desktop only. */
  editDatabase?(documentId: DocumentId, source: DatabaseSource, edit: DatabaseEdit): Promise<DatabaseTable>;
  /** Convert the document's current text to PDF with pandoc; desktop only. */
  exportPdf?(documentId: DocumentId, destination: string, program: string, args: string[]): Promise<void>;
  /** Fetch the Neovim config state. */
  fetchConfig(documentId: DocumentId): Promise<NvimConfig>;
}
/**
 * Raw document transport port behind the registry use cases.
 *
 * One method per native document command; the registry serializes calls,
 * binds revisions at execution time, and resyncs on stale rejections. The
 * Tauri workspace API satisfies this port structurally, so the composition
 * root injects it directly with no forwarding wrappers.
 */
export interface DocumentTransport {
  /** Retain native ownership received through imports or pushed snapshots. */
  noteSnapshot?(snapshot: DocumentSnapshot): void;
  /** Read native selection, active mappings and the explicit popup opt-in. */
  fetchEditorContext(request: SaveRequest): Promise<EditorContext>;
  /** Copy/cut/paste a native selection guarded against cursor or revision drift. */
  editorClipboard(cursor: CursorUpdate, action: "copy" | "cut" | "paste", location?: DocumentLocation): Promise<DocumentSnapshot>;
  /** Undo/redo native history after atomically validating the requested revision. */
  editorHistory(request: SaveRequest, redo: boolean): Promise<DocumentSnapshot>;
  /** Apply GUI range edits at the given base revision. */
  applyEdits(request: SaveRequest, edits: TextEdit[], expectedCursor?: CursorUpdate): Promise<DocumentSnapshot>;
  /** Feed raw keys through real Neovim. */
  input(request: SaveRequest, keys: string): Promise<DocumentSnapshot>;
  /** Feed keys natively and report yank/copy side effects. */
  inputWithCopy(request: SaveRequest, keys: string): Promise<VimInputResult>;
  /** Fetch the current Neovim mode for a document. */
  fetchMode(documentId: DocumentId, location?: DocumentLocation): Promise<ModeUpdate>;
  /** Check whether an Insert-mode mapping prefix exists. */
  hasMapping(documentId: DocumentId, mode: string, lhs: string, location?: DocumentLocation): Promise<boolean>;
  /** Fetch the authoritative snapshot for a document ID. */
  fetchSnapshot(documentId: DocumentId, location?: DocumentLocation): Promise<DocumentSnapshot>;
  /** Report a GUI selection to the native cursor tracker; `block` installs blockwise Visual. */
  reportCursor(update: CursorUpdate, location?: DocumentLocation, block?: boolean): Promise<CursorUpdate>;
  /** Fetch the last known native cursor for a document. */
  fetchCursor(documentId: DocumentId, location?: DocumentLocation): Promise<CursorUpdate>;
  /** Undo through the native undo stack. */
  undo(documentId: DocumentId, location?: DocumentLocation): Promise<DocumentSnapshot>;
  /** Redo through the native undo stack. */
  redo(documentId: DocumentId, location?: DocumentLocation): Promise<DocumentSnapshot>;
  /** Save the document at the given base revision. */
  saveDocument(request: SaveRequest): Promise<SaveResult>;
  /** Reload the document from disk at the given base revision. */
  reloadDocument(request: SaveRequest): Promise<DocumentSnapshot>;
  /** Rename a Markdown or supported UTF-8 text document, keeping its document ID. */
  renameMarkdown(request: SaveRequest, path: string): Promise<OpenDocument>;
  /** Apply a Neovim config file and restart the buffer actor. */
  configure(request: SaveRequest, path: string | null): Promise<NvimConfig>;
  /** Insert a workspace image reference at the given UTF-16 range. */
  insertWorkspaceImage(request: SaveRequest, path: string, range: Utf16Range): Promise<DocumentSnapshot>;
  /** Copy an external image into a document-relative folder under the given name and insert a reference. */
  importExternalImage(request: SaveRequest, path: string, range: Utf16Range, folder: string, name: string): Promise<PasteResult>;
  /** Paste image bytes into a document-relative folder, replacing the given UTF-16 range. */
  pasteImage(request: SaveRequest, name: string, bytes: Uint8Array, range: Utf16Range, folder: string): Promise<PasteResult>;
  /** Fetch a Neovim grid screen batch. */
  fetchGrid(documentId: DocumentId, width?: number, height?: number): Promise<GridUpdate>;
  /** Set the native last search pattern of one document. */
  setSearchPattern?(documentId: DocumentId, pattern: string, location?: DocumentLocation): Promise<void>;
  /** Read the rows of a document's database view. */
  queryDatabase?(documentId: DocumentId, source: DatabaseSource, location?: DocumentLocation): Promise<DatabaseTable>;
  /** Apply one database view edit for a document. */
  editDatabase?(documentId: DocumentId, source: DatabaseSource, edit: DatabaseEdit, location?: DocumentLocation): Promise<DatabaseTable>;
  /** Convert a document's current text to PDF with pandoc. */
  exportPdf?(documentId: DocumentId, destination: string, program: string, args: string[], location?: DocumentLocation): Promise<void>;
  /** Fetch the current Neovim config state for a document. */
  fetchConfig(documentId: DocumentId, location?: DocumentLocation): Promise<NvimConfig>;
}
/** Explicit native editor-menu actions; no browser history or clipboard state. */
export type EditorAction = "copy" | "cut" | "paste" | "undo" | "redo";

/** Workspace file and recovery gateway over native IPC. */
export interface WorkspaceGateway {
  /** Open a workspace root. */
  openWorkspace(path: string): Promise<WorkspaceInfo>;
  /** Add one independent root while keeping existing documents and buffers. */
  addWorkspace?(path: string): Promise<WorkspaceInfo>;
  /** List every registered root incarnation in stable identifier order. */
  listWorkspaces?(): Promise<WorkspaceInfo[]>;
  /** Remove one clean root incarnation while keeping all other roots. */
  removeWorkspace?(scope: import("../contracts/contracts").RootScope, action: CloseAction): Promise<WorkspaceInfo | null>;
  /** List direct children of a workspace-relative directory. */
  listWorkspace(path?: string, scope?: import("../contracts/contracts").RootScope): Promise<WorkspaceEntry[]>;
  /** List open documents. */
  listDocuments(scope?: import("../contracts/contracts").RootScope): Promise<OpenDocument[]>;
  /** Open a Markdown file. */
  openMarkdown(path: string, scope?: import("../contracts/contracts").RootScope): Promise<OpenDocument>;
  /** Open a plain-text file. */
  openTextFile(path: string, scope?: import("../contracts/contracts").RootScope): Promise<OpenDocument>;
  /** Create a Markdown document. */
  createMarkdown(path: string, text?: string, scope?: import("../contracts/contracts").RootScope): Promise<OpenDocument>;
  /** Create one contained folder under an existing parent without opening a document. */
  createFolder(path: string, scope?: import("../contracts/contracts").RootScope): Promise<WorkspaceEntry>;
  /** Pack a `name.marxen` bundle folder into a chosen `.marxenpack` file; desktop only. */
  exportBundle?(path: string, destination: string, scope?: import("../contracts/contracts").RootScope): Promise<void>;
  /** Unpack a `.marxenpack` into a folder and return the new note's path; desktop only. */
  importBundle?(source: string, folder: string, scope?: import("../contracts/contracts").RootScope): Promise<string>;
  /** Rename a Markdown or supported UTF-8 text document, keeping its document ID. */
  renameMarkdown(request: SaveRequest, path: string): Promise<OpenDocument>;
  /** Rename a workspace image without a document actor, verifying its captured fingerprint. */
  renameImage(source: string, dest: string, fingerprint: string, scope?: import("../contracts/contracts").RootScope): Promise<WorkspaceEntry>;
  /** Rename a workspace folder without moving open descendants or AI working copies. */
  renameFolder(source: string, dest: string, scope?: import("../contracts/contracts").RootScope): Promise<WorkspaceEntry>;
  /** Close a document with an explicit decision. */
  closeDocument(request: SaveRequest, action: CloseAction): Promise<boolean>;
  /** Close an unedited document and move its file to the OS trash; refused if edited since the revision. */
  trashDocument?(request: SaveRequest): Promise<void>;
  /** Native full-text search. */
  searchWorkspace(query: string, options: SearchOptions, root: string): Promise<SearchResults>;
  /** Prepare authoritative match edits only for unchanged searched content and root. */
  planSearchReplacement(request: SearchReplaceRequest): Promise<SearchReplacePlan>;
  /** Poll queued workspace events. */
  pollEvents(scope?: import("../contracts/contracts").RootScope): Promise<WorkspaceEvent[]>;
  /** List crash-recovery entries. */
  listRecovery(scope?: import("../contracts/contracts").RootScope): Promise<RecoveryEntry[]>;
  /** Read the Git branch and working-tree changes of one registered root; desktop only. */
  gitStatus?(scope: import("../contracts/contracts").RootScope): Promise<import("../contracts/contracts").GitStatus>;
  /** Read one reported change's unified diff against HEAD; desktop only. */
  gitDiff?(scope: import("../contracts/contracts").RootScope, path: string, status: string): Promise<string>;
  /** Read one root-relative file's text at HEAD, or null when it is not committed; desktop only. */
  gitHeadText?(scope: import("../contracts/contracts").RootScope, path: string): Promise<string | null>;
  /** Restore a recovery entry. */
  restoreRecovery(documentId: DocumentId): Promise<OpenDocument>;
  /** Discard a recovery entry. */
  discardRecovery(documentId: DocumentId): Promise<void>;
  /** Load a document-relative image. */
  loadImage(documentId: DocumentId, path: string): Promise<ImageData>;
  /** Load a workspace image by path. */
  loadWorkspaceImage(path: string, scope?: import("../contracts/contracts").RootScope): Promise<ImageData>;
  /** Fetch a snapshot for replace flows. */
  fetchSnapshot(documentId: DocumentId): Promise<DocumentSnapshot>;
  /** Fetch a Neovim grid screen batch for the raw view. */
  fetchGrid(documentId: DocumentId, width?: number, height?: number): Promise<GridUpdate>;
}

/** Workspace event subscription with polling fallback. */
export interface WorkspaceEventSource {
  /** Subscribe to pushed events, resolving to an unlisten function. */
  listen(callback: (events: WorkspaceEvent[]) => void): Promise<() => void>;
}

/** AI streaming session with owned cancellation. */
export interface AiPromptSession {
  runId: AiRunId;
  /** Cancel the owned run once and release the listener. */
  stop: () => Promise<void>;
}

/** AI gateway over native IPC and the OS credential store. */
export interface AiGateway {
  /** Start a streaming prompt with early-event buffering. */
  startPrompt(request: AiPromptRequest, onEvent: (event: AiStreamEvent) => void): Promise<AiPromptSession>;
  /** Best-effort cancel without surfacing cancel errors. */
  cancelPromptSafe(stop: () => Promise<void>): Promise<void>;
  /** Answer a pending permission request with the exact chosen option ID. */
  replyPermission(runId: AiRunId, requestId: string, optionId: string): Promise<void>;
  /** ACP presets whose agent command is installed; nothing is launched. Desktop only. */
  installedPresets?(): Promise<string[]>;
  /** Read credential presence for a provider. */
  getCredentialState(kind: AiProviderKind): Promise<CredentialRef>;
  /** Store a secret in the OS store. */
  setCredential(kind: AiProviderKind, secret: string): Promise<void>;
  /** Delete a secret from the OS store. */
  deleteCredential(kind: AiProviderKind): Promise<void>;
  /** Test a provider connection. */
  testConnection(config: AiProviderConfig, live: boolean): Promise<AiTestResult>;
}

/** Isolation staging gateway pinned by Rust until settlement. */
export interface IsolationGateway {
  /** Register contexts as an isolated copy. */
  createCopy(contexts: PromptContext[]): Promise<IsolatedCopyInfo>;
  /** Fetch diffs with drift detection for a copy. */
  fetchDiff(copyId: IsolatedCopyId): Promise<IsolationDiff[]>;
  /** List new agent-created Markdown files for import. */
  fetchNewFiles(copyId: IsolatedCopyId): Promise<import("../contracts/isolation-contracts").StagedNewFile[]>;
  /** Import staged files into the approved copy's original workspace. */
  importNewFiles(copyId: IsolatedCopyId, files: Array<{ rel: string; content: string }>): Promise<StagedImportOutcome[]>;
  /** Stage a validated proposal into the copy. */
  stageProposal(copyId: IsolatedCopyId, proposal: ProposalText, mode: PromptMode): Promise<StagedProposal>;
  /** Approve and apply the staged copy with scoped rollback. */
  approveCopy(copyId: IsolatedCopyId): Promise<ApproveResult>;
  /** Reject the staged copy without touching disk. */
  rejectCopy(copyId: IsolatedCopyId): Promise<void>;
  /** Cancel the copy after runs settle. */
  cancelCopy(copyId: IsolatedCopyId): Promise<void>;
}

/** Runtime status gateway for Neovim connectivity. */
export interface RuntimeGateway {
  /** Read the native runtime status, or disconnected in the browser. */
  readStatus(): Promise<import("../contracts/contracts").RuntimeStatus>;
}

/** Native dialog gateway for folder and config pickers. */
export interface DialogGateway {
  /** Native folder picker; null when cancelled or unavailable. */
  pickFolder(title?: string): Promise<string | null>;
  /** Native config-file picker; name validated by the caller. */
  pickConfigFile(title?: string): Promise<string | null>;
  /** Native picker for a `.marxenpack` to import; null when cancelled. */
  pickPack?(title: string): Promise<string | null>;
  /** Native save dialog for an exported `.marxenpack`; null when cancelled. */
  pickPackDestination?(title: string, defaultName: string): Promise<string | null>;
  /** Native save dialog for an exported PDF; null when cancelled. */
  pickPdfDestination?(title: string, defaultName: string): Promise<string | null>;
  /** Native warning with continue/cancel buttons; true only when the user continues. */
  confirm?(message: string, okLabel: string, cancelLabel: string): Promise<boolean>;
}

/** Native file-drop subscription. */
export interface DropGateway {
  /** Subscribe to native drag-drop events. */
  listen(onDrop: (drop: { position: { x: number; y: number }; paths: string[] }) => void): Promise<() => void>;
}

/** Clipboard gateway owned by Rust after async formatting. */
export interface ClipboardGateway {
  /** Copy a yank through Rust unless `allow` declines its byte size; false when declined. */
  copyYank(copy: YankCopy, documentId: string, allow?: (bytes: number) => Promise<boolean>): Promise<boolean>;
  /** UTF-8 size of the native clipboard text, read before a paste. */
  textBytes(): Promise<number>;
}

/** Finished chat conversations kept across restarts (Issue #128). */
export interface ChatHistoryStore {
  /** Load stored conversations, or none when storage is missing or corrupt. */
  load(): import("../domain/conversation/ai-conversation").ChatConversation[];
  /** Persist the storable part of the conversations; false when storage refused. */
  save(conversations: import("../domain/conversation/ai-conversation").ChatConversation[]): boolean;
}

/** Non-secret AI profile store. */
export interface AiProfileStore {
  /** Load the sanitized profile or defaults. */
  load(): import("../domain/ai-profile").AiProfile;
  /** Persist a sanitized profile; failures stay silent. */
  save(profile: import("../domain/ai-profile").AiProfile): void;
}

/** Non-secret named API connection store. */
export interface ApiConnectionStore {
  /** Load the sanitized connection list or an empty list. */
  load(): import("../domain/ai-connections").ApiConnectionList;
  /** Persist a sanitized connection list, reporting success. */
  save(list: import("../domain/ai-connections").ApiConnectionList): boolean;
  /** Report whether stored bytes are present but unusable and must be retained. */
  inspect(): { corrupted: boolean };
}

/** Per-connection credential gateway over native IPC and the OS credential store. */
export interface ApiConnectionGateway {
  /** Read credential presence for one named connection. */
  getConnectionCredentialState(connectionId: import("../contracts/ai-contracts").ApiConnectionId): Promise<import("../contracts/ai-contracts").ConnectionCredentialRef>;
  /** Store a secret for one named connection in the OS store. */
  setConnectionCredential(connectionId: import("../contracts/ai-contracts").ApiConnectionId, secret: string): Promise<void>;
  /** Delete the secret of one named connection from the OS store. */
  deleteConnectionCredential(connectionId: import("../contracts/ai-contracts").ApiConnectionId): Promise<void>;

}

/** View-only editor preferences store. */
export interface EditorPreferencesStore {
  /** Load normalized preferences or defaults. */
  load(): import("../domain/editor-preferences").EditorPreferences;
  /** Persist normalized preferences, reporting success. */
  save(preferences: import("../domain/editor-preferences").EditorPreferences): boolean;
}

/** Image byte loader with per-document scoping. */
export interface ImageLoader {
  /** Invalidate cached URLs and pending reads after workspace paths change. */
  invalidate(): void;
  /** Resolve a relative source to a displayable URL or null. */
  resolve(documentId: string, src: string, signal: AbortSignal): Promise<string | null>;
  /** Shared resolver factory for the active document. */
  forDocument(documentId: string): ImageResolver;
}
