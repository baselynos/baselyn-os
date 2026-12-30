// Words to take out, matched the same way everywhere they're looked for: the page search that marks them, the
// descriptive text a redacted copy keeps (bookmarks, links, labels, layer names, field values and states…) and the
// check that reads the copy afterwards.
// - ONE canonical fold, for terms and for what they're looked for in alike: Unicode NFKC, then upper-cased and lower-
//   cased again (so "ß" folds with "ss", "ﬁ" with "fi", fullwidth with plain), then every run of white space as one
//   space. Nothing is ever compared any other way.
// - A match is whole words: a letter, a digit or a combining mark right before or after it ends it, so "John" doesn't
//   touch "Johnson" (unless the person asked to match inside words). Words that were separate stay separate: "Al Li"
//   needs a space, a dash or another separator between them, so it doesn't match "Alli".
// - Descriptive text is never edited inside: a string is read in every form a reader might show it in (as stored, its
//   %-escapes decoded as UTF-8 until nothing changes, "+" as itself and as a space), each folded, and if a term is in
//   any of them the whole item is replaced (rebuild.ts says with what).
// - A web address is read as a reader opens it (the WHATWG URL parser: tabs and line breaks taken out, the path
//   normalised) and as it's written, and matched in its path, query and fragment (and the user part before an "@"),
//   in the same forms; its host only when a term is that whole host name, both read by the parser (%-escapes,
//   fullwidth letters, ideographic full stops, punycode) and folded, a trailing dot dropped; its scheme never. A term
//   with an "@" is an email address: matched in a whole address (mailto:, a user@host), never as a host.

const W = "[\\p{L}\\p{N}\\p{M}]";
const isWord = (ch: string) => /[\p{L}\p{N}\p{M}]/u.test(ch);
const SEP = "[\\s\\p{Z}\\p{Pd}_]+"; // between words that were separate: at least one space, dash or the like
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One round of the fold. Some characters need more than one (capital sharp S: "ẞ" lower-cases to "ß", which only
 *  then upper-cases to "SS"), so the fold repeats it until nothing changes. */
const step = (s: string) => s.normalize("NFKC").toUpperCase().toLowerCase().replace(/\s+/g, " ");
/** The canonical fold (see the top): NFKC, upper- then lower-cased, white space as one space, repeated until it stops
 *  changing, so fold(fold(x)) is fold(x) and a term and a text are always folded alike. */
export const fold = (s: string): string => { let x = s; for (let k = 0; k < 8; k++) { const y = step(x); if (y === x) return x; x = y; } return x; };
/** The fold of `s`, and for each UTF-16 unit of it the span of `s` it came from (a base character and the combining
 *  marks on it are folded together, so a span never splits a character from its accents). */
function foldMap(s: string): { text: string; from: number[]; to: number[] } {
  let text = ""; const from: number[] = [], to: number[] = [];
  for (const m of s.matchAll(/\P{M}\p{M}*|\p{M}+/gsu)) {
    const a = m.index!, b = a + m[0].length, f = fold(m[0]);
    if (!f.trim()) { if (!f) continue; if (text.endsWith(" ")) { to[to.length - 1] = b; continue; } text += " "; from.push(a); to.push(b); continue; }
    for (let k = 0; k < f.length; k++) { text += f[k]; from.push(a); to.push(b); }
  }
  return { text, from, to };
}

export type Matcher = {
  /** whether `s` holds any of the terms (folded; no other forms) */
  test(s: string): boolean;
  /** where they are in `s` ([start, end) pairs in UTF-16 units of `s` itself, in order, not overlapping) */
  spans(s: string): [number, number][];
  /** the terms, folded (each also with its %-escapes decoded) */
  terms: string[];
  /** the terms that are email addresses (they hold an "@"): never a host name, but matched in a whole address */
  emails: Matcher | null;
  /** the terms that are an address with a path, query or fragment ("example.com/Ada"): matched in a link's host and
   *  what follows it, never as its host alone */
  urls: Matcher | null;
  /** the host names among the terms (a term that, read as an address's authority, is a host name and nothing else),
   *  in every form hostForms gives */
  hosts: Set<string>;
  /** the terms that are whole addresses ("https://example.com", "https://example.com/Ada"), parsed as written: each
   *  site (siteKeys), with the paths under it ("" for the whole site) */
  origins: Map<string, string[]>;
  /** the terms that are a host with a port ("example.com:8080"), parsed as written: "host:port" in every host form */
  hostports: Set<string>;
  empty: boolean;
};
const NONE: Matcher = { test: () => false, spans: () => [], terms: [], emails: null, urls: null, hosts: new Set(), origins: new Map(), hostports: new Set(), empty: true };
/** http and https (and ws, wss) are one site: boxing either address takes links to both (more goes, never less). */
const WEB = new Set(["http:", "https:", "ws:", "wss:"]);
/** The sites a parsed address is on, as keys: its host in every form hostForms gives (the parser's ASCII form, its
 *  punycode decoded, folded, no trailing dot), with its port when it isn't a web default (80, 443). */
