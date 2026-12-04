import { localizedFailure } from "../../../domain/localization";
import type { LocalizedText } from "../../../contracts/localization";
import { useI18n } from "../../i18n/I18nProvider";
// Workspace lifecycle, search, events, and native views (presentation).
//
// Owns workspace entries and roots, crash-recovery restore (create and rename
// dialogs live in useEntryDialogs),
// revision-aware search and replace, pushed workspace events with polling
// fallback, Neovim runtime status, raw grid screens, and Neovim config
// application. All native access arrives via injected ports and the document
// session, so this hook never imports infrastructure directly.

import { useCallback, useEffect, useRef, useState } from "react";
import type { RecoveryEntry, RuntimeStatus, SearchOptions, SearchLimit, WorkspaceEntry, WorkspaceEvent, WorkspaceInfo, RootScope, CloseAction } from "../../../contracts/contracts";
import { sameRoot } from "../../../domain/document-location";
import { imageTabId } from "../../../domain/workspace-roots";
import { isMarkdownPath } from "../../../domain/workspace-files";
import type { PersistedTab, WorkspaceMetadata } from "../../../contracts/workspace-metadata";
import type { ExplorerTarget } from "../../../contracts/workbench";
import type { SearchHitItem } from "../../../domain/search-hit";
import { docFromOpen, type OpenDoc } from "../../../application/document/document-helpers";
import { workspaceErrorText } from "../../../domain/document-errors";
import type {
  DialogGateway,
  WorkspaceMetadataStore,
  RuntimeGateway,
  WorkspaceEventSource,
  WorkspaceGateway,
} from "../../../application/ports";
import type { DocumentSession } from "./useDocumentSession";
import { useWorkspaceSearch } from "./useWorkspaceSearch";
import { useNeovimConfig } from "./useNeovimConfig";
import { useNeovimScreen } from "./useNeovimScreen";
import { useEntryDialogs } from "./useEntryDialogs";
import type { NvimGridState } from "../../../domain/coordinates/grid";

/** Injected ports for workspace lifecycle, search, events, and views. */
interface WorkspaceArgs {
  /** True on desktop; the browser demo searches local samples only. */
  desktop: boolean;
  /** Layout persistence, separate from native unsaved recovery. */
  metadataStore?: WorkspaceMetadataStore;
  /** Surface a notice without importing shell state. */
  notify: (message: LocalizedText | null) => void;
  /** Document session owning docs, tabs, selections, and snapshots. */
  session: DocumentSession;
  /** Workspace file gateway for entries, files, search, and recovery. */
  workspaceGateway?: WorkspaceGateway;
  /** Pushed workspace event subscription with polling fallback. */
  eventSource?: WorkspaceEventSource;
  /** Runtime connectivity status gateway. */
  runtimeGateway?: RuntimeGateway;
  /** Native folder and config pickers. */
  dialogGateway?: DialogGateway;
  /** Whether the raw Neovim grid view is visible. */
  showRaw: boolean;
  /** Whether the settings dialog is open (refreshes config display). */
  settingsOpen: boolean;
  /** Vim key router for raw grid input. */
  routeVimKeys: (id: string, keys: string) => Promise<void>;
  /** Called after a workspace opens so the shell can reset folder UI. */
  onWorkspaceOpened?: () => void;
  /** Ask before appending `.md` to a new file name without it. */
  confirmMarkdownExtension?: boolean;
}

