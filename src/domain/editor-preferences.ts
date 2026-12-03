// Deterministic editor preferences model (domain).
//
// View-only theme/font/wrap settings. No Tauri, DOM, React, or browser
// globals: persistence lives in infrastructure storage and document/AI state
// stays native-owned.

import type { ThemeId } from "./workspace-content";
import { DEFAULT_SEED_COLOR, isSeedColor } from "./color-scheme";

/** Supported viewport anchors for notifications outside the editor layout. */
export const NOTIFICATION_POSITIONS = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"] as const;
/** Persisted notification anchor. */
export type NotificationPosition = typeof NOTIFICATION_POSITIONS[number];

/** View preferences for the CodeMirror editor chrome. */
export interface EditorPreferences {
  theme: ThemeId;
  /** Material 3 seed color (`#rrggbb`) that generates the light and dark palettes. */
  seedColor: string;
  fontSize: number;
  lineHeight: number;
  wordWrap: boolean;
  /** Show source line numbers in every editor mode, live preview included. */
  lineNumbers: boolean;
  highlightActiveLine: boolean;
  /** Add Markdown hard-break spaces on Insert-mode prose-line Enter. */
  hardBreakOnEnter: boolean;
  /** Continue Markdown lists and quotes on Insert-mode Enter; an empty item ends the list. */
  continueListOnEnter: boolean;
  notificationPosition: NotificationPosition;
  /** Folder for pasted or dropped images: relative to the document, or to the workspace root with a leading `/`. */
  imageFolder: string;
  /** File name pattern for pasted or dropped images; see `imageFileName`. */
  imageName: string;
  /** Ask before appending `.md` to a new file name; off appends silently. */
  confirmMarkdownExtension: boolean;
  /** pandoc executable for PDF export: a name on PATH or a full path. */
  pandocPath: string;
  /** Extra pandoc arguments, shell-quoted; Marxen adds `-o <file>` and feeds the note on stdin. */
  pandocArgs: string;
}

/** First-run defaults: dark theme with readable Japanese typography. */
export const DEFAULT_EDITOR_PREFERENCES: EditorPreferences = {
  theme: "dark", seedColor: DEFAULT_SEED_COLOR, fontSize: 15, lineHeight: 1.7,
  wordWrap: true, lineNumbers: true, highlightActiveLine: true,
  hardBreakOnEnter: false, continueListOnEnter: true,
  notificationPosition: "bottom-right",
  imageFolder: "images", imageName: "{name}", confirmMarkdownExtension: false,
  pandocPath: "pandoc", pandocArgs: "--pdf-engine=lualatex -V documentclass=ltjsarticle",
};

/**
 * Normalize unknown stored JSON into valid preferences, clamping per field.
 *
 * Unknown themes reset to dark; font sizes round to 11..28; line heights
 * clamp to 1.2..2.4; non-boolean flags reset to defaults.
 */
export function normalizeEditorPreferences(value: unknown): EditorPreferences {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const fallback = DEFAULT_EDITOR_PREFERENCES;
  /** Clamp a numeric field into range or return its default. */
  const number = (key: string, min: number, max: number, defaultValue: number) =>
    typeof raw[key] === "number" && Number.isFinite(raw[key]) ? Math.min(max, Math.max(min, raw[key])) : defaultValue;
  /** Read a boolean field or return its default. */
  const bool = (key: string, defaultValue: boolean) => typeof raw[key] === "boolean" ? raw[key] as boolean : defaultValue;
  /** Read a bounded text field or return its default. */
  const text = (key: string, defaultValue: string, max = 200) => typeof raw[key] === "string" && raw[key].length <= max ? raw[key] as string : defaultValue;
  return {
    theme: ["dark", "light", "contrast"].includes(raw.theme as string) ? raw.theme as ThemeId : fallback.theme,
    seedColor: isSeedColor(raw.seedColor) ? raw.seedColor.toLowerCase() : fallback.seedColor,
    fontSize: Math.round(number("fontSize", 11, 28, fallback.fontSize)),
    lineHeight: number("lineHeight", 1.2, 2.4, fallback.lineHeight),
    wordWrap: bool("wordWrap", fallback.wordWrap),
    lineNumbers: bool("lineNumbers", fallback.lineNumbers),
    highlightActiveLine: bool("highlightActiveLine", fallback.highlightActiveLine),
    hardBreakOnEnter: bool("hardBreakOnEnter", fallback.hardBreakOnEnter),
    continueListOnEnter: bool("continueListOnEnter", fallback.continueListOnEnter),
    notificationPosition: NOTIFICATION_POSITIONS.includes(raw.notificationPosition as NotificationPosition)
      ? raw.notificationPosition as NotificationPosition : fallback.notificationPosition,
    imageFolder: text("imageFolder", fallback.imageFolder),
    imageName: text("imageName", fallback.imageName).trim() || fallback.imageName,
    confirmMarkdownExtension: bool("confirmMarkdownExtension", fallback.confirmMarkdownExtension),
    pandocPath: text("pandocPath", fallback.pandocPath, 1000).trim() || fallback.pandocPath,
    pandocArgs: text("pandocArgs", fallback.pandocArgs, 2000),
  };
}
