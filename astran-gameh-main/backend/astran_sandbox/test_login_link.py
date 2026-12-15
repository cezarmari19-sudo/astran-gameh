"""Teste de securitate pentru loginul prin link. Ruleaza handler-ele REALE din server.py (extrase prin AST),
cu DB simulat si broker Google simulat. Rulare: python -m unittest astran_sandbox.test_login_link"""
import ast
import asyncio
import re
import secrets
import types
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from astran_sandbox import login_link
from astran_sandbox.ratelimit import SlidingWindowLimiter
from astran_sandbox.test_support_fakedb import FakeDB, DuplicateKeyError

SERVER = (Path(__file__).resolve().parent.parent / "server.py").read_text(encoding="utf-8")


class HTTPException(Exception):
    def __init__(self, status_code, detail=None, headers=None):
        super().__init__(detail)
        self.status_code, self.detail = status_code, detail


# broker simulat: fiecare session_id apartine unui cont Google
BROKER = {"sid-alice": "alice@e.com", "sid-bob": "bob@e.com", "sid-alice-2": "alice@e.com"}


class FakeClient:
    calls = []

    def __init__(self, **_): pass
    async def __aenter__(self): return self
    async def __aexit__(self, *_): return False

    async def get(self, url, headers):
        sid = headers["X-Session-ID"]
        FakeClient.calls.append(sid)
        await asyncio.sleep(0)
        email = BROKER.get(sid)
        return types.SimpleNamespace(status_code=200 if email else 401,
                                     json=lambda: {"email": email, "session_token": "broker-token"})


def load(db):
    wanted = {"google_session", "google_session_start"}
    nodes = [n for n in ast.parse(SERVER).body if isinstance(n, ast.AsyncFunctionDef) and n.name in wanted]
    for n in nodes:
        n.decorator_list = []
        for a in n.args.args:
            a.annotation = None

    async def bonus(_): pass
    g = {
        "db": db, "login_link": login_link, "DuplicateKeyError": DuplicateKeyError, "HTTPException": HTTPException,
        "httpx": types.SimpleNamespace(AsyncClient=FakeClient), "EMERGENT_AUTH_URL": "x", "secrets": secrets, "re": re,
        "now_utc": lambda: datetime.now(timezone.utc), "timedelta": timedelta, "_claim_welcome_bonus": bonus,
        "clean_image_ref": lambda v, **_: None, "_AVATAR_HTTPS_HOSTS": (), "_credentials_reset_marker": lambda: 0,
        "_user_public": lambda u: {"user_id": u["user_id"]}, "_client_ip": lambda r: r,
        "_too_many": lambda w: HTTPException(429, "too many"),
        "_session_start_limiter": SlidingWindowLimiter(20, 900), "_session_limiter": SlidingWindowLimiter(20, 900),
        "log": types.SimpleNamespace(error=lambda *a: None),
    }
    exec(compile(ast.Module(body=nodes, type_ignores=[]), "server.py", "exec"), g)
    return g


