// App keys outside the editor (domain): Normal-mode `:Marxen` mappings read from
// vimrc, matched against keys serialized by `serializeVimKey`.

/** Neovim's bundled defaults, used when no Neovim reports its own mappings. */
export const DEFAULT_APP_KEYS: Readonly<Record<string, string>> = { "<Space>f": "hints", gt: "tab-next", gT: "tab-prev" };

/** Key names whose `serializeVimKey` form is a plain character. */
const PLAIN: Record<string, string> = { "<space>": " ", "<bar>": "|", "<bslash>": "\\", "<lt>": "<LT>" };

/** Comparable form of one key: named keys ignore case, characters keep it. */
function canonical(key: string): string {
  return key.length > 1 && key.startsWith("<") ? (PLAIN[key.toLowerCase()] ?? key.toLowerCase()) : key;
}

/** Split key notation such as `<Space>f` into keys comparable with typed ones. */
export function keySequence(lhs: string): string[] {
  return (lhs.match(/<[^<>]+>|./gu) ?? []).map(canonical);
}

/** What `typed` reaches: a full mapping's command, a prefix still waiting for keys, or nothing. */
export function matchAppKeys(typed: readonly string[], keys: Readonly<Record<string, string>>): { command?: string; pending: boolean } {
  const wanted = typed.map(canonical);
  let pending = false;
  for (const [lhs, command] of Object.entries(keys)) {
    const sequence = keySequence(lhs);
    if (!wanted.every((key, index) => sequence[index] === key)) continue;
    if (sequence.length === wanted.length) return { command, pending: false };
    pending = true;
  }
  return { pending };
}
