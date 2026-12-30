"""Commands a turn leaves running in the background, and how a Stop ends them.

Hermes keeps a command started with `terminal(background=true)`, or handed to the background while it ran, apart
from the turn that started it. Stopping the turn by its name does not end it. (A helper agent is different on this
platform: the app cannot be handed a result later, so Hermes runs `delegate_task` inside the turn's own tool call,
and the Stop for the turn ends it.)

Hermes names each background command in its answer to the tool call that started it. The app records that
answer in the tool worker, which can outlive the turn that called it. Stop also checks the spawning
task and pins each OS process it signals with a Linux process descriptor.
"""

import ctypes
import json
import os
import re
import select
import signal
import sqlite3
import sys
from contextlib import ExitStack, closing, contextmanager
from contextvars import ContextVar
from functools import wraps
from pathlib import Path

ANSWER_LIMIT = 256 * 1024
NAME = re.compile(r"proc_[0-9a-f]{12}")
CALL_PREFIX = "call."
PROCESS_PREFIX = "process."
_spawning = ContextVar("bwapp_spawning_process", default=None)


def _owner_db(profile, *, write=False):
    from .journal import check_private_file
    path = Path(profile) / "bwapp" / "process-owners.sqlite3"
    for leaf in ("", "-journal", "-wal", "-shm"):
        check_private_file(path.with_name(path.name + leaf))
    if write:
        os.close(os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600))
    return sqlite3.connect(path.as_uri() + ("?mode=rw" if write else "?mode=ro"), uri=True, timeout=0.25)


def _owner_key(entry):
    return entry.id, boot_id(), entry.owner_task_id, entry.pid, entry.host_start_time


