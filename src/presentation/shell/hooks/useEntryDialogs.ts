import { useCallback, useRef, useState } from "react";
import type { RootScope, SaveRequest, WorkspaceEntry, WorkspaceInfo } from "../../../contracts/contracts";
import type { LocalizedText } from "../../../contracts/localization";
import type { ExplorerTarget } from "../../../contracts/workbench";
import type { DialogGateway, WorkspaceGateway } from "../../../application/ports";
import { docFromOpen } from "../../../application/document/document-helpers";
import { BUNDLE_SUFFIX, bundleOf } from "../../../domain/bundle";
import { sameRoot } from "../../../domain/document-location";
import { workspaceErrorText } from "../../../domain/document-errors";
import { localizedFailure } from "../../../domain/localization";
import { markdownPath } from "../../../domain/markdown-name";
import { imageTabId, parseImageTabId } from "../../../domain/workspace-roots";
import { useI18n } from "../../i18n/I18nProvider";
import type { DocumentSession } from "./useDocumentSession";

/** Captured rename source across documents, images, and folders with its tree context. */
type RenameRequest =
  | { kind: "document"; request: SaveRequest; generation: number; source: string; target: ExplorerTarget }
  | { kind: "image"; source: string; generation: number; fingerprint: string; target: ExplorerTarget }
  | { kind: "folder"; source: string; generation: number; target: ExplorerTarget };

/** Workspace lifecycle the entry dialogs check before and after each native call. */
interface WorkspaceLifecycle {
  /** Root session counter; a change discards results from the old roots. */
  generation: { current: number };
  /** Open roots in order, read when a dialog resolves its owner. */
  rootsRef: { current: WorkspaceInfo[] };
  /** Mark the workspace busy so other operations wait. */
  setWorking: (on: boolean) => void;
  /** Whether a native operation may start now. */
  canOperate: () => boolean;
  /** Whether a captured tree target still belongs to the open roots. */
  isTargetCurrent: (target: ExplorerTarget) => boolean;
  /** Root incarnation captured by a tree target. */
  scopeFor: (target: ExplorerTarget) => RootScope | undefined;
  /** Capture a tree location in the current root session. */
  targetFor: (path?: string, directory?: boolean, kind?: WorkspaceEntry["kind"], scope?: RootScope) => ExplorerTarget;
  /** Reload the tree after an entry changes. */
  loadEntries: () => Promise<WorkspaceEntry[]>;
}

/** Owners the create, rename, and bundle dialogs act through. */
interface EntryDialogArgs {
  session: DocumentSession;
  workspaceGateway?: WorkspaceGateway;
  dialogGateway?: DialogGateway;
  /** Surface a notice in the shell. */
  notify: (message: LocalizedText | null) => void;
  /** Ask before appending `.md` to a new file name without it. */
  confirmMarkdownExtension: boolean;
  lifecycle: WorkspaceLifecycle;
}

