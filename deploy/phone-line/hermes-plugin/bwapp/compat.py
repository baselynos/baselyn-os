"""Fail closed when the gateway lacks the native interfaces this adapter uses."""

import re
import sqlite3
from contextlib import closing

INCOMPATIBLE = "The Baselyn app needs a compatible Hermes gateway."
MIN_HERMES = (0, 23, 2)
MAX_HERMES = (1, 2, 0)
MIN_SCHEMA = 33
_VERSION_SEGMENT = re.compile(r"^\d+")


def supports_version(version):
    # The original pre-1.0 range, then the 1.x lines a build of which passed the whole upgrade check: 1.0.2 and 1.0.3,
    # and 1.1 from 1.1.2. A later fix release of 1.1 is let in, and require_core below still looks at what it offers.
    return version is not None and (MIN_HERMES <= version < (1, 0, 0) or (1, 0, 2) <= version < (1, 0, 4)
                                    or (1, 1, 2) <= version < MAX_HERMES)


class IncompatibleHermes(RuntimeError):
    pass


def parse_hermes_version(raw):
    parts = re.split(r"[-+]", str(raw).strip().lstrip("v"), maxsplit=1)[0].split(".")
    parts += ["0"] * (3 - len(parts))
    out = []
    for segment in parts[:3]:
        match = _VERSION_SEGMENT.match(segment.strip())
        if match is None:
            return None
        out.append(int(match.group(0)))
    return tuple(out)


def runtime_store_error():
    try:
        from persistence.core.errors import AuthorityRefusal
        return AuthorityRefusal
    except ImportError:
        from hermes_state_runtime import RuntimeStoreError
        return RuntimeStoreError


def require_core():
    from dataclasses import fields
    from inspect import signature
    from gateway.config import Platform
    from gateway.platforms import _shared, base, event
    from gateway import session_context
    from gateway.run_startup import GatewayStartupMixin
    from gateway.session import SessionSource
    from gateway import session_authorities, session_contract
    from gateway.session_authority import SessionAuthority
    from hermes_cli import profiles
    from hermes_cli.plugins import VALID_HOOKS
    from hermes_cli.plugins_manifest import running_hermes_version
    from hermes_constants import get_default_hermes_root, get_hermes_home
    from websockets.asyncio.client import connect
    RuntimeStoreError = runtime_store_error()

    def require_members(obj, names):
        if any(not callable(getattr(obj, name, None)) for name in names.split()):
            raise IncompatibleHermes

    version = parse_hermes_version(running_hermes_version())
    if not supports_version(version):
        raise IncompatibleHermes
    require_members(connect, "process_redirect")
    if not {"proxy", "max_size"} <= signature(connect).parameters.keys():
        raise IncompatibleHermes
    require_members(_shared, "get_scoped_secret")
    require_members(profiles, "current_profile_name")
    require_members(base, "BasePlatformAdapter SendResult cache_media_bytes_async get_inbound_media_max_bytes")
    require_members(event, "MessageEvent MessageType ProcessingOutcome")
    require_members(session_context._SESSION_TURN_EVENT, "get")
    # Stop names one turn: its queued admission, or the run that claimed it.
    require_members(SessionAuthority, "cancel_queued interrupt receipt resolve_unknown")
    require_members(session_authorities, "authority_for_home")
    require_members(session_contract, "SessionActor SessionRef")
    def takes(fn, names):
        # Called with exactly these. More that Hermes adds is fine while it is optional (1.1 gave interrupt one).
        given = signature(fn).parameters
        return (set(names.split()) <= given.keys()
                and all(p.default is not p.empty for name, p in given.items() if name not in {"self", *names.split()}))

    if (not takes(SessionAuthority.cancel_queued, "actor ref admission_id")
            or not takes(SessionAuthority.interrupt, "actor ref generation")
            or not takes(SessionAuthority.receipt, "actor ref admission_id")
            or not takes(SessionAuthority.resolve_unknown, "actor ref admission_id generation")
            or "stale_generation" not in SessionAuthority.interrupt.__code__.co_consts
            or "reason" not in RuntimeStoreError.__init__.__code__.co_varnames):
        raise IncompatibleHermes
    require_members(base.BasePlatformAdapter,
                    "build_source handle_message _mark_connected _mark_degraded _mark_disconnected "
                    "_set_fatal_error _event_session_key _extract_response_content _deliver_attachments "
                    "_dispatch_inline_reply")
    for cls, expected in (
        (event.MessageEvent, "source message_id text user_id message_type allow_gateway_control "
         "media_urls media_types media_filenames reply_to_message_id reply_to_text reply_to_is_own_message "
         "_gateway_accepted"),
        (SessionSource, "chat_id profile"),
        (base.CachedMedia, "path media_type"),
    ):
        if not set(expected.split()) <= {field.name for field in fields(cls)}:
            raise IncompatibleHermes
    for method, name in (
        (SessionAuthority._admitted, "_on_commit"),
        (GatewayStartupMixin._finish_startup_restore, "_startup_restore_in_progress"),
        (event.MessageEvent.accept_interrupt, "_interrupt_accepted"),
        (base.BasePlatformAdapter.build_source, "_transport_adapter_ref"),
        (base.BasePlatformAdapter.build_source, "profile_route_rejected"),
        (base.BasePlatformAdapter.__init__, "_owner_profile"),
    ):
        if name not in method.__code__.co_names and name not in method.__code__.co_consts:
            raise IncompatibleHermes
    if (not {"pre_llm_call", "post_tool_call"} <= VALID_HOOKS
            or any(not callable(fn) for fn in (get_hermes_home, get_default_hermes_root, Platform))
            or not all(hasattr(event.ProcessingOutcome, field) for field in ("SUCCESS", "FAILURE", "CANCELLED"))
            or not all(hasattr(event.MessageType, field) for field in ("TEXT", "COMMAND"))):
        raise IncompatibleHermes