function siteKeys(u: URL): string[] {
  const web = WEB.has(u.protocol), port = web ? (["", "80", "443"].includes(u.port) ? "" : u.port) : u.port;
  return hostForms(u.hostname).map((h) => `${web ? "web" : u.protocol}//${h}${port ? `:${port}` : ""}`);
}
/** A term that is a whole address ("https://straße.de/Ada"), parsed as written (before any folding, so its host is the
 *  parser's own ASCII form): the sites it's on, and its path, query and fragment folded, without a trailing slash ("" for
 *  the whole site). */
function originTerm(t: string): { keys: string[]; path: string } | null {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return null;
  try { const u = new URL(t); if (!u.hostname) return null; return { keys: siteKeys(u), path: fold(`${u.pathname}${u.search}${u.hash}`).replace(/\/+$/, "") }; } catch { return null; }
}
/** Whether a link's path (folded) is under a term's: the same, or going on past a path segment, a query or a fragment
 *  ("/ada" holds "/ada/x", "/ada?x" and "/ada#x", never "/adams"). */
const under = (here: string, pth: string) => !pth || here === pth || (here.startsWith(pth) && /^[/?#&;]/.test(here.slice(pth.length)));
/** The port a parsed address talks to: its own, else its scheme's default (so "example.com:443" is every https link
 *  to example.com, however it's written). */
const DEFAULT_PORT: Record<string, string> = { "http:": "80", "https:": "443", "ws:": "80", "wss:": "443", "ftp:": "21" };
const portOf = (u: URL) => u.port || DEFAULT_PORT[u.protocol] || "";
/** A term that is a host and a port ("straße.de.:8080"), parsed as written: "host:port" for every form hostForms
 *  gives of the host, the port as a number. */
function hostPortTerm(t: string): string[] {
  const m = /^([^\s/@?#:[\]]+|\[[0-9a-f:.]+\]):(\d{1,5})$/i.exec(t);
  if (!m) return [];
  try { const u = new URL(`http://${m[1]}/`); return hostForms(u.hostname).map((h) => `${h}:${Number(m[2])}`); } catch { return []; }
}
/** A term whose host the URL parser writes differently ("straße.de/Ada", "https://ÉXAMPLE.com"), with the host in
 *  that ASCII form, so an address term matches a link however its host is written. */
function asciiHost(t: string): string | null {
  const m = /^([a-z][a-z0-9+.-]*:\/\/)?([^\s/?#@]+)([/?#][\s\S]*)?$/i.exec(t);
  if (!m || (!m[1] && !m[3] && !/:\d+$/.test(m[2]))) return null; // (a bare host name is read by hostTerm)
  const hp = /^(.*?)(:\d+)?$/.exec(m[2])!; // (the port kept as written: the parser would drop a default one, and with it what the term says)
  try { const h = new URL(`http://${hp[1]}/`).hostname; return h === hp[1] ? null : `${m[1] ?? ""}${h}${hp[2] ?? ""}${m[3] ?? ""}`; } catch { return null; }
}
/** A term as a host name, or null: decoded and folded first, and only when it is a host name and nothing else (no user
 *  part, port, path, query or fragment). */
function hostTerm(t: string): string | null {
  if (!t || /[\s@/?#:\\]/.test(t)) return null;
  try {
    const u = new URL(`http://${t}/`);
    return u.hostname && !u.username && !u.password && !u.port && u.pathname === "/" && !u.search && !u.hash ? u.hostname : null;
  } catch { return null; }
}
/** A matcher for `terms`: whole words unless `inside`. Each term is %-decoded and folded before it's sorted into what
 *  it is: an email address, an address with a path, a host name, or words. */
export function matcher(terms: string[], inside = false): Matcher {
  return build(terms.flatMap((t) => { const d = decodeFully(t); return [t, d, asciiHost(t), asciiHost(d)].filter((x): x is string => !!x); }), inside, true);
}
function build(terms: string[], inside: boolean, top: boolean): Matcher {
  const list = [...new Set(terms.map((t) => fold(t).trim()).filter(Boolean))].sort((a, b) => b.length - a.length); // the longest first
  if (!list.length) return NONE;
  const one = (t: string) => {
    const chars = Array.from(t), body = t.split(" ").map(esc).join(SEP);
    if (inside) return body;
    return `${isWord(chars[0]) ? `(?<!${W})` : ""}${body}${isWord(chars[chars.length - 1]) ? `(?!${W})` : ""}`;
  };
  const src = list.map(one).join("|");
  const re = () => new RegExp(src, "gu");
  const at = list.filter((t) => t.includes("@")), urlish = list.filter((t) => !t.includes("@") && !/\s/.test(t) && /[/?#]/.test(t));
  // hosts, sites and host:port terms are parsed as written (before the fold, which would turn "straße" into
  // "strasse", another host), and as folded
  const raw = [...new Set(terms.map((t) => t.trim()).filter(Boolean))];
  const hosts = new Set([...raw, ...list].map(hostTerm).filter((h): h is string => !!h).flatMap(hostForms));
  const origins = new Map<string, string[]>(), hostports = new Set<string>();
  if (top) for (const t of raw) {
    const o = originTerm(t);
    if (o) for (const k of o.keys) origins.set(k, [...(origins.get(k) ?? []), o.path]);
    for (const hp of hostPortTerm(t)) hostports.add(hp);
  }
  return {
    empty: false, terms: list, hosts, origins, hostports,
    emails: top && at.length ? build(at, inside, false) : null,
    urls: top && urlish.length ? build(urlish, inside, false) : null,
    test: (s) => re().test(fold(s)),
    spans: (s) => {
      const f = foldMap(s), out: [number, number][] = [], r = re();
      for (let m = r.exec(f.text); m; m = r.exec(f.text)) {
        if (!m[0].length) { r.lastIndex++; continue; }
        const a = f.from[m.index], b = f.to[m.index + m[0].length - 1];
        if (out.length && a < out[out.length - 1][1]) continue;
        out.push([a, b]);
      }
      return out;
    },
  };
}

// ── the forms a string can be read in ────────────────────
/** One round of %-decoding: each run of escapes as UTF-8 (as bytes, when it isn't). */
function decodeOnce(s: string): string {
  return s.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    const bytes = Uint8Array.from(run.match(/%[0-9A-Fa-f]{2}/g)!.map((h) => parseInt(h.slice(1), 16)));
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return String.fromCharCode(...bytes); }
  });
}
/** %-escapes decoded until nothing changes (an address escaped twice is still read). */
export function decodeFully(s: string): string { for (let k = 0; k < 8; k++) { const d = decodeOnce(s); if (d === s) return s; s = d; } return s; }
/** Every form a reader might show `s` in, folded: as stored, decoded, "+" as itself and as a space. */
export function formsOf(s: string): string[] {
  const out = new Set<string>();
  for (const b of new Set([s, s.replace(/\+/g, " ")])) for (const x of new Set([b, decodeFully(b)])) out.add(fold(x));
  return [...out];
}

// ── web addresses ────────────────────────────────────────
const URI = /^([A-Za-z][A-Za-z0-9+.-]*:)(?:\/\/([^/?#]*))?([\s\S]*)$/;
function partsOf(s: string): { user: string | null; host: string; rest: string } | null {
  const m = URI.exec(s);
  if (!m) return null;
  const auth = m[2];
  if (auth === undefined) return { user: null, host: "", rest: m[3] };
  const at = auth.lastIndexOf("@"), user = at >= 0 ? auth.slice(0, at) : null, hp = at >= 0 ? auth.slice(at + 1) : auth;
  const pm = /^(\[[^\]]*\]|[^:]*)(:\d*)?$/.exec(hp);
  return { user, host: pm ? pm[1] : hp, rest: m[3] };
}
/** Punycode (RFC 3492) to Unicode; null when it isn't valid. */
function punyDecode(input: string): string | null {
  const base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700;
  let n = 128, i = 0, bias = 72;
  const b = input.lastIndexOf("-"), out: number[] = b > 0 ? Array.from(input.slice(0, b), (c) => c.charCodeAt(0)) : [];
  if (out.some((c) => c >= 0x80)) return null;
  const digit = (c: number) => (c - 48 < 10 ? c - 22 : c - 65 < 26 ? c - 65 : c - 97 < 26 ? c - 97 : base);
  const adapt = (delta: number, points: number, first: boolean) => {
    delta = first ? Math.floor(delta / damp) : delta >> 1; delta += Math.floor(delta / points);
    let k = 0; while (delta > ((base - tMin) * tMax) >> 1) { delta = Math.floor(delta / (base - tMin)); k += base; }
    return k + Math.floor(((base - tMin + 1) * delta) / (delta + skew));
  };
  for (let idx = b >= 0 ? b + 1 : 0; idx < input.length;) {
    const old = i;
    for (let w = 1, k = base; ; k += base) {
      if (idx >= input.length) return null;
      const d = digit(input.charCodeAt(idx++));
      if (d >= base) return null;
      i += d * w;
      const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
      if (d < t) break;
      w *= base - t;
      if (w > 1e9 || i > 0x10ffff * 64) return null;
    }
    bias = adapt(i - old, out.length + 1, old === 0);
    n += Math.floor(i / (out.length + 1)); i %= out.length + 1;
    if (n > 0x10ffff) return null;
    out.splice(i, 0, n); i++;
  }
  return String.fromCodePoint(...out);
}
/** A host name read by the WHATWG URL parser (escapes, fullwidth letters, ideographic dots → its ASCII form), and that
 *  form with its punycode labels decoded, each folded, without a trailing dot. */
export function hostForms(host: string): string[] {
  const out = new Set<string>(), add = (h: string) => { const f = fold(h).replace(/\.+$/, ""); if (f) out.add(f); };
  for (const h0 of new Set([host, decodeFully(host)])) {
    add(h0);
    let ascii: string | null = null;
    try { ascii = new URL(`http://${h0}/`).hostname; } catch { ascii = null; }
    if (ascii) { add(ascii); add(ascii.split(".").map((l) => (l.startsWith("xn--") ? punyDecode(l.slice(4)) ?? l : l)).join(".")); }
  }
  return [...out];
}
/** Whether a string holds any of the terms, in any of its forms. `uri`: it's a web address (see the top). */
export function holds(m: Matcher, s: string, uri = false): boolean {
  if (m.empty) return false;
  if (!uri) return formsOf(s).some((f) => m.test(f));
  // the address as a reader opens it (the WHATWG URL parser: tabs and line breaks taken out, the path normalised), and
  // as it's written
  let u: URL | null = null;
  try { u = new URL(s); } catch { u = null; }
  const p = partsOf(s.trim());
  if (!p && !u) return formsOf(s).some((f) => m.test(f));
  const rests = [p?.rest, u ? `${u.pathname}${u.search}${u.hash}` : undefined].filter((x): x is string => x !== undefined);
  const users = [p?.user, u?.username ? `${u.username}${u.password ? `:${u.password}` : ""}` : undefined].filter((x): x is string => !!x);
  if ([...rests, ...users].some((r) => formsOf(r).some((f) => m.test(f)))) return true;
  // an email address (a term with an "@") is matched in the whole address before the host, never as a host itself
  if (m.emails) { const em = m.emails, auths = [p && p.user !== null ? `${p.user}@${p.host}` : undefined, u && u.username ? `${u.username}@${u.hostname}` : undefined].filter((x): x is string => !!x); if (auths.some((a) => formsOf(a).some((f) => em.test(f)))) return true; }
  // an address with a path or query ("example.com/Ada") is matched in the link's host and what follows it, as written
  // and as parsed
  if (m.urls) { const ur = m.urls, whole = [p ? `${p.host}${p.rest}` : undefined, u ? `${u.host}${u.pathname}${u.search}${u.hash}` : undefined].filter((x): x is string => !!x); if (whole.some((w) => formsOf(w).some((f) => ur.test(f)))) return true; }
  // a whole address: a link with that origin (and, when the term names one, under its path); a host with a port: a
  // link to that host and port. Both read by the URL parser, on both sides.
  if (u && u.hostname) {
    if (m.origins.size) {
      const here = formsOf(`${u.pathname}${u.search}${u.hash}`);
      for (const k of siteKeys(u)) { const paths = m.origins.get(k); if (paths?.some((pth) => here.some((h) => under(h, pth)))) return true; }
    }
    const port = portOf(u);
    if (m.hostports.size && port && hostForms(u.hostname).some((h) => m.hostports.has(`${h}:${port}`))) return true;
  }
  // a host name only as a whole host
  const hosts = [...(u?.hostname ? hostForms(u.hostname) : []), ...(p ? hostForms(p.host) : [])];
  return hosts.some((h) => m.hosts.has(h));
}
