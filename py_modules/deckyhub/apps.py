"""The app list the frontend shows: registry entries plus the user's own repositories,
each with the version of the matching plugin installed in Decky Loader."""

import asyncio
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

import decky

from . import paths, provenance
from .registry import MAX_REMOTE_REGISTRY_BYTES
from .validation import MAX_CUSTOM_REPOS, REPOSITORY_NAME

TEMPLATE_REPOSITORIES = {"steamdeckhomebrew/decky-plugin-template"}


class AppsMixin:
    # Each plugin's (plugin.json, package.json or {}, repository), read once per scan. The repository is the one
    # DeckyHub staged these files from (provenance.py), else the one they declare, by its current listed address.
    def _scan_installed_plugins(self) -> list[tuple[dict, dict, str | None]]:
        plugins_dir = Path(decky.DECKY_HOME) / "plugins"
        scanned = []
        records = provenance.load()
        for manifest_path in plugins_dir.glob("*/plugin.json"):
            try:
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, json.JSONDecodeError):
                continue
            # Another plugin's broken manifest must not take the whole list down with it.
            if not isinstance(manifest, dict) or not isinstance(manifest.get("name", ""), str):
                continue
            try:
                package = json.loads((manifest_path.parent / "package.json").read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, json.JSONDecodeError):
                package = {}
            if not isinstance(package, dict):
                package = {}
            repo = provenance.source_of(records, manifest.get("name", ""), manifest_path.parent)
            repo = self._current_repository(repo or self._plugin_repository(manifest, package))
            scanned.append((manifest, package, repo))
        return scanned

    def _match_decky_plugin(
        self, rule: dict, installed_plugins: list[tuple[dict, dict, str | None]]
    ) -> tuple[dict, dict] | None:
        expected_repo = str(rule.get("repo", "")).casefold()
        matches = [
            (manifest, package)
            for manifest, package, repo in installed_plugins
            if expected_repo and repo == expected_repo
        ]
        return matches[0] if len(matches) == 1 else None

    def _decky_plugin_version(self, match: tuple[dict, dict] | None) -> str | None:
        if not match:
            return None
        manifest, package = match
        return str(manifest.get("version") or package.get("version") or "installed")

    def _plugin_repository(self, manifest: dict, package: dict) -> str | None:
        value = package.get("repository", manifest.get("repository"))
        if isinstance(value, dict):
            value = value.get("url")
        if not isinstance(value, str):
            return None
        match = re.fullmatch(
            r"(?:(?:git\+)?https://github\.com/|git@github\.com:|github:)([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?/?",
            value,
            re.IGNORECASE,
        )
        repo = (match.group(1) if match else value).removesuffix(".git")
        repo = repo.casefold() if REPOSITORY_NAME.fullmatch(repo) else None
        # Plugins made from Decky's template often keep its repository in package.json: that says nothing about them.
        return None if repo in TEMPLATE_REPOSITORIES else repo

    async def get_apps(self):
        installed_plugins = await asyncio.to_thread(self._scan_installed_plugins)
        result = self._apps_with_installed_plugins(installed_plugins)
        result["registryStatus"] = getattr(self, "registry_status", {"source": "unavailable", "updatedAt": None})
        return result

    def _apps_with_installed_plugins(self, installed_plugins: list) -> dict:
        apps = [*self.apps, *self._custom_apps()]
        name_counts = Counter(manifest.get("name", "").casefold() for manifest, _, _ in installed_plugins)
        installed = [None] * len(apps)
        # The installed plugin's own name, which Decky Loader's install_plugin
        # route needs to update it in place (see "Install update" on the cards).
        plugin_names = [None] * len(apps)
        unverified = [False] * len(apps)
        # For an installed plugin that couldn't be matched to its entry: the name Decky Loader knows it by,
        # when exactly one installed plugin is a candidate and no other carries that name, so removing it by
        # name can only remove it. Updates stay off; removing is the one thing still safe to offer.
        uninstall_names = [None] * len(apps)
        # True when the only copy this entry matches, by name, names another listed plugin's repository: it is
        # that card's, so installed lists leave this one out. The card keeps its warnings.
        elsewhere = [False] * len(apps)
        listed = {app["repo"].casefold() for app in apps if app.get("detect", {}).get("type") == "decky-plugin"}
        # For an unmatched copy that names a repository DeckyHub doesn't list: that repository, so the user can
        # be offered to track it (the frontend only offers a fork of this entry's).
        declared_repos = [None] * len(apps)
        trusted = self.settings.get("repoSettings", {})
        disabled = self._disabled_plugins()
        for index, app in enumerate(apps):
            if app.get("detect", {}).get("type") == "decky-plugin":
                rule = {**app["detect"], "repo": app["repo"]}
                match = self._match_decky_plugin(rule, installed_plugins)
                names = {name.casefold() for name in rule.get("names", [])}
                candidates = [
                    item
                    for item in installed_plugins
                    if item[0].get("name", "").casefold() in names or item[2] == app["repo"].casefold()
                ]
                name = match[0].get("name", "") if match else ""
                # Decky Loader targets plugins by manifest name, including names not listed in the registry.
                verified = bool(name) and name_counts[name.casefold()] == 1 and len(candidates) == 1
                unverified[index] = bool(candidates) and not verified
                own = candidates[0][0].get("name", "") if len(candidates) == 1 else ""
                if unverified[index] and own and name_counts[own.casefold()] == 1:
                    uninstall_names[index] = own
                    declared = self._current_repository(self._plugin_repository(*candidates[0][:2]))
                    if declared not in listed:
                        declared_repos[index] = declared
                # Unless the user chose to trust that this entry is the installed one.
                elsewhere[index] = (
                    bool(candidates)
                    and all(item[2] in listed - {app["repo"].casefold()} for item in candidates)
                    and not trusted.get(app["repo"], {}).get("trustedIdentity")
                )
                installed[index] = self._decky_plugin_version(match or (candidates[0][:2] if candidates else None))
                plugin_names[index] = name if verified else None
        decky.logger.info("Listed %d apps, %d installed", len(apps), sum(version is not None for version in installed))
        return {
            "apps": [
                {
                    **app,
                    "installedVersion": version,
                    "pluginName": name,
                    "identityUnverified": uncertain,
                    "uninstallName": uninstall_name,
                    # Switched off in Decky Loader: its updates are not tracked (hydrate in releases.ts).
                    "pluginDisabled": (name or uninstall_name) in disabled,
                    "installedElsewhere": other,
                    "declaredRepo": declared,
                    "latestVersion": None,
                    "publishedAt": None,
                    "releaseUrl": None,
                    "assets": [],
                    "updateAvailable": None,
                    "error": None,
                }
                for app, version, name, uncertain, uninstall_name, other, declared in zip(
                    apps, installed, plugin_names, unverified, uninstall_names, elsewhere, declared_repos
                )
            ]
        }

    def _disabled_plugins(self) -> set[str]:
        """The names Decky Loader has switched off (its own settings/loader.json)."""
        try:
            names = json.loads((Path(decky.DECKY_HOME) / "settings" / "loader.json").read_text(encoding="utf-8"))
            return {n for n in names.get("disabled_plugins", []) if isinstance(n, str)}
        except (OSError, ValueError, AttributeError):
            return set()

    def _remote_installed_plugins(self) -> list[dict]:
        scanned = self._scan_installed_plugins()
        apps = self._apps_with_installed_plugins(scanned)["apps"]
        disabled = self._disabled_plugins()
        rows = [
            {
                "id": app["id"],
                "name": app["name"],
                "repo": app["repo"],
                "version": app["installedVersion"],
                "pluginName": app["pluginName"],
                "identityUnverified": app["identityUnverified"],
                "disabled": app["pluginName"] in disabled,
            }
            for app in apps
            if app["installedVersion"] is not None
        ]
        represented = {row["pluginName"] for row in rows if row["pluginName"]}
        # A plugin the device can't verify can still be linked to its DeckyHub page (the link is all this is used for):
        # by its exact name when it is one registry plugin's name, and, when package.json does name a repository
        # (the template's counts as none), only if that repository is the registry plugin's too: name and repository.
        by_name: dict[str, dict | None] = {}
        for app in apps:
            for name in app.get("detect", {}).get("names", []):
                key = name.casefold()
                by_name[key] = app if key not in by_name else None
        for manifest, package, repo in scanned:
            name = manifest.get("name", "")
            if name not in represented:
                rows.append(
                    {
                        "id": None,
                        "pageId": self._page_id(by_name.get(name.casefold()), repo),
                        "name": name,
                        "repo": repo,
                        "version": self._decky_plugin_version((manifest, package)),
                        "pluginName": name,
                        "identityUnverified": True,
                        "disabled": name in disabled,
                    }
                )
        return rows

    @staticmethod
    def _page_id(app: dict | None, repo: str | None) -> str | None:
        if app and (repo is None or repo == app["repo"].casefold()):
            return app["id"]
        return None

    def _custom_apps(self) -> list[dict]:
        listed = {app["repo"].casefold() for app in self.apps}
        return [
            {
                # Hashed, not a character substitution: "ab-c/def" and "ab/c-def" must not collide.
                "id": f"custom-{hashlib.sha256(repo.casefold().encode()).hexdigest()[:16]}",
                "name": repo,
                "repo": repo,
                "category": "Custom",
                "detect": {"type": "decky-plugin", "repo": repo},
                "asset": {"include": [], "exclude": ["source"]},
            }
            for repo in self.settings["customRepos"]
            if repo.casefold() not in listed
        ]

    async def add_custom_repo(self, repo: str):
        repo = repo.strip()
        if not REPOSITORY_NAME.fullmatch(repo):
            decky.logger.error("Refused to add invalid repository %r", repo)
            raise ValueError("Repository must be owner/name")
        existing = {app["repo"].casefold() for app in self.apps} | {
            item.casefold() for item in self.settings["customRepos"]
        }
        if repo.casefold() in existing:
            return {"added": False, "repo": repo}
        if len(self.settings["customRepos"]) >= MAX_CUSTOM_REPOS:
            raise ValueError(f"You can track up to {MAX_CUSTOM_REPOS} repositories of your own")
        self.settings["customRepos"].append(repo)
        self._save_settings()
        decky.logger.info("Added repository %s", repo)
        return {"added": True, "repo": repo}

    async def remove_custom_repo(self, repo: str):
        repo = repo.strip()
        # Case-insensitive, like add/import; also drops the repo's saved channel/filter.
        stored = next((item for item in self.settings["customRepos"] if item.casefold() == repo.casefold()), None)
        if stored is None:
            return {"removed": False, "repo": repo}
        self.settings["customRepos"].remove(stored)
        self.settings.get("repoSettings", {}).pop(stored, None)
        self._save_settings()
        decky.logger.info("Removed repository %s", stored)
        return {"removed": True, "repo": repo}

    def _export_target(self, name: str) -> Path:
        target = Path(paths.DEFAULT_DOWNLOAD_DIR) / name
        target.parent.mkdir(parents=True, exist_ok=True)
        return self._next_name(target) if target.exists() else target

    async def export_custom_repos(self):
        target = await asyncio.to_thread(self._export_target, "DeckyHub-repositories.json")
        await asyncio.to_thread(
            target.write_text,
            json.dumps({"schemaVersion": 1, "repos": self.settings["customRepos"]}, indent=2),
            encoding="utf-8",
        )
        decky.logger.info("Exported %d repositories to %s", len(self.settings["customRepos"]), target)
        return {"path": str(target)}

    async def import_custom_repos(self, path: str):
        source = Path(path).resolve()
        user_home = paths.user_home()
        if source.suffix.lower() != ".json" or not source.is_relative_to(user_home):
            decky.logger.error("Refused to import %s: not a JSON file inside %s", source, user_home)
            raise ValueError("Choose a JSON file inside your home folder")
        # Read on Decky's event loop, so a huge file picked by mistake would stall every call.
        if source.is_file() and source.stat().st_size > MAX_REMOTE_REGISTRY_BYTES:
            decky.logger.error("Refused to import %s: larger than %d bytes", source, MAX_REMOTE_REGISTRY_BYTES)
            raise ValueError("Invalid repository export")
        try:
            payload = json.loads(source.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            decky.logger.error("Can't import %s: %s", source, error)
            raise ValueError("Invalid repository export") from error
        repos = payload.get("repos", []) if isinstance(payload, dict) else payload
        if not isinstance(repos, list):
            decky.logger.error("Can't import %s: no repository list", source)
            raise ValueError("Invalid repository export")
        existing = {app["repo"].casefold() for app in self.apps} | {
            repo.casefold() for repo in self.settings["customRepos"]
        }
        added = []
        room = MAX_CUSTOM_REPOS - len(self.settings["customRepos"])
        for repo in repos:
            if len(added) >= room:
                break
            if isinstance(repo, str) and REPOSITORY_NAME.fullmatch(repo) and repo.casefold() not in existing:
                existing.add(repo.casefold())
                added.append(repo)
        if added:
            self.settings["customRepos"].extend(added)
            self._save_settings()
        decky.logger.info("Imported %s from %s", added or "nothing new", source)
        return {"added": added}
