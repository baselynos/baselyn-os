"""Test stand-in for ~/.hermes/plugins/owner-action-center/routing.py (v0.3.0): the Store pieces the OS touches, with
the same SQL and the same answers — __init__ (mkdir, schema, presented migration, chmod), alive() (flock probe of
OA-….lock) and decide() (BEGIN IMMEDIATE, binding check, pending-only, expired/orphaned marking, replay-proof event row,
then approved/denied + resolver). open/tick/consume/decide_singleton are the gateway's side and aren't needed here.
"""
from contextlib import contextmanager
import fcntl
from pathlib import Path
import re
import sqlite3
import time


class Store:
    def __init__(self, root, clock=time.time):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.clock = clock
        with self.db() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS routing_requests (
                  id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, digest TEXT NOT NULL,
                  created REAL NOT NULL, expires REAL NOT NULL, status TEXT NOT NULL,
                  primary_text TEXT NOT NULL, details TEXT NOT NULL,
                  discord TEXT, imessage TEXT, resolver TEXT, consumed REAL);
                CREATE TABLE IF NOT EXISTS routing_events (
                  surface TEXT NOT NULL, event_id TEXT NOT NULL, approval_id TEXT NOT NULL,
                  choice TEXT NOT NULL, at REAL NOT NULL, PRIMARY KEY(surface,event_id));
            ''')
            db.execute('BEGIN IMMEDIATE')
            columns = {r['name'] for r in db.execute('PRAGMA table_info(routing_requests)')}
            if 'presented' not in columns:
                db.execute('ALTER TABLE routing_requests ADD COLUMN presented REAL')
        (self.root / 'routing.sqlite3').chmod(0o600)

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.root / 'routing.sqlite3', timeout=30)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def alive(self, aid):
        if not re.fullmatch(r'OA-[A-F0-9]{24}', aid): return False
        try:
            with (self.root / (aid + '.lock')).open('rb') as lock:
                try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError: return True
                fcntl.flock(lock, fcntl.LOCK_UN)
        except FileNotFoundError: return False
        return False

    def decide(self, aid, request_id, digest, choice, surface, event_id):
        if choice not in ('once', 'deny') or not event_id or not surface:
            return {'ok': False, 'reason': 'invalid_choice_or_event'}
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT * FROM routing_requests WHERE id=?', (aid,)).fetchone()
            if not row or row['request_id'] != request_id or row['digest'] != digest:
                return {'ok': False, 'reason': 'unknown_or_binding_mismatch'}
            if row['status'] != 'pending': return {'ok': False, 'reason': 'already_resolved'}
            now = self.clock()
            terminal = 'expired' if now >= row['expires'] else ('orphaned' if not self.alive(aid) else None)
            if terminal:
                db.execute('UPDATE routing_requests SET status=? WHERE id=? AND status=\'pending\'', (terminal, aid))
                return {'ok': False, 'reason': terminal}
            try:
                db.execute('INSERT INTO routing_events VALUES(?,?,?,?,?)', (surface, event_id, aid, choice, now))
            except sqlite3.IntegrityError: return {'ok': False, 'reason': 'replay'}
            cur = db.execute('UPDATE routing_requests SET status=?,resolver=? WHERE id=? AND status=\'pending\'',
                ('approved' if choice == 'once' else 'denied', surface, aid))
            return {'ok': cur.rowcount == 1, 'reason': 'resolved', 'choice': choice}
