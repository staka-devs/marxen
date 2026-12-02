import { sameRoot } from "../../domain/document-location";
// Document view helpers for the shell (application).
//
// Pure adapters between wire snapshots and the shell's open-document view.
// No Tauri, DOM, React, or browser globals: revision checks are newer-or-equal
// so late completions never rewind the view.

import type {
  DocumentSnapshot,
  DocumentLocation,
  OpenDocument,
  SearchMatch,
} from "../../contracts/contracts";
import type { SearchHitItem } from "../../domain/search-hit";

/** Shell open-document view derived from a wire snapshot. */
export interface OpenDoc {
  location?: DocumentLocation;
  documentId: string;
  path: string | null;
  text: string;
  revision: number;
  dirty: boolean;
}

/**
 * Adapt a wire `OpenDocument` to the shell view.
 *
 * Copies snapshot fields verbatim; the registry stays authoritative.
 */
export function docFromOpen(open: OpenDocument): OpenDoc {
  return {
    ...(open.snapshot.location ? { location: open.snapshot.location } : {}),
    documentId: open.snapshot.documentId,
    path: open.path,
    text: open.snapshot.text,
    revision: open.snapshot.revision,
    dirty: open.snapshot.dirty,
  };
}

/**
 * Replace a document view with a newer-or-equal snapshot.
 *
 * Spreads the previous view so UI-only fields survive the merge.
 */
export function applySnapshot(doc: OpenDoc, snapshot: DocumentSnapshot): OpenDoc {
  if (doc.location && snapshot.location && (!sameRoot(doc.location.scope, snapshot.location.scope) || snapshot.location.position < doc.location.position)) return doc;
  return { ...doc, ...(snapshot.location ? { location: snapshot.location, path: snapshot.location.path } : {}), text: snapshot.text, revision: snapshot.revision, dirty: snapshot.dirty };
}

/**
 * Display label for a path, falling back when untitled.
 *
 * Uses the final segment; empty basenames keep the full path.
 */
export function fileLabel(path: string | null, fallback: string): string {
  if (!path) return fallback;
  const base = path.split("/").pop() ?? path;
  return base === "" ? path : base;
}

/**
 * Adapt a wire search match to a panel hit with UTF-16 offsets.
 *
 * Columns reset to 0; offsets carry the exact range for jumps and replace.
 */
export function matchToHit(match: SearchMatch): SearchHitItem {
  return {
    ...(match.scope ? { scope: match.scope } : {}),
    path: match.path,
    line: match.line,
    col: 0,
    preview: match.preview,
    documentId: match.documentId,
    revision: match.revision,
    offset: match.range.start,
    end: match.range.end,
    previewRange: match.previewRange,
    contentToken: match.contentToken,
  };
}
