import asyncio
import hashlib
import io
import json
import logging
import sys
import tempfile
import time
import types
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

sys.modules.setdefault("decky", types.SimpleNamespace(logger=logging.getLogger("decky-test")))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "py_modules"))
from deckyhub import provenance

from main import Plugin

FILES = {
    "plugin.json": json.dumps({"name": "CSS Loader"}),
    "package.json": json.dumps({"repository": "https://github.com/old/owner"}),
    "main.py": "print(1)",
    "dist/index.js": "export default 1",
    "bin/backend": "binary",
}


def release(files: dict) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as bundle:
        for name, text in files.items():
            bundle.writestr(f"Plugin/{name}", text)
    return buffer.getvalue()


class ProvenanceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        for attribute, path in (
            ("DECKY_HOME", self.home),
            ("DECKY_PLUGIN_SETTINGS_DIR", self.home / "settings"),
            ("DECKY_PLUGIN_RUNTIME_DIR", self.home / "runtime"),
        ):
            patcher = patch.object(sys.modules["decky"], attribute, str(path), create=True)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.folder = self.home / "plugins" / "Plugin"

    def install(self, files: dict):
        for name, text in files.items():
            path = self.folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(text.encode())

    def stage(self, files: dict, repo: str):
        data = release(files)
        asset = {
            "name": "a.zip",
            "url": f"https://github.com/{repo}/releases/download/v1/a.zip",
            "sha256": hashlib.sha256(data).hexdigest(),
        }
        plugin = Plugin()
        plugin.downloads = {}
        plugin.cancelled = set()
        with patch.object(plugin, "_download_with_urllib", side_effect=lambda job, asset, temp: temp.write_bytes(data)):
            self.assertIn("path", asyncio.run(plugin.stage_install(asset, repo)))

    def scanned_repo(self):
        [(_, _, repo)] = Plugin()._scan_installed_plugins()
        return repo

    def test_installed_files_are_recognised_as_the_staged_release(self):
        self.install(FILES)
        self.assertEqual(self.scanned_repo(), "old/owner")
        self.stage(FILES, "Fork/Project")
        self.assertEqual(self.scanned_repo(), "fork/project")
        # A binary the plugin replaces later is no sign of another source.
        self.install({"bin/backend": "downloaded again"})
        self.assertEqual(self.scanned_repo(), "fork/project")
        # Changed code is: back to what the copy declares.
        self.install({"dist/index.js": "something else"})
        self.assertEqual(self.scanned_repo(), "old/owner")

    def test_two_releases_staged_at_once_are_both_recorded(self):
        archives = []
        for name in ("One", "Two"):
            archive = self.home / f"{name}.zip"
            archive.write_bytes(release({**FILES, "plugin.json": json.dumps({"name": name})}))
            archives.append(archive)
        load = provenance.load

        def slow_load():
            records = load()
            time.sleep(0.05)  # Long enough for the other thread to read the same, older file.
            return records

        with patch.object(provenance, "load", slow_load), ThreadPoolExecutor(2) as pool:
            list(pool.map(lambda archive: provenance.remember(archive, "o/r"), archives))
        self.assertEqual(sorted(provenance.load()), ["one", "two"])

    def test_a_declined_install_changes_nothing(self):
        self.install(FILES)
        self.stage(FILES, "fork/project")
        self.stage({**FILES, "main.py": "print(2)"}, "other/project")
        self.assertEqual(self.scanned_repo(), "fork/project")

    def test_a_release_without_code_or_a_broken_record_is_ignored(self):
        metadata = {name: FILES[name] for name in ("plugin.json", "package.json")}
        self.install(metadata)
        with self.assertLogs("decky-test", "INFO") as logged:
            self.stage(metadata, "fork/project")
        self.assertIn("Not recording", " ".join(logged.output))
        self.assertEqual(provenance.load(), {})
        for broken in ("not json", '{"css loader": [{"repo": 1}]}', '{"css loader": 3}'):
            (self.home / "settings").mkdir(exist_ok=True)
            (self.home / "settings" / provenance.FILE).write_text(broken, encoding="utf-8")
            self.assertEqual(self.scanned_repo(), "old/owner", broken)


if __name__ == "__main__":
    unittest.main()
