"""A listed plugin whose GitHub repository was renamed or moved: its installed copies, settings and downloads."""

import asyncio
import json
import logging
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

sys.modules.setdefault("decky", types.SimpleNamespace(logger=logging.getLogger("decky-test")))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "py_modules"))

from deckyhub import provenance, registry

from main import Plugin


def entry(repo: str, *names: str) -> dict:
    return {
        "id": repo,
        "name": repo,
        "repo": repo,
        "category": "Test",
        "detect": {"type": "decky-plugin", "names": list(names)},
        "asset": {"include": [], "exclude": []},
    }


class RenamedRepositoryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        for target, attribute, value in (
            (sys.modules["decky"], "DECKY_HOME", str(self.home)),
            (sys.modules["decky"], "DECKY_PLUGIN_SETTINGS_DIR", str(self.home / "settings")),
            (registry, "fetch_official_registry", self.fetch_official),
        ):
            patcher = patch.object(target, attribute, value, create=True)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.listed = [entry("chebmann/AirDeck", "AirDeck")]
        self.stats = {"chebmann/airdeck": {"formerRepos": ["matthieupoupin3704-alt/airdeck"]}}
        self.asked = []

    def fetch_official(self, url):
        return self.listed, json.dumps({"schemaVersion": 1, "apps": self.listed})

    def fetch_text(self, url):
        self.asked.append(url)
        if isinstance(self.stats, Exception):
            raise self.stats
        return json.dumps({"plugins": self.stats})

    def plugin(self, **settings) -> Plugin:
        plugin = Plugin()
        plugin.settings_path = self.home / "settings" / "settings.json"
        plugin.settings = {"customRepos": [], "customRegistries": [], "repoSettings": {}, **settings}
        plugin.apps = []
        return self.refresh(plugin)

    def refresh(self, plugin: Plugin) -> Plugin:
        with patch.object(registry, "_fetch_text", self.fetch_text):
            asyncio.run(plugin.refresh_registry())
        return plugin

    def install(self, declares: str | None):
        folder = self.home / "plugins" / "AirDeck"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "plugin.json").write_text(json.dumps({"name": "AirDeck", "version": "0.2.0"}), encoding="utf-8")
        package = {"repository": f"https://github.com/{declares}"} if declares else {}
        (folder / "package.json").write_text(json.dumps(package), encoding="utf-8")

    def apps(self, plugin: Plugin) -> dict:
        return {app["repo"]: app for app in asyncio.run(plugin.get_apps())["apps"]}

    def test_a_copy_that_declares_the_old_address_is_matched(self):
        self.install("matthieupoupin3704-alt/AirDeck")
        app = self.apps(self.plugin())["chebmann/AirDeck"]
        self.assertEqual((app["pluginName"], app["installedVersion"]), ("AirDeck", "0.2.0"))
        self.assertFalse(app["identityUnverified"])

    def test_a_copy_recorded_under_the_old_address_is_matched(self):
        self.install(None)
        plugin = self.plugin()
        self.assertTrue(self.apps(plugin)["chebmann/AirDeck"]["identityUnverified"])
        with patch.object(provenance, "source_of", return_value="matthieupoupin3704-alt/airdeck"):
            self.assertFalse(self.apps(plugin)["chebmann/AirDeck"]["identityUnverified"])
            [row] = plugin._remote_installed_plugins()
        self.assertEqual((row["id"], row["identityUnverified"]), ("chebmann/AirDeck", False))

    def test_an_old_address_that_is_listed_itself_is_never_another_entrys(self):
        self.install("matthieupoupin3704-alt/AirDeck")
        old = "Matthieupoupin3704-alt/AirDeck"
        custom = self.plugin(customRepos=[old])
        self.listed.append(entry(old))
        for plugin in (custom, self.plugin()):
            apps = self.apps(plugin)
            self.assertEqual(apps[old]["pluginName"], "AirDeck")
            self.assertIsNone(apps["chebmann/AirDeck"]["pluginName"])
            self.assertTrue(apps["chebmann/AirDeck"]["installedElsewhere"])

    def test_an_address_of_an_unlisted_repository_changes_nothing(self):
        self.install("matthieupoupin3704-alt/AirDeck")
        self.stats = {"gone/plugin": {"formerRepos": ["matthieupoupin3704-alt/airdeck"]}}
        app = self.apps(self.plugin())["chebmann/AirDeck"]
        self.assertTrue(app["identityUnverified"])
        self.assertEqual(app["declaredRepo"], "matthieupoupin3704-alt/airdeck")

    def test_only_clear_well_formed_addresses_are_read(self):
        plugins = {
            "o/a": {"formerRepos": ["Old/A", "both/claim", "../..", 7]},
            "o/b": {"formerRepos": ["both/claim"]},
            "o/c": {"formerRepos": "old/c"},
            "o/d": {},
            "o/e": None,
        }
        self.assertEqual(registry.former_repos(plugins), {"old/a": "o/a"})
        for broken in (None, [], {}):
            with self.assertRaises(ValueError):
                registry.former_repos(broken)

    def test_the_last_known_addresses_survive_a_failed_download_and_a_restart(self):
        known = self.plugin().former_repos
        self.assertEqual(known, {"matthieupoupin3704-alt/airdeck": "chebmann/airdeck"})
        for failure in (URLError("offline"), {}):
            self.stats = failure
            self.assertEqual(self.plugin().former_repos, known)
        self.assertEqual(Plugin()._load_former_repos(network=False), known)
        cache = self.home / "settings" / registry.FORMER_REPOS_FILE
        for broken in ("{", "[]", '{"old/a": 7}'):
            cache.write_text(broken, encoding="utf-8")
            self.assertEqual(Plugin()._load_former_repos(network=False), {})

    def test_the_prerelease_channel_reads_its_own_file_first(self):
        self.plugin(registryChannel="prerelease")
        self.assertEqual(self.asked, [registry.PRERELEASE_STATS_URL])
        self.asked, self.stats = [], URLError("offline")
        self.plugin(registryChannel="prerelease")
        self.assertEqual(self.asked, [registry.PRERELEASE_STATS_URL, registry.STATS_URL])

    def test_open_pages_reload_when_only_the_old_addresses_changed(self):
        events = []

        async def emit(event):
            events.append(event)

        plugin = self.plugin()
        self.stats = {"chebmann/airdeck": {"formerRepos": ["older/airdeck"]}}
        with (
            patch.object(registry, "_fetch_text", self.fetch_text),
            patch.object(sys.modules["decky"], "emit", emit, create=True),
        ):
            asyncio.run(plugin._refresh_registry_in_background())
            asyncio.run(plugin._refresh_registry_in_background())
        self.assertEqual(events, ["registry_updated"])

    def test_the_users_choices_follow_the_plugin(self):
        old = {"channel": "prerelease", "pinVersion": "v1", "trustedIdentity": "AirDeck"}
        self.listed.append(entry("Flexlug/decky-controller"))
        plugin = self.plugin(
            repoSettings={
                "matthieupoupin3704-alt/AirDeck": old,
                "flexlug/decky-controller": {"channel": "prerelease"},
                "un/listed": {"channel": "stable"},
            }
        )
        saved = json.loads(plugin.settings_path.read_text(encoding="utf-8"))["repoSettings"]
        self.assertEqual(saved["chebmann/AirDeck"], old)
        self.assertEqual(saved["Flexlug/decky-controller"], {"channel": "prerelease"})
        self.assertEqual(len(saved), 5)
        # A choice made under the new address is never replaced by the old one.
        plugin.settings["repoSettings"]["chebmann/AirDeck"] = {"channel": "stable"}
        self.refresh(plugin)
        self.assertEqual(plugin.settings["repoSettings"]["chebmann/AirDeck"], {"channel": "stable"})

    def test_a_tracked_old_address_keeps_its_choices_to_itself(self):
        old = "matthieupoupin3704-alt/AirDeck"
        plugin = self.plugin(customRepos=[old], repoSettings={old: {"channel": "prerelease"}})
        self.assertEqual(list(plugin.settings["repoSettings"]), [old])

    def test_a_download_ignores_letter_case_in_the_repository_only(self):
        def check(url, repo="flexlug/decky-controller"):
            return Plugin._validate_download_asset({"name": "a.zip", "url": url}, repo)

        base = "https://github.com/Flexlug/decky-controller/releases/download/v1"
        self.assertEqual(check(f"{base}/a.zip"), "a.zip")
        for url in (
            "https://github.com/Flexlug/decky-controller2/releases/download/v1/a.zip",
            "https://github.com/Other/decky-controller/releases/download/v1/a.zip",
            "https://github.com/flexlug/decky-controller/Releases/Download/v1/a.zip",
            "https://github.com.evil.test/flexlug/decky-controller/releases/download/v1/a.zip",
            # The Kelvin sign is "k" to Unicode, not to GitHub.
            "https://github.com/flexlug/dec\u212ay-controller/releases/download/v1/a.zip",
            f"{base}/../../../../other/repo/a.zip",
            f"{base}/%2e%2e/a.zip",
            f"{base}\\a.zip",
        ):
            with self.subTest(url=url), self.assertRaises(ValueError):
                check(url)
        # A dot in the name is a dot, not any character.
        with self.assertRaises(ValueError):
            check("https://github.com/o/aXb/releases/download/v1/a.zip", "o/a.b")


if __name__ == "__main__":
    unittest.main()
