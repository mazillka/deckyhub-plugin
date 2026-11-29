import json
import logging
import os
import sys
import types
import unittest
from pathlib import Path

sys.modules.setdefault("decky", types.SimpleNamespace(logger=logging.getLogger("decky-test")))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "py_modules"))
from deckyhub.registry import parse_registry

# The registry lives in mazillka/deckyhub-registry, whose CI points DECKYHUB_REGISTRY
# at its apps.json; without it (this repo's own CI) the test is skipped.
REGISTRY = os.environ.get("DECKYHUB_REGISTRY")

# Every released DeckyHub reads registry/apps.json from main (in mazillka/deckyhub-registry,
# or this repo for releases from before the move), so this pins what
# schemaVersion 1 means. If this test fails on your change:
# - adding an optional key older versions can safely ignore -> add it to OPTIONAL;
# - anything else (renaming, retyping, removing, new required meaning) -> bump
#   schemaVersion instead, so older versions reject it and keep their own list.
REQUIRED = {"id": str, "name": str, "repo": str, "category": str, "detect": dict, "asset": dict}
OPTIONAL = {
    "description": str,
    "releaseTagInclude": str,
    "knownIssues": list,
    "upstream": str,
    "store": bool,
    "githubUpdates": bool,
}


def _string_list(value) -> bool:
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


@unittest.skipUnless(REGISTRY, "set DECKYHUB_REGISTRY to a registry/apps.json")
class RegistrySchemaV1Tests(unittest.TestCase):
    def setUp(self):
        self.payload = json.loads(Path(REGISTRY).read_text(encoding="utf-8"))
        self.apps = self.payload["apps"]

    def test_is_schema_version_1(self):
        self.assertEqual(self.payload["schemaVersion"], 1)
        self.assertEqual(set(self.payload), {"schemaVersion", "apps"})

    def test_no_entry_is_silently_dropped_by_the_parser(self):
        self.assertEqual(len(parse_registry(self.payload)), len(self.apps))

    def test_entries_match_the_v1_shape(self):
        for app in self.apps:
            with self.subTest(app=app.get("id")):
                self.assertLessEqual(set(REQUIRED), set(app), "missing required key")
                self.assertLessEqual(
                    set(app), set(REQUIRED) | set(OPTIONAL), "unknown key - see the note at the top of this file"
                )
                for key, kind in {**REQUIRED, **OPTIONAL}.items():
                    if key in app:
                        self.assertIsInstance(app[key], kind, key)
                self.assertEqual(app["repo"].count("/"), 1)
                self.assertEqual(set(app["detect"]), {"type", "names"})
                self.assertEqual(app["detect"]["type"], "decky-plugin")
                self.assertTrue(app["detect"]["names"] and _string_list(app["detect"]["names"]))
                self.assertEqual(set(app["asset"]), {"include", "exclude"})
                for issue in app.get("knownIssues", []):
                    self.assertEqual(set(issue), {"title", "url"})
                    self.assertTrue(issue["title"] and issue["url"].startswith("https://"))
                    # DeckyHub cuts longer titles off (known_issues in py_modules/deckyhub/registry.py).
                    self.assertLessEqual(len(issue["title"]), 200, "knownIssues title over 200 characters")
                self.assertTrue(_string_list(app["asset"]["include"]) and _string_list(app["asset"]["exclude"]))

    def test_ids_and_repos_are_unique(self):
        self.assertEqual(len({app["id"] for app in self.apps}), len(self.apps))
        self.assertEqual(len({app["repo"].casefold() for app in self.apps}), len(self.apps))


if __name__ == "__main__":
    unittest.main()
