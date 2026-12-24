"""Local dev bridge for DeckyHub's UI mock: exposes main.py's Plugin over HTTP.

Fakes just enough of the `decky` module (paths, a logger writing to
.dev-data/logs/ like Decky's per-plugin log) so main.py's
Plugin class can run outside the real Decky Loader, then serves POST /
{"route": "get_apps", "args": []} -> {"ok": true, "result": ...}, calling the
real Plugin method on a persistent background event loop. Stdlib only, no
extra pip installs, matching the rest of this project's backend.

Run from the repo root: python devtools/decky-mock/dev-server.py
"""

import asyncio
import json
import logging
import secrets
import sys
import threading
import types
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError

MOCK_DIR = Path(__file__).resolve().parent
REPO_ROOT = MOCK_DIR.parent.parent
DEV_DATA = MOCK_DIR / ".dev-data"
(DEV_DATA / "settings").mkdir(parents=True, exist_ok=True)
(DEV_DATA / "plugins").mkdir(parents=True, exist_ok=True)
(DEV_DATA / "logs").mkdir(parents=True, exist_ok=True)

fake_decky = types.ModuleType("decky")
fake_decky.DECKY_PLUGIN_SETTINGS_DIR = str(DEV_DATA / "settings")
fake_decky.DECKY_PLUGIN_DIR = str(REPO_ROOT)
fake_decky.DECKY_HOME = str(DEV_DATA)
fake_decky.DECKY_PLUGIN_LOG_DIR = str(DEV_DATA / "logs")
# A real logger so Export Logs (Quick Access panel) has a file to zip; also echoed to the console.
fake_decky.logger = logging.getLogger("DeckyHub")
fake_decky.logger.setLevel(logging.INFO)
for handler in (logging.FileHandler(DEV_DATA / "logs" / "deckyhub.log", encoding="utf-8"), logging.StreamHandler()):
    handler.setFormatter(logging.Formatter("[%(asctime)s][%(levelname)s]: %(message)s"))
    fake_decky.logger.addHandler(handler)


async def _emit(event, *args):
    fake_decky.logger.info("emit %s %s", event, args)


fake_decky.emit = _emit
sys.modules["decky"] = fake_decky

sys.path.insert(0, str(REPO_ROOT))
sys.path.insert(0, str(REPO_ROOT / "py_modules"))
from deckyhub import github_auth, paths, registry

from main import Plugin

# GitHub's device flow without GitHub: the first poll after a start is approved, so the sign-in's whole
# path (code, countdown, token saved) can be tried here. The real backend asks for an OAuth app's Client ID.
github_auth.GITHUB_CLIENT_ID = "mock-client-id"


def _fake_github(url, fields):
    if url == github_auth.DEVICE_CODE_URL:
        return {
            "device_code": "mock-device",
            "user_code": "MOCK-1234",
            "verification_uri": "https://github.com/login/device",
            "expires_in": 900,
            "interval": 5,
        }
    return {"access_token": "gho_" + "m" * 36}


github_auth._post = _fake_github

# Keep the mock's downloads inside .dev-data instead of a real /home/deck path
# (which on Windows resolves to <drive>:\home\deck, outside the repo).
paths.DEFAULT_DOWNLOAD_DIR = str(DEV_DATA / "home" / "Downloads")
paths.PLUGIN_DOWNLOAD_DIR = str(DEV_DATA / "downloads")

# Fixture registries on the reserved .test TLD, so E2E can add one without the
# network; every other URL, the official list included, goes to the real fetch.
FIXTURE_REGISTRY_HOST = "https://registry.test/"
FIXTURE_APP = {
    "id": "fixture-app",
    "name": "Fixture App",
    "repo": "example/fixture-app",
    "category": "Test",
    "detect": {"type": "decky-plugin", "names": ["Fixture App"]},
    "asset": {"include": [".zip"], "exclude": []},
    "knownIssues": [{"title": "Update can stall at 95%", "url": "https://github.com/example/fixture-app/issues/1"}],
}
FIXTURE_REGISTRIES = {"good.json": [FIXTURE_APP], "empty.json": []}
_real_fetch_registry = registry.fetch_remote_registry


def _fetch_registry(url, *args, **kwargs):
    if not url.startswith(FIXTURE_REGISTRY_HOST):
        return _real_fetch_registry(url, *args, **kwargs)
    name = url.removeprefix(FIXTURE_REGISTRY_HOST)
    if name not in FIXTURE_REGISTRIES:
        raise HTTPError(url, 404, "Not Found", {}, None)
    text = json.dumps({"schemaVersion": 1, "apps": FIXTURE_REGISTRIES[name]})
    return registry.parse_registry(json.loads(text)), text


registry.fetch_remote_registry = _fetch_registry

# Explicit, deterministic network failures for development scenarios only.
_network_mode = "normal"
_real_fetch_official = registry.fetch_official_registry


def _fetch_official(url):
    if _network_mode == "offline":
        raise URLError("Simulated network outage")
    if _network_mode == "fixture":
        text = json.dumps({"schemaVersion": 1, "apps": [FIXTURE_APP]})
        return registry.parse_registry(json.loads(text)), text
    return _real_fetch_official(url)


registry.fetch_official_registry = _fetch_official
_real_fetch_former = registry.fetch_former_repos


def _fetch_former(url):
    if _network_mode != "normal":
        raise URLError("Simulated network outage")
    return _real_fetch_former(url)


registry.fetch_former_repos = _fetch_former

