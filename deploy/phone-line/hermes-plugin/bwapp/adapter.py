"""Hermes gateway adapter for the Baselyn app."""

import asyncio
import logging
import re
import sqlite3
import sys
from concurrent.futures import CancelledError
from contextvars import ContextVar
from functools import wraps
from pathlib import Path
from time import monotonic, time

from gateway.config import Platform
from gateway.platforms._shared import get_scoped_secret
from gateway.platforms.base import BasePlatformAdapter, SendResult, get_inbound_media_max_bytes
from gateway.platforms.event import MessageEvent, MessageType, ProcessingOutcome
from gateway.session_authorities import authority_for_home
from gateway.session_contract import SessionActor, SessionRef
from hermes_cli.profiles import current_profile_name
from hermes_constants import get_default_hermes_root, get_hermes_home

from .bridge import (
    InvalidFrame, decode, encode, valid_id, valid_settings,
)
from .compat import INCOMPATIBLE, IncompatibleHermes, require_schema, runtime_store_error, supports_control, supports_guide, supports_steps
RuntimeStoreError = runtime_store_error()
from .journal import Admission, JournalWorker, UNREADABLE_ADMISSION, authority_admission, digest_wire, native_admission, unknown_for_talk
from .media import cache_attachments, decode_attachments
from .phone_native import OWNER, phone_event_source
from . import background, control, handoff
from .step_text import OLD_STEPS
from .transport import LineConnection
from .turn import Turn, bound_turn

logger = logging.getLogger(__name__)
SAY_FIELDS = {"type", "key", "profile", "talk", "text", "files"}
SAY_OPTIONAL = {"replyTo", "handoff"}
REPLY_ID = re.compile(r"[A-Za-z0-9_.:-]{1,160}")

MAX_TURNS = 16
RECOVERY_TIMEOUT = 3600
# How long a reply stays open after its Stop reaches the plug-in, for Hermes to record how the turn ended.
STOP_GRACE = 1.0
# How long a stopped message is watched for a native turn that only starts after its Stop. The line
# offers the talk's next message again five seconds after a refusal at the earliest, so this costs no time.
LATE_START = 10.0
# How long one request to Hermes to stop a turn may take.
STOP_REQUEST = 5.0
STARTUP_STOP_WAIT = 8.0
# How long after its Stop a reply may wait to hear that the background commands its turn started have ended.
# Hermes itself gives a command two seconds to end before it forces it.
LEFT_GRACE = 5.0
_MEDIA_REPLY_KEY = ContextVar("bwapp_media_reply_key", default=None)
_RECOVERING_REPLY = ContextVar("bwapp_recovering_reply", default=None)
ERRORS = {
    "invalid": "I couldn't read that request.",
    "wrong-profile": "That agent isn't on this connection.",
    "conflict": "This message was already sent with different contents.",
    "storage": "I couldn't save that message. Try again in a moment.",
    "missing-file": "A file from the original message has gone missing or changed. Attach it again and send a new message.",
    "recovery": "This talk is still recovering. Try again in a moment.",
    "stop-recovery": "I can't check whether earlier work stopped. Ask your operator to check it, then send again.",
    "restart": "The agent restarted before finishing this reply. You can try again.",
    "busy": "That agent is still working. Try again in a moment.",
    "not-running": "That reply has already ended.",
    "stop-refused": "I couldn't stop that reply.",
    "guide-not-sent": "These words weren't sent because the reply was stopped.",
    "guide-uncertain": "I couldn't check whether your agent read these words. They won't be sent again automatically.",
    "left-running": "I couldn't confirm that all the work from this reply stopped. A command or helper may still be running.",
    "stop-unconfirmed": "I couldn't confirm that the reply stopped. It may still be running.",
    "failed": "I couldn't finish that reply. Try again.",
    "file": "I couldn't send one of the files.",
    "too-big": "That reply was too large to send.",
    "model-restored": "This reply failed on the new model, so this talk is back on the one before. Send it again.",
    "model-kept": "This reply failed after the model changed. Pick another model at the top of the talk, then send it again.",
}


def install_stop_fence():
    """Check the authenticated native envelope before Hermes can claim this exact request."""
    try:
        from gateway import session_envelope
        original = session_envelope.check_native_route
    except (ImportError, AttributeError):
        return False  # Older runners must still finish the startup cancellation before publishing.
    if getattr(original, "_bwapp_stop_fence", False):
        return True

    @wraps(original)
    async def check(runner, payload, session_id, available_source, adapter):
        source, route = await original(runner, payload, session_id, available_source, adapter)
        if source.platform.value == "bwapp" and getattr(adapter, "_fenced_stops", ()):
            event = payload["native_text_v1"].get("event", {})
            key = event.get("message_id") if isinstance(event, dict) else None
            if ((source.chat_id, key) in adapter._fenced_stops
                    and phone_event_source(payload, adapter.profile, source.chat_id, key) is not None):
                raise RuntimeStoreError("not_found")  # The drain pauses this exact FIFO until its Stop settles.
        return source, route

    check._bwapp_stop_fence = True
    session_envelope.check_native_route = check
    return True


def settings():
    return get_scoped_secret("BWAPP_LINE_URL", ""), get_scoped_secret("BWAPP_LINE_KEY", "")


def configured():
    allowed = get_scoped_secret("BWAPP_ALLOWED_USERS", "")
    return valid_settings(*settings()) and OWNER in {user.strip() for user in allowed.split(",")}


def env_enablement():
    # Do not seed the secret into PlatformConfig.extra, which Hermes can serialize.
    return {} if configured() else None


