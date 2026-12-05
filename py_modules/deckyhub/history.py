"""A local list of the changes DeckyHub handed to Decky Loader: what, when, and from which version to which.

It lists only what went through DeckyHub: installs from the Decky Store or by hand are not seen. An install or
update is first "requested" (Decky Loader then asks the user, who may decline) and becomes "finished" only when
Decky Loader reports it done; a removal is written as finished once Decky Loader has done it. Nothing here
raises to the frontend: a history that can't be written must never stop the change itself.
"""

import asyncio
import json
import os
import threading
import time
from pathlib import Path

import decky

from . import backups

FILE = "install-history.json"
KEEP = 200  # entries kept; the oldest go first
ACTIONS = ("install", "update", "reinstall", "downgrade", "remove")
_LOCK = threading.Lock()


def _path() -> Path:
    return Path(decky.DECKY_PLUGIN_SETTINGS_DIR) / FILE


def _load() -> list[dict]:
    try:
        entries = json.loads(_path().read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return []
    return [entry for entry in entries if isinstance(entry, dict)] if isinstance(entries, list) else []


def _save(entries: list[dict]) -> None:
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".part")
    temp.write_text(json.dumps(entries[-KEEP:], ensure_ascii=False), encoding="utf-8")
    os.replace(temp, path)


def installed_version(name: str) -> str | None:
    """The version in the installed plugin's own plugin.json (else package.json), None when unknown."""
    folder = backups.plugin_folder(name)
    if folder is None:
        return None
    for file in ("plugin.json", "package.json"):
        try:
            version = json.loads((Path(decky.DECKY_HOME) / "plugins" / folder / file).read_text(encoding="utf-8")).get(
                "version"
            )
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, AttributeError):
            continue
        if isinstance(version, str) and version:
            return version[:64]
    return None


def record(action: str, name: str, repo: str, to: str | None) -> bool:
    """Adds an entry; a removal is finished at once, anything else waits for finish()."""
    if action not in ACTIONS or not isinstance(name, str) or not name:
        return False
    entry = {
        "at": int(time.time() * 1000),  # milliseconds
        "action": action,
        "name": name[:100],
        "repo": repo[:100] if isinstance(repo, str) else "",
        "from": None if action == "install" else installed_version(name),
        "to": None if action == "remove" or not isinstance(to, str) else to[:64],
        "finished": action == "remove",
    }
    with _LOCK:
        _save([*_load(), entry])
    return True


def finish(name: str) -> bool:
    """Marks the newest unfinished entry for this plugin as finished."""
    with _LOCK:
        entries = _load()
        for entry in reversed(entries):
            if entry.get("name") == name and not entry.get("finished"):
                entry["finished"] = True
                _save(entries)
                return True
    return False


class HistoryMixin:
    async def record_change(self, action: str, name: str, repo: str = "", to: str | None = None):
        try:
            return {"recorded": await asyncio.to_thread(record, action, name, repo, to)}
        except OSError as error:
            decky.logger.warning("Could not write the install history: %s", error)
            return {"recorded": False}

    async def finish_change(self, name: str):
        try:
            return {"finished": await asyncio.to_thread(finish, name)}
        except OSError as error:
            decky.logger.warning("Could not write the install history: %s", error)
            return {"finished": False}

    async def get_install_history(self):
        return {"entries": list(reversed(await asyncio.to_thread(_load)))}

    async def clear_install_history(self):
        try:
            _path().unlink(missing_ok=True)
        except OSError as error:
            return {"error": str(error)}
        return {"cleared": True}
