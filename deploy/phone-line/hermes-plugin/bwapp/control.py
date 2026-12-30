"""The fixed controls the line may ask for: one talk's model and effort, and words for the turn that is running.

Model and effort go to Hermes as its own `/model` and `/reasoning` commands for that talk's session. They are never
chat: the model is not called and nothing is added to the talk. What comes back is read from the gateway afterwards.

Words for a running turn go to that turn's agent with a ticket. The agent adds them after its current step. When the
turn ends the ticket says whether it read them. The line decides what to do with the words the agent took back.
"""

import asyncio
import logging
import re
import sqlite3
from contextlib import nullcontext
from time import monotonic, time

from .bridge import InvalidFrame, encode, valid_id
from .journal import digest_wire
from .turn import guide_ticket

logger = logging.getLogger(__name__)
MODEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/@+-]{0,159}")
PROVIDER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,79}")
GUIDE_BYTES = 16 * 1024
# How long a turn that was just taken in has to build its agent before the words go the ordinary way.
AGENT_WAIT = 3.0
REFUSALS = {
    "model-unknown": "That model isn't one this agent can use right now.",
    "model-confirm": "That model needs a yes on your OS before it can be used here.",
    "model-refused": "The model didn't change.",
    "effort-unavailable": "That model doesn't take that effort. Open the picker and choose another level.",
    "unconfirmed": "I couldn't confirm the change. Open the picker again to check it.",
    "letting-go": "The reply you stopped is still winding down. Change this in a moment.",
}


def efforts():
    from hermes_constants import VALID_REASONING_EFFORTS
    return ("none", *VALID_REASONING_EFFORTS)


def profile_scope(adapter):
    """A gateway serving several profiles reads settings and sign-ins from the profile this adapter belongs to."""
    if getattr(getattr(getattr(adapter, "gateway_runner", None), "config", None), "multiplex_profiles", False):
        from gateway.run import _profile_runtime_scope
        return _profile_runtime_scope(adapter._home)
    return nullcontext()


def choice_of(frame):
    """The pick in a control frame: only a model with its provider, and a level. Never words to run."""
    if not frame.keys() <= {"type", "id", "profile", "talk", "set"}:
        raise InvalidFrame
    pick = frame.get("set", {})
    if not isinstance(pick, dict) or ("set" in frame and not pick) or not pick.keys() <= {"model", "provider", "effort"}:
        raise InvalidFrame
    model, provider, effort = pick.get("model"), pick.get("provider"), pick.get("effort")
    if (model is None) != (provider is None) or effort is not None and effort not in efforts():
        raise InvalidFrame
    if model is not None and not (isinstance(model, str) and MODEL.fullmatch(model)
                                  and isinstance(provider, str) and PROVIDER.fullmatch(provider)):
        raise InvalidFrame
    return (model, provider) if model is not None else None, effort


def reachable(adapter, route):
    """Hermes takes a model it does not know with only a warning, so check its own list of what this profile can use."""
    from hermes_cli.inventory import build_model_options_payload, load_picker_context
    with profile_scope(adapter):
        providers = build_model_options_payload(load_picker_context()).get("providers") or []
    return any(row.get("slug") == route[1] and row.get("authenticated") is not False
               and route[0] in (row.get("models") or []) for row in providers)


def model_of(adapter, key):
    """This talk's own model as the gateway holds it, or None while it runs the profile's."""
    runner = adapter.gateway_runner
    # After a restart Hermes reads a saved pick back only when the talk's next turn starts. Ask it to do that now.
    runner._rehydrate_session_model_override(key)
    pick = (getattr(runner, "_session_model_overrides", None) or {}).get(key) or {}
    return (pick["model"], pick.get("provider") or "") if pick.get("model") else None


def effort_of(adapter, event, key):
    """The level the next turn of this talk runs at, and whether the talk has its own."""
    runner = adapter.gateway_runner
    state = runner._peek_session_state(key)
    own = state is not None and state.conversation.reasoning_override is not None
    with profile_scope(adapter):
        config = runner._resolve_session_reasoning_config(
            source=event.source, session_key=key, model=(model_of(adapter, key) or ("",))[0])
    if config is None:
        return "medium", own  # Hermes' own default when nothing sets a level
    return ("none" if config.get("enabled") is False else config.get("effort") or "medium"), own


async def set_model(adapter, talk, label, route):
    # The reset verb is always session-scoped and rejects flags.
    await adapter._command(talk, label, f"/model {route[0]} --provider {route[1]} --session" if route else "/model reset")


def route_efforts(adapter, event, key):
    from agent.reasoning_effort import route_supported_efforts
    with profile_scope(adapter):
        model, runtime = adapter.gateway_runner._resolve_session_agent_runtime(
            source=event.source, session_key=key, fallback=False, record_notice=False)
        if not model or not runtime.get("provider"):
            return ()
        return route_supported_efforts(runtime["provider"], model, runtime.get("api_mode"), runtime.get("base_url"))


