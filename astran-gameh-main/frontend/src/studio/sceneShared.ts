import { boxFor, AABB as CollisionBox } from "@/src/play/collision";
// frontend/src/studio/sceneShared.ts
// Tipuri si functii folosite si de editor (studio/create.tsx), si de jocul propriu-zis (play/[id].tsx).
import * as THREE from "three";
import { getModelAsset } from "@/src/studio/modelAssets";
import { SceneMaterial, SceneAttrs, objectOpacity, materialParams } from "@/src/studio/sceneProps";
import type { SceneTerrain } from "@/src/studio/terrain";
import type { SceneLighting } from "@/src/studio/lighting";
import type { UiElement } from "@/src/studio/uiLayout";

export type ObjType = "cube" | "sphere" | "cylinder" | "cone" | "tree" | "wedge" | "plane" | "spawn";

// "spawn" e un tip generic de marker (nu de gameplay obisnuit): acopera atat Spawn
// Point-urile cat si Checkpoint-urile, diferentiate prin campul spawnKind de mai jos.
// Le tratam la fel din punct de vedere al tipului (SPAWN_TYPE) ca sa nu stricam nimic
// din ce depinde deja de el (fizica, runner-ul Luau, filtrarea din Studio) - doar
// comportamentul lor in Play difera dupa spawnKind.
export type SpawnKind = "spawn" | "checkpoint";

export type SceneObj = {
  id: string;
  type: string;
  x: number;
  y: number;
  z: number;
  color: string;
  scale: number; // scala uniforma (compatibila cu jocurile vechi)
  rx?: number; // rotatie in grade
  ry?: number;
  rz?: number;
  sx?: number; // intindere pe axa (se inmulteste cu scale); implicit 1
  sy?: number;
  sz?: number;
  name?: string;
  // ---------- Explorer (organizare; nu influenteaza Play) ----------
  folderId?: string; // folderul din scene.folders in care sta obiectul; lipsa = radacina (Workspace)
  parentId?: string; // obiectul-parinte: se muta impreuna cu el (doar in Studio)
  anchored?: boolean; // false = cade si se ciocneste in Play; lipsa = fix (ca inainte)
  locked?: boolean;  // blocat: nu se poate selecta din viewport (doar din Explorer), ca sa nu fie mutat accidental
  // ---------- Properties (se randeaza si in Play prin buildMesh; lipsa = aspectul vechi) ----------
  material?: SceneMaterial;   // matte | glossy | metal | glass | neon
  transparency?: number;      // 0 (opac) .. 1 (invizibil)
  attributes?: SceneAttrs;    // {nume: text | numar | bool}, citite din Luau cu part:GetAttribute("nume")
  // ---------- Modele din Shop (doar cand type === "model") ----------
  // assetId = item_id-ul REAL din Shop (acelasi id ca la Assets.load("id")); geometria se incarca de la server
  // prin acelasi resolver ca Assets.load - vezi studio/modelAssets.ts. ex/ey/ez = dimensiunea naturala a
  // modelului (la scale 1), salvata ca sa putem calcula coliziunea in Play fara sa asteptam geometria.
  assetId?: string;
  ex?: number;
  ey?: number;
  ez?: number;
  visible?: boolean; // implicit true; daca false, nu se randeaza in Play (dar tot exista in Studio, semi-transparent)
  solid?: boolean;   // implicit true pentru obiecte normale, false pentru spawn; controleaza collision in Play

  // ---------- Spawn Points & Checkpoints (doar cand type === "spawn") ----------
  // Vezi si play/[id].tsx pentru logica de spawn initial / checkpoint activ / respawn,
  // si studio/create.tsx + studio/Inspector.tsx pentru UI-ul din Game Studio.
  spawnKind?: SpawnKind; // implicit "spawn" - pastreaza compatibilitatea cu Spawn Point-urile vechi (dinainte de checkpoint-uri si spawn-uri multiple)
  initial?: boolean;     // doar cand spawnKind === "spawn": acesta e spawn-ul initial al jocului (primul loc unde apare playerul)? Un singur obiect ar trebui sa aiba true la un moment dat - vezi setInitialSpawn() din create.tsx, care garanteaza asta
  enabled?: boolean;     // implicit true; daca false, punctul nu functioneaza deloc in Play (nu e ales ca spawn initial, nu se activeaza ca checkpoint), indiferent de Visible/Solid
  teamId?: string;       // rezervat pentru reguli viitoare de spawn pe echipe/grupuri (spawn doar pentru echipa X) - neimplementat inca, dar campul exista ca arhitectura sa nu presupuna un singur spawn "universal"
};