class BwAppAdapter(BasePlatformAdapter):
    SUPPORTS_MESSAGE_EDITING = True
    REQUIRES_EDIT_FINALIZE = True
    supports_async_delivery = False
    MAX_MESSAGE_LENGTH = sys.maxsize

    def __init__(self, config):
        super().__init__(config, Platform("bwapp"))
        self._profile = current_profile_name(default="default")
        self._home = get_hermes_home().resolve()
        self._root = get_default_hermes_root().resolve()
        self._private_controls = set()
        root = get_scoped_secret("BWAPP_LINE_HANDOFF", "")
        self._handoff = Path(root) if root else None
        self._state = None
        self._safety_bytes = handoff.SAFETY_BYTES
        self._url, key = settings()
        self._key = bytes.fromhex(key) if valid_settings(self._url, key) else None
        self._line = None
        self._reader = None
        self._work_task = None
        self._recoveries = set()
        self._recovered = False
        self._journal = None
        self._turns = {}
        self._extras = ()
        self._ends_background = False
        self._control_lock = asyncio.Lock()
        self._changing_talks = {}
        self._guide_claims = {}
        self._fenced_stops = set()
        self._stop_repairs = set()
        # Talks whose model changed and has not answered yet: talk -> the model before, None for the profile's own.
        self._unproven = {}

    @property
    def profile(self):
        return self._owner_profile or self._profile

    @property
    def send_path_degraded(self):
        return self._line is None or self._line.socket is None

    async def connect(self, *, is_reconnect=False):
        if self._reader is not None:
            return True
        if self._key is None or not configured() or not valid_id(self.profile):
            self._set_fatal_error("bwapp_config", "The line service settings are incomplete.", retryable=False)
            return False
        try:
            await asyncio.to_thread(require_schema, self._home)
        except IncompatibleHermes:
            self._set_fatal_error("bwapp_incompatible", INCOMPATIBLE, retryable=False)
            logger.warning(INCOMPATIBLE)
            return False
        self._journal = JournalWorker()
        try:
            await self._journal.open(self._home)
            self._can_fence = install_stop_fence()
            if not await self._cancel_stopped_queue():
                await self._journal.close()
                self._journal = None
                self._set_fatal_error("bwapp_stop_pending", "The app is still checking work you stopped.", retryable=True)
                return False
            self._recovered = False
        except (OSError, sqlite3.Error, InvalidFrame):
            await self._journal.close()
            self._journal = None
            self._set_fatal_error("bwapp_storage", "The app message store could not open.", retryable=True)
            return False
        work = supports_steps()
        self._extras = tuple(name for name, able in (("control", supports_control()), ("guide", supports_guide())) if able)
        self._ends_background = background.supported()
        self._line = LineConnection(
            self._url, self._key, self.profile, self._journal, self._on_ready, self._dispatch,
            self._mark_connected, self._mark_degraded, work, self._extras,
        )
        self._mark_connected()
        self._reader = asyncio.create_task(self._line.run())
        if work:
            self._work_task = asyncio.create_task(self._publish_work())
        return True

    async def _cancel_stopped_queue(self):
        """Fence pending requests before publishing the adapter, then cancel those in Hermes' queue."""
        turns = [self._stopped_turn(stop) for stop in await self._journal.call("stops")]
        self._fenced_stops = {(turn.talk, turn.request) for turn in turns}
        self._stop_repairs.clear()
        try:
            async with asyncio.timeout(STARTUP_STOP_WAIT):
                for turn in turns:
                    while True:
                        found = await self._admission(turn)
                        if found is None or found.status not in {"queued", "unreadable"}:
                            break
                        if found is UNREADABLE_ADMISSION and self._can_fence:
                            self._stop_repairs.add((turn.talk, turn.request))
                            break
                        if found.status == "queued":
                            with control.profile_scope(self):
                                await self._stop_native(turn, found)
                        await asyncio.sleep(0.1)
        except TimeoutError:
            # The preclaim fence protects pending work even when a cancellation write times out.
            return self._can_fence
        return True

    async def _publish_work(self):
        previous_socket = None
        previous = {}
        while True:
            await asyncio.sleep(1)
            socket = self._line.socket
            if socket is not previous_socket:
                previous.clear()
                previous_socket = socket
            if not getattr(socket, "bwapp_steps", False):
                continue
            turns = tuple(self._turns.values())
            previous = {turn.request: previous.get(turn.request, -1) for turn in turns}
            for turn in turns:
                try:
                    progress = await asyncio.to_thread(
                        turn.progress, previous[turn.request], getattr(socket, "bwapp_rows", OLD_STEPS))
                    if progress is not None and not turn.closed and turn.stopping is None:
                        version, frame = progress
                        if await self._line.send(socket, frame):
                            previous[turn.request] = version
                except Exception:
                    logger.warning("The app could not send the latest work update. It will try again.")

    def _work_enabled(self):
        return self._line is not None and getattr(self._line.socket, "bwapp_steps", False)

    async def disconnect(self):
        if self._work_task is not None:
            self._work_task.cancel()
            await asyncio.gather(self._work_task, return_exceptions=True)
            self._work_task = None
        reader = self._reader
        self._reader = None
        if reader is not None:
            reader.cancel()
            await asyncio.gather(reader, return_exceptions=True)
        # A reused adapter must recover from the journal on its next connect.
        # Old gateway callbacks must not settle a recovered turn.
        for turn in tuple(self._turns.values()):  # a hold may let its talk go while this waits
            turn.closed = True
            await self._report_guides(turn)
        self._turns.clear()
        for task in self._recoveries:
            task.cancel()
        await asyncio.gather(*self._recoveries, return_exceptions=True)
        self._line = None
        if self._journal is not None:
            await self._journal.close()
            self._journal = None
        self._mark_disconnected()

    async def _wait_for_gateway(self):
        # Hermes' bootstrap queue can release the adapter callback before the
        # queued turn actually starts. Keep the intake in our durable journal.
        while getattr(getattr(self, "gateway_runner", None), "_startup_restore_in_progress", False):
            await asyncio.sleep(0.05)

    async def _on_ready(self, socket):
        if storage := getattr(socket, "bwapp_storage", None):
            self._state = await asyncio.to_thread(Path(storage["state"]).resolve)
            self._safety_bytes = storage["safetyBytes"]
        await self._wait_for_gateway()
        if not self._recovered:
            await self._recover()
            self._recovered = True
        if "guide" in self._extras:
            await control.settle_lost_guides(self)
        for row in await self._journal.call("unsettled"):
            if (row["state"] != "queued" or row["talk"] in self._turns
                    or (row["talk"], row["key"]) in self._fenced_stops):
                continue
            try:
                frame = decode(row["input"])
                if (not SAY_FIELDS <= frame.keys() <= SAY_FIELDS | SAY_OPTIONAL
                        or (frame["key"], frame["talk"], frame["profile"]) != (row["key"], row["talk"], self.profile)
                        or frame["type"] != "say"):
                    raise InvalidFrame
                _, _, attachments = await asyncio.to_thread(self._prepare_say, frame)
            except (InvalidFrame, UnicodeError):
                await self._finish(Turn(row["talk"], row["key"]), "failed")
                continue
            while change := self._changing_talks.get(row["talk"]):
                await change.wait()  # A control can outlive the socket that requested it.
            await self._start_turn(frame, attachments)
        for turn in tuple(self._turns.values()):
            if not turn.closed and turn.stopping is None and turn.preview_wire:
                await self._line.send_wire(socket, turn.preview_wire)

    def _wake_outbox(self):
        if self._line is not None:
            self._line.wake()

    async def _recover(self):
        for stop in await self._journal.call("stops"):
            await self._recover_stop(stop)
        for row in await self._journal.call("unsettled"):
            if (row["state"] != "running" or row["talk"] in self._turns
                    or (row["talk"], row["key"]) in self._fenced_stops):
                continue
            turn = Turn(row["talk"], row["key"])
            try:
                preview = decode(row["preview"]) if row["preview"] else {}
            except InvalidFrame:
                preview = {}
            turn.mark = row["mark"]
            self._bind_marks(turn)
            self._turns[turn.talk] = turn
            turn.restore_background(await self._journal.call("left_running", turn.request))
            turn.text = preview.get("text", "")
            turn.files = await self._journal.call("count_files", turn.request)
            result = await self._admission(turn)
            if result is not None and result[0] != "terminal":
                # Hermes owns this durable admission. Let the gateway recover it once
                # rather than re-submit the say or discard an input it has already queued.
                turn.reconciling = True
                self._track(self._await_recovered_admission(turn, preview, result))
            else:
                await self._settle_recovery(turn, preview, result)

    async def _recover_stop(self, stop):
        key, talk = stop["key"], stop["talk"]
        row = await self._journal.call("turn", key)
        turn = self._stopped_turn(stop)
        if row is None or row["talk"] != talk or row["state"] not in {"queued", "running", "stopped"}:
            self._track(self._hold(turn, stop["at"], needs_reply=False))
            return
        self._turns.setdefault(talk, turn)
        turn.mark = row["mark"]
        self._bind_left(turn)
        # The commands the turn had left running are ended now if an earlier try did not get that far.
        turn.restore_background(await self._journal.call("left_running", key))
        self._end_background(turn)
        if row["state"] == "stopped":
            turn.closed = True
        if not turn.closed:
            turn.files = await self._journal.call("count_files", key)
            deadline = monotonic() + LEFT_GRACE
            found = await self._admission(turn)
            if found is not None and found.status != "terminal":
                await self._stop_native(turn, found)
            await self._say_what_is_left(turn, deadline)
            if not self._native_ended(await self._admission(turn)) and turn.stop_warning is None:
                turn.stop_warning = "stop-unconfirmed"
            await self._finish(turn, "stopped", recovered=True, hold=True)
        self._track(self._hold(turn, stop["at"]))

    @staticmethod
    def _stopped_turn(stop):
        turn = Turn(stop["talk"], stop["key"], stopping=stop["stop"])
        if stop["admission"] is not None:
            turn.stop_identity = (stop["admission"], stop["session"], stop["generation"])
        return turn

    async def _admission(self, turn):
        try:
            # A saved ID can go stale or be damaged. Neither the search nor its
            # authorization depends on that ID, session, or generation.
            return await asyncio.to_thread(native_admission, self._home, turn.talk, turn.request, self.profile)
        except (sqlite3.Error, ValueError):
            pass
        authority = authority_for_home(getattr(self, "gateway_runner", None), self._home)
        if authority is not None:
            try:
                return await asyncio.to_thread(authority_admission, authority, turn.talk, turn.request, self.profile)
            except (AttributeError, OSError, sqlite3.Error, ValueError):
                pass
        return UNREADABLE_ADMISSION

    @staticmethod
    def _native_ended(found):
        return found is not None and found.status == "terminal"

    async def _wait_for_admission(self, turn, result):
        try:
            async with asyncio.timeout(RECOVERY_TIMEOUT):
                while not turn.closed:
                    if result is None:
                        return None
                    if result[0] == "terminal":
                        return result
                    if result[0] == "unknown":
                        if turn.stopping is None:
                            await self._stop_native(turn, result)
                        return result
                    await asyncio.sleep(0.5)
                    result = await self._admission(turn)
        except TimeoutError:
            pass
        return UNREADABLE_ADMISSION

    async def _await_recovered_admission(self, turn, preview, result, *, recovered=True):
        result = await self._wait_for_admission(turn, result)
        while turn.stopping is not None and not turn.closed:
            await asyncio.sleep(0.05)  # A Stop is deciding how this reply ends.
        if not turn.closed:
            await self._settle_recovery(turn, preview, result, recovered=recovered)

    async def _command(self, talk, label, text):
        """Hand Hermes one of its own commands for this talk. Its answer stays off the wire."""
        await self._wait_for_gateway()
        event = self._event(talk, label, text, command=True)
        if event is None:
            return
        self._private_controls.add(event.message_id)
        try:
            await self._dispatch_inline_reply(event, log_cmd=text.split()[0][1:])
        finally:
            self._private_controls.discard(event.message_id)

    async def _settle_recovery(self, turn, preview, result, *, recovered=True):
        state = "failed"
        turn.issue = "restart"
        if result is not None and result[0] == "terminal":
            outcome, text = result[1], result[2]
            if outcome == "completed":
                turn.issue = None
                if text:
                    await self._recover_content(turn, text)
                if not turn.issue and (turn.text.strip() or turn.files):
                    state = "done"
                elif not turn.issue:
                    turn.issue = "failed"
            elif outcome in {"interrupted", "cancelled"}:
                state = "stopped"
            else:
                turn.text = ""
                turn.issue = "failed"
        if turn.closed:
            return
        steps = turn.steps() or preview.get("steps")
        await self._finish(turn, state, steps=steps, recovered=recovered)
        return state

    async def _recover_content(self, turn, text):
        # The finalized gateway result may still carry local file directives.
        event = self._event(turn.talk, turn.request, "")
        if event is None:
            turn.issue = "failed"
            return
        token = _RECOVERING_REPLY.set(turn)
        try:
            route = self._event_session_key(event)
            extracted = await self._extract_response_content(text, event, route, is_ephemeral_response=False)
            turn.text = extracted.text_content or turn.text
            await self._deliver_attachments(
                event, extracted, {"notify": True}, anything_sent=bool(turn.text),
                record_delivery=lambda result: None,
            )
            if "MEDIA:" in text and not turn.files and not extracted.images:
                turn.issue = "file"
        except Exception:
            turn.issue = "file"
            logger.warning("The app bridge could not recover all reply content.")
        finally:
            _RECOVERING_REPLY.reset(token)

    async def _error(self, socket, request, code, *, talk=None, say=None):
        return await self._line.send(socket, {
            "type": "error", "id": request, "talk": talk, "code": code, "say": say or ERRORS[code],
        })

    def _event(self, talk, request, text, *, command=False):
        source = self.build_source(talk, chat_name="Main line" if talk == "main" else None,
                                   user_id=OWNER, message_id=request)
        if getattr(source, "profile_route_rejected", False) or source.profile not in (None, self.profile):
            return None
        return MessageEvent(
            source=source, message_id=request, text=text, user_id=OWNER,
            message_type=MessageType.COMMAND if command else MessageType.TEXT,
            allow_gateway_control=command,
        )

    async def _dispatch(self, socket, raw):
        frame = decode(raw)
        kind = frame.get("type")
        if kind == "ack":
            seq = frame.get("seq")
            if set(frame) != {"type", "seq"} or type(seq) is not int or not 0 < seq <= 2**53 - 1:
                raise InvalidFrame
            await self._journal.call("ack", seq)
            return
        request = frame.get("key" if kind == "say" else "id")
        if not valid_id(request):
            raise InvalidFrame
        talk = frame.get("talk")
        if not valid_id(talk):
            await self._error(socket, request, "invalid")
            return
        if frame.get("profile") != self.profile:
            await self._error(socket, request, "wrong-profile", talk=talk)
            return
        if kind == "say" and SAY_FIELDS <= frame.keys() <= SAY_FIELDS | SAY_OPTIONAL:
            await self._say(socket, frame)
        elif kind == "stop" and set(frame) == {"type", "id", "profile", "talk", "target"}:
            if not valid_id(frame["target"]):
                await self._error(socket, request, "invalid", talk=talk)
                return
            await self._stop(socket, talk, request, frame["target"])
        elif kind in self._extras:
            # Off the reader: a control waits on Hermes, and a Stop behind it must not.
            self._track(self._controlled(getattr(control, kind)(self, socket, talk, request, frame)))
        else:
            await self._error(socket, request, "invalid", talk=talk)

    async def _controlled(self, work):
        try:
            await work
        except Exception:
            logger.warning("The app could not finish a control request.")

    @staticmethod
    def _prepare_say(frame):
        text, files = frame["text"], frame["files"]
        staged = handoff.parse(frame["handoff"]) if "handoff" in frame else None
        if (not isinstance(text, str) or not (text.strip() or files or staged and staged["files"])):
            raise InvalidFrame
        attachments = decode_attachments(files)
        canonical = {
            "profile": frame["profile"], "talk": frame["talk"], "text": text,
            "files": [{field: file[field] for field in ("name", "mime", "data")} for file in files],
        }
        if staged is not None:
            canonical["handoff"] = staged
        reply = frame.get("replyTo")
        if reply is not None:
            if (not isinstance(reply, dict) or set(reply) != {"id", "from", "text"}
                    or not isinstance(reply["id"], str) or not REPLY_ID.fullmatch(reply["id"])
                    or reply["from"] not in ("you", "agent") or not isinstance(reply["text"], str)
                    or not 0 < len(reply["text"].encode("utf-8")) <= 16 * 1024):
                raise InvalidFrame
            canonical["replyTo"] = {field: reply[field] for field in ("id", "from", "text")}
        return encode(frame), digest_wire(encode(canonical)), attachments

    async def _say(self, socket, frame):
        talk, request, text = (frame[k] for k in ("talk", "key", "text"))
        try:
            wire, digest, attachments = await asyncio.to_thread(self._prepare_say, frame)
        except (InvalidFrame, UnicodeError):
            await self._error(socket, request, "invalid", talk=talk)
            return
        turn = None
        try:
            if (handed := await self._journal.call("guide", request)) is not None and handed["state"] not in {"missed", "not-running"}:
                # A running reply was handed these words under this key. Only words it never read come back as a message.
                code = {"taken": "conflict", "uncertain": "guide-uncertain"}.get(handed["state"], "busy")
                await self._error(socket, request, code, talk=talk)
                return
            if existing := await self._journal.call("turn", request):
                if existing["digest"] != digest:
                    prior = None
                    if frame.get("handoff") is not None:
                        try:
                            prior = await asyncio.to_thread(handoff.old_digest, self._handoff, self.profile, frame)
                        except (FileNotFoundError, NotADirectoryError, handoff.MissingInput):
                            await self._error(socket, request, "conflict", talk=talk, say=ERRORS["missing-file"])
                            return
                        except (OSError, InvalidFrame):
                            await self._error(socket, request, "storage", talk=talk)
                            return
                    if existing["digest"] != prior:
                        await self._error(socket, request, "conflict", talk=talk)
                        return
                await self._accepted(socket, talk, request, existing["mark"])
                return
            if any(scope == talk for scope, _ in self._stop_repairs):
                await self._error(socket, request, "stop-recovery", talk=talk)
                return
            if talk in self._turns or len(self._turns) >= MAX_TURNS or any(scope == talk for scope, _ in self._fenced_stops):
                await self._error(socket, request, "busy", talk=talk)
                return
            if self._event(talk, request, text) is None:
                await self._error(socket, request, "wrong-profile", talk=talk)
                return
            if await asyncio.to_thread(unknown_for_talk, self._home, talk):
                await self._error(socket, request, "recovery", talk=talk)
                return
            if talk in self._changing_talks:
                await self._error(socket, request, "busy", talk=talk)
                return
            # Claim the talk before the journal write yields to a concurrent picker request.
            turn = self._turns[talk] = Turn(talk, request)
            await self._journal.call("accept", request, talk, wire, digest)
        except sqlite3.Error:
            if turn is not None:
                self._turns.pop(talk, None)
            await self._error(socket, request, "storage", talk=talk)
            return
        await self._accepted(socket, talk, request, None)
        await self._start_turn(frame, attachments, turn)

    async def _accepted(self, socket, talk, request, mark):
        await self._line.send(socket, {
            "type": "accepted", "id": request, "talk": talk, "message": f"reply.{request}", "mark": mark,
        })

    def _track(self, coro):
        task = asyncio.create_task(coro)
        self._recoveries.add(task)
        task.add_done_callback(self._recoveries.discard)

    def _bind_left(self, turn):
        """The Hermes worker records what it owns before starting or returning a tool call."""
        loop = asyncio.get_running_loop()
        turn.background_profile = str(self._home)
        def report(marker, *, finished=False, name=None):
            if loop.is_closed():
                return False
            update = self._update_left(turn, marker, finished, name)
            try:
                future = asyncio.run_coroutine_threadsafe(update, loop)
            except RuntimeError:
                update.close()
                return False
            try:
                return future.result(timeout=STOP_REQUEST)
            except (TimeoutError, CancelledError, RuntimeError):
                # The worker does not start new work without a durable marker. A result can still
                # reach the adapter after this wait, so leave its update queued.
                return False

        turn.report_left = report

    async def _update_left(self, turn, marker, finished, name):
        current = self._turns.get(turn.talk)
        if current is not None and current.request == turn.request:
            turn = current  # The adapter may have reconnected while the worker was running.
        journal = self._journal
        if not finished:
            if journal is None or turn.closed:
                return False
            turn.left_calls.add(marker)
            try:
                await journal.call("change_left_running", turn.request, marker)
                if turn.closed or turn.stopping is not None:
                    await journal.call("change_left_running", turn.request, None, marker)
                    turn.left_calls.discard(marker)
                    return False
            except sqlite3.Error:
                turn.left_calls.discard(marker)
                return False
            return True

        if name:
            turn.left_names.add(name)
        try:
            if journal is not None:
                await journal.call("change_left_running", turn.request, name, marker)
        except sqlite3.Error:
            # The saved marker still says that there is unconfirmed work if the gateway restarts.
            logger.warning("The app could not save what happened to a reply's background work.")
        turn.left_calls.discard(marker)
        if turn.ending_background:
            self._end_background(turn)
        return True

    def _bind_marks(self, turn):
        self._bind_left(turn)
        loop = asyncio.get_running_loop()

        def set_mark(mark):
            if turn.closed or turn.mark == "seen" or turn.mark == mark:
                return
            turn.mark = mark
            self._track(self._persist_mark(turn, mark))

        turn.report_mark = lambda mark: loop.call_soon_threadsafe(set_mark, mark)

    async def _persist_mark(self, turn, mark):
        try:
            await self._journal.call("mark", turn.request, mark)
            self._wake_outbox()
        except sqlite3.Error:
            # Settlement carries the latest mark in the same transaction as the reply.
            logger.warning("The app could not save a message mark yet.")

    async def _start_turn(self, frame, attachments, turn=None):
        talk, request = frame["talk"], frame["key"]
        if turn is None:
            turn = self._turns[talk] = Turn(talk, request)
        self._bind_marks(turn)
        try:
            def describe():
                return handoff.describe(self._handoff, self.profile, frame.get("handoff"), get_inbound_media_max_bytes())

            paths, media_paths = await asyncio.to_thread(describe)
            text = handoff.with_paths(frame["text"], frame.get("handoff"), paths)
            event = self._event(talk, request, text)
            if event is None:
                await self._finish(turn, "failed")
                return
            cached = await cache_attachments(attachments)
            media_paths.extend((media.path, media.media_type, name) for media, name in cached)
            event.media_urls = [path for path, _, _ in media_paths]
            event.media_types = [mime for _, mime, _ in media_paths]
            event.media_filenames = [name for _, _, name in media_paths]
            event._bwapp_turn = turn
            event._on_commit = lambda: turn.report_mark("sent")
            if reply := frame.get("replyTo"):
                event.reply_to_message_id = reply["id"]
                event.reply_to_text = reply["text"]
                event.reply_to_is_own_message = reply["from"] == "agent"
            await self._journal.call("start", request)
            await self.handle_message(event)
            if not event._gateway_accepted and not turn.closed:
                await self._finish(turn, "failed")
        except (FileNotFoundError, NotADirectoryError, handoff.MissingInput):
            turn.issue = "missing-file"
            await self._finish(turn, "failed")
        except (InvalidFrame, OSError):
            turn.issue = "file"
            await self._finish(turn, "failed")
        except Exception:
            logger.warning("The app bridge could not dispatch an accepted message.")
            await self._finish(turn, "failed")

    async def _stop(self, socket, talk, request, target):
        turn = self._turns.get(talk)
        if turn is None or turn.closed or turn.request != target:
            previous = await self._journal.call("turn", target)
            if previous is not None and previous["talk"] == talk and previous["state"] == "stopped":
                await self._line.send(socket, {"type": "stopped", "id": request, "talk": talk, "target": target})
            elif turn is None or turn.request != target:
                await self._error(socket, request, "not-running", talk=talk)
            # Otherwise the stopped reply is still being saved, and a repeat of this Stop gets the receipt.
            return
        if turn.stopping is not None:
            return  # A retry waits for the same turn's durable terminal reply.
        # From here the reply shows nothing more, and its second starts before Hermes is asked anything.
        turn.stopping, ended, since, deadline = request, turn.outcome, time(), monotonic() + STOP_GRACE
        # It reads nothing more either: words handed to it that it has not read are taken back now, and
        # go the ordinary way once the talk is free.
        turn.settle_guides()
        try:
            await self._journal.call("stop", target, talk, request, since)
        except sqlite3.Error:
            await self._carry_on(socket, turn, request, "storage")
            return
        self._track(self._finish_stopped_turn(socket, turn, request, ended, since, deadline))

    async def _carry_on(self, socket, turn, request, code):
        """The Stop was not taken. Say so and let the turn run on as it was."""
        turn.stopping = None
        await self._error(socket, request, code, talk=turn.talk)
        await self._report_guides(turn)  # words taken back when the Stop arrived are not handed over again
        if turn.outcome is not None and not turn.closed:
            # The final send may have been held while Stop was pending.
            await self._complete_turn(turn, restore_text=True)

    def _stop_context(self, found):
        authority = authority_for_home(getattr(self, "gateway_runner", None), self._home)
        if authority is None:
            return None
        actor = SessionActor("messaging-control", authority.profile_id,
                             frozenset({"session:submit", "session:control"}), "bwapp-stop")
        return authority, actor, SessionRef(authority.profile_id, found.session)

    async def _stop_native(self, turn, found):
        """Ask Hermes to stop this one turn by the names Hermes gave it. A queued admission is cancelled by
        its own id. A started one is interrupted by the run that claimed it, and Hermes refuses that name
        once anything else has claimed the talk. Nothing is ever sent to the talk as a whole.
        False when Hermes will not take a Stop here at all."""
        if found is None or found.id is None:
            return True  # Hermes has no record of this turn to stop.
        context = self._stop_context(found)
        if context is None:
            return False
        authority, actor, ref = context
        try:
            async with asyncio.timeout(STOP_REQUEST):
                if turn.stopping is not None:
                    identity = (found.id, found.session, found.generation)
                    if turn.stop_identity != identity:
                        if not await self._journal.call("bind_stop", turn.request, *identity):
                            return True  # A different claim is never a replacement target.
                        turn.stop_identity = identity
                if found.status == "queued":
                    await authority.cancel_queued(actor, ref, found.id)
                elif found.status == "started":
                    await authority.interrupt(actor, ref, found.generation)
                elif found.status == "unknown" and type(found.generation) is int:
                    await authority.resolve_unknown(actor, ref, found.id, found.generation)
        except RuntimeStoreError as error:
            # Hermes says the turn has moved on, or that this caller may not stop it.
            return error.reason not in {"permission_denied", "profile_mismatch"}
        except Exception:
            logger.warning("The app bridge could not ask Hermes to stop a reply yet.")
        return True

    async def _finish_stopped_turn(self, socket, turn, request, ended, since, deadline):
        # Give live and recovered admissions the same deadline. Preserve a result already committed
        # at the first read, and give tool workers more time when their work needs confirmation.
        started = deadline - STOP_GRACE
        found = await self._admission(turn)
        while found is UNREADABLE_ADMISSION and monotonic() < deadline and not turn.closed:
            await asyncio.sleep(0.02)
            found = await self._admission(turn)
        state, held = "stopped", False
        if turn.closed:
            return  # Disconnect leaves a saved Stop for recovery.
        elif found is not None and found[0] == "terminal":
            state = await self._settle_recovery(turn, {}, found, recovered=False)
        elif found is None and ended is not None:
            state = self._outcome(turn, ended)
            await self._finish(turn, state)
        else:
            result, delay = found, 0.02
            try:
                async with asyncio.timeout(max(0, deadline - monotonic())):
                    if await self._stop_native(turn, found) is False:
                        await self._release(turn)
                        await self._carry_on(socket, turn, request, "stop-refused")
                        return
                    self._end_background(turn)
                    while found is not None and not turn.closed and not self._native_ended(result):
                        await asyncio.sleep(delay)
                        delay = min(0.25, delay * 2)
                        result = await self._admission(turn)
            except TimeoutError:
                pass
            self._end_background(turn)
            if turn.closed:
                return
            else:
                await self._say_what_is_left(turn, max(deadline, started + LEFT_GRACE))
                if not self._native_ended(result) and found is not None:
                    # A worker may have ended the claim while its background work was checked.
                    try:
                        async with asyncio.timeout(0.3):
                            result = await self._admission(turn)
                    except TimeoutError:
                        pass
                held = not self._native_ended(result)
                if held and turn.stop_warning is None:
                    turn.stop_warning = "stop-unconfirmed"
                if turn.closed:
                    return
                await self._finish(turn, state, hold=True)
        if state == "stopped":
            if await self._saved_stop(turn):
                # The receipt follows the saved reply, so a crash cannot lose the Stop on both sides.
                await self._line.send(socket, {"type": "stopped", "id": request, "talk": turn.talk, "target": turn.request})
            else:
                held = True  # Keep the intent until the final reply can be saved on a retry.
        if held:
            await self._hold(turn, since)
        else:
            await self._release(turn)

    async def _saved_stop(self, turn):
        try:
            return (await self._journal.call("turn", turn.request))["state"] == "stopped"
        except sqlite3.Error:
            return False

    def _end_background(self, turn):
        """The Stop for this turn stands. End the commands the turn left running in the background, each by the
        name Hermes gave it and each once. One Hermes names later is ended as it is named."""
        for name in turn.end_left_running():
            self._track(self._end_named(turn, name))

    async def _end_named(self, turn, name):
        def end():
            with control.profile_scope(self):
                return background.end(name, turn.background_profile, turn.request)

        ended = False
        if self._ends_background:
            try:
                ended = await asyncio.to_thread(end)
            except Exception:
                pass
        if ended and self._journal is not None:
            try:
                await self._journal.call("change_left_running", turn.request, None, name)
            except sqlite3.Error:
                pass  # A repeated request after recovery is still only for this name.
        turn.left_answered(name, ended)
        if not ended:
            logger.warning("The app could not confirm that a stopped reply's background command ended.")

    async def _say_what_is_left(self, turn, deadline):
        """Before a stopped reply is saved: wait, within its time, to hear that its turn's background commands
        ended. If one may still be running the reply says so in plain words instead of ending as stopped."""
        while not turn.closed and monotonic() < deadline and turn.left_unsettled()[0]:
            await asyncio.sleep(0.02)
        if turn.left_unsettled()[1]:
            turn.stop_warning = "left-running"

    async def _hold(self, turn, since, *, needs_reply=True):
        """Keep the talk for a stopped turn until Hermes has let go of it, asking again for that one turn to stop."""
        try:
            delay, seen, ask_at, ask_wait = 0.05, False, 0.0, 1.0
            while True:
                found = await self._admission(turn)
                if found is None:
                    if seen or time() - since >= LATE_START:
                        break
                elif found[0] == "terminal":
                    break
                elif found[0] != "unreadable":
                    seen = True
                    if monotonic() >= ask_at:
                        if await self._stop_native(turn, found):
                            self._end_background(turn)
                        ask_at, ask_wait = monotonic() + ask_wait, min(ask_wait * 2, 30)
                await asyncio.sleep(delay)
                delay = min(0.5, delay * 2)
            # Keep the intent if a retry still owes the line a durable terminal reply.
            while needs_reply and not await self._saved_stop(turn):
                await asyncio.sleep(0.5)
            await self._release(turn)
        finally:
            if self._turns.get(turn.talk) is turn:
                del self._turns[turn.talk]

    async def _release(self, turn):
        """Forget a Stop that has nothing left to hold, and free its talk if the reply has ended."""
        try:
            await self._journal.call("release_stop", turn.request)
            self._fenced_stops.discard((turn.talk, turn.request))
            self._stop_repairs.discard((turn.talk, turn.request))
        except sqlite3.Error:
            logger.warning("The app could not clear a finished Stop yet. It will check again on its next start.")
        if turn.closed and self._turns.get(turn.talk) is turn:
            del self._turns[turn.talk]

    async def get_chat_info(self, chat_id):
        return {"name": "Main line" if chat_id == "main" else "Baselyn app", "type": "dm"}

    def turn_for_event(self, event):
        """The talk's turn for this message, a stopped one included while its talk is kept. The caller decides
        what a stopped turn may still be told."""
        turn = self._turns.get(event.source.chat_id)
        return turn if turn is not None and turn.request == event.message_id else None

    async def on_processing_complete(self, event, outcome):
        turn = getattr(event, "_bwapp_turn", None)
        if turn is not None:
            turn.outcome = outcome
            await self._complete_turn(turn)

    async def _complete_turn(self, turn, *, restore_text=False):
        if turn.stopping is not None or turn.closed or turn.reconciling:
            return
        committed = await self._admission(turn)
        if turn.stopping is not None or turn.closed or turn.reconciling:
            return
        if committed is None:
            await self._finish(turn, self._outcome(turn, turn.outcome))
        elif committed[0] != "terminal":
            turn.reconciling = True
            self._track(self._await_recovered_admission(turn, {}, committed, recovered=False))
        elif committed[1] == "completed" and not (restore_text or turn.final_held) and (turn.visible_text or turn.files):
            await self._finish(turn, "failed" if turn.issue else "done")
        else:
            turn.reconciling = True
            await self._settle_recovery(turn, {}, committed, recovered=False)

    @staticmethod
    def _outcome(turn, outcome):
        if outcome == ProcessingOutcome.CANCELLED:
            return "stopped"
        if outcome == ProcessingOutcome.FAILURE or turn.issue or not (turn.visible_text or turn.files):
            return "failed"
        return "done"

    async def _finish(self, turn, state, *, steps=None, recovered=False, hold=False):
        if turn.closed or self._journal is None:
            return
        turn.closed = True
        if state != "stopped":
            await self._settle_controls(turn, state)
        frame = self._reply_frame(turn, state, steps=steps or turn.steps())
        if not recovered and self._line is not None and getattr(self._line, "work", False):
            breakdown = turn.final_breakdown(getattr(self._line, "rows", OLD_STEPS))
            if breakdown["breakdown"]:
                frame.update(breakdown)
        try:
            await self._store_final(turn, frame, state)
        except sqlite3.Error:
            logger.warning("The app will retry saving a reply when storage is available.")
            self._track(self._retry_final(turn, frame, state))
        finally:
            # A held talk takes no new message while Hermes still has the stopped turn.
            if not hold and self._turns.get(turn.talk) is turn:
                del self._turns[turn.talk]
        if state == "stopped":
            # A stopped reply is saved before anything else. It proves nothing about a model pick.
            await self._report_guides(turn)

    async def _report_guides(self, turn):
        """Say what became of words handed to this turn: read by it, or taken back."""
        try:
            await control.settle_guides(self, turn)
        except Exception:
            # The journal still says "handed". The line asks again, and the turn or Hermes' record answers.
            logger.warning("The app could not save what became of words handed to a running reply.")

    async def _settle_controls(self, turn, state):
        """What a turn's end settles: words handed to it while it ran, and a model pick waiting for its first reply."""
        await self._report_guides(turn)
        if turn.talk not in self._unproven:
            return
        before = self._unproven.pop(turn.talk)
        if state == "failed" and turn.issue in (None, "failed"):
            turn.issue = "model-restored" if await control.restore_model(self, turn.talk, before) else "model-kept"

    async def _store_final(self, turn, frame, state):
        """`state` is how the turn ended. The reply's own state differs for a stopped turn that left work behind."""
        durable = frame
        if len(frame["text"]) > 65_000 and self._handoff is not None:
            try:
                body = await asyncio.to_thread(handoff.spool_body, self._handoff, self.profile, turn.request, frame["text"], self._safety_bytes)
            except OSError as error:
                raise sqlite3.OperationalError("The line hand-off is unavailable") from error
            durable = {**frame, "text": frame["text"][:32_000], "body": body}
        try:
            await self._journal.call("settle", turn.request, durable, turn.mark, state)
        except InvalidFrame:
            if self._handoff is not None:
                raise
            # A legacy text-only setup has no shared path for a body outside its envelope. The answer comes before its
            # steps: first without what each one opens to, then without the list, then with nothing about them,
            # and only then the answer itself goes.
            failure = {**{key: value for key, value in frame.items() if key not in ("breakdown", "whole")},
                       "state": "failed", "text": "", "steps": None, "say": ERRORS["too-big"]}
            for lighter in (*self._lighter(frame), failure):
                try:
                    await self._journal.call("settle", turn.request, lighter, turn.mark, state)
                    break
                except InvalidFrame:
                    if lighter is failure:
                        raise
        self._wake_outbox()

    @staticmethod
    def _lighter(frame):
        bare = {key: value for key, value in frame.items() if key not in ("breakdown", "whole")}
        if "breakdown" in frame:
            yield {**frame, "breakdown": [{key: value for key, value in step.items() if key != "detailText"} for step in frame["breakdown"]]}
            yield bare
        if frame.get("steps"):
            yield {**bare, "steps": None}

    async def _retry_final(self, turn, frame, state):
        delay = 1
        while True:
            await asyncio.sleep(delay)
            try:
                await self._store_final(turn, frame, state)
                return
            except sqlite3.Error:
                delay = min(delay * 2, 30)

    @staticmethod
    def _reply_frame(turn, state, *, steps):
        if steps and state != "writing":
            steps = {key: value for key, value in steps.items() if key != "now"}
        stop_taken = state == "stopped" and turn.stop_warning is not None
        if stop_taken:
            state = "failed"
        return {
            "type": "reply", "id": turn.request, "talk": turn.talk, "message": turn.message,
            "state": state, "text": turn.text, "steps": steps,
            "say": ERRORS[(turn.stop_warning if stop_taken else turn.issue) or "failed"] if state == "failed" else None,
            **({"stopTaken": True} if stop_taken else {}),
        }

    def status_metadata_for_turn(self, chat_id, anchor, metadata):
        """Hermes fixes this when a turn starts and hands it back with every typing refresh of that turn."""
        return {**(metadata or {}), "bwapp_turn": anchor}

    async def send_typing(self, chat_id, metadata=None):
        turn = self._turns.get(chat_id)
        # A typing refresh belongs to the turn that started it. One without that name, or for another
        # turn, is dropped, so an old turn can never show as typing under the next reply.
        if (self._line is not None and turn is not None and not turn.closed and turn.stopping is None
                and (metadata or {}).get("bwapp_turn") == turn.request):
            await self._line.send(self._line.socket, {
                "type": "typing", "id": turn.request, "talk": chat_id, "message": turn.message,
                "steps": turn.steps(self._work_enabled()),
            })

    async def _write_text(self, turn, text, *, final=False):
        try:
            frame = self._reply_frame(turn, "writing", steps=turn.steps(self._work_enabled()))
            frame["text"] = text if len(text) <= 65_000 else text[:32_000]
            wire = await asyncio.to_thread(encode, frame, reserve=256)
        except InvalidFrame:
            turn.issue = "too-big"
            return SendResult(success=False, error=ERRORS["too-big"])
        if turn.closed or turn.stopping is not None:
            turn.final_held |= final and turn.stopping is not None
            return SendResult(success=False, error="This app reply has ended.")
        turn.text, turn.preview_wire = text, wire
        turn.visible_text = bool(text.strip())
        if self._line is not None:
            await self._line.send_wire(self._line.socket, wire)
        return SendResult(success=True, message_id=turn.message)

    async def send(self, chat_id, content, reply_to=None, metadata=None):
        turn = self._turns.get(chat_id)
        anchor = reply_to or (metadata or {}).get("reply_to_message_id")
        if anchor in self._private_controls:
            return SendResult(success=True)
        if turn is None or turn.closed or anchor != turn.request or (metadata or {}).get("_interim_send"):
            return SendResult(success=False, error="There is no app reply for this message.")
        final = bool((metadata or {}).get("notify"))
        if turn.stopping is not None:
            turn.final_held |= final
            return SendResult(success=False, error="This app reply is stopping.")
        if final:
            admission = await self._admission(turn)
            if turn.closed or turn.stopping is not None:
                turn.final_held |= turn.stopping is not None
                return SendResult(success=False, error="This app reply has ended.")
            if admission is not None and admission[:2] in {("terminal", "failed"), ("terminal", "rejected")}:
                turn.issue = "failed"
                return SendResult(success=True, message_id=turn.message)
        return await self._write_text(turn, content, final=final)

    async def edit_message(self, chat_id, message_id, content, *, finalize=False, metadata=None):
        turn = self._turns.get(chat_id)
        if turn is None or turn.closed or message_id != turn.message:
            return SendResult(success=False, error="There is no app reply to update.")
        if turn.stopping is not None:
            turn.final_held |= finalize
            return SendResult(success=False, error="There is no app reply to update.")
        # Hermes can finalize a segment and still deliver more text or media.
        # Only the processing-complete hook settles the app reply.
        if content == turn.text and turn.visible_text:
            return SendResult(success=True, message_id=turn.message)
        return await self._write_text(turn, content, final=finalize)

    async def delete_message(self, chat_id, message_id):
        turn = self._turns.get(chat_id)
        if turn is None or turn.closed or message_id != turn.message:
            return False
        # The gateway can withdraw a preview for an intentional silence marker.
        # Keep the id so any later answer replaces the same app message.
        return (await self._write_text(turn, "")).success

    async def _deliver_attachments(self, event, *args, **kwargs):
        # The gateway's media callbacks often omit a reply anchor. Carry it across
        # the batch so a delayed file cannot attach to the next turn in the talk.
        token = _MEDIA_REPLY_KEY.set(event.message_id)
        try:
            return await super()._deliver_attachments(event, *args, **kwargs)
        finally:
            _MEDIA_REPLY_KEY.reset(token)

    def _media_turn(self, chat_id, reply_to):
        turn = self._turns.get(chat_id)
        anchor = reply_to or _MEDIA_REPLY_KEY.get()
        if turn is not None and not turn.closed and (turn.stopping is None or _RECOVERING_REPLY.get() is turn):
            if anchor == turn.request or (anchor is None and bound_turn() is turn):
                return turn
        return None

    async def _send_file(self, chat_id, path, caption, reply_to, file_name=None):
        turn = self._media_turn(chat_id, reply_to)
        if turn is None:
            return SendResult(success=False, error="There is no app reply for this file.")
        try:
            if self._state is None:
                raise InvalidFrame
            attachment = await asyncio.to_thread(handoff.spool_file, self._handoff, self.profile,
                                                  turn.request, path, file_name, caption or "", self._root, self._home,
                                                  self._state, self._safety_bytes)
            file_id = attachment["id"]
            if turn.closed or turn.stopping is not None and _RECOVERING_REPLY.get() is not turn or self._journal is None:
                raise InvalidFrame
            added = await self._journal.call("add_file", turn.request, {
                "type": "file", "id": turn.request, "talk": turn.talk, "message": turn.message,
                "file": attachment,
            })
            self._wake_outbox()
            turn.files += added
            return SendResult(success=True, message_id=file_id)
        except (OSError, InvalidFrame, sqlite3.Error):
            pass
        turn.issue = "file"
        return SendResult(success=False, error=ERRORS["file"], raw_response={"failure_notice_sent": True})

    async def send_document(self, chat_id, file_path, caption=None, file_name=None,
                            reply_to=None, metadata=None, **kwargs):
        return await self._send_file(chat_id, file_path, caption, reply_to, file_name)

    async def send_image_file(self, chat_id, image_path, caption=None, reply_to=None, metadata=None, **kwargs):
        return await self._send_file(chat_id, image_path, caption, reply_to)

    async def send_video(self, chat_id, video_path, caption=None, reply_to=None, metadata=None, **kwargs):
        return await self._send_file(chat_id, video_path, caption, reply_to)

    async def send_voice(self, chat_id, audio_path, caption=None, reply_to=None, metadata=None, **kwargs):
        return await self._send_file(chat_id, audio_path, caption, reply_to)

    async def send_image(self, chat_id, image_url, caption=None, reply_to=None, metadata=None):
        turn = self._media_turn(chat_id, reply_to)
        if turn is None:
            return SendResult(success=False, error="There is no app reply for this image.")
        if not image_url.startswith(("http://", "https://")):
            return SendResult(success=False, error=ERRORS["file"])
        image = f"![{caption or ''}]({image_url})"
        return await self._write_text(turn, f"{turn.text}\n\n{image}" if turn.text else image)