def supports_steps():
    try:
        from inspect import signature
        from hermes_cli.plugins import VALID_HOOKS
        from model_tools import _emit_post_tool_call_hook
        from agent.stream_delivery import StreamDeliveryMixin
        from agent.plugin_stream_hooks import enqueue_plugin_stream_hook
        return ({"pre_tool_call", "post_tool_call", "on_stream_start", "on_stream_delta",
                 "on_stream_end", "on_interim_message"} <= VALID_HOOKS
                and {"function_args", "result", "tool_call_id", "duration_ms", "status"}
                    <= signature(_emit_post_tool_call_hook).parameters.keys()
                and callable(enqueue_plugin_stream_hook)
                and callable(getattr(StreamDeliveryMixin, "_stream_hook_base_payload", None)))
    except (ImportError, AttributeError, TypeError, ValueError):
        return False


def supports_control():
    """Hermes' own per-talk model and effort commands, its picker inventory and the places their result is read back."""
    try:
        from gateway.run import GatewayRunner, _profile_runtime_scope
        from hermes_cli.inventory import build_model_options_payload, load_picker_context
        from hermes_constants import VALID_REASONING_EFFORTS
        from tools import slash_confirm
        return (all(callable(getattr(GatewayRunner, name, None)) for name in (
                    "_handle_model_command", "_handle_reasoning_command", "_resolve_session_reasoning_config",
                    "_peek_session_state", "_is_session_running", "_rehydrate_session_model_override",
                    "_model_switch_lock", "_resolve_session_agent_runtime"))
                and all(callable(fn) for fn in (build_model_options_payload, load_picker_context, _profile_runtime_scope,
                                                slash_confirm.get_pending, slash_confirm.clear))
                and {"low", "medium", "high"} <= set(VALID_REASONING_EFFORTS))
    except (ImportError, AttributeError, TypeError):
        return False


def supports_guide():
    """A steer the running turn's agent takes with a ticket, so it can say afterwards whether that turn read it."""
    try:
        from inspect import signature
        from agent.interrupt_control import InterruptControlMixin
        from gateway.run import GatewayRunner, _AGENT_PENDING_SENTINEL
        from gateway.session_state import TurnState
        from hermes_cli.plugins import VALID_HOOKS
        return ("ticket" in signature(InterruptControlMixin.steer).parameters
                and callable(getattr(InterruptControlMixin, "withdraw_steer", None))
                and callable(getattr(InterruptControlMixin, "_drain_leftover_steer", None))
                and callable(getattr(TurnState, "running_event", None)) and "agent" in TurnState.__dataclass_fields__
                and callable(getattr(GatewayRunner, "_peek_session_state", None))
                and _AGENT_PENDING_SENTINEL is not None and "post_llm_call" in VALID_HOOKS)
    except (ImportError, AttributeError, TypeError, ValueError):
        return False


def require_schema(home):
    tables = {
        "schema_version": {"version"},
        "sessions": {"id", "source", "chat_id", "origin_json"},
        "session_admissions": {"seq", "admission_id", "request_id", "status", "outcome", "target_session_id",
                               "generation", "principal_id", "payload_json"},
        "state_meta": {"key", "value"},
    }
    try:
        with closing(sqlite3.connect(f"{(home / 'state.db').as_uri()}?mode=ro", uri=True, timeout=1)) as db:
            for table, required in tables.items():
                columns = {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}
                if not required <= columns:
                    raise IncompatibleHermes
            row = db.execute("SELECT version FROM schema_version LIMIT 1").fetchone()
            if not row or type(row[0]) is not int or row[0] < MIN_SCHEMA:
                raise IncompatibleHermes
    except sqlite3.Error:
        raise IncompatibleHermes from None
