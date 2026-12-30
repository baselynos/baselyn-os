"""Bound and redact what leaves the gateway for a step breakdown."""

import json
import math
import posixpath
import re
import unicodedata
from itertools import islice
from urllib.parse import unquote, urlsplit

# (completed, in progress, unsuccessful)
LABELS = {
    "browser_navigate": ("Opened a web page", "Opening a web page", "Couldn't open a web page"),
    "delegate_task": ("Worked with another agent", "Working with another agent", "Couldn't reach another agent"),
    "execute_code": ("Ran a calculation", "Running a calculation", "Couldn't run a calculation"),
    "file_read": ("Read a file", "Reading a file", "Couldn't read a file"),
    "read_file": ("Read a file", "Reading a file", "Couldn't read a file"),
    "search_files": ("Looked through files", "Looking through files", "Couldn't look through files"),
    "terminal": ("Ran a command", "Running a command", "Couldn't run a command"),
    "web_extract": ("Read a web page", "Reading a web page", "Couldn't read a web page"),
    "web_search": ("Searched the web", "Searching the web", "Couldn't search the web"),
    "write_file": ("Wrote a file", "Writing a file", "Couldn't write a file"),
    "honcho_search": ("Searched memory", "Searching memory", "Couldn't search memory"),
    "honcho_reasoning": ("Checked earlier talks", "Checking earlier talks", "Couldn't check earlier talks"),
    "honcho_profile": ("Checked a saved profile", "Checking a saved profile", "Couldn't check the saved profile"),
    "honcho_context": ("Checked past context", "Checking past context", "Couldn't check past context"),
    "honcho_dialectic": ("Checked earlier talks", "Checking earlier talks", "Couldn't check earlier talks"),
    "memory": ("Updated memory", "Updating memory", "Couldn't update memory"),
    "memory_search": ("Searched memory", "Searching memory", "Couldn't search memory"),
    "session_search": ("Checked past talks", "Checking past talks", "Couldn't check past talks"),
    "skill_view": ("Checked a skill", "Checking a skill", "Couldn't check the skill"),
    "skills_list": ("Checked available skills", "Checking available skills", "Couldn't check available skills"),
    "skill_manage": ("Updated a skill", "Updating a skill", "Couldn't update the skill"),
    "cronjob": ("Worked on scheduled jobs", "Working on scheduled jobs", "Couldn't finish the scheduled job step"),
    "schedule_cronjob": ("Set up a scheduled job", "Setting up a scheduled job", "Couldn't set up the scheduled job"),
    "list_cronjobs": ("Checked scheduled jobs", "Checking scheduled jobs", "Couldn't check scheduled jobs"),
    "remove_cronjob": ("Removed a scheduled job", "Removing a scheduled job", "Couldn't remove the scheduled job"),
    "todo": ("Updated tasks", "Updating tasks", "Couldn't update tasks"),
    "browser_snapshot": ("Looked at a web page", "Looking at a web page", "Couldn't see the web page"),
    "browser_click": ("Clicked on a web page", "Clicking on a web page", "Couldn't click on the web page"),
    "browser_type": ("Typed on a web page", "Typing on a web page", "Couldn't type on the web page"),
    "browser_scroll": ("Scrolled a web page", "Scrolling a web page", "Couldn't scroll the web page"),
    "browser_back": ("Went back a page", "Going back a page", "Couldn't go back a page"),
    "browser_press": ("Pressed a key in the browser", "Pressing a key in the browser", "Couldn't press the key"),
    "browser_close": ("Closed the browser", "Closing the browser", "Couldn't close the browser"),
    "browser_get_images": ("Found images on a web page", "Looking for images on a web page", "Couldn't find page images"),
    "browser_vision": ("Looked at a web page", "Looking at a web page", "Couldn't see the web page"),
    "browser_console": ("Checked for problems on a web page", "Checking for problems on a web page", "Couldn't check the web page"),
    "camofox_navigate": ("Opened a web page", "Opening a web page", "Couldn't open the web page"),
    "camofox_snapshot": ("Looked at a web page", "Looking at a web page", "Couldn't see the web page"),
    "camofox_click": ("Clicked on a web page", "Clicking on a web page", "Couldn't click on the web page"),
    "camofox_type": ("Typed on a web page", "Typing on a web page", "Couldn't type on the web page"),
    "imessage_text_bruce": ("Sent a message", "Sending a message", "Couldn't send the message"),
    "imessage_continue_in_thread": ("Replied to a talk", "Replying to a talk", "Couldn't send the reply"),
    "send_message": ("Sent a message", "Sending a message", "Couldn't send the message"),
    "clarify": ("Asked a question", "Asking a question", "Couldn't ask the question"),
    "ha_get_state": ("Checked the house", "Checking the house", "Couldn't check the house"),
    "ha_call_service": ("Used a home control", "Using a home control", "Couldn't use the home control"),
    "ha_list_entities": ("Checked the home controls", "Checking the home controls", "Couldn't check the home controls"),
    "spotify_play": ("Played music on Spotify", "Playing music on Spotify", "Couldn't play music on Spotify"),
    "spotify_pause": ("Paused Spotify", "Pausing Spotify", "Couldn't pause Spotify"),
    "spotify_search": ("Searched Spotify", "Searching Spotify", "Couldn't search Spotify"),
    "vision_analyze": ("Looked at an image", "Looking at an image", "Couldn't look at the image"),
    "image_generate": ("Made an image", "Making an image", "Couldn't make the image"),
    "text_to_speech": ("Spoke aloud", "Speaking aloud", "Couldn't speak aloud"),
    "video_generate": ("Made a video", "Making a video", "Couldn't make the video"),
    "patch": ("Edited a file", "Editing a file", "Couldn't edit the file"),
    "process": ("Checked a running task", "Checking a running task", "Couldn't check the running task"),
    "ask_owner": ("Asked the owner", "Asking the owner", "Couldn't reach the owner"),
    "owner_action_center": ("Checked what needs a decision", "Checking what needs a decision", "Couldn't check what needs a decision"),
}
OTHER = ("Worked on the request", "Working on the request", "Couldn't finish a step")
BROWSER = ("Used the browser", "Using the browser", "Couldn't use the browser")
HOUSE = ("Used the home controls", "Using the home controls", "Couldn't use the home controls")
PREFIX_LABELS = {
    "honcho_": ("Checked memory", "Checking memory", "Couldn't check memory"),
    "browser_": BROWSER,
    "camofox_": BROWSER,
    "ha_": HOUSE,
    "homeassistant_": HOUSE,
    "spotify_": ("Used Spotify", "Using Spotify", "Couldn't use Spotify"),
    "imessage_": ("Used Messages", "Using Messages", "Couldn't use Messages"),
}


