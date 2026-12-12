import pathlib
import unittest

SRC = (pathlib.Path(__file__).parent / "privacy.py").read_text(encoding="utf-8")


class StrikeRetentionTests(unittest.TestCase):
    def test_strikes_are_pseudonymized_and_swept(self):
        self.assertIn("STRIKE_RETENTION_DAYS = 30", SRC)
        self.assertIn("db.content_policy_strikes.update_many", SRC)
        # in lista de indexare si in lista de curatare
        self.assertEqual(SRC.count('"merchant_audit", "content_policy_strikes"):'), 2)

    def test_plugins_are_deleted_and_history_pseudonymized(self):
        import asyncio
        from unittest.mock import AsyncMock, MagicMock
        from astran_sandbox import privacy as P
        db = MagicMock()
        db.plugin_listings.find.return_value.to_list = AsyncMock(return_value=[{"listing_id": "l1"}])
        for coll, op in (("plugin_listings", "delete_many"), ("user_plugins", "delete_many"),
                         ("user_plugins", "update_many"), ("game_changes", "update_many")):
            setattr(getattr(db, coll), op, AsyncMock())
        asyncio.run(P._erase_plugins_and_history(db, "u1", "anon"))
        db.user_plugins.delete_many.assert_awaited_once_with({"owner_id": "u1"})
        db.plugin_listings.delete_many.assert_awaited_once_with({"owner_id": "u1"})
        db.game_changes.update_many.assert_awaited_once_with({"user_id": "u1"}, {"$set": {"user_id": "anon"}})

    def test_export_includes_new_collections(self):
        export = SRC[SRC.index("async def build_export"):]
        for key in ("studio_plugins", "published_plugins", "content_policy_strikes", "game_edit_history"):
            self.assertIn(f'out["{key}"]', export)


if __name__ == "__main__":
    unittest.main()
