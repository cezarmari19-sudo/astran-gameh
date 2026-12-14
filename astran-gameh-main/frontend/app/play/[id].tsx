import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Pressable, Platform, Modal, ScrollView, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { GLView } from "expo-gl";
import { Renderer } from "expo-three";
import * as THREE from "three";
import * as ScreenOrientation from "expo-screen-orientation";
import { api } from "@/src/api/client";
import { colors, radius, spacing } from "@/src/theme";
import { SceneObj, buildMesh, applyTransform, applyObjectMaterial, geometryFor, aabbFor, AABB, SPAWN_TYPE, spawnKindOf } from "@/src/studio/sceneShared";
import { PhysicsWorld, MaterialDef, DEFAULT_MATERIAL, PhysicsShapeType } from "@/src/play/physicsWorld";
import { SceneTerrain, heightAt, isValidTerrain } from "@/src/studio/terrain";
import { resolveLighting, LIGHTING_DEFAULTS } from "@/src/studio/lighting";
import { buildTerrainMesh, buildWaterMesh } from "@/src/studio/terrainMesh";
import { AvatarBody, defaultBody, buildBodyMeshes, layoutBody, bodyHeightWorld, animateBody, pickAnim } from "@/src/avatar/avatarTypes";
import type { Part } from "@/src/studio3d/modelTypes";
import { buildAvatar, castShadows, disposeTree, Appearance } from "@/src/avatar/appearance";
import { createObject, applyLocalTransform, applyMaterial, normalizeParts } from "@/src/studio3d/modelTypes";
import SettingsModalShell from "@/src/components/SettingsModalShell";
import { usePlayerSettings, GraphicsQuality } from "@/src/hooks/usePlayerSettings";
import { connectRealtime, RealtimeHandle } from "@/src/play/useRealtime";
import GameChat from "@/src/play/GameChat";
import ScriptSandboxWebView, { ScriptSandboxHandle } from "@/src/components/ScriptSandboxWebView";
import { mergeScriptOps, runClientBundle, clientFilesFromProject } from "@/src/sandbox/clientRun";
import PlaytestHud from "@/src/play/PlaytestHud";
import { getDraft, draftRunBody, PlaytestDraft } from "@/src/play/playtest";
import { OutputLine, toOutputLines } from "@/src/studio/scriptDiagnostics";
import UiRender from "@/src/play/UiRender";
import { CharacterConfig, effectiveParts, totalScale } from "@/src/studio/characterConfig";
import { patchState, sceneBoxes, baseY, SceneState } from "@/src/play/sceneOps";
import { insideFootprint, slide } from "@/src/play/collision";
import { UiElement, initialHidden, applyAction } from "@/src/studio/uiLayout";

type ScriptOp = {
  t: number; op: "create" | "set" | "destroy" | "world" | "material"; id: string;
  type?: string; x?: number; y?: number; z?: number; color?: string; scale?: number; name?: string;
  gravity?: number; air?: number; jump_speed?: number; move_speed?: number;
  density?: number; friction?: number; bounce?: number; liquid?: boolean;
  material?: string; anchored?: boolean; collide?: boolean;
  vx?: number; vy?: number; vz?: number;
};
type MeshState = { x: number; y: number; z: number; scale: number };

type SpawnRuntime = {
  id: string;
  kind: "spawn" | "checkpoint";
  initial: boolean;
  x: number; y: number; z: number;
  ry: number;
  radius: number;
};

function placeMesh(m: THREE.Mesh) {
  const s = m.userData as MeshState;
  m.position.set(s.x, s.y + 0.5 * s.scale, s.z);
  m.scale.setScalar(s.scale);
}
function disposeMesh(m: THREE.Mesh) {
  m.geometry.dispose();
  (m.material as THREE.Material).dispose();
}
function isFiniteNum(n: number): boolean {
  return typeof n === "number" && Number.isFinite(n);
}
function applyOp(scene: THREE.Scene, meshes: Map<string, THREE.Mesh>, physics: PhysicsWorld, op: ScriptOp) {
  if (op.op === "world") {
    if (op.gravity !== undefined) physics.setGravity(op.gravity);
    if (op.air !== undefined) physics.setAirDensity(op.air);
    return;
  }
  if (op.op === "material") {
    const def: MaterialDef = {
      name: op.name ?? op.id,
      density: op.density ?? DEFAULT_MATERIAL.density,
      friction: op.friction ?? DEFAULT_MATERIAL.friction,
      bounce: op.bounce ?? DEFAULT_MATERIAL.bounce,
      liquid: op.liquid ?? DEFAULT_MATERIAL.liquid,
      color: op.color,
    };
    physics.setMaterialDef(op.id, def);
    return;
  }

  if (op.op === "create") {
    const old = meshes.get(op.id);
    if (old) { scene.remove(old); disposeMesh(old); }
    const state: MeshState = { x: op.x ?? 0, y: op.y ?? 0, z: op.z ?? 0, scale: op.scale ?? 1 };
    const shapeType = (op.type || "cube") as PhysicsShapeType;
    const m = buildMesh({ id: op.id, type: op.type || "cube", x: state.x, y: state.y, z: state.z, color: op.color || "#A3A3A3", scale: state.scale });
    m.userData = state;
    scene.add(m);
    meshes.set(op.id, m);
    physics.upsert({
      id: op.id, type: shapeType, x: state.x, y: state.y, z: state.z, scale: state.scale,
      anchored: op.anchored ?? true, collide: op.collide, materialId: op.material,
      velocity: (op.vx !== undefined || op.vy !== undefined || op.vz !== undefined)
        ? { x: op.vx ?? 0, y: op.vy ?? 0, z: op.vz ?? 0 } : undefined,
    });
    return;
  }
  const m = meshes.get(op.id);
  if (!m) return;
  if (op.op === "destroy") { scene.remove(m); disposeMesh(m); meshes.delete(op.id); physics.remove(op.id); return; }

  const s = m.userData as MeshState;
  if (op.x !== undefined) s.x = op.x;
  if (op.y !== undefined) s.y = op.y;
  if (op.z !== undefined) s.z = op.z;
  if (op.scale !== undefined) s.scale = op.scale;
  if (op.color) (m.material as THREE.MeshStandardMaterial).color.set(op.color);
  if (op.type) { m.geometry.dispose(); m.geometry = geometryFor(op.type); }
  if (op.x !== undefined || op.y !== undefined || op.z !== undefined) physics.setPosition(op.id, op.x, op.y, op.z);
  if (op.scale !== undefined) physics.setScale(op.id, op.scale);
  if (op.type) physics.setShapeType(op.id, op.type as PhysicsShapeType);
  if (op.material !== undefined) physics.setMaterial(op.id, op.material);
  if (op.anchored !== undefined) physics.setAnchored(op.id, op.anchored);
  if (op.collide !== undefined) physics.setCollide(op.id, op.collide);
  if (op.vx !== undefined || op.vy !== undefined || op.vz !== undefined) physics.setVelocity(op.id, op.vx, op.vy, op.vz);
  if (physics.isAnchored(op.id)) placeMesh(m);
}

// Un op al scriptului pe un obiect din Studio. Intoarce true daca s-au schimbat cutiile de coliziune.
function applySceneOp(scene: THREE.Scene, meshes: Map<string, THREE.Mesh>, physics: PhysicsWorld, states: Map<string, SceneState>, op: ScriptOp): boolean {
  let st = states.get(op.id)!;
  let m = meshes.get(op.id);
  // obiect mobil: pornim de unde l-a dus simularia, nu de unde era in Studio
  const body = st.obj.anchored === false && !st.destroyed ? physics.getTransform(op.id) : null;
  const velocity = body ? physics.getVelocity(op.id) : null;
  if (body) {
    const e = new THREE.Euler().setFromQuaternion(body.quaternion, "XYZ");
    const d = 180 / Math.PI;
    st = { ...st, obj: { ...st.obj, x: body.position.x, y: baseY(body.position.y, st.obj), z: body.position.z, rx: e.x * d, ry: e.y * d, rz: e.z * d } };
  }
  const change = patchState(st, op);
  const { next } = change;
  states.set(op.id, next);
  const gone = next.destroyed || next.obj.visible === false;
  if (change.rebuild && m) { scene.remove(m); disposeMesh(m); meshes.delete(op.id); m = undefined; }
  if (!gone && !m) {
    m = buildMesh(next.obj);
    m.userData = { x: next.obj.x, y: next.obj.y, z: next.obj.z, scale: next.obj.scale };
    scene.add(m);
    meshes.set(op.id, m);
  }
  if (change.recolor && m) {
    const mat = m.material as THREE.MeshStandardMaterial;
    mat.color.set(next.obj.color);
    if (next.obj.type !== "model") applyObjectMaterial(mat, next.obj); // modelele isi pastreaza aspectul
  }
  if (change.physics) {
    physics.remove(op.id);
    if (!next.destroyed) {
      physics.addStudioObject(next.obj);
      if (next.materialId) physics.setMaterial(op.id, next.materialId);
      if (velocity && next.obj.anchored === false) physics.setVelocity(op.id, velocity.x, velocity.y, velocity.z);
      if (m) applyTransform(m, next.obj);
    }
  }
  if (!next.destroyed && next.obj.anchored === false && (op.vx !== undefined || op.vy !== undefined || op.vz !== undefined)) {
    physics.setVelocity(op.id, op.vx, op.vy, op.vz);
  }
  return change.physics;
}

const MAX_SCENE_OBJECTS = 1000;
const PLAYER_RADIUS = 0.35;
const PLAYER_HALF_HEIGHT_DEFAULT = 0.9;
// Valori implicite - pot fi suprascrise din scriptul jocului (main.lua) prin
// workspace.MoveSpeed / workspace.Gravity / workspace.JumpSpeed (vezi applyOp -> "world"
// op mai jos si backend/astran_sandbox/prelude.luau). Refs, nu const, tocmai ca sa poata
// fi schimbate in timpul rularii cand scriptul seteaza aceste proprietati pe workspace.
const DEFAULT_MOVE_SPEED = 3.2;
const DEFAULT_GRAVITY = -18;
const DEFAULT_JUMP_SPEED = 7.5; // viteza verticala initiala la saritura (m/s); cu GRAVITY=-18 da o saritura de ~1.56m
const JOYSTICK_RADIUS = 52;
const CAM_MIN_DIST = 0.15;
const CAM_MAX_DIST = 7;
const CAM_FIRST_PERSON_THRESHOLD = 0.6;
const CHECKPOINT_RADIUS_FACTOR = 1.4;
const CHECKPOINT_MIN_RADIUS = 0.6;