class StepRoom:
    """Counts one reply's steps in. Once one doesn't fit the list is full: the first ones in a row, never a hole."""

    def __init__(self):
        self.rows = self.words = self.details = 0
        self.full = False

    def take(self, row):
        """The step as it is kept, or None when the list is full. Without room for what it opens to, its line stays."""
        lean = {key: value for key, value in row.items() if key != "detailText"}
        words = self.words + len(json.dumps(lean, ensure_ascii=False).encode("utf-8", "replace"))
        self.full = self.full or self.rows >= MAX_STEPS or words > ROWS_BYTES
        if self.full:
            return None
        self.rows, self.words = self.rows + 1, words
        details = self.details + len(row.get("detailText", "").encode("utf-8", "replace"))
        if details > DETAILS_BYTES:
            return lean
        self.details = details
        return row


def labels_for(tool):
    prefix, separator, name = tool.partition("_")
    return LABELS.get(tool) or (PREFIX_LABELS.get(prefix + separator, OTHER) if name else OTHER)


TEXT_LIMIT = 2048
DETAIL_LIMIT = 8192
# What one reply's list of steps may hold, so long replies keep every step (the longest of 500 real ones took 147).
# The whole list, its words and all, is one answer to the phone, so it has a size of its own; what a step
# opens to stays at home until it is opened, and has another.
MAX_STEPS = 300
OLD_STEPS = 24  # all a line from before the longer list takes: it drops a longer one whole
ROWS_BYTES = 300_000
DETAILS_BYTES = 1_000_000
SENSITIVE_FIELD = re.compile(r"key|token|secret|password|passwd|pwd|passcode|passphrase|credential|authorization|cookie|header", re.I)
INPUT_LIMIT = 32_768
PATH_LIMIT = 4096
SENSITIVE_FILE = re.compile(
    r"(?:^|[./_~ *?{},()-])(?:env|envrc|ssh|aws|auth|id_(?:rsa|ed25519|ecdsa|dsa)|secrets?|credentials?|creds?|"
    r"vault|keychain|passwords?|passwd|htpasswd|tokens?|keys?|apikey|privkey|cookies?|netrc|pgpass|npmrc|pypirc|"
    r"gnupg|kube|shadow|config|docker|git-credentials|expo|bwapp-line|hermes|(?:bash|zsh)_history)"
    r"(?=$|[./_~ *?{},()-])|\.(?:pem|p12|pfx|sqlite3?|db|kdbx|jks|keystore|ovpn)(?=$|[/._ *?{},()-])", re.I,
)
ASSIGNMENT = re.compile(
    r"""(?<![\w.-])(?:"([A-Za-z0-9_. -]{1,128})"|'([A-Za-z0-9_. -]{1,128})'|([A-Za-z0-9_.-]+))[ \t]*(?:[=:]|\bis\b)[ \t]*""",
    re.I | re.ASCII,
)
# Only the checked argument shapes may expose labels and result text. Each
# location argument, including the whole list for web extraction, is checked.
READ_ARGS = {"path": str, "offset": int, "limit": int}
TOOL_ARGS = {
    "read_file": ({"path"}, READ_ARGS),
    "file_read": ({"file_path"}, {"file_path": str, "offset": int, "limit": int}),
    "write_file": ({"path", "content"}, {"path": str, "content": str, "cross_profile": bool}),
    "search_files": ({"pattern"}, {
        "pattern": str, "path": str, "file_glob": str, "target": str, "limit": int, "offset": int,
        "order": str, "output_mode": str, "context": int,
    }),
    "web_search": ({"query"}, {"query": str, "limit": int}),
    "web_extract": ({"urls"}, {"urls": list, "char_limit": int}),
    "browser_navigate": ({"url"}, {"url": str}),
}
# A patch shows the file it changed, never what it took out or put in (a key replaced in a source file).
TOOL_ARGS["patch"] = ({"path"}, {
    "path": str, "old_string": str, "new_string": str, "replace_all": bool, "cross_profile": bool, "mode": str, "patch": str,
})
LOCATIONS = {"path", "file_path", "file_glob", "pattern", "url", "urls"}
FILE_STEPS = {"read_file", "file_read", "write_file", "patch"}

