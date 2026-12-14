import React, { useEffect, useRef, useState } from "react";
import { useWindowDimensions, Dimensions, View, Text, StyleSheet, Pressable, ScrollView, TextInput, Modal, Platform, ActivityIndicator, KeyboardAvoidingView, AppState, BackHandler } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, useLocalSearchParams } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { GLView } from "expo-gl";
import { Renderer } from "expo-three";
import * as THREE from "three";
import { PanGestureHandler, PinchGestureHandler, TapGestureHandler, State } from "react-native-gesture-handler";
import { api } from "@/src/api/client";
import { pivotOf, rotateGroup, scaleGroup, PivotMode } from "@/src/studio/groupTransform";
import { GameMeta, metaKey, metaForDraft, metaFromGame } from "@/src/studio/gameMeta";
import { modelToObjects } from "@/src/studio/insertModel";
import { showDialog } from "@/src/studio/dialog";
import { shortcutFor } from "@/src/studio/shortcuts";
import { saveDraft, loadDraft, clearDraft, sameProject, newDraftId } from "@/src/studio/projectDraft";
import { useI18n } from "@/src/i18n";
import { colors, radius, spacing } from "@/src/theme";
import { PrimaryButton } from "@/src/components/ui";
import CodeStudio from "@/src/components/CodeStudio";
import AssetPicker, { ShopModel, AddToGameResult } from "@/src/components/AssetPicker";
import GameAccessManager from "@/src/components/GameAccessManager";
import DeleteProjectFlow from "@/src/components/DeleteProjectFlow";
import { useAuth } from "@/src/context/AuthContext";
import Inspector, { MultiSelectBar } from "@/src/studio/Inspector";
import { RIBBON_TABS, RibbonTab, inRibbon } from "@/src/studio/ribbon";
import ResizeHandle from "@/src/studio/ResizeHandle";
import { clampPanel, PANEL_DEFAULT, SIDE_PANEL_WIDTH, clampSide, splitHeight, isWideLayout } from "@/src/studio/panelSize";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { linkTo, unlink, withDescendants } from "@/src/studio/objectTree";
import { useHistory } from "@/src/studio3d/useHistory";
import { cameraMoveFor, wheelDolly } from "@/src/studio/webInput";
import { createGizmo, updateGizmo, pickHandle, axisVector, closestParamOnAxis, planeHit, planeAngle, wrapPi, eulerNear, Gizmo, GizmoMode, HandleInfo } from "@/src/studio3d/gizmo";
import { moveMany, scalePatch, snapTo, snapStep, nextSnap, DEFAULT_SNAP } from "@/src/studio/sceneDrag";
import { pickSelection } from "@/src/studio/sceneTree";
import { copyObjects, pasteObjects } from "@/src/studio/clipboard";
import SceneExplorer from "@/src/studio/SceneExplorer";
import TerrainPanel, { BrushState } from "@/src/studio/TerrainPanel";
import LightingPanel from "@/src/studio/LightingPanel";
import AssetManager from "@/src/components/AssetManager";
import UiEditor from "@/src/studio/UiEditor";
import AvatarEditor from "@/src/studio/AvatarEditor";
import PluginsPanel from "@/src/studio/PluginsPanel";
import { CharacterConfig } from "@/src/studio/characterConfig";
import VersionHistory, { RestoredState } from "@/src/components/VersionHistory";
import PublishSheet from "@/src/components/PublishSheet";
import ChangeLog from "@/src/components/ChangeLog";
import { PublishInput } from "@/src/studio/publishCheck";
import { stashCopy, takeCopy, copyTitle } from "@/src/studio/saveAs";
import { SceneTerrain, cloneTerrain, roundTerrain, applyBrush, heightAt, isValidTerrain } from "@/src/studio/terrain";
import { resolveLighting } from "@/src/studio/lighting";
import { createDraft, putDraft, startPointFromObject, PlaytestOptions, DEFAULT_PLAYTEST_OPTIONS } from "@/src/play/playtest";
import { buildTerrainMesh, updateTerrainMesh, buildWaterMesh } from "@/src/studio/terrainMesh";
import {
  ObjType, Scene, SceneObj, PALETTE, OBJ_TYPES, SPAWN_TYPE, SpawnKind,
  iconFor, iconForObj, isSolidDefault, buildMesh, applyTransform, spawnKindOf, spawnMarkerColor,
  MODEL_TYPE, GROUND_MIN, GROUND_MAX, groundWidthOf, groundDepthOf, clampGroundSize, buildGroundGeometry, applyObjectMaterial,
} from "@/src/studio/sceneShared";
import { ProjectState } from "@/src/studio/projectTree";
import { registerModelAsset, hasModelAsset } from "@/src/studio/modelAssets";

function uid() { return Math.random().toString(36).slice(2, 10); }

const MAX_PLAYERS_MIN = 1;
const MAX_PLAYERS_MAX = 10000;

type ModelPick = { model_id: string; name: string; part_count: number };

const EMPTY_PROJECT: ProjectState = { files: [], folders: [] };

// Scaffold-ul implicit cu care incepe ORICE joc nou (main.lua, fizica, anti-cheat,
// reguli de lume, randare) - IDENTIC, caracter cu caracter, cu backend/server.py:
// _default_game_scripts(). main.lua e punctul de intrare cerut de sandbox (ENTRY_NAME
// din runner.py) - fara el, Run esueaza mereu cu "Missing the 'main' script", indiferent
// ce modifici in celelalte fisiere (BUG REPARAT: scaffold-ul initial nu avea main.lua).
function defaultNewProject(): ProjectState {
  return {
    files: [
      { path: "main.lua", target: "server", source: `-- main.lua (runs on: SERVER)
--
-- Entry point: this is the first (and only) file the sandbox runs when you press Run in
-- the Code Editor. It doesn't do anything on its own - it just loads the other starter
-- files with require(...) and prints a few of their values, so pressing Run gives you
-- immediate, visible proof that your edits to those files are actually being picked up.
--
-- require() paths mirror the project's folder structure, without the .lua extension -
-- "server/physics.lua" becomes require("server/physics"). Feel free to rewrite this file
-- entirely once you have real game logic to run; it isn't special or protected.

local Physics = require("server/physics")
local AntiCheat = require("server/anticheat")
local World = require("server/world")

-- Aceste 3 linii sunt ce conecteaza physics.lua la Play Mode real: valorile tale de
-- mai jos (gravitate, saritura, viteza de mers) chiar schimba cum se joaca jocul, nu
-- doar ce apare printat in consola de Run. Sterge-le doar daca nu mai vrei ca Physics
-- din acest fisier sa controleze miscarea personajului.
workspace.Gravity = math.abs(Physics.GRAVITY)
workspace.JumpSpeed = Physics.JUMP_SPEED
workspace.MoveSpeed = Physics.MOVE_SPEED

print("physics.lua loaded - GRAVITY=" .. tostring(Physics.GRAVITY) .. ", JUMP_SPEED=" .. tostring(Physics.JUMP_SPEED) .. ", MOVE_SPEED=" .. tostring(Physics.MOVE_SPEED))
print("anticheat.lua loaded - MAX_MOVE_PER_TICK=" .. tostring(AntiCheat.MAX_MOVE_PER_TICK) .. ", MAX_VERTICAL_SPEED=" .. tostring(AntiCheat.MAX_VERTICAL_SPEED))
print("world.lua loaded - GRAVITY=" .. tostring(World.GRAVITY) .. ", AIR_DENSITY=" .. tostring(World.AIR_DENSITY))
print("Edit any value above, press Save, then Play - you'll see it change in the actual game.")
` },
      { path: "server/physics.lua", target: "server", source: `-- physics.lua (runs on: SERVER)
--
-- Defines the core physics constants and movement/jump rules for this game's characters.
-- GRAVITY, JUMP_SPEED and MOVE_SPEED below DO affect Play Mode: main.lua assigns them to
-- workspace.Gravity / workspace.JumpSpeed / workspace.MoveSpeed, which the actual player
-- movement in Play Mode now reads (instead of its old hardcoded defaults). Change a value,
-- Save, then Play - you'll feel the difference.
--
-- STILL A LIMITATION: Astran does not yet have a live, per-frame Luau server loop, so the
-- Physics.step()/Physics.tryJump() functions below are not called by Play Mode each tick -
-- only the 3 constants above (via workspace.*) are wired in today. Rewrite step()/tryJump()
-- freely for when a live runtime calls them, but don't expect them to run yet.

local Physics = {}

-- World gravity, in studs/second^2 (negative = pulls down). Matches Astran's current default.
Physics.GRAVITY = -18

-- Initial upward velocity applied when a character jumps, in studs/second.
-- With GRAVITY = -18, this produces a jump height of about 1.56 studs (v^2 / (2 * |g|)).
Physics.JUMP_SPEED = 7.5

-- Horizontal movement speed while walking, in studs/second.
Physics.MOVE_SPEED = 3.2

-- Character capsule radius, used for horizontal collision against solid objects, in studs.
Physics.PLAYER_RADIUS = 0.35

-- Default half-height of a character's collision capsule, in studs (used when a game has
-- no custom avatar body or character model attached).
Physics.PLAYER_HALF_HEIGHT_DEFAULT = 0.9

-- Called once per simulation step (per server tick) for a single player.
-- state: { x, y, z, velocityY, grounded, moveX, moveZ, groundY } - current known state
-- dt: time, in seconds, since the last step
-- Returns the updated { x, y, z, velocityY, grounded } for this player.
function Physics.step(state, dt)
	local velocityY = state.velocityY

	-- Horizontal movement (straight pass-through here; replace with your own logic, e.g.
	-- acceleration or friction, if you want something other than instant-speed walking).
	local x = state.x + state.moveX * Physics.MOVE_SPEED * dt
	local z = state.z + state.moveZ * Physics.MOVE_SPEED * dt

	-- Vertical integration (semi-implicit Euler, same approach as Astran's built-in engine).
	velocityY = velocityY + Physics.GRAVITY * dt
	local y = state.y + velocityY * dt

	local groundY = state.groundY or 0
	local grounded = false
	if y <= groundY then
		y = groundY
		velocityY = 0
		grounded = true
	end

	return { x = x, y = y, z = z, velocityY = velocityY, grounded = grounded }
end

-- Called when the player presses the Jump button (or jump key). Only takes effect if the
-- player is currently grounded - this is what prevents double-jumping / flying.
function Physics.tryJump(state)
	if not state.grounded then
		return state.velocityY
	end
	return Physics.JUMP_SPEED
end

return Physics
` },
      { path: "server/anticheat.lua", target: "server", source: `-- anticheat.lua (runs on: SERVER)
--
-- Server-authoritative validation of what a client claims about itself (position, speed,
-- actions). The core anti-cheat principle: NEVER trust a value a client sends outright -
-- always check it against what is physically possible, and correct or reject it otherwise.
--
-- CURRENT LIMITATION: Astran's live multiplayer sync (see backend/realtime.py) does NOT
-- yet call into this file - it currently relays whatever position a client sends,
-- unvalidated, to other players. This file defines what full server-authoritative
-- validation SHOULD look like; it will be wired into the live sync path once Astran's
-- server-side Luau runtime exists. Until then, treat this as the anti-cheat your game
-- WILL enforce once that exists - not as protection you already have today.

local AntiCheat = {}

-- Maximum distance (in studs) a player is allowed to move in a single server tick, given
-- Physics.MOVE_SPEED and a generous safety margin for lag/jitter. Anything beyond this is
-- treated as impossible movement (speedhack / teleport) and rejected.
AntiCheat.MAX_MOVE_PER_TICK = 0.6

-- Maximum vertical speed a player is allowed to report, in studs/second - a bit above
-- Physics.JUMP_SPEED, to allow for a legitimate jump plus falling speed, but well below
-- what a "fly hack" would produce.
AntiCheat.MAX_VERTICAL_SPEED = 12

-- Validates a claimed new position against the player's last known, server-trusted position.
-- lastState: { x, y, z, t } - last position this server considered valid, and when
-- claimedState: { x, y, z, t } - what the client is now claiming
-- Returns: isValid (boolean), correctedState (the state the server should actually use -
-- either the claimed one, if valid, or the last trusted one, if not)
function AntiCheat.validateMove(lastState, claimedState)
	local dt = math.max(0.001, claimedState.t - lastState.t)

	local dx = claimedState.x - lastState.x
	local dz = claimedState.z - lastState.z
	local horizontalDist = math.sqrt(dx * dx + dz * dz)

	local maxAllowed = AntiCheat.MAX_MOVE_PER_TICK * (dt / (1 / 20)) -- scaled for a ~20 ticks/second server
	if horizontalDist > maxAllowed then
		return false, lastState
	end

	local verticalSpeed = math.abs(claimedState.y - lastState.y) / dt
	if verticalSpeed > AntiCheat.MAX_VERTICAL_SPEED then
		return false, lastState
	end

	return true, claimedState
end

-- Example hook for validating a combat hit (PvP). Replace with real hit detection (e.g.
-- raycasting or hitbox checks performed by the SERVER, never trusting a client's claim of
-- "I hit player X").
function AntiCheat.validateHit(attackerState, targetState, weaponRange)
	local dx = attackerState.x - targetState.x
	local dz = attackerState.z - targetState.z
	local dist = math.sqrt(dx * dx + dz * dz)
	return dist <= weaponRange
end

return AntiCheat
` },
      { path: "server/world.lua", target: "server", source: `-- world.lua (runs on: SERVER)
--
-- Global rules for THIS game's world only - they never affect, and are never affected by,
-- any other game on Astran. Each game has its own fully independent copy of this file.
--
-- CURRENT LIMITATION: see physics.lua - this file is not executed by Play Mode yet.
-- Astran's built-in engine currently applies a single, fixed gravity value to every game.

local World = {}

-- Global gravity for this game's world, in studs/second^2. Change this to make your game's
-- world feel different (e.g. a low-gravity moon level, or a heavier, grounded feel) -
-- this ONLY affects this game, never any other game on the platform.
World.GRAVITY = -18

-- Air density / drag applied to falling or thrown objects in this game's world.
-- 0 = no air resistance.
World.AIR_DENSITY = 0

return World
` },
      { path: "client/rendering.lua", target: "client", source: `-- rendering.lua (runs on: CLIENT)
--
-- Visual/rendering settings for this game: graphics quality presets and render distance
-- options shown to players in the in-game Settings menu. Purely cosmetic - safe to run on
-- the client, since nothing here affects gameplay outcomes (unlike physics.lua/anticheat.lua,
-- which must stay server-side).
--
-- CURRENT LIMITATION: Play Mode currently uses its own built-in graphics/render distance
-- settings (10 fixed presets each), not this file. Once Astran's client-side Luau runtime
-- exists, this file will be what actually drives those settings for your game.

local Rendering = {}

-- Ten lighting presets, from flattest/cheapest (1) to richest/most expensive (10): ambient,
-- directional (sun), hemisphere, and fill light intensities.
Rendering.GRAPHICS_LEVELS = {
	{ ambient = 1.00, directional = 0.00, hemisphere = 0.00, fill = 0.00 },
	{ ambient = 0.85, directional = 0.45, hemisphere = 0.00, fill = 0.00 },
	{ ambient = 0.70, directional = 0.80, hemisphere = 0.00, fill = 0.00 },
	{ ambient = 0.60, directional = 1.00, hemisphere = 0.00, fill = 0.00 },
	{ ambient = 0.55, directional = 1.10, hemisphere = 0.00, fill = 0.00 },
	{ ambient = 0.45, directional = 1.10, hemisphere = 0.25, fill = 0.00 },
	{ ambient = 0.40, directional = 1.15, hemisphere = 0.30, fill = 0.25 },
	{ ambient = 0.35, directional = 1.20, hemisphere = 0.35, fill = 0.35 },
	{ ambient = 0.30, directional = 1.25, hemisphere = 0.40, fill = 0.45 },
	{ ambient = 0.25, directional = 1.30, hemisphere = 0.45, fill = 0.55 },
}

-- Ten render distance options, in studs, from nearest/cheapest (1) to farthest (10).
Rendering.RENDER_DISTANCES = { 20, 30, 45, 60, 80, 100, 125, 150, 200, 250 }

-- Returns the lighting preset for a given level (1-10), clamped to a valid range.
function Rendering.getGraphicsLevel(level)
	local clamped = math.max(1, math.min(10, level))
	return Rendering.GRAPHICS_LEVELS[clamped]
end

-- Returns the render distance, in studs, for a given level (1-10), clamped to a valid range.
function Rendering.getRenderDistance(level)
	local clamped = math.max(1, math.min(10, level))
	return Rendering.RENDER_DISTANCES[clamped]
end

return Rendering
` },
      { path: "README.md", target: "server", source: `# Game Scripts

This project comes with a starter set of Luau scripts that define how your game behaves.
You can edit, replace, or delete any of them - they are regular files in your project, not
special or protected in any way.

| File | Runs on | What it defines |
|---|---|---|
| \`server/physics.lua\` | Server | Gravity, jump strength, movement speed, and character collision size. |
| \`server/anticheat.lua\` | Server | Server-side validation of player movement and combat, so clients can't cheat by sending fake positions or claiming hits that didn't happen. |
| \`server/world.lua\` | Server | Global rules for this game's world only (gravity, air density) - never shared with or affected by other games. |
| \`client/rendering.lua\` | Client | Graphics quality presets and render distance options shown in the in-game Settings menu. Purely visual - has no effect on gameplay. |

## Server vs. Client

Each file is tagged **Server** or **Client** in the Code Editor (see the toggle next to the
file name when it's open). Server files run with full authority and can't be seen or
tampered with by players - use them for anything that affects fairness (physics, anti-cheat,
scoring). Client files run on each player's own device - use them only for things that are
purely visual or don't need to be trusted (graphics settings, UI, cosmetic effects).

## Current limitation (please read)

Astran does not yet have a live runtime that executes these Luau files every frame during
gameplay. One part IS wired in today though: \`main.lua\` reads GRAVITY/JUMP_SPEED/MOVE_SPEED
from \`server/physics.lua\` and assigns them to \`workspace.Gravity\` / \`workspace.JumpSpeed\` /
\`workspace.MoveSpeed\` - Play Mode's actual player movement uses those values. Everything else
(the rest of \`physics.lua\`'s functions, \`anticheat.lua\`, \`world.lua\`, \`rendering.lua\`) is still
just a starting point - it will take effect automatically, without any changes needed on your
part, once Astran's full Luau runtime ships for both server and client.

## Trying it out with Run

Press Run (top of the Code Editor) to actually execute these scripts right now, in a real
Luau sandbox - this works today, independently of the Play Mode limitation above. main.lua
is the entry point (required by the sandbox); it loads physics.lua, anticheat.lua and
world.lua with require(...) and prints their current values. Change a value in physics.lua,
press Run again, and you'll see your change reflected in the console immediately - that's
how you can confirm an edit actually took effect, even before Play Mode can run these files.
` },
    ],
    folders: [],
  };
}

