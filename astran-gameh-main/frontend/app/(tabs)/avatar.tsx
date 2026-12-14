import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Pressable, ScrollView, Platform, ActivityIndicator } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, useFocusEffect } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { GLView } from "expo-gl";
import { Renderer } from "expo-three";
import * as THREE from "three";
import { PanGestureHandler, PinchGestureHandler, State } from "react-native-gesture-handler";
import { api } from "@/src/api/client";
import { applyClothing } from "@/src/avatar/clothing";
import { colors, radius, spacing } from "@/src/theme";
import { PrimaryButton } from "@/src/components/ui";
import { BODY_SHAPES, AvatarBody, defaultBody, buildBodyMeshes, layoutBody, bodyHeightWorld } from "@/src/avatar/avatarTypes";
import { CATEGORIES, DEFAULT_LOOK, PALETTE, resolveItem } from "@/src/avatar/avatarCatalog";

const TABS = ["Corp", "Haine", "Accesorii", "Față"] as const;
const SKIN_TONES = ["#F5D0B0", "#E8B48C", "#C68863", "#9C6642", "#6B4426", "#3D2817"];

export default function AvatarEditor() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const [body, setBody] = useState<AvatarBody>(defaultBody());
  // Contextul GL porneste asincron: citeste corpul curent din ref, nu din closure-ul primului render.
  const latestBody = useRef(body);
  latestBody.current = body;
  // Acest ecran editeaza doar parametrii de corp, dar PUT /avatar/me asteapta starea
  // COMPLETA (body + equipped), nu un patch partial - trebuie tinut minte ce avea userul
  // echipat la incarcare si retrimis neschimbat, altfel fiecare Salvare de aici ii scoate
  // toate hainele/accesoriile echipate (vezi save()).
  const equippedRef = useRef<Record<string, string | null>>({});

  const [tab, setTab] = useState<(typeof TABS)[number]>("Corp");
  const setLook = (k: string, v: string) => setBody(b => ({ ...b, look: { ...b.look, [k]: v } }));
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const bodyRef = useRef<ReturnType<typeof buildBodyMeshes> | null>(null);
  const rafId = useRef<number | null>(null);
  const alive = useRef(true);
  const glReady = useRef(false);

  const cameraTarget = useRef(new THREE.Vector3(0, 0.9, 0));
  const cameraAngle = useRef(Math.PI / 2);
  const cameraPolar = useRef(1.35);
  const cameraDistance = useRef(3.4);
  const lastAngle = useRef(Math.PI / 2);
  const lastPolar = useRef(1.35);
  const lastDistance = useRef(3.4);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (rafId.current !== null) cancelAnimationFrame(rafId.current);
    };
  }, []);

  // ---------- incarcare initiala: doar parametrii de corp ----------
  // Detinut != echipat: aici se alege ce se poarta; se aplica la Salvare.
  const [owned, setOwned] = useState<{ item_id: string; name: string; slot: string; render_kind: string }[]>([]);
  const [, setEquipTick] = useState(0);
  // Reincarca inventarul la revenirea din magazin (tab-ul ramane montat).
  useFocusEffect(useCallback(() => {
    api("/avatar/inventory").then((r: any) => setOwned(r?.items ?? [])).catch(() => {});
  }, []));
  function dressPreview(group: any) {
    for (const slot of ["pants", "shirt"]) {
      const id = equippedRef.current[slot];
      if (id) applyClothing(group, slot, id);
    }
  }
  function toggleEquip(slot: string, id: string) {
    equippedRef.current = { ...equippedRef.current, [slot]: equippedRef.current[slot] === id ? null : id };
    setEquipTick(n => n + 1);
  }
  useEffect(() => {
    (async () => {
      try {
        const r = await api("/avatar/me");
        const a = r?.avatar;
        if (a?.body) setBody({ ...defaultBody(), ...a.body });
        if (a?.equipped && typeof a.equipped === "object") equippedRef.current = a.equipped;
      } catch (e: any) {
        setErr(e?.message || "Nu am putut încărca avatarul");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // ---------- sincronizare corp: la orice schimbare, reasezam mesh-urile ----------
  useEffect(() => {
    if (!glReady.current || !bodyRef.current) return;
    layoutBody(bodyRef.current, body);
    dressPreview(bodyRef.current.group);
    cameraTarget.current.y = bodyHeightWorld(body) * 0.55;
  }, [body, equipTick, owned]);

  // ---------- camera ----------
  function updateCameraPosition() {
    const cam = cameraRef.current;
    if (!cam) return;
    const r = cameraDistance.current, theta = cameraAngle.current, phi = cameraPolar.current, tg = cameraTarget.current;
    cam.position.x = tg.x + r * Math.sin(phi) * Math.cos(theta);
    cam.position.z = tg.z + r * Math.sin(phi) * Math.sin(theta);
    cam.position.y = tg.y + r * Math.cos(phi);
    cam.lookAt(tg);
  }

  const onContextCreate = async (gl: any) => {
    const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
    const renderer = new Renderer({ gl });
    renderer.setSize(w, h);
    renderer.setClearColor(new THREE.Color(colors.surface2), 1);

    const s = new THREE.Scene();
    sceneRef.current = s;
    const camera = new THREE.PerspectiveCamera(45, w / h, 0.05, 50);
    cameraRef.current = camera;
    cameraTarget.current.y = bodyHeightWorld(latestBody.current) * 0.55;
    updateCameraPosition();

    s.add(new THREE.HemisphereLight(0xffffff, 0x3a4047, 0.85));
    const dir = new THREE.DirectionalLight(0xffffff, 1.0);
    dir.position.set(2, 4, 3);
    s.add(dir);
    const rim = new THREE.DirectionalLight(0xccff00, 0.25);
    rim.position.set(-2, 2, -3);
    s.add(rim);

    const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.5, 32), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35 }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.003;
    s.add(shadow);
    const grid = new THREE.GridHelper(3, 12, 0x3a4047, 0x262a2f);
    s.add(grid);

    const bm = buildBodyMeshes();
    bodyRef.current = bm;
    layoutBody(bm, latestBody.current);
    dressPreview(bm.group);
    s.add(bm.group);

    const render = () => {
      if (!alive.current) return;
      rafId.current = requestAnimationFrame(render);
      renderer.render(s, camera);
      gl.endFrameEXP();
    };
    render();
    glReady.current = true;
  };

  const panRef = useRef(null);
  const pinchRef = useRef(null);
  function setView(angle: number) {
    cameraAngle.current = lastAngle.current = angle;
    cameraPolar.current = lastPolar.current = 1.35;
    cameraDistance.current = lastDistance.current = 3.4;
    updateCameraPosition();
  }

  const onPanGestureEvent = (e: any) => {
    const { translationX, translationY } = e.nativeEvent;
    cameraAngle.current = lastAngle.current + translationX * 0.008;
    cameraPolar.current = Math.max(0.5, Math.min(1.65, lastPolar.current - translationY * 0.006));
    updateCameraPosition();
  };
  const onPanHandlerStateChange = (e: any) => {
    if (e.nativeEvent.oldState === State.ACTIVE) { lastAngle.current = cameraAngle.current; lastPolar.current = cameraPolar.current; }
  };
  const onPinchGestureEvent = (e: any) => {
    cameraDistance.current = Math.max(1.2, Math.min(7, lastDistance.current / e.nativeEvent.scale));
    updateCameraPosition();
  };
  const onPinchHandlerStateChange = (e: any) => {
    if (e.nativeEvent.oldState === State.ACTIVE) lastDistance.current = cameraDistance.current;
  };

  // ---------- actiuni ----------
  function patchBody(p: Partial<AvatarBody>) {
    setBody(b => ({ ...b, ...p }));
  }

  async function save() {
    setBusy(true); setErr(null);
    try {
      const r = await api("/avatar/me", { method: "PUT", body: JSON.stringify({ body, equipped: equippedRef.current }) });
      if (r?.avatar?.body) setBody({ ...defaultBody(), ...r.avatar.body });
      if (r?.avatar?.equipped && typeof r.avatar.equipped === "object") equippedRef.current = r.avatar.equipped;
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e: any) {
      setErr(e?.message || "Salvarea a eșuat");
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return <SafeAreaView style={styles.center}><ActivityIndicator color={colors.brand} /></SafeAreaView>;
  }

  return (
    <SafeAreaView style={styles.root} edges={["top"]}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} testID="avatar-back">
          <MaterialCommunityIcons name="chevron-left" size={26} color={colors.onSurface} />
        </Pressable>
        <Text style={styles.title}>{saved ? "Salvat ✓" : "Avatar"}</Text>
        <Pressable onPress={() => router.push("/clothes" as any)} hitSlop={12} testID="avatar-store">
          <MaterialCommunityIcons name="storefront-outline" size={26} color={colors.onSurface} />
        </Pressable>
      </View>

      {/* Viewport 3D */}
      <View style={styles.canvas}>
        {Platform.OS === "web" ? (
          <View style={[StyleSheet.absoluteFillObject, { alignItems: "center", justifyContent: "center" }]}>
            <MaterialCommunityIcons name="account-outline" size={64} color={colors.brand} />
            <Text style={{ color: colors.onSurface3, marginTop: 8 }}>Avatarul 3D se vede pe telefon / Expo Go</Text>
          </View>
        ) : (
          <PinchGestureHandler ref={pinchRef} simultaneousHandlers={panRef} onGestureEvent={onPinchGestureEvent} onHandlerStateChange={onPinchHandlerStateChange}>
            <PanGestureHandler ref={panRef} simultaneousHandlers={pinchRef} onGestureEvent={onPanGestureEvent} onHandlerStateChange={onPanHandlerStateChange} minPointers={1} maxPointers={1}>
              <View style={StyleSheet.absoluteFillObject}>
                <GLView style={StyleSheet.absoluteFillObject} onContextCreate={onContextCreate} />
                <View style={styles.hintPill} pointerEvents="none">
                  <MaterialCommunityIcons name="gesture-swipe" size={14} color={colors.onSurface3} />
                  <Text style={styles.hintText}>Drag pentru rotire · Pinch pentru zoom</Text>
                </View>
              </View>
            </PanGestureHandler>
          </PinchGestureHandler>
        )}
      </View>

      <View style={styles.tabs}>
        {([["Față", Math.PI / 2], ["Lateral", 0], ["Spate", -Math.PI / 2]] as const).map(([l, a]) => <Chip key={l} label={l} active={false} onPress={() => setView(a)} testID={`avatar-view-${l}`} grow />)}
      </View>
      <View style={styles.tabs}>
        {TABS.map(t => <Chip key={t} label={t} active={tab === t} onPress={() => setTab(t)} testID={`avatar-tab-${t}`} grow />)}
      </View>
      <ScrollView style={styles.content} contentContainerStyle={{ padding: spacing.md, gap: 14 }}>
        {tab === "Corp" && <>
          <BodySlider label="Înălțime" value={body.height} min={0.7} max={1.4} onChange={v => patchBody({ height: v })} testID="avatar-slider-height" />
          <BodySlider label="Lățime" value={body.width} min={0.7} max={1.4} onChange={v => patchBody({ width: v })} testID="avatar-slider-width" />
          <BodySlider label="Proporții" value={body.proportions} min={0.7} max={1.3} onChange={v => patchBody({ proportions: v })} testID="avatar-slider-proportions" />
          <BodySlider label="Mărime cap" value={body.head_size} min={0.7} max={1.4} onChange={v => patchBody({ head_size: v })} testID="avatar-slider-head" />
          <Text style={styles.lab}>Tip corp</Text>
          <View style={styles.wrap}>
            {BODY_SHAPES.map(o => <Chip key={o.key} label={o.label} active={body.body_shape === o.key} onPress={() => patchBody({ body_shape: o.key as AvatarBody["body_shape"] })} testID={`avatar-shape-${o.key}`} />)}
          </View>
          <Text style={styles.lab}>Culoare piele</Text>
          <Swatches colorsList={SKIN_TONES} value={body.skin_color} onPick={c => patchBody({ skin_color: c })} />
        </>}
        {CATEGORIES.filter(c => c.tab === tab).map(c => (
          <View key={c.key} style={{ gap: 8 }}>
            <Text style={styles.lab}>{c.label}</Text>
            <View style={styles.wrap}>
              {c.items.map(i => <Chip key={i.id} label={i.label} active={resolveItem(body.look, c.key).id === i.id} onPress={() => setLook(c.key, i.id)} testID={`avatar-${c.key}-${i.id}`} />)}
            </View>
            {c.color ? <Swatches colorsList={PALETTE} value={body.look?.[c.color] ?? DEFAULT_LOOK[c.color]} onPick={v => setLook(c.color!, v)} /> : null}
          </View>
        ))}
        {owned.length > 0 && (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {owned.map(it => (
              <Chip key={it.item_id} testID={`equip-${it.item_id}`} label={it.name}
                active={equippedRef.current[it.slot] === it.item_id} onPress={() => toggleEquip(it.slot, it.item_id)} />
            ))}
          </View>
        )}
      </ScrollView>

      {err ? <Text style={styles.err}>{err}</Text> : null}

      <View style={styles.footer}>
        <PrimaryButton testID="avatar-save" label={busy ? "..." : "Save Avatar"} icon="check" onPress={save} disabled={busy} />
      </View>
    </SafeAreaView>
  );
}

function BodySlider({ label, value, min, max, onChange, testID }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void; testID?: string }) {
  const pct = (value - min) / (max - min);
  const [width, setWidth] = useState(1);

  const onGesture = (e: any) => {
    const x = Math.max(0, Math.min(width, e.nativeEvent.x));
    const v = min + (x / width) * (max - min);
    onChange(Math.round(v * 100) / 100);
  };

  return (
    <View>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text style={styles.lab}>{label}</Text>
        <Text style={styles.sliderVal}>{value.toFixed(2)}</Text>
      </View>
      <PanGestureHandler activeOffsetX={[-6, 6]} failOffsetY={[-10, 10]} onGestureEvent={onGesture} onHandlerStateChange={(e: any) => { if (e.nativeEvent.state === State.ACTIVE) onGesture(e); }}>
        <View style={styles.sliderTrack} onLayout={e => setWidth(e.nativeEvent.layout.width)} testID={testID}>
          <View style={[styles.sliderFill, { width: `${pct * 100}%` }]} />
          <View style={[styles.sliderKnob, { left: `${pct * 100}%` }]} />
        </View>
      </PanGestureHandler>
    </View>
  );
}

function Chip({ label, active, onPress, testID, grow }: { label: string; active: boolean; onPress: () => void; testID?: string; grow?: boolean }) {
  return (
    <Pressable testID={testID} onPress={onPress} style={[styles.shapeBtn, grow && { flex: 1 }, active && styles.shapeBtnActive]}>
      <Text numberOfLines={1} style={[styles.shapeText, active && { color: colors.brand }]}>{label}</Text>
    </Pressable>
  );
}

function Swatches({ colorsList, value, onPick }: { colorsList: string[]; value: string; onPick: (c: string) => void }) {
  return (
    <View style={styles.wrap}>
      {colorsList.map(c => <Pressable key={c} testID={`avatar-color-${c}`} onPress={() => onPick(c)} style={[styles.swatch, { backgroundColor: c }, value.toLowerCase() === c.toLowerCase() && styles.swatchActive]} />)}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  center: { flex: 1, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: spacing.md },
  title: { flex: 1, textAlign: "center", color: colors.onSurface, fontSize: 16, fontWeight: "800" },
  canvas: { height: "42%", backgroundColor: colors.surface2, borderRadius: radius.md, marginHorizontal: spacing.md, overflow: "hidden" },
  hintPill: { position: "absolute", bottom: 10, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "rgba(0,0,0,0.55)", paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill },
  hintText: { color: colors.onSurface3, fontSize: 11, fontWeight: "600" },
  content: { flex: 1 },
  lab: { color: colors.onSurface3, fontSize: 11, fontWeight: "700", letterSpacing: 1, textTransform: "uppercase" },
  sliderVal: { color: colors.onSurface, fontSize: 11, fontWeight: "700" },
  sliderTrack: { height: 30, justifyContent: "center", marginTop: 6 },
  sliderFill: { position: "absolute", left: 0, height: 4, backgroundColor: colors.brand, borderRadius: 2 },
  sliderKnob: { position: "absolute", width: 18, height: 18, borderRadius: 9, backgroundColor: colors.brand, marginLeft: -9, top: 6 },
  tabs: { flexDirection: "row", gap: 6, paddingHorizontal: spacing.md, marginTop: spacing.sm },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  shapeBtn: { paddingHorizontal: 10, paddingVertical: 10, borderRadius: radius.md, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border, alignItems: "center" },
  shapeBtnActive: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  shapeText: { color: colors.onSurface2, fontWeight: "700", fontSize: 12 },
  swatch: { width: 34, height: 34, borderRadius: 17, borderWidth: 2, borderColor: "transparent" },
  swatchActive: { borderColor: colors.brand },
  err: { color: colors.error, fontSize: 12, fontWeight: "600", textAlign: "center", marginTop: 6 },
  footer: { padding: spacing.md, borderTopWidth: 1, borderColor: colors.border },
});