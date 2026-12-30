"""Reconnect and replay the acknowledged line-service outbox."""

import asyncio
import logging
from time import monotonic

from .bridge import RETRY_ERRORS, TIMEOUT, InvalidFrame, close_socket, encode, open_bridge
from .step_text import OLD_STEPS

logger = logging.getLogger(__name__)


class LineConnection:
    def __init__(self, url, key, profile, journal, on_ready, on_frame, on_up, on_down, work=False, extras=()):
        self.url, self.key, self.profile = url, key, profile
        self.journal = journal
        self.on_ready, self.on_frame = on_ready, on_frame
        self.on_up, self.on_down = on_up, on_down
        self.work, self.extras = work, extras
        self.socket = None
        self.rows = OLD_STEPS  # as many steps as the line took when it was last there
        self._send_lock = asyncio.Lock()
        self._outbox_ready = asyncio.Event()

    def wake(self):
        self._outbox_ready.set()

    async def run(self):
        delay = 1
        while True:
            socket = pump = None
            connected_at = None
            try:
                socket = await open_bridge(self.url, self.key, self.profile, self.work, self.extras)
                self.socket = socket
                self.rows = getattr(socket, "bwapp_rows", OLD_STEPS)
                connected_at = monotonic()
                self.on_up()
                pump = asyncio.create_task(self._send_outbox(socket))
                await self.on_ready(socket)
                async for raw in socket:
                    await self.on_frame(socket, raw)
            except InvalidFrame:
                if socket is not None:
                    await close_socket(socket, 1008)
            except RETRY_ERRORS:
                pass
            except Exception:
                # A malformed local journal or unexpected gateway failure must
                # drop this connection, never strand the shared gateway reader.
                logger.warning("The line service connection is temporarily unavailable.")
                if socket is not None:
                    await close_socket(socket, 1011)
            finally:
                self.socket = None
                if pump is not None:
                    pump.cancel()
                    await asyncio.gather(pump, return_exceptions=True)
                if socket is not None:
                    await close_socket(socket)
                try:
                    self.on_down()
                except Exception:
                    logger.warning("The app could not update its connection status.")
            if connected_at is not None and monotonic() - connected_at >= 30:
                delay = 1
            await asyncio.sleep(delay)
            delay = min(delay * 2, 30)

    async def _send_outbox(self, socket):
        cursor = 0
        try:
            while True:
                self._outbox_ready.clear()
                while row := await self.journal.call("next_frame", cursor):
                    cursor = row["seq"]
                    wire = f'{{"seq":{cursor},' + row["wire"][1:]
                    if not await self.send_wire(socket, wire):
                        return
                await self._outbox_ready.wait()
        except Exception:
            await close_socket(socket, 1011)

    async def send_wire(self, socket, wire):
        async with self._send_lock:
            if socket is not self.socket or socket is None:
                return False
            try:
                async with asyncio.timeout(TIMEOUT):
                    await socket.send(wire)
            except RETRY_ERRORS:
                await close_socket(socket, 1011)
                return False
        return True

    async def send(self, socket, frame):
        return await self.send_wire(socket, encode(frame))