const QUALITY_LABELS: Record<GraphicsQuality, string> = {
  low: "Viziunea 1",
  medium: "Viziunea 2",
  high: "Viziunea 3",
};

const RENDER_DISTANCES = [20, 30, 45, 60, 80, 100, 125, 150, 200, 250];

type Lights = {
  ambient: THREE.AmbientLight;
  dir: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  fill: THREE.DirectionalLight;
  // Lighting Editor: raportul dintre intensitatile alese de creator si cele implicite (1 = aspectul vechi).
  // Nivelul grafic al jucatorului ramane aplicat PESTE ele (scalare), deci nu-l ocoleste.
  scale?: { ambient: number; sun: number };
};
const GRAPHICS_LEVELS: { ambient: number; dir: number; hemi: number; fill: number }[] = [
  { ambient: 1.0,  dir: 0.0,  hemi: 0.0,  fill: 0.0 },
  { ambient: 0.85, dir: 0.45, hemi: 0.0,  fill: 0.0 },
  { ambient: 0.7,  dir: 0.8,  hemi: 0.0,  fill: 0.0 },
  { ambient: 0.6,  dir: 1.0,  hemi: 0.0,  fill: 0.0 },
  { ambient: 0.55, dir: 1.1,  hemi: 0.0,  fill: 0.0 },
  { ambient: 0.45, dir: 1.1,  hemi: 0.25, fill: 0.0 },
  { ambient: 0.4,  dir: 1.15, hemi: 0.3,  fill: 0.25 },
  { ambient: 0.35, dir: 1.2,  hemi: 0.35, fill: 0.35 },
  { ambient: 0.3,  dir: 1.25, hemi: 0.4,  fill: 0.45 },
  { ambient: 0.25, dir: 1.3,  hemi: 0.45, fill: 0.55 },
];
function applyGraphicsLevel(lights: Lights, level: number) {
  const cfg = GRAPHICS_LEVELS[Math.max(1, Math.min(10, level)) - 1];
  lights.ambient.intensity = cfg.ambient * (lights.scale?.ambient ?? 1);
  lights.dir.intensity = cfg.dir * (lights.scale?.sun ?? 1);
  lights.hemi.intensity = cfg.hemi;
  lights.fill.intensity = cfg.fill;
}

function LevelPicker({ value, onChange, testIDPrefix }: { value: number; onChange: (n: number) => void; testIDPrefix: string }) {
  return (
    <View style={styles.levelRow}>
      {Array.from({ length: 10 }, (_, i) => i + 1).map(n => (
        <Pressable
          key={n}
          testID={`${testIDPrefix}-${n}`}
          onPress={() => onChange(n)}
          style={[styles.levelChip, n <= value && styles.levelChipActive, n === value && styles.levelChipCurrent]}
        >
          <Text style={[styles.levelChipText, n < value && { color: colors.brand }, n === value && { color: colors.onBrand }]}>{n}</Text>
        </Pressable>
      ))}
    </View>
  );
}

type TouchXY = { x: number; y: number };

