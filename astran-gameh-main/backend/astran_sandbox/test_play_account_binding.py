"""GooglePlayProvider.verify (din server.py, extras cu ast): achizitia apartine contului care a platit."""
import ast
import asyncio
import os
import pathlib
import unittest
from types import SimpleNamespace as NS

SRC = (pathlib.Path(__file__).parents[1] / "server.py").read_text(encoding="utf-8")


def verify(owner, user_id):
    cls = next(n for n in ast.parse(SRC).body if getattr(n, "name", "") == "GooglePlayProvider")
    fn = next(n for n in cls.body if getattr(n, "name", "") == "verify")
    fn.returns = None
    for a in fn.args.args:
        a.annotation = None
    data = {"purchaseState": 0, **({"obfuscatedExternalAccountId": owner} if owner else {})}

    class Client:
        def __init__(self, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, *a, **k): return NS(status_code=200, json=lambda: data)

    async def none(*a, **k):
        return None

    async def token():
        return "t"

    ns = {"os": NS(environ={"GOOGLE_PLAY_PACKAGE_NAME": "x"}), "_google_access_token": token,
          "httpx": NS(AsyncClient=Client), "db": NS(payment_reversed_refs=NS(find_one=none)),
          "VerifyResult": lambda ok, **k: NS(ok=ok, **k), "log": NS(error=print)}
    exec(compile(ast.Module([fn], []), "server.py", "exec"), ns)
    return asyncio.run(ns["verify"](None, "tok", {"package_id": "p"}, {"user_id": user_id}))


class Binding(unittest.TestCase):
    def test_owner(self):
        self.assertTrue(verify("a", "a").ok)

    def test_other_account_refused_but_retryable(self):
        r = verify("a", "b")
        self.assertFalse(r.ok)
        self.assertTrue(r.transient)

    def test_old_app_without_id(self):
        self.assertTrue(verify(None, "b").ok)


if __name__ == "__main__":
    unittest.main()
