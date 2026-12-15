"""Teste de securitate pentru animatiile multiplayer (anim_policy.py + handler-ul REAL ws_instance din realtime.py).

Cele 9 scenarii obligatorii sunt clasele T1..T9. Fiecare ruleaza handler-ul WebSocket real peste o baza de date in memorie
si WebSocket-uri false (acelasi harness ca test_chat_realtime.py); NU testeaza un socket Starlette/uvicorn real, Mongo
real sau Redis real (la fel ca restul suitei - vezi RAPORT_SECURITATE_ANIMATII.md, "Ce nu s-a putut testa").

    cd backend && python -m unittest astran_sandbox.test_anim_security -v
"""
import ast
import asyncio
import json
import logging
import sys
import unittest
from pathlib import Path
from types import MappingProxyType, SimpleNamespace
from unittest import mock

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))

from astran_sandbox.test_chat_realtime import FakeDb, FakeWS, realtime, settle   # noqa: E402  (stub fastapi doar pentru import)
from astran_sandbox import test_support_age as AGE                                 # noqa: E402
from astran_sandbox import anim_policy as P                                        # noqa: E402
from astran_sandbox import chat_filter as cf                                       # noqa: E402

LOG = "astran.realtime"
VALID = ("idle", "walk", "run", "jump", "fall", "land")
POS = {"x": 1.5, "y": 0, "z": -2, "ry": 0.3}


class FakeClock:
    """Ceas injectat DOAR in modulul realtime (nu in asyncio, care foloseste time.monotonic global)."""
    def __init__(self): self.t = 1000.0
    def monotonic(self): return self.t
    def advance(self, dt): self.t += dt


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        cf._SHARED = None
        realtime.hub.rooms.clear(); realtime.hub.redis = None
        P.REJECTS.clear()
        self.db = FakeDb()
        self.tokens = {}
        for uid, age in (("u1", "under_16"), ("u2", "under_16"), ("u3", "adult_18"), ("u4", "adult_18")):
            doc = {"user_id": uid, "username": f"name_{uid}", **AGE.fields(uid, age)}
            self.db.users.docs.append(doc)
            self.tokens[f"tok_{uid}"] = doc
            self.db.instance_players.docs.append({"instance_id": "i1", "user_id": uid})
        self.db.game_instances.docs.append({"instance_id": "i1", "game_id": "g1"})
        self.db.games.docs.append({"game_id": "g1", "age_category": "under_18", "owner_id": "owner"})

        async def resolver(token): return self.tokens.get(token)
        router = realtime.make_realtime_router(resolver, self.db)
        self.endpoint = next(r.endpoint for r in router.routes if r.path.startswith("/ws/"))
        self.tasks = []

    async def asyncTearDown(self):
        for t in self.tasks: t.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        realtime.hub.rooms.clear()

    async def connect(self, uid, instance="i1"):
        ws = FakeWS()
        self.tasks.append(asyncio.create_task(self.endpoint(ws, "g1", instance, f"tok_{uid}")))
        await settle()
        return ws

    async def flush(self, *wss):
        for _ in range(5000):
            if all(w.inbox.empty() for w in (wss or ())):
                break
            await asyncio.sleep(0)
        await settle(40)

    async def send(self, ws, payload):
        ws.push(payload)
        await self.flush(ws)

    def states(self, ws, uid=None):
        return [m for m in ws.of("state") if uid is None or m["user_id"] == uid]

    @staticmethod
    def dump(*wss):
        return json.dumps([w.sent for w in wss])


