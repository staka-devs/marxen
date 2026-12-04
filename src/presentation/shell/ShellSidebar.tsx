import { FilePlus2, FolderPlus, RefreshCw } from "lucide-react";
import type { LabelKey } from "../../contracts/localization";
import type { RootScope } from "../../contracts/contracts";
import type { ExplorerTarget } from "../../contracts/workbench";
import type { WorkspaceGateway } from "../../application/ports";
import { sameRoot } from "../../domain/document-location";
import { rootRelativePath } from "../../domain/workspace-roots";
import { lineColToOffset } from "../../domain/coordinates/utf16";
import type { ThemeId } from "../../domain/workspace-content";
import type { QuickfixEntry } from "../../contracts/contracts";
import { useI18n } from "../i18n/I18nProvider";
import { FileTree, buildTree, type TreeNode } from "../workspace/FileTree";
import { SearchPanel } from "../workspace/SearchPanel";
import { SourceControlPanel } from "../workspace/SourceControlPanel";
import { Outline } from "../workspace/Outline";
import { WorkspaceSidebar } from "../workspace/WorkspaceSidebar";
import type { WorkspaceHandle } from "./hooks/useWorkspace";
import { searchResultProps } from "./hooks/useWorkspaceSearch";
import type { DocumentSessionHandle } from "./hooks/useDocumentSession";
import type { WorkbenchHandle } from "./hooks/useWorkbenchCommands";
import type { SideView } from "./shellView";

/** Explorer selection the shell keeps for its commands, and the tree actions on it. */
interface ExplorerControls {
  /** Row selected in the explorer. */
  selected: ExplorerTarget | null;
  /** Select an explorer row. */
  select: (target: ExplorerTarget) => void;
  /** Capture a tree row in the current native workspace session. */
  targetFor: (node: TreeNode, scope?: RootScope) => ExplorerTarget;
  /** Run a workbench command on a tree row. */
  run: (id: string, node: TreeNode, scope?: RootScope) => void;
}

/** Owners the side panel reads and acts through. */
interface ShellSidebarProps {
  /** Panel to show. */
  sideView: SideView;
  theme: ThemeId;
  desktop: boolean;
  workspace: WorkspaceHandle;
  session: DocumentSessionHandle;
  workbench: Pick<WorkbenchHandle, "command" | "run">;
  /** Present when the source-control panel can read Git. */
  workspaceGateway?: WorkspaceGateway;
  /** Browser-demo tree built from the open sample documents. */
  treeNodes: TreeNode[];
  /** Explorer row selection and tree actions owned by the shell. */
  explorer: ExplorerControls;
  /** Open a file in its root and give its editor focus. */
  openFile: (path: string, scope?: RootScope) => Promise<void>;
  /** Hide the panel, as narrow windows do after opening a file. */
  onHide: () => void;
}

