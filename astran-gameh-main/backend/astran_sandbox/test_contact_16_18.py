"""Teste pentru comunicarea 16-17 <-> 18+ (si pentru granita care RAMANE: sub 16 <-> 18+).

Rulare din folderul backend:
    python -m unittest astran_sandbox.test_contact_16_18 -v

Ruleaza codul REAL (contact_policy, age_policy.contact_tier, friend_service, dm_core + dm_routes, group_age +
group_routes, chat_core) peste baze de date in memorie, cu aceleasi harness-uri ca testele existente. Nu ruleaza
server.py insusi (FastAPI/Mongo nu sunt instalate aici): endpoint-urile /friends/* si /users/search din server.py
sunt verificate STATIC (folosesc derive_category_doc = treapta derivata pe server).

Tipuri de cont din fixture-uri:
  teen  = 17 ani, verificat de provider (treapta 16_17)
  adult = 30 ani, atestare 18 sigilata (treapta adult_18)
  kid   = 14 ani, cu acord parental aprobat (treapta under_16) - singurul cont sub 16 care nu e blocat total
"""
import asyncio
import inspect
import json
import os
import unittest
from datetime import datetime, timezone
from unittest import mock

from astran_sandbox import age_policy as AP
from astran_sandbox import contact_policy as CP
from astran_sandbox import friend_service as fs
from astran_sandbox import test_chat as tc
from astran_sandbox import test_contact_policy as tcp
from astran_sandbox import test_dm_routes as tdr
from astran_sandbox import test_group_age_protection as tgap
from astran_sandbox import test_support_age as AGE
from astran_sandbox.test_support_fakedb import FakeDB

HTTPException = tgap.HTTPException      # aceeasi clasa ca in handler-ele de grup (real sau stub)


def setUpModule():
    """Suita verifica politica LEGACY (cont neverificat => treapta necunoscuta). Politica cu varsta declarata e in
    test_declared_age_groups.py; `ASTRAN_DECLARED_AGE_GROUPS=0` pastreaza comportamentul vechi."""
    global _OLD_DECLARED
    _OLD_DECLARED = os.environ.get("ASTRAN_DECLARED_AGE_GROUPS")
    os.environ["ASTRAN_DECLARED_AGE_GROUPS"] = "0"


def tearDownModule():
    if _OLD_DECLARED is None:
        os.environ.pop("ASTRAN_DECLARED_AGE_GROUPS", None)
    else:
        os.environ["ASTRAN_DECLARED_AGE_GROUPS"] = _OLD_DECLARED
GR, GA = tgap.GR, tgap.GA
ADULT, TEEN, KID = "adult_18", "under_18", "under_16"      # TEEN = cheia fixture-ului de 17 ani verificat


def _doc(uid, kind, **extra):
    return {"user_id": uid, "username": uid, "astrans_balance": 1000, **AGE.fields(uid, kind), **extra}


def _user(uid, kind):
    """Document de utilizator pentru harness-urile de prietenii / DM (cu campurile sensibile ca in DB real)."""
    return {**_doc(uid, kind), "password_hash": "SECRET", "email": f"{uid}@x"}


