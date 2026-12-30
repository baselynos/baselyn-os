// Secret-shaped values, replaced before text leaves the server or reaches an index: Crew → Search (what was said in
// chat) and Crew → Schedules (cron prompts, errors and run output). The Vault and /secret keep values out of chat by
// design; this catches the ones pasted anyway (Discord, a CLI prompt, an agent echoing an env line, a script's log).
/** A name that says it holds a credential. Either the rule before 2026-12-09 says so (key, token, secret, password,
 *  passwd or pwd anywhere after its first letter: BWOS_AGENT_KEYS, apiKey, SECRET_KEY_BASE, nDISCORD_BOT_TOKEN), or one of
 *  its parts is, or ends in, one of those words or passphrase, plural or not (TOKEN, API_TOKENS, --client-secret). Never
 *  where the word is plainly a count or a setting: a keyboard (--keyboard, KEYBOARD_LAYOUT) and a number of tokens, the
 *  token word right after a word that counts (max_tokens, --max-tokens, maxTokens, cache_read_input_tokens,
 *  total_token_usage). Parts split at _ - . and lower-to-upper case. A word it starts with and nothing else (keyword,
 *  secretary) is no credential's, as before. */
const COUNT_WORD = /^(?:max|min|num|input|output|prompt|completion|cached|cache|read|write|creation|reasoning|total|context|used|remaining)$/i;
const CRED_WORD = "key|token|secret|passw(?:or)?d|pwd|passphrase";
const OLD_RULE = new RegExp(`^[A-Za-z][A-Za-z0-9_]*(?:${CRED_WORD})`, "i");
const PART_RULE = new RegExp(`(?:${CRED_WORD})s?$`, "i");
export function credentialName(name: string): boolean {
  const parts = name.replace(/^-+/, "").split(/[_.-]+|(?<=[a-z0-9])(?=[A-Z])/).filter(Boolean);
  const kept = parts.filter((p, i) => !/^keyboards?$/i.test(p) && !(/^tokens?$/i.test(p) && i > 0 && COUNT_WORD.test(parts[i - 1])));
  return OLD_RULE.test(kept.join("_")) || kept.some((p) => PART_RULE.test(p));
}
// NAME=value / NAME: value, read in one pass: a name that isn't a credential's goes on to whatever follows its separator
// (a link's ?api_key=… is inside https:'s value), never back over it, so one long unbroken token (a query string, a
// colon-joined dump in a cron's output) costs one read, not one per separator.
const NAME_SEP = /\b([A-Za-z][A-Za-z0-9_]*)(\s*[=:]\s*)/g;
const VALUE_CHAR = /[^\s"'`]/;
function namedValues(text: string): string {
  let out = "", from = 0;
  NAME_SEP.lastIndex = 0;
  for (let m = NAME_SEP.exec(text); m; m = NAME_SEP.exec(text)) {
    if (!credentialName(m[1])) continue; // on from just after its separator
    let i = NAME_SEP.lastIndex;
    const q = text[i] === '"' || text[i] === "'" ? text[i] : "";
    if (q) i++;
    let j = i;
    while (j < text.length && VALUE_CHAR.test(text[j])) j++;
    const v = text.slice(i, j);
    // the value looks like a credential (a digit in it, or long), and a quoted one is closed by the same quote
    if (v.length < 8 || !(/\d/.test(v) || v.length >= 20) || (q && text[j] !== q)) continue;
    out += `${text.slice(from, NAME_SEP.lastIndex)}${q}[redacted]${q}`;
    from = j + (q ? 1 : 0);
    NAME_SEP.lastIndex = from;
  }
  return from ? out + text.slice(from) : text;
}
// The four below read each unbroken run of text once. As one pattern each, a run with nothing to end it (no space, no @,
// no digit) was read to its end again from every place in it that looked like a start: a 400 KB line held the whole OS
// for 12 seconds (2026-12-30).
/** A mark ("password is", "authorization:"), then the run after it when that run has one of `needs` in it and is `least`
 *  long: the run is replaced. `first` goes before that: something else the mark may be followed by. */
function afterMark(mark: RegExp, run: RegExp, needs: RegExp, least: number, first?: RegExp) {
  return (text: string) => {
    let out = "", from = 0, plainTo = 0;
    mark.lastIndex = 0;
    for (let m = mark.exec(text); m; m = mark.exec(text)) {
      const at = mark.lastIndex;
      let to = 0, kept = "";
      if (first) { first.lastIndex = at; const f = first.exec(text); if (f) { kept = f[1]; to = first.lastIndex; } }
      if (!to) {
        if (at < plainTo) continue; // in a run already read, with nothing in it that's needed
        run.lastIndex = at;
        const said = run.exec(text)?.[0] ?? "";
        if (!needs.test(said)) { plainTo = at + said.length; continue; }
        if (said.length < least) continue;
        to = at + said.length;
      }
      out += `${text.slice(from, at)}${kept}[redacted]`;
      mark.lastIndex = from = to;
    }
    return from ? out + text.slice(from) : text;
  };
}
/** A link with a sign-in in it (name:password@host): up to its first @, and what follows. Past a run's last @ there's
 *  nothing to look for. */
const SIGNED_IN = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/@]+:[^\s@]*@[^\s<>"'`)]*/gi;
function signedInLinks(text: string): string {
  return !text.includes("@") ? text : text.replace(/\S+/g, (run) => {
    const end = run.lastIndexOf("@") + 1;
    if (!end) return run;
    let toEnd = false;
    const head = run.slice(0, end).replace(SIGNED_IN, (m: string, at: number) => { toEnd = at + m.length === end; return "[redacted address]"; });
    return head + (toEnd ? run.slice(end).replace(/^[^<>"'`)]+/, "") : run.slice(end));
  });
}
/** A JWT: three parts with dots between, eight characters each at least, the first starting "eyJ" at the start of a word. */
const JWT_PART = /^[A-Za-z0-9_-]{8,}/;
function jwts(text: string): string {
  return !text.includes("eyJ") ? text : text.replace(/[A-Za-z0-9_.-]{28,}/g, (run) => {
    const parts = run.split(".");
    let out = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i], dash = part.indexOf("-eyJ"), at = part.startsWith("eyJ") ? 0 : dash < 0 ? -1 : dash + 1;
      const whole = at >= 0 && part.length - at >= 11 && i + 2 < parts.length && JWT_PART.test(parts[i + 1]) && JWT_PART.test(parts[i + 2]);
      out += `${i ? "." : ""}${whole ? `${part.slice(0, at)}[redacted]` : part}`;
      if (whole) i += 2;
    }
    return out;
  });
}
const USER_FLAG = String.raw`(?<=^|\s)(?:-u|-a|--user|--proxy-user|--auth)(?:\s+|=)`;
const REDACT: ([RegExp, string] | ((t: string) => string))[] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted private key]"],
  [/\b(?:sk|pk|rk)-(?:ant-|proj-|or-|live-|test-)?[A-Za-z0-9_-]{20,}/g, "[redacted]"],
  [/\b(?:sk|pk|rk|whsec)_(?:live_|test_)?[A-Za-z0-9]{16,}/g, "[redacted]"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|glpat-[A-Za-z0-9_-]{20,})/g, "[redacted]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[redacted]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted]"],
  [/\bAIza[0-9A-Za-z_-]{35}/g, "[redacted]"],
  [/\b(?:EAAA[A-Za-z0-9_-]{40,}|sq0(?:atp|csp)-[A-Za-z0-9_-]{20,})/g, "[redacted]"], // Square: access tokens, OAuth tokens, app secrets
  [/\bya29\.[0-9A-Za-z_-]{20,}/g, "[redacted]"],
  jwts,
  [/\b[MN][A-Za-z\d_-]{23,27}\.[\w-]{6}\.[\w-]{27,}/g, "[redacted]"], // Discord bot tokens
  // A URL can carry its sign-in in the authority, including percent-encoded names and passwords, and a password with a
  // slash, ? or # in it
  // (a scheme is at most 32 characters, so a long run of word-dash-word is read once, not once per dash)
  signedInLinks,
  [/\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/?#<>]*@[^\s<>"'`)]*/gi, "[redacted address]"],
  // a webhook URL is its own credential (anyone holding it can post as the hook). Discord's also come with the API's
  // version in the path (/api/v10/webhooks/…), and a host reads the same in any case.
  [/\b(https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/)[\w-]{20,}/gi, "$1[redacted]"],
  [/\b(https:\/\/hooks\.slack\.com\/services\/)[\w/]{20,}/g, "$1[redacted]"],
  // an Authorization header's whole value, whatever its scheme; then Bearer and Basic anywhere, in any case
  afterMark(/\bauthorization\s*:\s*/gi, /[^\s"'\\,;]*/y, /\d/, 12, /((?:bearer|basic|digest|token|negotiate|ntlm)\s+)[^\s"'\\,;]+/iy),
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, "$1[redacted]"],
  [/\b(Basic\s+)(?=[A-Za-z0-9+/]*[0-9+/=])[A-Za-z0-9+/]{6,}={0,2}(?![A-Za-z0-9+/=])/gi, "$1[redacted]"],
  // a user:password handed to curl -u / --user, httpie -a / --auth (quoted, then bare)
  [new RegExp(`(${USER_FLAG})(["'])([^\\s:"'@/]+):[^"'\\n]*\\2`, "g"), "$1$2$3:[redacted]$2"],
  [new RegExp(`(${USER_FLAG})([^\\s:"'@/]+):[^\\s"']+`, "g"), "$1$2:[redacted]"],
  namedValues, // NAME=value / NAME: value when NAME is a credential and the value looks like one (a digit, or long)
  afterMark(/\b(?:password|passcode|passphrase)\s*(?:is|=|:)\s*/gi, /\S*/y, /[\d!@#$%^&*]/, 4),
  [/(^|\n)(\/secret\s+\S+)[^\n]*/gi, "$1$2 [redacted]"], // a /secret line that reached an agent as text
  [/data:[\w/+.-]+;base64,[A-Za-z0-9+/=]{64,}/g, "[data]"],
];
export const redact = (t: string) => REDACT.reduce((s, r) => (typeof r === "function" ? r(s) : s.replace(r[0], r[1])), t);
