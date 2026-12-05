import { createContext, useContext, type ReactNode } from "react";
import type { CodeHighlighter } from "../../domain/render/types";

const CodeHighlightContext = createContext<CodeHighlighter | undefined>(undefined);

/** Give previews the code highlighter the composition root chose; without one, code stays plain. */
export function CodeHighlightProvider({ highlighter, children }: { highlighter?: CodeHighlighter; children: ReactNode }) {
  return <CodeHighlightContext.Provider value={highlighter}>{children}</CodeHighlightContext.Provider>;
}

/** Read the injected code highlighter, or undefined when none was provided. */
export function useCodeHighlighter(): CodeHighlighter | undefined {
  return useContext(CodeHighlightContext);
}
