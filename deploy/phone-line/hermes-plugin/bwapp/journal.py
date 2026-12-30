"""Per-profile durable receipts and a replayable, acknowledged outbox."""

import asyncio
import fcntl
import hashlib
import json
import os
import sqlite3
import stat
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from math import isfinite
from time import time
from typing import NamedTuple

from .bridge import InvalidFrame, encode
from .phone_native import is_phone_admission


class Admission(NamedTuple):
    """Hermes' own record of one app message: where it stands, and the names that stop that one turn."""
    status: str
    outcome: str | None = None
    text: str = ""
    id: str | None = None
    session: str | None = None
    generation: int | None = None


UNREADABLE_ADMISSION = Admission("unreadable")


class JournalWorker:
    """Own the SQLite connection and order all bridge disk work on one thread."""

    def __init__(self):
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="bwapp-journal")
        self.journal = None

    async def open(self, home):
        def open_journal():
            self.journal = Journal(home)

        await self._run(open_journal)

    async def call(self, method, *args):
        def work():
            return getattr(self.journal, method)(*args)

        return await self._run(work)

    async def close(self):
        def close_journal():
            if self.journal is not None:
                self.journal.close()
                self.journal = None

        try:
            await self._run(close_journal)
        finally:
            self.executor.shutdown(wait=False)

    async def _run(self, func):
        return await asyncio.get_running_loop().run_in_executor(self.executor, func)


def check_private_file(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
            or stat.S_IMODE(info.st_mode) != 0o600):
        raise PermissionError("The app journal files must be private.")


