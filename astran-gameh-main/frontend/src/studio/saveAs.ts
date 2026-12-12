// frontend/src/studio/saveAs.ts
// "Save As": copia unui joc devine un joc NOU, prin ecranul normal de creare (cu parola proiectului, categoria de varsta si
// toate validarile serverului) - nu printr-un shortcut care ar ocoli securitatea. Aici doar transportam starea in memorie,
// o singura data (takeCopy goleste). Copie profunda: modificarile din jocul nou nu se intorc in original.
export type GameCopy = {
  title: string; description: string; category: string; subgenre: string; ageCategory: string | null;
  scene: unknown; files: unknown[]; folders: string[]; assetIds: string[]; maxPlayers: string;
};
let pending: GameCopy | null = null;
export function stashCopy(c: GameCopy): void { pending = JSON.parse(JSON.stringify(c)); }
export function takeCopy(): GameCopy | null { const c = pending; pending = null; return c; }
export function copyTitle(title: string, max = 60): string {
  const base = title.trim() || "Game";
  if (/\(copy( \d+)?\)$/.test(base)) return base;   // nu dublam sufixul
  const suffix = " (copy)";
  return base.slice(0, max - suffix.length).trimEnd() + suffix;
}
