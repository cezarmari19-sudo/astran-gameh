// Tastatura si rotita mouse-ului pentru viewport-ul Studio pe web. Modul PUR (testat in webInput.test.mts).
export type CameraMove = "forward" | "back" | "left" | "right" | "up" | "down";

const KEYS: Record<string, CameraMove> = {
  KeyW: "forward", ArrowUp: "forward", KeyS: "back", ArrowDown: "back",
  KeyA: "left", ArrowLeft: "left", KeyD: "right", ArrowRight: "right",
  KeyE: "up", Space: "up", KeyQ: "down",
};

type KeyLike = { code: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; target?: unknown };

// null = tasta nu misca camera (scrii intr-un camp sau e o scurtatura, ex. Ctrl+D).
export function cameraMoveFor(e: KeyLike): CameraMove | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const el = e.target as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  if (el?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el?.tagName ?? "")) return null;
  return KEYS[e.code] ?? null;
}

// Distanta de deplasare a camerei pentru un eveniment de rotita (pozitiv = inainte).
export function wheelDolly(deltaY: number): number {
  return Math.max(-3, Math.min(3, -deltaY * 0.01));
}
