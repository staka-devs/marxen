import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { RegistryClient } from "../../../application/document/registry-client";
import type { DocumentSnapshot } from "../../../contracts/contracts";
import { useDocumentSession } from "./useDocumentSession";

/** One native snapshot of the test document. */
const snap = (revision: number, text: string): DocumentSnapshot => ({ documentId: "doc", revision, text, dirty: true });

it("keeps a typed mapping prefix on screen until Neovim stops waiting for the rest", async () => {
  let waiting = true;
  const registry = {
    /** Track acknowledged snapshots like the real queue. */
    noteSnapshot: vi.fn(),
    /** Neovim buffers the Space of `<Space>a`, so its text has no Space yet. */
    routeCharKey: vi.fn(async () => ({ action: "vim" as const, snapshot: snap(1, "abc"), waiting: true })),
    /** Report whether Neovim still holds the prefix. */
    fetchMode: vi.fn(async () => ({ documentId: "doc", revision: 1, mode: "insert" as const, waiting })),
    /** After `timeoutlen` Neovim inserts the Space itself. */
    fetchSnapshot: vi.fn(async () => snap(2, "abc ")),
    /** Neovim's cursor after the inserted Space. */
    fetchCursor: vi.fn(async () => ({ documentId: "doc", revision: 2, anchor: 4, head: 4 })),
  } as unknown as RegistryClient;
  const { result } = renderHook(() => useDocumentSession({ desktop: true, documentGateway: registry, notify: vi.fn() }));
  act(() => result.current.setDocs({ doc: { documentId: "doc", path: "a.md", text: "abc", revision: 0, dirty: false } }));

  await act(() => result.current.applyEdits("doc", [{ range: { start: 3, end: 3 }, text: " " }], "abc", { anchor: 4, head: 4 }, " "));
  expect(result.current.hasPendingInput("doc")).toBe(true);
  expect(registry.fetchCursor).not.toHaveBeenCalled();
  expect(result.current.docs.doc.revision).toBe(0);

  waiting = false;
  await waitFor(() => expect(result.current.docs.doc.text).toBe("abc "));
  expect(result.current.hasPendingInput("doc")).toBe(false);
  await waitFor(() => expect(result.current.selections.doc).toEqual({ anchor: 4, head: 4 }));
});
