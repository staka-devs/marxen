import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ClipboardGateway, DialogGateway } from "../../../application/ports";
import { SAMPLE_WORKSPACE } from "../../../domain/workspace-content";
import { useDocumentSession } from "./useDocumentSession";

const MIB = 1024 * 1024;

it("asks before clipboard transfers above 20 MiB and skips them when declined", async () => {
  /** Decline the native confirmation until the test accepts it. */
  const confirm = vi.fn(async () => false);
  const dialogGateway: DialogGateway = {
    /** Leave folder picking unused. */
    pickFolder: async () => null,
    /** Leave config picking unused. */
    pickConfigFile: async () => null,
    confirm,
  };
  const clipboardGateway = {
    /** Report the native clipboard text size. */
    textBytes: vi.fn(async () => 21 * MIB),
    /** Report a formatted yank of 30 MiB to the size check. */
    copyYank: vi.fn(async (_copy, _id, allow) => (allow ? allow(30 * MIB) : true)),
  } satisfies ClipboardGateway;
  const notify = vi.fn();
  const { result } = renderHook(() => useDocumentSession({ desktop: false, clipboardGateway, dialogGateway, notify }));
  const cursor = { documentId: SAMPLE_WORKSPACE[0].path, revision: 0, anchor: 0, head: 5 };

  await expect(result.current.confirmEditorAction(cursor, "paste")).resolves.toBe(false);
  expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("21.0 MB"), "続ける", "キャンセル");
  clipboardGateway.textBytes.mockResolvedValue(20 * MIB);
  await expect(result.current.confirmEditorAction(cursor, "paste")).resolves.toBe(true);
  await expect(result.current.confirmEditorAction(cursor, "copy")).resolves.toBe(true);
  await expect(result.current.confirmEditorAction(cursor, "undo")).resolves.toBe(true);
  expect(confirm).toHaveBeenCalledOnce();

  await act(() => result.current.writeYankToClipboard({ format: "markdown", text: "x" }, cursor.documentId));
  expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("（30.0 MB）をコピー"), "続ける", "キャンセル");
  expect(notify).not.toHaveBeenCalled();
  confirm.mockResolvedValue(true);
  await act(() => result.current.writeYankToClipboard({ format: "markdown", text: "x" }, cursor.documentId));
  expect(notify).toHaveBeenCalledOnce();
});