// testMode: pornit din Studio (app/studio/playtest/[id].tsx) pe un snapshot al editorului - vezi src/play/playtest.ts.
export default function PlayScreen({ testMode = false, onRestart }: { testMode?: boolean; onRestart?: () => void } = {}) {
  const { id, from } = useLocalSearchParams<{ id: string; from?: string }>();
  const router = useRouter();
  const { width: screenW, height: screenH } = useWindowDimensions();
  // Playtest: snapshot-ul (copie profunda) al scenei/scripturilor din Studio; null in jocul obisnuit.
  const draftRef = useRef<PlaytestDraft | null>(testMode ? getDraft(String(id)) : null);
  const pausedRef = useRef(false);
  const [paused, setPaused] = useState(false);
  const [testLogs, setTestLogs] = useState<OutputLine[]>([]);
  function togglePause() { pausedRef.current = !pausedRef.current; setPaused(pausedRef.current); }

  const [game, setGame] = useState<any>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  // UI Editor: interfata creata de creator (scene.ui). `uiHidden` = ids ascunse acum; butoanele (show/hide/toggle) o schimba.
  const uiElements: UiElement[] = Array.isArray(game?.scene?.ui) ? (game.scene.ui as UiElement[]) : [];
  const [uiHidden, setUiHidden] = useState<Set<string>>(new Set());
  useEffect(() => { setUiHidden(initialHidden(uiElements)); }, [game]);
  const [showMenu, setShowMenu] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [crashError, setCrashError] = useState<string | null>(null);

  const { settings: playerSettings, loaded: settingsLoaded, update: updateSetting } = usePlayerSettings();
  const quality = playerSettings.graphics_quality;
  const renderLevel = playerSettings.render_level;
  const graphicsLevel = playerSettings.graphics_level;
  const renderDistance = RENDER_DISTANCES[renderLevel - 1];
  const graphicsLevelRef = useRef(graphicsLevel);
  graphicsLevelRef.current = graphicsLevel;
  const shiftLock = playerSettings.shift_lock;
  const shiftLockRef = useRef(shiftLock);
  shiftLockRef.current = shiftLock;
  const [glMountKey, setGlMountKey] = useState(0);

  const instanceRef = useRef<{ instance_id: string; game_id: string } | null>(null);
  // Multiplayer live (vezi src/play/useRealtime.ts + backend/realtime.py): conexiunea WS
  // catre ceilalti jucatori din ACEEASI instanta, si mesh-urile lor desenate in scena.
  const realtimeRef = useRef<RealtimeHandle | null>(null);
  // Chat in joc: acelasi handle ca mai sus, dar si ca STATE - GameChat se monteaza cand conexiunea exista.
  const [chatHandle, setChatHandle] = useState<RealtimeHandle | null>(null);
  const remoteMeshesRef = useRef<Map<string, THREE.Group>>(new Map());
  const scriptOpsRef = useRef<ScriptOp[]>([]);
  // Sandbox pentru scripturile target="client" (vezi src/sandbox/). Spre deosebire de
  // scriptOpsRef (umplut din /sandbox/games/{id}/run, care RULEAZA pe server), aici
  // scriptul chiar ruleaza pe acest dispozitiv - vezi efectul de mai jos unde cele doua
  // seturi de operatii (server + client) se CONCATENEAZA, nu se inlocuiesc una pe alta.
  const sandboxRef = useRef<ScriptSandboxHandle>(null);
  const avatarBodyRef = useRef<AvatarBody>(defaultBody());
  const characterPartsRef = useRef<Part[] | null>(null);
  const localItemsRef = useRef<Appearance["items"]>([]);
  const localLookRef = useRef<any>(null); // ultimul aspect propriu aplicat din realtime
  const motionRef = useRef({ x: 0, y: 0, z: 0, t: 0, speed: 0, vy: 0, air: false, landed: 0 });
  const myIdRef = useRef("");
  const characterConfigRef = useRef<CharacterConfig>({}); // Avatar Editor: personalizarea peste modelul personajului
  const spawnPointRef = useRef<{ x: number; y: number; z: number; ry: number }>({ x: 0, y: 0, z: 0, ry: 0 });
  const checkpointsRef = useRef<SpawnRuntime[]>([]);
  const activeCheckpointRef = useRef<SpawnRuntime | null>(null);
  const solidBoxesRef = useRef<AABB[]>([]);
  const terrainRef = useRef<SceneTerrain | null>(null); // terrain-ul jocului (inaltimea solului pentru jucator)

  const canStartGL = settingsLoaded && !!game;

  const rendererRef = useRef<Renderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const lightsRef = useRef<Lights | null>(null);
  const physicsRef = useRef<PhysicsWorld | null>(null);
  const glRef = useRef<any>(null);
  const playerGroupRef = useRef<THREE.Group | null>(null);
  const playerHalfHeight = useRef(PLAYER_HALF_HEIGHT_DEFAULT);
  const alive = useRef(true);
  const rafId = useRef<number | null>(null);

  const pos = useRef(new THREE.Vector3(0, 0, 0));
  const velY = useRef(0);
  const groundedRef = useRef(true); // true cand personajul sta pe sol (vezi bucla de gravitatie mai jos)
  // Suprascrise de scriptul jocului via workspace.MoveSpeed/.Gravity/.JumpSpeed (op "world") -
  // vezi bucla de aplicare a ops mai jos. Pornesc cu valorile implicite ale platformei.
  const moveSpeedRef = useRef(DEFAULT_MOVE_SPEED);
  const gravityRef = useRef(DEFAULT_GRAVITY);
  const jumpSpeedRef = useRef(DEFAULT_JUMP_SPEED);
  const jumpRequestedRef = useRef(false); // setat de butonul Jump; consumat o singura data per apasare, nu in fiecare frame cat e tinut
  const facingAngle = useRef(0);

  const scratchCamForward = useRef(new THREE.Vector3());
  const scratchCamRight = useRef(new THREE.Vector3());
  const scratchMoveDir = useRef(new THREE.Vector3());
  const scratchPrevPos = useRef(new THREE.Vector3());
  const scratchNextPos = useRef(new THREE.Vector3());
  const scratchResolvedPos = useRef(new THREE.Vector3());
  const scratchTarget = useRef(new THREE.Vector3());
  const scratchLookDir = useRef(new THREE.Vector3());
  const scratchLookAt = useRef(new THREE.Vector3());

  const camAngle = useRef(0.0);
  const camPolar = useRef(1.15);
  const camDist = useRef(4.5);
  const lastCamAngle = useRef(0);
  const lastCamPolar = useRef(1.15);
  const firstPerson = useRef(false);

  const preservedStateRef = useRef<{
    pos: THREE.Vector3; velY: number; facingAngle: number;
    camAngle: number; camPolar: number; camDist: number;
  } | null>(null);

  // Starea "live" a scriptului (ce operatii s-au rulat deja, cat timp a trecut, si
  // unde a ajuns fizic fiecare obiect mobil creat de script) - vezi remountFor() mai
  // jos: la schimbarea orientarii, GLView se remonteaza (contextul GL se poate pierde
  // la rotire pe unele telefoane), iar fara asta scriptul repornea mereu de la t=0,
  // adica exact bug-ul "se duce la cea de la inceput cand rotesc telefonul".
  type ScriptRuntimeSnapshot = {
    nextOp: number;
    elapsed: number;
    bodies: Map<string, { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number; vx: number; vy: number; vz: number }>;
  };
  const preservedScriptRuntimeRef = useRef<ScriptRuntimeSnapshot | null>(null);
  const scriptMeshesRef = useRef<Map<string, THREE.Mesh>>(new Map());
  const nextOpRef = useRef(0);
  const scriptElapsedRef = useRef(0);

  function disposeSceneResources() {
    const scene = sceneRef.current;
    if (scene) {
      scene.traverse((obj: any) => {
        if (obj.isMesh) {
          obj.geometry?.dispose?.();
          const mat = obj.material;
          if (Array.isArray(mat)) mat.forEach((m: THREE.Material) => m.dispose());
          else mat?.dispose?.();
        }
      });
    }
    try { (rendererRef.current as any)?.dispose?.(); } catch {}
    rendererRef.current = null;
    sceneRef.current = null;
    cameraRef.current = null;
    lightsRef.current = null;
    terrainRef.current = null;
    playerGroupRef.current = null;
    // mesh-urile jucatorilor de la distanta erau deja in `scene` (traverse-ul de mai sus
    // le-a dispus geometria/materialul) - golim doar harta, ca sa fie re-create curat la
    // urmatorul GL mount (orientare schimbata / retry dupa crash), nu refolosite "goale".
    remoteMeshesRef.current.clear();
  }

  useEffect(() => {
    const ErrorUtilsGlobal = (global as any).ErrorUtils;
    const prevHandler = ErrorUtilsGlobal?.getGlobalHandler?.();
    if (ErrorUtilsGlobal?.setGlobalHandler) {
      ErrorUtilsGlobal.setGlobalHandler((error: any, isFatal?: boolean) => {
        console.log("[play] uncaught global error", error, "fatal:", isFatal);
        if (alive.current) setCrashError(error?.message ? String(error.message) : String(error));
        prevHandler?.(error, isFatal);
      });
    }
    return () => {
      if (ErrorUtilsGlobal?.setGlobalHandler && prevHandler) {
        ErrorUtilsGlobal.setGlobalHandler(prevHandler);
      }
    };
  }, []);

  const joyZoneLayout = useRef({ x: 0, y: 0, w: 180, h: 180 });

  const joyTouchId = useRef<number | null>(null);
  const joyActive = useRef(false);
  const joyVec = useRef({ x: 0, y: 0 });
  const [joyKnob, setJoyKnob] = useState({ x: 0, y: 0 });
  const [joyVisible, setJoyVisible] = useState(false);
  const [joyOrigin, setJoyOrigin] = useState({ x: 80, y: 80 });

  const camTouchIds = useRef<number[]>([]);
  const camTouchPos = useRef<Map<number, TouchXY>>(new Map());
  const camTouchStartPos = useRef<Map<number, TouchXY>>(new Map());
  const camPinchStartDist = useRef<number | null>(null);
  const camPinchStartCamDist = useRef(4.5);
  const touchDownPos = useRef<Map<number, TouchXY>>(new Map());

  function touchesOf(evt: any): Array<{ identifier: number; pageX: number; pageY: number }> {
    return (evt?.nativeEvent?.touches as any[]) ?? [];
  }

  function startJoystick(t: { identifier: number; pageX: number; pageY: number }) {
    if (joyTouchId.current !== null) return;
    joyTouchId.current = t.identifier;
    const ox = t.pageX - joyZoneLayout.current.x;
    const oy = t.pageY - joyZoneLayout.current.y;
    setJoyOrigin({ x: ox, y: oy });
    setJoyKnob({ x: 0, y: 0 });
    setJoyVisible(true);
    joyActive.current = true;
  }
  function updateJoystick(t: { pageX: number; pageY: number }) {
    const zx = t.pageX - joyZoneLayout.current.x;
    const zy = t.pageY - joyZoneLayout.current.y;
    const dx0 = zx - joyOrigin.x, dy0 = zy - joyOrigin.y;
    const dist = Math.min(JOYSTICK_RADIUS, Math.hypot(dx0, dy0));
    const ang = Math.atan2(dy0, dx0);
    const kx = Math.cos(ang) * dist, ky = Math.sin(ang) * dist;
    setJoyKnob({ x: kx, y: ky });
    joyVec.current = { x: kx / JOYSTICK_RADIUS, y: ky / JOYSTICK_RADIUS };
  }
  function endJoystick() {
    joyTouchId.current = null;
    joyActive.current = false;
    joyVec.current = { x: 0, y: 0 };
    setJoyKnob({ x: 0, y: 0 });
    setJoyVisible(false);
  }

  function startCameraTouch(t: { identifier: number; pageX: number; pageY: number }) {
    if (camTouchIds.current.length >= 2) return;
    camTouchIds.current.push(t.identifier);
    camTouchPos.current.set(t.identifier, { x: t.pageX, y: t.pageY });
    const down = touchDownPos.current.get(t.identifier) ?? { x: t.pageX, y: t.pageY };
    camTouchStartPos.current.set(t.identifier, down);

    if (camTouchIds.current.length === 1) {
      lastCamAngle.current = camAngle.current;
      lastCamPolar.current = camPolar.current;
    } else if (camTouchIds.current.length === 2) {
      const [idA, idB] = camTouchIds.current;
      const a = camTouchPos.current.get(idA);
      const b = camTouchPos.current.get(idB);
      if (!a || !b) {
        camPinchStartDist.current = null;
        return;
      }
      camPinchStartDist.current = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      camPinchStartCamDist.current = camDist.current;
    }
  }

  const JOY_SAFETY_MARGIN = 28;
  function assignTouch(t: { identifier: number; pageX: number; pageY: number }) {
    const jz = joyZoneLayout.current;
    const inJoyZone = t.pageX >= jz.x && t.pageX <= jz.x + jz.w && t.pageY >= jz.y && t.pageY <= jz.y + jz.h;
    if (inJoyZone && joyTouchId.current === null) { startJoystick(t); return; }
    const nearJoyZone =
      t.pageX >= jz.x - JOY_SAFETY_MARGIN && t.pageX <= jz.x + jz.w + JOY_SAFETY_MARGIN &&
      t.pageY >= jz.y - JOY_SAFETY_MARGIN && t.pageY <= jz.y + jz.h + JOY_SAFETY_MARGIN;
    if (!nearJoyZone && camTouchIds.current.length < 2) startCameraTouch(t);
  }

  function safeHandler<T extends (...args: any[]) => void>(fn: T): T {
    return ((...args: any[]) => {
      try {
        fn(...args);
      } catch (e: any) {
        console.log("[play] touch handler crashed", e);
        if (alive.current) setCrashError(e?.message ? String(e.message) : String(e));
      }
    }) as T;
  }

  function removeCamTouchId(tid: number): boolean {
    const idx = camTouchIds.current.indexOf(tid);
    if (idx === -1) return false;
    camTouchIds.current.splice(idx, 1);
    camTouchPos.current.delete(tid);
    camTouchStartPos.current.delete(tid);
    return true;
  }

  function finalizeCamTouchChange() {
    camPinchStartDist.current = null;
    if (camTouchIds.current.length === 1) {
      const tid = camTouchIds.current[0];
      const pos2 = camTouchPos.current.get(tid);
      if (pos2) camTouchStartPos.current.set(tid, pos2);
      lastCamAngle.current = camAngle.current;
      lastCamPolar.current = camPolar.current;
    }
  }

  const onRootResponderGrant = safeHandler((evt: any) => {
    const t = evt.nativeEvent.changedTouches?.[0] ?? evt.nativeEvent;
    if (!touchDownPos.current.has(t.identifier)) {
      touchDownPos.current.set(t.identifier, { x: t.pageX, y: t.pageY });
    }
    assignTouch(t);
  });

  const onRootResponderMove = safeHandler((evt: any) => {
    const touches = touchesOf(evt);

    const activeIds = new Set(touches.map(t => t.identifier));
    if (joyTouchId.current !== null && !activeIds.has(joyTouchId.current)) {
      endJoystick();
    }
    let camChanged = false;
    for (const tid of [...camTouchIds.current]) {
      if (!activeIds.has(tid) && removeCamTouchId(tid)) camChanged = true;
    }
    for (const key of Array.from(touchDownPos.current.keys())) {
      if (!activeIds.has(key)) touchDownPos.current.delete(key);
    }
    if (camChanged) finalizeCamTouchChange();

    for (const t of touches) {
      const known = joyTouchId.current === t.identifier || camTouchIds.current.includes(t.identifier);
      if (!known) {
        if (!touchDownPos.current.has(t.identifier)) {
          touchDownPos.current.set(t.identifier, { x: t.pageX, y: t.pageY });
        }
        assignTouch(t);
      }
    }

    if (joyTouchId.current !== null) {
      const t = touches.find(x => x.identifier === joyTouchId.current);
      if (t) updateJoystick(t);
    }

    for (const tid of camTouchIds.current) {
      const t = touches.find(x => x.identifier === tid);
      if (t) camTouchPos.current.set(tid, { x: t.pageX, y: t.pageY });
    }
    if (camTouchIds.current.length === 1) {
      const tid = camTouchIds.current[0];
      const cur = camTouchPos.current.get(tid);
      const start = camTouchStartPos.current.get(tid);
      if (cur && start) {
        const translationX = cur.x - start.x;
        const translationY = cur.y - start.y;
        camAngle.current = lastCamAngle.current - translationX * 0.008;
        camPolar.current = Math.max(0.4, Math.min(Math.PI - 0.15, lastCamPolar.current - translationY * 0.006));
      }
    } else if (camTouchIds.current.length === 2 && camPinchStartDist.current !== null) {
      const [idA, idB] = camTouchIds.current;
      const a = camTouchPos.current.get(idA), b = camTouchPos.current.get(idB);
      if (a && b) {
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const scale = dist / camPinchStartDist.current;
        const nextCamDist = camPinchStartCamDist.current / scale;
        if (Number.isFinite(nextCamDist)) {
          camDist.current = Math.max(CAM_MIN_DIST, Math.min(CAM_MAX_DIST, nextCamDist));
        }
      }
    }
  });

  const onRootResponderEnd = safeHandler((evt: any) => {
    const changed = (evt?.nativeEvent?.changedTouches as any[]) ?? [];
    let camChanged = false;
    for (const c of changed) {
      touchDownPos.current.delete(c.identifier);
      if (joyTouchId.current === c.identifier) { endJoystick(); continue; }
      if (removeCamTouchId(c.identifier)) camChanged = true;
    }
    if (camChanged) finalizeCamTouchChange();
  });

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (rafId.current !== null) cancelAnimationFrame(rafId.current);
      physicsRef.current?.dispose();
      physicsRef.current = null;
      disposeSceneResources();
    };
  }, []);

  useEffect(() => {
    if (Platform.OS === "web") return;
    ScreenOrientation.unlockAsync().catch(() => {});
    return () => {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    };
  }, []);

  const currentOrientationRef = useRef<ScreenOrientation.Orientation | null>(null);
  useEffect(() => {
    if (Platform.OS === "web") return;
    let subscription: ScreenOrientation.Subscription | null = null;
    let cancelled = false;
    let raf1: number | null = null;
    let raf2: number | null = null;

    const remountFor = (orientation: ScreenOrientation.Orientation) => {
      try {
        if (currentOrientationRef.current === orientation) return;
        currentOrientationRef.current = orientation;
        if (sceneRef.current) {
          preservedStateRef.current = {
            pos: pos.current.clone(),
            velY: velY.current,
            facingAngle: facingAngle.current,
            camAngle: camAngle.current,
            camPolar: camPolar.current,
            camDist: camDist.current,
          };
        }
        if (physicsRef.current) {
          const bodies: ScriptRuntimeSnapshot["bodies"] = new Map();
          for (const opId of scriptMeshesRef.current.keys()) {
            if (physicsRef.current.isAnchored(opId)) continue; // cele fixe se recreeaza identic din scriptOps, nu au nevoie de snapshot
            const t = physicsRef.current.getTransform(opId);
            const v = physicsRef.current.getVelocity(opId);
            if (!t || !v) continue;
            bodies.set(opId, {
              x: t.position.x, y: t.position.y, z: t.position.z,
              qx: t.quaternion.x, qy: t.quaternion.y, qz: t.quaternion.z, qw: t.quaternion.w,
              vx: v.x, vy: v.y, vz: v.z,
            });
          }
          preservedScriptRuntimeRef.current = { nextOp: nextOpRef.current, elapsed: scriptElapsedRef.current, bodies };
        }
        physicsRef.current?.dispose();
        physicsRef.current = null;
        disposeSceneResources();
        setReady(false);
        raf1 = requestAnimationFrame(() => {
          raf2 = requestAnimationFrame(() => {
            if (!cancelled) setGlMountKey(k => k + 1);
          });
        });
      } catch (e: any) {
        console.log("[play] orientation remount crashed", e);
        if (alive.current) setCrashError(e?.message ? String(e.message) : String(e));
      }
    };

    (async () => {
      try {
        const initial = await ScreenOrientation.getOrientationAsync();
        if (!cancelled) currentOrientationRef.current = initial;
      } catch {}

      subscription = ScreenOrientation.addOrientationChangeListener(event => {
        remountFor(event.orientationInfo.orientation);
      });
    })();

    return () => {
      cancelled = true;
      if (raf1 !== null) cancelAnimationFrame(raf1);
      if (raf2 !== null) cancelAnimationFrame(raf2);
      if (subscription) ScreenOrientation.removeOrientationChangeListener(subscription);
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [g, me] = await Promise.all([api(`/games/${id}`), api("/auth/me")]);
        if (cancelled) return;
        myIdRef.current = me?.user?.user_id ?? me?.user_id ?? "";
        setGame(draftRef.current ? { ...g.game, scene: draftRef.current.scene } : g.game);

        try {
          const av = await api("/avatar/appearance");
          if (av?.body) avatarBodyRef.current = { ...defaultBody(), ...av.body };
          localItemsRef.current = av?.items ?? [];
        } catch (e) { console.log("[play] avatar load failed", e); }

        // Personajul custom al jocului vine de la endpointul DEDICAT al jocului: /shop/items/{id} da
        // continutul doar celor care detin itemul, iar /studio/models/{id} doar owner-ului - deci
        // pentru restul jucatorilor modelul nu se incarca niciodata.
        if (g.game?.player_character_model_id) {
          try {
            const ch = await api(`/games/${id}/player-character`);
            if (Array.isArray(ch?.parts)) { characterPartsRef.current = normalizeParts(ch.parts); characterConfigRef.current = (ch?.config ?? {}) as CharacterConfig; }
          } catch (e) { console.log("[play] character load failed", e); }
        }
      } catch (e: any) {
        console.log("[play] game load failed", e);
        // Fara asta ecranul ramanea gol, fara niciun mesaj (joc privat / restrictionat / retea).
        if (!cancelled) setLoadError(e?.message || "Could not load this game");
        return;
      }

      // PLAYTEST: scena si scripturile din editor (nesalvate). Nu inregistram sesiune/instanta si nu deschidem realtime
      // (nu numaram o "jucare" si nu atingem datele jocului); scripturile Server ruleaza pe backend cu scena draftului,
      // cele Client local. Output-ul merge in panoul Output al HUD-ului de test.
      const draft = draftRef.current;
      if (draft) {
        const paths = draft.files.map(f => f.path);
        const logs: OutputLine[] = [];
        if (draft.options.server) {
          try {
            const r = await api("/sandbox/run", { method: "POST", body: JSON.stringify(draftRunBody(draft)) });
            if (cancelled) return;
            scriptOpsRef.current = Array.isArray(r?.ops) ? r.ops : [];
            logs.push(...toOutputLines(r, "[server] ", paths));
          } catch (e: any) { logs.push({ kind: "error", text: "[server] " + (e?.message || "run failed") }); }
        }
        if (draft.options.client) {
          try {
            const files = clientFilesFromProject(draft.files);
            const result = files.length ? await runClientBundle(sandboxRef.current, { files, assets: [] }) : null;
            if (cancelled) return;
            if (result) {
              scriptOpsRef.current = mergeScriptOps(scriptOpsRef.current, result.ops as ScriptOp[], nextOpRef.current);
              logs.push(...toOutputLines(result as any, "[client] ", paths));
            }
          } catch (e: any) { logs.push({ kind: "error", text: "[client] " + (e?.message || "run failed") }); }
        }
        setTestLogs(logs);
        return;
      }

      try {
        const r = await api(`/games/${id}/play`, { method: "POST" });
        if (cancelled) {
          // Ecranul a fost inchis in timpul join-ului: cleanup-ul a rulat deja cu
          // instanceRef null, deci eliberam noi locul din instanta.
          if (r?.session?.instance_id) {
            api(`/games/${id}/instance/leave`, { method: "POST", body: JSON.stringify({ instance_id: r.session.instance_id }) }).catch(() => {});
          }
          return;
        }
        instanceRef.current = r?.session ?? null;
        // de-abia dupa ce intrarea in instanta a reusit (server-ul stie ca suntem membri
        // ai ei) are rost sa deschidem WS-ul de multiplayer - vezi is_member_of_instance
        // din realtime.py, care verifica exact asta la conectare.
        if (instanceRef.current && !cancelled) {
          realtimeRef.current = connectRealtime(id, instanceRef.current.instance_id);
          setChatHandle(realtimeRef.current);
        }
      } catch (e) { console.log("[play] instance join failed", e); }

      try {
        const run = await api(`/sandbox/games/${id}/run`, { method: "POST" });
        if (cancelled) return;
        scriptOpsRef.current = Array.isArray(run?.ops) ? run.ops : [];
        if (Array.isArray(run?.errors) && run.errors.length > 0) {
          console.log("[play] script errors", run.errors);
        }
      } catch (e) { console.log("[play] script run failed", e); }

      // Scripturile target="client": serverul NU le-a rulat deloc (vezi
      // luau_client_bundle/run_game_script in routes.py) - doar ne da textul lor, iar
      // noi le rulam AICI, pe acest dispozitiv, in sandbox-ul din WebView. Rezultatul
      // (ops) se ADAUGA la cel de la server, nu il inlocuieste - cele doua seturi de
      // scripturi coexista, exact cum creatorul jocului a ales pentru fiecare fisier
      // in parte (vezi target din File Explorer-ul din Studio).
      try {
        const bundle = await api(`/sandbox/games/${id}/client-bundle`);
        if (cancelled) return;
        const result = await runClientBundle(sandboxRef.current, bundle);
        if (cancelled || !result) return;
        // Merge pe timp, nu simpla concatenare - vezi mergeScriptOps (cursorul nextOp e ordonat dupa t).
        scriptOpsRef.current = mergeScriptOps(scriptOpsRef.current, result.ops as ScriptOp[], nextOpRef.current);
      } catch (e) { console.log("[play] client script run failed", e); }
    })();
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => {
    const iv = setInterval(() => {
      const inst = instanceRef.current;
      if (inst) api(`/games/${id}/instance/heartbeat`, { method: "POST", body: JSON.stringify({ instance_id: inst.instance_id }) }).catch(() => {});
    }, 20000);
    return () => {
      clearInterval(iv);
      realtimeRef.current?.close();
      realtimeRef.current = null;
      const inst = instanceRef.current;
      if (inst) api(`/games/${id}/instance/leave`, { method: "POST", body: JSON.stringify({ instance_id: inst.instance_id }) }).catch(() => {});
    };
  }, [id]);
  function buildPlayerVisual(): THREE.Group {
    const group = new THREE.Group();
    if (characterPartsRef.current && characterPartsRef.current.length > 0) {
      const objects = new Map<string, THREE.Object3D>();
      // culori / piese ascunse / accesorii din Avatar Editor, aplicate peste model (modelul original ramane neschimbat)
      const parts = effectiveParts(characterPartsRef.current, characterConfigRef.current);
      parts.forEach(p => {
        const obj = createObject(p);
        applyLocalTransform(obj, p);
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh) applyMaterial(mesh.material as THREE.MeshStandardMaterial, p);
        obj.visible = p.visible;
        objects.set(p.id, obj);
      });
      parts.forEach(p => {
        const obj = objects.get(p.id)!;
        const parent = p.parent ? objects.get(p.parent) : null;
        (parent ?? group).add(obj);
      });
      const ts = totalScale(characterConfigRef.current);
      group.scale.set(ts.x, ts.y, ts.z);
      playerHalfHeight.current = 0.6 * ts.y; // coliziunea pe verticala urmeaza inaltimea; raza orizontala ramane cea implicita
    } else {
      group.add(buildAvatar({ body: avatarBodyRef.current, items: localItemsRef.current }));
      playerHalfHeight.current = bodyHeightWorld(avatarBodyRef.current) / 2;
    }
    return group;
  }
  // Mod A: avatarul Astran al acelui jucator. Mod B: personajul custom al jocului (fara componente Astran).
  function buildRemotePlayerMesh(look?: Appearance): THREE.Group {
    let group: THREE.Group;
    if (characterPartsRef.current?.length) {
      const half = playerHalfHeight.current;
      group = buildPlayerVisual();
      playerHalfHeight.current = half;
    } else {
      group = new THREE.Group();
      group.add(buildAvatar(look));
    }
    group.userData.look = look;
    castShadows(group);
    return group;
  }
  function resolveCollisions(next: THREE.Vector3, prev: THREE.Vector3): THREE.Vector3 {
    const r = PLAYER_RADIUS;
    const result = scratchResolvedPos.current.copy(next);
    for (const box of solidBoxesRef.current) {
      const withinY = result.y < box.maxY && result.y + playerHalfHeight.current * 2 > box.minY;
      if (!withinY) continue;
      const fixed = slide(box, prev, result, r);
      result.x = fixed.x;
      result.z = fixed.z;
    }
    return result;
  }
  function groundHeightAt(x: number, z: number): number {
    const terrain = terrainRef.current;
    let maxTop = terrain ? heightAt(terrain, x, z) : 0; // sub/pe terrain; in afara lui = 0 (ca baseplate-ul)
    for (const box of solidBoxesRef.current) {
      if (insideFootprint(box, x, z)) {
        if (box.maxY > maxTop) maxTop = box.maxY;
      }
    }
    return maxTop;
  }