/** Workspace lifecycle state and operations. */
interface Workspace {
  roots: WorkspaceInfo[];
  entriesByRoot: Record<string, WorkspaceEntry[]>;
  missingRoots: string[];
  removingRoot: WorkspaceInfo | null;
  /** Add an independent folder while retaining existing buffers and tabs. */
  addWorkspaceFolder: (path: string) => Promise<void>;
  /** Pick an independent folder to add. */
  pickFolderAndAdd: () => Promise<void>;
  /** Ask for a root-wide removal decision. */
  beginRemoveRoot: (scope: RootScope) => void;
  /** Resolve root removal without dropping tabs on cancellation or save failure. */
  resolveRemoveRoot: (action: CloseAction) => Promise<void>;
  busy: boolean;
  generation: number;
  refreshing: boolean;
  entryKind: "file" | "folder" | "bundle";
  createdTarget: ExplorerTarget | null;
  /** Capture a relative tree location in the current root generation. */
  targetFor: (path?: string, directory?: boolean, kind?: WorkspaceEntry["kind"], scope?: RootScope) => ExplorerTarget;
  /** Check that a captured target still belongs to this root session. */
  isTargetCurrent: (target: ExplorerTarget) => boolean;
  /** Recheck lifecycle availability synchronously before executing an operation. */
  canOperate: () => boolean;
  /** Open a contextual creation dialog under its captured parent. */
  beginCreate: (target: ExplorerTarget, folder?: boolean | "bundle") => void;
  /** Pack the bundle at a tree target into a file the user chooses. */
  exportBundle: (target: ExplorerTarget) => Promise<void>;
  /** Unpack a chosen `.marxenpack` beside a tree target and open it. */
  importBundle: (target: ExplorerTarget) => Promise<void>;
  /** Open a captured text, image, or folder rename dialog. */
  beginRename: (target: ExplorerTarget) => Promise<void>;
  /** Refresh the tree while preserving authoritative dirty buffers. */
  refreshEntries: () => Promise<void>;
  /** Open workspace root, or null when no folder is open. */
  wsRoot: string | null;
  /** Replace the workspace root. */
  setWsRoot: React.Dispatch<React.SetStateAction<string | null>>;
  /** Flat workspace entries for the tree. */
  entries: WorkspaceEntry[];
  /** Replace the workspace entries. */
  setEntries: React.Dispatch<React.SetStateAction<WorkspaceEntry[]>>;
  /** Crash-recovery entries for the banner. */
  recovery: RecoveryEntry[];
  /** Search query for registry and local search. */
  searchQuery: string;
  /** Replace the search query. */
  setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  /** Native search options wired to the real panel. */
  searchOptions: SearchOptions;
  /** Update native matching flags and invalidate obsolete work. */
  setSearchOptions: (options: SearchOptions) => void;
  /** Localized native query errors. */
  searchError: string | null;
  /** Explicit incomplete result reason. */
  searchLimit: SearchLimit | null;
  /** Whether native results can authorize actions. */
  resultsReady: boolean;
  /** Whether a serialized replacement is active. */
  replacing: boolean;
  /** Registry search hits for the panel. */
  registryHits: SearchHitItem[];
  /** Whether a debounced registry search is in flight. */
  searching: boolean;
  /** Replacement text for search-and-replace. */
  replaceText: string;
  /** Replace the replacement text. */
  setReplaceText: React.Dispatch<React.SetStateAction<string>>;
  /** Local demo hits for the browser search panel. */
  localHits: SearchHitItem[];
  /** Native runtime status for the footer. */
  runtime: RuntimeStatus | null;
  /** Raw Neovim grid state for the raw view. */
  nvimGrid: NvimGridState | null;
  /** Grid revision for display. */
  gridRev: number | null;
  /** Neovim config file path input. */
  configPath: string;
  /** Replace the config path input. */
  setConfigPath: React.Dispatch<React.SetStateAction<string>>;
  /** Config validation or apply errors. */
  configError: string | null;
  /** Whether a config apply is in flight. */
  applyingConfig: boolean;
  /** Current applied config path display. */
  currentConfig: string | null;
  /** Copy format key selectors from the native config. */
  copyKeys: Record<string, string>;
  /** Normal-mode `:Marxen` mappings from the native config, run outside the editor too. */
  appKeys: Readonly<Record<string, string>>;
  /** New-file dialog visibility. */
  newFileOpen: boolean;
  /** Replace the new-file dialog visibility. */
  setNewFileOpen: React.Dispatch<React.SetStateAction<boolean>>;
  /** New-file path input. */
  newFilePath: string;
  /** Replace the new-file path input. */
  setNewFilePath: React.Dispatch<React.SetStateAction<string>>;
  /** Document ID or `image:`/`folder:` source awaiting rename, if any. */
  renameDoc: string | null;
  /** Replace the rename target. */
  setRenameDoc: React.Dispatch<React.SetStateAction<string | null>>;
  /** Rename destination input. */
  renamePath: string;
  /** Replace the rename destination input. */
  setRenamePath: React.Dispatch<React.SetStateAction<string>>;
  /** Load all workspace entries recursively up to 2000 items. */
  loadEntries: () => Promise<WorkspaceEntry[]>;
  /** Refresh crash-recovery entries or notice on failure. */
  refreshRecovery: () => Promise<void>;
  /** Open a workspace root and load entries, docs, and recovery. */
  openWorkspaceFolder: (path: string) => Promise<void>;
  /** Pick a folder natively and open it, staying read-only in browser. */
  pickFolderAndOpen: () => Promise<void>;
  /** Create a Markdown file from the dialog path and open it. */
  createFile: (extension?: "append" | "keep") => Promise<void>;
  /** A new file name awaiting the `.md` decision, when confirmation is on. */
  markdownPrompt: { path: string; withExtension: string } | null;
  /** Resolve the `.md` decision: append it, keep the typed name, or cancel. */
  resolveMarkdownPrompt: (choice: "append" | "keep" | "cancel") => void;
  /** Rename the dialog target keeping document IDs and updating tabs. */
  renameFile: () => Promise<void>;
  /** Restore or discard a crash-recovery entry by ID. */
  restoreEntry: (documentId: string, discard: boolean) => Promise<void>;
  /** Jump to a search hit opening the document when needed. */
  jumpToHit: (hit: SearchHitItem) => Promise<void>;
  /** Replace one hit revision-aware with resync on stale. */
  replaceOne: (hit: SearchHitItem) => Promise<void>;
  /** Replace all registry hits per file with chained revisions. */
  replaceAllMatches: () => Promise<void>;
  /** Refresh Neovim runtime status with error fallback. */
  refreshRuntime: () => void;
  /** Forward raw grid keys through Vim routing. */
  handleRawGridKeys: (keys: string) => void;
  /** Refetch the Neovim grid screen resetting rows. */
  handleRawGridRefresh: () => void;
  /** Apply a Neovim config restarting the actor with Undo reset. */
  applyConfig: (path?: string) => Promise<void>;
}

