# Stands in for the Security Check's checker in the OS's own tests, so none of them reaches a real site
# (server/security-check.ts, BWOS_SECURITY_CHECKER). What it does goes by the made-up site's first word.
import json, os, subprocess, sys, time

ask = json.loads(sys.stdin.readline())
host, kind = ask["host"], ask["host"].split(".")[0]
beside = os.path.dirname(os.path.abspath(__file__))

def item(code, label, group, status, fact, evidence=""):
    return {"code": code, "label": label, "group": group, "status": status, "fact": fact, "evidence": evidence}

def fix(code, title, gain):
    return {"code": code, "title": title, "wrong": "Anyone can send email as this name.", "do": "Turn on the setting that stops it.",
            "who": "your email provider", "effort": "minutes", "tech": "v=DMARC1; p=quarantine", "gain": gain}

if kind == "refused":
    print(json.dumps({"refused": "it isn’t on the public internet"}))
elif kind == "crash":
    print("half an answ")
    sys.exit(3)
elif kind == "slow":
    # with something of its own running, which has to go with it
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    print(child.pid, file=open(os.path.join(os.environ["HOME"], "slow.pid"), "w"))
    time.sleep(60)
elif kind == "loud":
    print("x" * (6 * 1024 * 1024))
elif kind == "other":
    print(json.dumps({"record": {"domain": "somewhere-else.test", "score": 100, "band": "Strong", "checks": [item("https", "HTTPS", "Website", "pass", "ok")], "fixes": []}}))
elif kind == "odd":
    print(json.dumps({"record": {"domain": host, "score": 900, "band": "x" * 500, "checks": [
        item("https", "HTTPS\u202e", "Website", "splendid", "line\none\u0007"), item("NOT A CODE", "No", "Website", "pass", ""), "text", None],
        "fixes": [fix("nothere", "Not one of the checks", 3), {**fix("https", "Turn on HTTPS", 3), "gain": "lots"}]}}))
else:
    # better the second time: the file beside the home says how often this ran
    seen = os.path.join(os.environ["HOME"], f"seen-{host}")
    again = os.path.exists(seen)
    open(seen, "w").close()
    if kind == "wait":
        time.sleep(1.5)
    print(json.dumps({"record": {"domain": host, "score": 88 if again else 71, "band": "Good" if again else "Needs work",
        "site_evidence": "WORDS FROM THE SITE",
        "env": sorted(os.environ),
        "checks": [
            item("https", "HTTPS works", "Website", "pass", "The site opens over HTTPS.", "WORDS FROM THE SITE"),
            item("headers", "Browser protections", "Website", "warn", "Two of six are on.", "WORDS FROM THE SITE"),
            item("dmarc", "Email can’t be faked", "Email", "pass" if again else "fail", "The rule is on." if again else "No rule was found.", "WORDS FROM THE SITE"),
            item("caa", "Who may issue certificates", "Name", "unknown", "The name server didn’t answer.")],
        "fixes": [] if again else [fix("dmarc", "Stop email from being faked", 17), fix("headers", "Turn on browser protections", 6)]}}))