# Steps whose own words say what was done, so the owner gets the full picture: the command, the code, the skill, the
# search, the task handed on. The owner reads them on the phone paired to their own OS. Each is cleaned and redacted like any other text that leaves; a step
# whose words reach for a private file (keys, .env, tokens, a password store) shows neither its words nor its
# result.
SHOWN = {
    "terminal": "command",
    "execute_code": "code",
    "skill_view": "name",
    "skill_manage": "name",
    "session_search": "query",
    "memory_search": "query",
    "honcho_search": "query",
    "search_files": "pattern",
    "delegate_task": "goal",
    "process": "action",
    "tool_search": "queries",
    "tool_describe": "names",
    "tool_call": "calls",
    "vision_analyze": "question",
    "memory": "content",
    "todo": "todos",
    "cronjob": "name",
    "schedule_cronjob": "name",
    "remove_cronjob": "job_id",
    "send_message": "message",
    "imessage_text_bruce": "message",
    "imessage_continue_in_thread": "message",
    "ha_call_service": "entity_id",
    "ha_get_state": "entity_id",
}
QUIET_OUTPUT_TOOLS = {"process", "tool_call"}
CODE_BOILERPLATE = re.compile(r"^\s*(?:#!|from\s+\S+\s+import\b|import\s+\S+|# -\*- coding:)")
SHELL_BOILERPLATE = re.compile(r"^\s*(?:#!|set(?:\s+[-+][a-zA-Z]+(?:\s+pipefail)?)+(?:\s+-o\s+\S+)*\s*$|export\s+PATH=)")
PRIVATE_TOUCH = re.compile(
    r"(?:\.ssh(?:/|\b)|\bid_(?:rsa|ed25519|ecdsa|dsa)\b|(?:^|[\s/'\"=])\.env(?:rc)?\b|auth\.json|\.netrc|\.pgpass|"
    r"\.(?:pem|p12|pfx|kdbx|jks|keystore|ovpn)\b|\bcredentials?\b|\bsecrets?\b|vaultwarden|\bbw (?:get|unlock|login)\b|"
    r"\bkeychain\b|\bsecurity find-|\bprivate[_-]?key|\bapi[_-]?keys?\b|\btokens?\b|passw(?:or)?d|\bshadow\b|"
    r"\bgnupg\b|_history\b|bw-intel/env|hermes-config-lock|local-overrides|"
    # A key made with a passphrase on the command line carries it there.
    r"\bssh-keygen\b[^\n]*\s-[NP]\b)",
    re.I,
)
# A secret given as the next word ("--password hunter2", "sshpass -p hunter2") is not an assignment, so the
# assignment rule cannot see it. MySQL's "-phunter2" is handled word by word (`_scrub_words`): a lazy scan along
# the line would go over it again and again.
NEXT_WORD_SECRET = re.compile(
    r"((?:--?(?:pass(?:word|phrase)?|pwd|token|secret|api[-_]?key|auth|key|client[-_]?secret)|sshpass\s+-p)[\s=]+)"
    r"(\"[^\"\n]*\"?|'[^'\n]*'?|\S+)",
    re.I,
)
MYSQL = re.compile(r"\bmysql(?:dump|admin)?\b", re.I)
MYSQL_PASSWORD = re.compile(r"(?<=\s-p)\S+")
# What these print is where secrets come back bare: environment dumps, container and cluster settings, sign-ins
# and their device codes, key and certificate tools, a dotfile read under a name no rule knows, a here-document's
# body. Their words still show (scrubbed) and how they ended; what they printed does not.
QUIET_OUTPUT = re.compile(
    r"(?:^|[\s;|&(`])(?:env|printenv|export\s+-p|declare\s+-\w*[px]|compgen\s+-[ev]|set\s*(?:$|[;|&)]))"
    r"|\b(?:docker|podman|nerdctl)\s+(?:\S+\s+)?(?:inspect|config)\b|\bkubectl\b[^\n]*\b(?:secrets?|config\s+view)\b"
    r"|\b(?:hermes|codex|claude|gh|glab|gcloud|aws|az|op|vault|doctl|wrangler|tailscale|npm|docker|firebase|vercel|heroku)"
    r"\s+(?:\S+\s+){0,2}(?:auth|login|token|configure|credentials?|whoami|signin)\b"
    r"|\b(?:ssh-keygen|ssh-add|openssl|gpg|age-keygen|certbot|keytool)\b"
    r"|\b(?:cat|less|more|head|tail|bat|strings|xxd|od|base64|grep|rg|sed|awk|jq|yq|cp|scp|rsync)\b[^\n|;&]*"
    r"(?:^|[\s'\"=:])(?:~/|\S*/)?\.(?!\.?/)[A-Za-z0-9_][\w.-]*(?=$|[\s'\";|&)])"
    r"|<<",
    re.I,
)
# Only on what a shown step gave and got back: a link's user and what follows its path, which is where signed
# links and sign-in codes travel. (Not on the agent's own words, whose links are its to share.)
URL_USER = re.compile(r"(\b[a-z][a-z0-9+.-]{1,15}://)[^/\s@'\"<>]+@", re.I)
URL_QUERY = re.compile(r"(\b[a-z][a-z0-9+.-]{1,15}://[^\s?#'\"<>]+)[?#][^\s'\"<>]*", re.I)
# A sensitive label with its value on the next line ("password:" then the value; a JSON field split by a newline).
LABEL_THEN_VALUE = re.compile(
    r"((?:pass(?:word|wd|phrase|code)?|pwd|secret|token|api[_-]?key|auth\w*|credentials?|cookie|key)[\"']?\s*[:=]\s*\n)"
    r"[^\n]*",
    re.I,
)
SCAN_STRINGS = 512
SCAN_TOTAL = 4 * INPUT_LIMIT
SHOWN_EXIT = 1 << 31


