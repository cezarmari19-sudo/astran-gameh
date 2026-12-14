"""RedisBridge (din realtime.py, extras cu ast) cu un pubsub fals care imita redis-py: listen() iese fara abonamente."""
import ast
import asyncio
import json
import logging
import pathlib
import unittest
from typing import Awaitable, Callable, Optional

SRC = (pathlib.Path(__file__).parents[1] / "realtime.py").read_text(encoding="utf-8")


class PubSub:
    def __init__(self):
        self.channels, self.queue = set(), asyncio.Queue()

    async def subscribe(self, c):
        self.channels.add(c)

    async def listen(self):
        while self.channels:
            yield await self.queue.get()


class Delivery(unittest.TestCase):
    def test_remote_message_arrives_after_later_subscribe(self):
        async def run():
            ps, got = PubSub(), []

            class Client:
                async def ping(self): pass
                def pubsub(self): return ps

            ns = {"asyncio": asyncio, "json": json, "PROCESS_ID": "me", "log": logging.getLogger("t"),
                  "Optional": Optional, "Callable": Callable, "Awaitable": Awaitable,
                  "redis_asyncio": type("R", (), {"from_url": staticmethod(lambda *a, **k: Client())})}
            cls = next(n for n in ast.parse(SRC).body if getattr(n, "name", "") == "RedisBridge")
            exec(compile(ast.Module([cls], []), "realtime.py", "exec"), ns)
            b = ns["RedisBridge"]("redis://x")

            async def on(i, p):
                got.append(i)

            b.on_remote_message = on
            await b.connect()
            await asyncio.sleep(0.01)
            await b.ensure_subscribed("inst_1")
            await ps.queue.put({"type": "message", "channel": "astran:realtime:inst_1",
                                "data": json.dumps({"origin": "other", "payload": {}})})
            await asyncio.sleep(0.01)
            b._listen_task.cancel()
            return got

        self.assertEqual(asyncio.run(run()), ["inst_1"])


if __name__ == "__main__":
    unittest.main()