// BASEPLATE: groundWidth/groundDepth sunt proprietati REALE ale scenei (ca sky/ground),
// NU un obiect din `objects[]` - intentionat, ca sa nu poata fi niciodata prins accidental
// in selectie multipla, duplicare, rotatie sau scalare uniforma ca un cub oarecare. Se
// editeaza DOAR printr-un panou dedicat (vezi BaseplateInspector din studio/create.tsx).
// Lipsa lor (jocuri vechi) cade pe DEFAULT_GROUND_WIDTH/DEPTH de mai jos - comportament
// identic cu gridul fix de dinainte de aceasta functionalitate.
// Folder de organizare in Explorer. Obiectele raman intr-o lista plata (scene.objects); apartenenta e doar prin folderId,
// deci Play, fizica si runner-ul Luau nu sunt afectate. parentId lipsa = folder de radacina.
export type SceneFolder = { id: string; name: string; parentId?: string };

export type Scene = {
  objects: SceneObj[];
  sky: string;
  ground: string;
  groundWidth?: number;
  groundDepth?: number;
  folders?: SceneFolder[]; // lipsa la jocurile vechi = niciun folder (compatibil)
  terrain?: SceneTerrain;  // Terrain Editor: heightmap + materiale pictate + apa (lipsa = fara terrain)
  lighting?: SceneLighting; // Lighting Editor: ambient / soare / ceata (lipsa = aspectul vechi)
  ui?: UiElement[];         // UI Editor: interfata jocului (butoane, text, cadre, iconite); lipsa = fara interfata
};

export const GROUND_MIN = 4;
export const GROUND_MAX = 2000;
export const DEFAULT_GROUND_WIDTH = 100;
export const DEFAULT_GROUND_DEPTH = 100;

export function groundWidthOf(s: Pick<Scene, "groundWidth">): number {
  const v = s.groundWidth;
  return typeof v === "number" && v > 0 ? v : DEFAULT_GROUND_WIDTH;
}

export function groundDepthOf(s: Pick<Scene, "groundDepth">): number {
  const v = s.groundDepth;
  return typeof v === "number" && v > 0 ? v : DEFAULT_GROUND_DEPTH;
}

export function clampGroundSize(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_GROUND_WIDTH;
  return Math.max(GROUND_MIN, Math.min(GROUND_MAX, Math.round(v)));
}

// Geometria reala a Baseplate-ului - un segment pe unitate (pastreaza densitatea gridului
// de dinainte: 20x20 unitati = 20x20 segmente), plafonat ca sa nu generam zeci de mii de
// triunghiuri pentru un Baseplate foarte mare.
const MAX_GRID_SEGMENTS = 200;

export function buildGroundGeometry(width: number, depth: number): THREE.PlaneGeometry {
  const segX = Math.max(1, Math.min(MAX_GRID_SEGMENTS, Math.round(width)));
  const segZ = Math.max(1, Math.min(MAX_GRID_SEGMENTS, Math.round(depth)));
  return new THREE.PlaneGeometry(width, depth, segX, segZ);
}

export const PALETTE = ["#CCFF00", "#FF3366", "#00E5FF", "#FFD500", "#00FF66", "#FF9500", "#B266FF", "#FFFFFF", "#666666"];

// "spawn" e un marker special, nu un obiect de gameplay obisnuit: nu apare in lista ADD alaturi
// de restul formelor cu acelasi tratament - vezi SPAWN_TYPE mai jos si tratarea lui separata in Studio.
export const OBJ_TYPES: ObjType[] = ["cube", "sphere", "cylinder", "cone", "tree", "wedge", "plane"];
export const SPAWN_TYPE: ObjType = "spawn";