def _strings(value, out, depth=0):
    """Every string in the step's arguments, keys too, or False when there are too many or they nest too deep to
    check them all: then nothing of the step shows."""
    if depth > 8 or len(out) > SCAN_STRINGS:
        return False
    if isinstance(value, str):
        out.append(value)
        return True
    if isinstance(value, dict):
        return all(_strings(k, out, depth + 1) and _strings(v, out, depth + 1) for k, v in value.items())
    if isinstance(value, (list, tuple)):
        return all(_strings(v, out, depth + 1) for v in value)
    return value is None or type(value) in (int, float, bool)


def _plain(value):
    """Without control and invisible characters (line breaks and tabs stay). Looked at once for each different one."""
    hidden = [c for c in set(value) if c not in "\n\t" and unicodedata.category(c).startswith("C")]
    return value.translate(dict.fromkeys(map(ord, hidden))) if hidden else value


def _scrub_words(value):
    value = NEXT_WORD_SECRET.sub(lambda m: m.group(1) + "[redacted]", value)
    if MYSQL.search(value):
        value = MYSQL_PASSWORD.sub("[redacted]", value)
    return value


def _shown_clean(value, limit):
    """Shown words and results: links lose their user and query first, then the usual cleaning and scrub."""
    if not isinstance(value, str):
        return "", False
    whole = len(value) <= INPUT_LIMIT
    value = _plain(bounded_input(value))
    value = LABEL_THEN_VALUE.sub(r"\1[redacted]", URL_QUERY.sub(r"\1?[redacted]", URL_USER.sub(r"\1[redacted]@", value)))
    shown, complete = cleaned_text(value, limit)
    return shown, whole and complete