class Journal:
    def __init__(self, home):
        directory = home / "bwapp"
        directory.mkdir(mode=0o700, exist_ok=True)
        mode = directory.lstat()
        if not stat.S_ISDIR(mode.st_mode) or mode.st_uid != os.getuid() or mode.st_mode & 0o077:
            raise PermissionError("The app journal directory must be private.")
        check_private_file(directory / "bridge.lock")
        self.fd = os.open(directory / "bridge.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        self.db = None
        try:
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            path = directory / "bridge.sqlite3"
            for name in ("bridge.lock", path.name, path.name + "-wal", path.name + "-shm"):
                check_private_file(directory / name)
            os.close(os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600))
            self.db = sqlite3.connect(path, timeout=1)
            self.db.row_factory = sqlite3.Row
            self.db.executescript("""
                PRAGMA journal_mode=WAL;
                PRAGMA synchronous=FULL;
                CREATE TABLE IF NOT EXISTS turns (
                    key TEXT PRIMARY KEY,
                    talk TEXT NOT NULL,
                    digest TEXT NOT NULL,
                    state TEXT NOT NULL,
                    input TEXT,
                    preview TEXT,
                    mark TEXT
                );
                CREATE TABLE IF NOT EXISTS outbox (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT,
                    identity TEXT NOT NULL UNIQUE,
                    wire TEXT
                );
                CREATE INDEX IF NOT EXISTS pending_outbox ON outbox(seq) WHERE wire IS NOT NULL;
                CREATE TABLE IF NOT EXISTS guides (
                    key TEXT PRIMARY KEY,
                    talk TEXT NOT NULL,
                    target TEXT NOT NULL,
                    digest TEXT NOT NULL,
                    state TEXT NOT NULL,
                    text TEXT,
                    at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS stops (
                    key TEXT PRIMARY KEY,
                    talk TEXT NOT NULL,
                    stop TEXT NOT NULL,
                    at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS left_running (
                    key TEXT NOT NULL,
                    name TEXT NOT NULL,
                    PRIMARY KEY (key, name)
                );
                CREATE TABLE IF NOT EXISTS restore_retired (key TEXT PRIMARY KEY);
            """)
            columns = {row["name"] for row in self.db.execute("PRAGMA table_info(turns)")}
            if "mark" not in columns:
                with self.db:
                    self.db.execute("ALTER TABLE turns ADD COLUMN mark TEXT")
            if "ticket" not in {row["name"] for row in self.db.execute("PRAGMA table_info(guides)")}:
                with self.db:
                    self.db.execute("ALTER TABLE guides ADD COLUMN ticket TEXT")
            stop_columns = {row["name"] for row in self.db.execute("PRAGMA table_info(stops)")}
            with self.db:
                if "admission" not in stop_columns:
                    self.db.execute("ALTER TABLE stops ADD COLUMN admission TEXT")
                    self.db.execute("ALTER TABLE stops ADD COLUMN session TEXT")
                    self.db.execute("ALTER TABLE stops ADD COLUMN generation INTEGER")
        except BaseException:
            self.close()
            raise

    def close(self):
        if self.db is not None:
            self.db.close()
        os.close(self.fd)

    def turn(self, key):
        return self.db.execute("SELECT * FROM turns WHERE key=?", (key,)).fetchone()

    def unsettled(self):
        return self.db.execute("SELECT * FROM turns WHERE state IN ('queued', 'running')").fetchall()

    def accept(self, key, talk, wire, digest):
        with self.db:
            self.db.execute(
                "INSERT INTO turns(key,talk,digest,state,input) VALUES(?,?,?,'queued',?)",
                (key, talk, digest, wire),
            )

    def start(self, key):
        with self.db:
            self.db.execute("UPDATE turns SET state='running' WHERE key=? AND state='queued'", (key,))

    def stop(self, key, talk, stop, at):
        """A Stop reached this turn. Its talk is kept until Hermes lets go of the turn or the hold runs out."""
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO stops(key,talk,stop,at) VALUES(?,?,?,?)", (key, talk, stop, at))

    def stops(self):
        now = time()
        stops = [dict(row) for row in self.db.execute("SELECT * FROM stops ORDER BY at")]
        for stop in stops:
            at = stop["at"]
            stop["at"] = min(at, now) if type(at) in (int, float) and isfinite(at) else now
        return stops

    def bind_stop(self, key, admission, session, generation):
        """Store a claim only after reading it by the reply's original request and talk."""
        with self.db:
            return self.db.execute("""UPDATE stops
                SET admission=?,session=?,generation=? WHERE key=?""",
                (admission, session, generation, key)).rowcount == 1

    def release_stop(self, key):
        with self.db:
            self.db.execute("DELETE FROM stops WHERE key=?", (key,))
            self.db.execute("""DELETE FROM left_running WHERE key=? AND EXISTS (
                SELECT 1 FROM turns WHERE key=? AND state NOT IN ('queued', 'running'))""", (key, key))

    def left_running(self, key):
        """The background commands this turn started, by the names Hermes gave them, that a Stop may still end."""
        return [row["name"] for row in self.db.execute("SELECT name FROM left_running WHERE key=? ORDER BY name", (key,))]

    def change_left_running(self, key, add, remove=None):
        """Replace a tool's in-flight marker and record its process name in one transaction."""
        with self.db:
            if add is not None:
                self.db.execute("""INSERT OR IGNORE INTO left_running(key,name) SELECT ?,? WHERE EXISTS (
                    SELECT 1 FROM turns WHERE key=? AND (state='running' OR key IN (SELECT key FROM stops)))""",
                                (key, add, key))
            if remove is not None:
                self.db.execute("DELETE FROM left_running WHERE key=? AND name=?", (key, remove))

    def mark(self, key, mark):
        with self.db:
            self._write_mark(key, mark)

    def _write_mark(self, key, mark):
        row = self.turn(key)
        if mark is None or row is None or row["mark"] == "seen" or row["mark"] == mark:
            return
        for state in ("sent", "seen") if mark == "seen" and row["mark"] is None else (mark,):
            frame = {"type": "mark", "id": key, "talk": row["talk"],
                     "message": "reply." + key, "mark": state}
            self._enqueue(key, f"mark.{key}.{state}", encode(frame, reserve=32))
        self.db.execute("UPDATE turns SET mark=? WHERE key=?", (mark, key))

    def settle(self, key, frame, mark=None, state=None):
        """`state` is how the turn ended when the reply's own state says something else: a stopped turn whose
        reply had to say that some of its work may still be running."""
        with self.db:
            self._write_mark(key, mark)
            self.db.execute(
                "UPDATE turns SET state=?,input=NULL,preview=NULL WHERE key=?",
                (state or frame["state"], key),
            )
            if (state or frame["state"]) != "stopped":
                # A reply that ended by itself keeps what it started. No Stop will ask for these names.
                self.db.execute("DELETE FROM left_running WHERE key=?", (key,))
            self._enqueue(key, "reply." + key, encode(frame, reserve=32))
            self._prune(key)

    def guide(self, key):
        return self.db.execute("SELECT * FROM guides WHERE key=?", (key,)).fetchone()

    def hand_guide(self, key, talk, target, digest, text, at, ticket=None):
        """Saved before the agent gets the words, so they are never handed over twice."""
        with self.db:
            self.db.execute("INSERT INTO guides(key,talk,target,digest,state,text,at,ticket) VALUES(?,?,?,?,'handed',?,?,?)",
                            (key, talk, target, digest, text, at, ticket))

    def settle_guide(self, key, talk, target, ticket, state):
        """True for the one caller that settles it."""
        with self.db:
            return self.db.execute("""UPDATE guides SET state=?,text=NULL WHERE key=? AND talk=? AND target=?
                AND ticket IS ? AND state='handed'""", (state, key, talk, target, ticket)).rowcount == 1

    def handed_guides(self):
        return self.db.execute("SELECT * FROM guides WHERE state='handed'").fetchall()

    def count_files(self, key):
        return self.db.execute("SELECT count(*) FROM outbox WHERE identity GLOB ?", (f"file.{key}.*",)).fetchone()[0]

    def add_file(self, key, frame):
        identity = f'file.{key}.{frame["file"]["id"]}'
        if self.db.execute("SELECT 1 FROM outbox WHERE identity=?", (identity,)).fetchone():
            return False
        with self.db:
            self._enqueue(key, identity, encode(frame, reserve=32))
        return True

    def _enqueue(self, key, identity, wire):
        self.db.execute("""INSERT OR IGNORE INTO outbox(identity,wire)
                        SELECT ?,? WHERE NOT EXISTS (SELECT 1 FROM restore_retired WHERE key=?)""",
                        (identity, wire, key))

    def next_frame(self, cursor):
        return self.db.execute(
            "SELECT seq,wire FROM outbox WHERE wire IS NOT NULL AND seq>? ORDER BY seq LIMIT 1", (cursor,),
        ).fetchone()

    def ack(self, seq):
        with self.db:
            row = self.db.execute("SELECT identity FROM outbox WHERE seq=?", (seq,)).fetchone()
            if row is None:
                return
            _, key, *_ = row["identity"].split(".")
            self.db.execute("UPDATE outbox SET wire=NULL WHERE seq=? AND wire IS NOT NULL", (seq,))
            self._prune(key)

    def _prune(self, key):
        # Keep unacknowledged frames and the ingress key tombstone. Acked file IDs
        # are needed only until that reply settles.
        if self.turn(key)["state"] not in {"queued", "running"}:
            self.db.execute("""
                DELETE FROM outbox WHERE wire IS NULL AND
                (identity=? OR identity GLOB ? OR identity GLOB ?)
            """, (f"reply.{key}", f"file.{key}.*", f"mark.{key}.*"))


