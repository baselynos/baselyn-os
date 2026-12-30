"""The authenticated Unix socket connection and wire bounds."""

import asyncio
import hashlib
import hmac
import json
import re
import secrets
import os
import stat
from pathlib import Path
from contextlib import suppress

from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException

from .step_text import MAX_STEPS, OLD_STEPS

MAX_FRAME = 16 * 1024 * 1024
ID = re.compile(r"[A-Za-z0-9_-]{1,96}")
KEY = re.compile(r"[0-9a-fA-F]{64}")
NONCE = re.compile(r"[0-9a-f]{64}")
URI = "ws://localhost/internal/bwapp/v1"
TIMEOUT = 5
RETRY_ERRORS = (OSError, EOFError, TimeoutError, WebSocketException)


class InvalidFrame(ValueError):
    pass


class AuthenticationFailed(ValueError):
    pass


class UnixConnect(connect):
    """Never follow an upgrade redirect, even to another local listener."""

    def process_redirect(self, exc):
        return exc


def valid_settings(url, key):
    if not isinstance(url, str) or not isinstance(key, str):
        return False
    path = url.removeprefix("unix://")
    return (url.startswith("unix:///") and path.startswith("/") and not path.startswith("//")
            and os.path.normpath(path) == path and len(os.fsencode(path)) <= 100
            and not any(ord(c) < 32 or c in "?#" for c in path) and bool(KEY.fullmatch(key)))


def checked_socket(url):
    path = Path(url.removeprefix("unix://"))
    parent, info = path.parent.lstat(), path.lstat()
    uid = os.getuid()
    if (path.parent.resolve() != path.parent or not stat.S_ISDIR(parent.st_mode)
            or parent.st_uid != uid or stat.S_IMODE(parent.st_mode) != 0o700
            or not stat.S_ISSOCK(info.st_mode) or info.st_uid != uid or stat.S_IMODE(info.st_mode) != 0o600):
        raise PermissionError("The line socket must be private")
    return str(path)


def valid_id(value):
    return isinstance(value, str) and ID.fullmatch(value) is not None


def decode(raw):
    if not isinstance(raw, str):
        raise InvalidFrame
    try:
        frame = json.loads(raw)
    except (ValueError, RecursionError):
        raise InvalidFrame from None
    if not isinstance(frame, dict):
        raise InvalidFrame
    return frame


def encode(frame, *, reserve=0):
    try:
        wire = json.dumps(frame, ensure_ascii=False, separators=(",", ":"))
        if len(wire.encode("utf-8")) > MAX_FRAME - reserve:
            raise InvalidFrame
    except UnicodeError:
        raise InvalidFrame from None
    return wire


def proof(key, role, profile, client_nonce, server_nonce):
    payload = "\n".join(("bwapp-bridge-v1", role, profile, client_nonce, server_nonce))
    return hmac.new(key, payload.encode("ascii"), hashlib.sha256).hexdigest()


async def open_bridge(url, key, profile, work=False, extras=()):
    """`extras` are the optional things this adapter can do for the line (`control`, `guide`). An older line ignores them."""
    socket = None
    ready = False
    try:
        async with asyncio.timeout(TIMEOUT):
            socket = await UnixConnect(
                URI, unix=True, path=checked_socket(url), proxy=None, compression=None, max_size=MAX_FRAME, max_queue=4,
                open_timeout=TIMEOUT, close_timeout=2, ping_interval=15, ping_timeout=10,
            )
            client_nonce = secrets.token_hex(32)
            await socket.send(encode({"type": "hello", "v": 1, "profile": profile, "nonce": client_nonce, "handoff": 2, **({"steps": 1, "rows": 1} if work else {}),
                                      **{name: 1 for name in extras}}))
            challenge = decode(await socket.recv())
            server_nonce, server_proof = challenge.get("nonce"), challenge.get("proof")
            if (
                challenge.get("type") != "challenge"
                or not isinstance(server_nonce, str) or not NONCE.fullmatch(server_nonce)
                or not isinstance(server_proof, str) or not NONCE.fullmatch(server_proof)
                or not hmac.compare_digest(server_proof, proof(key, "line", profile, client_nonce, server_nonce))
            ):
                raise AuthenticationFailed
            await socket.send(encode({
                "type": "authenticate", "proof": proof(key, "hermes", profile, client_nonce, server_nonce),
            }))
            answer = decode(await socket.recv())
            if answer.get("type") != "ready" or not answer.keys() <= {"type", "storage", "steps", "rows"}:
                raise AuthenticationFailed
            socket.bwapp_steps = work and answer.get("steps") == 1
            # How long a list of steps this line takes. One that doesn't say is from before the longer list.
            rows = answer.get("rows")
            socket.bwapp_rows = min(rows, MAX_STEPS) if type(rows) is int and rows >= OLD_STEPS else OLD_STEPS
            if "storage" in answer:
                storage = answer["storage"]
                if (not isinstance(storage, dict) or set(storage) != {"state", "safetyBytes"}
                        or not isinstance(storage["state"], str) or not storage["state"].startswith("/")
                        or type(storage["safetyBytes"]) is not int or storage["safetyBytes"] < 0):
                    raise AuthenticationFailed
                socket.bwapp_storage = storage
        ready = True
        return socket
    finally:
        if socket is not None and not ready:
            await close_socket(socket, 1008)


async def close_socket(socket, code=1000):
    # A failing close cannot keep the adapter from dropping and redialing.
    with suppress(Exception):
        await socket.close(code=code)
