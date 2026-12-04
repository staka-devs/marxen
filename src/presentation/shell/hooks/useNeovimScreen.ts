import { useCallback, useEffect, useState } from "react";
import type { LocalizedText } from "../../../contracts/localization";
import type { RuntimeStatus } from "../../../contracts/contracts";
import type { RuntimeGateway, WorkspaceGateway } from "../../../application/ports";
import { applyGridUpdates, createGridState, type NvimGridState } from "../../../domain/coordinates/grid";
import { workspaceErrorText } from "../../../domain/document-errors";
import { localizedFailure } from "../../../domain/localization";
import { useI18n } from "../../i18n/I18nProvider";

/** What the Neovim status and raw screen follow in the workspace. */
interface NeovimScreenArgs {
  desktop: boolean;
  runtimeGateway?: RuntimeGateway;
  workspaceGateway?: WorkspaceGateway;
  /** Root folder; status refreshes when it changes. */
  wsRoot: string | null;
  activeId: string | null;
  /** Active revision; the grid and status refresh with each edit. */
  revision?: number;
  /** Whether the raw Neovim grid view is visible. */
  showRaw: boolean;
  /** Latest active document, read when the user acts on the grid. */
  activeRef: { current: string | null };
  /** Route keys typed into the raw grid through Vim. */
  routeVimKeys: (documentId: string, keys: string) => Promise<unknown>;
  /** Surface a notice in the shell. */
  notify: (message: LocalizedText | null) => void;
}

/**
 * Follow Neovim's connection status and its raw grid screen.
 *
 * Status follows documents, not mount time: an empty workspace reads
 * disconnected while an open document reads connected.
 */
export function useNeovimScreen({ desktop, runtimeGateway, workspaceGateway, wsRoot, activeId, revision, showRaw, activeRef, routeVimKeys, notify }: NeovimScreenArgs) {
  const { t } = useI18n();
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [nvimGrid, setNvimGrid] = useState<NvimGridState | null>(null);
  const [gridRev, setGridRev] = useState<number | null>(null);

  /** Read the runtime status, keeping late answers from an unmounted owner out. */
  const readStatus = useCallback((isCurrent: () => boolean = () => true) => {
    runtimeGateway!.readStatus()
      .then((status) => { if (isCurrent()) setRuntime(status); })
      .catch(() => { if (isCurrent()) setRuntime({ contractVersion: 1, connection: "error", detail: t("接続状態を取得できません。") }); });
  }, [runtimeGateway]);
  /** Refresh Neovim runtime status with error fallback. */
  const refreshRuntime = useCallback(() => readStatus(), [readStatus]);

  useEffect(() => {
    let active = true;
    readStatus(() => active);
    return () => { active = false; };
  }, [readStatus]);

  // Native status refreshes with documents and workspace root; the mount read above only seeds the first paint.
  useEffect(() => {
    if (desktop) refreshRuntime();
  }, [desktop, activeId, revision, wsRoot, refreshRuntime]);

  /** Fetch a fresh grid for one document, resetting rows so another buffer's never linger. */
  const loadGrid = useCallback((id: string, isCurrent: () => boolean = () => true) => {
    setNvimGrid(createGridState());
    workspaceGateway!
      .fetchGrid(id, 80, 24)
      .then((grid) => {
        if (!isCurrent()) return;
        setNvimGrid((prev) => applyGridUpdates(prev ?? createGridState(), grid.updates));
        setGridRev(grid.revision);
      })
      .catch((cause: unknown) => notify(localizedFailure(cause, workspaceErrorText)));
  }, [workspaceGateway, notify]);

  // The native grid retains redraws and highlights without touching text.
  useEffect(() => {
    if (!desktop || !activeId || !showRaw) {
      setNvimGrid(null);
      setGridRev(null);
      return;
    }
    let cancelled = false;
    loadGrid(activeId, () => !cancelled);
    return () => { cancelled = true; };
  }, [desktop, activeId, showRaw, revision, loadGrid]);

  /** Forward raw grid keys through Vim routing. */
  const handleRawGridKeys = useCallback((keys: string) => {
    const id = activeRef.current;
    if (id) void routeVimKeys(id, keys);
  }, [routeVimKeys, activeRef]);

  /** Refetch the Neovim grid screen resetting rows. */
  const handleRawGridRefresh = useCallback(() => {
    const id = activeRef.current;
    if (id && desktop) loadGrid(id);
  }, [desktop, activeRef, loadGrid]);

  return { runtime, nvimGrid, gridRev, refreshRuntime, handleRawGridKeys, handleRawGridRefresh };
}
