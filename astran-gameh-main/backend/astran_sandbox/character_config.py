"""Personalizarea personajului unui joc (Avatar Editor): proportii, culori, piese ascunse si accesorii.

Se aplica PESTE modelul ales ca Player Character (player_character_model_id), la randare - modelul original nu se modifica.
Totul e date simple si limitate: culori #rrggbb, numere in intervale fixe, accesorii = primitive (cube / sphere / cylinder /
cone) atasate unei piese a modelului, maximum 8. Nu exista cod, texte libere sau fisiere, deci nu are nevoie de moderare.
Aceleasi limite in frontend/src/studio/characterConfig.ts.
"""
from __future__ import annotations

import math
import re
from typing import Any

MAX_ACCESSORIES = 8
MAX_OVERRIDES = 64
ACCESSORY_TYPES = ("cube", "sphere", "cylinder", "cone")
SCALE_RANGE = (0.5, 2.5)        # marimea generala
PROPORTION_RANGE = (0.5, 2.0)   # sx / sy / sz
ACC_OFFSET = 3.0                # x / y / z (in unitatile modelului)
ACC_SIZE = (0.05, 3.0)
_PART_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,64}\Z")
_HEX6 = re.compile(r"^#[0-9a-fA-F]{6}\Z")


def _finite(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _clamp(v: float, lo: float, hi: float) -> float:
    return min(hi, max(lo, float(v)))


def clean_character_config(raw: Any) -> dict:
    """Intoarce configuratia curatata (doar valorile care difera de implicit); {} = fara personalizare.
    Structura gresita / prea multe elemente => ValueError; valorile din interior se limiteaza (clamp)."""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ValueError("Character config must be an object")
    out: dict = {}
    if _finite(raw.get("scale")):
        v = round(_clamp(raw["scale"], *SCALE_RANGE), 2)
        if v != 1.0:
            out["scale"] = v
    for k in ("sx", "sy", "sz"):
        if _finite(raw.get(k)):
            v = round(_clamp(raw[k], *PROPORTION_RANGE), 2)
            if v != 1.0:
                out[k] = v

    colors = raw.get("colors")
    if colors is not None:
        if not isinstance(colors, dict):
            raise ValueError("Character colors must be an object")
        if len(colors) > MAX_OVERRIDES:
            raise ValueError(f"Too many color overrides (max {MAX_OVERRIDES})")
        c = {k: v.lower() for k, v in colors.items() if isinstance(k, str) and _PART_ID.match(k) and isinstance(v, str) and _HEX6.match(v)}
        if c:
            out["colors"] = c

    hidden = raw.get("hidden")
    if hidden is not None:
        if not isinstance(hidden, list):
            raise ValueError("Character hidden must be a list")
        if len(hidden) > MAX_OVERRIDES:
            raise ValueError(f"Too many hidden parts (max {MAX_OVERRIDES})")
        h = list(dict.fromkeys(p for p in hidden if isinstance(p, str) and _PART_ID.match(p)))
        if h:
            out["hidden"] = h

    acc = raw.get("accessories")
    if acc is not None:
        if not isinstance(acc, list):
            raise ValueError("Character accessories must be a list")
        if len(acc) > MAX_ACCESSORIES:
            raise ValueError(f"Too many accessories (max {MAX_ACCESSORIES})")
        items, seen = [], set()
        for a in acc:
            if not isinstance(a, dict):
                continue
            aid, typ = a.get("id"), a.get("type")
            if not isinstance(aid, str) or not _PART_ID.match(aid) or aid in seen or typ not in ACCESSORY_TYPES:
                continue
            seen.add(aid)
            item = {
                "id": aid, "type": typ,
                "x": round(_clamp(a["x"], -ACC_OFFSET, ACC_OFFSET), 2) if _finite(a.get("x")) else 0.0,
                "y": round(_clamp(a["y"], -ACC_OFFSET, ACC_OFFSET), 2) if _finite(a.get("y")) else 0.0,
                "z": round(_clamp(a["z"], -ACC_OFFSET, ACC_OFFSET), 2) if _finite(a.get("z")) else 0.0,
                "sx": round(_clamp(a["sx"], *ACC_SIZE), 2) if _finite(a.get("sx")) else 0.3,
                "sy": round(_clamp(a["sy"], *ACC_SIZE), 2) if _finite(a.get("sy")) else 0.3,
                "sz": round(_clamp(a["sz"], *ACC_SIZE), 2) if _finite(a.get("sz")) else 0.3,
                "color": a["color"].lower() if isinstance(a.get("color"), str) and _HEX6.match(a["color"]) else "#cccccc",
            }
            if isinstance(a.get("parent"), str) and _PART_ID.match(a["parent"]):
                item["parent"] = a["parent"]
            items.append(item)
        if items:
            out["accessories"] = items
    return out
