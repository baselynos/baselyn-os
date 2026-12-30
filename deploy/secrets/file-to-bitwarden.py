#!/usr/bin/python3 -I
"""A reference password-manager hook for the secret card (config secrets.filer; docs/SECRET-CARD.md).

The OS runs it as  file-to-bitwarden.py --name <name> --op <op id> [--replace --mark <mark>]  with the value on stdin and
nothing else.
It files the value as a login item's password in ONE Bitwarden / Vaultwarden collection, through the official `bw` CLI:
  - the item carries the OS's operation id in a custom field of its own ("bwos-op"; never the value). Asked again with
    the same operation id (the OS retrying a save it couldn't confirm), it finds its own item and writes the value it's
    given now into it: it never answers "taken" to its own earlier write, and never makes a second item
  - a name already in that collection that isn't its own is refused (exit 3), and the one line it prints then is that
    item's mark: its id and revision date, "<id>:<revisionDate>". --replace --mark <mark> edits that one item only if
    its mark is still the same, read from a fresh sync right before the edit; an item changed since is refused with exit 3
    and its new mark (--replace without a mark is refused, exit 4). It only ever edits an item that is a login, in the
    configured organization and in the configured collection and no other; a name held by any other item may not be
    replaced (exit 5). The item's id is checked again right before the edit and on the read-back. (bw edit sends the
    item's last known revision date, and the Bitwarden and Vaultwarden servers refuse an edit to an item changed since,
    by their published code; not checked here against a real vault. Where a vault doesn't, the milliseconds between the
    last read and the edit are an accepted limit: docs/SECRET-CARD.md.)
  - the item JSON goes to `bw encode`, then `bw create item` (or `bw edit item`), on stdin: never on a command line, in
    the environment of anything, or in a file. The session is only in the environment of the signed-in bw commands
    (list, get, create, edit), never `bw encode`'s
  - the item is read back by name and its metadata checked (its id, name, type, organization, collection and the
    operation id), never by comparing a password, before it exits 0
It prints `saved as <name>`, or with exit 3 the item's mark. Exit codes: 0 filed and checked; 3 the name is taken, nothing changed; 4 refused,
nothing changed (a bad call or setup, a locked vault, two items by that name, the item changed under it); 5 the name is
held by an item it may not replace, nothing changed; anything else (1) means it may or may not have written. Nothing here
is installed by the OS; putting it on a machine is the owner's step. It runs /usr/bin/python3 (the first line): change
that line where python3 is somewhere else, to another absolute path.
bw and the session helper are named by absolute path in its config and checked right before each use: each a regular file,
the OS user's or root's, executable and writable by nobody else, and every folder above it the OS user's or root's and
writable by neither its group nor others (otherwise exit 4, nothing changed; or 1 once it may have written).

Its own small config, file-to-bitwarden.json beside it (this user's, writable by nobody else):
  {"session": "/abs/path/helper",   a program that prints a Bitwarden session on stdout (it unlocks the vault)
   "collection": "<collection id>", the one collection it writes into
   "organization": "<org id>",      that collection's organization
   "bw": "/abs/path/bw",            the bw CLI, by its absolute path (there is no PATH lookup)
   "lock": "/abs/path/file"}        optional: held (flock) from the session's start to the end, taken once
"""
import fcntl
import json
import os
import re
import stat
import subprocess
import sys

TAKEN, REFUSED, LOCKED, UNKNOWN = 3, 4, 5, 1
OP_FIELD = "bwos-op"
MARK = re.compile(r"[A-Za-z0-9:._-]{1,200}")
PATH = "/usr/local/bin:/usr/bin:/bin"
WROTE = {"maybe": False}  # set right before bw is asked to write: an error after it is "unknown", never "nothing changed"


def own_file(path, exe=False):
    st = os.stat(path)
    ok = stat.S_ISREG(st.st_mode) and st.st_uid in (os.getuid(), 0) and not st.st_mode & 0o022
    return ok and (not exe or bool(st.st_mode & 0o100))


def trusted(path):
    """The real path of a program it runs, checked right before each use: a regular file, the OS user's or root's,
    executable and writable by nobody else, and every folder above it the OS user's or root's and writable by neither
    its group nor others. None when it isn't."""
    try:
        real = os.path.realpath(path)
        if not os.path.isabs(path) or not own_file(real, exe=True):
            return None
        folder = os.path.dirname(real)
        while True:
            st = os.stat(folder)
            if st.st_uid not in (os.getuid(), 0) or st.st_mode & 0o022:
                return None
            if folder == os.path.dirname(folder):
                return real
            folder = os.path.dirname(folder)
    except OSError:
        return None


def mark_of(item):
    """The item's mark, as the OS keeps it and hands it back with --replace: its id and revision date."""
    mark = f"{item.get('id')}:{item.get('revisionDate')}"
    return mark if isinstance(item.get("id"), str) and isinstance(item.get("revisionDate"), str) and MARK.fullmatch(mark) else None


