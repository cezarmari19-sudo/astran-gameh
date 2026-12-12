// frontend/src/studio/terrainMesh.ts
// Partea three.js a Terrain-ului: mesh cu culori pe varf (materialele pictate) + planul apei.
// Folosit identic de Studio (editare live) si de Play (randare). Geometria vine din terrain.ts (SceneTerrain).
import * as THREE from "three";
import { SceneTerrain, TERRAIN_COLORS, TERRAIN_MATERIALS } from "@/src/studio/terrain";

const PALETTE = TERRAIN_MATERIALS.map(m => new THREE.Color(TERRAIN_COLORS[m]));

function fillAttributes(geo: THREE.BufferGeometry, t: SceneTerrain) {
  const w = t.res + 1, cell = t.size / t.res, half = t.size / 2;
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const col = geo.getAttribute("color") as THREE.BufferAttribute;
  for (let j = 0; j < w; j++) {
    for (let i = 0; i < w; i++) {
      const k = j * w + i;
      pos.setXYZ(k, -half + i * cell, t.heights[k], -half + j * cell);
      const c = PALETTE[t.paint[k]] ?? PALETTE[0];
      col.setXYZ(k, c.r, c.g, c.b);
    }
  }
  pos.needsUpdate = true;
  col.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
}

export function buildTerrainMesh(t: SceneTerrain): THREE.Mesh {
  const w = t.res + 1;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(w * w * 3), 3));
  geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(w * w * 3), 3));
  const index: number[] = [];
  for (let j = 0; j < t.res; j++) {
    for (let i = 0; i < t.res; i++) {
      const a = j * w + i, b = a + 1, c = a + w, d = c + 1;
      index.push(a, c, b, b, c, d); // sensul de infasurare da normale in sus (+y)
    }
  }
  geo.setIndex(index);
  fillAttributes(geo, t);
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }));
  mesh.userData = { terrain: true, res: t.res, size: t.size };
  return mesh;
}

// Actualizeaza in loc (aceeasi retea res/size): pozitii, culori, normale
export function updateTerrainMesh(mesh: THREE.Mesh, t: SceneTerrain) {
  fillAttributes(mesh.geometry, t);
}

export function buildWaterMesh(t: SceneTerrain): THREE.Mesh {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(t.size, t.size, 1, 1),
    new THREE.MeshStandardMaterial({ color: new THREE.Color("#2f86d6"), transparent: true, opacity: 0.55, roughness: 0.2, metalness: 0.1, depthWrite: false }),
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = t.water ?? 0;
  m.userData = { water: true };
  return m;
}