// Culorile disctinctive pentru cele doua "specii" de marker spawn - folosite in Studio (disc-ul
// semi-transparent) si in Play (daca creatorul alege sa le faca Visible).
export const SPAWN_COLOR = "#CCFF00";
export const CHECKPOINT_COLOR = "#00E5FF";

const OBJ_ICON: Record<string, string> = {
  cube: "cube-outline",
  sphere: "circle-outline",
  cylinder: "cylinder",
  cone: "triangle-outline",
  tree: "pine-tree",
  wedge: "slope-uphill",
  plane: "square-outline",
  model: "package-variant-closed",
  spawn: "map-marker-radius-outline",
};

const CHECKPOINT_ICON = "flag-checkered";

export function iconFor(type: string): string {
  return OBJ_ICON[type] ?? "cube-outline";
}

// Normalizeaza spawnKind (implicit "spawn" daca lipseste - Spawn Point-urile vechi, salvate
// inainte de aceasta functionalitate, nu au campul si trebuie sa se comporte ca inainte).
export function spawnKindOf(o: Pick<SceneObj, "spawnKind">): SpawnKind {
  return o.spawnKind === "checkpoint" ? "checkpoint" : "spawn";
}

export function isCheckpoint(o: Pick<SceneObj, "type" | "spawnKind">): boolean {
  return o.type === SPAWN_TYPE && spawnKindOf(o) === "checkpoint";
}

export function isSpawnPoint(o: Pick<SceneObj, "type" | "spawnKind">): boolean {
  return o.type === SPAWN_TYPE && spawnKindOf(o) === "spawn";
}

// Icon-ul corect pentru un obiect din scena: Spawn Point si Checkpoint au acelasi `type`
// ("spawn"), dar icoane diferite dupa spawnKind - de-aia foloseste obiectul intreg, nu doar type.
export function iconForObj(o: Pick<SceneObj, "type" | "spawnKind">): string {
  if (o.type === SPAWN_TYPE) return isCheckpoint(o) ? CHECKPOINT_ICON : OBJ_ICON.spawn;
  return iconFor(o.type);
}

// Culoarea "de marker" a unui Spawn Point / Checkpoint (ignora obj.color - la fel ca inainte,
// cand orice spawn era mereu galben-verde; acum verde = spawn, cyan = checkpoint).
export function spawnMarkerColor(o: Pick<SceneObj, "type" | "spawnKind">): string {
  return isCheckpoint(o) ? CHECKPOINT_COLOR : SPAWN_COLOR;
}

export function isSolidDefault(type: string): boolean {
  return type !== "spawn";
}

// Pana (rampa): prisma triunghiulara 1x1x1, inalta la spate (z=-0.5) si coborand spre fata (z=+0.5).
function wedgeGeometry(): THREE.BufferGeometry {
  const A = [-0.5, -0.5, -0.5], B = [0.5, -0.5, -0.5], C = [-0.5, -0.5, 0.5], D = [0.5, -0.5, 0.5], E = [-0.5, 0.5, -0.5], F = [0.5, 0.5, -0.5];
  const tris = [
    [A, C, E], [B, F, D],           // laterale (-x, +x)
    [A, B, D], [A, D, C],           // baza (-y)
    [A, E, F], [A, F, B],           // spate (-z)
    [E, D, F], [E, C, D],           // panta
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(tris.flat(2), 3));
  g.computeVertexNormals();
  return g;
}

export function geometryFor(type: string): THREE.BufferGeometry {
  if (type === "cube") return new THREE.BoxGeometry(1, 1, 1);
  if (type === "sphere") return new THREE.SphereGeometry(0.6, 20, 16);
  if (type === "cylinder") return new THREE.CylinderGeometry(0.5, 0.5, 1.2, 20);
  if (type === "cone") return new THREE.ConeGeometry(0.6, 1.2, 20);
  if (type === "spawn") return new THREE.CylinderGeometry(0.6, 0.6, 0.05, 24); // disc plat, marcheaza locul
  if (type === "plane") { // placa subtire 1 x 0.05 x 1, cu baza la y=0 local ca toate celelalte forme
    const g = new THREE.BoxGeometry(1, 0.05, 1);
    g.translate(0, -0.475, 0);
    return g;
  }
  if (type === "wedge") return wedgeGeometry();
  return new THREE.ConeGeometry(0.7, 1.6, 8);
}