class LoginLink(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        FakeClient.calls = []
        self.db = FakeDB()
        await login_link.ensure_indexes(self.db)
        for n in ("alice", "bob"):
            await self.db.users.insert_one({"user_id": n, "email": f"{n}@e.com", "email_verified": True,
                                            "username": n, "display_name": n})
        self.s = load(self.db)

    async def start(self, previous=None):
        return await self.s["google_session_start"](types.SimpleNamespace(previous_verifier=previous), "1.1.1.1")

    async def finish(self, sid, a, ip="1.1.1.1", **extra):
        body = types.SimpleNamespace(session_id=sid, login_state=a.get("login_state"), verifier=a.get("verifier"), **extra)
        return await self.s["google_session"](body, ip)

    async def denied(self, sid, a, status=401, **extra):
        with self.assertRaises(HTTPException) as e:
            await self.finish(sid, a, **extra)
        self.assertEqual(e.exception.status_code, status)

    async def sessions(self):
        return await self.db.user_sessions.find({}).to_list(None)

    async def test_01_valid_link_logs_in_only_the_right_account(self):
        r = await self.finish("sid-alice", await self.start())
        self.assertEqual(r["user"]["user_id"], "alice")
        self.assertEqual([s["user_id"] for s in await self.sessions()], ["alice"])
        self.assertNotEqual(r["session_token"], "broker-token")

    async def test_02_modified_link_is_rejected(self):
        a = await self.start()
        await self.denied("sid-alice", {**a, "login_state": a["login_state"] + "x"})
        await self.denied("sid-bob", {})                      # linkul atacatorului, fara incercare locala
        await self.denied("sid-bob", {"login_state": a["login_state"], "verifier": "ghicit"})
        self.assertEqual(await self.sessions(), [])
        self.assertEqual(FakeClient.calls, [])

    async def test_03_04_user_id_and_email_from_client_are_ignored(self):
        r = await self.finish("sid-alice", await self.start(), user_id="bob", email="bob@e.com", username="bob")
        self.assertEqual(r["user"]["user_id"], "alice")

    async def test_05_expired_attempt_is_refused(self):
        a = await self.start()
        await self.db.login_attempts.update_one({}, {"$set": {"expires_at": datetime.now(timezone.utc) - timedelta(seconds=1)}})
        await self.denied("sid-alice", a)

    async def test_06_used_attempt_and_used_session_id_are_refused(self):
        a = await self.start()
        await self.finish("sid-alice", a)
        await self.denied("sid-alice-2", a)                   # aceeasi incercare
        await self.denied("sid-alice", await self.start())    # acelasi session_id, incercare noua
        self.assertEqual(len(await self.sessions()), 1)

    async def test_07_unknown_token_is_refused(self):
        await self.denied("sid-inexistent", await self.start())
        self.assertEqual(await self.sessions(), [])

    async def test_08_concurrent_requests_at_most_one_wins(self):
        a, b = await self.start(), await self.start()
        for attempts in ((a, a), (b, await self.start())):
            sid = "sid-alice" if attempts[0] is a else "sid-bob"
            res = await asyncio.gather(*(self.finish(sid, x) for x in attempts), return_exceptions=True)
            self.assertEqual(sum(isinstance(r, dict) for r in res), 1, res)
        self.assertEqual(len(await self.sessions()), 2)

    async def test_09_new_request_invalidates_previous(self):
        old = await self.start()
        new = await self.start(previous=old["verifier"])
        await self.denied("sid-alice", old)
        self.assertEqual((await self.finish("sid-alice", new))["user"]["user_id"], "alice")

    async def test_10_cannot_get_another_users_session(self):
        mine = await self.start()
        r = await self.finish("sid-bob", mine, user_id="alice", email="alice@e.com")
        self.assertEqual(r["user"]["user_id"], "bob")
        self.assertNotIn("alice", [s["user_id"] for s in await self.sessions()])

    async def test_attacker_link_against_victim_pending_login(self):
        victim, attacker = await self.start(), await self.start()
        # victima deschide linkul atacatorului: state-ul atacatorului + verifier-ul victimei
        await self.denied("sid-bob", {"login_state": attacker["login_state"], "verifier": victim["verifier"]})
        self.assertEqual(await self.sessions(), [])
        self.assertEqual((await self.finish("sid-alice", victim))["user"]["user_id"], "alice")

    async def test_secrets_stored_only_hashed(self):
        a = await self.start()
        dump = str(await self.db.login_attempts.find({}).to_list(None))
        self.assertNotIn(a["login_state"], dump)
        self.assertNotIn(a["verifier"], dump)

    async def test_rate_limit(self):
        for _ in range(20):
            await self.denied("sid-alice", {})
        await self.denied("sid-alice", {}, status=429)


if __name__ == "__main__":
    unittest.main()
