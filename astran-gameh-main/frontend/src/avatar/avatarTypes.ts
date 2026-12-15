// frontend/src/avatar/avatarTypes.ts
// Tipuri + randare 3D a avatarului. Hainele/accesoriile din catalog sunt în avatarCatalog.ts.
import * as THREE from "three";
import { CATEGORIES, DEFAULT_LOOK, Look, resolveItem } from "./avatarCatalog";
import type { AnimId } from "../play/animIds";
import { normalizeAnim } from "../play/animIds";

export const BODY_SHAPES: { key: string; label: string }[] = [
  { key: "standard", label: "Standard" },
  { key: "slim", label: "Slim" },
  { key: "broad", label: "Atletic" },
];

export type AvatarBody = {
  height: number;       // 0.7..1.4
  width: number;        // 0.7..1.4
  proportions: number;  // 0.7..1.3 (trunchi vs picioare)
  head_size: number;    // 0.7..1.4
  skin_color: string;   // #rrggbb
  body_shape: "standard" | "slim" | "broad";
  look?: Look;
};

export function defaultBody(): AvatarBody {
  return { height: 1, width: 1, proportions: 1, head_size: 1, skin_color: "#E8B48C", body_shape: "standard" };
}

type BodyMeshes = { group: THREE.Group };

export function buildBodyMeshes(): BodyMeshes {
  return { group: new THREE.Group() };
}

// cutie cu muchii rotunjite (r = fracțiune din cea mai mică latură)
function box(w: number, h: number, d: number, color: string, r = 0.18) {
  const g = new THREE.BoxGeometry(w, h, d, 5, 5, 5);
  const rad = Math.min(w, h, d) * r;
  const pos = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3(), c = new THREE.Vector3(), lim = new THREE.Vector3(w / 2 - rad, h / 2 - rad, d / 2 - rad);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    c.copy(v).clamp(lim.clone().negate(), lim);
    v.sub(c).normalize().multiplyScalar(rad).add(c);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.65 }));
}

const dims = (b: AvatarBody) => ({
  legLen: 0.62 * b.height * (2 - b.proportions) * 0.6 + 0.62 * b.height * 0.4,
  torsoLen: 0.6 * b.height * b.proportions,
});

// Reconstruiește personajul (picioarele la y = 0, fața spre +Z). Folosit de editor, profil și Play.
export function layoutBody(m: BodyMeshes, body: AvatarBody) {
  m.group.traverse((o: any) => { o.geometry?.dispose(); o.material?.dispose(); });
  m.group.clear();
  const look = { ...DEFAULT_LOOK, ...body.look };
  const skin = body.skin_color;
  const item = (k: string) => resolveItem(look, k);
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: string, r?: number) => {
    const mesh = box(w, h, d, color, r);
    mesh.position.set(x, y, z);
    m.group.add(mesh);
  };
  const { legLen, torsoLen } = dims(body);
  const k = body.width * (body.body_shape === "slim" ? 0.85 : body.body_shape === "broad" ? 1.18 : 1);
  const tw = 0.56 * k, td = 0.28 * k, limb = tw / 2 - 0.008;
  const jacket = item("jacket"), shirt = item("shirt"), pants = item("pants"), shoes = item("shoes");

  // rig: fiecare membru are un pivot în articulație (șold, umăr, gât), deci hainele se mișcă odată cu el
  const joint = (name: string, x: number, y: number) => {
    const g = new THREE.Group(); g.name = name; g.position.set(x, y, 0); m.group.add(g); return g;
  };
  const put = (g: THREE.Group, w: number, h: number, d: number, x: number, y: number, z: number, color: string, r?: number) => {
    const mesh = box(w, h, d, color, r);
    mesh.position.set(x - g.position.x, y - g.position.y, z);
    g.add(mesh);
  };

  // picioare + labe
  const boot = legLen * (shoes.boot ?? 0), footH = Math.max(boot, 0.07);
  const covered = Math.min(legLen - footH, legLen * (pants.leg ?? 1));
  const bare = legLen - footH - covered;
  for (const side of [-1, 1]) {
    const x = side * tw / 4;
    const leg = joint(side < 0 ? "legL" : "legR", x, legLen);
    put(leg, limb, covered + 0.02, td, x, legLen - covered / 2, 0, look.pants_color, 0.12);
    if (bare > 0.001) put(leg, limb * 0.94, bare, td * 0.94, x, footH + bare / 2, 0, skin, 0.12);
    put(leg, limb * (boot ? 1.08 : 0.98), footH, td * 1.35, x, footH / 2, td * 0.17, boot ? look.shoes_color : skin, 0.3);
    if (boot) put(leg, limb * 1.1, 0.025, td * 1.39, x, 0.0125, td * 0.17, "#2a2d31", 0.2);
  }
  const torsoY = legLen + torsoLen / 2, top = legLen + torsoLen;
  m.group.userData.torsoY = torsoY;
  add(tw, torsoLen, td, 0, torsoY, 0, look.shirt_color, 0.14);

  // brațe + mâini cu deget mare
  const sleeveColor = jacket.id === "none" ? look.shirt_color : look.jacket_color;
  const armLen = torsoLen * 1.05, sleeve = armLen * (jacket.sleeve ?? shirt.sleeve ?? 0.4);
  const rest = armLen * 0.85 - sleeve, armW = limb * 0.92, handH = armLen * 0.15;
  for (const side of [-1, 1]) {
    const x = side * (tw / 2 + armW / 2 + 0.012);
    const arm = joint(side < 0 ? "armL" : "armR", x, top - armW / 2);
    put(arm, armW, sleeve, td * 0.95, x, top - sleeve / 2, 0, sleeveColor, 0.3);
    if (rest > 0.001) put(arm, armW * 0.9, rest + 0.02, td * 0.86, x, top - sleeve - rest / 2, 0, skin, 0.22);
    put(arm, armW * 0.96, handH, td * 0.8, x, top - armLen * 0.85 - handH / 2 + 0.01, 0, skin, 0.4);
    put(arm, armW * 0.34, handH * 0.6, td * 0.34, x - side * armW * 0.25, top - armLen * 0.9, td * 0.45, skin, 0.45);
  }

  // cap (grupul "head" ține și părul, pălăria, ochii etc.)
  const hs = 0.4 * body.head_size;
  const headY = top + 0.035 + hs / 2;
  add(0.16 * k, 0.07, 0.14 * k, 0, top + 0.02, 0, skin);
  const head = joint("head", 0, headY);
  put(head, hs, hs, hs, 0, headY, 0, skin, look.head_shape === "block" ? 0.08 : look.head_shape === "round" ? 0.48 : 0.25);

  // piesele din catalog, raportate la ancora lor
  const anchors = { head: [hs, hs, hs, headY], torso: [tw, torsoLen, td, torsoY] } as const;
  for (const key of ["eyes", "mouth", "brows", "shirt", "pants", "jacket", "hair", "hat", "glasses", "face_acc", "back", "neck"]) {
    const colorKey = CATEGORIES.find(c => c.key === key)?.color;
    const fallback = key === "pants" ? look.pants_color : colorKey ? look[colorKey] : "#14161a";
    for (const [anchor, w, h, d, x, y, z, color] of item(key).parts ?? []) {
      const [aw, ah, ad, ay] = anchors[anchor];
      const args = [w * aw, h * ah, d * ad, x * aw, ay + y * ah, z * ad, color ?? fallback] as const;
      if (anchor === "head") put(head, ...args); else add(...args);
    }
  }
}

