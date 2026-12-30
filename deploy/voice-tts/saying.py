# How written shorthand is said out loud, for the English voices (app.py calls plain() on what it's asked to read).
# Only the audio changes: the words a caller sent, and anything on a screen, stay as they were. Each rule is here because
# Kokoro read the written form wrong ("~3 min" as "tilde three min", "$25K" as "twenty five dollars K", a phone number as
# hundreds). Names an engine says wrong are in pronounce.json, not here.
#   python3 saying.py          runs the checks at the bottom
import re

MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
_MON = {m[:3].lower(): m for m in MONTHS} | {"sept": "September"}
_NUM = r"\d[\d,]*(?:\.\d+)?"
_UNITS = {  # written after a number -> one, several
    "sec": ("second", "seconds"), "secs": ("second", "seconds"), "min": ("minute", "minutes"), "mins": ("minute", "minutes"),
    "hr": ("hour", "hours"), "hrs": ("hour", "hours"), "ms": ("millisecond", "milliseconds"), "mi": ("mile", "miles"),
    "ft": ("foot", "feet"), "lb": ("pound", "pounds"), "lbs": ("pound", "pounds"), "oz": ("ounce", "ounces"),
    "mph": ("mile per hour", "miles per hour"), "KB": ("kilobyte", "kilobytes"), "MB": ("megabyte", "megabytes"),
    "GB": ("gigabyte", "gigabytes"), "TB": ("terabyte", "terabytes"), "dB": ("decibel", "decibels"), "px": ("pixel", "pixels"),
}
_COUNTED = (r"(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|people|times?|miles?|feet|pounds?|percent|%|dollars|items?|"
            r"pages?|words?|sentences?|photos?|pictures?|videos?|clips?|posts?|calls?|jobs?|steps?|" + "|".join(_UNITS) + r")\b")
_SCALE = {"K": "thousand", "k": "thousand", "M": "million", "B": "billion"}
_WHEN = r"\b(on|since|by|until|till|before|after|from|through|due|for)\s+"


def _unit(m):
    n, gap, u = m[1], m[2], m[3]
    one, many = _UNITS[u]
    return f"{n} {one if n == '1' or gap == '-' else many}"  # "a 5-min call" is a five minute call


def _date(mo, d):
    mo, d = int(mo), int(d)
    return f"{MONTHS[mo - 1]} {d}" if 1 <= mo <= 12 and 1 <= d <= 31 else None


def _time(m):
    h, mi = int(m[1]), int(m[2])
    if h > 23 or mi > 59:
        return m[0]
    half = re.sub(r"[.\s]", "", m[3] or "").upper()
    said = f"{h}" if mi == 0 else f"{h} oh {mi}" if mi < 10 else f"{h} {mi}"
    end = "." if (m[3] or "").endswith(".") and re.match(r"\s*$|\s+[A-Z]", m.string[m.end():]) else ""  # "9 p.m." ends a sentence
    return said + (f" {half}" if half else " o'clock" if mi == 0 and 1 <= h <= 12 else "") + end


def _digits(m):
    return ", ".join(" ".join(g) for g in m.groups() if g)


