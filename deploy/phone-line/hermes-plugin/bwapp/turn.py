"""One app message and its accumulated, presentation-safe tool steps."""

from dataclasses import dataclass, field
from datetime import datetime, timezone
from threading import Lock
from time import monotonic, time
from uuid import uuid4
from weakref import ReferenceType

from gateway.session_context import _SESSION_TURN_EVENT


from . import background
from .step_text import INPUT_LIMIT, MAX_STEPS, OLD_STEPS, StepRoom, about, bounded_input, cleaned_text, labels_for, tool_detail


@dataclass
class Turn:
    talk: str
    request: str
    started: float = field(default_factory=monotonic)
    text: str = ""
    started_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat(timespec="milliseconds"))
    preview_wire: str | None = None
    report_mark: object = None
    mark: str | None = None
    visible_text: bool = False
    files: int = 0
    issue: str | None = None
    stopping: str | None = None
    final_held: bool = False
    outcome: object = None
    reconciling: bool = False
    closed: bool = False
    _count: int = 0
    _lines: list[str] = field(default_factory=list)
    _lock: Lock = field(default_factory=Lock)

    _active: dict = field(default_factory=dict)
    _items: list = field(default_factory=list)
    _room: StepRoom = field(default_factory=StepRoom)
    _reasoning: dict = field(default_factory=dict)
    _whole: bool = True
    _version: int = 0
    # Words handed to this turn while it runs: key -> the agent that took them, and key -> whether it read them.
    _guides: dict = field(default_factory=dict)
    _guided: dict = field(default_factory=dict)
    # Updated on the adapter's loop. Calls remain here until the actual worker answers.
    report_left: object = None
    background_profile: str = ""
    left_calls: set = field(default_factory=set)
    left_names: set = field(default_factory=set)
    ending_background: bool = False
    stop_identity: tuple | None = None
    stop_warning: str | None = None
    _left_asked: set = field(default_factory=set)
    _left_ending: set = field(default_factory=set)

    @property
    def message(self):
        return f"reply.{self.request}"

    def guide(self, key, agent, text):
        """Hand the words to the agent running this turn. The lock orders this against the settling below."""
        with self._lock:
            taken = bool(agent.steer(text, ticket=guide_ticket(key)))
            if taken:
                self._guides[key] = agent
            return taken

    def holds_guide(self, key):
        with self._lock:
            return key in self._guides

    def settle_guides(self, session=None):
        """Ask each agent, once, whether this turn read the words it was handed. Unread words are taken back, so
        no later turn can pick them up. `session` limits this to the agent whose run just ended."""
        with self._lock:
            for key, agent in self._guides.items():
                if key not in self._guided and session in (None, getattr(agent, "session_id", None)):
                    self._guided[key] = not agent.withdraw_steer(guide_ticket(key))
            return dict(self._guided)

    def restore_background(self, entries):
        for entry in entries:
            if entry.startswith(background.CALL_PREFIX):
                self.left_calls.add(entry)
            else:
                self.left_names.add(entry)

    def end_left_running(self):
        self.ending_background = True
        names = self.left_names - self._left_asked
        self._left_asked.update(names)
        self._left_ending.update(names)
        return sorted(names)

    def left_answered(self, name, ended):
        self._left_ending.discard(name)
        if ended:
            self.left_names.discard(name)

    def left_unsettled(self):
        """Return whether there is work to wait for and whether any remains unconfirmed."""
        return bool(self.left_calls or self._left_ending), bool(self.left_calls or self.left_names)

    def begin(self, tool, call):
        if not isinstance(tool, str):
            return
        with self._lock:
            if len(self._active) < MAX_STEPS:
                key = call if isinstance(call, str) and call else self._version
                self._active[key] = (tool, labels_for(tool)[1])
                self._version += 1
            else:
                self._whole = False

    def add_step(self, tool, call=None, args=None, result=None, duration=None, status=None):
        if not isinstance(tool, str):
            return
        elapsed = monotonic() - self.started
        seconds = duration / 1000 if type(duration) in (int, float) and 0 <= duration < 86_400_000 else None
        ok = status in (None, "ok", "success")
        label = labels_for(tool)[0 if ok else 2]
        # A step's words never stop the turn: if they can't be worked out, the step shows its label only.
        try:
            detail, _ = tool_detail(tool, args, result) if args is not None or result is not None else (None, False)
            subject = about(tool, args)
        except Exception:
            detail, subject = None, None
        with self._lock:
            key = call if isinstance(call, str) and call else next(
                (key for key, (name, _) in self._active.items() if isinstance(key, int) and name == tool), None)
            self._active.pop(key, None)
            self._count += 1
            if len(self._lines) < 12:
                self._lines.append(label)
            self._record("did", label, max(0, elapsed - (seconds or 0)), ok,
                         subject, seconds, None, detail)

    def _record(self, kind, line, when, ok=True, subject=None, seconds=None, words=None, detail=None):
        self._version += 1
        step = self._room.take({"id": f"step-{self._version}", "kind": kind, "line": line, "about": subject,
                                "at": round(when, 3), "seconds": seconds, "ok": ok, "text": words,
                                **({"detailText": detail} if detail else {})})
        if step is not None:
            self._items.append(step)
        else:
            self._whole = False

    def interim(self, value):
        words, _ = cleaned_text(value)
        with self._lock:
            if words:
                self._record("said", "Spoke along the way", monotonic() - self.started, words=words)
            elif isinstance(value, str) and len(value) > INPUT_LIMIT:
                self._whole = False

    def reasoning(self, iteration, delta):
        if type(iteration) is not int or not 0 <= iteration <= 1_000_000 or not isinstance(delta, str) or not delta:
            return
        with self._lock:
            if iteration not in self._reasoning and len(self._items) + len(self._reasoning) >= MAX_STEPS:
                self._whole = False
                return
            when, words = self._reasoning.get(iteration, (monotonic() - self.started, ""))
            room = INPUT_LIMIT + 1 - len(words)
            if room > 0:
                self._reasoning[iteration] = (when, words + delta[:room])

    def stream_end(self, iteration, finished):
        with self._lock:
            observed = self._reasoning.pop(iteration, None)
        if observed is None:
            return
        when, raw = observed
        # An interrupted stream can stop inside a credential.
        if not finished and len(raw) <= INPUT_LIMIT:
            raw = bounded_input(raw, max(0, len(raw) - 1))
        words, _ = cleaned_text(raw)
        with self._lock:
            if words:
                self._record("think", "Thought it through", when, words=words)

    def _summary(self, writing):
        if not self._count and not writing:
            return None
        return {"count": self._count, "seconds": int(monotonic() - self.started), "lines": list(self._lines),
                **({"now": next(reversed(self._active.values()), (None, None))[1]} if writing else {})}

    def steps(self, writing=False):
        with self._lock:
            return self._summary(writing)

    def _breakdown(self, most):
        """As many steps as the line takes (`most`), in order. For an older line the first ones that finished: a slow
        early step that ends later never takes the place of one already shown."""
        rows = sorted(self._items[:most], key=lambda item: item["at"])
        return {"breakdown": rows, "whole": self._whole and len(self._items) <= most}

    def final_breakdown(self, most=OLD_STEPS):
        with self._lock:
            return self._breakdown(most)

    def progress(self, since, most=OLD_STEPS):
        with self._lock:
            if self.closed or self._version == since:
                return None
            return self._version, {"type": "work", "id": self.request, "talk": self.talk, "message": self.message,
                                   "started": self.started_at, "steps": self._summary(True), **self._breakdown(most)}


