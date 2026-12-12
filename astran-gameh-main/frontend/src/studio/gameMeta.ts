// Setarile jocului (tot ce nu e scena sau cod): pentru "ai modificari nesalvate?" si pentru ciorna. Modul PUR.
export type GameMeta = {
  title: string; description: string; category: string; subgenre: string; ageCategory: "under_18" | "16_plus" | "adult_18";
  isPublic: boolean; thumbnail: string | null; maxPlayersText: string; playerCharacterId: string | null; characterConfig: unknown;
};
const MAX_DRAFT_THUMB = 500_000; // o miniatura uriasa ar putea depasi cota si ar pierde TOATA ciorna

export const metaKey = (m: GameMeta) => JSON.stringify(m);
export function metaForDraft(m: GameMeta): Partial<GameMeta> {
  if (!m.thumbnail || m.thumbnail.length <= MAX_DRAFT_THUMB) return m;
  const { thumbnail: _big, ...rest } = m;
  return rest;
}
// ce vine de la server, in aceeasi forma (si ordine a cheilor) ca starea din ecran
export function metaFromGame(g: any): GameMeta {
  return {
    title: g.title ?? "", description: g.description || "", category: g.category || "adventure", subgenre: g.subgenre || "",
    ageCategory: g.age_category, isPublic: g.is_public, thumbnail: g.thumbnail_url || null,
    maxPlayersText: String(g.max_players ?? 20), playerCharacterId: g.player_character_model_id ?? null,
    characterConfig: g.player_character_config ?? {},
  };
}