# =============================================================================== politica + treapta derivata
class TierDerivationAndPolicy(unittest.TestCase):
    def test_tier_is_derived_on_the_server_from_dob_and_attestation(self):
        self.assertEqual(AP.contact_tier(_doc("a", ADULT)), CP.ADULT)
        self.assertEqual(AP.contact_tier(_doc("t", TEEN)), CP.TIER_16_17)
        self.assertEqual(AP.contact_tier(_doc("k", KID)), CP.TIER_UNDER_16)

    def test_unverified_or_forged_accounts_never_get_a_higher_tier(self):
        # 17 ani doar DECLARAT (fara atestare) => cont limitat => necunoscut (nu primeste contact deloc)
        declared = {"user_id": "d", **AGE.AS.registration_fields(AGE._dob(17))}
        self.assertIsNone(AP.contact_tier(declared))
        # camp `age_category` falsificat direct in documentul utilizatorului: ignorat
        forged = {**_doc("t", TEEN), "age_category": ADULT}
        self.assertEqual(AP.contact_tier(forged), CP.TIER_16_17)
        # un adult declarat care nu e verificat nu devine adult
        fake_adult = {"user_id": "f", **AGE.AS.registration_fields(AGE._dob(30)), "age_category": ADULT}
        self.assertIsNone(AP.contact_tier(fake_adult))
        self.assertIsNone(AP.contact_tier(None))
        self.assertIsNone(AP.contact_tier({}))

    def test_rule_matrix(self):
        U, T, A = CP.TIER_UNDER_16, CP.TIER_16_17, CP.ADULT
        allowed = {(A, A), (T, A), (A, T), (T, T), (U, T), (T, U), (U, U)}
        for a in (U, T, A):
            for b in (U, T, A):
                self.assertEqual(CP.contact_allowed(a, b), (a, b) in allowed, (a, b))
        # singura pereche interzisa, in ambele directii
        self.assertFalse(CP.contact_allowed(A, U))
        self.assertFalse(CP.contact_allowed(U, A))

    def test_legacy_values_stay_fail_closed(self):
        # valorile vechi fara treapta ("under_18", False) NU deschid contactul cu adultii
        for legacy in ("under_18", False, None, "", "ADULT_18", 18):
            self.assertFalse(CP.contact_allowed(legacy, ADULT), repr(legacy))
            self.assertFalse(CP.contact_allowed(ADULT, legacy), repr(legacy))
        self.assertTrue(CP.contact_allowed_flags(True, CP.TIER_16_17))
        self.assertFalse(CP.contact_allowed_flags(True, False))

    def test_group_level_decisions_and_unknown(self):
        self.assertIsNone(CP.same_group_allowed(CP.TIER_16_17, ADULT))
        self.assertTrue(CP.chat_allowed(ADULT, CP.TIER_16_17))
        self.assertFalse(CP.chat_allowed(ADULT, CP.TIER_UNDER_16))
        self.assertEqual(CP.same_group_allowed(KID, ADULT), CP.CODE_AGE_MISMATCH)
        self.assertEqual(CP.same_group_allowed(None, ADULT), CP.CODE_AGE_UNKNOWN)

    def test_explicit_env_switch_still_governs_the_remaining_boundary(self):
        with tcp._env_without_var():
            self.assertFalse(CP.contact_allowed(ADULT, CP.TIER_UNDER_16))
        with mock.patch.dict(os.environ, {CP.ENV_VAR: "off"}):
            self.assertTrue(CP.contact_allowed(ADULT, CP.TIER_UNDER_16))
        with mock.patch.dict(os.environ, {CP.ENV_VAR: "oops"}):   # typo => protectia ramane activa
            self.assertFalse(CP.contact_allowed(ADULT, CP.TIER_UNDER_16))


