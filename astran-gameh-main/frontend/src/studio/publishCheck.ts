// frontend/src/studio/publishCheck.ts
// Verificarea proiectului inainte de publicare (Publish workflow). Modul PUR, testat in publishCheck.test.mts.
// Detecteaza ce se poate sti DOAR din date (setari, scena, fisiere). NU poate garanta ca scripturile se compileaza fara
// eroare: pentru asta exista Playtest / butonul Run (intoarce erorile pe linie); verificarea o spune explicit.
export type PublishIssue = {
  id: string;
  severity: "error" | "warning" | "info";
  message: string;
  fix?: "meta" | "thumbnail" | "scene" | "code";
};

type Obj = { type?: string; initial?: boolean; spawnKind?: string };
export type PublishInput = {
  title: string;
  description: string;
  thumbnail: string | null;
  ageCategory: string | null;
  scene: { objects?: Obj[]; terrain?: { size?: number } | null };
  files: { path: string; source: string; target?: string }[];
  missingAssets?: number;      // modele atasate care nu mai exista (GET /games/{id}/assets -> missing_ids)
};

export const SCENE_OBJECT_LIMIT = 1000;    // ca backend scene_validation.MAX_SCENE_OBJECTS

const isLua = (p: string) => /\.luau?$/.test(p);
const isSpawn = (o: Obj) => o.type === "spawn" && o.spawnKind !== "checkpoint";

export function checkProject(i: PublishInput): { issues: PublishIssue[]; errors: number; warnings: number; canPublish: boolean } {
  const issues: PublishIssue[] = [];
  const add = (id: string, severity: PublishIssue["severity"], message: string, fix?: PublishIssue["fix"]) => issues.push({ id, severity, message, fix });
  const title = i.title.trim();
  const objects = Array.isArray(i.scene?.objects) ? i.scene.objects : [];
  const luaFiles = i.files.filter(f => isLua(f.path));
  const hasContent = objects.length > 0 || !!i.scene?.terrain || luaFiles.some(f => f.source.trim() !== "");

  if (!title) add("title-empty", "error", "Jocul nu are nume.", "meta");
  else if (title.length < 3) add("title-short", "warning", "Numele e foarte scurt (sub 3 caractere).", "meta");
  if (!i.ageCategory) add("age-missing", "error", "Alege categoria de vârstă a jocului.", "meta");
  if (!i.description.trim()) add("desc-empty", "warning", "Jocul nu are descriere: jucătorii nu vor ști despre ce e vorba.", "meta");
  if (!i.thumbnail) add("thumb-missing", "warning", "Jocul nu are icon (thumbnail).", "thumbnail");

  if (!hasContent) add("empty-game", "error", "Jocul e gol: nicio piesă în scenă, niciun teren și niciun script.", "scene");
  if (objects.length > SCENE_OBJECT_LIMIT) add("too-many-objects", "error", `Scena are ${objects.length} obiecte; maximul e ${SCENE_OBJECT_LIMIT}.`, "scene");
  else if (objects.length > SCENE_OBJECT_LIMIT * 0.9) add("many-objects", "warning", `Scena are ${objects.length} obiecte, aproape de maximul de ${SCENE_OBJECT_LIMIT}.`, "scene");
  const spawns = objects.filter(isSpawn);
  if (hasContent && spawns.length === 0) add("no-spawn", "warning", "Nu ai niciun Spawn Point: jucătorii pornesc la (0, 0, 0).", "scene");
  if (spawns.filter(s => s.initial).length > 1) add("multi-initial", "warning", "Mai mulți Spawn Points sunt marcați ca inițiali; se folosește unul singur.", "scene");
  const tsize = i.scene?.terrain?.size;
  if (typeof tsize === "number" && tsize < 80) add("small-terrain", "warning", `Terenul are doar ${tsize} m: în afara lui solul din joc e plat la y=0.`, "scene");

  const serverLua = luaFiles.filter(f => (f.target ?? "server") === "server");
  if (serverLua.length > 0 && !i.files.some(f => f.path === "main.lua" && (f.target ?? "server") === "server"))
    add("no-main", "error", "Ai scripturi Server, dar lipsește main.lua (punctul de intrare). Jocul nu va porni scripturile.", "code");
  for (const f of luaFiles) if (!f.source.trim()) add(`empty-script:${f.path}`, "warning", `Scriptul „${f.path}” e gol.`, "code");

  if ((i.missingAssets ?? 0) > 0) add("missing-assets", "warning", `${i.missingAssets} model(e) atașate nu mai există și vor fi ignorate.`, "scene");
  if (luaFiles.length > 0) add("scripts-unchecked", "info", "Scripturile nu pot fi verificate sintactic aici. Rulează Playtest sau Run ca să vezi erorile cu linie.", "code");

  const rank = { error: 0, warning: 1, info: 2 } as const;
  issues.sort((a, b) => rank[a.severity] - rank[b.severity]);
  const errors = issues.filter(x => x.severity === "error").length;
  return { issues, errors, warnings: issues.filter(x => x.severity === "warning").length, canPublish: errors === 0 };
}
