// ID-urile de animatie permise in multiplayer. OGLINDA a allowlist-ului de pe server
// (backend/astran_sandbox/anim_policy.py) - serverul ramane autoritatea finala; clientul valideaza in plus,
// ca sa nu trimita si sa nu aplice niciodata o valoare in afara listei (ex. de la un alt jucator modificat).
// Fisier fara dependente (nici React, nici three), ca sa poata fi testat direct cu node.
export const ANIM_IDS = ["idle", "walk", "run", "jump", "fall", "land"] as const;
export type AnimId = (typeof ANIM_IDS)[number];

const ANIM_SET: ReadonlySet<string> = new Set<string>(ANIM_IDS);

// Potrivire EXACTA, fara trim/lower-case/conversie: " jump", "JUMP", 1, null, ["jump"] => false.
export function isAnimId(v: unknown): v is AnimId {
  return typeof v === "string" && ANIM_SET.has(v);
}

// Orice valoare necunoscuta devine `fallback` (implicit "idle"); nu se foloseste niciodata ca cheie/expresie.
export function normalizeAnim(v: unknown, fallback: AnimId = "idle"): AnimId {
  return isAnimId(v) ? v : fallback;
}