# =============================================================================== prietenii
class Friends(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self._env = tcp._env_without_var()
        self._env.start()
        self.db = FakeDB()
        await self.db.friendships.create_index([("user_a", 1), ("user_b", 1)], unique=True)
        await self.db.friend_requests.create_index([("from_id", 1), ("to_id", 1)], unique=True)
        for uid, kind in (("ana", ADULT), ("tom", TEEN), ("tia", TEEN), ("kim", KID)):
            self.db.users.docs.append(_user(uid, kind))

    async def asyncTearDown(self):
        self._env.stop()

    async def test_teen_and_adult_can_become_friends_in_both_directions(self):
        self.assertEqual(await fs.send_request(self.db, "tom", "ana", tcp._now), {"ok": True})        # 16-17 -> 18+
        await fs.accept_request(self.db, "ana", "tom", tcp._now)
        self.assertEqual(await fs.send_request(self.db, "ana", "tia", tcp._now), {"ok": True})        # 18+ -> 16-17
        await fs.accept_request(self.db, "tia", "ana", tcp._now)
        self.assertEqual(sorted(tuple(sorted((e["user_a"], e["user_b"]))) for e in self.db.friendships.docs),
                         [("ana", "tia"), ("ana", "tom")])

    async def test_under_16_and_adult_still_blocked_and_nothing_saved(self):
        for a, b in (("ana", "kim"), ("kim", "ana")):
            with self.assertRaises(fs.FriendError):
                await fs.send_request(self.db, a, b, tcp._now)
        self.assertEqual((self.db.friend_requests.docs, self.db.friendships.docs), ([], []))

    async def test_teen_and_under_16_unchanged(self):
        self.assertEqual(await fs.send_request(self.db, "tom", "kim", tcp._now), {"ok": True})

    def test_server_py_hint_and_endpoints_use_the_derived_tier(self):
        src = (tcp.BACKEND / "server.py").read_text(encoding="utf-8")
        self.assertIn("contact_policy.users_contact_allowed(AP.derive_category_doc(current), AP.derive_category_doc(u))", src)
        self.assertNotIn('"age_category") == "adult_18"', src.split("def _user_public_minimal", 1)[1].split("@api.get", 1)[0])


# =============================================================================== DM
class Dm(unittest.IsolatedAsyncioTestCase):
    """Handler-ele reale din dm_routes + MongoDmStore + DmHub. Prieteniile exista (sistemul de prietenii decide)."""
    me, call, open, send, history, refused, connect = (tcp.DmContact.me, tcp.DmContact.call, tcp.DmContact.open,
                                                       tcp.DmContact.send, tcp.DmContact.history,
                                                       tcp.DmContact.refused, tcp.DmContact.connect)

    async def asyncSetUp(self):
        self._env = tcp._env_without_var()
        self._env.start()
        tdr.cf._SHARED = None
        tdr.realtime.hub.redis = None
        self.db = tdr.FakeDb()
        self.clock = 1_700_000_000.0
        self.users = {}
        for uid, kind in (("ana", ADULT), ("tom", TEEN), ("kim", KID), ("kai", KID)):
            doc = _user(uid, kind)
            self.users[uid] = doc
            self.db.users.docs.append(doc)
        for a, b in (("ana", "tom"), ("ana", "kim"), ("kai", "kim"), ("kai", "tom")):
            self.db.friendships.docs.append({"user_a": min(a, b), "user_b": max(a, b)})

        async def resolver(token):
            return self.users.get(token.replace("tok_", ""))

        self.api, self.ws = tdr.dm_routes.make_dm_routers(lambda: None, resolver, self.db, tdr.friend_public)
        self.routes = {(r.method, r.path): r.endpoint for r in self.api.routes}
        self.ws_endpoint = next(r.endpoint for r in self.ws.routes if r.path == "/ws/dm")
        self.service = self.api.service
        self.service._clock = lambda: self.clock
        self.service._mono = lambda: self.clock
        self.tasks = []

    async def asyncTearDown(self):
        for t in self.tasks:
            t.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        tdr.realtime.hub.dm_relay = None
        tdr.cf._SHARED = None
        self._env.stop()

    async def test_teen_and_adult_friends_can_open_send_receive_list_and_read_history(self):
        opened = await self.open("ana", "tom")
        cid = opened["conversation_id"]
        self.assertEqual((await self.open("tom", "ana"))["conversation_id"], cid)       # aceeasi conversatie
        out = await self.send("ana", cid, "salut Tom")
        self.assertEqual(out["text"], "salut Tom")
        reply = await self.send("tom", cid, "salut Ana")
        self.assertEqual(reply["text"], "salut Ana")
        for uid in ("ana", "tom"):
            hist = await self.history(uid, cid)
            self.assertEqual(sorted(m["text"] for m in hist["messages"]), ["salut Ana", "salut Tom"])
            convs = (await self.call("GET", "/dm/conversations", uid))["conversations"]
            self.assertEqual([c["conversation_id"] for c in convs], [cid])
        self.assertEqual((await self.call("GET", "/dm/unread", "tom"))["unread"], 1)
        self.assertEqual((await self.call("GET", "/dm/unread", "ana"))["unread"], 1)

    async def test_protections_for_the_minor_side_are_kept_in_the_dm(self):
        cid = (await self.open("ana", "tom"))["conversation_id"]
        await self.send("ana", cid, "you are a badword")
        await self.send("tom", cid, "you are a badword")
        msgs = {m["sender_id"]: m for m in self.db.dm_messages.docs}
        self.assertTrue(msgs["ana"]["sender_adult"])
        self.assertEqual(msgs["ana"]["sender_tier"], CP.ADULT)
        self.assertFalse(msgs["tom"]["sender_adult"])
        self.assertEqual(msgs["tom"]["sender_tier"], CP.TIER_16_17)     # treapta vine din DB, nu din cerere
        self.assertIsNone(msgs["tom"]["raw"])                            # textul brut al unui minor NU se pastreaza
        # textul vazut de minor = varianta filtrata (nu vede textul brut al adultului)
        seen_by_teen = [m for m in (await self.history("tom", cid))["messages"] if m["sender_id"] == "ana"][0]
        self.assertEqual(seen_by_teen["text"], msgs["ana"]["safe"])

    async def test_age_fields_in_the_request_cannot_change_the_tier(self):
        # un client care se pretinde adult / pretinde ca destinatarul e adult: fara efect, tot server-side
        await self.refused(self.open("kai", "ana", age_category=ADULT, is_adult=True, age_band="18_plus"))   # kai = sub 16
        self.assertEqual(self.db.dm_conversations.docs, [])

    async def test_websocket_delivers_between_teen_and_adult_but_never_to_under_16(self):
        ws_ana, ws_tom, ws_kim = await self.connect("ana"), await self.connect("tom"), await self.connect("kim")
        cid = (await self.open("ana", "tom"))["conversation_id"]
        await self.send("ana", cid, "hei")
        await tdr.settle()
        self.assertEqual([m["message"]["text"] for m in ws_tom.of("dm")], ["hei"])
        await self.send("tom", cid, "ce faci")
        await tdr.settle()
        self.assertIn("ce faci", [m["message"]["text"] for m in ws_ana.of("dm")])
        self.assertEqual(ws_kim.of("dm"), [])
        # mesaj venit de la alt proces (Redis): doar peste granita care a ramas se opreste
        relay = tdr.realtime.hub.relay_remote
        await relay("dm_tom", {"t": "dm_x", "cid": cid, "id": "x1", "ts": 5, "sid": "ana", "adult": True, "tier": "adult_18",
                               "raw": "salut", "safe": "salut"})
        await relay("dm_kim", {"t": "dm_x", "cid": cid, "id": "x2", "ts": 6, "sid": "ana", "adult": True, "tier": "adult_18",
                               "raw": "salut", "safe": "salut"})
        await relay("dm_ana", {"t": "dm_x", "cid": cid, "id": "x3", "ts": 7, "sid": "kim", "adult": False, "tier": "under_16",
                               "raw": None, "safe": "salut"})
        await relay("dm_ana", {"t": "dm_x", "cid": cid, "id": "x4", "ts": 8, "sid": "tom", "adult": False,   # fara `tier` (proces vechi)
                               "raw": None, "safe": "salut vechi"})
        await tdr.settle()
        self.assertIn("salut", [m["message"]["text"] for m in ws_tom.of("dm")])
        self.assertEqual(ws_kim.of("dm"), [])
        # expeditor minor fara treapta in payload => fail-closed (sub 16) => nu ajunge la adult
        self.assertNotIn("salut vechi", [m["message"]["text"] for m in ws_ana.of("dm")])

    async def test_under_16_and_adult_stay_blocked_even_with_a_friendship(self):
        await self.refused(self.open("ana", "kim"))
        await self.refused(self.open("kim", "ana"))
        self.assertEqual((await self.call("GET", "/dm/conversations", "kim"))["conversations"], [])

    async def test_teen_and_under_16_dm_unchanged(self):
        cid = (await self.open("tom", "kai"))["conversation_id"]
        self.assertEqual((await self.send("kai", cid, "buna"))["text"], "buna")


# =============================================================================== grupuri
class Groups(tgap.Base):
    def setUp(self):
        super().setUp()
        for uid in ("teen1", "teen2"):
            self.env.db.users.docs.append(_doc(uid, TEEN))
        self.env.db.users.docs.append(_doc("kid1", KID))     # sub 16, cu acord parental

    async def test_teen_owned_group_adult_joins_and_both_chat(self):
        gid = await self.env.create("teen1")
        self.assertEqual(await self.env.join(gid, "adult1"), {"ok": True})
        self.assertEqual(await self.env.active(gid), {"teen1", "adult1"})
        await self.env.send(gid, "adult1", "salut din partea adultului")
        await self.env.send(gid, "teen1", "salut din partea elevului")
        for viewer in ("teen1", "adult1"):
            texts = [m["text"] for m in await self.env.read(gid, viewer)]
            self.assertEqual(len(texts), 2, viewer)
            self.assertTrue(all("salut" in t for t in texts))

    async def test_adult_owned_group_teen_joins_and_both_chat(self):
        gid = await self.env.create("adult1")
        await self.env.join(gid, "teen1")
        await self.env.join(gid, "teen2")
        await self.env.join(gid, "adult2")
        await self.env.send(gid, "teen1", "salut")
        await self.env.send(gid, "adult2", "bine ati venit")
        self.assertEqual(len(await self.env.read(gid, "adult1")), 2)
        self.assertEqual(len(await self.env.read(gid, "teen2")), 2)

    async def test_group_message_stores_server_side_tier_and_text_protection_stays(self):
        gid = await self.env.create("adult1")
        await self.env.join(gid, "teen1")
        await self.env.send(gid, "teen1", "mesaj teen")
        await self.env.send(gid, "adult1", "mesaj adult")
        stored = {d["user_id"]: d for d in self.env.db.group_chat_messages.docs}
        self.assertEqual(stored["teen1"]["sender_age_category"], CP.TIER_16_17)
        self.assertEqual(stored["adult1"]["sender_age_category"], CP.ADULT)
        self.assertFalse(stored["teen1"]["sender_adult"])             # textul teen-ului ramane filtrat pentru toti
        self.assertTrue(stored["adult1"]["sender_adult"])

    async def test_under_16_cannot_join_a_group_with_an_adult(self):
        g_adult = await self.env.create("adult1")
        await self.denied(self.env.join(g_adult, "kid1"), 403, CP.CODE_AGE_MISMATCH)
        # owner 16-17, dar cu un adult membru: un sub 16 nu mai poate intra
        g_teen = await self.env.create("teen1")
        await self.env.join(g_teen, "adult1")
        await self.denied(self.env.join(g_teen, "kid1"), 403, CP.CODE_AGE_MISMATCH)
        self.assertEqual(await self.env.active(g_teen), {"teen1", "adult1"})

    async def test_adult_cannot_join_a_group_that_has_an_under_16_member(self):
        gid = await self.env.create("teen1")
        await self.env.join(gid, "kid1")                                  # teen + sub 16: ca pana acum
        await self.denied(self.env.join(gid, "adult1"), 403, CP.CODE_AGE_MISMATCH)
        self.assertEqual(await self.env.active(gid), {"teen1", "kid1"})

    async def test_under_16_owned_group_rejects_adults(self):
        gid = await self.env.create("kid1")
        await self.denied(self.env.join(gid, "adult1"), 403, CP.CODE_AGE_MISMATCH)
        await self.env.join(gid, "teen1")                                  # teen + sub 16 ramane permis
        self.assertEqual(await self.env.active(gid), {"kid1", "teen1"})

    async def test_unverified_account_is_still_refused(self):
        self.env.db.users.docs.append({"user_id": "unv", "username": "unv", **AGE.AS.registration_fields(AGE._dob(17))})
        gid = await self.env.create("adult1")
        await self.denied(self.env.join(gid, "unv"), 403, CP.CODE_AGE_UNKNOWN)

    async def test_leave_and_rejoin_runs_the_check_again(self):
        gid = await self.env.create("adult1")
        await self.env.join(gid, "teen1")
        await self.env.leave(gid, "teen1")
        self.assertEqual(await self.env.join(gid, "teen1"), {"ok": True})
        await self.env.leave(gid, "teen1")
        # intre timp un sub 16 a ajuns in grup prin stare mostenita? nu: reintrarea unui teen ramane OK, a unui kid nu
        await self.denied(self.env.join(gid, "kid1"), 403, CP.CODE_AGE_MISMATCH)

    async def test_members_list_shows_teen_and_adult_to_each_other_but_hides_under_16_from_adults(self):
        gid = await self.env.create("teen1")
        await self.env.join(gid, "adult1")
        out = await self.env.ep("GET", "/{group_id}/members")(group_id=gid, current=self.env.user("adult1"))
        self.assertEqual({m["user_id"] for m in out["members"]}, {"teen1", "adult1"})
        # grup mostenit mixt: adultul nu vede sub-16, sub-16 nu vede adultul; teen-ul le vede pe amandoua
        self.env.raw_member(gid, "kid1")
        as_adult = await self.env.ep("GET", "/{group_id}/members")(group_id=gid, current=self.env.user("adult1"))
        self.assertNotIn("kid1", {m["user_id"] for m in as_adult["members"]})
        as_kid = await self.env.ep("GET", "/{group_id}/members")(group_id=gid, current=self.env.user("kid1"))
        self.assertNotIn("adult1", {m["user_id"] for m in as_kid["members"]})
        as_teen = await self.env.ep("GET", "/{group_id}/members")(group_id=gid, current=self.env.user("teen1"))
        self.assertEqual({m["user_id"] for m in as_teen["members"]}, {"teen1", "adult1", "kid1"})

    async def test_legacy_mixed_group_never_lets_under_16_and_adult_exchange_messages(self):
        gid = await self.env.create("teen1")
        await self.env.join(gid, "adult1")
        self.env.raw_member(gid, "kid1")                                   # stare mostenita/derivata: adult + sub 16
        await self.denied(self.env.send(gid, "adult1", "salut"), 403, CP.CODE_AGE_MISMATCH)
        await self.denied(self.env.send(gid, "kid1", "salut"), 403, CP.CODE_AGE_MISMATCH)
        self.assertEqual(self.env.db.group_chat_messages.docs, [])
        # mesajele deja stocate nu trec granita nici la citire
        now = datetime.now(timezone.utc)
        for i, (uid, extra) in enumerate((("adult1", {"sender_age_category": CP.ADULT}),
                                          ("kid1", {"sender_age_category": CP.TIER_UNDER_16}),
                                          ("teen1", {"sender_age_category": CP.TIER_16_17}))):
            self.env.db.group_chat_messages.docs.append({"message_id": f"m{i}", "group_id": gid, "user_id": uid,
                                                         "username": uid, "text": f"m{i}", "created_at": now, **extra})
        self.assertEqual({m["user_id"] for m in await self.env.read(gid, "adult1")}, {"adult1", "teen1"})
        self.assertEqual({m["user_id"] for m in await self.env.read(gid, "kid1")}, {"kid1", "teen1"})
        self.assertEqual({m["user_id"] for m in await self.env.read(gid, "teen1")}, {"adult1", "kid1", "teen1"})

    async def test_owner_and_admin_permissions_are_unchanged_in_a_mixed_16_18_group(self):
        gid = await self.env.create("adult1")
        for u in ("teen1", "teen2", "adult2"):
            await self.env.join(gid, u)
        post = lambda path, uid, **kw: self.env.ep("POST", path)(group_id=gid, current=self.env.user(uid), **kw)  # noqa: E731
        # owner-ul (adult) promoveaza un teen in admin si il poate retrograda
        self.assertEqual(await post("/{group_id}/members/{user_id}/promote", "adult1", user_id="teen1"), {"ok": True})
        # un teen admin NU poate face actiuni doar-pentru-owner (promote / ban), un membru simplu nu poate nimic
        for uid in ("teen1", "teen2", "adult2"):
            with self.assertRaises(HTTPException) as cm:
                await post("/{group_id}/members/{user_id}/promote", uid, user_id="teen2")
            self.assertEqual(cm.exception.status_code, 403, uid)
            with self.assertRaises(HTTPException) as cm:
                await post("/{group_id}/members/{user_id}/ban", uid, user_id="teen2")
            self.assertEqual(cm.exception.status_code, 403, uid)
        self.assertEqual(await post("/{group_id}/members/{user_id}/demote", "adult1", user_id="teen1"), {"ok": True})
        # owner-ul poate bloca un teen, iar acesta nu mai poate reintra; owner-ul nu poate fi atins
        self.assertEqual(await post("/{group_id}/members/{user_id}/ban", "adult1", user_id="teen2"), {"ok": True})
        await self.denied_http(self.env.join(gid, "teen2"), 403)
        with self.assertRaises(HTTPException):
            await post("/{group_id}/members/{user_id}/ban", "teen1", user_id="adult1")
        self.assertEqual(await self.env.active(gid), {"adult1", "teen1", "adult2"})
        roles = {d["user_id"]: d["role"] for d in self.env.db.group_members.docs}
        self.assertEqual(roles["adult1"], "owner")

    async def test_teen_owner_keeps_owner_powers_over_adult_members(self):
        gid = await self.env.create("teen1")
        await self.env.join(gid, "adult1")
        post = lambda path, uid, **kw: self.env.ep("POST", path)(group_id=gid, current=self.env.user(uid), **kw)  # noqa: E731
        self.assertEqual(await post("/{group_id}/members/{user_id}/promote", "teen1", user_id="adult1"), {"ok": True})
        self.assertEqual(await post("/{group_id}/members/{user_id}/ban", "teen1", user_id="adult1"), {"ok": True})

    async def denied_http(self, coro, status):
        with self.assertRaises(HTTPException) as cm:
            await coro
        self.assertEqual(cm.exception.status_code, status)


# =============================================================================== chat din joc
class _TierWorld(tc.World):
    """Ca World, dar cu contractul REAL al lui realtime: `recipient_ages` = treapta, `user_state` are `contact_tier`."""
    TIERS = {"adult": CP.ADULT, "teen": CP.TIER_16_17, "kid": CP.TIER_UNDER_16}

    async def user_state(self, uid):
        if uid not in self.age:
            return None
        tier = self.TIERS.get(self.age[uid])          # None = varsta necunoscuta/limitata (ca in realtime._chat_tier)
        cat = None if tier is None else (ADULT if tier == CP.ADULT else "under_18")
        return {"age_category": cat, "contact_tier": tier, "chat_muted_until": self.muted.get(uid)}

    async def recipient_ages(self, ids):
        return {i: self.TIERS.get(self.age.get(i)) for i in ids}


def _setup(*specs):
    w = _TierWorld()
    members = []
    for uid, kind in specs:
        w.age[uid] = kind
        members.append(tc.Member(uid, adult=(kind == "adult")))
    return w, tc.make_dispatcher(w), tc.Room(*members), members


class InGameChat(unittest.IsolatedAsyncioTestCase):
    async def test_adult_and_teen_exchange_messages_and_16plus_may_swear(self):
        # 16+ (aici adolescent 16-17) poate vedea/trimite injuraturi libere; sub 16 ramane filtrat (vezi test_threat_16plus.py)
        w, d, room, (a, t) = _setup(("a", "adult"), ("t", "teen"))
        await d.handle_chat(room, a, {"text": "you are a badword"})
        got = t.ws.of("chat")
        self.assertEqual(len(got), 1)
        self.assertEqual(got[0]["text"], "you are a badword")              # categoria "profanity": nu se mai mascheaza pentru 16+
        a.chat_limiter = tc.cc.ChatLimiter(mono=tc.Clock())
        await d.handle_chat(room, t, {"text": "salut adult"})
        self.assertEqual([m["text"] for m in a.ws.of("chat") if m["user_id"] == "t"], ["salut adult"])

    async def test_under_16_never_exchanges_with_an_adult_but_does_with_a_teen(self):
        w, d, room, (a, t, k) = _setup(("a", "adult"), ("t", "teen"), ("k", "kid"))
        await d.handle_chat(room, a, {"text": "salut tuturor"})
        self.assertEqual(len(t.ws.of("chat")), 1)
        self.assertEqual(k.ws.of("chat"), [])
        await d.handle_chat(room, k, {"text": "salut"})
        self.assertEqual(a.ws.of("chat")[-1]["user_id"], "a")            # doar ecoul propriu, nimic de la k
        self.assertEqual([m["user_id"] for m in t.ws.of("chat")], ["a", "k"])

    async def test_history_on_join_respects_the_tier_rule(self):
        w, d, room, (a, t, k) = _setup(("a", "adult"), ("t", "teen"), ("k", "kid"))
        await d.handle_chat(room, a, {"text": "mesaj adult"})
        t.chat_limiter = tc.cc.ChatLimiter(mono=tc.Clock())
        await d.handle_chat(room, t, {"text": "mesaj teen"})
        for uid, expected in (("t", {"a", "t"}), ("a", {"a", "t"}), ("k", {"t"})):
            late = tc.Member(f"late_{uid}")
            w.age[late.user_id] = {"t": "teen", "a": "adult", "k": "kid"}[uid]
            await d.on_join(room, late)
            self.assertEqual({m["user_id"] for m in late.ws.of("chat_history")[0]["messages"]}, expected, uid)

    async def test_remote_process_message_follows_the_same_rule(self):
        w, d, room, (a, t, k) = _setup(("a", "adult"), ("t", "teen"), ("k", "kid"))
        await d.relay_remote(room, {"id": "r1", "uid": "a", "un": "a", "ts": 1, "adult": True, "tier": "adult_18",
                                    "raw": "salut", "safe": "salut"})
        self.assertEqual(len(t.ws.of("chat")), 1)
        self.assertEqual(k.ws.of("chat"), [])

    async def test_unknown_age_still_cannot_chat(self):
        w, d, room, (a, u) = _setup(("a", "adult"), ("u", "unknown"))
        await d.handle_chat(room, u, {"text": "salut"})
        self.assertEqual(a.ws.of("chat"), [])
        self.assertEqual(u.ws.of("chat_error")[0]["code"], "age_restricted")


if __name__ == "__main__":
    unittest.main()