/** Explorer, search, source control and outline panels beside the editor. */
export function ShellSidebar({ sideView, theme, desktop, workspace, session, workbench, workspaceGateway, treeNodes, explorer, openFile: openFileForEditing, onHide }: ShellSidebarProps) {
  const { selected: explorerTarget, select: setExplorerTarget, targetFor: treeTarget, run: runTreeCommand } = explorer;
  const { t } = useI18n();
  const active = session.active;
  const activeImage = session.activeImage;
  const activeScope = session.activeId ? session.imageScope(session.activeId) ?? active?.location?.scope : undefined;

  /** Open a quickfix entry's file and move to its line; out-of-range lines keep the top. */
  const openQuickfix = async (entry: QuickfixEntry) => {
    const found = rootRelativePath(workspace.roots, entry.path);
    if (!found) return;
    const { owner, relative } = found;
    await openFileForEditing(relative, owner.scope);
    const doc = Object.values(session.docsRef.current).find((candidate) => candidate.path === relative && candidate.location && sameRoot(candidate.location.scope, owner.scope));
    const text = doc && "text" in doc ? (doc as { text: string }).text : undefined;
    if (!doc || text === undefined) return;
    try {
      const offset = lineColToOffset(text, entry.line - 1, 0);
      await session.jumpToOffset(doc.documentId, offset, offset);
    } catch {
      // Open file stays; out-of-range lines keep the top position.
    }
  };

  return (
    <WorkspaceSidebar>
      {sideView === "explorer" && (
        <div className="flex flex-col">
          <div className="flex h-10 shrink-0 items-center gap-1 px-4">
            <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-muted-foreground">{t("エクスプローラー")}</span>
            {[
              ["file-new", "新しいファイル", FilePlus2], ["folder-new", "新規フォルダー", FolderPlus], ["tree-refresh", "エクスプローラーを更新", RefreshCw],
            ].map(([id, label, Icon]) => {
              const item = workbench.command(id as string)!;
              const ActionIcon = Icon as typeof FilePlus2;
              return <button key={id as string} type="button" aria-label={t(label as LabelKey)} title={item.reason ?? t(label as LabelKey)} disabled={!item.enabled || workspace.refreshing} onClick={() => void workbench.run(id as string)} className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"><ActionIcon size={15} aria-hidden="true" /></button>;
            })}
          </div>
          {desktop ? workspace.roots.map((owner) => <div key={owner.scope.rootId} data-workspace-root={owner.scope.rootId}>
            <FileTree key={owner.scope.generation} theme={theme} desktop nodes={buildTree(workspace.entriesByRoot[owner.scope.rootId] ?? [])} rootPath={owner.root} rootScope={owner.scope} rootName={owner.root.split(/[\\/]/).filter(Boolean).at(-1)} activePath={sameRoot(activeScope, owner.scope) ? activeImage ?? active?.path ?? null : null} selectedPath={explorerTarget?.rootId === owner.scope.rootId ? explorerTarget.path : null}
              onRemoveRoot={() => workspace.beginRemoveRoot(owner.scope)} rootRemovalDisabled={workspace.busy}
              onSelect={(node) => setExplorerTarget(treeTarget(node, owner.scope))} onCommand={(id, node) => runTreeCommand(id, node, owner.scope)}
              contextCommands={(node) => ["tree-open", "file-new", "folder-new", "bundle-new", "file-rename", "bundle-export", "bundle-import", "tree-refresh"].map((id) => workbench.command(id, treeTarget(node, owner.scope))!)}
              onOpenFile={(path) => { void openFileForEditing(path, owner.scope); if (window.innerWidth < 768) onHide(); }} />
          </div>) : <FileTree theme={theme} nodes={treeNodes} activePath={active?.path ?? null} onOpenFile={(path) => { void openFileForEditing(path); if (window.innerWidth < 768) onHide(); }} />}
          {workspace.missingRoots.map((root) => <p key={root} className="px-4 py-2 text-xs text-muted-foreground">{t("フォルダーが見つかりません。復元情報を保持しています: {{root}}", { root })}</p>)}
          {desktop && !workspace.wsRoot && <p className="px-4 py-3 text-xs leading-5 text-muted-foreground">{t("フォルダーが選択されていません。")}</p>}
        </div>
      )}
      {sideView === "search" && (
        <SearchPanel
          query={workspace.searchQuery}
          onQuery={workspace.setSearchQuery}
          searchOptions={workspace.searchOptions}
          onSearchOptions={workspace.setSearchOptions}
          searchError={workspace.searchError}
          searchLimit={workspace.searchLimit}
          resultsReady={workspace.resultsReady}
          replacing={workspace.replacing}
          hits={desktop ? workspace.registryHits : workspace.localHits}
          canReplace={desktop}
          {...searchResultProps(workspace)}
          quickfix={session.quickfix}
          onClearQuickfix={session.clearQuickfix}
          exReports={session.exReports}
          searchCount={session.searchCount}
          onQuickfixOpen={(entry) => void openQuickfix(entry)}
        />
      )}
      {sideView === "scm" && workspaceGateway && (
        <SourceControlPanel
          roots={workspace.roots}
          gateway={workspaceGateway}
          refreshKey={Object.values(session.docs).map((doc) => `${doc.documentId}:${doc.dirty}`).join("|")}
          onOpen={(path, scope) => void openFileForEditing(path, scope)}
        />
      )}
      {sideView === "outline" && (
        <Outline
          text={active?.text ?? ""}
          onJump={(offset) => {
            if (active) void session.jumpToOffset(active.documentId, offset, offset);
          }}
        />
      )}
    </WorkspaceSidebar>
  );
}
