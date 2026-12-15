"""Codurile de email (verificare / resetare parola) se folosesc o singura data, si la cereri simultane."""
import asyncio
import unittest

from astran_sandbox import email_verification as ev
from astran_sandbox.test_support_fakedb import FakeDB


class CodeSingleUse(unittest.IsolatedAsyncioTestCase):
    async def test_concurrent_same_code_only_one_wins(self):
        db = FakeDB()
        code = await ev.issue(db, "alice", "alice@e.com", collection="password_resets")
        res = await asyncio.gather(
            *(ev.verify(db, "alice", "alice@e.com", code, collection="password_resets") for _ in range(4)),
            return_exceptions=True)
        self.assertEqual(sum(r is None for r in res), 1, res)
        self.assertTrue(all(r is None or isinstance(r, ev.VerificationError) for r in res), res)


if __name__ == "__main__":
    unittest.main()
