# Bruce Works OS → the owner-action-center plugin. server/approvals.ts runs this with Hermes' own Python:
#   <hermes>/hermes-agent/venv/bin/python -I -B server/approvals-decide.py  < one JSON object on stdin
#   {"op": "decide", "store", "plugin", "id", "request_id", "digest", "choice", "event"}
#       → the plugin's Store(store).decide(id, request_id, digest, choice, "os", event), the same call Discord and iMessage
#         make. The surface is always "os"; request_id + digest come from the row the server just read, never a browser.
#   {"op": "alive", "store", "plugin", "ids": [...]}
#       → the plugin's Store.alive() for each id: is the agent still holding that request's lock, i.e. still waiting?
# Prints one JSON object. The plugin's routing.py is loaded on its own (not its package __init__, which would register
# gateway hooks), and -B keeps Python from writing a __pycache__ into the plugin folder.
import importlib.util
import json
import sys
from pathlib import Path


def main():
    req = json.load(sys.stdin)
    plugin, store = Path(req["plugin"]), Path(req["store"])
    src = plugin / "routing.py"
    if not src.is_file():
        return {"ok": False, "reason": "no_plugin"}
    # Store() would create an empty store; the OS only ever answers requests that already exist in one
    if not (store / "routing.sqlite3").is_file():
        return {"ok": False, "reason": "no_store"}
    spec = importlib.util.spec_from_file_location("owner_action_center_routing", src)
    routing = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(routing)
    if req["op"] == "decide":
        return routing.Store(store).decide(req["id"], req["request_id"], req["digest"], req["choice"], "os", req["event"])
    if req["op"] == "alive":
        # alive() only looks at .root and the lock file: no Store() setup (mkdir, schema, chmod) just to look
        probe = object.__new__(routing.Store)
        probe.root = store
        return {"ok": True, "alive": {aid: bool(probe.alive(aid)) for aid in req["ids"]}}
    return {"ok": False, "reason": "unknown_op"}


print(json.dumps(main()))