def _clean_tool_name(name):
    if not isinstance(name, str) or not name.strip():
        return None
    if name.startswith("mcp__"):
        parts = name.split("__", 2)
        if len(parts) == 3 and parts[2]:
            return f"{parts[1]}: {parts[2]}"
    return name


def _shown_extract(tool, args):
    if tool == "delegate_task":
        tasks = args.get("tasks")
        value = tasks[0].get("goal") if isinstance(tasks, list) and tasks and isinstance(tasks[0], dict) else args.get("goal")
        if isinstance(tasks, list) and len(tasks) > 1 and isinstance(value, str):
            value = f"{value} (and {len(tasks) - 1} more)"
        return value
    if tool == "skill_manage":
        value = args.get("name")
        if isinstance(value, str) and value.strip():
            return value
        ops = args.get("operations")
        if isinstance(ops, list) and ops and isinstance(ops[0], dict):
            name = ops[0].get("name")
            action = ops[0].get("action")
            if isinstance(name, str) and name.strip():
                label = f"{action} · {name}" if isinstance(action, str) and action.strip() else name
                return f"{label} (and {len(ops) - 1} more)" if len(ops) > 1 else label
        return None
    if tool == "tool_search":
        queries = args.get("queries")
        if isinstance(queries, list):
            parts = [q.strip() for q in queries[:4] if isinstance(q, str) and q.strip()]
            return " · ".join(parts) if parts else None
        return args.get("query")
    if tool == "tool_describe":
        names = args.get("names")
        if isinstance(names, list):
            parts = [n for x in names[:4] if (n := _clean_tool_name(x))]
            if parts:
                extra = f" (and {len(names) - len(parts)} more)" if len(names) > len(parts) else ""
                return ", ".join(parts) + extra
        return _clean_tool_name(args.get("name"))
    if tool == "tool_call":
        calls = args.get("calls")
        if isinstance(calls, list):
            parts = [n for c in calls[:4] if isinstance(c, dict) and (n := _clean_tool_name(c.get("name")))]
            if parts:
                extra = f" (and {len(calls) - len(parts)} more)" if len(calls) > len(parts) else ""
                return ", ".join(parts) + extra
        return _clean_tool_name(args.get("name"))
    if tool == "memory":
        action = args.get("action") if isinstance(args.get("action"), str) else ""
        body = next((args.get(k) for k in ("content", "old_text", "target") if isinstance(args.get(k), str) and args.get(k).strip()), "")
        return " · ".join(p for p in (action.strip(), body.strip()) if p) or None
    if tool == "todo":
        todos = args.get("todos")
        if isinstance(todos, list) and todos:
            first = todos[0].get("content") if isinstance(todos[0], dict) else todos[0]
            if isinstance(first, str) and first.strip():
                return f"{first.strip()} (and {len(todos) - 1} more)" if len(todos) > 1 else first.strip()
        return next((args.get(k) for k in ("content", "title", "action") if isinstance(args.get(k), str) and args.get(k).strip()), None)
    if tool in {"cronjob", "schedule_cronjob", "remove_cronjob"}:
        action = args.get("action") if isinstance(args.get("action"), str) else ""
        detail = next((args.get(k) for k in ("name", "job_id", "prompt") if isinstance(args.get(k), str) and args.get(k).strip()), "")
        return " · ".join(p for p in (action.strip(), detail.strip()) if p) or None
    if tool in {"send_message", "imessage_text_bruce", "imessage_continue_in_thread"}:
        body = next((args.get(k) for k in ("message", "text", "body") if isinstance(args.get(k), str) and args.get(k).strip()), "")
        target = next((args.get(k) for k in ("recipient", "target", "channel") if isinstance(args.get(k), str) and args.get(k).strip()), "")
        return " · ".join(p for p in (target.strip(), body.strip()) if p) or None
    if tool == "ha_call_service":
        domain = args.get("domain") if isinstance(args.get("domain"), str) else ""
        service = args.get("service") if isinstance(args.get("service"), str) else ""
        entity = args.get("entity_id") if isinstance(args.get("entity_id"), str) else ""
        action = f"{domain}.{service}" if domain and service else (service or domain)
        return " · ".join(p for p in (action.strip(), entity.strip()) if p) or None
    return args.get(SHOWN[tool])


def _preview_line(tool, words):
    lines = [line for line in words.splitlines() if line.strip()]
    if not lines:
        return ""
    skip = CODE_BOILERPLATE if tool == "execute_code" else SHELL_BOILERPLATE if tool == "terminal" else None
    if skip:
        for line in lines:
            if not skip.match(line):
                return line
    return lines[0]