const onContextCreate = async (gl: any) => {
    if (!game) return;
    try {
    glRef.current = gl;
    const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
    const renderer = new Renderer({ gl });
    renderer.setPixelRatio(quality === "low" ? 1 : quality === "medium" ? 1.4 : 2);
    renderer.setSize(w, h);
    rendererRef.current = renderer as any;
    const sky = game.scene?.sky || "#0F1012";
    renderer.setClearColor(new THREE.Color(sky), 1);
    const scene = new THREE.Scene();
    sceneRef.current = scene;
    const camera = new THREE.PerspectiveCamera(70, w / h, 0.05, renderDistance);
    cameraRef.current = camera;
    // Lighting Editor: lipsa scene.lighting = exact valorile vechi (0.55 / 1.1 / (5,10,4)).
    const L = resolveLighting(game.scene?.lighting, sky);
    const ambient = new THREE.AmbientLight(new THREE.Color(L.ambientColor), LIGHTING_DEFAULTS.ambient);
    const dir = new THREE.DirectionalLight(new THREE.Color(L.sunColor), LIGHTING_DEFAULTS.sun);
    dir.position.set(L.sunPos[0], L.sunPos[1], L.sunPos[2]);
    if (L.fog) scene.fog = new THREE.Fog(new THREE.Color(L.fog.color), L.fog.near, L.fog.far);
    const hemi = new THREE.HemisphereLight(0xbfd4ff, 0x1a1d21, 0);
    const fill = new THREE.DirectionalLight(0xffffff, 0);
    fill.position.set(-5, 4, -4);
    scene.add(ambient);
    scene.add(dir);
    scene.add(hemi);
    scene.add(fill);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    dir.castShadow = true;
    dir.shadow.mapSize.setScalar(quality === "low" ? 512 : 1024);
    Object.assign(dir.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12, near: 0.5, far: 60 });
    dir.shadow.camera.updateProjectionMatrix();
    dir.shadow.bias = -0.0005;
    dir.shadow.normalBias = 0.03;
    dir.userData.offset = dir.position.clone().normalize().multiplyScalar(20);
    lightsRef.current = { ambient, dir, hemi, fill, scale: { ambient: L.ambient / LIGHTING_DEFAULTS.ambient, sun: L.sun / LIGHTING_DEFAULTS.sun } };
    applyGraphicsLevel(lightsRef.current, graphicsLevelRef.current);

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(80, 80, 1, 1),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(game.scene?.ground || "#1A1D21") })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    // Terrain Editor: terenul creat in Studio inlocuieste solul plat (jucatorul merge pe el prin groundHeightAt).
    // Corpurile fizice create din scripturi raman pe planul y=0 (vezi PhysicsWorld.addGroundPlane).
    const terrainData = isValidTerrain(game.scene?.terrain) ? (game.scene!.terrain as SceneTerrain) : null;
    terrainRef.current = terrainData;
    if (terrainData) {
      ground.visible = false;
      scene.add(buildTerrainMesh(terrainData));
      if (terrainData.water !== undefined) scene.add(buildWaterMesh(terrainData));
    }

    const physics = new PhysicsWorld();
    physicsRef.current = physics;
    physics.addGroundPlane();

    const boxes: AABB[] = [];
    const spawns: SpawnRuntime[] = [];
    const sceneMeshes: [string, THREE.Mesh][] = [];
    const sceneStates = new Map<string, SceneState>(); // obiectele din Studio, cum le-au schimbat scripturile
    // plafon defensiv: jocurile salvate inainte ca serverul sa valideze scena pot contine mii / milioane de
    // obiecte; fiecare = mesh + material, iar un astfel de joc bloca aplicatia fiecarui jucator.
    // Valoarea trebuie sa ramana egala cu MAX_SCENE_OBJECTS din backend (scene_validation.py).
    (game.scene?.objects || []).slice(0, MAX_SCENE_OBJECTS).forEach((o: SceneObj) => {
      if (o.type === SPAWN_TYPE) {
        if (o.enabled !== false) {
          spawns.push({
            id: o.id,
            kind: spawnKindOf(o),
            initial: o.initial === true,
            x: o.x, y: o.y, z: o.z,
            ry: o.ry ?? 0,
            radius: Math.max(CHECKPOINT_MIN_RADIUS, 0.6 * (o.scale ?? 1) * CHECKPOINT_RADIUS_FACTOR),
          });
        }
        if (o.visible === true) scene.add(buildMesh(o));
        if (o.solid === true) boxes.push(aabbFor(o));
        return;
      }
      const isVisible = o.visible !== false;
      const mesh = isVisible ? buildMesh(o) : null;
      if (mesh) scene.add(mesh);
      if (mesh) { mesh.userData = { x: o.x, y: o.y, z: o.z, scale: o.scale }; sceneMeshes.push([o.id, mesh]); }
      sceneStates.set(o.id, { obj: o, destroyed: false });
      physics.addStudioObject(o);
    });
    // `boxes` contine aici doar spawn-urile solide; obiectele se recalculeaza cand le schimba un script
    const refreshBoxes = () => { solidBoxesRef.current = [...boxes, ...sceneBoxes(sceneStates.values(), aabbFor)]; };
    refreshBoxes();

    const spawnKindPoints = spawns.filter(p => p.kind === "spawn");
    const resolvedInitial = spawnKindPoints.find(p => p.initial) ?? spawnKindPoints[0] ?? null;
    const baseInitial = resolvedInitial
      ? { x: resolvedInitial.x, y: resolvedInitial.y, z: resolvedInitial.z, ry: resolvedInitial.ry }
      : { x: 0, y: 0, z: 0, ry: 0 };
    // Playtest "Play From Selected": jucatorul porneste la obiectul selectat in Studio, nu la spawn
    const initial = draftRef.current?.startAt ? { ...baseInitial, ...draftRef.current.startAt } : baseInitial;
    spawnPointRef.current = initial;
    checkpointsRef.current = spawns.filter(p => p.kind === "checkpoint");
    activeCheckpointRef.current = null;

    const preserved = preservedStateRef.current;
    if (preserved) {
      pos.current.copy(preserved.pos);
      velY.current = preserved.velY;
      facingAngle.current = preserved.facingAngle;
      camAngle.current = preserved.camAngle;
      lastCamAngle.current = preserved.camAngle;
camPolar.current = preserved.camPolar;
      lastCamPolar.current = preserved.camPolar;
      camDist.current = preserved.camDist;
      preservedStateRef.current = null;
    } else {
      pos.current.set(initial.x, initial.y, initial.z);
      velY.current = 0;
      groundedRef.current = true;
      facingAngle.current = (initial.ry * Math.PI) / 180;
    }

    scene.traverse((o: any) => { if (o.isMesh) o.receiveShadow = true; });
    const playerGroup = buildPlayerVisual();
    castShadows(playerGroup);
    playerGroup.position.copy(pos.current);
    scene.add(playerGroup);
    playerGroupRef.current = playerGroup;

    // BUG REPARAT: inainte, `scriptOps` era o referinta locala catre array-ul din
    // scriptOpsRef.current LUATA CHIAR AICI, la crearea contextului GL. Problema: fetch-ul
    // catre /sandbox/games/{id}/run (care aduce operatiile reale generate de scriptul
    // utilizatorului - inclusiv world.gravity/move_speed/jump_speed si create-urile de
    // obiecte) e async si ruleaza DUPA alte doua cereri de retea (join instanta + run
    // efectiv), in timp ce GLView/onContextCreate porneste aproape instant, local, imediat
    // ce `game` se incarca. Practic intotdeauna, bucla de randare prindea array-ul INCA GOL
    // (scriptOpsRef.current initializat cu []), iar cand fetch-ul se termina mai tarziu,
    // `scriptOpsRef.current = [...ops noi]` inlocuia array-ul cu un altul nou - dar bucla de
    // randare tinea deja o referinta vie catre vechiul array gol si nu mai vedea niciodata
    // noile operatii. Rezultat: Play Mode folosea mereu valorile implicite (hardcodate),
    // indiferent ce scria dezvoltatorul in physics.lua/alt script - exact bug-ul raportat.
    // Fix: nu se mai retine un snapshot local; se citeste scriptOpsRef.current LIVE, de
    // fiecare data, in bucla de mai jos, ca sa prinda operatiile de indata ce sosesc.
    const scriptMeshes = new Map<string, THREE.Mesh>(sceneMeshes);
    scriptMeshesRef.current = scriptMeshes;
    const freeCam = testMode && draftRef.current?.options.run === true; // "Run": fara personaj
    const runOp = (op: ScriptOp) => {
      if (op.op !== "world" && op.op !== "material" && sceneStates.has(op.id)) {
        if (applySceneOp(scene, scriptMeshes, physics, sceneStates, op)) refreshBoxes();
      } else applyOp(scene, scriptMeshes, physics, op);
    };
    let nextOp = 0;
    let startedAt = Date.now();
    let lastFrame = Date.now();
    let pauseStart: number | null = null; // Pause (playtest): cat timp e pus, ceasul simularii sta pe loc

    const runtimeSnapshot = preservedScriptRuntimeRef.current;
    preservedScriptRuntimeRef.current = null;
    if (runtimeSnapshot) {
      // Rulam instant (fara sa mai asteptam timpul "t" al fiecarei operatii) tot ce
      // scriptul executase deja inainte de rotire, ca sa recream acelasi obiecte si
      // acelasi material/fizica - altfel scena ramanea doar cu obiectele Studio.
      while (nextOp < runtimeSnapshot.nextOp && nextOp < scriptOpsRef.current.length) {
        const _nextScriptOp = scriptOpsRef.current[nextOp];
        runOp(_nextScriptOp);
        // Scriptul jocului (main.lua) poate suprascrie viteza de mers/saritura/gravitatie
        // prin workspace.MoveSpeed / workspace.JumpSpeed / workspace.Gravity - vezi
        // backend/astran_sandbox/prelude.luau. Fara asta, aceste valori raman mereu cele
        // implicite ale platformei, indiferent ce scrie dezvoltatorul in physics.lua.
        if (_nextScriptOp.op === "world") {
          if (_nextScriptOp.move_speed !== undefined) moveSpeedRef.current = _nextScriptOp.move_speed;
          if (_nextScriptOp.jump_speed !== undefined) jumpSpeedRef.current = _nextScriptOp.jump_speed;
          if (_nextScriptOp.gravity !== undefined) gravityRef.current = -_nextScriptOp.gravity;
        }
        nextOp += 1;
      }
      // applyOp de mai sus pune fiecare obiect la pozitia lui "de creare" - o suprascriem
      // cu pozitia/viteza reala, rezultata din simularea fizica pana la rotire.
      for (const [opId, t] of runtimeSnapshot.bodies) {
        physics.setPosition(opId, t.x, t.y, t.z);
        physics.setVelocity(opId, t.vx, t.vy, t.vz);
        const mesh = scriptMeshes.get(opId);
        if (mesh) { mesh.position.set(t.x, t.y, t.z); mesh.quaternion.set(t.qx, t.qy, t.qz, t.qw); }
      }
      startedAt = Date.now() - runtimeSnapshot.elapsed * 1000;
    }
    nextOpRef.current = nextOp;
    scriptElapsedRef.current = runtimeSnapshot?.elapsed ?? 0;

    const render = () => {
      if (!alive.current) return;
      try {
        const now = Date.now();
        if (pausedRef.current) {
          // PAUSE: nu avansam fizica, scripturile (ops-urile cu timp) si jucatorul; desenam in continuare ultimul cadru.
          if (pauseStart === null) pauseStart = now;
          renderer.render(scene, camera);
          gl.endFrameEXP();
          rafId.current = requestAnimationFrame(render);
          return;
        }
        if (pauseStart !== null) { startedAt += now - pauseStart; lastFrame = now; pauseStart = null; } // RESUME fara salt in timp
        const dt = Math.min(0.05, (now - lastFrame) / 1000);
        lastFrame = now;

        const elapsed = (now - startedAt) / 1000;
        scriptElapsedRef.current = elapsed;
        while (nextOp < scriptOpsRef.current.length && scriptOpsRef.current[nextOp].t <= elapsed) {
          const _nextScriptOp = scriptOpsRef.current[nextOp];
          runOp(_nextScriptOp);
          // Scriptul jocului (main.lua) poate suprascrie viteza de mers/saritura/gravitatie
          // prin workspace.MoveSpeed / workspace.JumpSpeed / workspace.Gravity - vezi
          // backend/astran_sandbox/prelude.luau. Fara asta, aceste valori raman mereu cele
          // implicite ale platformei, indiferent ce scrie dezvoltatorul in physics.lua.
          if (_nextScriptOp.op === "world") {
            if (_nextScriptOp.move_speed !== undefined) moveSpeedRef.current = _nextScriptOp.move_speed;
            if (_nextScriptOp.jump_speed !== undefined) jumpSpeedRef.current = _nextScriptOp.jump_speed;
            if (_nextScriptOp.gravity !== undefined) gravityRef.current = -_nextScriptOp.gravity;
          }
          nextOp += 1;
          nextOpRef.current = nextOp;
        }

        physics.step(dt);
        for (const [opId, mesh] of scriptMeshes) {
          if (physics.isAnchored(opId)) continue;
          const t = physics.getTransform(opId);
          if (!t) continue;
          mesh.position.copy(t.position);
          mesh.quaternion.copy(t.quaternion);
          const s = mesh.userData as MeshState;
          s.x = t.position.x; s.y = t.position.y; s.z = t.position.z;
        }

        const jv = joyVec.current;
        const moveMag = Math.min(1, Math.hypot(jv.x, jv.y));
        if (freeCam && moveMag > 0.05) {
          // camera libera: inainte = directia in care privesti (si sus/jos), fara coliziuni
          const tilt = camPolar.current - Math.PI / 2, a = camAngle.current;
          const step = moveSpeedRef.current * 2 * dt;
          const ahead = -jv.y * step, side = jv.x * step;
          pos.current.x += Math.sin(a) * Math.cos(tilt) * ahead - Math.cos(a) * side;
          pos.current.y += Math.sin(tilt) * ahead;
          pos.current.z += Math.cos(a) * Math.cos(tilt) * ahead + Math.sin(a) * side;
        } else if (moveMag > 0.05) {
          const camForward = scratchCamForward.current.set(Math.sin(camAngle.current), 0, Math.cos(camAngle.current));
          const camRight = scratchCamRight.current.set(-camForward.z, 0, camForward.x);
          const moveDir = scratchMoveDir.current.set(0, 0, 0)
            .addScaledVector(camForward, -jv.y)
            .addScaledVector(camRight, jv.x);
          if (moveDir.lengthSq() > 0.0001) {
            moveDir.normalize();
            if (!shiftLockRef.current) {
              facingAngle.current = Math.atan2(moveDir.x, moveDir.z);
            }
            const prev = scratchPrevPos.current.copy(pos.current);
            const next = scratchNextPos.current.copy(prev).addScaledVector(moveDir, moveSpeedRef.current * moveMag * dt);
            const resolved = resolveCollisions(next, prev);
            pos.current.set(resolved.x, pos.current.y, resolved.z);
          }
        }
        if (shiftLockRef.current) {
          facingAngle.current = camAngle.current;
        }

        const groundY = groundHeightAt(pos.current.x, pos.current.z);
        if (jumpRequestedRef.current) {
          jumpRequestedRef.current = false;
          // doar daca personajul e efectiv pe sol (nu in aer) - previne dublele sarituri/zborul
          if (groundedRef.current) {
            velY.current = jumpSpeedRef.current;
            groundedRef.current = false;
          }
        }
        if (!freeCam) {
          velY.current += gravityRef.current * dt;
          let nextY = pos.current.y + velY.current * dt;
          if (nextY <= groundY) { nextY = groundY; velY.current = 0; groundedRef.current = true; }
          else { groundedRef.current = false; }
          pos.current.y = nextY;
        }

        // Multiplayer live: trimitem starea noastra (nu mai des decat SEND_INTERVAL_MS din
        // useRealtime.ts - sendState doar retine "ultima stare", nu trimite pe retea aici)
        // si desenam/actualizam/stergem mesh-urile celorlalti jucatori din aceeasi instanta.
        const m = motionRef.current;
        const dt = Math.min(0.1, m.t ? (now - m.t) / 1000 : 1 / 60) || 1 / 60;
        const moved = Math.hypot(pos.current.x - m.x, pos.current.z - m.z);
        m.speed += ((moved < 1 ? moved / dt : 0) - m.speed) * 0.3;
        m.vy = (pos.current.y - m.y) / dt;
        if (groundedRef.current && m.air) m.landed = now;
        Object.assign(m, { x: pos.current.x, y: pos.current.y, z: pos.current.z, t: now, air: !groundedRef.current });
        const localAnim = pickAnim(groundedRef.current, m.vy, m.speed, now - m.landed);
        const mine = realtimeRef.current?.appearances.get(myIdRef.current);
        if (mine && mine !== localLookRef.current && playerGroupRef.current && sceneRef.current && !characterPartsRef.current?.length) {
          localLookRef.current = mine;
          avatarBodyRef.current = { ...defaultBody(), ...mine.body };
          localItemsRef.current = mine.items;
          const old = playerGroupRef.current, next = buildPlayerVisual();
          next.position.copy(old.position); next.rotation.copy(old.rotation); next.visible = old.visible;
          castShadows(next);
          sceneRef.current.remove(old); disposeTree(old);
          sceneRef.current.add(next); playerGroupRef.current = next;
        }
        realtimeRef.current?.sendState({
          x: pos.current.x, y: pos.current.y, z: pos.current.z, ry: facingAngle.current,
          anim: localAnim,
        });
        if (realtimeRef.current && sceneRef.current) {
          // Pozitii INTERPOLATE (vezi getRenderState in useRealtime.ts), nu brute - altfel
          // ceilalti jucatori ar sari vizibil intre pachete, la fiecare ~70ms+jitter.
          const remotes = realtimeRef.current.getRenderState(now);
          const meshes = remoteMeshesRef.current;
          for (const [uid, state] of remotes) {
            let mesh = meshes.get(uid);
            const look = realtimeRef.current.appearances.get(uid);
            if (mesh && mesh.userData.look !== look && !characterPartsRef.current?.length) {
              sceneRef.current.remove(mesh); disposeTree(mesh); meshes.delete(uid); mesh = undefined;
            }
            if (!mesh) {
              mesh = buildRemotePlayerMesh(look);
              sceneRef.current.add(mesh);
              meshes.set(uid, mesh);
            }
            mesh.position.set(state.x, state.y, state.z);
            mesh.rotation.y = state.ry;
            animateBody(mesh, state.anim, dt);
          }
          for (const [uid, mesh] of meshes) {
            if (!remotes.has(uid)) {
              sceneRef.current.remove(mesh);
              mesh.traverse((o: any) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
              meshes.delete(uid);
            }
          }
        }

        for (const cp of checkpointsRef.current) {
          const dx = pos.current.x - cp.x, dz = pos.current.z - cp.z;
          if (dx * dx + dz * dz <= cp.radius * cp.radius) {
            if (activeCheckpointRef.current?.id !== cp.id) activeCheckpointRef.current = cp;
            break;
          }
        }

        if (playerGroupRef.current) {
          playerGroupRef.current.position.copy(pos.current);
          playerGroupRef.current.rotation.y = facingAngle.current;
          animateBody(playerGroupRef.current, localAnim, dt);
          const sun = lightsRef.current?.dir;
          if (sun?.castShadow) { // camera de umbre urmareste jucatorul: rezolutie buna cu harta mica
            const off = sun.userData.offset as THREE.Vector3;
            sun.position.copy(pos.current).add(off);
            sun.target.position.copy(pos.current);
            sun.target.updateMatrixWorld();
          }
          playerGroupRef.current.visible = !freeCam && !firstPerson.current;
        }

        firstPerson.current = camDist.current <= CAM_FIRST_PERSON_THRESHOLD;
        const eyeY = pos.current.y + playerHalfHeight.current * 1.8;
        if (firstPerson.current) {
          camera.position.set(pos.current.x, eyeY, pos.current.z);
          const pitch = camPolar.current - Math.PI / 2;
          const lookDir = scratchLookDir.current.set(
            Math.sin(camAngle.current) * Math.cos(pitch),
            Math.sin(pitch),
            Math.cos(camAngle.current) * Math.cos(pitch)
          );
          const lookAt = scratchLookAt.current.copy(camera.position).add(lookDir);
          camera.lookAt(lookAt);
        } else {
          const target = scratchTarget.current.set(pos.current.x, eyeY, pos.current.z);
          const r = camDist.current, th = camAngle.current, ph = camPolar.current;
          camera.position.set(
            target.x - r * Math.sin(ph) * Math.sin(th),
            target.y + r * Math.cos(ph),
            target.z - r * Math.sin(ph) * Math.cos(th)
          );
          camera.lookAt(target);
        }

        if (
          !isFiniteNum(pos.current.x) || !isFiniteNum(pos.current.y) || !isFiniteNum(pos.current.z) ||
          !isFiniteNum(camera.position.x) || !isFiniteNum(camera.position.y) || !isFiniteNum(camera.position.z) ||
          !isFiniteNum(camAngle.current) || !isFiniteNum(camPolar.current) || !isFiniteNum(camDist.current)
        ) {
          throw new Error(
            `Pozitie invalida (NaN/Infinity): player=(${pos.current.x}, ${pos.current.y}, ${pos.current.z}) ` +
            `camera=(${camera.position.x}, ${camera.position.y}, ${camera.position.z}) ` +
            `camAngle=${camAngle.current} camPolar=${camPolar.current} camDist=${camDist.current} ` +
            `velY=${velY.current} dt=${dt}`
          );
        }

        renderer.render(scene, camera);
        gl.endFrameEXP();
      } catch (e: any) {
        console.log("[play] render loop crashed", e);
        if (alive.current) setCrashError(e?.message ? String(e.message) : String(e));
        return;
      }
      rafId.current = requestAnimationFrame(render);
    };
    render();
    setReady(true);
    } catch (e: any) {
      console.log("[play] onContextCreate crashed", e);
      setCrashError(e?.message ? String(e.message) : String(e));
    }
  };

  function doRespawn() {
    const target = activeCheckpointRef.current ?? spawnPointRef.current;
    pos.current.set(target.x, target.y, target.z);
    velY.current = 0;
    groundedRef.current = true;
    jumpRequestedRef.current = false;
    facingAngle.current = (target.ry * Math.PI) / 180;
    setShowMenu(false);
  }

  function doJump() {
    // un singur "flag" per apasare: onPressIn se declanseaza o singura data la atingere,
    // deci tinerea apasata a butonului NU repeta saritura (vezi bucla de gravitatie, care
    // consuma si reseteaza acest flag o singura data pe frame).
    jumpRequestedRef.current = true;
  }
  async function doLeave() {
    const inst = instanceRef.current;
    if (inst) api(`/games/${id}/instance/leave`, { method: "POST", body: JSON.stringify({ instance_id: inst.instance_id }) }).catch(() => {});
    if (testMode) { router.back(); return; } // playtest: inapoi in Studio, nu pe pagina jocului
    // pornit cu Play din Studio: inapoi in editor
    if (from === "studio" && router.canGoBack()) { router.back(); return; }
    router.replace({ pathname: "/game/[id]", params: { id } } as any);
  }

  function doRetryAfterCrash() {
    setCrashError(null);
    physicsRef.current?.dispose();
    physicsRef.current = null;
    disposeSceneResources();
    setReady(false);
    setGlMountKey(k => k + 1);
  }

  useEffect(() => {
    try {
      const r = rendererRef.current as any;
      const cam = cameraRef.current;
      if (!r) return;
      r.setPixelRatio(quality === "low" ? 1 : quality === "medium" ? 1.4 : 2);
      if (cam) {
        const size = new THREE.Vector2();
        r.getSize(size);
        if (size.x > 0 && size.y > 0) {
          cam.aspect = size.x / size.y;
          cam.updateProjectionMatrix();
        }
      }
    } catch (e: any) {
      console.log("[play] quality effect crashed", e);
      if (alive.current) setCrashError(e?.message ? String(e.message) : String(e));
    }
  }, [quality]);
  useEffect(() => {
    try {
      if (lightsRef.current) applyGraphicsLevel(lightsRef.current, graphicsLevel);
    } catch (e: any) {
      console.log("[play] graphicsLevel effect crashed", e);
      if (alive.current) setCrashError(e?.message ? String(e.message) : String(e));
    }
  }, [graphicsLevel]);
  useEffect(() => {
    try {
      const cam = cameraRef.current;
      if (cam) { cam.far = renderDistance; cam.updateProjectionMatrix(); }
    } catch (e: any) {
      console.log("[play] renderDistance effect crashed", e);
      if (alive.current) setCrashError(e?.message ? String(e.message) : String(e));
    }
  }, [renderDistance]);

  const isLandscape = screenW > screenH;
  // Dimensiune adaptiva: proportionala cu latura mica a ecranului, limitata intre 60-84px,
  // ca sa ramana usor de apasat cu degetul mare atat pe telefoane mici, cat si pe cele mari/tablete.
  const jumpBtnSize = Math.max(60, Math.min(84, Math.round(Math.min(screenW, screenH) * 0.17)));

  return (
    <View style={styles.root}>
      {Platform.OS === "web" || !canStartGL ? (
        <View style={[StyleSheet.absoluteFillObject, styles.webFallback]}>
          <MaterialCommunityIcons name="cube-outline" size={80} color={colors.brand} />
          <Text style={styles.webText}>{loadError || game?.title || ""}</Text>
        </View>
      ) : (
        <GLView key={glMountKey} style={StyleSheet.absoluteFillObject} onContextCreate={onContextCreate} />
      )}

      {/* Sandbox pentru scripturile target="client" - fara UI propriu (0x0), doar
          executa logica. key={id}: la schimbarea jocului, React distruge complet
          instanta veche si monteaza una noua - fara nicio stare ramasa de la jocul
          anterior (vezi nota din ScriptSandboxWebView.tsx despre de ce e necesar). */}
      <ScriptSandboxWebView key={id} gameId={String(id)} ref={sandboxRef} />

      {ready && Platform.OS !== "web" ? (
        <View
          style={StyleSheet.absoluteFillObject}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderGrant={onRootResponderGrant}
          onResponderMove={onRootResponderMove}
          onResponderRelease={onRootResponderEnd}
          onResponderTerminate={onRootResponderEnd}
          onResponderTerminationRequest={() => false}
        >
          <View
            style={styles.joystickZone}
            pointerEvents="none"
            onLayout={e => {
              const { x, y, width, height } = e.nativeEvent.layout;
              joyZoneLayout.current = { x, y, w: width, h: height };
            }}
          >
            {joyVisible ? (
              <View style={[styles.joyBase, { left: joyOrigin.x - 52, top: joyOrigin.y - 52 }]} pointerEvents="none">
                <View style={[styles.joyKnob, { transform: [{ translateX: joyKnob.x }, { translateY: joyKnob.y }] }]} />
              </View>
            ) : (
              <View style={styles.joyHint} pointerEvents="none">
                <MaterialCommunityIcons name="gesture-tap" size={14} color="rgba(255,255,255,0.5)" />
              </View>
            )}
          </View>
        </View>
      ) : null}

      <SafeAreaView edges={["top", "left"]} style={styles.aBtnWrap} pointerEvents="box-none">
        <Pressable testID="play-menu-btn" onPress={() => setShowMenu(true)} style={styles.aBtn}>
          <Text style={styles.aBtnText}>A</Text>
        </Pressable>
      </SafeAreaView>

      {ready && Platform.OS !== "web" ? (
        <SafeAreaView edges={["bottom", "right"]} style={styles.jumpBtnWrap} pointerEvents="box-none">
          <Pressable
            testID="play-jump-btn"
            onPressIn={doJump}
            hitSlop={10}
            style={({ pressed }) => [
              styles.jumpBtn,
              { width: jumpBtnSize, height: jumpBtnSize, borderRadius: jumpBtnSize / 2 },
              pressed && styles.jumpBtnPressed,
            ]}
          >
            <MaterialCommunityIcons name="arrow-up-bold" size={Math.round(jumpBtnSize * 0.46)} color={colors.brand} />
          </Pressable>
        </SafeAreaView>
      ) : null}

      {/* Chat: strat propriu, pointerEvents="box-none" - nu blocheaza joystick/camera/Jump.
          188 = inaltimea zonei joystick-ului (180) + marja: panoul nu coboara peste ea. */}
      <GameChat handle={chatHandle} reservedBottom={188} />

      <Modal visible={!!crashError} transparent animationType="fade" onRequestClose={() => {}}>
        <View style={styles.menuBackdrop}>
          <View style={[styles.menuBox, isLandscape && styles.menuBoxLandscape]}>
            <MaterialCommunityIcons name="alert-circle-outline" size={28} color={colors.error} style={{ marginBottom: 10 }} />
            <Text style={styles.menuTitle}>Jocul s-a oprit cu o eroare</Text>
            <ScrollView style={{ maxHeight: 160 }}>
              <Text style={styles.crashMessage}>{crashError}</Text>
            </ScrollView>
            <Pressable testID="play-crash-retry" onPress={doRetryAfterCrash} style={styles.menuCloseBtn}>
              <Text style={styles.menuCloseBtnText}>Retry</Text>
            </Pressable>
            <Pressable testID="play-crash-leave" onPress={doLeave} style={[styles.menuRow, { justifyContent: "center", marginTop: 4 }]}>
              <MaterialCommunityIcons name="exit-run" size={18} color={colors.error} />
              <Text style={[styles.menuRowText, { color: colors.error }]}>Leave</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={showMenu} transparent animationType="fade" onRequestClose={() => setShowMenu(false)}>
        <Pressable style={styles.menuBackdrop} onPress={() => setShowMenu(false)}>
          <View style={[styles.menuBox, isLandscape && styles.menuBoxLandscape]}>
            <Text style={styles.menuTitle}>{game?.title}</Text>
            <Pressable testID="play-menu-respawn" onPress={doRespawn} style={styles.menuRow}>
              <MaterialCommunityIcons name="restart" size={20} color={colors.brand} />
              <Text style={styles.menuRowText}>Respawn</Text>
            </Pressable>
            <Pressable testID="play-menu-settings" onPress={() => { setShowMenu(false); setShowSettings(true); }} style={styles.menuRow}>
              <MaterialCommunityIcons name="cog-outline" size={20} color={colors.brand} />
              <Text style={styles.menuRowText}>Settings</Text>
            </Pressable>
            <Pressable testID="play-menu-leave" onPress={doLeave} style={styles.menuRow}>
              <MaterialCommunityIcons name="exit-run" size={20} color={colors.error} />
              <Text style={[styles.menuRowText, { color: colors.error }]}>Leave</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>

      <SettingsModalShell visible={showSettings} onClose={() => setShowSettings(false)}>
            <Text style={styles.settingLabel}>Viziune</Text>
            <View style={styles.qualityRow}>
              {(["low", "medium", "high"] as GraphicsQuality[]).map(q => (
                <Pressable key={q} testID={`play-quality-${q}`} onPress={() => updateSetting("graphics_quality", q)} style={[styles.qualityChip, quality === q && styles.qualityChipActive]}>
                  <Text style={[styles.qualityChipText, quality === q && { color: colors.brand }]}>{QUALITY_LABELS[q]}</Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.settingLabel}>Grafică: {graphicsLevel}/10</Text>
            <LevelPicker value={graphicsLevel} onChange={v => updateSetting("graphics_level", v)} testIDPrefix="play-graphics" />

            <Text style={styles.settingLabel}>Render: {renderLevel}/10 · {renderDistance}m</Text>
            <LevelPicker value={renderLevel} onChange={v => updateSetting("render_level", v)} testIDPrefix="play-render" />

            <Text style={styles.settingLabel}>Shift Lock</Text>
            <Pressable
              testID="play-shiftlock-toggle"
              onPress={() => updateSetting("shift_lock", !shiftLock)}
              style={styles.shiftLockRow}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.shiftLockTitle}>{shiftLock ? "Pornit" : "Oprit"}</Text>
                <Text style={styles.shiftLockDesc}>
                  {shiftLock
                    ? "Avatarul privește mereu spre cameră."
                    : "Avatarul privește spre direcția de mers."}
                </Text>
              </View>
              <View style={[styles.switchTrack, shiftLock && styles.switchTrackOn]}>
                <View style={[styles.switchThumb, shiftLock && styles.switchThumbOn]} />
              </View>
            </Pressable>
      </SettingsModalShell>
      {ready && uiElements.length > 0 ? (
        <UiRender
          elements={uiElements}
          width={screenW}
          height={screenH}
          hidden={uiHidden}
          onPress={el => {
            const a = el.action;
            if (!a || a.kind === "none") return;
            if (a.kind === "respawn") doRespawn();
            else if (a.kind === "leave") doLeave();
            else setUiHidden(h => applyAction(h, a));
          }}
        />
      ) : null}
      {testMode ? (
        <PlaytestHud
          paused={paused}
          onTogglePause={togglePause}
          onRestart={() => onRestart?.()}
          onStop={() => router.back()}
          logs={testLogs}
          scripts={draftRef.current?.options ?? { server: false, client: false }}
          fromSelected={!!draftRef.current?.startAt}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  webFallback: { alignItems: "center", justifyContent: "center", gap: 12 },
  webText: { color: colors.onSurface, fontWeight: "800", fontSize: 18 },
  joystickZone: { position: "absolute", left: 0, bottom: 0, width: 180, height: 180 },
  joyBase: { position: "absolute", width: 104, height: 104, borderRadius: 52, backgroundColor: "rgba(255,255,255,0.12)", borderWidth: 2, borderColor: "rgba(255,255,255,0.35)", alignItems: "center", justifyContent: "center" },
  joyKnob: { width: 46, height: 46, borderRadius: 23, backgroundColor: "rgba(204,255,0,0.85)" },
  joyHint: { position: "absolute", left: 24, bottom: 24, width: 44, height: 44, borderRadius: 22, borderWidth: 2, borderColor: "rgba(255,255,255,0.25)", alignItems: "center", justifyContent: "center" },
  aBtnWrap: { position: "absolute", top: 0, left: 0, padding: spacing.md },
  aBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(0,0,0,0.6)", borderWidth: 1, borderColor: "rgba(255,255,255,0.2)", alignItems: "center", justifyContent: "center" },
  aBtnText: { color: colors.brand, fontWeight: "900", fontSize: 16 },
  // Butonul Jump: coltul din dreapta-jos, deasupra zonei de camera/joystick, fara sa se suprapuna cu ele
  // (joystick-ul e in coltul opus, stanga-jos). Stil asemanator cu Roblox mobil: cerc semitransparent.
  jumpBtnWrap: { position: "absolute", bottom: 0, right: 0, padding: spacing.lg },
  jumpBtn: { backgroundColor: "rgba(255,255,255,0.14)", borderWidth: 2, borderColor: "rgba(255,255,255,0.4)", alignItems: "center", justifyContent: "center" },
  jumpBtnPressed: { backgroundColor: "rgba(204,255,0,0.3)", borderColor: "rgba(204,255,0,0.85)" },
  menuBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center", padding: spacing.xl },
  menuBox: { width: "100%", maxWidth: 340, maxHeight: "85%", backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.lg },
  menuBoxLandscape: { maxWidth: 420, maxHeight: "85%" },
  menuTitle: { color: colors.onSurface, fontSize: 17, fontWeight: "900", marginBottom: 14 },
  crashMessage: { color: colors.onSurface2, fontSize: 12, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", marginBottom: 6 },
  menuRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
  menuRowText: { color: colors.onSurface, fontSize: 14, fontWeight: "700" },
  settingLabel: { color: colors.onSurface3, fontSize: 11, fontWeight: "700", letterSpacing: 1, textTransform: "uppercase", marginTop: 14, marginBottom: 8 },
  qualityRow: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  levelRow: { flexDirection: "row", gap: 5 },
  levelChip: { flex: 1, height: 34, borderRadius: 8, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  levelChipActive: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  levelChipCurrent: { backgroundColor: colors.brand },
  levelChipText: { color: colors.onSurface2, fontWeight: "800", fontSize: 11 },
  qualityChip: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: radius.pill, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border },
  qualityChipActive: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  qualityChipText: { color: colors.onSurface2, fontWeight: "700", fontSize: 12, textTransform: "capitalize" },
  shiftLockRow: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, padding: spacing.md },
  shiftLockTitle: { color: colors.onSurface, fontWeight: "800", fontSize: 13 },
  shiftLockDesc: { color: colors.onSurface3, fontSize: 11, marginTop: 2 },
  switchTrack: { width: 44, height: 26, borderRadius: 13, backgroundColor: "rgba(255,255,255,0.15)", padding: 3, justifyContent: "center" },
  switchTrackOn: { backgroundColor: colors.brand },
  switchThumb: { width: 20, height: 20, borderRadius: 10, backgroundColor: "#fff", transform: [{ translateX: 0 }] },
  switchThumbOn: { transform: [{ translateX: 18 }] },
  menuCloseBtn: { marginTop: 18, backgroundColor: colors.brand, borderRadius: radius.pill, paddingVertical: 12, alignItems: "center" },
  menuCloseBtnText: { color: colors.onBrand, fontWeight: "900", fontSize: 13 },
});