def guide_ticket(key):
    return f"bwapp.{key}"


def bound_turn(*, stopping=False):
    event = _SESSION_TURN_EVENT.get()
    turn = getattr(event, "_bwapp_turn", None)
    if turn is None or turn.closed:
        # The durable gateway FIFO reconstructs the event and restores transport provenance. And after the
        # adapter reconnects, the turn it found again stands in for the one this event was started with.
        source = getattr(event, "source", None)
        ref = getattr(source, "_transport_adapter_ref", None)
        adapter = ref() if isinstance(ref, ReferenceType) else None
        find_turn = getattr(adapter, "turn_for_event", None)
        if find_turn is not None:
            turn = find_turn(event) or turn
    # A stopped turn's later steps and thinking are not collected: its reply is frozen at the Stop.
    # `stopping` is for the one caller that still has to hear of it: a command the turn left running.
    if not isinstance(turn, Turn) or not stopping and (turn.closed or turn.stopping is not None):
        return None
    return turn


def begin_tool_step(*, tool_name, tool_call_id=None, **_):
    if (turn := bound_turn()) is not None:
        turn.begin(tool_name, tool_call_id)


def record_tool_step(*, tool_name, tool_call_id=None, args=None, result=None, duration_ms=None, status=None, **_):
    if (turn := bound_turn()) is not None:
        turn.add_step(tool_name, tool_call_id, args, result, duration_ms, status)


def watch_tool(*, tool_name, next_call, task_id=None, **_):
    """Observe the actual tool worker, even if the agent stops waiting for it."""
    if tool_name not in {"terminal", "delegate_task"}:
        return next_call()
    turn = bound_turn(stopping=True)
    if turn is None or turn.report_left is None:
        return next_call()
    marker = background.CALL_PREFIX + uuid4().hex
    if not turn.report_left(marker):
        return '{"error":"I could not start this work while the app line was unavailable."}'
    # An exception can leave work whose result we never saw. Keep the marker in that case.
    called_at = time()
    with background.spawn_scope(turn.background_profile, turn.request, task_id):
        result = next_call()
    name = background.started(result) if tool_name == "terminal" else None
    if name is not None:
        name = background.capture(name, turn.background_profile, turn.request, task_id, called_at)
    turn.report_left(marker, finished=True, name=name)
    return result


def observe_stream_delta(*, delta, kind, iteration=0, **_):
    if kind == "reasoning" and type(iteration) is int and (turn := bound_turn()) is not None:
        turn.reasoning(iteration, delta)


def observe_stream_end(*, iteration=0, finished=False, **_):
    if type(iteration) is int and (turn := bound_turn()) is not None:
        turn.stream_end(iteration, finished)


def observe_interim(*, text, **_):
    if (turn := bound_turn()) is not None:
        turn.interim(text)


def settle_guides_at_run_end(*, session_id=None, **_):
    # Runs on the agent's thread when its answer is complete: nothing can reach this turn after it.
    if session_id is not None and (turn := bound_turn()) is not None:
        turn.settle_guides(session_id)


def report_seen(**_):
    if (turn := bound_turn()) is not None and turn.report_mark is not None:
        turn.report_mark("seen")
