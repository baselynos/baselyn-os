"""Redeem the real link without printing it, then exercise Crew's actual session and stream."""
from http.client import HTTPConnection
from pathlib import Path
import json
import re
import sys
import subprocess
import time

home = Path.home()
conf = home / ".config/baselyn-os"
count = int(sys.argv[1])
cfg = json.loads((conf / "config.json").read_text())
port = cfg["port"]
assert (port == 4100) == (count == 1)
assert cfg["host"] == "127.0.0.1"
assert len(cfg["hermes"]["profiles"]) == count
assert not cfg["features"]["studio"]
assert not cfg["onboarding"]["auto"]
if count == 3:
    assert cfg["hermes"]["api"].endswith(":18642")
    assert next(line for line in (home / "before").read_text().splitlines()
                if line.startswith("API_SERVER_KEY=")) in (home / ".hermes/.env").read_text()
conn = HTTPConnection("127.0.0.1", port, timeout=90)
link = (conf / "Open Baselyn.html").read_text()
secret = re.search(r"/os/login/first#([a-f0-9.]+)", link)[1]
origin = "http://127.0.0.1:" + str(port)
headers = {"Origin": origin, "X-Baselyn-Open": secret}
conn.request("POST", "/os/login/first", headers=headers)
response = conn.getresponse()
assert response.status == 204
cookie = response.getheader("set-cookie").split(";")[0]
response.read()
conn.request("POST", "/os/login/first", headers=headers)
response = conn.getresponse()
assert response.status == 403
response.read()
headers = {"Origin": origin, "Cookie": cookie, "Content-Type": "application/json"}


def call(path, body=None):
    conn.request("GET" if body is None else "POST", path,
                 body=None if body is None else json.dumps(body), headers=headers)
    result = conn.getresponse()
    content = result.read().decode()
    assert result.status == 200, (path, result.status)
    return content


def notes(agent):
    return sum(n["text"] == "Call the supplier" and n["by"] == agent for n in json.loads(call("/os/api/jot"))["items"])


assert "Baselyn Liquid Glass" in call("/")
assert json.loads(call("/os/api/me"))["role"] == "owner"
for profile in cfg["hermes"]["profiles"]:
    sessions = "/os/api/comms/" + profile["id"] + "/sessions"
    sid = json.loads(call(sessions, {}))["id"]
    stream = call(sessions + "/" + sid + "/stream", {"input": "Please say hello."})
    assert "Welcome from the local model." in stream, "No reply from " + profile["id"]
    print("Crew received a reply from", profile["name"])
    # The agent's own tools: it files a note in the OS, under its own name.
    # Hermes gets them a moment after the OS starts, so a first try can be early.
    name = re.sub(r"[^a-z0-9]+", "-", profile["name"].lower())
    before = notes(name)
    for _ in range(5):
        call(sessions + "/" + sid + "/stream", {"input": "Note this down: call the supplier."})
        if notes(name) > before:
            break
        time.sleep(3)
    assert notes(name) > before, "No note from " + name
    print("The OS has a note from", profile["name"])

core = home / ".local/opt/baselyn-os/core"
node = (core.parent / "node-bin").read_text().strip() + "/node"
subprocess.run([node, core / "deploy/get-test/phone.mjs", "--http"], input=cookie, text=True, check=True)