/** Create, rename, export, and import tree entries through their dialogs. */
export function useEntryDialogs({ session, workspaceGateway, dialogGateway, notify: setNotice, confirmMarkdownExtension, lifecycle }: EntryDialogArgs) {
  const { t, message } = useI18n();
  const { registry, setDocs, docsRef, setTabs, setActiveId, setImageTabs, showOpened } = session;
  const { generation, rootsRef, setWorking, canOperate, isTargetCurrent, scopeFor, targetFor, loadEntries } = lifecycle;
  const [entryKind, setEntryKind] = useState<"file" | "folder" | "bundle">("file");
  const creationTarget = useRef<ExplorerTarget | null>(null);
  const [createdTarget, setCreatedTarget] = useState<ExplorerTarget | null>(null);
  const renameRequest = useRef<RenameRequest | null>(null);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [markdownPrompt, setMarkdownPrompt] = useState<{ path: string; withExtension: string } | null>(null);
  const [newFilePath, setNewFilePath] = useState("");
  const [renameDoc, setRenameDoc] = useState<string | null>(null);
  const [renamePath, setRenamePath] = useState("");

  /** Close every entry dialog when the roots are replaced. */
  const closeEntryDialogs = useCallback(() => { setNewFileOpen(false); setRenameDoc(null); setCreatedTarget(null); }, []);

  /** Start a file or folder dialog beneath the captured folder or file's parent. */
  const beginCreate = useCallback((target: ExplorerTarget, folder: boolean | "bundle" = false) => {
    if (!canOperate() || !isTargetCurrent(target)) return;
    const parent = target.directory ? target.path : target.path.slice(0, Math.max(0, target.path.lastIndexOf("/")));
    creationTarget.current = target;
    setEntryKind(folder === "bundle" ? "bundle" : folder ? "folder" : "file");
    setNewFilePath(parent ? `${parent}/` : "");
    setNewFileOpen(true);
  }, [canOperate, isTargetCurrent]);

  /** Capture a tree target for the rename dialog across documents, images, and folders. */
  const beginRename = useCallback(async (target: ExplorerTarget) => {
    if (!canOperate() || !isTargetCurrent(target)) return;
    if (target.directory && target.path === "") {
      setNotice(message("ルートフォルダーの名前は変更できません。"));
      return;
    }
    if (target.directory) {
      const prefix = `${target.path}/`;
      const ownerScope = scopeFor(target);
      const blocked = Object.values(docsRef.current).some((doc) => doc.path !== null && (doc.path === target.path || doc.path.startsWith(prefix)) && (!doc.location || sameRoot(doc.location.scope, ownerScope)));
      if (blocked) {
        setNotice(message("フォルダー内に開いた文書があるため名前を変更できません。"));
        return;
      }
      renameRequest.current = { kind: "folder", source: target.path, generation: generation.current, target };
      setRenamePath(target.path);
      setRenameDoc(`folder:${target.path}`);
      return;
    }
    if (target.kind === "image") {
      const epoch = generation.current;
      setWorking(true);
      try {
        const data = await workspaceGateway!.loadWorkspaceImage(target.path, scopeFor(target));
        if (epoch !== generation.current || !isTargetCurrent(target)) return;
        const fingerprint = data.fingerprint;
        if (!/^[a-f0-9]{64}$/.test(fingerprint ?? "")) throw { code: "invalid_image" };
        renameRequest.current = { kind: "image", source: target.path, generation: epoch, fingerprint, target };
        setRenamePath(target.path);
        setRenameDoc(`image:${target.path}`);
      } catch (cause) { if (epoch === generation.current) setNotice(localizedFailure(cause, workspaceErrorText)); }
      finally { setWorking(false); }
      return;
    }
    if (target.kind !== "markdown" && target.kind !== "text") return;
    const epoch = generation.current;
    setWorking(true);
    try {
      let doc = Object.values(docsRef.current).find((item) => item.path === target.path && ((!item.location && rootsRef.current.length === 1) || sameRoot(item.location?.scope, scopeFor(target))));
      if (!doc) {
        const open = target.kind === "text"
          ? await workspaceGateway!.openTextFile(target.path, scopeFor(target))
          : await workspaceGateway!.openMarkdown(target.path, scopeFor(target));
        if (epoch !== generation.current || !isTargetCurrent(target)) return;
        doc = showOpened(open, false);
      }
      renameRequest.current = { kind: "document", request: { ...(doc.location ? { location: doc.location } : {}), documentId: doc.documentId, baseRevision: doc.revision }, generation: epoch, source: target.path, target };
      setRenamePath(doc.path ?? target.path); setRenameDoc(doc.documentId);
    } catch (cause) { if (epoch === generation.current) setNotice(localizedFailure(cause, workspaceErrorText)); }
    finally { setWorking(false); }
  }, [canOperate, isTargetCurrent, workspaceGateway, docsRef, showOpened, setNotice]);

  /** Create a Markdown file from the dialog path and open it. */
  const createFile = useCallback(async (extension?: "append" | "keep") => {
    const target = creationTarget.current;
    if (!canOperate() || !target || !isTargetCurrent(target)) return;
    if (!registry) {
      setNotice(message("ブラウザ表示では編集できません。デスクトップで開いてください。"));
      return;
    }
    const path = newFilePath.trim();
    if (path === "") {
      setNotice(message(entryKind === "folder" ? "フォルダーの相対パスを入力してください。" : "ワークスペース相対のパス（例: メモ/新規.md）を入力してください。"));
      return;
    }
    const epoch = generation.current;
    setWorking(true);
    try {
      if (entryKind === "folder") {
        await workspaceGateway!.createFolder(path, scopeFor(target));
        if (epoch !== generation.current) return;
        setNewFileOpen(false);
        await loadEntries();
        setCreatedTarget(targetFor(path, true, undefined, scopeFor(target)));
        return;
      }
      // A bundle is a `name.marxen` folder whose note is `index.md`, with databases enabled.
      const bundle = entryKind === "bundle" ? (path.endsWith(BUNDLE_SUFFIX) ? path : `${path}${BUNDLE_SUFFIX}`) : null;
      if (bundle) await workspaceGateway!.createFolder(bundle, scopeFor(target));
      // Every new note is Markdown: append .md unless the user chose to keep the typed name.
      const withExtension = markdownPath(path);
      if (!bundle && withExtension !== path && confirmMarkdownExtension && extension === undefined) {
        setMarkdownPrompt({ path, withExtension });
        return;
      }
      setMarkdownPrompt(null);
      const notePath = bundle ? `${bundle}/index.md` : extension === "keep" ? path : withExtension;
      const title = (bundle ?? path).split("/").at(-1)!.replace(/\.(marxen|md|markdown)$/i, "");
      const open = await workspaceGateway!.createMarkdown(notePath, bundle ? `# ${title}\n` : "", scopeFor(target));
      if (epoch !== generation.current) return;
      showOpened(open);
      setNewFileOpen(false);
      await loadEntries();
      setCreatedTarget(targetFor(notePath, false, "markdown", scopeFor(target)));
    } catch (cause) {
      setNotice(localizedFailure(cause, workspaceErrorText));
    } finally { setWorking(false); }
  }, [registry, workspaceGateway, newFilePath, loadEntries, showOpened, setNotice, canOperate, isTargetCurrent, entryKind, targetFor, confirmMarkdownExtension]);

  /** Resolve the pending `.md` decision for a new file. */
  const resolveMarkdownPrompt = useCallback((choice: "append" | "keep" | "cancel") => {
    if (choice === "cancel") setMarkdownPrompt(null);
    else void createFile(choice);
  }, [createFile]);

  /** Pack the bundle at a tree target into a user-chosen `.marxenpack`. */
  const exportBundle = useCallback(async (target: ExplorerTarget) => {
    const bundle = bundleOf(target.path);
    if (!canOperate() || !isTargetCurrent(target) || !bundle || !workspaceGateway?.exportBundle) return;
    const destination = await dialogGateway?.pickPackDestination?.(t("バンドルを書き出す"), `${bundle.split("/").at(-1)!.slice(0, -BUNDLE_SUFFIX.length)}.marxenpack`);
    if (!destination) return;
    try {
      await workspaceGateway.exportBundle(bundle, destination, scopeFor(target));
      setNotice(message("バンドルを書き出しました（{{value0}}）。", { value0: destination }));
    } catch (cause) { setNotice(localizedFailure(cause, workspaceErrorText)); }
  }, [canOperate, isTargetCurrent, workspaceGateway, dialogGateway, scopeFor, setNotice, t]);

  /** Unpack a user-chosen `.marxenpack` under a tree target's folder and open its note. */
  const importBundle = useCallback(async (target: ExplorerTarget) => {
    if (!canOperate() || !isTargetCurrent(target) || !workspaceGateway?.importBundle) return;
    const source = await dialogGateway?.pickPack?.(t("バンドルを読み込む"));
    if (!source) return;
    const folder = target.directory ? target.path : target.path.slice(0, Math.max(0, target.path.lastIndexOf("/")));
    try {
      const notePath = await workspaceGateway.importBundle(source, bundleOf(folder) ? folder.slice(0, Math.max(0, folder.lastIndexOf("/"))) : folder, scopeFor(target));
      await loadEntries();
      setCreatedTarget(targetFor(notePath, false, "markdown", scopeFor(target)));
      setNotice(message("バンドルを読み込みました（{{value0}}）。", { value0: notePath }));
    } catch (cause) { setNotice(localizedFailure(cause, workspaceErrorText)); }
  }, [canOperate, isTargetCurrent, workspaceGateway, dialogGateway, scopeFor, loadEntries, targetFor, setNotice, t]);

  /** Rename the dialog target keeping document IDs and updating tabs. */
  const renameFile = useCallback(async () => {
    const expected = renameRequest.current;
    if (!canOperate() || !expected || expected.generation !== generation.current || !renameDoc) return;
    if (!isTargetCurrent(expected.target)) return;
    const path = renamePath.trim();
    if (path === "") {
      setNotice(message("新しいパスを入力してください。"));
      return;
    }
    setWorking(true);
    try {
      if (expected.kind === "folder") {
        const ownerScope = rootsRef.current.find((root) => root.scope.rootId === expected.target.rootId)?.scope;
        const entry = await workspaceGateway!.renameFolder(expected.source, path, ownerScope);
        if (!isTargetCurrent(expected.target)) return;
        const oldPrefix = `${expected.source}/`;
        const newPrefix = `${entry.path}/`;
        const ownerId = expected.target.rootId;
        const single = rootsRef.current.length === 1;
        /** New id and path of an image tab inside the renamed folder, or null when it stays. */
        const moved = (id: string, unparsedPath?: string) => {
          const parsed = parseImageTabId(id);
          const tabRoot = parsed?.rootId ?? null;
          const tabPath = parsed ? parsed.path : unparsedPath;
          if (tabPath === undefined || !(tabRoot !== null ? tabRoot === ownerId : single)) return null;
          if (tabPath !== expected.source && !tabPath.startsWith(oldPrefix)) return null;
          const mapped = tabPath === expected.source ? entry.path : `${newPrefix}${tabPath.slice(oldPrefix.length)}`;
          return { id: tabRoot !== null && ownerScope ? imageTabId(ownerScope.rootId, mapped) : `image:${mapped}`, path: mapped };
        };
        setImageTabs((prev) => {
          const next: Record<string, string> = {};
          for (const [id, imagePath] of Object.entries(prev)) {
            const tab = moved(id, imagePath);
            if (tab) next[tab.id] = tab.path;
            else next[id] = imagePath;
          }
          return next;
        });
        setTabs((prev) => prev.map((id) => moved(id)?.id ?? id));
        setActiveId((prev) => (prev ? moved(prev)?.id ?? prev : prev));
        setRenameDoc(null);
        await loadEntries();
        setNotice(message("名前を変更しました。"));
        setCreatedTarget(targetFor(entry.path, true, undefined, ownerScope));
        return;
      }
      if (expected.kind === "image") {
        const ownerScope = rootsRef.current.find((root) => root.scope.rootId === expected.target.rootId)?.scope;
        const entry = await workspaceGateway!.renameImage(expected.source, path, expected.fingerprint, ownerScope);
        if (!isTargetCurrent(expected.target)) return;
        const single = rootsRef.current.length === 1;
        const qualifiedOld = ownerScope ? imageTabId(ownerScope.rootId, expected.source) : null;
        const qualifiedNext = ownerScope ? imageTabId(ownerScope.rootId, entry.path) : null;
        const legacyOld = `image:${expected.source}`;
        const legacyNext = `image:${entry.path}`;
        setImageTabs((prev) => {
          if (qualifiedOld && qualifiedOld in prev && qualifiedNext) {
            const next = { ...prev };
            delete next[qualifiedOld];
            next[qualifiedNext] = entry.path;
            return next;
          }
          if (single && legacyOld in prev) {
            const next = { ...prev };
            delete next[legacyOld];
            next[legacyNext] = entry.path;
            return next;
          }
          return prev;
        });
        /** Tab id after the image rename. */
        const renamed = (id: string | null) => {
          if (qualifiedOld && id === qualifiedOld && qualifiedNext) return qualifiedNext;
          if (single && id === legacyOld) return legacyNext;
          return id;
        };
        setTabs((prev) => prev.map((id) => renamed(id)!));
        setActiveId(renamed);
        setRenameDoc(null);
        await loadEntries();
        setNotice(message("名前を変更しました。"));
        setCreatedTarget(targetFor(entry.path, false, "image", ownerScope));
        return;
      }
      if (!registry || expected.kind !== "document") return;
      const current = docsRef.current[expected.request.documentId];
      if (!current || expected.request.documentId !== renameDoc) return;
      const open = await registry.rename({ ...(expected.request.location ? { location: expected.request.location } : {}), documentId: expected.request.documentId, baseRevision: expected.request.baseRevision }, path);
      registry.noteSnapshot(open.snapshot);
      const doc = docFromOpen(open);
      setDocs((prev) => ({ ...prev, [doc.documentId]: doc }));
      setRenameDoc(null);
      await loadEntries();
      setNotice(message("名前を変更しました。"));
      setCreatedTarget(targetFor(path, false, doc.path !== null && /\.(md|markdown)$/i.test(doc.path ?? "") ? "markdown" : "text", doc.location?.scope));
    } catch (cause) {
      setNotice(localizedFailure(cause, workspaceErrorText));
    } finally { setWorking(false); }
  }, [registry, workspaceGateway, renameDoc, renamePath, loadEntries, docsRef, setDocs, setTabs, setActiveId, setImageTabs, setNotice, canOperate, isTargetCurrent, targetFor]);

  const newFile = { newFileOpen, setNewFileOpen, newFilePath, setNewFilePath, markdownPrompt, resolveMarkdownPrompt, createFile };
  const rename = { renameDoc, setRenameDoc, renamePath, setRenamePath, renameFile };
  return { entryKind, createdTarget, beginCreate, beginRename, exportBundle, importBundle, closeEntryDialogs, ...newFile, ...rename };
}