/**
 * Own workspace lifecycle: entries, files, search, events, runtime, grid.
 *
 * Returns workspace state plus file, search, event, and view operations;
 * the document session keeps docs and tabs, composed through explicit ports.
 */
export function useWorkspace(args: WorkspaceArgs): Workspace {
  const { t, message } = useI18n();
  const { desktop, metadataStore, notify, session, workspaceGateway, eventSource, runtimeGateway, dialogGateway, showRaw, settingsOpen, routeVimKeys, onWorkspaceOpened, confirmMarkdownExtension = false } = args;
  const setNotice = notify;
  const {
    registry,
    setDocs,
    docsRef,
    activeRef,
    setTabs,
    setActiveId,
    activeId,
    active,
    mergeSnapshot,
    setExternalByDoc,
  } = session;

  const [wsRoot, setWsRootState] = useState<string | null>(null);
  const [roots, setRoots] = useState<WorkspaceInfo[]>([]);
  const rootsRef = useRef<WorkspaceInfo[]>([]);
  const [entriesByRoot, setEntriesByRoot] = useState<Record<string, WorkspaceEntry[]>>({});
  const [missingRoots, setMissingRoots] = useState<string[]>([]);
  const [removingRoot, setRemovingRoot] = useState<WorkspaceInfo | null>(null);
  const layoutStarted = useRef(false);
  const layoutLoading = useRef(desktop && !!metadataStore);
  const [layoutReady, setLayoutReady] = useState(false);
  const retainedLayout = useRef<WorkspaceMetadata | null>(null);
  const unavailableTabs = useRef<PersistedTab[]>([]);
  const search = useWorkspaceSearch({ desktop, root: wsRoot, roots, gateway: workspaceGateway, session, notify });
  /** Publish native owners before asynchronous opens can settle. */
  const updateRoots = useCallback((next: WorkspaceInfo[]) => { rootsRef.current = next; session.configureRoots(next); setRoots(next); }, [session.configureRoots]);
  /** Fence search work before changing workspace identity. */
  const setWsRoot = useCallback((value: React.SetStateAction<string | null>) => { search.invalidate(); setWsRootState(value); }, [search.invalidate]);
  const rootRef = useRef<string | null>(null);
  const generation = useRef(0);
  const listing = useRef(0);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  /** Mark the workspace busy in the ref read synchronously and in rendered state. */
  const setWorking = useCallback((on: boolean) => { busyRef.current = on; setBusy(on); }, []);
  const [refreshing, setRefreshing] = useState(false);
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const [recovery, setRecovery] = useState<RecoveryEntry[]>([]);
  const config = useNeovimConfig({ session, notify, settingsOpen });
  const screen = useNeovimScreen({ desktop, runtimeGateway, workspaceGateway, wsRoot, activeId, revision: active?.revision, showRaw, activeRef, routeVimKeys, notify });
  const { refreshRuntime } = screen;

  /** List every root separately, rejecting listings from a changed lifecycle. */
  const loadEntries = useCallback(async (): Promise<WorkspaceEntry[]> => {
    const epoch = generation.current;
    const ticket = ++listing.current;
    const next: Record<string, WorkspaceEntry[]> = {};
    for (const owner of rootsRef.current) {
      const initial = await workspaceGateway!.listWorkspace("", owner.scope);
      if (epoch !== generation.current) return [];
      const all = [...initial];
      const queue = initial.filter((entry) => entry.directory).map((entry) => entry.path);
      const seen = new Set(queue);
      while (queue.length && all.length < 2000) {
        const dir = queue.shift()!;
        try {
          const children = await workspaceGateway!.listWorkspace(dir, owner.scope);
          if (epoch !== generation.current) return [];
          all.push(...children.slice(0, 2000 - all.length));
          for (const child of children) if (child.directory && !seen.has(child.path)) { seen.add(child.path); queue.push(child.path); }
        } catch { /* Keep unreadable directory rows available. */ }
      }
      next[owner.scope.rootId] = all;
    }
    const first = next[rootsRef.current[0]?.scope.rootId] ?? [];
    if (epoch === generation.current && ticket === listing.current) { setEntriesByRoot(next); setEntries(first); }
    return first;
  }, [workspaceGateway]);

  /** Capture an explicit root and relative path before focus changes. */
  const targetFor = useCallback((path = "", directory = true, kind?: WorkspaceEntry["kind"], scope?: RootScope): ExplorerTarget => ({ rootId: (scope ?? rootsRef.current[0]?.scope)?.rootId ?? "", generation: generation.current, path, directory, kind }), []);
  /** Reject removed or replaced tree sessions, including pending dialogs. */
  const isTargetCurrent = useCallback((target: ExplorerTarget) => target.generation === generation.current && rootsRef.current.some((root) => root.scope.rootId === target.rootId), []);
  /** Resolve the native incarnation captured by an explorer target. */
  const scopeFor = useCallback((target: ExplorerTarget) => rootsRef.current.find((root) => root.scope.rootId === target.rootId)?.scope, []);
  /** Recheck native lifecycle availability synchronously before every invocation. */
  const canOperate = useCallback(() => desktop && !!registry && !!workspaceGateway && !busyRef.current && !layoutLoading.current, [desktop, registry, workspaceGateway]);
  /** Refresh only the tree, preserving buffers and discarding results from replaced roots. */
  const refreshEntries = useCallback(async () => {
    if (!canOperate() || !rootRef.current) return;
    const epoch = generation.current;
    setRefreshing(true);
    try { await loadEntries(); }
    catch (cause) { if (epoch === generation.current) setNotice(localizedFailure(cause, workspaceErrorText)); }
    finally { if (epoch === generation.current) setRefreshing(false); }
  }, [canOperate, loadEntries, notify]);
  const { closeEntryDialogs, ...entryDialogs } = useEntryDialogs({ session, workspaceGateway, dialogGateway, notify, confirmMarkdownExtension, lifecycle: { generation, rootsRef, setWorking, canOperate, isTargetCurrent, scopeFor, targetFor, loadEntries } });

  /** Refresh crash-recovery entries or notice on failure, hiding already-open documents. */
  const refreshRecovery = useCallback(async () => {
    if (!registry) return;
    try {
      const groups = await Promise.all(rootsRef.current.map((root) => workspaceGateway!.listRecovery(root.scope)));
      // Restored checkpoints stay on disk while their document is open; listing
      // them again would offer 復元する for an open document and fail with
      // AlreadyExists. Hide open documents so the dialog only offers
      // unrestored entries, matching silent hot-exit restoration.
      const open = new Set(Object.keys(docsRef.current));
      setRecovery(groups.flat().filter((entry) => !open.has(entry.documentId)));
    } catch (cause) {
      setNotice(localizedFailure(cause, workspaceErrorText));
    }
  }, [registry, workspaceGateway, notify]);

  /** Open a workspace root and load entries, docs, and recovery. */
  const registerFolder = useCallback(
    async (path: string, additive = false): Promise<WorkspaceInfo | null> => {
      if (busyRef.current) return null;
      if (!registry) {
        setNotice(message("ブラウザ表示では編集できません。デスクトップで開いてください。"));
        return null;
      }
      const trimmed = path.trim();
      if (trimmed === "") {
        setNotice(message("フォルダーの絶対パスを入力してください。"));
        return null;
      }
      search.suspend();
      const epoch = ++generation.current;
      setWorking(true); setRefreshing(false);
      closeEntryDialogs();
      let registered: WorkspaceInfo | null = null;
      try {
        const info = await (additive ? workspaceGateway!.addWorkspace!(trimmed) : workspaceGateway!.openWorkspace(trimmed));
        if (epoch !== generation.current) return null;
        registered = info;
        setMissingRoots((previous) => previous.filter((root) => root !== trimmed && root !== info.root));
        updateRoots(additive ? [...rootsRef.current, info] : [info]);
        rootRef.current = rootsRef.current[0].root;
        setWsRoot(rootRef.current);
        onWorkspaceOpened?.();
        await loadEntries();
        const recovery = await workspaceGateway!.listRecovery(info.scope);
        let recoveryError: unknown = null;
        const existing = await workspaceGateway!.listDocuments(info.scope);
        for (const entry of recovery) {
          if (existing.some((doc) => doc.snapshot.documentId === entry.documentId || (entry.path !== null && doc.path === entry.path))) continue;
          try { await workspaceGateway!.restoreRecovery(entry.documentId); }
          catch (cause) { recoveryError = cause; }
        }
        const open = await workspaceGateway!.listDocuments(info.scope);
        if (epoch !== generation.current) return null;
        const next: Record<string, OpenDoc> = {};
        for (const doc of open) {
          if (registry) registry.noteSnapshot(doc.snapshot);
          next[doc.snapshot.documentId] = docFromOpen(doc);
        }
        setDocs((previous) => additive ? { ...previous, ...next } : next);
        if (!additive) {
          session.setImageTabs({});
          setTabs(open.map((doc) => doc.snapshot.documentId));
          setActiveId(open.map((doc) => doc.snapshot.documentId)[0] ?? null);
          setExternalByDoc({});
        }
        await refreshRecovery();
        setNotice(recoveryError === null ? null : localizedFailure(recoveryError, workspaceErrorText));
        return info;
      } catch (cause) {
        setNotice(localizedFailure(cause, workspaceErrorText));
        return registered;
      } finally {
        setWorking(false);
        search.resume();
      }
    },
    [registry, workspaceGateway, loadEntries, refreshRecovery, setDocs, setTabs, setActiveId, setExternalByDoc, onWorkspaceOpened, notify, updateRoots, session.setImageTabs],
  );

  /** Replace the workspace through the native unsaved-buffer guard. */
  const openWorkspaceFolder = useCallback(async (path: string) => { await registerFolder(path); }, [registerFolder]);
  /** Add a root without replacing documents, images, tabs, or selections. */
  const addWorkspaceFolder = useCallback(async (path: string) => { if (workspaceGateway?.addWorkspace) await registerFolder(path, true); }, [registerFolder, workspaceGateway]);
  /** Pick an independent folder without altering the active tab. */
  const pickFolderAndAdd = useCallback(async () => {
    if (!canOperate() || !workspaceGateway?.addWorkspace) return;
    const path = await dialogGateway?.pickFolder(t("ワークスペースにフォルダーを追加"));
    if (path) await addWorkspaceFolder(path);
  }, [canOperate, workspaceGateway, dialogGateway, t, addWorkspaceFolder]);
  /** Offer a root-wide decision while leaving every native buffer alive. */
  const beginRemoveRoot = useCallback((scope: RootScope) => {
    if (canOperate() && workspaceGateway?.removeWorkspace) setRemovingRoot(rootsRef.current.find((root) => sameRoot(root.scope, scope)) ?? null);
  }, [canOperate, workspaceGateway]);
  /** Commit removal on native acknowledgement; failures retain roots and every tab. */
  const resolveRemoveRoot = useCallback(async (action: CloseAction) => {
    const owner = removingRoot;
    if (action === "cancel") { setRemovingRoot(null); return; }
    if (!owner || !canOperate() || !workspaceGateway?.removeWorkspace) return;
    setWorking(true); search.suspend(); ++generation.current;
    try {
      const removed = await workspaceGateway.removeWorkspace(owner.scope, action);
      if (!removed) return;
      const removedIds = new Set(Object.values(docsRef.current).filter((doc) => sameRoot(doc.location?.scope, owner.scope)).map((doc) => doc.documentId));
      for (const id of session.tabs) if (sameRoot(session.imageScope(id), owner.scope)) removedIds.add(id);
      updateRoots(rootsRef.current.filter((root) => !sameRoot(root.scope, owner.scope)));
      rootRef.current = rootsRef.current[0]?.root ?? null; setWsRoot(rootRef.current);
      setDocs((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => !removedIds.has(id))));
      session.setImageTabs((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => !removedIds.has(id))));
      setTabs((previous) => { const next = previous.filter((id) => !removedIds.has(id)); if (activeRef.current && removedIds.has(activeRef.current)) setActiveId(next.at(-1) ?? null); return next; });
      setRemovingRoot(null); onWorkspaceOpened?.();
      await loadEntries(); await refreshRecovery();
    } catch (cause) {
      setNotice(localizedFailure(cause, workspaceErrorText));
      // Earlier saves may have succeeded; refresh acknowledgements without closing tabs.
      for (const root of rootsRef.current) for (const open of await workspaceGateway.listDocuments(root.scope).catch(() => [])) mergeSnapshot(open.snapshot);
    } finally { setWorking(false); search.resume(); }
  }, [removingRoot, canOperate, workspaceGateway, session.tabs, session.imageScope, session.setImageTabs, updateRoots, setWsRoot, setDocs, setTabs, setActiveId, activeRef, docsRef, loadEntries, refreshRecovery, mergeSnapshot, notify, onWorkspaceOpened]);

  // Restore metadata only after Rust reissues each root incarnation. Text recovery
  // remains separate and is never discarded merely to reopen a previous tab.
  useEffect(() => {
    if (layoutStarted.current || !desktop || !metadataStore || !registry || !workspaceGateway) return;
    layoutStarted.current = true;
    const metadata = metadataStore.load();
    retainedLayout.current = metadata;
    /** Restore reachable owners, retaining unavailable roots and tabs verbatim. */
    async function restoreLayout() {
      const existing = await workspaceGateway!.listWorkspaces?.().catch(() => []) ?? [];
      const nativeDocs: Record<string, OpenDoc> = {};
      if (existing.length) {
        updateRoots(existing); rootRef.current = existing[0].root; setWsRoot(existing[0].root);
        for (const root of existing) for (const open of await workspaceGateway!.listDocuments(root.scope)) {
          registry!.noteSnapshot(open.snapshot);
          nativeDocs[open.snapshot.documentId] = docFromOpen(open);
        }
        await loadEntries(); await refreshRecovery();
      }
      if (!metadata) {
        setDocs((previous) => ({ ...previous, ...nativeDocs }));
        setTabs(Object.keys(nativeDocs)); setActiveId(Object.keys(nativeDocs)[0] ?? null);
        layoutLoading.current = false; setLayoutReady(true); return;
      }
      const missing: string[] = [];
      for (const owner of metadata.roots) {
        if (rootsRef.current.some((root) => root.root === owner.root)) continue;
        const info = await registerFolder(owner.root, rootsRef.current.length > 0);
        if (!info) missing.push(owner.root);
      }
      const restoredDocs: Record<string, OpenDoc> = { ...nativeDocs };
      for (const root of rootsRef.current) for (const open of await workspaceGateway!.listDocuments(root.scope)) {
        registry!.noteSnapshot(open.snapshot);
        restoredDocs[open.snapshot.documentId] = docFromOpen(open);
      }
      const restoredImages: Record<string, string> = {};
      const restoredTabs: string[] = [];
      let restoredActive: string | null = null;
      unavailableTabs.current = [];
      for (const tab of metadata.tabs) {
        const owner = rootsRef.current.find((root) => root.root === tab.root);
        if (!owner) { unavailableTabs.current.push(tab); continue; }
        try {
          let id: string;
          if (tab.image) {
            // Validate the image through its owner; never borrow another root's bytes.
            await workspaceGateway!.loadWorkspaceImage(tab.path, owner.scope);
            id = imageTabId(owner.scope.rootId, tab.path);
            restoredImages[id] = tab.path;
          } else {
            const open = await (isMarkdownPath(tab.path) ? workspaceGateway!.openMarkdown(tab.path, owner.scope) : workspaceGateway!.openTextFile(tab.path, owner.scope));
            registry!.noteSnapshot(open.snapshot);
            const doc = docFromOpen(open); id = doc.documentId; restoredDocs[id] = doc;
            if (tab.selection) {
              const anchor = Math.min(tab.selection.anchor, doc.text.length);
              const head = Math.min(tab.selection.head, doc.text.length);
              await registry!.reportCursorNow(id, anchor, head);
              session.setSelections((previous) => ({ ...previous, [id]: { anchor, head } }));
              session.echoCursor(id, anchor, head);
            }
          }
          if (!restoredTabs.includes(id)) restoredTabs.push(id);
          if (metadata.active?.root === tab.root && metadata.active.path === tab.path && metadata.active.image === tab.image) restoredActive = id;
        } catch { unavailableTabs.current.push(tab); }
      }
      for (const id of Object.keys(restoredDocs)) if (!restoredTabs.includes(id)) restoredTabs.push(id);
      setDocs((previous) => ({ ...previous, ...restoredDocs }));
      session.setImageTabs(restoredImages); setTabs(restoredTabs); setActiveId(restoredActive ?? restoredTabs[0] ?? null);
      setMissingRoots(missing);
      layoutLoading.current = false; setLayoutReady(true);
    }
    void restoreLayout().catch((cause) => { layoutLoading.current = false; setLayoutReady(true); setNotice(localizedFailure(cause, workspaceErrorText)); });
  }, [desktop, metadataStore, registry, workspaceGateway, registerFolder, setDocs, setTabs, setActiveId, session.setImageTabs, session.setSelections, session.echoCursor, notify]);

  useEffect(() => {
    if (!desktop || !metadataStore || !layoutReady || busy || !retainedLayout.current) return;
    const tabs: PersistedTab[] = [...unavailableTabs.current];
    let activeTab: PersistedTab | null = null;
    for (const id of session.tabs) {
      const doc = session.docs[id];
      const scope = session.imageScope(id) ?? doc?.location?.scope;
      const owner = roots.find((root) => sameRoot(root.scope, scope));
      const path = session.imageTabs[id] ?? doc?.path;
      if (!owner || !path) continue;
      const tab: PersistedTab = { root: owner.root, path, image: !!session.imageTabs[id], ...(session.selections[id] ? { selection: session.selections[id] } : {}) };
      tabs.push(tab);
      if (id === session.activeId) activeTab = tab;
    }
    const metadata: WorkspaceMetadata = { version: 1, roots: [...roots.map(({ root }) => ({ root })), ...missingRoots.map((root) => ({ root }))], tabs, active: activeTab ?? (session.activeId === null ? retainedLayout.current.active : null) };
    metadataStore.save(metadata);
  }, [desktop, metadataStore, layoutReady, busy, roots, missingRoots, session.tabs, session.docs, session.imageTabs, session.selections, session.activeId, session.imageScope]);

  /** Pick a folder natively and open it, staying read-only in browser. */
  const pickFolderAndOpen = useCallback(async () => {
    if (!canOperate()) return;
    if (!registry) {
      setNotice(message("ブラウザ表示では編集できません。デスクトップで開いてください。"));
      return;
    }
    const picked = await dialogGateway!.pickFolder(t("フォルダーを開く"));
    if (picked) await openWorkspaceFolder(picked);
  }, [registry, dialogGateway, openWorkspaceFolder, notify, canOperate]);

  /** Restore or discard a crash-recovery entry by ID. */
  const restoreEntry = useCallback(
    async (documentId: string, discard: boolean) => {
      if (!registry) return;
      try {
        if (discard) {
          await workspaceGateway!.discardRecovery(documentId);
        } else {
          const open = await workspaceGateway!.restoreRecovery(documentId);
          const doc = session.showOpened(open);
          // Drop the restored entry immediately so the dialog never offers
          // 復元する for the just-opened document, even before state flush.
          setRecovery((prev) => prev.filter((entry) => entry.documentId !== doc.documentId));
        }
        await refreshRecovery();
      } catch (cause) {
        setNotice(localizedFailure(cause, workspaceErrorText));
      }
    },
    [registry, workspaceGateway, refreshRecovery, setDocs, setTabs, setActiveId, notify],
  );

  // -- events / recovery -----------------------------------------------------

  /** Handle pushed workspace events for external, snapshot, and errors. */
  const handleEvents = useCallback(
    (events: WorkspaceEvent[]) => {
      if (events.length > 0) refreshRuntime();
      for (const event of events) {
        if (event.type === "external_change") {
          const { documentId, path, deleted } = event.payload;
          setExternalByDoc((prev) => ({ ...prev, [documentId]: { path, deleted } }));
        } else if (event.type === "snapshot") {
          mergeSnapshot(event.payload);
        } else if (event.type === "saved") {
          const result = event.payload;
          setDocs((prev) => {
            const doc = prev[result.documentId];
            if (!doc || result.revision < doc.revision) return prev;
            return { ...prev, [result.documentId]: { ...doc, revision: result.revision, dirty: result.dirty } };
          });
        } else if (event.type === "error") {
          setNotice(message("文書エラー: {{value0}}", { value0: (localizedFailure(event.payload.error, workspaceErrorText)) }));
        }
      }
    },
    [mergeSnapshot, refreshRuntime, setDocs, setExternalByDoc, notify],
  );

  useEffect(() => {
    if (!desktop || !wsRoot) return;
    let stop: (() => void) | undefined;
    eventSource!.listen(handleEvents).then((unlisten) => {
      stop = unlisten;
    });
    const timer = window.setInterval(() => {
      Promise.all(rootsRef.current.map((root) => workspaceGateway!.pollEvents(root.scope))).then((events) => handleEvents(events.flat())).catch(() => undefined);
    }, 4000);
    return () => {
      window.clearInterval(timer);
      stop?.();
    };
  }, [desktop, wsRoot, handleEvents, eventSource, workspaceGateway]);

  return {
    roots, entriesByRoot, missingRoots, removingRoot, addWorkspaceFolder, pickFolderAndAdd, beginRemoveRoot, resolveRemoveRoot,
    busy: busy || layoutLoading.current, generation: generation.current, refreshing, targetFor, isTargetCurrent, canOperate, refreshEntries,
    wsRoot,
    setWsRoot,
    entries: entries as WorkspaceEntry[],
    setEntries,
    recovery,
    searchQuery: search.searchQuery,
    setSearchQuery: search.setSearchQuery,
    searchOptions: search.searchOptions,
    setSearchOptions: search.setSearchOptions,
    searchError: search.searchError,
    searchLimit: search.searchLimit,
    resultsReady: search.resultsReady,
    replacing: search.replacing,
    registryHits: search.registryHits,
    searching: search.searching,
    replaceText: search.replaceText,
    setReplaceText: search.setReplaceText,
    localHits: search.localHits,
    ...screen,
    ...config,
    ...entryDialogs,
    loadEntries,
    refreshRecovery,
    openWorkspaceFolder,
    pickFolderAndOpen,
    restoreEntry,
    jumpToHit: search.jumpToHit,
    replaceOne: search.replaceOne,
    replaceAllMatches: search.replaceAllMatches,
  };
}

/** Return type of the workspace hook for shell composition. */
export type WorkspaceHandle = ReturnType<typeof useWorkspace>;