// ---------- camera liberă (poziție + yaw/pitch) - DOAR pentru Studio, Play Mode e neatins ----------
const ROTATE_SPEED = 0.006;      // sensibilitate swipe -> rotire cameră (nemodificat ca "feel" fata de orbit)
const MAX_PITCH = 1.4;           // ~80°, evita flip-ul camerei quando privesti drept in sus/jos
const MOVE_SPEED = 6;            // unitati pe secunda la deplasare cu D-pad/tastatura
const DOLLY_SPEED = 10;          // viteza de deplasare inainte/inapoi din pinch
type MoveKey = "forward" | "back" | "left" | "right" | "up" | "down";

// Pas de ajustare rapida pentru butoanele +/- din panoul de Baseplate.
const GROUND_STEP = 10;

export default function StudioEditor() {
  const router = useRouter();
  const { t } = useI18n();
  const { user } = useAuth();
  const params = useLocalSearchParams<{ id?: string }>();
  const editingId = params.id && params.id !== "new" ? params.id : null;

  const [loading, setLoading] = useState(!!editingId);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("adventure");
  const [subgenre, setSubgenre] = useState("");
  const [ageCategory, setAgeCategory] = useState<"under_18" | "16_plus" | "adult_18">("under_18");
  const [isPublic, setIsPublic] = useState(true);
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const [maxPlayersText, setMaxPlayersText] = useState("20");
  const [playerCharacterId, setPlayerCharacterId] = useState<string | null>(null);
  // UNDO/REDO: scena trece prin acelasi hook de istoric ca Model Studio (studio3d/useHistory.ts).
  // `scene` si `setScene` pastreaza semnatura veche, deci restul editorului ramane neschimbat.
  const sceneHistory = useHistory<Scene>({ objects: [], sky: "#0F1012", ground: "#1A1D21" });
  const scene = sceneHistory.present;
  const setScene = sceneHistory.set;
  const clipboardRef = useRef<SceneObj[]>([]);
  const shortcutsRef = useRef<Record<string, () => void>>({});
  const modalOpen = useRef(false); // cu o fereastra deschisa, Delete/Escape/F/Ctrl+S nu ating scena
  const [selIds, setSelIds] = useState<string[]>([]);
  // Dupa Undo/Redo scoatem din selectie obiectele care nu mai exista in scena.
  useEffect(() => {
    setSelIds(ids => {
      if (ids.length === 0) return ids;
      const alive = new Set(scene.objects.map(o => o.id));
      const next = ids.filter(id => alive.has(id));
      return next.length === ids.length ? ids : next;
    });
  }, [scene.objects]);
  // Scurtaturi desktop/web: Ctrl/Cmd+Z = Undo, Ctrl/Cmd+Shift+Z sau Ctrl/Cmd+Y = Redo
  // (ignorate cat timp scrii intr-un camp de text).
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      const typing = tag === "INPUT" || tag === "TEXTAREA" || !!el?.isContentEditable;
      const extra = shortcutFor(e, typing);
      if (extra) {
        if (extra === "save") e.preventDefault(); // nu deschide "Save page" din browser
        const run = shortcutsRef.current[extra];
        if (run && !modalOpen.current) { e.preventDefault(); run(); }
        return;
      }
      if (typing || !(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      const action = shortcutsRef.current[k];
      if (action) { e.preventDefault(); action(); return; }
      if (k === "z" && !e.shiftKey) { e.preventDefault(); sceneHistory.undo(); }
      else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); sceneHistory.redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sceneHistory.undo, sceneHistory.redo]);
  // BASEPLATE: selectie separata de selIds (care e doar pentru obiecte din scene.objects) -
  // niciodata ambele adevarate in acelasi timp, vezi pickAt() mai jos.
  const [baseplateSelected, setBaseplateSelected] = useState(false);
  const [groundWidthText, setGroundWidthText] = useState(String(groundWidthOf({})));
  const [groundDepthText, setGroundDepthText] = useState(String(groundDepthOf({})));
  const [showMeta, setShowMeta] = useState(false);
  // SECURITY: parola de securitate a proiectului - obligatorie la crearea unui joc NOU
  // (vezi backend/server.py: GameCreateBody.project_password). Nu se foloseste la editare.
  const [projectPassword, setProjectPassword] = useState("");
  const [projectPasswordConfirm, setProjectPasswordConfirm] = useState("");
  const [showProjectPassword, setShowProjectPassword] = useState(false);
  const [showDeleteFlow, setShowDeleteFlow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [glReady, setGlReady] = useState(false);

  // GROUPS: Group curent al jocului (doar nume/logo - vine din /games/{id}, niciodata tokenul)
  // si campul pentru a atasa/schimba Group-ul prin token privat (vezi save()).
  const [groupName, setGroupName] = useState<string | null>(null);
  const [groupTokenInput, setGroupTokenInput] = useState("");
  const [groupCleared, setGroupCleared] = useState(false);

  // GAME COLLABORATION: modal de gestionare Editors/Testers - doar pentru jocuri deja create.
  const [showAccess, setShowAccess] = useState(false);

  // Code Editor / File Explorer: proiect real de foldere+fisiere (vezi src/studio/projectTree.ts),
  // salvat separat prin /sandbox/games/{id}/files (backend/astran_sandbox/routes.py).
  // BUG REPARAT (vezi defaultNewProject() mai sus): un joc NOU porneste cu scaffold-ul
  // implicit, nu cu un proiect gol - altfel Code Editor-ul parea gol pana la primul Save,
  // si acel prim Save putea sterge definitiv scaffold-ul creat de backend (vezi save()).
  // Un joc existent (editingId setat) tot incarca normal din backend, prin useEffect de mai
  // jos - valoarea initiala de aici e doar un placeholder pana soseste raspunsul real.
  const [project, setProject] = useState<ProjectState>(() => (editingId ? EMPTY_PROJECT : defaultNewProject()));
  const projectDirty = useRef(false);
  // revizia proiectului de pe server (din GET/PUT /files): trimisa ca base_rev ca sa nu suprascriem
  // tacit munca facuta intre timp pe alt dispozitiv / de alt colaborator (409 la conflict)
  const projectRev = useRef<number | null>(null);
  // true daca incarcarea fisierelor a esuat: NU salvam proiectul (altfel un Save ar inlocui proiectul
  // de pe server cu cel gol / partial din memorie)
  const projectLoadFailed = useRef(false);
  const gameLoadFailed = useRef(false); // jocul existent nu s-a citit: Save ar trimite o scena goala
  const [showCode, setShowCode] = useState(false);
  const [ribbon, setRibbon] = useState<RibbonTab>("Home"); // sectiunea activa din bara de unelte
  const [panelH, setPanelH] = useState(PANEL_DEFAULT); // inaltimea panourilor andocate, tinuta minte pe dispozitiv
  const panelHRef = useRef(PANEL_DEFAULT);
  const resizePanel = (h: number) => { panelHRef.current = clampPanel(h, Dimensions.get("window").height); setPanelH(panelHRef.current); };
  useEffect(() => { AsyncStorage.getItem("studio.panelH").then(v => { if (v) resizePanel(Number(v)); }).catch(() => {}); }, []);
  const win = useWindowDimensions();
  const wide = isWideLayout(win.width, win.height);
  const [sideH, setSideH] = useState(0); // inaltimea coloanei laterale, masurata
  const [sideW, setSideW] = useState(SIDE_PANEL_WIDTH); // latimea ei, tinuta minte pe dispozitiv
  const sideWRef = useRef(SIDE_PANEL_WIDTH);
  const resizeSide = (w: number) => { sideWRef.current = clampSide(w, Dimensions.get("window").width); setSideW(sideWRef.current); };
  useEffect(() => { AsyncStorage.getItem("studio.sideW").then(v => { if (v) resizeSide(Number(v)); }).catch(() => {}); }, []);
  const [showExplorer, setShowExplorer] = useState(false); // panoul Explorer (arbore foldere/obiecte)
  const [showTerrain, setShowTerrain] = useState(false);     // panoul Terrain (pensule, apa, generare)
  const [showLighting, setShowLighting] = useState(false);   // panoul Lighting (ambient, soare, ceata, cer)
  const [viewMenu, setViewMenu] = useState(false);          // meniul din viewport (apasare lunga pe obiect)
  const [showTest, setShowTest] = useState(false);           // fereastra Playtest (draft nesalvat)
  const [showLibrary, setShowLibrary] = useState(false);     // Toolbox / Asset Manager (modele proprii, materiale, import)
  const [showVersions, setShowVersions] = useState(false);   // istoricul de versiuni (backend: versions.py)
  const [showUi, setShowUi] = useState(false);               // UI Editor (interfata jocului, scene.ui)
  const [showAvatar, setShowAvatar] = useState(false);       // Avatar Editor (personalizarea personajului jocului)
  const [showPlugins, setShowPlugins] = useState(false);     // Plugin-uri proprii (script Luau + permisiuni)
  const [characterConfig, setCharacterConfig] = useState<CharacterConfig>({});
  const [showPublish, setShowPublish] = useState(false);     // Publish workflow (verificare + publicare)
  const [savedPublic, setSavedPublic] = useState(false);     // starea de pe SERVER: jocul e publicat?
  const savedSceneJson = useRef<string>(editingId ? "" : JSON.stringify(scene));                 // scena asa cum e salvata pe server (pentru "modificari nesalvate")
  const sceneRev = useRef<number | null>(null);              // revizia scenei de pe server; trimisa ca base_scene_rev (colaborare: 409 la conflict)
  const [showChanges, setShowChanges] = useState(false);     // jurnalul de activitate (cine a schimbat ce)
  const lastSaveOk = useRef(false);                          // rezultatul ultimului save() (save nu intoarce valoare)
  const lastSaveError = useRef<string | null>(null);
  const [testOpts, setTestOpts] = useState<PlaytestOptions>(DEFAULT_PLAYTEST_OPTIONS);
  const [brush, setBrush] = useState<BrushState>({ on: false, tool: "raise", radius: 6, strength: 0.5, material: 0 });
  const terrainMeshRef = useRef<THREE.Mesh | null>(null);
  const waterMeshRef = useRef<THREE.Mesh | null>(null);
  const terrainDraft = useRef<{ t: SceneTerrain; flatY: number } | null>(null); // copia pe care lucreaza un gest de pensula
  const studioLights = useRef<{ ambient: THREE.AmbientLight; dir: THREE.DirectionalLight } | null>(null);
  const studioRenderer = useRef<any>(null);
  // SAVE AS: un joc nou deschis din "Save as new game" porneste cu o COPIE a scenei si codului (privat; parola noua se cere normal)
  useEffect(() => {
    if (editingId) return;
    const c = takeCopy();
    if (!c) { restoreNewDraft(); return; }
    setTitle(c.title); setDescription(c.description); setCategory(c.category); setSubgenre(c.subgenre);
    if (c.ageCategory) setAgeCategory(c.ageCategory as any);
    setMaxPlayersText(c.maxPlayers); setIsPublic(false);
    const sc = c.scene as Scene;
    if (sc && sc.objects) {
      sceneHistory.reset(sc);
      setGroundWidthText(String(groundWidthOf(sc)));
      setGroundDepthText(String(groundDepthOf(sc)));
    }
    setProject({ files: c.files as any, folders: c.folders });
    setAssetIds(c.assetIds);
    projectDirty.current = true;
    assetsDirty.current = c.assetIds.length > 0;
  }, []);
  const draftKey = () => createdId.current || editingId || (user?.user_id ? newDraftId(user.user_id) : null);
  // cat timp intrebarea de restaurare a unui joc nou e deschisa, nu suprascriem ciorna
  const draftPending = useRef(!editingId);
  async function restoreNewDraft() {
    const key = draftKey();
    const d = key ? await loadDraft(key) : null;
    if (!key || !d) { draftPending.current = false; return; }
    showDialog("Joc nesalvat", "Am găsit un joc nou pe care nu l-ai salvat. Îl restaurezi?", [
      { text: "Șterge", style: "destructive", onPress: () => { clearDraft(key); draftPending.current = false; } },
      { text: "Restaurează", onPress: () => {
        draftPending.current = false;
        const sc = d.scene as Scene | undefined;
        if (sc?.objects) {
          sceneHistory.reset(sc);
          setGroundWidthText(String(groundWidthOf(sc)));
          setGroundDepthText(String(groundDepthOf(sc)));
        }
        setProject({ files: d.files, folders: d.folders });
        applyMeta(d.meta as Partial<GameMeta> | undefined);
        projectDirty.current = true;
      } },
    ]);
  }
  const meta: GameMeta = { title, description, category, subgenre, ageCategory, isPublic, thumbnail, maxPlayersText, playerCharacterId, characterConfig };
  const metaJson = metaKey(meta);
  const savedMetaJson = useRef<string | null>(editingId ? null : metaJson); // null = inca nu s-a incarcat de pe server
  function applyMeta(m: Partial<GameMeta> | undefined) {
    if (!m) return;
    if (m.title !== undefined) setTitle(m.title);
    if (m.description !== undefined) setDescription(m.description);
    if (m.category !== undefined) setCategory(m.category);
    if (m.subgenre !== undefined) setSubgenre(m.subgenre);
    if (m.ageCategory !== undefined) setAgeCategory(m.ageCategory);
    if (m.isPublic !== undefined) setIsPublic(m.isPublic);
    if (m.thumbnail !== undefined) setThumbnail(m.thumbnail);
    if (m.maxPlayersText !== undefined) setMaxPlayersText(m.maxPlayersText);
    if (m.playerCharacterId !== undefined) setPlayerCharacterId(m.playerCharacterId);
    if (m.characterConfig !== undefined) setCharacterConfig(m.characterConfig as CharacterConfig);
  }
  // AUTOSAVE LOCAL (cod + scena nesalvate), la 1.5s dupa ultima modificare (vezi src/studio/projectDraft.ts). Ramane local pe
  // dispozitiv, NU pe server: pe platforma "salvat" inseamna "live" pentru un joc public, iar autosave-ul ar publica munca neterminata.
  useEffect(() => {
    const h = setTimeout(() => flushDraftRef.current(), 1500);
    return () => clearTimeout(h);
  }, [project, scene, metaJson]);
  const createdId = useRef<string | null>(null);
  const [saved, setSaved] = useState(false);

  // Modele din Shop atasate jocului (folosite din script cu Assets.load("id"))
  const [assetIds, setAssetIds] = useState<string[]>([]);
  const assetsDirty = useRef(false);
  const [showAssets, setShowAssets] = useState(false);
  // Modele din Shop puse in scena cu "Add to Game": blocaj anti dublu-tap, versiune (redeseneaza meshurile cand
  // geometria unui model s-a incarcat) si mesaj de eroare daca un model din scena nu s-a putut incarca.
  const addingModel = useRef(false);
  const [modelsVersion, setModelsVersion] = useState(0);
  const [modelNotice, setModelNotice] = useState<string | null>(null);

  // Modelele publicate ale utilizatorului, pentru selectorul de Player Character
  const [myModels, setMyModels] = useState<ModelPick[]>([]);
  const [showCharacterPicker, setShowCharacterPicker] = useState(false);

  const meshMap = useRef<Record<string, THREE.Mesh>>({});
  const sceneRef = useRef<THREE.Scene | null>(null);
  const groundRef = useRef<THREE.Mesh | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const selBoxes = useRef<THREE.BoxHelper[]>([]);
  const rafId = useRef<number | null>(null);
  const alive = useRef(true);
  const canvasSize = useRef({ w: 1, h: 1 });

  // --- Camera liberă: poziție în lume + unghiuri de privire (yaw = orizontal, pitch = vertical) ---
  const cameraPos = useRef(new THREE.Vector3(0, 6, 10));
  const yaw = useRef(0);
  const pitch = useRef(0);
  const lastYaw = useRef(0);
  const lastPitch = useRef(0);
  const pinchStartPos = useRef(new THREE.Vector3());
  // Taste/butoane de mișcare active în acest moment (Studio only - Play Mode nu e atins)
  const activeMoves = useRef<Set<MoveKey>>(new Set());
  const lastFrameTime = useRef<number>(0);

  function forwardVector(): THREE.Vector3 {
    return new THREE.Vector3(
      Math.sin(yaw.current) * Math.cos(pitch.current),
      Math.sin(pitch.current),
      Math.cos(yaw.current) * Math.cos(pitch.current),
    );
  }

  // Strafe orizontal (stânga/dreapta) - independent de pitch, ca într-un editor 3D real:
  // nu vrei să "cazi" când te uiți în sus/jos și apeși stânga/dreapta.
  function rightVector(): THREE.Vector3 {
    return new THREE.Vector3(Math.cos(yaw.current), 0, -Math.sin(yaw.current));
  }

  // Orientează camera spre un punct din lume, fără să-i schimbe poziția - folosit de
  // Focus (pe obiectul selectat) și de Reset View (spre originea scenei).
  function lookAtPoint(point: THREE.Vector3) {
    const dir = point.clone().sub(cameraPos.current);
    const len = dir.length();
    if (len < 0.0001) return;
    dir.normalize();
    yaw.current = Math.atan2(dir.x, dir.z);
    pitch.current = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, Math.asin(Math.max(-1, Math.min(1, dir.y)))));
    updateCameraPosition();
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (rafId.current !== null) cancelAnimationFrame(rafId.current);
    };
  }, []);

  useEffect(() => {
    // jocul creat chiar in acest ecran e deja in memorie: o reincarcare de pe server ar sterge istoricul de Undo
    if (!editingId || editingId === createdId.current) return;
    (async () => {
      try {
        const r = await api(`/games/${editingId}`);
        const g = r.game;
        setTitle(g.title); setDescription(g.description || ""); setCategory(g.category || "adventure");
        setSubgenre(g.subgenre || "");
        setAgeCategory(g.age_category); setIsPublic(g.is_public);
        setThumbnail(g.thumbnail_url || null);
        setMaxPlayersText(String(g.max_players ?? 20));
        setPlayerCharacterId(g.player_character_model_id ?? null);
        setCharacterConfig((g.player_character_config ?? {}) as CharacterConfig);
        setGroupName(g.group_name || null);
        const loadedScene: Scene = g.scene && g.scene.objects ? g.scene : { objects: [], sky: "#0F1012", ground: "#1A1D21" };
        sceneHistory.reset(loadedScene); // incarcarea de pe server nu e un pas de Undo
        savedSceneJson.current = JSON.stringify(loadedScene);
        savedMetaJson.current = metaKey(metaFromGame(g));
        setSavedPublic(g.is_public === true);
        sceneRev.current = typeof g.scene_rev === "number" ? g.scene_rev : 0;
        setGroundWidthText(String(groundWidthOf(loadedScene)));
        setGroundDepthText(String(groundDepthOf(loadedScene)));
        try {
          const pr = await api(`/sandbox/games/${editingId}/files`);
          const serverProject = {
            files: Array.isArray(pr?.files) ? pr.files : [],
            folders: Array.isArray(pr?.folders) ? pr.folders : [],
          };
          setProject(serverProject);
          projectRev.current = typeof pr?.rev === "number" ? pr.rev : null;
          // ciorna locala nesalvata dintr-o sesiune anterioara (crash / inchidere) => oferim restaurarea
          const draft = await loadDraft(editingId);
          const sceneDiffers = !!draft?.scene && JSON.stringify(draft.scene) !== JSON.stringify(loadedScene);
          const draftMeta = draft?.meta as Partial<GameMeta> | undefined;
          const metaDiffers = !!draftMeta && metaKey({ ...metaFromGame(g), ...draftMeta }) !== savedMetaJson.current;
          if (draft && (!sameProject(draft, serverProject) || sceneDiffers || metaDiffers)) {
            showDialog(
              "Modificări nesalvate",
              "Am găsit modificări ale scenei sau ale codului care nu au fost salvate data trecută. Le restaurezi?",
              [
                { text: "Șterge", style: "destructive", onPress: () => { clearDraft(editingId); } },
                { text: "Restaurează", onPress: () => {
                  applyMeta(draftMeta);
                  setProject({ files: draft.files, folders: draft.folders });
                  if (draft.scene && (draft.scene as any).objects) {
                    sceneHistory.reset(draft.scene as Scene);
                    setGroundWidthText(String(groundWidthOf(draft.scene as Scene)));
                    setGroundDepthText(String(groundDepthOf(draft.scene as Scene)));
                    loadSceneModels(editingId, draft.scene as Scene);
                  }
                  // codul e "murdar" doar daca difera chiar el, ca o ciorna de setari sa nu ceara salvarea codului
                  if (!sameProject(draft, serverProject)) projectDirty.current = true;
                  setSaved(false);
                } },
              ],
            );
          } else if (draft) {
            clearDraft(editingId);
          }
        } catch {
          projectLoadFailed.current = true;
          setErr("Fișierele proiectului nu s-au putut încărca. Codul nu poate fi salvat până nu reîncarci ecranul.");
        }
        try {
          const ar = await api(`/sandbox/games/${editingId}/assets`);
          setAssetIds(Array.isArray(ar?.asset_ids) ? ar.asset_ids : []);
        } catch {}
        await loadSceneModels(editingId, loadedScene);
      } catch (e: any) { gameLoadFailed.current = true; setErr(e.message); }
      setLoading(false);
    })();
  }, [editingId]);

  useEffect(() => {
    api("/shop/models?mine=true").then(r => {
      const items = Array.isArray(r?.items) ? r.items : [];
      setMyModels(items.map((it: any) => ({ model_id: it.item_id, name: it.name, part_count: it.preview?.part_count ?? 0 })));
    }).catch(() => {});
  }, []);

  // --- Tastatură desktop/web (WASD + Space/Ctrl) - inert pe mobil; pe web devine activ doar
  // când viewport-ul 3D rulează acolo (momentan Studio arată un placeholder pe web, vezi mai jos) ---
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const onDown = (e: KeyboardEvent) => {
      const mv = cameraMoveFor(e);
      if (mv) { activeMoves.current.add(mv); e.preventDefault(); }
    };
    // La eliberare ignoram modificatorii, ca tasta sa nu ramana "blocata".
    const onUp = (e: KeyboardEvent) => {
      const mv = cameraMoveFor({ code: e.code });
      if (mv) activeMoves.current.delete(mv);
    };
    const onBlur = () => activeMoves.current.clear();
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keyup", onUp);
    };
  }, []);

  // Exista ceva ce s-ar pierde? (scena, cod, asset-uri sau setari)
  const needsDraft = () =>
    projectDirty.current || assetsDirty.current ||
    (savedSceneJson.current !== "" && JSON.stringify(scene) !== savedSceneJson.current) ||
    (savedMetaJson.current !== null && metaJson !== savedMetaJson.current);

  function flushDraft() {
    const key = draftKey();
    if (!key || projectLoadFailed.current || (draftPending.current && !createdId.current) || !needsDraft()) return;
    saveDraft(key, project.files, project.folders, scene, metaForDraft(meta));
  }
  // listener-ele de mai jos se inregistreaza o singura data, deci citesc mereu varianta curenta prin ref
  const flushDraftRef = useRef(flushDraft);
  flushDraftRef.current = flushDraft;

  // deschis din link direct: nu exista ecran anterior, deci mergem la lista din Studio
  function exitEditor() {
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/studio");
  }

  function leave() {
    if (!needsDraft()) { exitEditor(); return; }
    showDialog(
      "Ieși fără să salvezi?",
      projectLoadFailed.current
        ? "Modificările nesalvate se vor pierde."
        : "Modificările nu sunt salvate pe server. Rămân ca ciornă pe acest dispozitiv și te întreb data viitoare.",
      [
        { text: "Rămâi", style: "cancel" },
        { text: "Ieși", style: "destructive", onPress: () => { flushDraft(); exitEditor(); } },
      ],
    );
  }
  const leaveRef = useRef({ leave, needsDraft });
  leaveRef.current = { leave, needsDraft };

  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!leaveRef.current.needsDraft()) return false;
      leaveRef.current.leave();
      return true;
    });
    const app = AppState.addEventListener("change", st => { if (st !== "active") flushDraftRef.current(); });
    const onUnload = () => flushDraftRef.current();
    const web = Platform.OS === "web" && typeof window !== "undefined";
    if (web) window.addEventListener("beforeunload", onUnload);
    return () => {
      flushDraftRef.current(); // si la iesirea prin gestul de swipe-back, care nu trece prin leave()
      back.remove();
      app.remove();
      if (web) window.removeEventListener("beforeunload", onUnload);
    };
  }, []);

  // Incarca geometria modelelor din Shop referite de scena (obiecte type="model"), prin acelasi resolver ca
  // Assets.load (backend: resolve_assets). Un model care nu se poate incarca ramane ca o cutie rosie in scena
  // (selectabila si stergabila) si primeste un mesaj clar.
  async function loadSceneModels(gameId: string, sc: Scene) {
    const wanted = sc.objects.filter(o => o.type === MODEL_TYPE && o.assetId);
    if (wanted.length === 0) { setModelNotice(null); return; }
    try {
      const r = await api(`/sandbox/games/${gameId}/scene-models`);
      const failed: string[] = [];
      const byId = new Map<string, any>((Array.isArray(r?.models) ? r.models : []).map((m: any) => [m.id, m]));
      for (const o of wanted) {
        const m = byId.get(o.assetId as string);
        if (!m || !registerModelAsset(m.id, m.parts, m.name)) failed.push(o.name || (o.assetId as string));
      }
      setModelNotice(failed.length ? `Could not load ${failed.length} model(s) in this scene: ${Array.from(new Set(failed)).join(", ")}. They are shown as red boxes - the model may have been deleted, made private or not owned anymore.` : null);
    } catch (e: any) {
      setModelNotice(`Could not load the models in this scene: ${e?.message || "network error"}.`);
    }
    setModelsVersion(v => v + 1);
  }

  // "Add to Game" din fereastra Shop Models: pune modelul REAL in scena, fara cod.
  //  1) ataseaza id-ul jocului (acelasi mecanism ca Assets.load) si il salveaza,
  //  2) il incarca prin resolver-ul Assets (GET .../assets?parts=true) - doar modele pe care userul le detine,
  //  3) creeaza un obiect normal din scena (type "model", assetId real) - deci se selecteaza/muta/roteste/scaleaza/
  //     sterge cu aceleasi unelte ca orice obiect,
  //  4) salveaza scena imediat, ca modelul sa ramana dupa inchiderea si redeschiderea Studio.
  // La orice eroare se anuleaza tot (atasarea id-ului inclusiv) si se intoarce un mesaj clar.
  async function addModelToGame(item: ShopModel): Promise<AddToGameResult> {
    if (addingModel.current) return { ok: false, error: "Another model is being added - wait a moment." };
    const gameId = editingId || createdId.current;
    if (!gameId) return { ok: false, error: "Save the game first (title + password), then you can add models to it." };
    if (scene.objects.some(o => o.type === MODEL_TYPE && o.assetId === item.item_id)) {
      return { ok: false, error: "This model is already in the scene. Select it and use Duplicate if you need more copies." };
    }
    addingModel.current = true;
    const prevIds = assetIds;
    const newlyAttached = !prevIds.includes(item.item_id);
    const nextIds = newlyAttached ? [...prevIds, item.item_id] : prevIds;
    let obj: SceneObj | null = null;
    try {
      if (newlyAttached) {
        await api(`/sandbox/games/${gameId}/assets`, { method: "PUT", body: JSON.stringify({ asset_ids: nextIds }) });
      }
      const r = await api(`/sandbox/games/${gameId}/assets?parts=true`);
      const entry = (Array.isArray(r?.assets) ? r.assets : []).find((a: any) => a?.id === item.item_id);
      if (!entry) throw new Error("the server could not load it - you don't own it anymore, it was deleted or made private");
      const geo = registerModelAsset(entry.id, entry.parts, entry.name);
      if (!geo) throw new Error("the model has no visible shapes");

      const fwd = forwardVector();
      const horiz = new THREE.Vector2(fwd.x, fwd.z);
      if (horiz.lengthSq() < 0.0001) horiz.set(0, 1);
      horiz.normalize();
      const dist = 4 + Math.max(geo.size[0], geo.size[2]) / 2;
      const snap = (v: number) => Math.round(v * 2) / 2;
      obj = {
        id: uid(), type: MODEL_TYPE, assetId: entry.id, name: String(entry.name || item.name || "Model").slice(0, 64),
        x: snap(cameraPos.current.x + horiz.x * dist), y: 0, z: snap(cameraPos.current.z + horiz.y * dist),
        color: "#ffffff", scale: 1, visible: true, solid: true,
        ex: Number(geo.size[0].toFixed(3)), ey: Number(geo.size[1].toFixed(3)), ez: Number(geo.size[2].toFixed(3)),
      };
      if (gameLoadFailed.current) { setErr("Proiectul nu s-a încărcat. Redeschide ecranul înainte de a salva, altfel s-ar suprascrie versiunea de pe server."); return; }
      const nextScene: Scene = { ...scene, objects: [...scene.objects, obj] };
      const sceneRes = await api(`/games/${gameId}`, { method: "PATCH", body: JSON.stringify({ scene: nextScene, ...(sceneRev.current !== null ? { base_scene_rev: sceneRev.current } : {}) }) });
      if (typeof sceneRes?.game?.scene_rev === "number") sceneRev.current = sceneRes.game.scene_rev;

      sceneHistory.reset(nextScene); // deja salvat pe server (PATCH de mai sus): nu il lasam undoable, ca sa nu desincronizam
      setAssetIds(nextIds);
      assetsDirty.current = false;
      setModelsVersion(v => v + 1);
      setBaseplateSelected(false);
      setSelIds([obj.id]);
      return { ok: true };
    } catch (e: any) {
      if (newlyAttached) { try { await api(`/sandbox/games/${gameId}/assets`, { method: "PUT", body: JSON.stringify({ asset_ids: prevIds }) }); } catch {} }
      return { ok: false, error: `Could not add "${item.name}": ${e?.message || "unknown error"}` };
    } finally {
      addingModel.current = false;
    }
  }

  function addObject(type: ObjType, folderId?: string | null) {
    // Obiectele noi apar în fața camerei (pe planul orizontal la care privește momentan),
    // nu mereu lângă același punct fix - util acum că te poți deplasa liber prin scenă.
    const fwd = forwardVector();
    const spawnPoint = cameraPos.current.clone().addScaledVector(new THREE.Vector3(fwd.x, 0, fwd.z).normalize() || fwd, 4);
    const snap = (v: number) => Math.round(v * 2) / 2;
    const obj: SceneObj = {
      id: uid(),
      type,
      x: snap(spawnPoint.x + (Math.random() - 0.5) * 2),
      y: 0,
      z: snap(spawnPoint.z + (Math.random() - 0.5) * 2),
      color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
      scale: 1,
      ...(folderId ? { folderId } : {}),
      visible: true,
      solid: isSolidDefault(type),
    };
    setScene(s => ({ ...s, objects: [...s.objects, obj] }));
    setBaseplateSelected(false);
    setSelIds([obj.id]);
  }

  // Toolbox -> "Insert": piesele modelului devin obiecte editabile, intr-un folder cu numele lui (un singur pas de Undo).
  function insertModel(parts: any[], name: string): string | null {
    const fwd = forwardVector();
    const point = cameraPos.current.clone().addScaledVector(new THREE.Vector3(fwd.x, 0, fwd.z).normalize(), 4);
    const folderId = uid();
    const r = modelToObjects(parts, { x: Math.round(point.x * 2) / 2, z: Math.round(point.z * 2) / 2 }, folderId, uid);
    if (!r.ok) return r.error;
    if (scene.objects.length + r.objects.length > 1000) return "Scena ar depăși 1000 de obiecte.";
    setScene(s => ({ ...s, folders: [...(s.folders ?? []), { id: folderId, name: name.slice(0, 48) || "Model" }], objects: [...s.objects, ...r.objects] }));
    setBaseplateSelected(false);
    setSelIds(r.objects.map(o => o.id));
    return null;
  }

  // Adauga un Spawn Point sau un Checkpoint - oricate, spre deosebire de limita de "un singur
  // spawn point" de dinainte. Primul Spawn Point (nu Checkpoint) adaugat in joc devine automat
  // spawn-ul initial, ca jocul sa aiba mereu un loc de start valid din prima; poate fi schimbat
  // oricand din Inspector ("Fa spawn initial" - vezi setInitialSpawn mai jos).
  function addSpawnPoint(kind: SpawnKind) {
    const fwd = forwardVector();
    const horiz = new THREE.Vector2(fwd.x, fwd.z);
    if (horiz.lengthSq() < 0.0001) horiz.set(0, 1);
    horiz.normalize();
    const spawnPoint = new THREE.Vector2(cameraPos.current.x, cameraPos.current.z).addScaledVector(horiz, 4);
    const noSpawnYet = kind === "spawn" && !scene.objects.some(o => o.type === SPAWN_TYPE && spawnKindOf(o) === "spawn");
    const obj: SceneObj = {
      id: uid(),
      type: SPAWN_TYPE,
      spawnKind: kind,
      x: Math.round(spawnPoint.x * 2) / 2, y: 0, z: Math.round(spawnPoint.y * 2) / 2,
      color: kind === "checkpoint" ? "#00E5FF" : "#CCFF00",
      scale: 1, visible: false, solid: false, enabled: true,
      initial: noSpawnYet ? true : undefined,
    };
    setScene(s => ({ ...s, objects: [...s.objects, obj] }));
    setBaseplateSelected(false);
    setSelIds([obj.id]);
  }

  // Marcheaza un Spawn Point ca fiind spawn-ul initial al jocului; se asigura ca doar unul
  // singur are initial=true la un moment dat (Checkpoint-urile nu sunt afectate, ele nu au
  // niciodata initial=true - vezi Inspector, care nu arata butonul pentru ele).
  function setInitialSpawn(id: string) {
    setScene(s => ({
      ...s,
      objects: s.objects.map(o => {
        if (o.type !== SPAWN_TYPE || spawnKindOf(o) !== "spawn") return o;
        return { ...o, initial: o.id === id };
      }),
    }));
  }

  function updateSel(patch: Partial<SceneObj>) {
    if (selIds.length === 0) return;
    const ids = new Set(selIds);
    setScene(s => ({ ...s, objects: s.objects.map(o => (ids.has(o.id) ? { ...o, ...patch } : o)) }));
  }

  function removeSel() {
    if (selIds.length === 0) return;
    const ids = new Set(selIds);
    setScene(s => ({ ...s, objects: s.objects.filter(o => !ids.has(o.id)) }));
    setSelIds([]);
  }

  function copySel() {
    if (selIds.length > 0) clipboardRef.current = copyObjects(scene, selIds);
  }

  function pasteClip(clip = clipboardRef.current) {
    const r = pasteObjects(scene, clip, uid);
    if (r.ids.length === 0) return;
    setScene(() => r.scene);
    setSelIds(r.ids);
  }

  function duplicateSel() {
    pasteClip(copyObjects(scene, selIds));
  }

  shortcutsRef.current = {
    c: copySel, v: () => pasteClip(), d: duplicateSel,
    delete: removeSel, deselect: () => { setSelIds([]); setBaseplateSelected(false); }, focus: focusSel,
    save: () => { if (!busy) save(); },
  };
  modalOpen.current = showMeta || showCode || showTest || showLibrary || showVersions || showUi || showAvatar ||
    showPlugins || showPublish || showAssets || showAccess || showDeleteFlow || showChanges || showCharacterPicker || viewMenu;

  function setSolidForSelection(solid: boolean) {
    updateSel({ solid });
  }

  // ---------- BASEPLATE: Width/Depth ----------
  // Singurul loc din tot editorul care poate schimba dimensiunea Baseplate-ului - nu trece
  // niciodata prin updateSel()/scene.objects, deci nu poate fi atins accidental de Move/Rotate/
  // Scale sau de duplicare/stergere in masa, care opereaza exclusiv pe scene.objects.
  function applyGroundSize(rawWidth: number, rawDepth: number) {
    const width = clampGroundSize(rawWidth);
    const depth = clampGroundSize(rawDepth);
    setScene(s => ({ ...s, groundWidth: width, groundDepth: depth }));
    setGroundWidthText(String(width));
    setGroundDepthText(String(depth));
  }
  function commitGroundWidth() {
    applyGroundSize(parseFloat(groundWidthText) || groundWidthOf(scene), groundDepthOf(scene));
  }
  function commitGroundDepth() {
    applyGroundSize(groundWidthOf(scene), parseFloat(groundDepthText) || groundDepthOf(scene));
  }
  function nudgeGround(dw: number, dd: number) {
    applyGroundSize(groundWidthOf(scene) + dw, groundDepthOf(scene) + dd);
  }
  function resetGroundSize() {
    setScene(s => { const { groundWidth, groundDepth, ...rest } = s; return rest as Scene; });
    setGroundWidthText(String(groundWidthOf({})));
    setGroundDepthText(String(groundDepthOf({})));
  }

  async function pickThumb() {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) { setErr("Photo permission denied"); return; }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 0.6, base64: true, allowsEditing: true, aspect: [16, 9],
      });
      if (res.canceled) return;
      const a = res.assets[0];
      // doar data URL: un uri local (file://) nu poate fi afisat de alti utilizatori si serverul il respinge
      if (a.base64) setThumbnail(`data:image/jpeg;base64,${a.base64}`);
    } catch (e: any) { setErr(e.message); }
  }

  // COLABORARE ASINCRONA: altcineva a salvat scena după ce ai deschis-o tu. Nu o suprascriem in tacere: alegi tu.
  function askSceneConflict(opts?: { isPublic?: boolean }) {
    const gid = createdId.current || editingId;
    if (!gid) return;
    const pull = async () => { const r = await api(`/games/${gid}`); return r?.game ?? r; };
    showDialog(
      "Scena a fost modificată de altcineva",
      "Un colaborator a salvat scena după ce ai deschis-o tu. Poți încărca scena lui (modificările tale de scenă nesalvate dispar din editor, dar ciorna locală le păstrează până la următorul Save) sau o poți suprascrie cu a ta.",
      [
        { text: "Anulează", style: "cancel" },
        { text: "Încarcă scena lui", onPress: async () => {
          try {
            const g = await pull();
            const sc: Scene = g.scene && g.scene.objects ? g.scene : { objects: [], sky: "#0F1012", ground: "#1A1D21" };
            sceneHistory.reset(sc);
            sceneRev.current = typeof g.scene_rev === "number" ? g.scene_rev : 0;
            savedSceneJson.current = JSON.stringify(sc);
            setGroundWidthText(String(groundWidthOf(sc)));
            setGroundDepthText(String(groundDepthOf(sc)));
            setSelIds([]);
            loadSceneModels(gid, sc);
          } catch (e: any) { setErr(e?.message || "Nu am putut încărca scena."); }
        } },
        { text: "Suprascrie", style: "destructive", onPress: async () => {
          try { const g = await pull(); sceneRev.current = typeof g.scene_rev === "number" ? g.scene_rev : 0; await save(opts); }
          catch (e: any) { setErr(e?.message || "Nu am putut salva."); }
        } },
      ],
    );
  }

  async function save(opts?: { isPublic?: boolean }) {
    lastSaveOk.current = false;
    lastSaveError.current = null;
    if (gameLoadFailed.current) { lastSaveError.current = "Proiectul nu s-a încărcat. Redeschide ecranul înainte de a salva, altfel s-ar suprascrie versiunea de pe server."; setErr("Proiectul nu s-a încărcat. Redeschide ecranul înainte de a salva, altfel s-ar suprascrie versiunea de pe server."); return; }
    if (!title || title.length < 2) { setErr("Title too short"); setShowCode(false); setShowMeta(true); return; }
    if (!editingId) {
      // SECURITY: parola de securitate e obligatorie DOAR la crearea unui proiect nou -
      // backend-ul oricum o cere si o re-valideaza (lungime 6-30, confirmare identica),
      // verificarea de aici e doar ca sa nu trimitem o cerere care va fi oricum refuzata.
      if (projectPassword.length < 6 || projectPassword.length > 30) {
        setErr("Parola de securitate a proiectului trebuie sa aiba intre 6 si 30 de caractere");
        setShowCode(false); setShowMeta(true); return;
      }
      if (projectPassword !== projectPasswordConfirm) {
        setErr("Parolele de securitate introduse nu coincid");
        setShowCode(false); setShowMeta(true); return;
      }
    }
    const maxPlayers = Math.max(MAX_PLAYERS_MIN, Math.min(MAX_PLAYERS_MAX, parseInt(maxPlayersText, 10) || 20));
    setBusy(true); setErr(null);
    try {
      const body: any = {
        title, description, age_category: ageCategory, is_public: opts?.isPublic ?? isPublic, category,
        subgenre: subgenre.trim() || null,
        thumbnail_url: thumbnail, scene, max_players: maxPlayers,
      };
      if (!editingId) {
        body.project_password = projectPassword;
        body.project_password_confirm = projectPasswordConfirm;
      }
      if (playerCharacterId) { body.player_character_model_id = playerCharacterId; body.player_character_source = "shop_model"; body.player_character_config = characterConfig; }
      else body.clear_player_character = true;

      // GROUPS: trimitem group_token DOAR daca userul a scris ceva in campul "Attach Group"
      // in aceasta sesiune, sau clear_group daca a apasat X pe grupul curent - altfel asocierea
      // existenta ramane neschimbata (nu vrem sa o stergem accidental la fiecare Save).
      if (groupCleared) body.clear_group = true;
      else if (groupTokenInput.trim()) body.group_token = groupTokenInput.trim();

      let gameId: string | null = editingId || createdId.current;
      let savedGame: any = null;
      if (gameId) {
        const r = await api(`/games/${gameId}`, { method: "PATCH", body: JSON.stringify({ ...body, ...(sceneRev.current !== null ? { base_scene_rev: sceneRev.current } : {}) }) });
        savedGame = r?.game;
      } else {
        const r = await api("/games", { method: "POST", body: JSON.stringify(body) });
        gameId = r?.game?.game_id || null;
        savedGame = r?.game;
        createdId.current = gameId;
      }
      if (savedGame) {
        setGroupName(savedGame.group_name || null);
        setGroupTokenInput("");
        setGroupCleared(false);
      }
      if (gameId && projectDirty.current) {
        if (projectLoadFailed.current) {
          throw new Error("Fișierele proiectului nu s-au încărcat; reîncarcă ecranul înainte de a salva codul.");
        }
        const res = await api(`/sandbox/games/${gameId}/files`, {
          method: "PUT",
          body: JSON.stringify({
            files: project.files, folders: project.folders,
            // joc nou (creat chiar acum): nu exista inca proiect pe server => baza 0
            ...(projectRev.current !== null ? { base_rev: projectRev.current } : (!editingId ? { base_rev: 0 } : {})),
          }),
        });
        if (typeof res?.rev === "number") projectRev.current = res.rev;
        projectDirty.current = false;
        clearDraft(gameId);
      }
      if (gameId && assetsDirty.current) {
        await api(`/sandbox/games/${gameId}/assets`, { method: "PUT", body: JSON.stringify({ asset_ids: assetIds }) });
        assetsDirty.current = false;
      }
      if (typeof savedGame?.scene_rev === "number") sceneRev.current = savedGame.scene_rev;
      if (!editingId && user?.user_id) clearDraft(newDraftId(user.user_id));
      if (gameId && !projectLoadFailed.current) clearDraft(gameId); // tot ce era in ciorna (cod SI scena) e acum salvat
      savedSceneJson.current = JSON.stringify(scene);
      const nowPublic = opts?.isPublic ?? isPublic;
      savedMetaJson.current = metaKey({ ...meta, isPublic: nowPublic });
      setIsPublic(nowPublic);
      setSavedPublic(nowPublic);
      lastSaveOk.current = true;
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      if (!editingId && gameId) {
        // Ramanem pe acelasi ecran (fara remontare): Undo, camera si panourile se pastreaza.
        router.setParams({ id: gameId });
      }
    } catch (e: any) {
      if ((e as any)?.status === 409 && /SCENE_CONFLICT/.test(String(e?.message))) { askSceneConflict(opts); return; }
      // moderare (server): continut respins sau prea matur pentru "toate varstele"
      const modMsg = e?.status === 422 && e?.code === "content_policy_violation" ? t("content_rejected") : null;
      lastSaveError.current = modMsg || e.message || "Salvarea a eșuat";
      setErr(modMsg || e.message); setShowCode(false); setShowMeta(true);
    }
    finally { setBusy(false); }
  }

  // SECURITY: nu mai stergem direct la apasare - deschidem fluxul in 2 pasi (avertisment +
  // autentificare cu parola de securitate a proiectului). Vezi DeleteProjectFlow.tsx si
  // backend/server.py (DELETE /games/{id} face acum soft-delete + toate verificarile).
  function onDeleted() {
    setShowDeleteFlow(false);
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/studio");
  }

  // Sync three.js scene with our state on every scene / selection change
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;

    Object.keys(meshMap.current).forEach(id => {
      if (!scene.objects.find(o => o.id === id)) {
        const old = meshMap.current[id];
        s.remove(old);
        old.geometry.dispose();
        (old.material as THREE.Material).dispose();
        delete meshMap.current[id];
      }
    });

    scene.objects.forEach(o => {
      let m = meshMap.current[o.id];
      // model din Shop a carui geometrie tocmai s-a incarcat: inlocuim cutia rosie cu modelul real
      if (m && o.type === MODEL_TYPE && !m.userData.modelReady && hasModelAsset(o.assetId)) {
        s.remove(m); m.geometry.dispose(); (m.material as THREE.Material).dispose();
        delete meshMap.current[o.id];
        m = undefined as any;
      }
      if (!m) {        m = buildMesh(o);
        m.userData.objId = o.id;
        meshMap.current[o.id] = m;
        s.add(m);
      } else {
        applyTransform(m, o);
        if (!(o.type === MODEL_TYPE && !m.userData.modelReady)) {
          (m.material as THREE.MeshStandardMaterial).color.set(o.type === "spawn" ? spawnMarkerColor(o) : o.color);
        }
      }
      const modelPending = o.type === MODEL_TYPE && !m.userData.modelReady;
      m.visible = o.visible !== false || true; // in Studio TOATE obiectele raman vizibile (semi-transparent daca visible=false), ca sa poata fi editate
      const isHidden = o.visible === false;
      const mat = m.material as THREE.MeshStandardMaterial;
      if (isHidden) { mat.transparent = true; mat.opacity = 0.3; }
      else if (modelPending) { mat.transparent = true; mat.opacity = 0.35; }
      else if (o.type === MODEL_TYPE) { mat.transparent = false; mat.opacity = 1; }
      else applyObjectMaterial(mat, o); // Material + Transparency din Properties (spawn ramane 0.55)
    });
    if (groundRef.current) (groundRef.current.material as THREE.MeshStandardMaterial).color = new THREE.Color(scene.ground);

    selBoxes.current.forEach(b => { s.remove(b); b.geometry.dispose(); });
    selBoxes.current = [];
    selIds.forEach(id => {
      const m = meshMap.current[id];
      if (!m) return;
      const box = new THREE.BoxHelper(m, 0xCCFF00);
      s.add(box);
      selBoxes.current.push(box);
    });
    // BASEPLATE: acelasi tip de contur galben ca la orice obiect selectat, dar in jurul
    // mesh-ului de ground - confirma vizual ca Baseplate-ul e selectat ca un obiect real.
    if (baseplateSelected && groundRef.current) {
      const gbox = new THREE.BoxHelper(groundRef.current, 0xCCFF00);
      s.add(gbox);
      selBoxes.current.push(gbox);
    }
  }, [scene, selIds, baseplateSelected, glReady, modelsVersion]);

  // BASEPLATE: reconstruieste geometria reala a gridului de cate ori Width/Depth se schimba -
  // nu e un fundal static, grila chiar se extinde/micsoreaza (vezi buildGroundGeometry).
  useEffect(() => {
    const g = groundRef.current;
    if (!g || !glReady) return;
    g.geometry.dispose();
    g.geometry = buildGroundGeometry(groundWidthOf(scene), groundDepthOf(scene));
  }, [scene.groundWidth, scene.groundDepth, glReady]);

  // TERRAIN: mesh-ul din viewport urmareste scene.terrain (creare / stergere / Undo / pensula); apa = plan translucid.
  useEffect(() => {
    const s = sceneRef.current;
    if (!s || !glReady) return;
    const t = isValidTerrain(scene.terrain) ? scene.terrain : null;
    const cur = terrainMeshRef.current;
    if (!t) {
      if (cur) { s.remove(cur); cur.geometry.dispose(); terrainMeshRef.current = null; }
    } else if (!cur || cur.userData.res !== t.res || cur.userData.size !== t.size) {
      if (cur) { s.remove(cur); cur.geometry.dispose(); }
      const m = buildTerrainMesh(t);
      s.add(m);
      terrainMeshRef.current = m;
    } else if (!terrainDraft.current) {
      updateTerrainMesh(cur, t); // Undo/Redo sau commit de pensula
    }
    if (groundRef.current) groundRef.current.visible = !t; // sub terrain, baseplate-ul wireframe ar incurca
    const w = waterMeshRef.current;
    if (w) { s.remove(w); w.geometry.dispose(); waterMeshRef.current = null; }
    if (t && t.water !== undefined) {
      const nw = buildWaterMesh(t);
      s.add(nw);
      waterMeshRef.current = nw;
    }
  }, [scene.terrain, glReady]);

  // LIGHTING: ambient / soare / ceata din scene.lighting. Fara lighting ramane aspectul vechi din Studio (0.5 / 1.1 / (5,8,4)).
  useEffect(() => {
    const L = studioLights.current, s = sceneRef.current;
    if (!L || !s || !glReady) return;
    const l = scene.lighting;
    if (!l) {
      L.ambient.intensity = 0.5; L.ambient.color.set("#ffffff");
      L.dir.intensity = 1.1; L.dir.color.set("#ffffff"); L.dir.position.set(5, 8, 4);
      s.fog = null;
      return;
    }
    const r = resolveLighting(l, scene.sky);
    L.ambient.intensity = r.ambient; L.ambient.color.set(r.ambientColor);
    L.dir.intensity = r.sun; L.dir.color.set(r.sunColor); L.dir.position.set(r.sunPos[0], r.sunPos[1], r.sunPos[2]);
    s.fog = r.fog ? new THREE.Fog(new THREE.Color(r.fog.color), r.fog.near, r.fog.far) : null;
  }, [scene.lighting, scene.sky, glReady]);

  // culoarea cerului (clear color) urmareste scene.sky, live
  useEffect(() => {
    if (glReady && studioRenderer.current) studioRenderer.current.setClearColor(new THREE.Color(scene.sky), 1);
  }, [scene.sky, glReady]);

  // Aplica rotatia camerei (pozitie + lookAt derivat din yaw/pitch) catre obiectul three.js real.
  function updateCameraPosition() {
    const cam = cameraRef.current;
    if (!cam) return;
    cam.position.copy(cameraPos.current);
    const lookTarget = cameraPos.current.clone().add(forwardVector());
    cam.lookAt(lookTarget);
  }

  // Deplaseaza camera in functie de butoanele/tastele tinute apasate, in directia in care
  // priveste (nu muta obiectele) - apelata in fiecare frame din bucla de render de mai jos.
  function applyMovement(dt: number) {
    if (activeMoves.current.size === 0) return;
    const fwd = forwardVector();
    const right = rightVector();
    const step = MOVE_SPEED * dt;
    const moves = activeMoves.current;
    if (moves.has("forward")) cameraPos.current.addScaledVector(fwd, step);
    if (moves.has("back")) cameraPos.current.addScaledVector(fwd, -step);
    if (moves.has("right")) cameraPos.current.addScaledVector(right, step);
    if (moves.has("left")) cameraPos.current.addScaledVector(right, -step);
    if (moves.has("up")) cameraPos.current.y += step;
    if (moves.has("down")) cameraPos.current.y -= step;
    updateCameraPosition();
  }

  function focusSel() {
    const o = scene.objects.find(x => x.id === selIds[selIds.length - 1]);
    if (!o) return;
    lookAtPoint(new THREE.Vector3(o.x, o.y + 0.5 * o.scale * (o.sy ?? 1), o.z));
  }

  function resetView() {
    cameraPos.current.set(0, 6, 10);
    lookAtPoint(new THREE.Vector3(0, 0, 0));
  }

  // Zoom cu rotita mouse-ului (web). Pe web, ref-ul unui View este elementul DOM.
  const viewportRef = useRef<View>(null);
  useEffect(() => {
    if (Platform.OS !== "web" || !glReady) return;
    const el = viewportRef.current as unknown as HTMLElement | null;
    if (!el?.addEventListener) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      cameraPos.current.addScaledVector(forwardVector(), wheelDolly(e.deltaY));
      updateCameraPosition();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [glReady]);

  // ---------- Gizmo Move / Rotate / Scale (unul sau mai multe obiecte neblocate) ----------
  const [gizmoMode, setGizmoMode] = useState<GizmoMode>("move");
  const [snapLevel, setSnapLevel] = useState(DEFAULT_SNAP);
  const gizmoRef = useRef<Gizmo | null>(null);
  const [pivotMode, setPivotMode] = useState<PivotMode>("center");
  const gizmoTarget = useRef<{ mode: GizmoMode; obj: SceneObj | null; group: SceneObj[]; roots: SceneObj[]; pivotMode: PivotMode }>({ mode: "move", obj: null, group: [], roots: [], pivotMode: "center" });
  const gizmoDrag = useRef<{ group: SceneObj[]; obj: SceneObj; mode: GizmoMode; handle: HandleInfo; pivot: THREE.Vector3; start: number; hit: THREE.Vector3 | null; y: number } | null>(null);

  function rayAt(px: number, py: number): THREE.Raycaster | null {
    const cam = cameraRef.current;
    if (!cam) return null;
    const { w, h } = canvasSize.current;
    const rc = new THREE.Raycaster();
    cam.updateMatrixWorld();
    rc.setFromCamera(new THREE.Vector2((px / w) * 2 - 1, -(py / h) * 2 + 1), cam);
    return rc;
  }

  function handleAt(px: number, py: number) {
    const g = gizmoRef.current, rc = rayAt(px, py);
    const handle = g && rc ? pickHandle(g, gizmoTarget.current.mode, rc) : null;
    return handle && rc ? { handle, rc } : null;
  }

  function beginGizmoDrag(px: number, py: number) {
    const { obj, mode, group } = gizmoTarget.current;
    const found = handleAt(px, py);
    if (!obj || !found || !gizmoRef.current) return;
    const { handle, rc } = found;
    const pivot = gizmoRef.current.root.position.clone();
    let start: number | null = 0;
    let hit: THREE.Vector3 | null = null;
    if (handle.kind === "ring") start = planeAngle(pivot, axisVector(handle.axis!), rc.ray);
    else if (handle.kind === "axis") {
      const dir = axisVector(handle.axis!);
      if (mode === "scale") dir.applyQuaternion(gizmoRef.current.root.quaternion);
      start = closestParamOnAxis(pivot, dir, rc.ray);
    } else if (mode === "move") hit = planeHit(pivot, new THREE.Vector3(0, 1, 0), rc.ray);
    if (start === null) return;
    gizmoDrag.current = { group, obj, mode, handle, pivot, start, hit, y: py };
    sceneHistory.begin(); // tot gestul = un singur pas de Undo
  }

  function moveGizmoDrag(px: number, py: number) {
    const d = gizmoDrag.current, rc = rayAt(px, py);
    if (!d || !rc) return;
    const { obj, mode, handle, pivot } = d;
    const step = snapStep(snapLevel, mode);
    let patch: Partial<SceneObj> | null = null;
    const move = (delta: { x?: number; y?: number; z?: number }) =>
      setScene(s => ({ ...s, objects: moveMany(s.objects, d.group, delta, step) }));
    const apply = (patches: Map<string, Partial<SceneObj>>) =>
      setScene(s => ({ ...s, objects: s.objects.map(o => (patches.has(o.id) ? { ...o, ...patches.get(o.id) } : o)) }));
    if (handle.kind === "ring") {
      const angle = planeAngle(pivot, axisVector(handle.axis!), rc.ray);
      if (angle !== null) {
        const deg = snapTo((wrapPi(angle - d.start) * 180) / Math.PI, step);
        const r = Math.PI / 180;
        const delta = new THREE.Quaternion().setFromAxisAngle(axisVector(handle.axis!), deg * r);
        apply(rotateGroup(d.group, pivot, handle.axis!, deg, k => {
          const cur = { rx: k.rx ?? 0, ry: k.ry ?? 0, rz: k.rz ?? 0 };
          const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(cur.rx * r, cur.ry * r, cur.rz * r, "XYZ")).premultiply(delta);
          return eulerNear(q, cur);
        }));
      }
    } else if (handle.kind === "axis") {
      const dir = axisVector(handle.axis!);
      if (mode === "scale") dir.applyQuaternion(gizmoRef.current!.root.quaternion);
      const t = closestParamOnAxis(pivot, dir, rc.ray);
      if (t !== null) {
        if (mode === "move") move({ [handle.axis!]: t - d.start });
        else if (Math.abs(d.start) > 0.01) patch = scalePatch(obj, handle.axis!, t / d.start, step);
      }
    } else if (mode === "scale") {
      const factor = 1 + (d.y - py) / 150;
      if (d.group.length > 1) apply(scaleGroup(d.group, pivot, factor, step));
      else patch = scalePatch(obj, null, factor, step);
    } else if (d.hit) {
      const hit = planeHit(pivot, new THREE.Vector3(0, 1, 0), rc.ray);
      if (hit) move({ x: hit.x - d.hit.x, z: hit.z - d.hit.z });
    }
    if (patch) setScene(s => ({ ...s, objects: s.objects.map(o => (o.id === obj.id ? { ...o, ...patch } : o)) }));
  }

  function endGizmoDrag() {
    if (!gizmoDrag.current) return;
    gizmoDrag.current = null;
    sceneHistory.end();
  }

  const onContextCreate = async (gl: any) => {
    const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
    const renderer = new Renderer({ gl });
    renderer.setSize(w, h, Platform.OS !== "web"); // pe web, dimensiunea CSS ramane a layout-ului
    renderer.setClearColor(new THREE.Color(scene.sky), 1);
    const s = new THREE.Scene();
    sceneRef.current = s;
    const camera = new THREE.PerspectiveCamera(60, w / h, 0.1, 500);
    cameraRef.current = camera;
    resetView();
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
    s.add(ambientLight);
    const dir = new THREE.DirectionalLight(0xffffff, 1.1);
    dir.position.set(5, 8, 4);
    s.add(dir);
    studioLights.current = { ambient: ambientLight, dir };
    terrainMeshRef.current = null; // scena three.js e noua: mesh-urile vechi nu mai exista
    waterMeshRef.current = null;
    studioRenderer.current = renderer;
    // BASEPLATE: dimensiunea reala vine din scena (groundWidth/groundDepth), nu mai e fixa.
    const ground = new THREE.Mesh(
      buildGroundGeometry(groundWidthOf(scene), groundDepthOf(scene)),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(scene.ground), wireframe: true })
    );
    ground.rotation.x = -Math.PI / 2;
    s.add(ground);
    groundRef.current = ground;
    Object.keys(meshMap.current).forEach(k => delete meshMap.current[k]);
    selBoxes.current = [];

    let bufW = w, bufH = h;
    const gizmo = createGizmo();
    s.add(gizmo.root);
    gizmoRef.current = gizmo;
    lastFrameTime.current = 0;
    const render = () => {
      if (!alive.current) return;
      rafId.current = requestAnimationFrame(render);
      const now = (typeof performance !== "undefined" ? performance.now() : Date.now());
      const dt = lastFrameTime.current ? Math.min((now - lastFrameTime.current) / 1000, 0.1) : 0;
      lastFrameTime.current = now;
      applyMovement(dt);
      // Fereastra redimensionata (web / rotire): actualizam viewport-ul si proportia camerei.
      const nw = gl.drawingBufferWidth, nh = gl.drawingBufferHeight;
      if (nw > 0 && nh > 0 && (nw !== bufW || nh !== bufH)) {
        bufW = nw; bufH = nh;
        renderer.setSize(nw, nh, Platform.OS !== "web");
        camera.aspect = nw / nh;
        camera.updateProjectionMatrix();
      }
      const target = gizmoTarget.current;
      const c = target.obj ? pivotOf(target.roots, target.obj, target.pivotMode) : null;
      updateGizmo(gizmo, target.mode, c ? new THREE.Vector3(c.x, c.y, c.z) : null,
        (target.obj && meshMap.current[target.obj.id]?.quaternion) || gizmo.root.quaternion, camera, target.roots.length > 1);
      // la scalarea de grup axele raman cele ale lumii
      if (target.mode === "scale" && target.roots.length > 1) { gizmo.root.quaternion.identity(); gizmo.root.updateMatrixWorld(true); }
      renderer.render(s, camera);
      gl.endFrameEXP?.();
    };
    render();
    setGlReady(true);
  };

  // Proiecteaza pozitia 3D a unui obiect pe coordonate de ecran (px) - folosit de Box Select
  function projectToScreen(o: SceneObj): { x: number; y: number } | null {
    const cam = cameraRef.current;
    if (!cam) return null;
    const { w, h } = canvasSize.current;
    const v = new THREE.Vector3(o.x, o.y + 0.5 * o.scale * (o.sy ?? 1), o.z);
    v.project(cam);
    if (v.z > 1) return null; // in spatele camerei
    return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h };
  }

  function pickAt(px: number, py: number) {
    if (handleAt(px, py)) return; // click pe gizmo: pastram selectia
    const cam = cameraRef.current;
    if (!cam) return;
    const { w, h } = canvasSize.current;
    const ndc = new THREE.Vector2((px / w) * 2 - 1, -(py / h) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, cam);
    // obiectele blocate (locked) nu se pot selecta din viewport, doar din Explorer
    const lockedIds = new Set(scene.objects.filter(o => o.locked).map(o => o.id));
    const hits = ray.intersectObjects(Object.values(meshMap.current), false).filter(h => !lockedIds.has(h.object.userData.objId as string));
    if (hits.length > 0) {
      setBaseplateSelected(false);
      setSelIds(pickSelection(scene, hits[0].object.userData.objId as string, selIds));
      return;
    }
    // BASEPLATE: daca n-am lovit niciun obiect, incercam Baseplate-ul insusi - devine
    // selectabil exact ca un obiect real al scenei, cu propriul panou (vezi randarea de mai jos).
    if (groundRef.current) {
      const gHits = ray.intersectObject(groundRef.current, false);
      if (gHits.length > 0) {
        setSelIds([]);
        setBaseplateSelected(true);
        return;
      }
    }
    setSelIds([]);
    setBaseplateSelected(false);
  }

  // Apasare lunga (fara miscare) pe un obiect = meniul lui. Pornita din gestul de pan (care vede atingerea de la inceput).
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHold = () => { if (holdTimer.current) clearTimeout(holdTimer.current); holdTimer.current = null; };
  useEffect(() => cancelHold, []);
  function openViewMenu(px: number, py: number) {
    const cam = cameraRef.current;
    if (!cam || gizmoDrag.current) return;
    const { w, h } = canvasSize.current;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((px / w) * 2 - 1, -(py / h) * 2 + 1), cam);
    const locked = new Set(scene.objects.filter(o => o.locked).map(o => o.id));
    const hit = ray.intersectObjects(Object.values(meshMap.current), false).find(x => !locked.has(x.object.userData.objId as string));
    if (!hit) return;
    const id = hit.object.userData.objId as string;
    setBaseplateSelected(false);
    if (!selIds.includes(id)) setSelIds(pickSelection(scene, id, []));
    setViewMenu(true);
  }

  // --- TERRAIN: pensula. Un gest = un pas de Undo (lucram pe o copie si facem commit la final) ---
  const brushActive = showTerrain && brush.on && isValidTerrain(scene.terrain);
  function brushDab(px: number, py: number, repeat = 1) {
    const base = scene.terrain, cam = cameraRef.current, mesh = terrainMeshRef.current;
    if (!base || !cam || !mesh) return;
    const { w, h } = canvasSize.current;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((px / w) * 2 - 1, -(py / h) * 2 + 1), cam);
    const hit = ray.intersectObject(mesh, false)[0];
    if (!hit) return;
    if (!terrainDraft.current) terrainDraft.current = { t: cloneTerrain(base), flatY: heightAt(base, hit.point.x, hit.point.z) };
    const d = terrainDraft.current;
    let changed = false;
    for (let n = 0; n < repeat; n++) {
      changed = applyBrush(d.t, brush.tool, hit.point.x, hit.point.z, brush.radius, brush.strength, { material: brush.material, flattenY: d.flatY }) || changed;
    }
    if (changed) updateTerrainMesh(mesh, d.t);
  }
  function brushCommit() {
    const d = terrainDraft.current;
    terrainDraft.current = null;
    if (d) setScene(s => ({ ...s, terrain: roundTerrain(d.t) }));
  }

  const onTapStateChange = (e: any) => {
    if (brushActive) {
      if (e.nativeEvent.state === State.ACTIVE) { brushDab(e.nativeEvent.x, e.nativeEvent.y, 4); brushCommit(); }
      return;
    }
    if (selectMode) return; // in Box Select tap-ul nu selecteaza individual, doar dreptunghiul conteaza
    if (e.nativeEvent.state === State.ACTIVE) pickAt(e.nativeEvent.x, e.nativeEvent.y);
  };

  // --- Box Select: tragi un deget, se deseneaza un dreptunghi, la final selectam ce cade in el ---
  const [selectMode, setSelectMode] = useState(false);
  const movable = selectMode || brushActive ? [] : scene.objects.filter(o => selIds.includes(o.id) && !o.locked);
  const selected = movable.find(o => o.id === selIds[0]) ?? movable[0]; // primul selectat = obiectul principal
  gizmoTarget.current = { mode: gizmoMode, obj: selected ?? null, group: withDescendants(scene.objects, movable), roots: movable, pivotMode };
  const [boxRect, setBoxRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const boxStart = useRef<{ x: number; y: number } | null>(null);

  const onBoxPanEvent = (e: any) => {
    if (!selectMode) return;
    const { x, y, state } = e.nativeEvent;
    if (state === State.BEGAN) { boxStart.current = { x, y }; setBoxRect({ x0: x, y0: y, x1: x, y1: y }); return; }
    if (!boxStart.current) return;
    setBoxRect({ x0: boxStart.current.x, y0: boxStart.current.y, x1: x, y1: y });
  };
  const onBoxPanStateChange = (e: any) => {
    if (!selectMode) return;
    if (e.nativeEvent.oldState === State.ACTIVE && boxStart.current) {
      const r = boxRect;
      if (r) {
        const minX = Math.min(r.x0, r.x1), maxX = Math.max(r.x0, r.x1);
        const minY = Math.min(r.y0, r.y1), maxY = Math.max(r.y0, r.y1);
        const inside = scene.objects.filter(o => {
          if (o.locked) return false;
          const p = projectToScreen(o);
          return p && p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
        });
        setBaseplateSelected(false);
        setSelIds(inside.map(o => o.id));
      }
      boxStart.current = null;
      setBoxRect(null);
    }
  };

  // --- Rotire cameră prin swipe (dezactivat cat timp Box Select e activ) - acum ajustează
  // direct yaw/pitch ale camerei libere, nu un unghi de orbit în jurul unei ținte ---
  const holdRef = useRef(openViewMenu);
  holdRef.current = openViewMenu; // timer-ul citeste selectia curenta
  const onPanGestureEvent = (e: any) => {
    if (brushActive) { brushDab(e.nativeEvent.x, e.nativeEvent.y); return; }
    if (gizmoDrag.current) { moveGizmoDrag(e.nativeEvent.x, e.nativeEvent.y); return; }
    if (selectMode) { onBoxPanEvent(e); return; }
    const { translationX, translationY } = e.nativeEvent;
    yaw.current = lastYaw.current - translationX * ROTATE_SPEED;
    pitch.current = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, lastPitch.current - translationY * ROTATE_SPEED));
    updateCameraPosition();
  };
  const onPanHandlerStateChange = (e: any) => {
    if (brushActive) {
      const st = e.nativeEvent.state;
      if (st === State.END || st === State.CANCELLED || st === State.FAILED) brushCommit();
      return;
    }
    if (selectMode) { onBoxPanStateChange(e); return; }
    const state = e.nativeEvent.state;
    if (state === State.BEGAN) {
      beginGizmoDrag(e.nativeEvent.x, e.nativeEvent.y);
      cancelHold();
      const { x, y } = e.nativeEvent;
      holdTimer.current = setTimeout(() => holdRef.current(x, y), 500);
    } else cancelHold(); // miscare, ridicare sau al doilea deget
    if (gizmoDrag.current) {
      if (state === State.END || state === State.CANCELLED || state === State.FAILED) endGizmoDrag();
      return;
    }
    if (e.nativeEvent.oldState === State.ACTIVE) {
      lastYaw.current = yaw.current;
      lastPitch.current = pitch.current;
    }
  };

  // --- Pinch: acum deplaseaza camera inainte/inapoi pe directia privirii (dolly), nu mai
  // schimba o "distanta de orbit" care nu mai exista in modelul de camera libera ---
  const onPinchGestureEvent = (e: any) => {
    const scaleFactor = e.nativeEvent.scale;
    const delta = (scaleFactor - 1) * DOLLY_SPEED;
    cameraPos.current.copy(pinchStartPos.current).addScaledVector(forwardVector(), delta);
    updateCameraPosition();
  };
  const onPinchHandlerStateChange = (e: any) => {
    if (e.nativeEvent.state === State.BEGAN) {
      pinchStartPos.current.copy(cameraPos.current);
    }
  };

  // --- Butoane de mișcare (D-pad + Up/Down): apasă și ții - mișcarea continuă e aplicată
  // în bucla de render (applyMovement), nu aici - acestea doar pornesc/opresc direcția ---
  function startMove(k: MoveKey) { activeMoves.current.add(k); }
  function stopMove(k: MoveKey) { activeMoves.current.delete(k); }

  const singleSel = selIds.length === 1 ? scene.objects.find(o => o.id === selIds[0]) : undefined;

  // PLAYTEST: ruleaza jocul real pe un SNAPSHOT (copie profunda) al scenei si scripturilor din editor, inclusiv ce nu e salvat.
  // Proiectul editabil ramane neatins; la Stop te intorci aici exact cum erai.
  function startTest(fromSelected: boolean) {
    if (!editingId) return;
    putDraft(createDraft({
      gameId: editingId, scene, files: project.files, options: testOpts,
      startAt: fromSelected && singleSel ? startPointFromObject(singleSel) : undefined,
    }));
    setShowTest(false);
    router.push({ pathname: "/studio/playtest/[id]", params: { id: editingId } } as any);
  }

  // Play ruleaza versiunea SALVATA; "from: studio" face ca iesirea din joc sa revina in editor.
  function openPlay() {
    router.push({ pathname: "/play/[id]", params: { id: String(editingId), from: "studio" } } as any);
  }
  function playSaved() {
    if (!needsDraft()) { openPlay(); return; }
    showDialog("Modificări nesalvate", "Play rulează ultima versiune salvată. Pentru scena și scripturile nesalvate folosește Test.", [
      { text: "Anulează", style: "cancel" },
      { text: "Versiunea salvată", onPress: openPlay },
      { text: "Testează", onPress: () => setShowTest(true) },
    ]);
  }

  // ---------- Versiuni, Publish, Save As ----------
  const hasUnsavedChanges = () =>
    projectDirty.current || assetsDirty.current || (savedSceneJson.current !== "" && JSON.stringify(scene) !== savedSceneJson.current);

  async function saveForVersion(): Promise<boolean> {
    await save();
    return lastSaveOk.current;
  }

  // dupa Restore: editorul primeste scena + codul versiunii (nu e un pas de Undo; starea veche e in istoric ca "Before restore")
  function applyRestored(r: RestoredState) {
    const sc: Scene = r.scene && r.scene.objects ? r.scene : { objects: [], sky: "#0F1012", ground: "#1A1D21" };
    sceneHistory.reset(sc);
    setProject({ files: r.files, folders: r.folders });
    projectRev.current = r.rev;
    if (typeof r.scene_rev === "number") sceneRev.current = r.scene_rev;
    projectDirty.current = false;
    savedSceneJson.current = JSON.stringify(sc);
    setGroundWidthText(String(groundWidthOf(sc)));
    setGroundDepthText(String(groundDepthOf(sc)));
    setSelIds([]);
    if (editingId) { clearDraft(editingId); loadSceneModels(editingId, sc); }
  }

  // Publish / Update / Unpublish = ACELASI save ca la butonul Save (aceleasi verificari pe server), cu is_public setat.
  // La publicare se face si un snapshot "Published" in istoric. Intoarce null la succes, altfel mesajul de eroare.
  async function runPublish(makePublic: boolean): Promise<string | null> {
    await save({ isPublic: makePublic });
    if (!lastSaveOk.current) return lastSaveError.current || "Salvarea a eșuat. Verifică numele jocului și setările (vezi fereastra de setări).";
    const gid = createdId.current || editingId;
    if (makePublic && gid) {
      try { await api(`/sandbox/games/${gid}/versions`, { method: "POST", body: JSON.stringify({ kind: "publish", label: `Published ${new Date().toLocaleDateString()}` }) }); }
      catch { /* publicarea a reusit; doar snapshot-ul din istoric nu s-a creat */ }
    }
    return null;
  }

  function startSaveAs() {
    stashCopy({
      title: copyTitle(title), description, category, subgenre, ageCategory, scene, files: project.files, folders: project.folders,
      assetIds, maxPlayers: maxPlayersText,
    });
    setShowPublish(false);
    // ciorna proiectului original ramane pe dispozitiv; editorul e inlocuit de copie (nu raman doua editoare 3D deschise)
    flushDraft();
    router.replace("/studio/create" as any);
  }

  const publishInput: PublishInput = {
    title, description, thumbnail, ageCategory, scene: scene as any,
    files: project.files.map(f => ({ path: f.path, source: f.source, target: f.target })),
  };
  const hasSpawnPoint = scene.objects.some(o => o.type === SPAWN_TYPE && spawnKindOf(o) === "spawn");
  const hasCheckpoint = scene.objects.some(o => o.type === SPAWN_TYPE && spawnKindOf(o) === "checkpoint");
  const selectedCharacter = myModels.find(m => m.model_id === playerCharacterId);

  if (loading) return <SafeAreaView style={styles.center}><ActivityIndicator color={colors.brand} /></SafeAreaView>;

  return (
    <SafeAreaView style={styles.root} edges={["top"]}>
      <View style={styles.header}>
        <Pressable onPress={leave} testID="editor-back"><MaterialCommunityIcons name="chevron-left" size={26} color={colors.onSurface} /></Pressable>
        <Text style={styles.title} numberOfLines={1}>{saved ? "Salvat ✓" : (title || t("create_game"))}</Text>
        <Pressable onPress={sceneHistory.undo} disabled={!sceneHistory.canUndo} hitSlop={8} testID="editor-undo" style={{ opacity: sceneHistory.canUndo ? 1 : 0.35 }}>
          <MaterialCommunityIcons name="undo" size={22} color={colors.onSurface} />
        </Pressable>
        <Pressable onPress={sceneHistory.redo} disabled={!sceneHistory.canRedo} hitSlop={8} testID="editor-redo" style={{ opacity: sceneHistory.canRedo ? 1 : 0.35 }}>
          <MaterialCommunityIcons name="redo" size={22} color={colors.onSurface} />
        </Pressable>
        <Pressable onPress={() => setShowMeta(true)} testID="editor-meta"><MaterialCommunityIcons name="cog" size={22} color={colors.onSurface} /></Pressable>
      </View>

      <View style={{ flex: 1, flexDirection: wide ? "row" : "column" }}>
      <View style={styles.canvas}>
          <>
            <PinchGestureHandler onGestureEvent={onPinchGestureEvent} onHandlerStateChange={onPinchHandlerStateChange} enabled={!selectMode}>
              <PanGestureHandler onGestureEvent={onPanGestureEvent} onHandlerStateChange={onPanHandlerStateChange} minPointers={1} maxPointers={1}>
                <TapGestureHandler maxDist={10} maxDurationMs={450} onHandlerStateChange={onTapStateChange}>
                  <View
                    ref={viewportRef}
                    style={StyleSheet.absoluteFillObject}
                    onLayout={e => { canvasSize.current = { w: e.nativeEvent.layout.width || 1, h: e.nativeEvent.layout.height || 1 }; }}
                  >
                    <GLView style={StyleSheet.absoluteFillObject} onContextCreate={onContextCreate} />
                    {boxRect ? (
                      <View
                        pointerEvents="none"
                        style={[
                          styles.boxSelectRect,
                          {
                            left: Math.min(boxRect.x0, boxRect.x1),
                            top: Math.min(boxRect.y0, boxRect.y1),
                            width: Math.abs(boxRect.x1 - boxRect.x0),
                            height: Math.abs(boxRect.y1 - boxRect.y0),
                          },
                        ]}
                      />
                    ) : null}
                    <View style={styles.hintPill} pointerEvents="none">
                      <MaterialCommunityIcons name="gesture-swipe" size={14} color={colors.onSurface3} />
                      <Text style={styles.hintText}>{selectMode ? "Drag to box-select objects" : "Swipe to look · Tap to select · Hold for menu · Pinch to move"}</Text>
                    </View>
                  </View>
                </TapGestureHandler>
              </PanGestureHandler>
            </PinchGestureHandler>
            <Modal visible={viewMenu} transparent animationType="fade" onRequestClose={() => setViewMenu(false)}>
              <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" }} onPress={() => setViewMenu(false)}>
                <View style={{ backgroundColor: colors.surface2, padding: 12, paddingBottom: 28, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg }}>
                  {([
                    ["duplicate", "Duplicate", "content-copy", duplicateSel],
                    ["copy", "Copy", "clipboard-outline", copySel],
                    ["focus", "Focus", "crosshairs-gps", focusSel],
                    ["lock", "Lock", "lock-outline", () => { updateSel({ locked: true }); setSelIds([]); }],
                    ["delete", "Delete", "trash-can-outline", removeSel],
                  ] as const).map(([id, label, icon, run]) => (
                    <Pressable key={id} testID={`viewport-menu-${id}`} onPress={() => { setViewMenu(false); run(); }}
                      style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingHorizontal: 8 }}>
                      <MaterialCommunityIcons name={icon} size={20} color={id === "delete" ? colors.error : colors.onSurface} />
                      <Text style={{ color: id === "delete" ? colors.error : colors.onSurface, fontSize: 15, fontWeight: "700" }}>{label}</Text>
                    </Pressable>
                  ))}
                </View>
              </Pressable>
            </Modal>
            {selected ? (
              <View style={{ position: "absolute", top: 8, alignSelf: "center", flexDirection: "row", gap: 6 }}>
                {(["move", "rotate", "scale"] as GizmoMode[]).map(m => (
                  <Pressable key={m} testID={`gizmo-${m}`} accessibilityLabel={m} onPress={() => setGizmoMode(m)}
                    style={{ padding: 10, borderRadius: radius.md, backgroundColor: gizmoTarget.current.mode === m ? colors.brand : colors.surface2 }}>
                    <MaterialCommunityIcons name={m === "move" ? "cursor-move" : m === "rotate" ? "rotate-3d-variant" : "arrow-expand-all"} size={20} color={gizmoTarget.current.mode === m ? colors.onBrand : colors.onSurface} />
                  </Pressable>
                ))}
                {movable.length > 1 ? (
                  <Pressable testID="gizmo-pivot" accessibilityLabel="pivot" onPress={() => setPivotMode(v => (v === "center" ? "first" : "center"))}
                    style={{ flexDirection: "row", alignItems: "center", gap: 4, padding: 10, borderRadius: radius.md, backgroundColor: colors.surface2 }}>
                    <MaterialCommunityIcons name="target" size={20} color={colors.onSurface} />
                    <Text style={{ fontSize: 12, color: colors.onSurface }}>{pivotMode === "center" ? "centru" : "primul"}</Text>
                  </Pressable>
                ) : null}
                <Pressable testID="gizmo-snap" accessibilityLabel="snap" onPress={() => setSnapLevel(nextSnap)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 4, padding: 10, borderRadius: radius.md, backgroundColor: snapLevel ? colors.brand : colors.surface2 }}>
                  <MaterialCommunityIcons name="magnet" size={20} color={snapLevel ? colors.onBrand : colors.onSurface} />
                  <Text style={{ fontSize: 12, color: snapLevel ? colors.onBrand : colors.onSurface }}>
                    {snapLevel ? `${snapStep(snapLevel, gizmoTarget.current.mode)}${gizmoTarget.current.mode === "rotate" ? "°" : ""}` : "off"}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {/* D-pad: deplasare pe planul orizontal, în direcția în care privește camera */}
            <View style={styles.dpad} pointerEvents="box-none">
              <Pressable
                testID="editor-move-forward"
                onPressIn={() => startMove("forward")}
                onPressOut={() => stopMove("forward")}
                style={[styles.dpadBtn, { top: 0, left: 46 }]}
              >
                <MaterialCommunityIcons name="chevron-up" size={26} color={colors.onSurface} />
              </Pressable>
              <Pressable
                testID="editor-move-left"
                onPressIn={() => startMove("left")}
                onPressOut={() => stopMove("left")}
                style={[styles.dpadBtn, { top: 46, left: 0 }]}
              >
                <MaterialCommunityIcons name="chevron-left" size={26} color={colors.onSurface} />
              </Pressable>
              <Pressable
                testID="editor-move-right"
                onPressIn={() => startMove("right")}
                onPressOut={() => stopMove("right")}
                style={[styles.dpadBtn, { top: 46, left: 92 }]}
              >
                <MaterialCommunityIcons name="chevron-right" size={26} color={colors.onSurface} />
              </Pressable>
              <Pressable
                testID="editor-move-back"
                onPressIn={() => startMove("back")}
                onPressOut={() => stopMove("back")}
                style={[styles.dpadBtn, { top: 92, left: 46 }]}
              >
                <MaterialCommunityIcons name="chevron-down" size={26} color={colors.onSurface} />
              </Pressable>
            </View>

            {/* Up / Down: deplasare pe verticală (axa lumii, nu direcția privirii) */}
            <View style={styles.vpad} pointerEvents="box-none">
              <Pressable
                testID="editor-move-up"
                onPressIn={() => startMove("up")}
                onPressOut={() => stopMove("up")}
                style={[styles.dpadBtn, { top: 0 }]}
              >
                <MaterialCommunityIcons name="chevron-up" size={22} color={colors.onSurface} />
                <Text style={styles.vpadLabel}>UP</Text>
              </Pressable>
              <Pressable
                testID="editor-move-down"
                onPressIn={() => startMove("down")}
                onPressOut={() => stopMove("down")}
                style={[styles.dpadBtn, { top: 92 }]}
              >
                <MaterialCommunityIcons name="chevron-down" size={22} color={colors.onSurface} />
                <Text style={styles.vpadLabel}>DOWN</Text>
              </Pressable>
            </View>
            <Pressable testID="editor-select-mode" onPress={() => { setSelectMode(v => !v); setSelIds([]); setBaseplateSelected(false); }} style={[styles.viewBtn, { right: 54 }, selectMode && { borderColor: colors.brand, borderWidth: 1 }]}>
              <MaterialCommunityIcons name="selection-drag" size={20} color={selectMode ? colors.brand : colors.onSurface} />
            </Pressable>
            <Pressable testID="editor-reset-view" onPress={resetView} style={styles.viewBtn}>
              <MaterialCommunityIcons name="home-outline" size={20} color={colors.onSurface} />
            </Pressable>
          </>
      </View>

      {wide && (showTerrain || showLighting || showExplorer) ? (
        <ResizeHandle vertical height={sideW} color={colors.border} onResize={resizeSide}
          onDone={() => { AsyncStorage.setItem("studio.sideW", String(sideWRef.current)).catch(() => {}); }} />
      ) : null}
      {showTerrain || showLighting || showExplorer ? (
      <View onLayout={wide ? e => setSideH(Math.round(e.nativeEvent.layout.height)) : undefined}
        style={wide ? { width: sideW, borderLeftWidth: 1, borderColor: colors.border, backgroundColor: colors.surface2, overflow: "hidden" } : null}>
      {!wide ? (
        <ResizeHandle height={panelH} color={colors.border} onResize={resizePanel}
          onDone={() => { AsyncStorage.setItem("studio.panelH", String(panelHRef.current)).catch(() => {}); }} />
      ) : null}
      {showTerrain && (
        <TerrainPanel
          height={wide ? (sideH ? splitHeight(sideH, [showTerrain, showLighting, showExplorer].filter(Boolean).length) : undefined) : panelH}
          terrain={isValidTerrain(scene.terrain) ? scene.terrain : undefined}
          brush={brush}
          onBrush={setBrush}
          onTerrain={t => setScene(s => ({ ...s, terrain: t ?? undefined }))}
          onClose={() => setShowTerrain(false)}
        />
      )}
      {showLighting && (
        <LightingPanel
          height={wide ? (sideH ? splitHeight(sideH, [showTerrain, showLighting, showExplorer].filter(Boolean).length) : undefined) : panelH}
          lighting={scene.lighting}
          sky={scene.sky}
          onLighting={l => setScene(s => ({ ...s, lighting: l }))}
          onSky={c => setScene(s => ({ ...s, sky: c }))}
          onClose={() => setShowLighting(false)}
        />
      )}
      {showExplorer && (
        <SceneExplorer
          height={wide ? (sideH ? splitHeight(sideH, [showTerrain, showLighting, showExplorer].filter(Boolean).length) : undefined) : panelH}
          scene={scene}
          selIds={selIds}
          onSelect={ids => { setBaseplateSelected(false); setSelIds(ids); }}
          onScene={setScene}
          onFocus={focusSel}
          onDuplicate={duplicateSel}
          newId={uid}
          onInsert={folderId => addObject("cube", folderId)}
          onClose={() => setShowExplorer(false)}
        />
      )}

      </View>
      ) : null}
      </View>

      <View style={styles.toolbar}>
        <View style={{ flexDirection: "row", paddingHorizontal: 12, marginBottom: 8 }}>
          {RIBBON_TABS.map(t => (
            <Pressable key={t} testID={`ribbon-${t.toLowerCase()}`} accessibilityRole="tab" accessibilityState={{ selected: ribbon === t }} onPress={() => setRibbon(t)}
              style={{ flex: 1, maxWidth: 110, alignItems: "center", paddingVertical: 8, borderBottomWidth: 2, borderColor: ribbon === t ? colors.brand : "transparent" }}>
              <Text style={{ color: ribbon === t ? colors.onSurface : colors.onSurface3, fontSize: 13, fontWeight: "700" }}>{t}</Text>
            </Pressable>
          ))}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 12 }}>
          {inRibbon(ribbon, "explorer") && (
          <Pressable testID="editor-explorer" onPress={() => { setShowExplorer(v => !v); setShowTerrain(false); setShowLighting(false); }} style={[styles.toolBtn, (showExplorer || scene.objects.length > 0) && { borderColor: colors.brand }]}>
            <MaterialCommunityIcons name="file-tree" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>{scene.objects.length > 0 ? `explorer ${scene.objects.length}` : "explorer"}</Text>
          </Pressable>          )}

          {inRibbon(ribbon, "terrain") && (
          <Pressable testID="editor-terrain" onPress={() => { setShowTerrain(v => !v); setShowExplorer(false); setShowLighting(false); }} style={[styles.toolBtn, (showTerrain || !!scene.terrain) && { borderColor: colors.brand }]}>
            <MaterialCommunityIcons name="terrain" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>terrain</Text>
          </Pressable>          )}

          {inRibbon(ribbon, "lighting") && (
          <Pressable testID="editor-lighting" onPress={() => { setShowLighting(v => !v); setShowExplorer(false); setShowTerrain(false); }} style={[styles.toolBtn, (showLighting || !!scene.lighting) && { borderColor: colors.brand }]}>
            <MaterialCommunityIcons name="white-balance-sunny" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>lighting</Text>
          </Pressable>          )}

          {inRibbon(ribbon, "script") && (
          <Pressable testID="editor-script" onPress={() => setShowCode(true)} style={[styles.toolBtn, { borderColor: colors.brand }]}>
            <MaterialCommunityIcons name="code-braces" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>{project.files.length > 0 ? `code ${project.files.length}` : "code"}</Text>
          </Pressable>          )}

          {editingId ? (
            <>
              {inRibbon(ribbon, "publish") && (
              <Pressable testID="editor-publish" onPress={() => setShowPublish(true)} style={[styles.toolBtn, savedPublic && { borderColor: colors.brand }]}>
                <MaterialCommunityIcons name="rocket-launch-outline" size={22} color={colors.brand} />
                <Text style={styles.toolBtnText}>{savedPublic ? "published" : "publish"}</Text>
              </Pressable>              )}

              {inRibbon(ribbon, "activity") && (
              <Pressable testID="editor-activity" onPress={() => setShowChanges(true)} style={styles.toolBtn}>
                <MaterialCommunityIcons name="account-group-outline" size={22} color={colors.brand} />
                <Text style={styles.toolBtnText}>activity</Text>
              </Pressable>              )}

              {inRibbon(ribbon, "history") && (
              <Pressable testID="editor-history" onPress={() => setShowVersions(true)} style={styles.toolBtn}>
                <MaterialCommunityIcons name="history" size={22} color={colors.brand} />
                <Text style={styles.toolBtnText}>history</Text>
              </Pressable>              )}

            </>
          ) : null}
          {inRibbon(ribbon, "plugins") && (
          <Pressable testID="editor-plugins" onPress={() => setShowPlugins(true)} style={styles.toolBtn}>
            <MaterialCommunityIcons name="puzzle-outline" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>plugins</Text>
          </Pressable>          )}

          {inRibbon(ribbon, "ui") && (
          <Pressable testID="editor-ui" onPress={() => setShowUi(true)} style={[styles.toolBtn, (scene.ui?.length ?? 0) > 0 && { borderColor: colors.brand }]}>
            <MaterialCommunityIcons name="view-dashboard-outline" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>{(scene.ui?.length ?? 0) > 0 ? `ui ${scene.ui!.length}` : "ui"}</Text>
          </Pressable>          )}

          {inRibbon(ribbon, "library") && (
          <Pressable testID="editor-library" onPress={() => setShowLibrary(true)} style={[styles.toolBtn, { borderColor: colors.brand }]}>
            <MaterialCommunityIcons name="toolbox-outline" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>toolbox</Text>
          </Pressable>          )}

          {inRibbon(ribbon, "assets") && (
          <Pressable testID="editor-assets" onPress={() => setShowAssets(true)} style={[styles.toolBtn, { borderColor: colors.brand }]}>
            <MaterialCommunityIcons name="storefront-outline" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>{assetIds.length > 0 ? `shop ${assetIds.length}` : "shop"}</Text>
          </Pressable>          )}

          {inRibbon(ribbon, "baseplate") && (
          <Pressable
            testID="editor-select-baseplate"
            onPress={() => { setSelIds([]); setBaseplateSelected(true); }}
            style={[styles.toolBtn, baseplateSelected && { borderColor: colors.brand }]}
          >
            <MaterialCommunityIcons name="grid" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>baseplate</Text>
          </Pressable>          )}

          {inRibbon(ribbon, "spawn") && (
          <Pressable testID="editor-add-spawn" onPress={() => addSpawnPoint("spawn")} style={[styles.toolBtn, hasSpawnPoint && { borderColor: colors.brand }]}>
            <MaterialCommunityIcons name="map-marker-radius-outline" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>spawn</Text>
          </Pressable>          )}

          {inRibbon(ribbon, "checkpoint") && (
          <Pressable testID="editor-add-checkpoint" onPress={() => addSpawnPoint("checkpoint")} style={[styles.toolBtn, hasCheckpoint && { borderColor: colors.brand }]}>
            <MaterialCommunityIcons name="flag-checkered" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>checkpoint</Text>
          </Pressable>          )}

          {inRibbon(ribbon, "add") && OBJ_TYPES.map(k => (
            <Pressable key={k} testID={`editor-add-${k}`} onPress={() => addObject(k)} style={styles.toolBtn}>
              <MaterialCommunityIcons name={iconFor(k) as any} size={22} color={colors.brand} />
              <Text style={styles.toolBtnText}>{k}</Text>
            </Pressable>
          ))}
          {inRibbon(ribbon, "thumb") && (
          <Pressable testID="editor-pick-thumb" onPress={pickThumb} style={[styles.toolBtn, { borderColor: colors.brand }]}>
            <MaterialCommunityIcons name="image-plus" size={22} color={colors.brand} />
            <Text style={styles.toolBtnText}>{thumbnail ? "thumb ✓" : "thumbnail"}</Text>
          </Pressable>          )}

          {inRibbon(ribbon, "test") && editingId ? (
            <Pressable testID="ribbon-playtest" onPress={() => setShowTest(true)} style={styles.toolBtn}>
              <MaterialCommunityIcons name="flask-outline" size={22} color={colors.brand} />
              <Text style={styles.toolBtnText}>playtest</Text>
            </Pressable>
          ) : null}
          {inRibbon(ribbon, "play") && editingId ? (
            <Pressable testID="ribbon-play" onPress={playSaved} style={styles.toolBtn}>
              <MaterialCommunityIcons name="play" size={22} color={colors.brand} />
              <Text style={styles.toolBtnText}>play</Text>
            </Pressable>
          ) : null}
          {ribbon === "Test" && !editingId ? <Text style={styles.toolBtnText}>Salvează jocul ca să îl poți testa.</Text> : null}
        </ScrollView>
      </View>

      {selIds.length > 1 ? (
        <MultiSelectBar
          onDuplicate={duplicateSel}
          count={selIds.length}
          onLink={() => setScene(s => linkTo(s, selIds[0], selIds.slice(1)))}
          onUnlink={() => setScene(s => unlink(s, selIds))}
          onSolid={() => setSolidForSelection(true)}
          onUnsolid={() => setSolidForSelection(false)}
          onDelete={removeSel}
          onClear={() => setSelIds([])}
        />
      ) : singleSel ? (
        <Inspector
          obj={singleSel}
          onChange={updateSel}
          onDelete={removeSel}
          onDuplicate={duplicateSel}
          onFocus={focusSel}
          onClose={() => setSelIds([])}
          onSetInitial={() => setInitialSpawn(singleSel.id)}
          folders={scene.folders}
        />
      ) : baseplateSelected ? (
        <View style={styles.baseplatePanel}>
          <View style={styles.baseplateHeader}>
            <MaterialCommunityIcons name="grid" size={16} color={colors.brand} />
            <Text style={styles.baseplateTitle}>BASEPLATE</Text>
            <Pressable testID="baseplate-close" onPress={() => setBaseplateSelected(false)} style={styles.baseplateCloseBtn}>
              <MaterialCommunityIcons name="close" size={16} color={colors.onSurface3} />
            </Pressable>
          </View>
          <View style={styles.baseplateRow}>
            <View style={styles.baseplateField}>
              <Text style={styles.baseplateLabel}>WIDTH (X)</Text>
              <View style={styles.baseplateStepperRow}>
                <Pressable testID="baseplate-width-minus" onPress={() => nudgeGround(-GROUND_STEP, 0)} style={styles.baseplateStepBtn}>
                  <MaterialCommunityIcons name="minus" size={16} color={colors.onSurface} />
                </Pressable>
                <TextInput
                  testID="baseplate-width-input"
                  value={groundWidthText}
                  onChangeText={setGroundWidthText}
                  onEndEditing={commitGroundWidth}
                  keyboardType="number-pad"
                  style={styles.baseplateInput}
                />
                <Pressable testID="baseplate-width-plus" onPress={() => nudgeGround(GROUND_STEP, 0)} style={styles.baseplateStepBtn}>
                  <MaterialCommunityIcons name="plus" size={16} color={colors.onSurface} />
                </Pressable>
              </View>
            </View>
            <View style={styles.baseplateField}>
              <Text style={styles.baseplateLabel}>DEPTH (Z)</Text>
              <View style={styles.baseplateStepperRow}>
                <Pressable testID="baseplate-depth-minus" onPress={() => nudgeGround(0, -GROUND_STEP)} style={styles.baseplateStepBtn}>
                  <MaterialCommunityIcons name="minus" size={16} color={colors.onSurface} />
                </Pressable>
                <TextInput
                  testID="baseplate-depth-input"
                  value={groundDepthText}
                  onChangeText={setGroundDepthText}
                  onEndEditing={commitGroundDepth}
                  keyboardType="number-pad"
                  style={styles.baseplateInput}
                />
                <Pressable testID="baseplate-depth-plus" onPress={() => nudgeGround(0, GROUND_STEP)} style={styles.baseplateStepBtn}>
                  <MaterialCommunityIcons name="plus" size={16} color={colors.onSurface} />
                </Pressable>
              </View>
            </View>
          </View>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
            <Text style={styles.baseplateHint}>{GROUND_MIN}–{GROUND_MAX} units · grid updates live</Text>
            <Pressable testID="baseplate-reset" onPress={resetGroundSize}>
              <Text style={styles.baseplateResetText}>Reset to default</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={styles.objList}>
          {modelNotice ? <Text testID="editor-model-notice" style={styles.modelNotice}>{modelNotice}</Text> : null}
          <Text style={styles.objListTitle}>{scene.objects.length} OBJECTS · tap to select, or use Box Select</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 12, paddingBottom: 8 }}>
            {scene.objects.map(o => {
              const spawnLike = o.type === SPAWN_TYPE;
              const label = spawnLike ? (spawnKindOf(o) === "checkpoint" ? "checkpoint" : "spawn") : (o.type === MODEL_TYPE ? (o.name || "model") : o.type);
              return (
                <Pressable key={o.id} testID={`editor-obj-${o.id}`} onPress={() => { setBaseplateSelected(false); setSelIds([o.id]); }} style={[styles.objChip, { borderColor: spawnLike ? colors.brand : o.color }]}>
                  <MaterialCommunityIcons name={iconForObj(o) as any} size={14} color={spawnLike ? colors.brand : o.color} />
                  <Text style={styles.objChipText}>{label}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}

      <View style={styles.footer}>
        {editingId ? (
          <Pressable testID="editor-delete-game" onPress={() => setShowDeleteFlow(true)} style={styles.delBtn}>
            <MaterialCommunityIcons name="trash-can-outline" size={20} color={colors.error} />
          </Pressable>
        ) : null}
        {editingId ? (
          <>
            <Pressable testID="editor-test" onPress={() => setShowTest(true)} style={styles.playBtn}>
              <MaterialCommunityIcons name="flask-outline" size={20} color={colors.brand} />
            </Pressable>
            <Pressable testID="editor-play" onPress={playSaved} style={styles.playBtn}>
              <MaterialCommunityIcons name="play" size={20} color={colors.onSurface} />
            </Pressable>
            <Modal visible={showTest} transparent animationType="fade" onRequestClose={() => setShowTest(false)}>
              <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "center", padding: spacing.lg }} onPress={() => setShowTest(false)}>
                <Pressable testID="test-sheet" onPress={() => {}} style={{ backgroundColor: colors.surface2, borderRadius: radius.lg, padding: spacing.lg, gap: 10 }}>
                  <Text style={{ color: colors.onSurface, fontWeight: "800", fontSize: 16 }}>Playtest</Text>
                  <Text style={{ color: colors.onSurface3, fontSize: 12 }}>
                    Rulează scena și scripturile din editor, chiar nesalvate. Proiectul tău nu se modifică, iar testul nu înregistrează o sesiune pe server.
                  </Text>
                  <Text style={{ color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1.5 }}>SCRIPTURI</Text>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <Pressable testID="test-opt-server" onPress={() => setTestOpts(o => ({ ...o, server: !o.server }))} style={[styles.testChip, testOpts.server && styles.testChipOn]}>
                      <Text style={[styles.testChipText, testOpts.server && { color: colors.brand }]}>{testOpts.server ? "✓ " : ""}Server</Text>
                    </Pressable>
                    <Pressable testID="test-opt-run" onPress={() => setTestOpts(o => ({ ...o, run: !o.run }))} style={[styles.testChip, testOpts.run && styles.testChipOn]}>
                      <Text style={[styles.testChipText, testOpts.run && { color: colors.brand }]}>{testOpts.run ? "✓ " : ""}Run (fără personaj)</Text>
                    </Pressable>
                    <Pressable testID="test-opt-client" onPress={() => setTestOpts(o => ({ ...o, client: !o.client }))} style={[styles.testChip, testOpts.client && styles.testChipOn]}>
                      <Text style={[styles.testChipText, testOpts.client && { color: colors.brand }]}>{testOpts.client ? "✓ " : ""}Client</Text>
                    </Pressable>
                  </View>
                  <Text style={{ color: colors.onSurface3, fontSize: 11 }}>Ambele oprite = doar scena (fără scripturi).</Text>
                  <PrimaryButton testID="test-play" label="Play" onPress={() => startTest(false)} />
                  <Pressable testID="test-play-selected" disabled={!singleSel} onPress={() => startTest(true)} style={[styles.testChip, { alignItems: "center", opacity: singleSel ? 1 : 0.4 }]}>
                    <Text style={styles.testChipText}>Play from selected{singleSel ? "" : " (selectează un obiect)"}</Text>
                  </Pressable>
                  <Text style={{ color: colors.onSurface3, fontSize: 11 }}>Test multiplayer: indisponibil aici (cere instanțe reale pe server).</Text>
                </Pressable>
              </Pressable>
            </Modal>
          </>
        ) : null}
        <View style={{ flex: 1 }}>
          <PrimaryButton testID="editor-save" label={busy ? "..." : t("save")} icon="check" onPress={save} disabled={busy} />
        </View>
      </View>

      <CodeStudio
        visible={showCode}
        project={project}
        onChange={next => { projectDirty.current = true; setSaved(false); setProject(next); }}
        onClose={() => setShowCode(false)}
        onSave={save}
        saving={busy}
        saved={saved}
      />

      <PluginsPanel
        visible={showPlugins}
        onClose={() => setShowPlugins(false)}
        scene={scene as any}
        selIds={selIds}
        onApply={next => setScene(() => next as Scene)}
        newId={() => `o_${uid()}`}
      />
      <AvatarEditor
        visible={showAvatar}
        onClose={() => { setShowAvatar(false); setShowMeta(true); }}
        gameId={editingId ? String(editingId) : null}
        config={characterConfig}
        onChange={setCharacterConfig}
        newId={uid}
      />
      <UiEditor
        visible={showUi}
        onClose={() => setShowUi(false)}
        elements={scene.ui ?? []}
        onChange={ui => setScene(s => ({ ...s, ui: ui.length ? ui : undefined }))}
        newId={uid}
      />
      <ChangeLog visible={showChanges} gameId={editingId ? String(editingId) : null} onClose={() => setShowChanges(false)} />
      <VersionHistory
        visible={showVersions}
        gameId={editingId ? String(editingId) : null}
        onClose={() => setShowVersions(false)}
        hasUnsaved={hasUnsavedChanges}
        onSave={saveForVersion}
        onRestored={applyRestored}
      />
      <PublishSheet
        visible={showPublish}
        onClose={() => setShowPublish(false)}
        input={publishInput}
        title={title}
        isPublished={savedPublic}
        hasUnsaved={hasUnsavedChanges()}
        onPublish={() => runPublish(true)}
        onUnpublish={() => runPublish(false)}
        onFix={fix => { setShowPublish(false); if (fix === "code") setShowCode(true); else if (fix === "meta" || fix === "thumbnail") setShowMeta(true); }}
        onSaveAs={startSaveAs}
      />
      <AssetManager
        visible={showLibrary}
        onClose={() => setShowLibrary(false)}
        onOpenShop={() => { setShowLibrary(false); setShowAssets(true); }}
        hasSelection={selIds.length > 0}
        terrainExists={isValidTerrain(scene.terrain)}
        onApplyMaterial={m => updateSel({ material: m })}
        onInsertModel={insertModel}
        onPickTerrainMaterial={i => { setBrush(b => ({ ...b, material: i, tool: "paint" })); setShowLibrary(false); setShowExplorer(false); setShowLighting(false); setShowTerrain(true); }}
      />
      <AssetPicker
        visible={showAssets}
        assetIds={assetIds}
        onChange={ids => { assetsDirty.current = true; setSaved(false); setAssetIds(ids); }}
        onClose={() => setShowAssets(false)}
        onAddToGame={addModelToGame}
        placedAssetIds={scene.objects.filter(o => o.type === MODEL_TYPE && o.assetId).map(o => o.assetId as string)}
      />

      {editingId ? (
        <>
          <GameAccessManager visible={showAccess} gameId={editingId} onClose={() => setShowAccess(false)} />
          <DeleteProjectFlow
            visible={showDeleteFlow}
            gameId={editingId}
            ownerLabel={user?.username}
            onClose={() => setShowDeleteFlow(false)}
            onDeleted={onDeleted}
          />
        </>
      ) : null}

      <Modal visible={showMeta} transparent animationType="slide" onRequestClose={() => setShowMeta(false)}>
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1, justifyContent: "flex-end" }}>
          <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.6)" }} onPress={() => setShowMeta(false)} />
          <ScrollView style={styles.sheet} contentContainerStyle={{ paddingBottom: 30 }} keyboardShouldPersistTaps="handled">
            <Text style={styles.sheetTitle}>Game Info</Text>
            {thumbnail ? (
              <Pressable testID="editor-change-thumb" onPress={pickThumb} style={styles.thumbBox}>
                <Image source={{ uri: thumbnail }} style={StyleSheet.absoluteFillObject} contentFit="cover" />
                <View style={styles.thumbOverlay}><MaterialCommunityIcons name="camera" size={20} color="#fff" /><Text style={styles.thumbText}>Change photo</Text></View>
              </Pressable>
            ) : (
              <Pressable testID="editor-pick-thumb-meta" onPress={pickThumb} style={[styles.thumbBox, { backgroundColor: colors.surface2, alignItems: "center", justifyContent: "center" }]}>
                <MaterialCommunityIcons name="image-plus" size={32} color={colors.brand} />
                <Text style={{ color: colors.onSurface2, marginTop: 4 }}>Pick from gallery</Text>
              </Pressable>
            )}
            <Text style={styles.lab}>{t("game_title")}</Text>
            <TextInput testID="editor-title" value={title} onChangeText={setTitle} style={styles.input} placeholder="Neon Runner" placeholderTextColor={colors.onSurface3} />
            <Text style={styles.lab}>{t("game_desc")}</Text>
            <TextInput testID="editor-desc" value={description} onChangeText={setDescription} multiline style={[styles.input, { height: 80 }]} placeholder="..." placeholderTextColor={colors.onSurface3} />
            {!editingId ? (
              <>
                <Text style={styles.lab}>Parolă de securitate a proiectului</Text>
                <Text style={styles.hintSmall}>
                  6-30 caractere (litere mari/mici, cifre și caractere speciale sunt permise).
                  Îți va fi cerută pentru a șterge sau recupera acest proiect - nu o poți
                  recupera fără parola contului, email și, dacă e configurată, biometrie.
                </Text>
                <View style={styles.pwFieldRow}>
                  <TextInput
                    testID="editor-project-password"
                    value={projectPassword}
                    onChangeText={setProjectPassword}
                    secureTextEntry={!showProjectPassword}
                    autoCapitalize="none"
                    style={[styles.input, { flex: 1 }]}
                    placeholder="Parolă proiect"
                    placeholderTextColor={colors.onSurface3}
                    maxLength={30}
                  />
                  <Pressable testID="editor-project-password-toggle" onPress={() => setShowProjectPassword(v => !v)} hitSlop={10} style={{ padding: 10 }}>
                    <MaterialCommunityIcons name={showProjectPassword ? "eye-off-outline" : "eye-outline"} size={20} color={colors.onSurface3} />
                  </Pressable>
                </View>
                <TextInput
                  testID="editor-project-password-confirm"
                  value={projectPasswordConfirm}
                  onChangeText={setProjectPasswordConfirm}
                  secureTextEntry={!showProjectPassword}
                  autoCapitalize="none"
                  style={styles.input}
                  placeholder="Confirmă parola"
                  placeholderTextColor={colors.onSurface3}
                  maxLength={30}
                />
              </>
            ) : null}
            <Text style={styles.lab}>Genre</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
              {["adventure", "shooter", "simulation", "racing", "roleplay", "puzzle", "other"].map(c => (
                <Pressable key={c} onPress={() => setCategory(c)} style={[styles.pill, category === c && styles.pillActive]} testID={`editor-cat-${c}`}>
                  <Text style={[styles.pillText, category === c && { color: colors.brand }]}>{c}</Text>
                </Pressable>
              ))}
            </ScrollView>
            <Text style={styles.lab}>Subgenre (optional)</Text>
            <TextInput
              testID="editor-subgenre"
              value={subgenre}
              onChangeText={setSubgenre}
              style={styles.input}
              placeholder="e.g. Battle Royale, Tycoon, Horror..."
              placeholderTextColor={colors.onSurface3}
              maxLength={40}
            />
            <Text style={styles.lab}>{t("age_select_title")}</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Pressable testID="editor-age-under" onPress={() => setAgeCategory("under_18")} style={[styles.ageBtn, ageCategory === "under_18" && styles.ageBtnActive]}><Text style={[styles.ageBtnText, ageCategory === "under_18" && { color: colors.brand }]}>{t("age_under_18")}</Text></Pressable>
              <Pressable testID="editor-age-16" onPress={() => setAgeCategory("16_plus")} style={[styles.ageBtn, ageCategory === "16_plus" && styles.ageBtnActive]}><Text style={[styles.ageBtnText, ageCategory === "16_plus" && { color: colors.brand }]}>{t("age_16_plus")}</Text></Pressable>
              <Pressable testID="editor-age-adult" onPress={() => setAgeCategory("adult_18")} style={[styles.ageBtn, ageCategory === "adult_18" && styles.ageBtnActive]}><Text style={[styles.ageBtnText, ageCategory === "adult_18" && { color: colors.brand }]}>{t("age_18_plus")}</Text></Pressable>
            </View>

            <Text style={styles.lab}>Max Players</Text>
            <TextInput
              testID="editor-max-players"
              value={maxPlayersText}
              onChangeText={t => setMaxPlayersText(t.replace(/[^0-9]/g, ""))}
              keyboardType="number-pad"
              style={styles.input}
              placeholder="20"
              placeholderTextColor={colors.onSurface3}
            />
            <Text style={styles.hintSmall}>Servers fill up to this number, then new players join a new server automatically.</Text>

            <Text style={styles.lab}>Player Character</Text>
            <Pressable testID="editor-pick-character" onPress={() => setShowCharacterPicker(true)} style={styles.characterPick}>
              <MaterialCommunityIcons name={selectedCharacter ? "cube-scan" : "account-outline"} size={20} color={colors.brand} />
              <Text style={styles.characterPickText}>{selectedCharacter ? selectedCharacter.name : "Personal avatar (default)"}</Text>
              <MaterialCommunityIcons name="chevron-right" size={18} color={colors.onSurface3} />
            </Pressable>

            {editingId && selectedCharacter ? (
              <Pressable testID="editor-customize-character" onPress={() => { setShowMeta(false); setShowAvatar(true); }} style={styles.characterPick}>
                <MaterialCommunityIcons name="account-edit-outline" size={20} color={colors.brand} />
                <Text style={styles.characterPickText}>Customize character{Object.keys(characterConfig).length ? " ·  edited" : ""}</Text>
                <MaterialCommunityIcons name="chevron-right" size={18} color={colors.onSurface3} />
              </Pressable>
            ) : null}

            <Text style={styles.lab}>Group</Text>
            {groupName && !groupCleared ? (
              <View style={styles.groupPill}>
                <MaterialCommunityIcons name="account-group" size={16} color={colors.brand} />
                <Text style={styles.groupPillText}>{groupName}</Text>
                <Pressable testID="editor-clear-group" onPress={() => { setGroupCleared(true); setGroupName(null); }}>
                  <MaterialCommunityIcons name="close-circle" size={18} color={colors.onSurface3} />
                </Pressable>
              </View>
            ) : (
              <TextInput
                testID="editor-group-token"
                value={groupTokenInput}
                onChangeText={text => { setGroupTokenInput(text); setGroupCleared(false); }}
                style={styles.input}
                placeholder="Group Token (optional)"
                placeholderTextColor={colors.onSurface3}
                autoCapitalize="none"
              />
            )}
            <Text style={styles.hintSmall}>Leave empty to publish under your personal account. Paste your Group's private token to publish under that Group.</Text>

            {editingId ? (
              <Pressable testID="editor-manage-access" onPress={() => setShowAccess(true)} style={styles.characterPick}>
                <MaterialCommunityIcons name="account-key-outline" size={20} color={colors.brand} />
                <Text style={styles.characterPickText}>Access & Collaboration</Text>
                <MaterialCommunityIcons name="chevron-right" size={18} color={colors.onSurface3} />
              </Pressable>
            ) : null}

            <Pressable onPress={() => setIsPublic(v => !v)} style={styles.toggle} testID="editor-toggle-public">
              <MaterialCommunityIcons name={isPublic ? "eye" : "eye-off"} size={20} color={isPublic ? colors.brand : colors.onSurface3} />
              <Text style={{ color: colors.onSurface, flex: 1, fontWeight: "700" }}>{t("public_game")}</Text>
              <View style={[styles.switch, isPublic && styles.switchOn]}><View style={[styles.knob, isPublic && styles.knobOn]} /></View>
            </Pressable>
            {err ? <Text style={styles.err}>{err}</Text> : null}
            <View style={{ marginTop: 16 }}>
              <PrimaryButton testID="editor-meta-done" label="Done" onPress={() => setShowMeta(false)} />
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={showCharacterPicker} transparent animationType="fade" onRequestClose={() => setShowCharacterPicker(false)}>
        <Pressable style={styles.pickerBackdrop} onPress={() => setShowCharacterPicker(false)}>
          <View style={styles.pickerBox}>
            <Text style={styles.sheetTitle}>Player Character</Text>
            <Pressable
              testID="character-pick-personal"
              onPress={() => { setPlayerCharacterId(null); setCharacterConfig({}); setShowCharacterPicker(false); }}
              style={[styles.characterRow, !playerCharacterId && styles.characterRowActive]}
            >
              <MaterialCommunityIcons name="account-outline" size={20} color={colors.brand} />
              <Text style={styles.characterRowText}>Personal avatar (each player's own)</Text>
              {!playerCharacterId ? <MaterialCommunityIcons name="check" size={18} color={colors.brand} /> : null}
            </Pressable>
            <ScrollView style={{ maxHeight: 260 }}>
              {myModels.map(m => (
                <Pressable
                  key={m.model_id}
                  testID={`character-pick-${m.model_id}`}
                  onPress={() => { if (m.model_id !== playerCharacterId) setCharacterConfig({}); setPlayerCharacterId(m.model_id); setShowCharacterPicker(false); }}
                  style={[styles.characterRow, playerCharacterId === m.model_id && styles.characterRowActive]}
                >
                  <MaterialCommunityIcons name="cube-scan" size={20} color={colors.brand} />
                  <Text style={styles.characterRowText} numberOfLines={1}>{m.name}</Text>
                  {playerCharacterId === m.model_id ? <MaterialCommunityIcons name="check" size={18} color={colors.brand} /> : null}
                </Pressable>
              ))}
              {myModels.length === 0 ? <Text style={styles.hintSmall}>Publish a model in Shop first to use it as a character.</Text> : null}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  modelNotice: { color: colors.error, fontSize: 11, paddingHorizontal: 12, paddingTop: 6 },
  root: { flex: 1, backgroundColor: colors.surface },
  center: { flex: 1, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: spacing.md, gap: 10 },
  title: { flex: 1, color: colors.onSurface, fontSize: 16, fontWeight: "800" },
  canvas: { flex: 1, backgroundColor: colors.surface2, borderRadius: radius.md, margin: spacing.md, overflow: "hidden" },
  hintPill: { position: "absolute", bottom: 10, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "rgba(0,0,0,0.55)", paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill },
  hintText: { color: colors.onSurface3, fontSize: 11, fontWeight: "600" },
  boxSelectRect: { position: "absolute", borderWidth: 2, borderColor: colors.brand, backgroundColor: "rgba(204,255,0,0.15)" },
  viewBtn: { position: "absolute", top: 10, right: 10, width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center" },
  dpad: { position: "absolute", left: 14, bottom: 14, width: 138, height: 138 },
  vpad: { position: "absolute", right: 14, bottom: 14, width: 52, height: 138 },
  dpadBtn: {
    position: "absolute", width: 46, height: 46, borderRadius: 23,
    backgroundColor: "rgba(15,16,18,0.72)", borderWidth: 1, borderColor: colors.border,
    alignItems: "center", justifyContent: "center",
  },
  vpadLabel: { color: colors.onSurface3, fontSize: 7, fontWeight: "800", marginTop: -2 },
  toolbar: { backgroundColor: colors.surface2, borderTopWidth: 1, borderColor: colors.border, paddingVertical: 10 },
  toolLabel: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 2, paddingHorizontal: 14, marginBottom: 6 },
  toolBtn: { alignItems: "center", justifyContent: "center", width: 68, paddingVertical: 8, backgroundColor: colors.surface3, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, gap: 2 },
  toolBtnText: { color: colors.onSurface, fontSize: 10, fontWeight: "700" },
  objList: { backgroundColor: colors.surface2, borderTopWidth: 1, borderColor: colors.border, paddingTop: 8 },
  objListTitle: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, paddingHorizontal: 14, marginBottom: 6 },
  objChip: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: colors.surface3, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1 },
  objChipText: { color: colors.onSurface, fontSize: 11, fontWeight: "700", textTransform: "capitalize" },
  baseplatePanel: { backgroundColor: colors.surface2, borderTopWidth: 1, borderColor: colors.border, padding: spacing.md },
  baseplateHeader: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 10 },
  baseplateTitle: { flex: 1, color: colors.onSurface, fontSize: 11, fontWeight: "800", letterSpacing: 1.5 },
  baseplateCloseBtn: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.surface3, alignItems: "center", justifyContent: "center" },
  baseplateRow: { flexDirection: "row", gap: 12 },
  baseplateField: { flex: 1 },
  baseplateLabel: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1, marginBottom: 6 },
  baseplateStepperRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  baseplateStepBtn: { width: 32, height: 32, borderRadius: radius.sm, backgroundColor: colors.surface3, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  baseplateInput: { flex: 1, textAlign: "center", backgroundColor: colors.surface3, color: colors.onSurface, fontWeight: "800", fontSize: 14, borderRadius: radius.sm, paddingVertical: 8, borderWidth: 1, borderColor: colors.border },
  baseplateHint: { color: colors.onSurface3, fontSize: 10, marginTop: 10 },
  baseplateResetText: { color: colors.brand, fontSize: 11, fontWeight: "700", marginTop: 10 },
  footer: { flexDirection: "row", alignItems: "center", gap: 8, padding: spacing.md, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  delBtn: { width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.error, alignItems: "center", justifyContent: "center" },
  testChip: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: radius.pill, backgroundColor: colors.surface3, borderWidth: 1, borderColor: colors.border },
  testChipOn: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  testChipText: { color: colors.onSurface2, fontSize: 13, fontWeight: "700" },
  playBtn: { width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  sheet: { maxHeight: "88%", backgroundColor: colors.surface, padding: spacing.lg, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, borderTopWidth: 1, borderColor: colors.border },
  sheetTitle: { color: colors.onSurface, fontSize: 20, fontWeight: "900", marginBottom: 12 },
  thumbBox: { height: 140, borderRadius: radius.md, overflow: "hidden", marginBottom: 4, borderWidth: 1, borderColor: colors.border },
  thumbOverlay: { position: "absolute", right: 8, bottom: 8, flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: "rgba(0,0,0,0.6)", paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill },
  thumbText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  lab: { color: colors.onSurface3, fontSize: 11, fontWeight: "700", letterSpacing: 1, textTransform: "uppercase", marginTop: 14 },
  hintSmall: { color: colors.onSurface3, fontSize: 11, marginTop: 6 },
  pwFieldRow: { flexDirection: "row", alignItems: "center" },
  input: { marginTop: 6, backgroundColor: colors.surface2, color: colors.onSurface, fontSize: 15, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1, borderColor: colors.border },
  pill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border },
  pillActive: { backgroundColor: colors.brandTint, borderColor: colors.brand },
  pillText: { color: colors.onSurface2, fontWeight: "700", fontSize: 12, textTransform: "capitalize" },
  ageBtn: { flex: 1, padding: 12, borderRadius: radius.md, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border, alignItems: "center" },
  ageBtnActive: { backgroundColor: colors.brandTint, borderColor: colors.brand },
  ageBtnText: { color: colors.onSurface2, fontWeight: "700" },
  characterPick: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 6, padding: 12, backgroundColor: colors.surface2, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  characterPickText: { flex: 1, color: colors.onSurface, fontWeight: "700", fontSize: 13 },
  groupPill: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 6, padding: 12, backgroundColor: colors.brandTint, borderRadius: radius.md, borderWidth: 1, borderColor: colors.brand },
  groupPillText: { flex: 1, color: colors.onSurface, fontWeight: "700", fontSize: 13 },
  toggle: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 14, padding: 12, backgroundColor: colors.surface2, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  switch: { width: 44, height: 26, borderRadius: 13, backgroundColor: colors.surface3, padding: 3 },
  switchOn: { backgroundColor: colors.brand },
  knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: colors.onSurface2 },
  knobOn: { backgroundColor: colors.onBrand, marginLeft: "auto" },
  err: { color: colors.error, marginTop: 8, fontSize: 12, fontWeight: "600" },
  pickerBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center", padding: spacing.xl },
  pickerBox: { width: "100%", maxWidth: 400, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.lg },
  characterRow: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: radius.md, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border, marginBottom: 8 },
  characterRowActive: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  characterRowText: { flex: 1, color: colors.onSurface, fontWeight: "700", fontSize: 13 },
});