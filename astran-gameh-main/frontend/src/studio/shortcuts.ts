// Scurtaturi de tastatura pentru editor pe web/desktop. Modul PUR (testat in shortcuts.test.mts).
export type ShortcutAction = "save" | "delete" | "deselect" | "focus";
type KeyLike = { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; repeat?: boolean };

export function shortcutFor(e: KeyLike, typing: boolean): ShortcutAction | null {
  const k = e.key.toLowerCase();
  if (e.altKey || e.repeat) return null;
  if (e.ctrlKey || e.metaKey) return k === "s" ? "save" : null; // Ctrl+S merge si din campuri de text
  if (typing) return null;
  if (k === "delete" || k === "backspace") return "delete";
  if (k === "escape") return "deselect";
  return k === "f" ? "focus" : null;
}
