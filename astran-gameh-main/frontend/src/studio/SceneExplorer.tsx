// frontend/src/studio/SceneExplorer.tsx
// Explorer al scenei: arbore Workspace > foldere > obiecte, sincronizat cu selectia din viewport (selIds vine din
// create.tsx, deci o selectie facuta in viewport se vede aici si invers). Toate modificarile trec prin onScene(),
// adica prin setScene() din editor => sunt salvate cu scena si pot fi anulate cu Undo/Redo.
// Pe telefon: apasare lunga pe rand = meniu (drag & drop cu degetul s-ar bate cu scroll-ul).
// Pe web/desktop: drag & drop si click dreapta.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { View, Text, StyleSheet, Pressable, ScrollView, TextInput, Modal, Platform } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { colors, radius, spacing } from "@/src/theme";
import { Scene, iconForObj } from "@/src/studio/sceneShared";
import {
  buildRows, objectLabel, addFolder, renameFolder, renameObject, moveObjects, moveFolder, deleteFolder,
  setLocked, reorderObject, ancestorFolderIds, descendantFolderIds, groupObjects, ungroupFolder, objectIdsIn,
} from "@/src/studio/sceneTree";
import { dropOn, DragItem, DropTarget } from "@/src/studio/sceneDrop";

type Props = {
  scene: Scene;
  selIds: string[];
  onSelect: (ids: string[]) => void;
  onScene: (updater: (s: Scene) => Scene) => void;
  onFocus: () => void;
  onDuplicate: () => void;
  newId: () => string;
  onInsert: (folderId: string | null) => void;
  onClose: () => void;
  height?: number;
};

