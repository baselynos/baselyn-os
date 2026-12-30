# Bruce Works OS → Google Calendar, through Mira's own Google sign-in (the google-workspace skill's token, the same one
# her Zoom → Family sync uses). No new app link. server/family.ts runs this with Hermes' Python:
#   <hermes>/hermes-agent/venv/bin/python -I -B server/family-gcal.py  < one JSON object on stdin
#   {"op": "list", "token", "calendars": [ids], "from": iso, "to": iso}
#       → {"ok": true, "events": {calendar id: [event, …]}, "errors": {calendar id: why}}
#   {"op": "get", "token", "calendar", "id"}                        → {"ok": true, "event": {…}}
#   {"op": "insert", "token", "calendar", "event": {…}}             → {"ok": true, "event": {…}}
#   {"op": "patch", "token", "calendar", "id", "event": {…}}       → {"ok": true, "event": {…}}
#   {"op": "delete", "token", "calendar", "id", "marker": {key: value}}
#       → only an event that carries that private extended property (one the OS itself put there); anything else is refused
# Prints one JSON object. The token file is only ever read: an expired access token is refreshed in memory and never
# written back (Mira's own jobs keep the file fresh), so the OS can't race her jobs on it.
import json
import sys


def service(token_path):
    from google.auth.transport.requests import Request
    from google.oauth2.credentials import Credentials
    from googleapiclient.discovery import build

    with open(token_path, encoding="utf-8") as f:
        info = json.load(f)
    info.setdefault("type", "authorized_user")
    creds = Credentials.from_authorized_user_info(info, info.get("scopes") or None)
    if not creds.valid:
        if not creds.refresh_token:
            raise RuntimeError("the Google sign-in has no refresh token")
        creds.refresh(Request())
    return build("calendar", "v3", credentials=creds, cache_discovery=False)


def why(e):
    status = getattr(getattr(e, "resp", None), "status", None)
    text = str(e).splitlines()[0][:300]
    return {"status": status, "message": text}


def list_events(svc, cal, start, end):
    out, page = [], None
    while True:
        r = svc.events().list(calendarId=cal, timeMin=start, timeMax=end, singleEvents=True, orderBy="startTime",
                              maxResults=250, pageToken=page, showDeleted=False).execute()
        out.extend(r.get("items", []))
        page = r.get("nextPageToken")
        if not page or len(out) >= 1000:
            return out


def main():
    req = json.load(sys.stdin)
    op = req.get("op")
    try:
        svc = service(req["token"])
    except FileNotFoundError:
        return {"ok": False, "reason": "no_token"}
    except Exception as e:  # an expired or revoked sign-in, or no network
        return {"ok": False, "reason": "signin", **why(e)}
    if op == "list":
        events, errors = {}, {}
        for cal in req.get("calendars", []):
            try:
                events[cal] = list_events(svc, cal, req["from"], req["to"])
            except Exception as e:
                errors[cal] = why(e)
        return {"ok": True, "events": events, "errors": errors}
    try:
        if op == "get":
            return {"ok": True, "event": svc.events().get(calendarId=req["calendar"], eventId=req["id"]).execute()}
        if op == "insert":
            return {"ok": True, "event": svc.events().insert(calendarId=req["calendar"], body=req["event"]).execute()}
        if op == "patch":
            return {"ok": True, "event": svc.events().patch(calendarId=req["calendar"], eventId=req["id"], body=req["event"]).execute()}
        if op == "delete":
            ev = svc.events().get(calendarId=req["calendar"], eventId=req["id"]).execute()
            mine = ((ev.get("extendedProperties") or {}).get("private") or {})
            if not req.get("marker") or any(mine.get(k) != v for k, v in req["marker"].items()):
                return {"ok": False, "reason": "not_ours"}
            svc.events().delete(calendarId=req["calendar"], eventId=req["id"]).execute()
            return {"ok": True}
    except Exception as e:
        return {"ok": False, "reason": "google", **why(e)}
    return {"ok": False, "reason": "unknown_op"}


print(json.dumps(main()))
