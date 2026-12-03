"""Opt-in WebTransport listener; missing dependencies never expose an insecure fallback."""

import asyncio
import datetime
import hashlib
import ipaddress
import json
import platform
import socket
import sys
import time
from collections import deque
from pathlib import Path

from .remote_install_service import RequestNotFound

MAX_MESSAGE = 16384
MAX_STREAMS = 16
MAX_CONNECTIONS = 32
MAX_REQUESTS_PER_MINUTE = 120
# aioquic advertises only WebTransport draft 02's setting (Chrome's). WebKit, which every iPhone browser uses, speaks
# drafts 07 and later and cancels its CONNECT unless the server also sends this one.
SETTINGS_WT_MAX_SESSIONS = 0xC671706A


# Chromium only accepts a pinned certificate that is valid for at most 14 days.
VALIDITY = datetime.timedelta(days=13)
ROTATE_BEFORE = datetime.timedelta(days=1)
NEXT_AFTER = datetime.timedelta(days=6)


def _identity_modules():
    from cryptography import x509
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    return x509, serialization, ec, NameOID


def _make_identity(now):
    from cryptography.hazmat.primitives import hashes

    x509, _, ec, NameOID = _identity_modules()
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "DeckyHub Remote Install")])
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + VALIDITY)
        # Chromium requires certificate extensions even when it pins the fingerprint.
        # Keep the name independent of the current LAN address.
        .add_extension(x509.SubjectAlternativeName([x509.DNSName("deckyhub.local")]), critical=False)
        .sign(key, hashes.SHA256())
    )
    return cert, key


def _pem(pair):
    x509, serialization, _, _ = _identity_modules()
    cert, key = pair
    return [
        cert.public_bytes(serialization.Encoding.PEM).decode(),
        key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        ).decode(),
    ]


def _load(pem):
    x509, serialization, _, _ = _identity_modules()
    try:
        return x509.load_pem_x509_certificate(pem[0].encode()), serialization.load_pem_private_key(
            pem[1].encode(), None
        )
    except (TypeError, ValueError, IndexError, AttributeError):
        return None


def _fingerprint(cert):
    _, serialization, _, _ = _identity_modules()
    return hashlib.sha256(cert.public_bytes(serialization.Encoding.DER)).hexdigest()


def prepare_identity(service, now=None):
    """Return the certificate to serve and keep the next one ready.

    The certificate and key are stored with the paired devices, so a restart keeps every
    browser's pin. The next certificate is created halfway through the current one's life
    and announced to paired browsers (service.pins) before it takes over.
    """
    now = now or datetime.datetime.now(datetime.timezone.utc)
    saved = service.identity or {}
    current = _load(saved.get("current") or [])
    upcoming = _load(saved.get("next") or [])
    changed = False
    if current is None or current[0].not_valid_after_utc - ROTATE_BEFORE <= now:
        usable = upcoming and upcoming[0].not_valid_after_utc - ROTATE_BEFORE > now
        current, upcoming = (upcoming if usable else _make_identity(now)), None
        changed = True
    if upcoming is None and current[0].not_valid_before_utc + NEXT_AFTER <= now:
        upcoming = _make_identity(now)
        changed = True
    if changed:
        service.identity = {"current": _pem(current), "next": _pem(upcoming) if upcoming else None}
        service.persist()
    # The next time the certificate can need attention, so the watcher can skip parsing before then.
    due = current[0].not_valid_after_utc - ROTATE_BEFORE
    if upcoming is None:
        due = min(due, current[0].not_valid_before_utc + NEXT_AFTER)
    service.identity_check_at = due
    service.pins = {"fingerprint": _fingerprint(current[0])}
    if upcoming:
        service.pins["nextFingerprint"] = _fingerprint(upcoming[0])
    return current[0], current[1], service.pins["fingerprint"]


def identity_rotated(service, serving_fingerprint):
    """True when the listener should restart to serve a newer certificate."""
    due = getattr(service, "identity_check_at", None)
    if due is not None and datetime.datetime.now(datetime.timezone.utc) < due:
        return False
    return prepare_identity(service)[2] != serving_fingerprint


def lan_address():
    # This determines the selected route without transmitting application data.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.connect(("192.0.2.1", 9))
        address = sock.getsockname()[0]
    ip = ipaddress.ip_address(address)
    private_networks = ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
    if not any(ip in ipaddress.ip_network(network) for network in private_networks):
        raise OSError("No private LAN address available")
    return address


def _log(message, *args):
    """A line in DeckyHub's log about a browser's connection (its address, never a token or a code)."""
    try:
        import decky

        decky.logger.info(message, *args)
    except Exception:  # a log line must never stop the listener
        pass


def webtransport_connection_class(h3_connection):
    """aioquic's H3Connection that also advertises the setting later WebTransport drafts look for."""

    class WebTransportH3(h3_connection):
        # _get_local_settings is a private aioquic method; aioquic is pinned (requirements-remote.txt) and a test
        # checks the setting is still sent. One session per connection is the value that needs no flow-control capsules.
        def _get_local_settings(self):
            settings = super()._get_local_settings()
            settings[SETTINGS_WT_MAX_SESSIONS] = 1
            return settings

    return WebTransportH3


def connect_response(allowed, request_headers):
    """The answer to a CONNECT: draft 02 (Chrome) wants its own header back, later drafts have none."""
    response = [(b":status", b"200" if allowed else b"403")]
    if b"sec-webtransport-http3-draft02" in request_headers:
        response.append((b"sec-webtransport-http3-draft", b"draft02"))
    return response