def _record_spawn(entry, profile, request, task):
    if entry.owner_task_id != task or not task or entry.pid_scope != "host" or entry.sandbox_key:
        return
    try:
        if type(entry.pid) is not int or type(entry.host_start_time) is not int:
            return
        with closing(_owner_db(profile, write=True)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS owners(
                       name TEXT, boot TEXT, task TEXT, pid INTEGER, start INTEGER, reply TEXT,
                       PRIMARY KEY(name,boot,task,pid,start))""")
            db.execute("INSERT OR IGNORE INTO owners VALUES (?,?,?,?,?,?)", (*_owner_key(entry), request))
    except (OSError, ValueError, sqlite3.Error):
        pass  # An unrecorded spawn can never be signaled by Stop.


def _spawn_owner(profile, identity):
    try:
        with closing(_owner_db(profile)) as db:
            row = db.execute("SELECT reply FROM owners WHERE name=? AND boot=? AND task=? AND pid=? AND start=?",
                             identity).fetchone()
            return row[0] if row else None
    except (OSError, ValueError, sqlite3.Error):
        return None


def install_spawn_binding():
    from tools.process_registry import ProcessRegistry
    original = ProcessRegistry._track_started
    if getattr(original, "_bwapp_owner_binding", False):
        return

    @wraps(original)
    def track(registry, entry, *args, **kwargs):
        if owner := _spawning.get():
            _record_spawn(entry, *owner)
        return original(registry, entry, *args, **kwargs)

    track._bwapp_owner_binding = True
    ProcessRegistry._track_started = track


@contextmanager
def spawn_scope(profile, request, task):
    token = _spawning.set((profile, request, task))
    try:
        yield
    finally:
        _spawning.reset(token)


def _linux(number, *args):
    """A Linux call by its number, the same on every machine type Hermes runs on. The Python that Hermes' own
    installer brings is built without the two below."""
    call = ctypes.CDLL(None, use_errno=True).syscall
    call.restype = ctypes.c_long
    if (answer := call(*(ctypes.c_long(value) for value in (number, *args)))) < 0:
        raise OSError(error := ctypes.get_errno(), os.strerror(error))
    return answer


def pidfd_open(pid):
    return os.pidfd_open(pid) if hasattr(os, "pidfd_open") else _linux(434, pid, 0)


def pidfd_kill(fd):
    if hasattr(signal, "pidfd_send_signal"):
        signal.pidfd_send_signal(fd, signal.SIGKILL)
    else:
        _linux(424, fd, signal.SIGKILL, 0, 0)


def supported():
    if sys.platform != "linux":
        return False
    try:
        from tools.process_registry import ProcessRegistry, process_registry
        os.close(pidfd_open(os.getpid()))
        return callable(ProcessRegistry._track_started) and callable(process_registry.get)
    except (ImportError, AttributeError, OSError):
        return False


def started(answer):
    """The registry name in Hermes' background spawn or foreground yield result."""
    if not isinstance(answer, str) or len(answer) > ANSWER_LIMIT:
        return None
    try:
        answer = json.loads(answer)
    except ValueError:
        return None
    if not isinstance(answer, dict) or (
        answer.get("output") != "Background process started" and answer.get("status") != "yielded_to_background"
    ):
        return None
    name = answer.get("session_id")
    return name if isinstance(name, str) and NAME.fullmatch(name) else None


def process_stat(pid):
    try:
        fields = Path(f"/proc/{pid}/stat").read_text().rsplit(") ", 1)[1].split()
        return int(fields[3]), int(fields[19]), fields[0]
    except (OSError, IndexError, ValueError):
        return None


def boot_id():
    return Path("/proc/sys/kernel/random/boot_id").read_text().strip()


def capture(name, profile, turn, task, called_at):
    """Save proof at the terminal worker that got this command from Hermes."""
    try:
        from tools.process_registry import process_registry

        entry = process_registry.get(name)
        if (entry is not None and entry.id == name and task and entry.owner_task_id == task
                and entry.started_at >= called_at
                and entry.pid_scope == "host" and not entry.sandbox_key
                and type(entry.pid) is int and entry.pid > 1 and type(entry.host_start_time) is int
                and (stat := process_stat(entry.pid)) and stat[:2] == (entry.pid, entry.host_start_time)
                and _spawn_owner(profile, _owner_key(entry)) == turn):
            return PROCESS_PREFIX + json.dumps([name, profile, turn, task, entry.pid, entry.host_start_time, boot_id()],
                                               separators=(",", ":"))
    except Exception:
        pass
    return name  # A name alone records that there is work to report. It never authorizes a signal.


def session_members(session):
    """Only children of an isolated Linux session can inherit its ID."""
    for path in Path("/proc").iterdir():
        if path.name.isdecimal() and (info := process_stat(path.name)) and info[0] == session and info[2] != "Z":
            yield int(path.name), info[1]


def ready(fd, timeout=0):
    poll = select.poll()
    poll.register(fd, select.POLLIN)
    return bool(poll.poll(timeout))


def end(record, profile, turn):
    """Use only verified process descriptors. Missing proof leaves the work unconfirmed."""
    if not record.startswith(PROCESS_PREFIX):
        return False
    try:
        from tools.process_registry import process_registry

        name, owner, request, task, root, start, boot = json.loads(record[len(PROCESS_PREFIX):])
        if ((owner, request) != (profile, turn) or boot != boot_id() or not NAME.fullmatch(name)
                or not task or type(root) is not int or root <= 1 or type(start) is not int):
            return False
        with ExitStack() as handles:
            root_fd = pidfd_open(root)
            handles.callback(os.close, root_fd)
            stat = process_stat(root)
            if not stat or stat[:2] != (root, start) or ready(root_fd):
                return False
            children = []
            for pid, born in session_members(root):
                if pid == root:
                    continue
                try:
                    fd = pidfd_open(pid)
                except ProcessLookupError:
                    continue
                handles.callback(os.close, fd)
                if (info := process_stat(pid)) and info[:2] == (root, born) and not ready(fd):
                    children.append(fd)
            with process_registry._lock:
                entry = process_registry._running.get(name)
                if (entry is None or entry.id != name or entry.owner_task_id != task or entry.pid_scope != "host"
                        or entry.sandbox_key or (entry.pid, entry.host_start_time) != (root, start)
                        or ready(root_fd) or _spawn_owner(profile, (name, boot, task, root, start)) != turn):
                    return False
                for fd in [*children, root_fd]:
                    try:
                        pidfd_kill(fd)
                    except ProcessLookupError:
                        continue
            return all(ready(fd, 500) for fd in [*children, root_fd]) and not any(session_members(root))
    except (OSError, ValueError, TypeError, AttributeError):
        return False