export type Anim = AnimId;
// [picioare: amplitudine, brate: amplitudine, cadenta rad/s]
const GAIT: Record<"walk" | "run", [number, number, number]> = { walk: [0.6, 0.5, 8], run: [1.0, 1.1, 12] };

export function pickAnim(grounded: boolean, vy: number, speed: number, sinceLanding: number): Anim {
  if (!grounded) return vy > 0 ? "jump" : "fall";
  if (speed > 4.5) return "run";
  if (speed > 0.15) return "walk";
  return sinceLanding < 180 ? "land" : "idle";
}

// Tranzitii netede catre poza starii curente. Pe modele fara rig (Player Character custom) nu face nimic.
export function animateBody(root: THREE.Object3D, rawAnim: unknown = "idle", dt: number = 1 / 60) {
  // `rawAnim` poate veni de la alt jucator (retea): se accepta DOAR un ID din allowlist; orice altceva => "idle".
  // (Inainte, GAIT["constructor"] / GAIT["toString"] intorcea un obiect din prototip si strica faza animatiei cu NaN.)
  const anim = normalizeAnim(rawAnim);
  const u = root.userData;
  u.t = (u.t ?? 0) + dt;
  const gait = anim === "walk" || anim === "run" ? GAIT[anim] : undefined;
  u.phase = (u.phase ?? 0) + (gait ? gait[2] * dt : 0);
  const s = Math.sin(u.phase), breathe = Math.sin(u.t * 2) * 0.04;
  let legL = 0, legR = 0, armL = breathe, armR = -breathe, armZ = 0.02;
  if (gait) { legL = s * gait[0]; legR = -legL; armL = -s * gait[1]; armR = -armL; }
  else if (anim === "jump") { legL = -0.5; legR = 0.25; armL = armR = -2.6; }
  else if (anim === "fall") { legL = 0.2; legR = -0.2; armL = armR = -1.4; armZ = 0.7; }
  else if (anim === "land") { legL = -0.3; legR = 0.3; armL = armR = 0.45; armZ = 0.25; }
  const k = 1 - Math.exp(-14 * dt);
  for (const [name, x, z] of [["legL", legL, 0], ["legR", legR, 0], ["armL", armL, -armZ], ["armR", armR, armZ]] as const) {
    const j = root.getObjectByName(name);
    if (!j) continue;
    j.rotation.x += (x - j.rotation.x) * k;
    j.rotation.z += (z - j.rotation.z) * k;
  }
}

export function bodyHeightWorld(body: AvatarBody): number {
  const { legLen, torsoLen } = dims(body);
  return legLen + torsoLen + 0.035 + 0.4 * body.head_size;
}