async def start_transport(service):
    major, minor = sys.version_info[:2]
    vendor = Path(__file__).resolve().parent.parent / "deckyhub_vendor" / f"cp{major}{minor}"
    if vendor.is_dir() and sys.platform == "linux" and platform.machine() in ("x86_64", "AMD64"):
        if str(vendor) not in sys.path:
            sys.path.insert(0, str(vendor))
    from aioquic.asyncio import QuicConnectionProtocol, serve
    from aioquic.h3.connection import H3_ALPN, H3Connection
    from aioquic.h3.events import HeadersReceived, WebTransportStreamDataReceived
    from aioquic.quic.configuration import QuicConfiguration
    from aioquic.quic.events import ConnectionTerminated, ProtocolNegotiated

    address = lan_address()
    cert, key, fingerprint = prepare_identity(service)

    active_connections = set()
    h3_class = webtransport_connection_class(H3Connection)

    class Protocol(QuicConnectionProtocol):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.http = None
            self.sessions = set()
            self.streams = {}
            self.responses = {}
            self.request_times = deque()
            self.over_limit = len(active_connections) >= MAX_CONNECTIONS
            if not self.over_limit:
                active_connections.add(self)

        def _peer(self):
            try:
                return self._quic._network_paths[0].addr[0]
            except Exception:  # a private attribute of aioquic: only for the log line
                return "an unknown address"

        def quic_event_received(self, event):
            if isinstance(event, ProtocolNegotiated):
                _log("Remote Install: %s connected (%s)", self._peer(), event.alpn_protocol)
                service.note_connection(self._peer(), "connected")
            if isinstance(event, ConnectionTerminated):
                _log(
                    "Remote Install: %s closed the connection (code %s, %s)",
                    self._peer(),
                    event.error_code,
                    event.reason_phrase or "no reason",
                )
                service.note_connection(self._peer(), "closed")
                active_connections.discard(self)
                self.sessions.clear()
                self.streams.clear()
                for task in self.responses.values():
                    task.cancel()
                self.responses.clear()
                return
            if self.over_limit:
                self.close(error_code=0x10, reason_phrase="connection limit reached")
                return
            if isinstance(event, ProtocolNegotiated) and event.alpn_protocol in H3_ALPN:
                self.http = h3_class(self._quic, enable_webtransport=True)
            if self.http is None:
                return
            for e in self.http.handle_event(event):
                if isinstance(e, HeadersReceived):
                    headers = dict(e.headers)
                    allowed = (
                        headers.get(b":method") == b"CONNECT"
                        and headers.get(b":protocol") == b"webtransport"
                        and headers.get(b":path") == b"/remote-install"
                        and headers.get(b"origin") == b"https://deckyhub.com"
                        and sum(name == b"origin" for name, _ in e.headers) == 1
                        and len(self.sessions) < 2
                    )
                    _log(
                        "Remote Install: %s asked for a session (%s)",
                        self._peer(),
                        "accepted" if allowed else "refused",
                    )
                    service.note_connection(self._peer(), "session" if allowed else "refused")
                    self.http.send_headers(e.stream_id, connect_response(allowed, headers), end_stream=not allowed)
                    if allowed:
                        self.sessions.add(e.stream_id)
                    self.transmit()
                elif isinstance(e, WebTransportStreamDataReceived) and e.session_id in self.sessions:
                    if e.stream_id in self.responses:
                        continue
                    if e.stream_id not in self.streams and len(self.streams) >= MAX_STREAMS:
                        self._quic.reset_stream(e.stream_id, 0x10)
                        continue
                    data = self.streams.setdefault(e.stream_id, bytearray())
                    data.extend(e.data)
                    if len(data) > MAX_MESSAGE:
                        del self.streams[e.stream_id]
                        self._quic.reset_stream(e.stream_id, 0x10)
                    elif e.stream_ended:
                        self.responses[e.stream_id] = asyncio.create_task(self.respond(e.stream_id, bytes(data)))
                    self.transmit()

        async def respond(self, stream_id, data):
            try:
                now = time.monotonic()
                while self.request_times and now - self.request_times[0] >= 60:
                    self.request_times.popleft()
                if len(self.request_times) >= MAX_REQUESTS_PER_MINUTE:
                    raise ValueError("request rate limit")
                self.request_times.append(now)
                message = json.loads(data.decode("utf-8"))
                result = {"ok": True, **await service.remote_async(message, self._peer())}
                payload = json.dumps(result).encode()
                if len(payload) > MAX_MESSAGE:
                    raise ValueError("response is too large")
            except RequestNotFound:
                # Only a browser that holds a valid token gets this far; it lets the page stop asking about a request
                # that a restarted device no longer has.
                payload = b'{"ok":false,"error":"Request rejected","code":"request_not_found"}'
            except Exception as error:
                # Without this line a bug in the request code looks like any refused request. Messages here never hold a token.
                _log(
                    "Remote Install: a request from %s was rejected (%s: %s)", self._peer(), type(error).__name__, error
                )
                payload = b'{"ok":false,"error":"Request rejected"}'
            finally:
                self.streams.pop(stream_id, None)
                self.responses.pop(stream_id, None)
            self._quic.send_stream_data(stream_id, payload, end_stream=True)
            self.transmit()

    config = QuicConfiguration(
        is_client=False,
        alpn_protocols=H3_ALPN,
        max_datagram_frame_size=65536,
        max_data=262144,
        max_stream_data=MAX_MESSAGE,
        idle_timeout=30,
    )
    config.certificate, config.private_key = cert, key
    server = await serve(address, 8765, configuration=config, create_protocol=Protocol, retry=True)
    return server, f"https://{address}:8765/remote-install", fingerprint