type TransformLike = Pick<SceneObj, "x" | "y" | "z" | "scale" | "rx" | "ry" | "rz" | "sx" | "sy" | "sz">;

// Pune pozitia, rotatia si scala unui obiect 3D dupa datele din scena.
export function applyTransform(m: THREE.Object3D, o: TransformLike) {
  const sx = o.scale * (o.sx ?? 1);
  const sy = o.scale * (o.sy ?? 1);
  const sz = o.scale * (o.sz ?? 1);
  const d = Math.PI / 180;
  m.scale.set(sx, sy, sz);
  m.position.set(o.x, o.y + 0.5 * sy, o.z);
  m.rotation.set((o.rx ?? 0) * d, (o.ry ?? 0) * d, (o.rz ?? 0) * d);
}

export const MODEL_TYPE = "model";

// Obiect de model din Shop a carui geometrie nu s-a incarcat (inca / deloc): in Studio ramane o cutie rosie
// semi-transparenta, selectabila si stergabila, ca eroarea sa fie vizibila - niciodata un model "fals" care
// pare ca a mers.
function buildModelMesh(o: SceneObj): THREE.Mesh {
  const asset = getModelAsset(o.assetId);
  if (asset) {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, color: new THREE.Color("#ffffff"), roughness: 0.6, metalness: 0.05 });
    const m = new THREE.Mesh(asset.geometry.clone(), mat);
    m.userData.modelReady = true;
    applyTransform(m, o);
    return m;
  }
  const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color("#ff3355"), transparent: true, opacity: 0.35, roughness: 0.8 });
  const box = new THREE.BoxGeometry(o.ex ?? 1, o.ey ?? 1, o.ez ?? 1);
  box.translate(0, ((o.ey ?? 1) - 1) / 2, 0); // baza pe y = obj.y, ca la modelul real (vezi applyTransform)
  const m = new THREE.Mesh(box, mat);
  m.userData.modelReady = false;
  applyTransform(m, o);
  return m;
}

// Aplica Material + Transparency pe materialul three.js al unui obiect (folosit si de Play, si de editor).
// Apeleaza-l DUPA ce ai setat mat.color: neon copiaza culoarea in emissive.
export function applyObjectMaterial(mat: THREE.MeshStandardMaterial, o: SceneObj) {
  const p = materialParams(o.material);
  mat.roughness = p.roughness;
  mat.metalness = p.metalness;
  if (p.emissive) { mat.emissive.copy(mat.color); mat.emissiveIntensity = 0.8; }
  else { mat.emissive.set(0x000000); mat.emissiveIntensity = 1; }
  const op = objectOpacity(o);
  mat.transparent = op < 1;
  mat.opacity = op;
}

export function buildMesh(o: SceneObj): THREE.Mesh {
  if (o.type === MODEL_TYPE) return buildModelMesh(o);
  const isSpawn = o.type === "spawn";
  const mat = new THREE.MeshStandardMaterial({
    // culoare invalida (ex. un string arbitrar dintr-o scena veche) cade pe gri, in loc sa arunce / sa umple consola
    color: new THREE.Color(isSpawn ? spawnMarkerColor(o) : (/^#[0-9a-fA-F]{3,8}$/.test(String(o.color)) ? o.color : "#a3a3a3")),
  });
  applyObjectMaterial(mat, o);
  const m = new THREE.Mesh(geometryFor(o.type), mat);
  applyTransform(m, o);
  return m;
}

// Cutia de coliziune a unui obiect solid - folosita in Play pentru a opri jucatorul sa treaca prin el.
// Calculul (inclusiv rotatia) e in src/play/collision.ts.
export type AABB = CollisionBox;
export const aabbFor = (o: SceneObj): AABB => boxFor(o);