_RULES = [
    # addresses and numbers read digit by digit, before anything looks at their dashes and dots
    (re.compile(r"(?<![\w-])(?:\+?1[ .-]?)?\(?(\d{3})\)?[ .-]?(\d{3})[ .-](\d{4})(?![\w-])"), _digits),
    (re.compile(r"\b([\w.+-]+)@([\w-]+(?:\.[\w-]+)+)"), lambda m: f"{m[1]} at {m[2]}"),
    (re.compile(r"(?<=[A-Za-z0-9])\.(com|net|org|io|ai|app|dev|gov|mil|edu)\b"), r" dot \1"),
    # dates and times
    (re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b"), lambda m: (lambda d: f"{d}, {m[1]}" if d else m[0])(_date(m[2], m[3]))),
    (re.compile(_WHEN + r"(\d{1,2})[/-](\d{1,2})(?![\w/-])(?!\s*" + _COUNTED + ")", re.I),
     lambda m: (lambda d: f"{m[1]} {d}" if d else m[0])(_date(m[2], m[3]))),
    (re.compile(r"\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.? (?=\d{1,2}\b)"), lambda m: f"{_MON[m[1].lower()]} "),
    (re.compile(r"(?<=\d)(\s?(?:[AaPp]\.?[Mm]\.?)?)\s?[-–]\s?(?=\d{1,2}:\d\d)"), r"\1 to "),
    (re.compile(r"\b(\d{1,2}):(\d\d)(?::\d\d)?(\s?(?:[AaPp]\.[Mm]\.|[AaPp][Mm]\b))?(?!:?\d)"), _time),
    (re.compile(r"\b(\d{1,2}(?: (?:oh )?\d{1,2})?) o'clock(?= to \d)"), r"\1"),
    # versions, addresses on the network
    (re.compile(r"\bv(?=\d+(?:\.\d+)*\b)"), "version "),
    (re.compile(r"(?<![\d.])(\d+(?:\.\d+){2,})(?![\d.]*\d)"), lambda m: (" dot " if m[1].count(".") == 3 else " point ").join(m[1].split("."))),
    (re.compile(r"(?<=\bversion )(\d+)\.(\d+)\b"), r"\1 point \2"),
    # money and big numbers
    (re.compile(rf"\$({_NUM})\s?[-–]\s?\$?({_NUM})(?![\w-])"), r"$\1 to $\2"),
    (re.compile(rf"\$({_NUM})\s?([KkMB])\b"), lambda m: f"{m[1]} {_SCALE[m[2]]} dollars"),
    (re.compile(r"\b(\d{2,}|\d+\.\d+)K\b"), r"\1 thousand"),
    # about, less, more, times, ranges
    (re.compile(r"[~≈]\s?(?=\$?\d)"), "about "),
    (re.compile(r"(?:≥|>=)\s?(?=\$?\d)"), "at least "),
    (re.compile(r"(?:≤|<=)\s?(?=\$?\d)"), "at most "),
    (re.compile(r"(?<![-=])>\s?(?=\$?\d)"), "more than "),
    (re.compile(r"<\s?(?=\$?\d)"), "less than "),
    (re.compile(r"(?<=\d)\s?[x×]\s?(?=\d)"), " by "),
    (re.compile(r"(?<=\d)[x×](?![\w])"), " times"),
    (re.compile(r"(?<![\d–-])(\d{1,4})\s?–\s?(\d{1,4})(?![\d–-])"), r"\1 to \2"),
    (re.compile(r"(?<![\w–-])(\d{1,4}(?:\.\d+)?)-(\d{1,4}(?:\.\d+)?)(?=[\s-]?" + _COUNTED + ")"), r"\1 to \2"),
    (re.compile(rf"(?<![\w.])({_NUM})([ -]?)({'|'.join(sorted(_UNITS, key=len, reverse=True))})\b(?!/)"), _unit),
    (re.compile(rf"(?<![\w.])({_NUM}) s\b(?!')"), lambda m: f"{m[1]} second{'' if m[1] == '1' else 's'}"),
    (re.compile(r"(?<![\w.])(\d+\.\d+)s\b"), r"\1 seconds"),
    (re.compile(r"\s?°\s?C\b"), " degrees Celsius"),
    (re.compile(r"\s?°(?:\s?F\b)?"), " degrees"),
    (re.compile(r"(?<!\w)#(?=\d)"), "number "),
    (re.compile(r"\bw/o\b"), "without"),
    (re.compile(r"\bb/c\b"), "because"),
    (re.compile(r"\bw/\s?(?=\w)"), "with "),
    (re.compile(r"\s*(?:→|⟶|➜|=>|->)\s*"), " to "),
    (re.compile(r" {2,}"), " "),
]


def plain(text: str) -> str:
    for pat, rep in _RULES:
        text = pat.sub(rep, text)
    return text


# A laugh or a sigh that's written out, as the cue Chatterbox Turbo acts on (app.py, that engine only: any other voice would
# read the brackets' word out loud).
_CUES = [
    (re.compile(r"(?:\b(?:ba|mu)?(?:ha){2,}h?\b|\blol\b|\blmao\b|[😂🤣]+)[!.,]*", re.I), "[laugh]"),
    (re.compile(r"(?:\bhe(?:he)+h?\b|\bheh\b|😅+)[!.,]*", re.I), "[chuckle]"),
    (re.compile(r"\*\s?(laugh|chuckle|sigh|gasp|cough)s?\s?\*", re.I), lambda m: f"[{m[1].lower()}]"),
]


def cues(text: str) -> str:
    for pat, rep in _CUES:
        text = pat.sub(rep, text)
    return text


CUE_CHECKS = [
    ("Haha, I know. It passed.", "[laugh] I know. It passed."),
    ("That was close, lol.", "That was close, [laugh]"),
    ("Heh. Again.", "[chuckle] Again."),
    ("*sighs* Fine, one more.", "[sigh] Fine, one more."),
    ("[laugh] It's live.", "[laugh] It's live."),
    ("He has a lollipop and a hat. Hahn Street.", "He has a lollipop and a hat. Hahn Street."),
]
CHECKS = [
    ("It took ~3 min.", "It took about 3 minutes."),
    ("It took ~1 min.", "It took about 1 minute."),
    ("A 5-min call.", "A 5 minute call."),
    ("It cost ~$20.", "It cost about $20."),
    ("Up 25% → 40%.", "Up 25% to 40%."),
    ("Heart starts in 0.15 s.", "Heart starts in 0.15 seconds."),
    ("Heart starts in 0.15s.", "Heart starts in 0.15 seconds."),
    ("The 1990s and the 80s.", "The 1990s and the 80s."),
    ("It took 45 sec and 2 hrs.", "It took 45 seconds and 2 hours."),
    ("Uses 16 GB of memory.", "Uses 16 gigabytes of memory."),
    ("We made $25K and $1.5M.", "We made 25 thousand dollars and 1.5 million dollars."),
    ("A 4K video with 200K views.", "A 4K video with 200 thousand views."),
    ("Budget $500-$1,500.", "Budget $500 to $1,500."),
    ("Pick 10-12 people.", "Pick 10 to 12 people."),
    ("A 2-3 minute call.", "A 2 to 3 minute call."),
    ("A 2-3 min call.", "A 2 to 3 minutes call."),
    ("From 9–5 today.", "From 9 to 5 today."),
    ("That is 3x faster.", "That is 3 times faster."),
    ("Shot at 1080x1920.", "Shot at 1080 by 1920."),
    ("It is 72°F out.", "It is 72 degrees out."),
    ("Call #3 now.", "Call number 3 now."),
    ("Bring it w/ you, w/o the bag.", "Bring it with you, without the bag."),
    ("Open 24/7.", "Open 24/7."),
    ("On 2026-12-24 we met.", "On December 24, 2026 we met."),
    ("Live since 12-23 and on 12/24.", "Live since December 23 and on December 24."),
    ("Good for 10-12 days.", "Good for 10 to 12 days."),
    ("Split 50/25/25 with 1/2 left.", "Split 50/25/25 with 1/2 left."),
    ("Dec 24 at 9:30 PM.", "December 24 at 9 30 PM."),
    ("At 9:05 AM or 9:00 PM.", "At 9 oh 5 AM or 9 PM."),
    ("Done at 9:00 PM. Next one is 9:30 a.m. Then rest at 5 p.m. today.", "Done at 9 PM. Next one is 9 30 AM. Then rest at 5 p.m. today."),
    ("At 9:00 we go.", "At 9 o'clock we go."),
    ("8:00-9:00 AM works.", "8 to 9 AM works."),
    ("From 1:15 PM - 2:45 PM.", "From 1 15 PM to 2 45 PM."),
    ("Version 1.0.3 and v2.1.", "Version 1 point 0 point 3 and version 2 point 1."),
    ("It's at 192.168.1.5 now.", "It's at 192 dot 168 dot 1 dot 5 now."),
    ("Under <5 or >10.", "Under less than 5 or more than 10."),
    ("Call (619) 555-0123.", "Call 6 1 9, 5 5 5, 0 1 2 3."),
    ("Call +1 619-555-0123 today.", "Call 6 1 9, 5 5 5, 0 1 2 3 today."),
    ("Email hello@example.com.", "Email hello at example dot com."),
    ("Nova said hi. It's 5 mi at 60 mph.", "Nova said hi. It's 5 miles at 60 miles per hour."),
    ("Nothing to change here, at all.", "Nothing to change here, at all."),
    ("He's 6 ft and 180 lbs.", "He's 6 feet and 180 pounds."),
]

if __name__ == "__main__":
    said = [(a, want, plain(a)) for a, want in CHECKS] + [(a, want, cues(a)) for a, want in CUE_CHECKS]
    bad = [x for x in said if x[1] != x[2]]
    for a, want, got in bad:
        print(f"  {a!r}\n    want {want!r}\n    got  {got!r}")
    print(f"{len(said) - len(bad)} of {len(said)} right")
    raise SystemExit(bool(bad))
