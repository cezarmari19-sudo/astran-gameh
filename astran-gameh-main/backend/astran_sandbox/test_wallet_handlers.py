"""Ruleaza handlerele reale din server.py (extrase cu ast), cu dependinte false."""
import ast
import asyncio
import pathlib
import unittest
from types import SimpleNamespace as NS

SRC = (pathlib.Path(__file__).parents[1] / "server.py").read_text(encoding="utf-8")


class HTTPError(Exception):
    def __init__(self, status_code, detail=None):
        self.status_code = status_code


def load(name, **ns):
    fn = next(n for n in ast.parse(SRC).body if getattr(n, "name", "") == name)
    fn.decorator_list, fn.returns = [], None
    for a in fn.args.args:
        a.annotation = None
    fn.args.defaults = []
    ns["HTTPException"] = HTTPError
    exec(compile(ast.Module([fn], []), "server.py", "exec"), ns)
    return ns[name]


def returning(value):
    async def f(*a, **k):
        return value
    return f


class TransferKeyReuse(unittest.TestCase):
    def call(self, amount):
        old = {"counterparty_id": "b", "amount": 10}
        db = NS(users=NS(find_one=returning({"user_id": "b"})), astran_ledger=NS(find_one=returning(old)))
        fn = load("transfer_astrans", db=db, _transfer_limiter=NS(hit=lambda u: None),
                  ENT=NS(transfer_allowed=lambda *a, **k: NS(allowed=True), F_TRANSFER="t"),
                  MOD=NS(account_block=lambda u: None), account_reauth=NS(require=returning(None)))
        body = NS(recipient_user_id="b", amount=amount, idempotency_key="k", account_password=None)
        return asyncio.run(fn(body, {"user_id": "a"}))

    def test_same_transfer_is_idempotent(self):
        self.assertTrue(self.call(10)["idempotent"])

    def test_different_amount_is_refused(self):
        with self.assertRaises(HTTPError) as c:
            self.call(99)
        self.assertEqual(c.exception.status_code, 409)


class StripeCheckoutRelease(unittest.TestCase):
    def test_failed_call_releases_checkout(self):
        updates = []

        async def update_one(flt, upd):
            updates.append(upd)
            return NS(matched_count=1)

        class Client:
            def __init__(self, **k): pass
            async def __aenter__(self): return self
            async def __aexit__(self, *a): return False
            async def post(self, *a, **k): raise OSError("down")

        cfg = {"packages": [{"package_id": "p", "price": 5}]}
        fn = load("stripe_create_intent",
                  db=NS(platform_config=NS(find_one=returning(cfg)), consumer_checkouts=NS(update_one=update_one)),
                  account_reauth=NS(require=returning(None)), ENT=NS(F_REAL_MONEY="m"),
                  _stripe_intent_limiter=NS(hit=lambda u: None),
                  os=NS(environ={"STRIPE_SECRET_KEY": "x"}),
                  CONS=NS(require_checkout=returning(NS(checkout={"checkout_id": "c"})), ConsumerError=ValueError),
                  httpx=NS(AsyncClient=Client), log=NS(error=lambda *a: None), now_utc=lambda: 1)
        with self.assertRaises(HTTPError):
            asyncio.run(fn(NS(package_id="p", checkout_id="c", account_password=None), {"user_id": "a"}))
        self.assertIn("$unset", updates[-1])


if __name__ == "__main__":
    unittest.main()