def digest_wire(wire):
    return hashlib.sha256(wire.encode("utf-8")).hexdigest()


def native_admission(home, talk, key, profile="default"):
    """Read Hermes' native claim and terminal result for this exact app message."""
    path = home / "state.db"
    if not path.is_file():
        return None
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True, timeout=0.25)) as db:
        return scoped_admission(db, talk, key, profile)


def authority_admission(authority, talk, key, profile="default"):
    # This connection belongs to the profile's authority, but the requested key
    # and talk still have to match the ledger. An admission receipt alone omits them.
    with authority.db._read_ctx() as db:
        return scoped_admission(db, talk, key, profile)


def scoped_admission(db, talk, key, profile):
    candidates = db.execute("""
            SELECT a.status, a.outcome, r.value, a.admission_id, a.target_session_id, a.generation,
                   a.principal_id, a.payload_json
            FROM session_admissions AS a
            JOIN sessions AS s ON s.id=a.target_session_id
            LEFT JOIN state_meta AS r ON r.key='gateway.admission.result.v1.' || a.admission_id
            WHERE a.request_id=? AND s.source='bwapp'
              AND COALESCE(s.chat_id, CASE WHEN json_valid(s.origin_json) THEN json_extract(s.origin_json,'$.chat_id') END)=?
        """, (key, talk)).fetchall()
    matches = [row for row in candidates if is_phone_admission(row[6], row[7], profile, talk, key)]
    if len(matches) != 1:
        return UNREADABLE_ADMISSION if candidates else None
    status, outcome, value, admission, session, generation = matches[0][:6]
    # Native terminal encoding always retains final_response itself, even with a reply_ref.
    text = None
    if status == "terminal" and value:
        try:
            text = (json.loads(value).get("result") or {}).get("final_response")
        except (ValueError, TypeError, AttributeError):
            # The claim and its result are separate proof. Bad reply text cannot hide an ended claim.
            pass
    return Admission(status, outcome, text if isinstance(text, str) else "", admission, session, generation)


def unknown_for_talk(home, talk):
    path = home / "state.db"
    if not path.is_file():
        return False
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True, timeout=0.25)) as db:
        return db.execute("""
            SELECT EXISTS (
                SELECT 1 FROM session_admissions a JOIN sessions s ON s.id=a.target_session_id
                WHERE a.status='unknown' AND s.source='bwapp'
                  AND COALESCE(s.chat_id, json_extract(s.origin_json,'$.chat_id'))=?
            )
        """, (talk,)).fetchone()[0] == 1
