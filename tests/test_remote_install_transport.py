import hashlib
import importlib.util
import sys
import types
import unittest
import unittest.mock
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "py_modules"))
from deckyhub import remote_install_transport
from deckyhub.remote_install_service import RemoteInstallService


@unittest.skipUnless(importlib.util.find_spec("aioquic"), "requires requirements-remote.txt")
class RemoteInstallTransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_certificate_has_extensions_and_keeps_its_pin_across_address_changes(self):
        from cryptography import x509
        from cryptography.hazmat.primitives import serialization

        service = RemoteInstallService(apps=lambda: [])
        with (
            patch.object(remote_install_transport, "lan_address", side_effect=["192.168.1.20", "192.168.1.21"]),
            patch("aioquic.asyncio.serve") as serve,
        ):
            _, first_url, first_pin = await remote_install_transport.start_transport(service)
            _, second_url, second_pin = await remote_install_transport.start_transport(service)

        first, second = (call.kwargs["configuration"] for call in serve.await_args_list)
        names = first.certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        self.assertEqual(names.get_values_for_type(x509.DNSName), ["deckyhub.local"])
        self.assertEqual(
            first_pin, hashlib.sha256(first.certificate.public_bytes(serialization.Encoding.DER)).hexdigest()
        )
        self.assertEqual(
            first.certificate.public_bytes(serialization.Encoding.DER),
            second.certificate.public_bytes(serialization.Encoding.DER),
        )
        self.assertEqual(first_pin, second_pin)
        self.assertEqual(first_url, "https://192.168.1.20:8765/remote-install")
        self.assertEqual(second_url, "https://192.168.1.21:8765/remote-install")

    def test_the_listener_advertises_the_settings_of_webtransport_drafts_02_and_07(self):
        from aioquic.h3.connection import H3_ALPN, H3Connection
        from aioquic.quic.configuration import QuicConfiguration
        from aioquic.quic.connection import QuicConnection

        def sent_settings(h3_class):
            configuration = QuicConfiguration(is_client=True, alpn_protocols=H3_ALPN, max_datagram_frame_size=65536)
            return h3_class(QuicConnection(configuration=configuration), enable_webtransport=True)._sent_settings

        draft_02 = 0x2B603742  # Chrome
        draft_07 = remote_install_transport.SETTINGS_WT_MAX_SESSIONS  # WebKit: every iPhone browser
        # aioquic alone sends only draft 02's; if a newer aioquic sends more, this class may no longer be needed.
        self.assertNotIn(draft_07, sent_settings(H3Connection))
        settings = sent_settings(remote_install_transport.webtransport_connection_class(H3Connection))
        self.assertEqual(settings[draft_02], 1)
        self.assertEqual(settings[draft_07], 1)
        self.assertEqual(settings[0x33], 1)  # HTTP/3 datagrams, still on


class ConnectResponseTests(unittest.TestCase):
    def test_only_a_draft_02_browser_gets_its_draft_header_back(self):
        respond = remote_install_transport.connect_response
        chrome = {b":method": b"CONNECT", b"sec-webtransport-http3-draft02": b"1"}
        webkit = {b":method": b"CONNECT"}
        self.assertEqual(respond(True, chrome), [(b":status", b"200"), (b"sec-webtransport-http3-draft", b"draft02")])
        self.assertEqual(respond(True, webkit), [(b":status", b"200")])
        self.assertEqual(respond(False, webkit), [(b":status", b"403")])
        self.assertEqual(respond(False, chrome), [(b":status", b"403"), (b"sec-webtransport-http3-draft", b"draft02")])


class ConnectionLogTests(unittest.TestCase):
    def test_a_log_line_goes_to_deckyhubs_logger_and_never_raises(self):
        logger = unittest.mock.MagicMock()
        with patch.dict(sys.modules, {"decky": types.SimpleNamespace(logger=logger)}):
            remote_install_transport._log("Remote Install: %s connected (%s)", "192.168.1.50", "h3")
        logger.info.assert_called_once_with("Remote Install: %s connected (%s)", "192.168.1.50", "h3")
        # No logger, or one that breaks: the listener carries on.
        with patch.dict(sys.modules, {"decky": types.SimpleNamespace()}):
            remote_install_transport._log("x")
        broken = unittest.mock.MagicMock()
        broken.info.side_effect = RuntimeError("disk full")
        with patch.dict(sys.modules, {"decky": types.SimpleNamespace(logger=broken)}):
            remote_install_transport._log("x")
