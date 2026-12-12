// Previzualizare 3D (rotativa) a unui model inainte de inserare.
import React, { useEffect, useRef } from "react";
import { Platform, View, StyleSheet } from "react-native";
import { GLView } from "expo-gl";
import { Renderer } from "expo-three";
import * as THREE from "three";
import { buildModelGeometry } from "@/src/studio/modelAssets";

export default function ModelPreview({ parts }: { parts: unknown[] }) {
  const frame = useRef<number | null>(null);
  const cleanup = useRef<() => void>(() => {});
  const alive = useRef(true);
  useEffect(() => () => {
    alive.current = false;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    cleanup.current();
  }, []);

  const onContextCreate = (gl: any) => {
    const built = buildModelGeometry(parts);
    if (!built || !alive.current) return;
    const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
    const renderer = new Renderer({ gl });
    renderer.setSize(w, h, Platform.OS !== "web");
    renderer.setClearColor(new THREE.Color("#1b1f24"), 1);
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1);
    sun.position.set(3, 5, 4);
    scene.add(sun);
    built.geometry.computeBoundingSphere();
    const sphere = built.geometry.boundingSphere!;
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(built.geometry, material);
    mesh.position.copy(sphere.center).negate();
    const pivot = new THREE.Group();
    pivot.add(mesh);
    scene.add(pivot);
    const r = Math.max(0.1, sphere.radius);
    const camera = new THREE.PerspectiveCamera(45, w / h, r / 100, r * 100);
    camera.position.set(0, r * 1.2, r * 3);
    camera.lookAt(0, 0, 0);
    cleanup.current = () => { built.geometry.dispose(); material.dispose(); };
    const tick = () => {
      if (!alive.current) return;
      pivot.rotation.y += 0.012;
      renderer.render(scene, camera);
      gl.endFrameEXP?.();
      frame.current = requestAnimationFrame(tick);
    };
    tick();
  };

  return (
    <View style={styles.box}>
      <GLView style={StyleSheet.absoluteFillObject} onContextCreate={onContextCreate} />
    </View>
  );
}

const styles = StyleSheet.create({ box: { height: 180, borderRadius: 8, overflow: "hidden" } });