export default function SceneExplorer({ scene, selIds, onSelect, onScene, onFocus, onDuplicate, newId, onInsert, onClose, height }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [multi, setMulti] = useState(false);
  const [folderSel, setFolderSel] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null); // id de obiect sau de folder
  const [renameText, setRenameText] = useState("");
  const [moveOpen, setMoveOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const rows = useMemo(() => buildRows(scene, expanded, query), [scene, expanded, query]);
  const selSet = useMemo(() => new Set(selIds), [selIds]);
  const folders = scene.folders ?? [];
  const singleObjId = selIds.length === 1 && !folderSel ? selIds[0] : null;

  // Selectie facuta in viewport: deschidem folderele parinte ca obiectul sa fie vizibil aici.
  useEffect(() => {
    if (selIds.length === 0) return;
    const need = new Set<string>();
    selIds.forEach(id => ancestorFolderIds(scene, id).forEach(f => need.add(f)));
    const parents = new Set<string>();
    for (const id of selIds) {
      for (let p = scene.objects.find(o => o.id === id)?.parentId; p && !parents.has(p); p = scene.objects.find(o => o.id === p)?.parentId) parents.add(p);
    }
    if (need.size === 0 && parents.size === 0) return;
    setExpanded(prev => {
      let changed = false;
      const next = new Set(prev);
      parents.forEach(p => { if (next.delete(`closed:${p}`)) changed = true; });
      need.forEach(f => { if (!next.has(f)) { next.add(f); changed = true; } });
      return changed ? next : prev;
    });
  }, [selIds, scene.folders]);

  // un folder selectat poate fi sters din alta parte (Undo): nu pastram o referinta moarta
  useEffect(() => {
    if (folderSel && !folders.some(f => f.id === folderSel)) setFolderSel(null);
  }, [folders, folderSel]);

  function toggleFolder(id: string) {
    setExpanded(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }

  function tapObject(id: string) {
    setFolderSel(null);
    if (multi) onSelect(selSet.has(id) ? selIds.filter(x => x !== id) : [...selIds, id]);
    else onSelect([id]);
  }

  function tapFolder(id: string) {
    setFolderSel(id);
    onSelect([]);
    toggleFolder(id);
  }

  function startRename(id: string, current: string) { setRenaming(id); setRenameText(current); }
  function commitRename() {
    if (!renaming) return;
    const id = renaming;
    setRenaming(null);
    if (folders.some(f => f.id === id)) onScene(s => renameFolder(s, id, renameText));
    else onScene(s => renameObject(s, id, renameText));
  }

  function groupSelection() {
    const id = `grp_${newId()}`;
    onScene(s => groupObjects(s, selIds, id));
    setExpanded(prev => new Set(prev).add(id));
    setFolderSel(id);
    onSelect([]);
  }

  // Selecteaza obiectele din grup, ca sa le poti muta impreuna cu gizmo-ul.
  function selectContents() {
    const ids = objectIdsIn(scene, folderSel!);
    setFolderSel(null);
    onSelect(ids);
  }

  function ungroup() {
    const id = folderSel!;
    setFolderSel(null);
    onScene(s => ungroupFolder(s, id));
  }

  function newFolder() {
    const id = `fld_${newId()}`;
    const parent = folderSel ?? undefined;
    onScene(s => addFolder(s, id, "Folder", parent));
    if (parent) setExpanded(prev => new Set(prev).add(parent));
    setFolderSel(id);
    onSelect([]);
    startRename(id, "Folder");
  }

  function deleteSelection() {
    if (folderSel) { const id = folderSel; setFolderSel(null); onScene(s => deleteFolder(s, id)); return; }
    if (selIds.length === 0) return;
    const ids = new Set(selIds);
    onSelect([]);
    onScene(s => ({ ...s, objects: s.objects.filter(o => !ids.has(o.id)) }));
  }

  function menuForObject(id: string) {
    setFolderSel(null);
    if (!selSet.has(id)) onSelect([id]);
    setMenuOpen(true);
  }
  function menuForFolder(id: string) {
    setFolderSel(id);
    onSelect([]);
    setMenuOpen(true);
  }

  function drop(item: DragItem, target: DropTarget) {
    onScene(s => dropOn(s, item, target));
    if (target.kind === "folder") setExpanded(prev => new Set(prev).add(target.id));
  }

  const selObjs = scene.objects.filter(o => selSet.has(o.id));
  const allLocked = selObjs.length > 0 && selObjs.every(o => o.locked);
  const hasSel = selIds.length > 0 || !!folderSel;

  // tinte valide pentru "Move to...": pentru folder, fara el insusi si descendentii lui
  const moveTargets = useMemo(() => {
    const blocked = folderSel ? descendantFolderIds(scene, folderSel) : new Set<string>();
    const depthOf = (id: string): number => { let d = 0; let cur = folders.find(f => f.id === id); const seen = new Set<string>(); while (cur?.parentId && !seen.has(cur.id)) { seen.add(cur.id); d++; cur = folders.find(f => f.id === cur!.parentId); } return d; };
    return folders.filter(f => !blocked.has(f.id)).map(f => ({ id: f.id, name: f.name, depth: depthOf(f.id) }));
  }, [scene, folderSel]);

  function moveTo(target: string | null) {
    setMoveOpen(false);
    if (folderSel) { const id = folderSel; onScene(s => moveFolder(s, id, target)); }
    else { const ids = selIds.slice(); onScene(s => moveObjects(s, ids, target)); }
    if (target) setExpanded(prev => new Set(prev).add(target));
  }

  const actions: Action[] = [];
  const add = (show: unknown, a: Action) => { if (show) actions.push(a); };
  add(folderSel || singleObjId, { testID: "explorer-rename", icon: "pencil-outline", label: "Rename", onPress: () => {
    if (folderSel) startRename(folderSel, folders.find(f => f.id === folderSel)?.name ?? "");
    else { const o = scene.objects.find(x => x.id === singleObjId); if (o) startRename(o.id, o.name ?? objectLabel(o)); }
  } });
  add(singleObjId, { testID: "explorer-duplicate", icon: "content-copy", label: "Duplicate", onPress: onDuplicate });
  add(singleObjId, { testID: "explorer-focus", icon: "crosshairs-gps", label: "Focus", onPress: onFocus });
  add(folderSel, { testID: "explorer-insert", icon: "cube-outline", label: "Insert Part", onPress: () => { onInsert(folderSel); setExpanded(prev => new Set(prev).add(folderSel!)); } });
  add(folderSel, { testID: "explorer-insert-folder", icon: "folder-plus-outline", label: "Insert Folder", onPress: newFolder });
  add(selIds.length > 0, { testID: "explorer-lock", icon: allLocked ? "lock-open-variant-outline" : "lock-outline", label: allLocked ? "Unlock" : "Lock", onPress: () => { const ids = selIds.slice(); const lock = !allLocked; onScene(s => setLocked(s, ids, lock)); } });
  add(true, { testID: "explorer-move", icon: "folder-move-outline", label: "Move to…", onPress: () => setMoveOpen(true) });
  add(selObjs.some(o => o.parentId), { testID: "explorer-detach", icon: "link-variant-off", label: "Detach", onPress: () => { const ids = selIds.slice(); onScene(s => ({ ...s, objects: s.objects.map(o => { if (!ids.includes(o.id)) return o; const { parentId: _p, ...rest } = o; return rest; }) })); } });
  add(singleObjId, { testID: "explorer-up", icon: "arrow-up", label: "Up", onPress: () => onScene(s => reorderObject(s, singleObjId!, -1)) });
  add(singleObjId, { testID: "explorer-down", icon: "arrow-down", label: "Down", onPress: () => onScene(s => reorderObject(s, singleObjId!, 1)) });
  add(true, { testID: "explorer-delete", icon: "trash-can-outline", label: folderSel ? "Delete folder" : "Delete", danger: true, onPress: deleteSelection });

  return (
    <View style={[st.panel, height ? { height, maxHeight: height } : null]} testID="explorer-panel">
      <View style={st.header}>
        <MaterialCommunityIcons name="file-tree" size={18} color={colors.brand} />
        <Text style={st.title}>Explorer</Text>
        <View style={st.search}>
          <MaterialCommunityIcons name="magnify" size={16} color={colors.onSurface3} />
          <TextInput testID="explorer-search" value={query} onChangeText={setQuery} placeholder="Search" placeholderTextColor={colors.onSurface3} style={st.searchInput} autoCapitalize="none" autoCorrect={false} />
          {query ? <Pressable onPress={() => setQuery("")} hitSlop={8}><MaterialCommunityIcons name="close-circle" size={16} color={colors.onSurface3} /></Pressable> : null}
        </View>
        <Pressable testID="explorer-multi" onPress={() => setMulti(m => !m)} hitSlop={6} style={[st.iconBtn, multi && st.iconBtnOn]}>
          <MaterialCommunityIcons name="checkbox-multiple-marked-outline" size={20} color={multi ? colors.onBrand : colors.onSurface2} />
        </Pressable>
        {folderSel ? (
          <>
            <Pressable testID="explorer-select-group" accessibilityLabel="select group" onPress={selectContents} hitSlop={6} style={st.iconBtn}>
              <MaterialCommunityIcons name="select-group" size={20} color={colors.onSurface2} />
            </Pressable>
            <Pressable testID="explorer-ungroup" accessibilityLabel="ungroup" onPress={ungroup} hitSlop={6} style={st.iconBtn}>
              <MaterialCommunityIcons name="ungroup" size={20} color={colors.onSurface2} />
            </Pressable>
          </>
        ) : selIds.length > 0 ? (
          <Pressable testID="explorer-group" accessibilityLabel="group" onPress={groupSelection} hitSlop={6} style={st.iconBtn}>
            <MaterialCommunityIcons name="group" size={20} color={colors.onSurface2} />
          </Pressable>
        ) : null}
        <Pressable testID="explorer-new-folder" onPress={newFolder} hitSlop={6} style={st.iconBtn}>
          <MaterialCommunityIcons name="folder-plus-outline" size={20} color={colors.onSurface2} />
        </Pressable>
        <Pressable testID="explorer-close" onPress={onClose} hitSlop={6} style={st.iconBtn}>
          <MaterialCommunityIcons name="close" size={20} color={colors.onSurface2} />
        </Pressable>
      </View>

      <ScrollView style={[st.list, height ? { maxHeight: undefined, flexGrow: 1, flexShrink: 1 } : null]} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        {!query && (
          <Row drop={{ kind: "root" }} onDropItem={drop} style={st.rootRow}>
            <MaterialCommunityIcons name="earth" size={16} color={colors.onSurface3} />
            <Text style={st.rootText}>Workspace · {scene.objects.length} obj{folders.length ? ` · ${folders.length} folders` : ""}</Text>
          </Row>
        )}
        {rows.length === 0 && <Text style={st.empty}>{query ? "Nimic găsit." : "Scena e goală. Adaugă obiecte din bara de jos."}</Text>}
        {rows.map(r => {
          const pad = { paddingLeft: 10 + r.depth * 16 };
          if (r.kind === "folder") {
            const on = folderSel === r.id;
            return (
              <Row key={`f${r.id}`} testID={`explorer-folder-${r.id}`} onPress={() => tapFolder(r.id)} onMenu={() => menuForFolder(r.id)}
                drag={() => ({ kind: "folder", id: r.id })} drop={{ kind: "folder", id: r.id }} onDropItem={drop} style={[st.row, pad, on && st.rowOn]}>
                <MaterialCommunityIcons name={r.expanded ? "chevron-down" : "chevron-right"} size={18} color={colors.onSurface3} />
                <MaterialCommunityIcons name={r.expanded ? "folder-open-outline" : "folder-outline"} size={18} color={colors.warning} />
                {renaming === r.id ? (
                  <TextInput autoFocus value={renameText} onChangeText={setRenameText} onSubmitEditing={commitRename} onBlur={commitRename} style={st.renameInput} maxLength={64} selectTextOnFocus />
                ) : (
                  <Text style={st.label} numberOfLines={1}>{r.name}</Text>
                )}
                <Text style={st.count}>{r.count}</Text>
              </Row>
            );
          }
          const o = r.obj;
          const on = selSet.has(o.id);
          return (
            <Row key={`o${o.id}`} testID={`explorer-obj-${o.id}`} onPress={() => tapObject(o.id)} onMenu={() => menuForObject(o.id)}
              drag={() => ({ kind: "object", ids: selSet.has(o.id) ? selIds : [o.id] })} drop={{ kind: "object", id: o.id }} onDropItem={drop} style={[st.row, pad, on && st.rowOn]}>
              {r.hasKids ? (
                <Pressable testID={`explorer-toggle-${o.id}`} hitSlop={8} onPress={() => toggleFolder(`closed:${o.id}`)}>
                  <MaterialCommunityIcons name={r.expanded ? "chevron-down" : "chevron-right"} size={18} color={colors.onSurface3} />
                </Pressable>
              ) : null}
              {multi && <MaterialCommunityIcons name={on ? "checkbox-marked" : "checkbox-blank-outline"} size={18} color={on ? colors.brand : colors.onSurface3} />}
              <MaterialCommunityIcons name={iconForObj(o) as any} size={17} color={on ? colors.brand : colors.onSurface2} />
              {renaming === o.id ? (
                <TextInput autoFocus value={renameText} onChangeText={setRenameText} onSubmitEditing={commitRename} onBlur={commitRename} style={st.renameInput} maxLength={64} selectTextOnFocus />
              ) : (
                <Text style={[st.label, on && { color: colors.brand }]} numberOfLines={1}>{objectLabel(o)}{o.parentId && r.depth === 0 && scene.objects.some(p => p.id === o.parentId) ? ` ↳ ${objectLabel(scene.objects.find(p => p.id === o.parentId)!)}` : ""}</Text>
              )}
              {o.visible === false && <MaterialCommunityIcons name="eye-off-outline" size={15} color={colors.onSurface3} />}
              {o.locked && <MaterialCommunityIcons name="lock" size={15} color={colors.warning} />}
            </Row>
          );
        })}
      </ScrollView>

      {hasSel && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.actions} keyboardShouldPersistTaps="handled">
          {actions.map(a => <Act key={a.testID} {...a} />)}
        </ScrollView>
      )}

      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable style={st.backdrop} onPress={() => setMenuOpen(false)}>
          <Pressable style={st.sheet} onPress={() => {}}>
            <ScrollView style={{ maxHeight: 420 }}>
              {actions.map(a => (
                <Pressable key={a.testID} testID={`menu-${a.testID}`} onPress={() => { setMenuOpen(false); a.onPress(); }} style={st.sheetRow}>
                  <MaterialCommunityIcons name={a.icon as any} size={20} color={a.danger ? colors.error : colors.onSurface2} />
                  <Text style={[st.label, a.danger && { color: colors.error }]}>{a.label}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal visible={moveOpen} transparent animationType="fade" onRequestClose={() => setMoveOpen(false)}>
        <Pressable style={st.backdrop} onPress={() => setMoveOpen(false)}>
          <Pressable style={st.sheet} onPress={() => {}}>
            <Text style={st.sheetTitle}>{folderSel ? "Mută folderul în…" : `Mută ${selIds.length} obiect(e) în…`}</Text>
            <ScrollView style={{ maxHeight: 320 }}>
              <Pressable testID="explorer-move-root" onPress={() => moveTo(null)} style={st.sheetRow}>
                <MaterialCommunityIcons name="earth" size={18} color={colors.onSurface2} /><Text style={st.label}>Workspace (rădăcină)</Text>
              </Pressable>
              {moveTargets.map(f => (
                <Pressable key={f.id} testID={`explorer-move-${f.id}`} onPress={() => moveTo(f.id)} style={[st.sheetRow, { paddingLeft: 12 + f.depth * 16 }]}>
                  <MaterialCommunityIcons name="folder-outline" size={18} color={colors.warning} /><Text style={st.label} numberOfLines={1}>{f.name}</Text>
                </Pressable>
              ))}
              {moveTargets.length === 0 && <Text style={st.empty}>Nu există foldere. Creează unul cu butonul de sus.</Text>}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

type Action = { testID: string; icon: string; label: string; onPress: () => void; danger?: boolean };

// ce se trage acum (un singur drag o data)
let dragged: DragItem | null = null;

type RowProps = {
  children: React.ReactNode; style: any; testID?: string; onPress?: () => void; onMenu?: () => void;
  drag?: () => DragItem; drop: DropTarget; onDropItem: (item: DragItem, target: DropTarget) => void;
};

// Un rand din arbore. Pe web ataseaza evenimentele DOM de drag & drop si click dreapta.
function Row(props: RowProps) {
  const ref = useRef<View>(null);
  const latest = useRef(props);
  latest.current = props;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const node = ref.current as unknown as HTMLElement | null;
    if (!node?.addEventListener) return;
    node.draggable = !!latest.current.drag;
    const start = (e: DragEvent) => { dragged = latest.current.drag?.() ?? null; e.dataTransfer?.setData("text/plain", "explorer"); };
    const over = (e: DragEvent) => { if (dragged) e.preventDefault(); };
    const end = () => { dragged = null; };
    const onDrop = (e: DragEvent) => {
      if (!dragged) return;
      e.preventDefault();
      latest.current.onDropItem(dragged, latest.current.drop);
      dragged = null;
    };
    const menu = (e: MouseEvent) => { if (latest.current.onMenu) { e.preventDefault(); latest.current.onMenu(); } };
    const events: [string, any][] = [["dragstart", start], ["dragover", over], ["drop", onDrop], ["dragend", end], ["contextmenu", menu]];
    events.forEach(([n, f]) => node.addEventListener(n, f));
    return () => events.forEach(([n, f]) => node.removeEventListener(n, f));
  }, []);
  return (
    <Pressable ref={ref} testID={props.testID} onPress={props.onPress} onLongPress={props.onMenu} style={props.style}>
      {props.children}
    </Pressable>
  );
}

function Act({ icon, label, onPress, danger, testID }: Action) {
  return (
    <Pressable testID={testID} onPress={onPress} style={st.act}>
      <MaterialCommunityIcons name={icon as any} size={20} color={danger ? colors.error : colors.onSurface2} />
      <Text style={[st.actText, danger && { color: colors.error }]}>{label}</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  panel: { backgroundColor: colors.surface2, borderTopWidth: 1, borderColor: colors.border, maxHeight: 300 },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: spacing.md, paddingVertical: 8 },
  title: { color: colors.onSurface, fontWeight: "800", fontSize: 14 },
  search: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: colors.surface3, borderRadius: radius.pill, paddingHorizontal: 10, height: 34 },
  searchInput: { flex: 1, color: colors.onSurface, fontSize: 13, paddingVertical: 0 },
  iconBtn: { width: 36, height: 36, borderRadius: radius.md, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface3 },
  iconBtnOn: { backgroundColor: colors.brand },
  list: { flexGrow: 0, maxHeight: 180 },
  rootRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 6 },
  rootText: { color: colors.onSurface3, fontSize: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 40, paddingRight: 12 },
  rowOn: { backgroundColor: colors.brandTint },
  label: { flex: 1, color: colors.onSurface2, fontSize: 14 },
  count: { color: colors.onSurface3, fontSize: 12 },
  renameInput: { flex: 1, color: colors.onSurface, fontSize: 14, backgroundColor: colors.surface3, borderRadius: radius.sm, paddingHorizontal: 8, paddingVertical: 4 },
  empty: { color: colors.onSurface3, fontSize: 13, padding: 14 },
  actions: { gap: 8, paddingHorizontal: spacing.md, paddingVertical: 8, borderTopWidth: 1, borderColor: colors.border },
  act: { minWidth: 64, alignItems: "center", justifyContent: "center", gap: 2, paddingVertical: 6, paddingHorizontal: 8, backgroundColor: colors.surface3, borderRadius: radius.md },
  actText: { color: colors.onSurface2, fontSize: 10, fontWeight: "700" },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface2, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: spacing.md, paddingBottom: spacing.xl },
  sheetTitle: { color: colors.onSurface, fontWeight: "800", fontSize: 15, marginBottom: 8 },
  sheetRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingRight: 12 },
});