def setup():
    args, name, op, replace, mark = sys.argv[1:], None, None, False, None
    while args:
        flag = args.pop(0)
        if flag == "--name" and args and name is None:
            name = args.pop(0)
        elif flag == "--op" and args and op is None:
            op = args.pop(0)
        elif flag == "--replace" and not replace:
            replace = True
        elif flag == "--mark" and args and mark is None:
            mark = args.pop(0)
        else:
            sys.exit(REFUSED)
    if not name or not op or not re.fullmatch(r"op-[0-9a-f]{16}", op):
        sys.exit(REFUSED)
    if mark is not None and (not replace or not MARK.fullmatch(mark)):
        sys.exit(REFUSED)
    conf_path = os.path.join(os.path.dirname(os.path.realpath(__file__)), "file-to-bitwarden.json")
    try:
        if not own_file(conf_path):
            sys.exit(REFUSED)
        with open(conf_path, encoding="utf-8") as f:
            conf = json.load(f)
    except (OSError, ValueError):
        sys.exit(REFUSED)
    for key in ("session", "collection", "organization", "bw"):
        if not isinstance(conf.get(key), str) or not conf[key]:
            sys.exit(REFUSED)
    for key in ("session", "bw"):
        if trusted(conf[key]) is None:
            sys.exit(REFUSED)
    return name, op, replace, mark, conf


def taken(item):
    """Exit 3, nothing changed: the name is held by another item. Its one line of output is that item's mark."""
    mark = mark_of(item)
    if mark:
        print(mark)
    sys.exit(TAKEN)


def main():
    name, op, replace, mark, conf = setup()
    lock = None
    if conf.get("lock"):
        lock = open(conf["lock"], "a")
        fcntl.flock(lock, fcntl.LOCK_EX)  # held until this process ends, and taken once
    home = os.environ.get("HOME", "")
    # (nothing it starts gets this process's stdin: that is the value)
    helper = trusted(conf["session"])
    if helper is None:
        sys.exit(REFUSED)
    session = subprocess.run([helper], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60,
                             env={"PATH": PATH, "HOME": home})
    token = session.stdout.strip()
    if session.returncode != 0 or not token:
        sys.exit(REFUSED)  # (a locked vault: nothing was written)
    plain = {"PATH": PATH, "HOME": home, "BW_NOINTERACTION": "true"}
    signed = {**plain, "BW_SESSION": token}
    def run(*argv, given=None, env=signed, fail=UNKNOWN):
        bw = trusted(conf["bw"])  # (checked again right before each use)
        if bw is None:
            sys.exit(UNKNOWN if WROTE["maybe"] else REFUSED)
        r = subprocess.run([bw, *argv], input=given if given is not None else "", capture_output=True, text=True, env=env, timeout=60)
        if r.returncode != 0:
            sys.exit(fail)
        return r.stdout

    def named(fail):
        items = json.loads(run("list", "items", "--collectionid", conf["collection"], "--search", name, fail=fail))
        return [i for i in items if i.get("name") == name and conf["collection"] in (i.get("collectionIds") or [])]

    def op_of(item):
        return [f.get("value") for f in item.get("fields") or [] if f.get("name") == OP_FIELD]

    def only_ours(item):
        # a login, in the configured organization, in the configured collection and no other
        return (item.get("type") == 1 and item.get("organizationId") == conf["organization"]
                and (item.get("collectionIds") or []) == [conf["collection"]])

    run("sync", fail=REFUSED)  # (what the vault holds now, not what this computer last saw)
    found = named(REFUSED)  # (nothing written yet: a lookup that fails refuses)
    if len(found) > 1:
        sys.exit(REFUSED)
    target = found[0] if found else None
    if target is not None:
        if not only_ours(target):
            sys.exit(LOCKED)
        if op_of(target) != [op]:
            if not replace:
                taken(target)
            if mark is None:
                sys.exit(REFUSED)  # (replacing needs the mark it was told with "taken")
            if mark_of(target) != mark:
                taken(target)
    value = sys.stdin.read()
    if not value:
        sys.exit(REFUSED)
    if target is not None:
        item = json.loads(run("get", "item", target["id"], fail=REFUSED))
        if item.get("id") != target["id"] or not only_ours(item) or not isinstance(item.get("login"), dict):
            sys.exit(REFUSED)
        item["login"]["password"] = value
        item["fields"] = [f for f in item.get("fields") or [] if f.get("name") != OP_FIELD] + [{"name": OP_FIELD, "value": op, "type": 0}]
        body = run("encode", given=json.dumps(item), env=plain, fail=REFUSED)
        del item
        # the id again, right before the edit, from a fresh sync: still the one item by that name, still only in this
        # collection, and (replacing another save's item) still the item the owner was told about
        run("sync", fail=REFUSED)
        again = named(REFUSED)
        if len(again) != 1 or again[0].get("id") != target["id"] or not only_ours(again[0]):
            sys.exit(REFUSED)
        if op_of(target) != [op] and mark_of(again[0]) != mark:
            taken(again[0])
        WROTE["maybe"] = True
        run("edit", "item", target["id"], given=body)
    else:
        item = {"organizationId": conf["organization"], "collectionIds": [conf["collection"]], "folderId": None, "type": 1,
                "name": name, "notes": None, "favorite": False, "fields": [{"name": OP_FIELD, "value": op, "type": 0}], "reprompt": 0,
                "login": {"uris": [], "username": None, "password": value, "totp": None}}
        body = run("encode", given=json.dumps(item), env=plain, fail=REFUSED)
        del item
        WROTE["maybe"] = True
        run("create", "item", given=body)
    del value, body
    # read back by name: exactly one item, ours, carrying this operation id (and the same item, when it was edited)
    back = named(UNKNOWN)
    if len(back) != 1 or not only_ours(back[0]) or op_of(back[0]) != [op]:
        sys.exit(UNKNOWN)
    if target is not None and back[0].get("id") != target["id"]:
        sys.exit(UNKNOWN)
    print(f"saved as {name}")
    if lock:
        lock.close()


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:  # (never a traceback: it could quote a line holding the value)
        sys.exit(UNKNOWN if WROTE["maybe"] else REFUSED)
