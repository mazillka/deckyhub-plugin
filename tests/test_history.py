import json
import logging
import sys
import tempfile
import types
import unittest
from pathlib import Path

sys.modules.setdefault("decky", types.SimpleNamespace(logger=logging.getLogger("decky-test")))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "py_modules"))
from deckyhub import history  # noqa: E402


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        home = Path(self.temp.name) / "homebrew"
        self.own = home / "settings" / "DeckyHub"
        self.own.mkdir(parents=True)
        plugin = home / "plugins" / "Some Plugin"
        plugin.mkdir(parents=True)
        (plugin / "plugin.json").write_text(json.dumps({"name": "Some Plugin", "version": "1.0.0"}), encoding="utf-8")
        decky = sys.modules["decky"]
        self.originals = {key: getattr(decky, key, None) for key in ("DECKY_HOME", "DECKY_PLUGIN_SETTINGS_DIR")}
        decky.DECKY_HOME = str(home)
        decky.DECKY_PLUGIN_SETTINGS_DIR = str(self.own)

    def tearDown(self):
        decky = sys.modules["decky"]
        for key, value in self.originals.items():
            if value is None:
                delattr(decky, key)
            else:
                setattr(decky, key, value)
        self.temp.cleanup()

    def test_an_update_records_the_version_it_replaces_and_waits_for_decky_to_finish(self):
        self.assertTrue(history.record("update", "Some Plugin", "owner/some", "v1.1.0"))
        (entry,) = history._load()
        self.assertEqual((entry["from"], entry["to"], entry["finished"]), ("1.0.0", "v1.1.0", False))
        self.assertTrue(history.finish("Some Plugin"))
        self.assertTrue(history._load()[0]["finished"])
        self.assertFalse(history.finish("Some Plugin"))

    def test_a_removal_is_finished_at_once_and_an_unknown_action_is_refused(self):
        self.assertTrue(history.record("remove", "Some Plugin", "", None))
        self.assertTrue(history._load()[0]["finished"])
        self.assertFalse(history.record("explode", "Some Plugin", "", None))
        self.assertEqual(len(history._load()), 1)

    def test_only_the_newest_entries_are_kept(self):
        for _ in range(history.KEEP + 5):
            history.record("install", "Other", "owner/other", "v1")
        self.assertEqual(len(history._load()), history.KEEP)

    def test_a_damaged_file_reads_as_empty(self):
        (self.own / history.FILE).write_text("{not json", encoding="utf-8")
        self.assertEqual(history._load(), [])


if __name__ == "__main__":
    unittest.main()
