"""Which repository an installed plugin's files came from, for the releases DeckyHub handed to Decky Loader.

A plugin only says where it is from through the repository its package.json declares, which is often missing or
stale. DeckyHub holds the ZIP it stages for an install, so it keeps a hash of the code in it: an installed folder
whose files still match came from that repository. Nothing waits for Decky Loader to report the install, so a
declined one, or a later copy from elsewhere, simply doesn't match. A match says where the files are from, not
that they are safe. Nothing here raises: without a record the declared repository is used, as before.
"""

import hashlib
import json
import os
import threading
import zipfile
from pathlib import Path, PurePosixPath

import decky

FILE = "installed-sources.json"
# Per plugin, newest last: a declined install must not push out the record of the copy that is installed.
KEEP = 5
# Read from one ZIP at most; a release with more code than this isn't recorded.
MAX_CODE_BYTES = 200 * 1024**2
# Two releases can be staged at once, each in its own thread.
_WRITING = threading.Lock()


def _path() -> Path:
    return Path(decky.DECKY_PLUGIN_SETTINGS_DIR) / FILE


def load() -> dict:
    """{plugin name, casefolded: [{"repo", "files": {path in the plugin folder: sha256}}]}"""
    try:
        records = json.loads(_path().read_text(encoding="utf-8"))
    except (AttributeError, OSError, ValueError):
        return {}
    return records if isinstance(records, dict) else {}


def _is_code(path: PurePosixPath) -> bool:
    # What a release ships and nothing rewrites: bin/ and settings-like files may change after the install.
    return ".." not in path.parts and (path.suffix == ".py" or path.parts[0] == "dist")


def _zip_record(archive: Path) -> tuple[str, dict] | None:
    with zipfile.ZipFile(archive) as bundle:
        members = {info.filename: info for info in bundle.infolist() if not info.is_dir()}
        manifests = [name for name in members if name.count("/") == 1 and name.endswith("/plugin.json")]
        if len(manifests) != 1:
            return None
        root = manifests[0].removesuffix("plugin.json")
        name = json.loads(bundle.read(manifests[0])).get("name")
        inside = {member: PurePosixPath(member.removeprefix(root)) for member in members if member.startswith(root)}
        code = {member: path for member, path in inside.items() if path.parts and _is_code(path)}
        # Metadata alone would match any other build of the same version.
        if not isinstance(name, str) or not name or not code:
            return None
        for member, path in inside.items():
            if str(path) in ("plugin.json", "package.json"):
                code[member] = path
        if sum(members[member].file_size for member in code) > MAX_CODE_BYTES:
            return None
        return name, {str(path): hashlib.sha256(bundle.read(member)).hexdigest() for member, path in code.items()}


def remember(archive: Path, repo: str) -> None:
    try:
        found = _zip_record(archive)
        if not found:
            decky.logger.info(
                "Not recording where %s came from: it needs one plugin.json and Python or dist/ code, %d MB at most",
                archive.name,
                MAX_CODE_BYTES // 1024**2,
            )
            return
        name, files = found
        entry = {"repo": repo, "files": files}
        with _WRITING:
            records = load()
            older = [item for item in records.get(name.casefold(), []) if item != entry]
            records[name.casefold()] = [*older, entry][-KEEP:]
            path = _path()
            path.parent.mkdir(parents=True, exist_ok=True)
            temp = path.with_name(path.name + ".part")
            temp.write_text(json.dumps(records), encoding="utf-8")
            os.replace(temp, path)
    except Exception as error:  # A record that can't be made must never stop the install.
        decky.logger.warning("Could not record where %s came from: %s", archive.name, error)


def _matches(folder: Path, files: dict) -> bool:
    for relative, sha256 in files.items():
        with (folder / relative).open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != sha256:
                return False
    return bool(files)


def source_of(records: dict, name: str, folder: Path) -> str | None:
    """The repository (casefolded) whose staged release the installed folder's files still are."""
    try:
        entries = records.get(name.casefold(), [])
        for entry in reversed(entries):
            try:
                if _matches(folder, entry["files"]):
                    return entry["repo"].casefold()
            except OSError:
                continue
    except (AttributeError, KeyError, TypeError, ValueError):
        pass
    return None
