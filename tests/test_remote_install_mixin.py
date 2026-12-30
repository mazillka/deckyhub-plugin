import asyncio
import logging
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.modules.setdefault("decky", types.SimpleNamespace(logger=logging.getLogger("decky-test")))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "py_modules"))
from deckyhub.remote_install import RemoteInstallMixin
from deckyhub.settings import coerce_settings


def run_coro(coro):
    return asyncio.run(coro)


class DummyPlugin(RemoteInstallMixin):
    def __init__(self):
        self.settings = {"remoteInstall": False}
        self.apps = [{"id": "plugin-test", "repo": "test/plugin"}]
        self._init_remote_install()

    def _save_settings(self):
        pass

    async def get_settings(self):
        return self.settings


class RemoteInstallMixinTests(unittest.TestCase):
    def setUp(self):
        self.plugin = DummyPlugin()

    def test_get_status_when_disabled(self):
        status = run_coro(self.plugin.get_remote_install_status())
        self.assertFalse(status["enabled"])
        self.assertFalse(status["active"])
        self.assertIsNone(status["address"])
        self.assertIsNone(status["fingerprint"])
        self.assertEqual(status["pairings"], [])
        self.assertEqual(status["devices"], [])
        self.assertEqual(status["requests"], [])

    def test_enable_and_disable_remote_install(self):
        mock_server = types.SimpleNamespace(close=MagicMock())

        async def fake_start(service):
            return mock_server, "https://192.168.1.100:8765/remote-install", "aabb" * 16

        with patch("deckyhub.remote_install.start_transport", side_effect=fake_start):
            # Enable
            status = run_coro(self.plugin.set_remote_install_enabled(True))
            self.assertTrue(status["enabled"])
            self.assertTrue(status["active"])
            self.assertEqual(status["address"], "https://192.168.1.100:8765/remote-install")
            self.assertEqual(status["fingerprint"], "aabb" * 16)
            self.assertIsNone(status["error"])

            # Disable
            status_off = run_coro(self.plugin.set_remote_install_enabled(False))
            self.assertFalse(status_off["enabled"])
            self.assertFalse(status_off["active"])
            mock_server.close.assert_called_once()

    def test_missing_library_error_names_the_cpu(self):
        with (
            patch("deckyhub.remote_install.start_transport", side_effect=ImportError("aioquic")),
            patch("deckyhub.remote_install.platform.machine", return_value="aarch64"),
        ):
            status = run_coro(self.plugin.set_remote_install_enabled(True))
            self.assertFalse(status["active"])
            self.assertEqual(status["error"], "Remote Install is not supported on this system (aarch64)")

    def test_start_transport_failure_records_error_without_crashing(self):
        async def fake_fail(service):
            raise RuntimeError("QUIC failed")

        with patch("deckyhub.remote_install.start_transport", side_effect=fake_fail):
            status = run_coro(self.plugin.set_remote_install_enabled(True))
            self.assertTrue(status["enabled"])
            self.assertFalse(status["active"])
            self.assertEqual(status["error"], "QUIC failed")

    def test_a_listener_that_keeps_failing_is_logged_once_per_reason(self):
        self.plugin.settings["remoteInstall"] = True
        errors = iter([OSError("port in use"), OSError("port in use"), OSError("no address")])
        with (
            patch(
                "deckyhub.remote_install.start_transport",
                side_effect=lambda service: (_ for _ in ()).throw(next(errors)),
            ),
            patch.object(sys.modules["decky"].logger, "warning") as warning,
        ):
            for _ in range(3):
                run_coro(self.plugin._start_remote_transport())
        self.assertEqual(warning.call_count, 2)

    def test_the_address_watch_goes_on_after_an_unexpected_error(self):
        checks = []

        async def check():
            checks.append(1)
            if len(checks) < 3:
                raise OSError("disk full")
            raise asyncio.CancelledError

        with (
            patch("deckyhub.remote_install.ADDRESS_CHECK_SECONDS", 0),
            patch.object(self.plugin, "_refresh_remote_address", check),
            patch.object(sys.modules["decky"].logger, "warning") as warning,
            self.assertRaises(asyncio.CancelledError),
        ):
            run_coro(self.plugin._watch_remote_address())
        self.assertEqual((len(checks), warning.call_count), (3, 1))

    def test_invalid_enable_does_not_activate_listener(self):
        with self.assertRaises(ValueError):
            run_coro(self.plugin.set_remote_install_enabled("false"))
        self.assertFalse(self.plugin.settings["remoteInstall"])

    def test_address_change_rebinds_without_discarding_pairing_or_certificate(self):
        plugin = self.plugin
        plugin.settings.update(remoteInstall=True)
        service = plugin.remote_install_service
        service.transport_identity = object()
        identity = service.transport_identity
        old_server = types.SimpleNamespace(close=MagicMock())
        new_server = types.SimpleNamespace(close=MagicMock())
        plugin.remote_install_server = old_server
        plugin.remote_install_address = "https://192.168.1.100:8765/remote-install"

        async def fake_start(current_service):
            self.assertIs(current_service, service)
            self.assertIs(current_service.transport_identity, identity)
            return new_server, "https://192.168.1.101:8765/remote-install", "same-fingerprint"

        with (
            patch("deckyhub.remote_install.lan_address", return_value="192.168.1.101"),
            patch("deckyhub.remote_install.start_transport", side_effect=fake_start),
        ):
            run_coro(plugin._refresh_remote_address())
        old_server.close.assert_called_once()
        self.assertIs(plugin.remote_install_service, service)
        self.assertIs(plugin.remote_install_server, new_server)
        self.assertEqual(plugin.remote_install_fingerprint, "same-fingerprint")

    def test_disabled_pair_mode_cannot_claim_request(self):
        self.plugin.settings["remoteInstall"] = False
        with patch.object(self.plugin.remote_install_service, "claim") as claim:
            with self.assertRaisesRegex(ValueError, "Remote install is disabled"):
                run_coro(self.plugin.claim_remote_request("pending"))
        claim.assert_not_called()

    def test_invalid_persisted_values_do_not_enable_listener(self):
        for value in ("false", 1, None, [], {}):
            with self.subTest(value=value):
                self.assertFalse(coerce_settings({"remoteInstall": value})["remoteInstall"])
        self.assertTrue(coerce_settings({"remoteInstall": True})["remoteInstall"])

    def test_remote_install_defaults_off_and_preserves_legacy_disabled_state(self):
        self.assertFalse(coerce_settings({})["remoteInstall"])
        self.assertFalse(coerce_settings({"remoteInstall": True, "remoteInstallFeature": False})["remoteInstall"])
        self.assertTrue(coerce_settings({"remoteInstall": True, "remoteInstallFeature": True})["remoteInstall"])
        self.assertNotIn("remoteInstallFeature", coerce_settings({}))
        with patch("deckyhub.remote_install.start_transport") as start:
            run_coro(self.plugin._start_remote_transport())
            start.assert_not_called()

    def test_disable_during_start_closes_late_listener(self):
        async def scenario():
            starting = asyncio.Event()
            resume = asyncio.Event()
            server = types.SimpleNamespace(close=MagicMock())

            async def delayed_start(service):
                starting.set()
                await resume.wait()
                return server, "https://192.168.1.100:8765/remote-install", "aabb" * 16

            with patch("deckyhub.remote_install.start_transport", side_effect=delayed_start):
                enabling = asyncio.create_task(self.plugin.set_remote_install_enabled(True))
                await asyncio.wait_for(starting.wait(), 2)
                disabling = asyncio.create_task(self.plugin.set_remote_install_enabled(False))
                await asyncio.sleep(0)
                resume.set()
                await asyncio.gather(enabling, disabling)
                server.close.assert_called_once()
                self.assertIsNone(self.plugin.remote_install_server)
                self.assertFalse(self.plugin.settings["remoteInstall"])

        asyncio.run(scenario())

    def test_pairing_and_request_rpc_workflow(self):
        mock_server = types.SimpleNamespace(close=MagicMock())

        async def fake_start(service):
            return mock_server, "https://192.168.1.100:8765/remote-install", "aabb" * 16

        with patch("deckyhub.remote_install.start_transport", side_effect=fake_start):
            run_coro(self.plugin.set_remote_install_enabled(True))

            # Begin pairing
            pairing = run_coro(self.plugin.begin_remote_pairing())
            self.assertEqual(len(pairing["code"]), 6)

            # Status reflects pairing code
            status = run_coro(self.plugin.get_remote_install_status())
            self.assertEqual(status["pairingCode"], pairing["code"])
            self.assertIn(status["pairingExpiresIn"], range(118, 121))

            # Device pairs remotely
            pair_res = self.plugin.remote_install_service.pair(pairing["code"], "TestBrowser", "a" * 43)
            pair_id = pair_res["pairingId"]

            # Visible in status pairings
            status_p = run_coro(self.plugin.get_remote_install_status())
            self.assertEqual(len(status_p["pairings"]), 1)
            self.assertEqual(status_p["pairings"][0]["id"], pair_id)

            # Approve pairing via RPC
            decide = run_coro(self.plugin.decide_remote_pairing(pair_id, True))
            self.assertEqual(decide["status"], "approved")

            # Device submits request remotely
            token = self.plugin.remote_install_service.pair_status(pair_id, "a" * 43)["token"]
            # No event loop in this test: the confirmation wake-up (an emit) is covered by the service tests.
            self.plugin.remote_install_service.on_pending_request = None
            req_res = self.plugin.remote_install_service.remote(
                {
                    "op": "request",
                    "token": token,
                    "idempotencyKey": "k1",
                    "pluginId": "plugin-test",
                }
            )
            req_id = req_res["requestId"]

            # Visible in status requests
            status_req = run_coro(self.plugin.get_remote_install_status())
            self.assertEqual(len(status_req["requests"]), 1)
            self.assertEqual(status_req["requests"][0]["id"], req_id)

            # Approve request via RPC
            decide_req = run_coro(self.plugin.decide_remote_request(req_id, True))
            self.assertEqual(decide_req["status"], "approved")

            # Claim request
            claimed = run_coro(self.plugin.claim_remote_request(req_id))
            self.assertEqual(claimed["status"], "installing")

            # Finish request
            finished = run_coro(self.plugin.finish_remote_request(req_id, True))
            self.assertEqual(finished["status"], "installed")

            # Revoke device
            device_id = self.plugin.remote_install_service.owner(token)
            revoke = run_coro(self.plugin.revoke_remote_device(device_id))
            self.assertTrue(revoke["revoked"])


if __name__ == "__main__":
    unittest.main()
