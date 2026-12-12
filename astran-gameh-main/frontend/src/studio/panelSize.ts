// Inaltimea panourilor andocate (Explorer / Terrain / Lighting). Panoul nu acopera niciodata mai mult de 60% din ecran.
export const PANEL_MIN = 160;
export const PANEL_DEFAULT = 300;

export function clampPanel(h: number, screenH: number): number {
  const max = Math.max(PANEL_MIN, Math.round(screenH * 0.6));
  return Number.isFinite(h) ? Math.min(max, Math.max(PANEL_MIN, Math.round(h))) : Math.min(max, PANEL_DEFAULT);
}

// Pe ecrane late (calculator, tableta pe orizontala) panoul sta in dreapta vizualizarii, nu sub ea.
export const SIDE_PANEL_WIDTH = 320;
export const SIDE_MIN = 260;
export function clampSide(w: number, screenW: number): number {
  const max = Math.max(SIDE_MIN, Math.round(screenW * 0.45));
  return Number.isFinite(w) ? Math.min(max, Math.max(SIDE_MIN, Math.round(w))) : Math.min(max, SIDE_PANEL_WIDTH);
}
// Mai multe panouri deschise in coloana laterala isi impart inaltimea (altfel doar primul se vedea).
export const splitHeight = (total: number, open: number) => Math.floor(total / Math.max(1, open));
export const isWideLayout = (width: number, height: number) => width >= 900 && width > height;