def _shown(tool, args):
    """The words a SHOWN step was given, scrubbed, and whether what it printed may show; (None, False) when the
    step shows nothing at all."""
    if tool not in SHOWN or not isinstance(args, dict):
        return None, False
    value = _shown_extract(tool, args)
    if tool == "skill_view" and isinstance(value, str) and isinstance(args.get("file_path"), str):
        value = f"{value} · {posixpath.basename(args['file_path'])}"
    if not isinstance(value, str) or not value.strip() or len(value) > INPUT_LIMIT:
        return None, False
    # Every argument is looked at, whole, with invisible characters taken out first.
    every = []
    if not _strings(args, every) or sum(len(x) for x in every) > SCAN_TOTAL:
        return None, False
    if any(PRIVATE_TOUCH.search(_plain(x)) for x in every):
        return None, False
    if tool in {"skill_view", "skill_manage"} and SENSITIVE_FILE.search(value):
        return None, False
    plain = _plain(value)
    # A here-document shows its first line only: its body is often a file's or a secret's contents.
    if "<<" in plain:
        head = plain[:plain.index("<<")]
        rest = plain[plain.index("<<"):].split("\n", 1)[0]
        plain = head + rest + "\n[here-document not shown]"
    words = _scrub_words(plain)
    # Output may show only where nothing in the words had to be blanked (a tool echoes back what it was given)
    # and the command is not one whose output is a secret's usual way out. Background processes and generic
    # tool_call wrappers never show raw output.
    quiet = (words != plain or redact(bounded_input(words)) != bounded_input(words) or tool in QUIET_OUTPUT_TOOLS
             or bool(QUIET_OUTPUT.search(plain)))
    return words, not quiet


def _shown_words(tool, args):
    return _shown(tool, args)[0]

