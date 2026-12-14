// Tricouri/pantaloni din Shop: template clasic 585x559 aplicat peste corp (local, remote, preview).
import * as THREE from "three";
import { Image, Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import { api } from "@/src/api/client";

type R = [number, number, number, number]; // x, y, w, h in template (originea sus-stanga)
// ordinea fetelor BoxGeometry: +x, -x, sus, jos, fata (+z), spate. +x = stanga personajului.
const TORSO: R[] = [[361,74,64,128],[165,74,64,128],[231,8,128,64],[231,204,128,64],[231,74,128,128],[427,74,128,128]];
const RIGHT: R[] = [[19,355,64,128],[151,355,64,128],[217,289,64,64],[217,485,64,64],[217,355,64,128],[85,355,64,128]];
const LEFT: R[] = [[374,355,64,128],[506,355,64,128],[308,289,64,64],[308,485,64,64],[308,355,64,128],[440,355,64,128]];

const cache = new Map<string, Promise<THREE.Texture>>();

async function load(itemId: string): Promise<THREE.Texture> {
  const { texture_url: url } = await api(`/avatar/texture/${encodeURIComponent(itemId)}`);
  let tex: any;
  if (Platform.OS === "web") tex = await new THREE.TextureLoader().loadAsync(url);
  else {
    const ext = url.startsWith("data:image/jpeg") ? "jpg" : "png";
    const uri = `${FileSystem.cacheDirectory}cloth_${itemId.replace(/\W/g, "")}.${ext}`;
    await FileSystem.writeAsStringAsync(uri, url.slice(url.indexOf(",") + 1), { encoding: "base64" });
    const [width, height] = await new Promise<[number, number]>((ok, no) => Image.getSize(uri, (w, h) => ok([w, h]), no));
    // expo-gl incarca pixelii direct din {localUri} (nu exista DOM Image pe telefon)
    tex = new THREE.Texture();
    tex.image = { data: { localUri: uri }, width, height };
    tex.isDataTexture = true;
    tex.flipY = true;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
  }
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function overlay(parent: THREE.Object3D, base: THREE.Mesh, meshes: THREE.Object3D[], rects: R[], slot: string) {
  base.geometry.computeBoundingBox();
  const size = base.geometry.boundingBox!.getSize(new THREE.Vector3());
  let top = -Infinity, bottom = Infinity; // toata lungimea membrului
  for (const m of meshes as THREE.Mesh[]) {
    m.geometry.computeBoundingBox();
    top = Math.max(top, m.position.y + m.geometry.boundingBox!.max.y);
    bottom = Math.min(bottom, m.position.y + m.geometry.boundingBox!.min.y);
  }
  const k = slot === "shirt" ? 1.07 : 1.045; // tricoul sta peste pantaloni
  const g = new THREE.BoxGeometry(size.x * k, (top - bottom) * 1.005, size.z * k);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  rects.forEach(([x, y, w, h], f) => {
    for (let i = f * 4; i < f * 4 + 4; i++)
      uv.setXY(i, (x + uv.getX(i) * w) / 585, 1 - (y + (1 - uv.getY(i)) * h) / 559);
  });
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ roughness: 0.65, alphaTest: 0.5 }));
  mesh.position.set(base.position.x, (top + bottom) / 2, base.position.z);
  mesh.name = `cloth_${slot}`;
  mesh.visible = false; // apare abia cand textura e incarcata
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

export function applyClothing(rig: THREE.Group, slot: string, itemId: string) {
  if (slot !== "shirt" && slot !== "pants") return;
  const made: THREE.Mesh[] = [];
  const torso = rig.children.find((c: any) => c.isMesh && c.position.x === 0 && Math.abs(c.position.y - rig.userData.torsoY) < 1e-4) as THREE.Mesh | undefined;
  if (torso) made.push(overlay(rig, torso, [torso], TORSO, slot));
  for (const name of slot === "shirt" ? ["armL", "armR"] : ["legL", "legR"]) {
    const joint = rig.getObjectByName(name);
    const parts = joint?.children.filter((c: any) => c.isMesh && !c.name.startsWith("cloth_")) as THREE.Mesh[] | undefined;
    if (joint && parts?.length) made.push(overlay(joint, parts[0], parts, joint.position.x < 0 ? RIGHT : LEFT, slot));
  }
  let p = cache.get(itemId);
  if (!p) cache.set(itemId, (p = load(itemId)));
  p.then((tex) => made.forEach((m) => {
    const mat = m.material as THREE.MeshStandardMaterial;
    mat.map = tex; mat.needsUpdate = true; m.visible = true;
  })).catch((e) => { cache.delete(itemId); console.log("[avatar] texture failed", e); });
}
