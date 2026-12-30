# A stand-in for server/family-gcal.py in tests: the same one-JSON-in, one-JSON-out protocol, with the calendars kept in
# the JSON file the "token" path names ({"calendars": {id: [google event, …]}, "fail": {id: message}, "signin": message,
# "log": [ops]}). The server runs it exactly as it runs the real helper (python -I -B, a clean environment).
import json
import random
import sys


def main():
    req = json.load(sys.stdin)
    path = req["token"]
    try:
        with open(path, encoding="utf-8") as f:
            st = json.load(f)
    except FileNotFoundError:
        return {"ok": False, "reason": "no_token"}
    if st.get("signin"):
        return {"ok": False, "reason": "signin", "message": st["signin"]}
    cals = st.setdefault("calendars", {})
    st.setdefault("log", []).append({k: v for k, v in req.items() if k != "token"})
    op = req.get("op")

    def done(v):
        with open(path, "w", encoding="utf-8") as f:
            json.dump(st, f)
        return v

    def start_of(e):
        return e["start"].get("dateTime") or e["start"].get("date")

    if op == "list":
        events, errors = {}, {}
        for cal in req["calendars"]:
            if cal in st.get("fail", {}):
                errors[cal] = {"status": 403, "message": st["fail"][cal]}
                continue
            # good enough for tests: compare the first 10 characters (the day) as strings, and full instants otherwise
            lo, hi = req["from"], req["to"]
            from datetime import datetime

            def ms(v):
                if len(v) == 10:
                    return datetime.fromisoformat(v + "T00:00:00-07:00").timestamp()
                return datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()

            a, b = ms(lo), ms(hi)
            events[cal] = [e for e in cals.get(cal, []) if ms(start_of(e)) < b and ms(e["end"].get("dateTime") or e["end"].get("date")) > a]
        return done({"ok": True, "events": events, "errors": errors})
    cal = req.get("calendar")
    items = cals.setdefault(cal, [])
    if op == "get":
        hit = next((e for e in items if e["id"] == req["id"]), None)
        return done({"ok": True, "event": hit} if hit else {"ok": False, "reason": "google", "status": 404, "message": "Not Found"})
    if op == "insert":
        ev = dict(req["event"])
        ev["id"] = "ev%06d" % random.randint(0, 999999)
        ev["htmlLink"] = "https://www.google.com/calendar/event?eid=" + ev["id"]
        items.append(ev)
        return done({"ok": True, "event": ev})
    if op == "patch":
        hit = next((e for e in items if e["id"] == req["id"]), None)
        if not hit:
            return done({"ok": False, "reason": "google", "status": 404, "message": "Not Found"})
        hit.update(req["event"])
        return done({"ok": True, "event": hit})
    if op == "delete":
        hit = next((e for e in items if e["id"] == req["id"]), None)
        if not hit:
            return done({"ok": False, "reason": "google", "status": 404, "message": "Not Found"})
        mine = (hit.get("extendedProperties") or {}).get("private") or {}
        if not req.get("marker") or any(mine.get(k) != v for k, v in req["marker"].items()):
            return done({"ok": False, "reason": "not_ours"})
        items.remove(hit)
        return done({"ok": True})
    return done({"ok": False, "reason": "unknown_op"})


print(json.dumps(main()))