PRIVATE_KEY_BLOCK = re.compile(r"-----BEGIN [A-Z ]{0,48}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,48}PRIVATE KEY-----|$)")
REDACTIONS = [
    (r"\b(?:sk|pk|rk)-(?:ant-|proj-|or-|live-|test-)?[A-Za-z0-9_-]{20,}", "[redacted]", 0),
    (r"\b(?:sk|pk|rk|whsec)_(?:live_|test_)?[A-Za-z0-9]{16,}", "[redacted]", 0),
    (r"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|glpat-[A-Za-z0-9_-]{20,})", "[redacted]", 0),
    (r"\bxox[abprs]-[A-Za-z0-9-]{10,}", "[redacted]", 0),
    (r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", "[redacted]", 0),
    (r"\bAIza[0-9A-Za-z_-]{35}", "[redacted]", 0),
    (r"\bya29\.[0-9A-Za-z_-]{20,}", "[redacted]", 0),
    (r"(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}", "[redacted]", 0),
    (r"\b[MN][A-Za-z\d_-]{23,27}\.[\w-]{6}\.[\w-]{27,}", "[redacted]", 0),
    (r"\b(https://(?:ptb\.|canary\.)?discord(?:app)?\.com/api/webhooks/\d+/)[\w-]{20,}", r"\1[redacted]", 0),
    (r"\b(https://hooks\.slack\.com/services/)[\w/]{20,}", r"\1[redacted]", 0),
    (r"\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}", r"\1[redacted]", re.I),
    (r"(^|\n)(/secret\s+\S+)[^\n]*", r"\1\2 [redacted]", re.I),
    (r"\bdata:[\w/+.-]{1,127};base64,[A-Za-z0-9+/=]{64,}", "[data]", 0),
    (r"\b[0-9]{8,12}:[A-Za-z0-9_-]{25,}", "[redacted]", 0),
    (r"(://)[^/\s:@]+:[^/\s@]+@", r"\1[redacted]@", 0),
]
REDACTIONS = [(re.compile(pattern, flags | re.ASCII), replacement) for pattern, replacement, flags in REDACTIONS]


def bounded_input(value, limit=INPUT_LIMIT):
    if len(value) > limit:
        # The last line may contain the beginning of a credential.
        end = value.rfind("\n", 0, limit + 1)
        return value[:max(0, end)]
    return value


def _assignments(value):
    # Match each name once. A sensitive field loses the rest of its line,
    # including quoted values with spaces or unfinished quoted values.
    result = []
    pos = 0
    while match := ASSIGNMENT.search(value, pos):
        name = next(group for group in match.groups() if group is not None)
        if len(name) <= 128 and not SENSITIVE_FIELD.search(name):
            result.append(value[pos:match.end()])
            pos = match.end()
            continue
        result.append(value[pos:match.end()] + "[redacted]")
        end = value.find("\n", match.end())
        pos = len(value) if end < 0 else end
    result.append(value[pos:])
    return "".join(result)


def redact(value):
    value = PRIVATE_KEY_BLOCK.sub("[redacted private key]", bounded_input(value))
    value = _assignments(value)
    for pattern, replacement in REDACTIONS:
        value = pattern.sub(replacement, bounded_input(value))
    return value


def cap(value, limit):
    return value.encode("utf-8", errors="replace")[:limit].decode("utf-8", errors="ignore")


def cleaned_text(value, limit=TEXT_LIMIT, *, input_limit=INPUT_LIMIT):
    if not isinstance(value, str):
        return "", False
    raw = bounded_input(value, input_limit)
    clean = redact(_plain(raw))
    preview = cap(clean, limit)
    return preview, len(raw) == len(value) and preview == clean


def text(value, limit=TEXT_LIMIT, *, input_limit=INPUT_LIMIT):
    return cleaned_text(value, limit, input_limit=input_limit)[0]


def _path_safe(value):
    if not isinstance(value, str) or len(value) > PATH_LIMIT:
        return False
    value = unquote(value).replace("\\", "/")
    if "%" in value or any(unicodedata.category(c).startswith("C") for c in value):
        return False
    if "://" in value:
        try:
            url = urlsplit(value)
            if url.scheme not in {"http", "https"} or not url.hostname or url.username or url.password or url.query or url.fragment:
                return False
            value = url.path
        except ValueError:
            return False
    return not SENSITIVE_FILE.search(value)


def _recognized_args(tool, args):
    if tool not in TOOL_ARGS or not isinstance(args, dict):
        return False
    required, fields = TOOL_ARGS[tool]
    if tool == "file_read" and "path" in args:
        required, fields = TOOL_ARGS["read_file"]
    if len(args) > len(fields) or not required <= args.keys():
        return False
    for name, value in args.items():
        if type(value) is not fields.get(name):
            return False
        if isinstance(value, str) and len(value) > (PATH_LIMIT if name in LOCATIONS else INPUT_LIMIT):
            return False
    return True


def _approved_args(tool, args):
    if not _recognized_args(tool, args):
        return False
    for name, value in args.items():
        if name == "urls":
            if not 0 < len(value) <= 5 or not all(_path_safe(url) for url in value):
                return False
        elif isinstance(value, str) and (name in LOCATIONS or "://" in value) and not _path_safe(value):
            return False
    return True


def about(tool, args):
    candidate = None
    if tool in SHOWN and tool != "search_files":
        words = _shown_words(tool, args)
        if words is None:
            return None
        # The first meaningful line, as one line: the rest opens with the step.
        first = _preview_line(tool, words)
        clean = " ".join(_shown_clean(first, 250)[0].split())
        return cap(clean, 160) or None
    if tool in FILE_STEPS:
        if not _recognized_args(tool, args):
            return None
        path = args.get("path", args.get("file_path"))
        candidate = posixpath.basename(path.replace("\\", "/"))
        # Check the whole name before shortening it, with invisible
        # separators removed. Folder names only affect detail eligibility.
        name = "".join(c for c in unquote(candidate) if not unicodedata.category(c).startswith("C"))
        if SENSITIVE_FILE.search(name.replace("\\", "/")):
            return None
    elif not _approved_args(tool, args):
        return None
    elif tool in {"web_extract", "browser_navigate"}:
        urls = args.get("urls")
        url = args.get("url") or (urls[0] if isinstance(urls, list) and urls else None)
        if isinstance(url, str):
            try:
                parsed = urlsplit(url)
                if parsed.scheme in {"http", "https"} and not parsed.username and not parsed.password:
                    candidate = parsed.hostname
            except ValueError:
                pass
    elif tool in {"web_search", "search_files"}:
        candidate = args.get("query" if tool == "web_search" else "pattern")
    if not isinstance(candidate, str):
        return None
    clean = " ".join(text(candidate, 250).split())
    return cap(clean, 160) or None


def safe_value(value, budget, depth=0):
    budget[0] -= 1
    if budget[0] < 0 or depth > 4:
        budget[1] = False
        return "[shortened]"
    if isinstance(value, dict):
        if len(value) > 12:
            budget[1] = False
        return {text(key, 80): "[redacted]" if len(key) > 128 or SENSITIVE_FIELD.search(key) else safe_value(part, budget, depth + 1)
                for key, part in islice(value.items(), 12) if isinstance(key, str)}
    if isinstance(value, (tuple, list)):
        if len(value) > 10:
            budget[1] = False
        return [safe_value(item, budget, depth + 1) for item in value[:10]]
    if isinstance(value, str):
        shown, complete = cleaned_text(value, DETAIL_LIMIT)
        budget[1] = budget[1] and complete
        return shown
    if type(value) is int and value.bit_length() > 256:
        budget[1] = False
        return "[shortened]"
    if type(value) is float and not math.isfinite(value):
        budget[1] = False
        return "[unavailable]"
    return value if value is None or type(value) in (int, float, bool) else "[unavailable]"


def _shown_result(parsed, budget):
    """What came back, as text: a command's output then how it ended; JSON through the field rules. Output that
    looks like JSON and does not parse is left out, as on the older route."""
    if isinstance(parsed, dict) and isinstance(parsed.get("output"), str):
        output = parsed["output"]
        lines = []
        if output.lstrip().startswith(("{", "[")):
            try:
                lines.append(json.dumps(safe_value(json.loads(bounded_input(output)), budget), ensure_ascii=False, indent=2))
            except (ValueError, RecursionError):
                budget[1] = False
                lines.append("[not shown]")
        elif output.strip():
            lines.append(output.rstrip())
        code = parsed.get("exit_code")
        if type(code) is int and -SHOWN_EXIT < code < SHOWN_EXIT:
            lines.append(f"Exit code {code}")
        error = parsed.get("error")
        if isinstance(error, str) and error.strip():
            lines.append(error if not error.lstrip().startswith(("{", "[")) else "[not shown]")
        return "\n".join(bounded_input(x) for x in lines).strip()
    if isinstance(parsed, str):
        return parsed
    return json.dumps(safe_value(parsed, budget), ensure_ascii=False, indent=2)


def _shown_detail(tool, args, result, input_limit):
    words, loud = _shown(tool, args)
    if words is None:
        return None, False
    entered, entered_whole = _shown_clean(words, DETAIL_LIMIT)
    if isinstance(result, str) and len(result) > input_limit:
        return None, False
    if not loud:
        # Only how it ended, where the tool says so.
        code = None
        if isinstance(result, str) and result.lstrip().startswith("{"):
            try:
                parsed = json.loads(result)
                code = parsed.get("exit_code") if isinstance(parsed, dict) else None
            except (ValueError, RecursionError):
                pass
        ended = f"Exit code {code}" if type(code) is int and -SHOWN_EXIT < code < SHOWN_EXIT else ""
        body = "What went in\n" + entered + "\n\nWhat came back\nNot shown: it can hold private values." + (f"\n{ended}" if ended else "")
        preview = cap(body, DETAIL_LIMIT)
        return preview, entered_whole and preview == body
    parsed = result
    if isinstance(result, str) and result.lstrip().startswith(("{", "[")):
        try:
            parsed = json.loads(result)
        except (ValueError, RecursionError):
            # A tool result that looks like JSON and does not parse could hide a field name: leave it out.
            return cap("What went in\n" + entered + "\n\nWhat came back\n[not shown]", DETAIL_LIMIT), False
    budget = [48, True]
    returned, returned_whole = _shown_clean(_shown_result(parsed, budget), DETAIL_LIMIT)
    body = "What went in\n" + entered + "\n\nWhat came back\n" + (returned or "Nothing")
    preview = cap(body, DETAIL_LIMIT)
    return preview, entered_whole and returned_whole and budget[1] and preview == body


def tool_detail(tool, args, result, *, input_limit=INPUT_LIMIT):
    if tool == "patch":
        return None, False
    if tool in SHOWN and tool != "search_files":
        return _shown_detail(tool, args, result, input_limit)
    if not _approved_args(tool, args):
        return None, False
    complete = True
    if isinstance(result, str):
        # Treat incomplete JSON as missing detail. An escaped or nested field
        # name cannot be classified reliably until the whole value parses.
        raw = bounded_input(result, input_limit)
        if result[:input_limit].lstrip().startswith(("{", "[", '"')):
            if len(raw) != len(result):
                return None, False
            try:
                result = json.loads(raw)
            except (ValueError, RecursionError):
                return None, False
        elif len(raw) != len(result):
            result, complete = raw, False
    # Each field is cleaned before the final byte limit is applied.
    budget = [48, complete]
    entered = json.dumps(safe_value(args, budget), ensure_ascii=False, indent=2)
    shown = safe_value(result, budget)
    returned = shown if isinstance(shown, str) else json.dumps(shown, ensure_ascii=False, indent=2)
    body = "What went in\n" + entered + "\n\nWhat came back\n" + returned
    preview = cap(body, DETAIL_LIMIT)
    return preview, budget[1] and preview == body