async def control(adapter, socket, talk, request, frame):
    try:
        route, effort = choice_of(frame)
    except InvalidFrame:
        await adapter._error(socket, request, "invalid", talk=talk)
        return
    event = adapter._event(talk, f"control.{request}", "", command=True)
    if event is None:
        await adapter._error(socket, request, "wrong-profile", talk=talk)
        return
    key, runner = adapter._event_session_key(event), adapter.gateway_runner
    reservation = None
    if route or effort:
        if talk in adapter._changing_talks:
            await adapter._error(socket, request, "control-refused", talk=talk, say="A change is already on its way for this talk.")
            return
        reservation = adapter._changing_talks[talk] = asyncio.Event()
    try:
        await _control_reserved(adapter, socket, talk, request, event, key, runner, route, effort)
    finally:
        if reservation is not None:
            del adapter._changing_talks[talk]
            reservation.set()


async def _control_reserved(adapter, socket, talk, request, event, key, runner, route, effort):
    effort_unchanged = False
    async with adapter._control_lock:
        if route or effort:
            held = adapter._turns.get(talk)
            if held is not None and held.closed and held.stopping is not None:
                # The owner sees that reply as stopped, so "working" would be wrong. Hermes still has its turn.
                await adapter._error(socket, request, "control-refused", talk=talk, say=REFUSALS["letting-go"])
                return
            if held is not None or runner._is_session_running(key):
                await adapter._error(socket, request, "busy", talk=talk)
                return
            try:
                refusal = await _apply(adapter, talk, request, event, key, route, effort)
            except Exception:
                logger.warning("The app could not change how a talk runs.")
                refusal = "unconfirmed"
            effort_unchanged = refusal == "effort-unchanged"
            if refusal and not effort_unchanged:
                await adapter._error(socket, request, "control-refused", talk=talk, say=REFUSALS[refusal])
                return
            logger.info("The app changed how a talk runs.")
        model, (level, own) = model_of(adapter, key), effort_of(adapter, event, key)
    await adapter._line.send(socket, {
        "type": "controlled", "id": request, "talk": talk, "model": model and model[0], "provider": model and model[1],
        "effort": level, "effortOwn": own,
        **({"effortUnchanged": True} if effort_unchanged else {}),
    })


async def _apply(adapter, talk, request, event, key, route, effort):
    """Apply a pick and read it back. Returns the name of a refusal, or None when Hermes took it."""
    from tools import slash_confirm
    changed = False
    if route:
        if not await asyncio.to_thread(reachable, adapter, route):
            return "model-unknown"
        if effort:
            from agent.reasoning_effort import route_supported_efforts
            if effort not in route_supported_efforts(route[1], route[0]):
                return "effort-unavailable"
        before, asked = model_of(adapter, key), slash_confirm.get_pending(key)
        await set_model(adapter, talk, f"control.{request}.model", route)
        after = model_of(adapter, key)
        changed = after != before
        if not asked and slash_confirm.get_pending(key):
            # Hermes wants a yes for this model (its cost or data rules). The owner's next message must not answer it.
            slash_confirm.clear(key)
            if not changed:
                return "model-confirm"
        if not changed and after != route:
            return "model-refused"
        if changed:
            # Its first reply proves the pick. Until then the talk remembers the model that last worked.
            adapter._unproven.setdefault(talk, before)
    if effort:
        async with adapter.gateway_runner._model_switch_lock():
            try:
                allowed = await asyncio.to_thread(route_efforts, adapter, event, key)
            except Exception:
                logger.warning("The app could not check what effort this talk's model takes.")
                return "effort-unchanged" if changed else "unconfirmed"
            if effort not in allowed:
                return "effort-unchanged" if changed else "effort-unavailable"
            try:
                await adapter._command(talk, f"control.{request}.effort", f"/reasoning {effort}")
            except Exception:
                logger.warning("The app could not finish asking Hermes to change effort.")
            if effort_of(adapter, event, key) != (effort, True):
                return "effort-unchanged" if changed else "unconfirmed"
    return None


async def restore_model(adapter, talk, before):
    """Put a talk back on the model it had before a pick whose first reply failed. True when it is back."""
    event = adapter._event(talk, f"restore.{talk}", "", command=True)
    if event is None:
        return False
    key = adapter._event_session_key(event)
    try:
        async with adapter._control_lock:
            for attempt in range(6):
                await set_model(adapter, talk, f"restore.{talk}.{attempt}", before)
                if model_of(adapter, key) == before:
                    return True
                await asyncio.sleep(0.5)  # Hermes refuses while it still lists the failed turn as running
    except Exception:
        logger.warning("The app could not put a talk back on its earlier model.")
    return False


def steerable(adapter, turn, target, key):
    """The agent running this exact turn, or None while Hermes has not built it or runs something else."""
    from gateway.run import _AGENT_PENDING_SENTINEL
    if turn is None or turn.closed or turn.request != target or turn.stopping is not None or turn.reconciling:
        return None
    state = adapter.gateway_runner._peek_session_state(key)
    slot = getattr(state, "turn", None)
    agent = getattr(slot, "agent", None)
    if (agent is None or agent is _AGENT_PENDING_SENTINEL or getattr(slot.running_event(), "message_id", None) != target
            or not callable(getattr(agent, "withdraw_steer", None))
            # Hermes' optional Codex app-server runtime runs its own steps and never reads this buffer.
            or getattr(agent, "api_mode", None) == "codex_app_server"):
        return None
    return agent