# =====================================================================================================
# T1 - ID de animatie valid
# =====================================================================================================
class T1_ValidAnimationId(Base):
    async def test_every_allowlisted_id_is_relayed_unchanged_to_all_other_players(self):
        a, b, c = await self.connect("u3"), await self.connect("u4"), await self.connect("u1")
        for i, anim in enumerate(VALID):
            await self.send(a, {"t": "state", **POS, "anim": anim})
            for other in (b, c):
                self.assertEqual(self.states(other, "u3")[-1]["anim"], anim)
        self.assertEqual(len(self.states(b, "u3")), len(VALID))
        self.assertEqual(P.REJECTS, {})                      # nimic respins pentru trafic legitim

    async def test_wire_format_is_structured_and_identity_comes_from_the_token(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        await self.send(a, {"t": "state", **POS, "anim": "jump", "user_id": "u1", "username": "FAKE"})
        got = self.states(b)[-1]
        self.assertEqual(set(got), {"t", "user_id", "x", "y", "z", "ry", "anim"})      # nimic in plus
        self.assertEqual((got["user_id"], got["anim"], got["x"]), ("u3", "jump", 1.5))  # user_id din token, nu din mesaj
        self.assertEqual(self.states(a), [])                                           # fara ecou catre expeditor

    async def test_appearance_cannot_be_injected_through_state(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        await self.send(a, {"t": "state", "x": 1, "anim": "walk", "appearance": {"body": "evil"}, "t2": 1})
        await self.send(a, {"t": "appearance", "user_id": "u3", "appearance": {"body": "evil"}})     # tip necunoscut: ignorat
        self.assertNotIn("evil", self.dump(a, b))
        self.assertEqual(b.of("appearance"), [])

    async def test_position_only_state_still_works(self):                              # regresie: nu stricam miscarea
        a, b = await self.connect("u3"), await self.connect("u4")
        await self.send(a, {"t": "state", **POS})
        self.assertEqual((self.states(b)[-1]["x"], "anim" in self.states(b)[-1]), (1.5, False))


# =====================================================================================================
# T2 - ID inexistent
# =====================================================================================================
class T2_UnknownAnimationId(Base):
    BAD = ("dance", "Jump", "JUMP", " jump", "jump ", "jump\n", "jump\x00", "jump\u200b", "j\u0443mp", "jümp", "idle|walk",
           "idle,walk", "wave", "emote_1", "0", "-1", "", " ", "j" * 33)

    async def test_unknown_ids_are_rejected_not_normalised_and_connection_survives(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        await self.send(a, {"t": "state", **POS, "anim": "walk"})
        base = len(self.states(b))
        for bad in self.BAD:
            await self.send(a, {"t": "state", **POS, "anim": bad})
        self.assertEqual(len(self.states(b)), base)                                    # niciun eveniment nu a trecut
        self.assertIsNone(a.closed)                                                    # conexiunea ramane (sub prag)
        await self.send(a, {"t": "state", **POS, "anim": "run"})                      # si functioneaza in continuare
        self.assertEqual(self.states(b)[-1]["anim"], "run")
        self.assertGreaterEqual(sum(v for k, v in P.REJECTS.items() if k.startswith("anim_")), len(self.BAD))

    async def test_rejected_event_does_not_even_move_the_player(self):                 # evenimentul se respinge INTEGRAL
        a, b = await self.connect("u3"), await self.connect("u4")
        await self.send(a, {"t": "state", "x": 1, "y": 0, "z": 1, "ry": 0, "anim": "walk"})
        await self.send(a, {"t": "state", "x": 99, "y": 99, "z": 99, "ry": 9, "anim": "nope"})
        self.assertEqual([m["x"] for m in self.states(b)], [1.0])
        late = await self.connect("u1")
        self.assertEqual(late.of("roster")[0]["players"][0]["x"], 1.0)                  # nici roster-ul nu retine starea falsa


# =====================================================================================================
# T3 - sir de text in loc de ID
# =====================================================================================================
class T3_FreeTextInsteadOfId(Base):
    TEXTS = ("salut tuturor", "scrie-mi pe discord", "te omor maine", "http://evil.example/x?a=1", "<script>alert(1)</script>",
             "adauga-ma pe instagram @hacker", "vino pe telegram", "x" * 32, "x" * 500)

    async def test_text_never_reaches_any_player_in_any_age_category(self):
        a, adult, minor, minor2 = [await self.connect(u) for u in ("u3", "u4", "u1", "u2")]
        for t in self.TEXTS:
            await self.send(a, {"t": "state", **POS, "anim": t})
            await self.send(minor, {"t": "state", **POS, "anim": t})
        blob = self.dump(a, adult, minor, minor2)
        for t in self.TEXTS:
            self.assertNotIn(t, blob)
        self.assertEqual(self.states(adult) + self.states(minor2), [])
        late = await self.connect("u4"); late_blob = self.dump(late)                     # nici prin roster
        self.assertNotIn("discord", late_blob)


# =====================================================================================================
# T4 - payload gol / lipsa
# =====================================================================================================
class T4_EmptyPayload(Base):
    async def test_empty_or_meaningless_payloads_are_ignored_without_crashing(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        junk = ('{"t":"state"}', '{"t":"state","anim":""}', '{"t":"state","extra":1}', '{"t":"state","x":null}', "{}", "", " ", "null",
                "[]", '""', "0", "true", "{", '{"t":', "\x00", '{"t":"state","anim":null}')
        with self.assertNoLogs(LOG, level="ERROR"):
            for j in junk:
                await self.send(a, j)
        self.assertEqual(self.states(b), [])
        self.assertIsNone(a.closed)
        await self.send(a, {"t": "state", **POS, "anim": "idle"})
        self.assertEqual(self.states(b)[-1]["anim"], "idle")                           # conexiunea inca merge


# =====================================================================================================
# T5 - payload exagerat de mare
# =====================================================================================================
class T5_OversizedPayload(Base):
    async def test_giant_frames_and_oversized_states_are_dropped(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        huge = '{"t":"state","anim":"' + "A" * 5_000_000 + '"}'
        medium = json.dumps({"t": "state", **POS, "anim": "walk", "pad": "P" * 600})   # < 2000 dar > MAX_STATE_RAW_CHARS (512)
        many_keys = json.dumps({"t": "state", "anim": "walk", **{f"k{i}": i for i in range(40)}})
        long_anim = json.dumps({"t": "state", "anim": "walk" + "k" * 100})
        deep = "[" * 1900 + "]" * 1900
        for raw in (huge, medium, many_keys, long_anim, deep):
            await self.send(a, raw)
        self.assertEqual(self.states(b), [])
        self.assertNotIn("AAAA", self.dump(a, b))
        for reason in (P.R_OVERSIZE, P.R_STATE_TOO_LARGE, P.R_TOO_MANY_KEYS, P.R_ANIM_TOO_LONG):
            self.assertGreaterEqual(P.REJECTS[reason], 1, reason)
        await self.send(a, {"t": "state", **POS, "anim": "walk"})
        self.assertEqual(len(self.states(b)), 1)                                       # recuperare normala

    async def test_json_bomb_and_huge_integers_do_not_crash_the_handler(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        with self.assertNoLogs(LOG, level="ERROR"):
            await self.send(a, "[" * 1500)                                              # RecursionError la parsare
            await self.send(a, '{"t":"state","x":1' + "0" * 400 + ',"anim":"walk"}')    # int urias: OverflowError la float()
            await self.send(a, '{"t":"state","x":1e999,"y":-1e999,"z":NaN,"anim":"run"}')
        got = self.states(b)
        self.assertEqual([m["anim"] for m in got], ["walk", "run"])
        self.assertTrue(all(set(m) == {"t", "user_id", "anim"} for m in got))           # coordonatele invalide s-au ignorat
        json.dumps(got, allow_nan=False)


# =====================================================================================================
# T6 - spam de evenimente de animatie
# =====================================================================================================
class T6_Spam(Base):
    async def test_animation_flapping_is_rate_limited_but_movement_keeps_flowing(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        clock = FakeClock()
        with mock.patch.object(realtime, "time", clock):
            for i in range(60):                                                         # 60 schimbari in aceeasi secunda
                a.push({"t": "state", "x": float(i), "y": 0, "z": 0, "ry": 0, "anim": VALID[i % 2]})
                await self.flush(a)
                clock.advance(0.01)                                                     # 100 evenimente/s: peste limita conexiunii
        seen = [m["anim"] for m in self.states(b) if "anim" in m]
        transitions = sum(1 for i, x in enumerate(seen) if i == 0 or x != seen[i - 1])   # SCHIMBARI vazute de ceilalti jucatori
        self.assertLessEqual(transitions, P.ANIM_MAX_CHANGES_PER_SEC)                    # repetarea animatiei curente nu e o schimbare
        self.assertGreater(len(self.states(b)), len(seen))                               # pozitiile fara animatie au continuat
        self.assertGreaterEqual(P.REJECTS[P.R_ANIM_RATE], 1)

    async def test_last_accepted_animation_is_kept_when_a_change_is_rate_limited(self):
        a = await self.connect("u3")
        clock = FakeClock()
        with mock.patch.object(realtime, "time", clock):
            for i in range(P.ANIM_MAX_CHANGES_PER_SEC):
                a.push({"t": "state", **POS, "anim": VALID[i % len(VALID)]}); await self.flush(a); clock.advance(0.01)
            kept = realtime.hub.rooms["i1"].members["u3"].last_state["anim"]
            a.push({"t": "state", **POS, "anim": "run" if kept != "run" else "idle"}); await self.flush(a)   # a 9-a schimbare
        self.assertEqual(realtime.hub.rooms["i1"].members["u3"].last_state["anim"], kept)
        late = await self.connect("u4")
        self.assertEqual(late.of("roster")[0]["players"][0]["anim"], kept)              # roster-ul arata ultima animatie acceptata

    async def test_sustained_invalid_events_close_the_connection_with_4429(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        clock = FakeClock()
        with mock.patch.object(realtime, "time", clock):
            for i in range(P.ABUSE_LIMIT + 5):                                          # 20 evenimente invalide/s (sub limita de 30/s)
                a.push({"t": "state", **POS, "anim": f"evil{i}"}); await self.flush(a); clock.advance(0.05)
                if a.closed: break
        self.assertEqual(a.closed, P.ABUSE_CLOSE_CODE)
        self.assertEqual([m["user_id"] for m in b.of("leave")], ["u3"])                  # ceilalti vad plecarea, camera e curatata
        self.assertNotIn("u3", realtime.hub.rooms["i1"].members)
        self.assertEqual(self.states(b), [])

    async def test_a_legitimate_client_is_never_throttled_or_kicked(self):             # regresie: nu stricam jucatorii normali
        a, b = await self.connect("u3"), await self.connect("u4")
        clock = FakeClock()
        cycle = ("idle", "walk", "walk", "run", "run", "run", "jump", "fall", "fall", "land", "idle", "idle")
        with mock.patch.object(realtime, "time", clock):
            for i in range(14 * 20):                                                    # 14 mesaje/s timp de 20 s (SEND_INTERVAL_MS=70)
                a.push({"t": "state", "x": i * 0.1, "y": 0, "z": 0, "ry": 0.2, "anim": cycle[(i // 3) % len(cycle)]})
                await self.flush(a); clock.advance(0.07)
        self.assertIsNone(a.closed)
        self.assertEqual(P.REJECTS, {})
        self.assertEqual(len(self.states(b)), 14 * 20)

    async def test_rejection_logs_are_throttled_and_cannot_be_used_for_log_injection(self):
        a = await self.connect("u3")
        clock = FakeClock()
        with self.assertLogs(LOG, level="WARNING") as cm, mock.patch.object(realtime, "time", clock):
            for i in range(30):
                a.push({"t": "state", **POS, "anim": "x\nFAKE LOG LINE level=INFO " + "Z" * 80}); await self.flush(a); clock.advance(0.01)
        lines = [r.getMessage() for r in cm.records]
        self.assertLessEqual(len(lines), P.LOG_MAX_LINES)                               # 30 respingeri => cel mult 5 linii
        for line in lines:
            self.assertIn("reason=anim_", line); self.assertIn("user_id=u3", line); self.assertIn("instance_id=i1", line)
            self.assertNotIn("\n", line)                                                # repr() a escapat newline-ul
            self.assertLess(len(line), 400)                                             # payload-ul brut NU se scrie integral


# =====================================================================================================
# T7 - tipuri de date gresite
# =====================================================================================================
class T7_WrongTypes(Base):
    BAD_ANIM = (1, 0, 1.5, -1, True, False, None, [], ["jump"], {}, {"a": "jump"}, [["jump"]], {"$ne": 1}, 10 ** 30)
    BAD_T = (["state"], {"a": 1}, 1, None, True, "STATE", "state ", "")

    async def test_non_string_anim_values_reject_the_whole_event(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        for bad in self.BAD_ANIM:
            await self.send(a, {"t": "state", **POS, "anim": bad})
        self.assertEqual(self.states(b), [])
        self.assertGreaterEqual(P.REJECTS[P.R_ANIM_TYPE], len(self.BAD_ANIM) - 1)
        self.assertIsNone(a.closed)

    async def test_wrong_typed_coordinates_are_dropped_and_never_relayed(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        evil = ("abc", "1", None, True, False, [], [1], {}, {"a": 1}, float("nan"), float("inf"), -float("inf"), 1e12 * 1e12, 10 ** 30)
        with self.assertNoLogs(LOG, level="ERROR"):
            for v in evil:
                await self.send(a, {"t": "state", "x": v, "y": v, "z": v, "ry": v, "anim": "walk"})
        got = self.states(b)
        self.assertEqual(len(got), len(evil))
        for m in got:
            self.assertEqual(set(m), {"t", "user_id", "anim"})                          # niciun camp numeric invalid nu a trecut
        json.dumps(got, allow_nan=False)

    async def test_wrong_message_type_field_is_ignored(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        with self.assertNoLogs(LOG, level="ERROR"):
            for t in self.BAD_T:
                await self.send(a, {"t": t, **POS, "anim": "walk"})
        self.assertEqual(self.states(b), [])
        self.assertIsNone(a.closed)


# =====================================================================================================
# T8 - cod / expresii prin campul animatiei
# =====================================================================================================
class T8_CodeInjection(Base):
    PAYLOADS = ("__import__('os').system('id')", "eval('1+1')", "${7*7}", "{{7*7}}", "#{7*7}", "<%= 7*7 %>", "javascript:alert(1)",
                "'; DROP TABLE users;--", '{"$gt":""}', "' OR '1'='1", "constructor", "__proto__", "prototype", "toString", "hasOwnProperty",
                "../../etc/passwd", "<img src=x onerror=alert(1)>", "\u202eevil", "walk;alert(1)", "walk\u0000", "run()", "jump=1", "`id`",
                "$(id)", "%s%s%s", "{0.__class__}", "os.system", "Function('return 1')()")

    async def test_nothing_executable_is_ever_relayed(self):
        a, b, c = await self.connect("u3"), await self.connect("u4"), await self.connect("u1")
        with self.assertNoLogs(LOG, level="ERROR"):
            for p in self.PAYLOADS:
                await self.send(a, {"t": "state", **POS, "anim": p})
        self.assertEqual(self.states(b) + self.states(c), [])
        blob = self.dump(a, b, c)
        for p in self.PAYLOADS:
            self.assertNotIn(p, blob)
        self.assertEqual(P.REJECTS[P.R_ANIM_UNKNOWN] + P.REJECTS[P.R_ANIM_TOO_LONG], len(self.PAYLOADS))   # toate respinse, niciuna acceptata

    async def test_prototype_pollution_and_extra_keys_are_not_forwarded(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        await self.send(a, '{"t":"state","x":1,"anim":"walk","__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}},'
                           '"script":"alert(1)","onanim":"eval(1)"}')
        got = self.states(b)[-1]
        self.assertEqual(set(got), {"t", "user_id", "x", "anim"})
        for needle in ("__proto__", "constructor", "polluted", "alert", "eval"):
            self.assertNotIn(needle, json.dumps(got))

    async def test_no_dynamic_code_execution_primitives_in_the_animation_path(self):
        for rel in ("realtime.py", "astran_sandbox/anim_policy.py", "astran_sandbox/realtime_validation.py"):
            tree = ast.parse((BACKEND / rel).read_text(encoding="utf-8"))
            names = {n.func.id for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)}
            self.assertFalse(names & {"eval", "exec", "compile", "__import__"}, f"{rel}: {names & {'eval', 'exec', 'compile', '__import__'}}")

    async def test_client_cannot_change_the_allowlist_or_the_rules(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        await self.send(a, {"t": "state", **POS, "anim": "walk", "allow": ["dance"], "allowlist": ["dance"]})
        await self.send(a, {"t": "state", **POS, "anim": "dance"})                       # nu a devenit permis
        self.assertEqual([m["anim"] for m in self.states(b)], ["walk"])
        with self.assertRaises(TypeError):
            P.ANIMATIONS["dance"] = P.AnimDef("dance")                                  # registru read-only la runtime
        self.assertIsInstance(P.ANIMATIONS, MappingProxyType)


# =====================================================================================================
# T9 - sincronizare intre mai multi jucatori
# =====================================================================================================
class T9_MultiPlayerSync(Base):
    async def test_everyone_sees_the_same_animation_for_every_player(self):
        players = {u: await self.connect(u) for u in ("u1", "u2", "u3", "u4")}           # 2 minori + 2 adulti
        plan = {"u1": ("walk", "jump"), "u2": ("run", "fall"), "u3": ("idle", "land"), "u4": ("jump", "run")}
        for step in range(2):
            for uid, anims in plan.items():
                players[uid].push({"t": "state", "x": float(step), "y": 0, "z": 0, "ry": 0, "anim": anims[step]})
            await self.flush(*players.values())
        for viewer, ws in players.items():
            for uid, anims in plan.items():
                seen = [m["anim"] for m in self.states(ws, uid)]
                self.assertEqual(seen, [] if uid == viewer else list(anims), (viewer, uid))   # identic la toti, in aceeasi ordine

    async def test_late_joiner_sees_everyones_last_animation_and_position_only_updates_keep_it(self):
        a, b = await self.connect("u3"), await self.connect("u4")
        await self.send(a, {"t": "state", "x": 1, "y": 0, "z": 1, "ry": 0, "anim": "run"})
        await self.send(b, {"t": "state", "x": 2, "y": 0, "z": 2, "ry": 0, "anim": "jump"})
        await self.send(a, {"t": "state", "x": 3, "y": 0, "z": 3, "ry": 0})               # doar pozitie: animatia ramane
        late = await self.connect("u1")
        by = {p["user_id"]: p for p in late.of("roster")[0]["players"]}
        self.assertEqual((by["u3"]["anim"], by["u3"]["x"], by["u4"]["anim"]), ("run", 3.0, "jump"))

    async def test_cross_process_path_is_validated_too(self):                           # Redis: aceeasi reguli pentru starea venita de la alt proces
        a, b = await self.connect("u3"), await self.connect("u1")
        await realtime.hub.relay_remote("i1", {"t": "state", "user_id": "far", "x": 1, "anim": "__proto__", "cat": "adult_18"})
        await realtime.hub.relay_remote("i1", {"t": "state", "user_id": "far", "x": 2, "anim": ["jump"]})
        await realtime.hub.relay_remote("i1", {"t": "state", "user_id": {"x": 1}, "x": 3, "anim": "walk"})   # identitate invalida => ignorat
        await realtime.hub.relay_remote("i1", {"t": "state", "user_id": "far", "x": 4, "anim": "land", "evil": "x"})
        for ws in (a, b):
            got = self.states(ws)
            self.assertEqual([(m["x"], m.get("anim")) for m in got], [(1.0, None), (2.0, None), (4.0, "land")])
            self.assertNotIn("__proto__", json.dumps(ws.sent)); self.assertNotIn("evil", json.dumps(ws.sent))
            self.assertNotIn("cat", json.dumps(ws.sent))

    async def test_published_payload_for_other_processes_is_structured_only(self):
        published = []

        class Bridge:
            async def publish(self, instance_id, payload): published.append((instance_id, payload))
            async def ensure_subscribed(self, i): pass
            async def unsubscribe_if_unused(self, i): pass

        realtime.hub.redis = Bridge()
        try:
            a = await self.connect("u3")
            await self.send(a, {"t": "state", **POS, "anim": "walk", "junk": "x"})
            await self.send(a, {"t": "state", **POS, "anim": "junk-text"})
        finally:
            realtime.hub.redis = None
        states = [p for _, p in published if p.get("t") == "state"]
        self.assertEqual(len(states), 1)
        self.assertEqual(set(states[0]) - {"cat"}, {"t", "user_id", "x", "y", "z", "ry", "anim"})


# =====================================================================================================
# Permisiuni + unitati
# =====================================================================================================
class Permissions(Base):
    async def test_non_basic_animation_requires_a_server_checked_entitlement(self):
        """Azi toate ID-urile sunt `basic`; verificam mecanismul cu un ID `social` adaugat doar in acest test."""
        self.db.users.docs.append({"user_id": "u5", "username": "name_u5"})           # cont fara varsta/entitlement
        self.tokens["tok_u5"] = self.db.users.docs[-1]
        self.db.instance_players.docs.append({"instance_id": "i1", "user_id": "u5"})
        defs = dict(P.ANIMATIONS); defs["wave"] = P.AnimDef("wave", P.SCOPE_SOCIAL)
        with mock.patch.object(P, "ANIMATIONS", MappingProxyType(defs)), mock.patch.object(P, "MAX_ANIM_ID_LEN", 8):
            ok, no, watcher = await self.connect("u3"), await self.connect("u5"), await self.connect("u4")
            if no.closed:
                self.skipTest("contul fara varsta e refuzat deja la handshake (si mai strict)")
            await self.send(ok, {"t": "state", **POS, "anim": "wave"})
            await self.send(no, {"t": "state", **POS, "anim": "wave"})
        by = {m["user_id"]: m for m in self.states(watcher)}
        self.assertEqual(by["u3"]["anim"], "wave")                                     # cont cu drept de comunicare: permis
        self.assertNotIn("anim", by["u5"])                                             # fara entitlement: animatia se elimina...
        self.assertEqual(by["u5"]["x"], 1.5)                                           # ...dar miscarea trece
        self.assertGreaterEqual(P.REJECTS[P.R_ANIM_FORBIDDEN], 1)

    def test_can_trigger_is_fail_closed(self):
        self.assertTrue(all(P.can_trigger(i, social_allowed=False) for i in P.ANIM_IDS))
        self.assertFalse(P.can_trigger("unknown", social_allowed=True))
        self.assertFalse(P.can_trigger("", social_allowed=True))


class PolicyUnits(unittest.TestCase):
    def test_allowlist_is_exact(self):
        self.assertEqual(set(P.ANIM_IDS), set(VALID))
        for ok in VALID:
            self.assertIsNone(P.check_anim_id(ok))
        class S(str): pass
        self.assertEqual(P.check_anim_id(S("jump")), P.R_ANIM_TYPE)                     # nici macar subclasa de str
        self.assertEqual(P.check_anim_id(b"jump"), P.R_ANIM_TYPE)
        self.assertEqual(P.check_anim_id("x" * 10_000_000), P.R_ANIM_TOO_LONG)         # fara cautare/hash pe siruri urias

    def test_validate_state_event(self):
        v = P.validate_state_event({"t": "state", "x": 1, "anim": "run", "z": "bad"})
        self.assertEqual((v.state, v.dropped), ({"anim": "run", "x": 1.0}, ("z",)))
        self.assertEqual(P.validate_state_event({"t": "state"}).reason, P.R_EMPTY_STATE)
        self.assertEqual(P.validate_state_event({"t": "state", "anim": "x"}).reason, P.R_ANIM_UNKNOWN)
        self.assertIsNone(P.validate_state_event({"t": "state", "anim": "x"}).state)
        self.assertEqual(P.validate_state_event({str(i): i for i in range(9)}).reason, P.R_TOO_MANY_KEYS)

    def test_anim_rate_limiter_window(self):
        r = P.AnimRateLimiter(max_changes=3, window=1.0)
        self.assertEqual([r.allow(a, 0.0) for a in ("idle", "walk", "run", "jump")], [True, True, True, False])
        self.assertTrue(r.allow("run", 0.1))                                           # repetarea nu e schimbare
        self.assertEqual(r.current, "run")                                             # animatia respinsa nu a schimbat starea
        self.assertTrue(r.allow("jump", 1.05))                                         # dupa fereastra, din nou permis

    def test_abuse_guard_and_log_throttle(self):
        g = P.AbuseGuard(limit=3, window=1.0)
        self.assertEqual([g.record(t) for t in (0, 0.1, 0.2, 0.3)], [False, False, False, True])
        self.assertFalse(g.record(5.0))                                                # fereastra a expirat
        t = P.LogThrottle(max_lines=2, window=1.0)
        self.assertEqual([t.allow(0) for _ in range(5)], [True, True, False, False, False])
        self.assertEqual(t.take_suppressed(), 3)

    def test_client_and_server_allowlists_are_in_sync(self):
        """Un ID nou adaugat doar in client ar fi respins de server (si, la volum, ar inchide conexiunea): se adauga INTAI pe server."""
        import re
        f = BACKEND.parent / "frontend" / "src" / "play" / "animIds.ts"
        if not f.exists():
            self.skipTest("frontend/ absent (deploy doar de backend)")
        m = re.search(r"ANIM_IDS\s*=\s*\[([^\]]*)\]", f.read_text(encoding="utf-8"))
        self.assertIsNotNone(m)
        self.assertEqual(re.findall(r'"([^"]+)"', m.group(1)), list(P.ANIM_IDS))

    def test_legacy_sanitizer_uses_the_same_allowlist(self):
        from astran_sandbox.realtime_validation import clean_state_technical
        self.assertEqual(clean_state_technical({"x": 1, "anim": "te omor"}), {"x": 1.0})
        self.assertEqual(clean_state_technical({"x": 1, "anim": "land"}), {"x": 1.0, "anim": "land"})
        self.assertEqual(clean_state_technical({"anim": "constructor"}), {})


if __name__ == "__main__":
    unittest.main()
