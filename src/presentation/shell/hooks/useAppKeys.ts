import { useEffect, useRef } from "react";
import { matchAppKeys } from "../../../domain/app-keys";
import { serializeVimKey } from "../../../domain/vim-keys";

/** Neovim's default `timeoutlen`: an unfinished key sequence is dropped after this. */
const TIMEOUT_MS = 1000;
/** Fields where keys are text, never app keys. */
const TYPING = 'input:not([type=checkbox]):not([type=radio]),textarea,select,[role="dialog"]';
/** Controls Space presses natively; an abandoned Space prefix still presses them. */
const PRESSABLE = 'button,[role="button"],summary,input[type=checkbox],input[type=radio]';

/**
 * Run vimrc's Normal-mode `:Marxen` mappings while focus is outside the editor:
 * on the sidebar, a database or any other control, as Vimium does.
 *
 * Keys are read in the capture phase because widgets such as databases stop
 * their key events from bubbling. Inside the editor Neovim runs the same mappings.
 */
export function useAppKeys(keys: Readonly<Record<string, string>>, run: (command: string) => void): void {
  const latest = useRef({ keys, run });
  latest.current = { keys, run };
  useEffect(() => {
    let typed: string[] = [];
    let origin: Element | null = null;
    let swallowed = "";
    let timer = 0;
    /** Drop the unfinished sequence; a lone Space on a button still presses it. */
    const reset = (replay: boolean) => {
      window.clearTimeout(timer);
      if (replay && typed.length === 1 && typed[0] === " " && origin?.matches(PRESSABLE) && origin.isConnected) (origin as HTMLElement).click();
      typed = [];
      origin = null;
    };
    /** Advance the sequence by one key and run a completed mapping. */
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.isComposing || event.defaultPrevented || document.querySelector(".marxen-hints")) return;
      const target = event.target instanceof Element ? event.target : null;
      // The editor text is Neovim's; widgets inside it (a database) are not.
      if (target?.closest(TYPING) || target?.matches('.cm-content,[contenteditable="true"]')) return reset(false);
      const key = serializeVimKey(event);
      if (!key) return;
      let next = [...typed, key];
      let match = matchAppKeys(next, latest.current.keys);
      if (!match.command && !match.pending && typed.length > 0) {
        reset(true);
        next = [key];
        match = matchAppKeys(next, latest.current.keys);
      }
      if (!match.command && !match.pending) return;
      event.preventDefault();
      event.stopPropagation();
      swallowed = event.code;
      if (typed.length === 0) origin = target;
      if (match.command) {
        reset(false);
        latest.current.run(match.command);
        return;
      }
      typed = next;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => reset(true), TIMEOUT_MS);
    };
    /** Keep a swallowed Space from pressing the focused button on release. */
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== swallowed) return;
      swallowed = "";
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      reset(false);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, []);
}