async def report_guide(adapter, socket, row, state):
    if state in {"uncertain", "not-sent", "not-running"}:
        code = {"uncertain": "guide-uncertain", "not-sent": "guide-not-sent", "not-running": "not-running"}[state]
        await adapter._error(socket, row["key"], code, talk=row["talk"])
    else:
        await adapter._line.send(socket, {
            "type": "guided", "id": row["key"], "talk": row["talk"], "target": row["target"], "taken": state == "taken"})


async def guided(adapter, row, state):
    if await adapter._journal.call("settle_guide", row["key"], row["talk"], row["target"], row["ticket"], state) and adapter._line is not None:
        await report_guide(adapter, adapter._line.socket, row, state)


async def settle_guides(adapter, turn):
    """The turn is over: report each set of words as read by it, or taken back."""
    for key, taken in turn.settle_guides().items():
        row = await adapter._journal.call("guide", key)
        if row is not None and (row["talk"], row["target"], row["ticket"]) == (turn.talk, turn.request, guide_ticket(key)):
            await guided(adapter, row, "taken" if taken else "missed")


async def settle_lost_guides(adapter):
    """Only a settled ticket proves delivery. Hermes' transcript doesn't store these tickets."""
    for row in await adapter._journal.call("handed_guides"):
        if row["key"] in adapter._guide_claims:
            continue
        turn = adapter._turns.get(row["talk"])
        if turn is not None and turn.request == row["target"] and turn.holds_guide(row["key"]):
            continue  # that turn's end reports it
        await guided(adapter, row, "uncertain")


async def guide(adapter, socket, talk, request, frame):
    target, text = frame.get("target"), frame.get("text")
    bound = "during" in frame
    if (set(frame) - {"during"} != {"type", "id", "profile", "talk", "target", "text"} or not valid_id(target)
            or bound and frame["during"] != f"reply.{target}"
            or not isinstance(text, str) or not text.strip() or len(text.encode("utf-8", "replace")) > GUIDE_BYTES):
        await adapter._error(socket, request, "invalid", talk=talk)
        return
    fingerprint = {"talk": talk, "target": target, "text": text}
    if bound:
        fingerprint["during"] = frame["during"]
    digest = digest_wire(encode(fingerprint))
    while claim := adapter._guide_claims.get(request):
        await claim.wait()
    claim = adapter._guide_claims[request] = asyncio.Event()
    try:
        await _guide_claim(adapter, socket, talk, request, target, text, bound, digest)
    finally:
        del adapter._guide_claims[request]
        claim.set()


async def _guide_claim(adapter, socket, talk, request, target, text, bound, digest):
    receipt = {"id": request, "talk": talk, "target": target}
    try:
        if row := await adapter._journal.call("guide", request):
            if row["digest"] != digest:
                await adapter._error(socket, request, "conflict", talk=talk)
            elif row["state"] != "handed":
                await report_guide(adapter, socket, row, row["state"] if row["ticket"] == guide_ticket(request) else "uncertain")
            elif ((holder := adapter._turns.get(talk)) is None or holder.request != target
                  or not holder.holds_guide(request)):
                await guided(adapter, row, "uncertain")
            elif holder.closed or holder.stopping is not None:
                # That turn has ended or is being stopped, and what became of its words could not be saved then.
                await settle_guides(adapter, holder)
            else:
                await adapter._line.send(socket, {"type": "guiding", **receipt})
            return
        event = adapter._event(talk, f"guide.{request}", "", command=True)
        if event is None or await adapter._journal.call("turn", request) is not None:
            await adapter._error(socket, request, "wrong-profile" if event is None else "conflict", talk=talk)
            return
        await adapter._journal.call("hand_guide", request, talk, target, digest, text.strip(), time(), guide_ticket(request))
        row = await adapter._journal.call("guide", request)
        key, deadline = adapter._event_session_key(event), monotonic() + AGENT_WAIT
        turn = adapter._turns.get(talk)
        while steerable(adapter, turn, target, key) is None:
            if (turn is None or turn.closed or turn.stopping is not None or turn.request != target
                    or monotonic() >= deadline):
                prior = await adapter._journal.call("turn", target) if bound else None
                if prior is not None and prior["talk"] == talk and prior["state"] == "stopped":
                    state = "not-sent"
                else:
                    state = "not-running"
                await guided(adapter, row, state)
                return
            await asyncio.sleep(0.05)
        # No waiting between this check and the hand-over: the turn cannot end in between on this loop.
        agent = steerable(adapter, turn, target, key)
        if agent is None or adapter._turns.get(talk) is not turn or not turn.guide(request, agent, text.strip()):
            await guided(adapter, row, "missed")
            return
    except sqlite3.Error:
        await adapter._error(socket, request, "storage", talk=talk)
        return
    await adapter._line.send(socket, {"type": "guiding", **receipt})