# Remote Install without a network: the QUIC listener is a stand-in (its library isn't bundled here), so the real
# pairing, approval and request code runs behind a UI that thinks the device is reachable. The transport itself is
# covered by tests/test_remote_install_transport.py.
from deckyhub import remote_install

MOCK_ADDRESS = "192.168.1.50"


class _FakeServer:
    def close(self):
        pass


async def _start_transport(service):
    return _FakeServer(), f"https://{MOCK_ADDRESS}:8765/remote-install", "ab" * 32


remote_install.start_transport = _start_transport
remote_install.lan_address = lambda: MOCK_ADDRESS
remote_install.identity_rotated = lambda service, fingerprint: False

loop = asyncio.new_event_loop()
plugin = Plugin()


def _run_loop():
    asyncio.set_event_loop(loop)
    loop.run_forever()


threading.Thread(target=_run_loop, daemon=True, name="decky-mock-loop").start()
asyncio.run_coroutine_threadsafe(plugin._main(), loop).result()
print(f"[decky-mock] Plugin ready. Fake DECKY_HOME: {fake_decky.DECKY_HOME}")


# Installs first download their ZIP (Plugin.stage_install), but E2E release
# assets are made up, so check them the same way and hand back a path without
# the network; tests/test_plugin_status.py covers the real download.
async def _stage_install(asset, repo=None, job_id=None):
    try:
        if _network_mode == "offline":
            return {"error": "Simulated network outage"}
        return {"path": f"/deckyhub-installs/{Plugin._validate_download_asset(asset, repo)}"}
    except ValueError as error:
        return {"error": str(error)}


plugin.stage_install = _stage_install


async def mock_network_mode(mode):
    global _network_mode
    if mode not in ("normal", "offline", "fixture"):
        raise ValueError("Unknown network mode")
    _network_mode = mode
    return {"mode": mode}


async def mock_reload_cached_registry():
    plugin.apps = await asyncio.to_thread(plugin._load_registry, None, False)
    return {"apps": len(plugin.apps)}


async def mock_wait_registry_refresh():
    task = getattr(plugin, "registry_task", None)
    if task is not None:
        await task
    return {"ok": True}


plugin.mock_network_mode = mock_network_mode
plugin.mock_reload_cached_registry = mock_reload_cached_registry
plugin.mock_wait_registry_refresh = mock_wait_registry_refresh

# A paired browser's side of Remote Install (the real one speaks WebTransport): E2E drives it through these routes.
_browser = {}


async def mock_remote_browser_pair(name):
    service = plugin.remote_install_service
    grant = service.begin_pairing()
    secret = secrets.token_urlsafe(32)
    pairing = service.remote(
        {"op": "pair", "name": name, "pairingSecret": secret, "pairingToken": grant["pairingToken"]}
    )
    _browser.update(secret=secret, pairing=pairing["pairingId"])
    return pairing


async def mock_remote_browser_send(message):
    service = plugin.remote_install_service
    if "token" not in _browser:  # the first message after the device approved the pairing
        _browser["token"] = service.pair_status(_browser["pairing"], _browser["secret"])["token"]
    return await service.remote_async({**message, "token": _browser["token"]})


async def mock_remote_browser_forget():
    _browser.clear()


plugin.mock_remote_browser_pair = mock_remote_browser_pair
plugin.mock_remote_browser_send = mock_remote_browser_send
plugin.mock_remote_browser_forget = mock_remote_browser_forget

# Fixed, never-completing job for the DevShell's "Download progress modal" preview button.
plugin.downloads["preview-job"] = {
    "state": "downloading",
    "filename": "Decky-Framegen.zip",
    "received": 60_100_000,
    "total": 199_600_000,
    "path": None,
    "error": None,
}


def call_route(route: str, args: list):
    method = getattr(plugin, route, None)
    if method is None or not callable(method) or route.startswith("_"):
        raise ValueError(f"Unknown route: {route}")
    return asyncio.run_coroutine_threadsafe(method(*args), loop).result(timeout=30)


# Only the mock UI (vite on :5183) may call the bridge. A cross-site page can
# still send a "simple" POST without a preflight, so check Origin before
# running anything, not just in the CORS response headers.
ALLOWED_ORIGINS = {"http://127.0.0.1:5183", "http://localhost:5183"}


class Handler(BaseHTTPRequestHandler):
    def _cors(self):
        origin = self.headers.get("Origin")
        # Echo our own constant, never the request's value (CodeQL py/http-response-splitting).
        for allowed in ALLOWED_ORIGINS:
            if origin == allowed:
                self.send_header("Access-Control-Allow-Origin", allowed)
                self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        if self.path != "/health":
            self.send_error(404)
            return
        body = b'{"ok": true}'
        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.headers.get("Origin") not in ALLOWED_ORIGINS:
            self.send_error(403, "Origin not allowed")
            return
        length = int(self.headers.get("Content-Length", 0))
        payload = json.loads(self.rfile.read(length) or b"{}")
        try:
            result = call_route(payload["route"], payload.get("args", []))
            body = json.dumps({"ok": True, "result": result}).encode("utf-8")
            status = 200
        except Exception as error:  # dev tool: surface any backend error straight to the browser
            body = json.dumps({"ok": False, "error": str(error)}).encode("utf-8")
            status = 500
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format, *args):  # `format` matches BaseHTTPRequestHandler's signature
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8642
    print(f"[decky-mock] Backend bridge listening on http://127.0.0.1:{port}")
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
