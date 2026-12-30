// Canvas HTML (assignment descriptions) is someone else's markup: untrusted. This takes it apart into tags and text
// and builds a new document from an allowlist, so nothing of the original is ever passed through as-is: no script,
// style, frame, form or event handler survives, every attribute value is re-quoted, every piece of text is re-escaped,
// and links only go to http(s) / mailto. The same pass gives the Markdown copy and the list of Canvas files linked in it.
// Pure (no config, no disk): the server writes the result into From Canvas/ and sends it to the UI, which runs it
// through DOMPurify again before showing it.

type Tok = { t: "text"; v: string } | { t: "open"; name: string; attrs: Record<string, string> } | { t: "close"; name: string };

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", deg: "°", times: "×" };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
  if (e[0] !== "#") return ENT[e.toLowerCase()] ?? m;
  const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
});
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// elements whose contents are dropped with them
const RAW = new Set(["script", "style", "iframe", "object", "embed", "noscript", "template", "svg", "math", "head", "title", "textarea", "select", "xmp", "noembed", "noframes", "applet", "audio", "video", "canvas"]);
const ALLOWED = new Set(["p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "a", "strong", "b", "em", "i", "u", "s", "del", "sub", "sup", "blockquote", "pre", "code",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "img", "span", "div", "dl", "dt", "dd", "small", "mark"]);
const VOID = new Set(["br", "hr", "img"]);
const BLOCK = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "table", "tr", "dl", "dt", "dd", "hr"]);
const WS = /\s/;

function tokens(html: string): Tok[] {
  const out: Tok[] = [], n = html.length;
  const text = (v: string) => { if (v) out.push({ t: "text", v: decode(v) }); };
  let i = 0;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { text(html.slice(i)); break; }
    text(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) { const e = html.indexOf("-->", lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") { const e = html.indexOf(">", lt); i = e < 0 ? n : e + 1; continue; }
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]{0,40})/.exec(html.slice(lt, lt + 48));
    if (!m) { out.push({ t: "text", v: "<" }); i = lt + 1; continue; }
    const name = m[2].toLowerCase(), attrs: Record<string, string> = {};
    let j = lt + m[0].length;
    for (;;) {
      while (j < n && (WS.test(html[j]) || html[j] === "/")) j++;
      if (j >= n) break;
      if (html[j] === ">") { j++; break; }
      let k = j;
      while (k < n && !WS.test(html[k]) && html[k] !== "=" && html[k] !== ">") k++;
      const key = html.slice(j, k).toLowerCase();
      if (k === j) { j++; continue; } // a stray "=": skip it
      j = k;
      while (j < n && WS.test(html[j])) j++;
      let val = "";
      if (html[j] === "=") {
        j++;
        while (j < n && WS.test(html[j])) j++;
        if (html[j] === '"' || html[j] === "'") { const e = html.indexOf(html[j], j + 1); val = html.slice(j + 1, e < 0 ? n : e); j = e < 0 ? n : e + 1; }
        else { let e = j; while (e < n && !WS.test(html[e]) && html[e] !== ">") e++; val = html.slice(j, e); j = e; }
      }
      if (key && !(key in attrs) && Object.keys(attrs).length < 40) attrs[key] = decode(val);
    }
    i = j;
    if (m[1]) { out.push({ t: "close", name }); continue; }
    if (RAW.has(name)) { // skip to its closing tag; nothing inside is kept
      const close = html.slice(i).search(new RegExp(`</${name}\\s*>`, "i"));
      i = close < 0 ? n : i + close;
      continue;
    }
    out.push({ t: "open", name, attrs });
  }
  return out;
}

/** An absolute http(s) or mailto link, or null. Relative links resolve against the Canvas address. */
function link(raw: string | undefined, base: string | undefined, mail = false): string | null {
  const v = (raw ?? "").replace(/[\u0000- \u007f]+/g, "").trim();
  if (!v) return null;
  try {
    const u = base ? new URL(v, base) : new URL(v);
    if (u.protocol === "http:" || u.protocol === "https:") return u.href;
    return mail && u.protocol === "mailto:" ? u.href : null;
  } catch { return null; }
}
const int = (v: string | undefined, max: number) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n <= max ? String(n) : null; };

function attrsFor(name: string, a: Record<string, string>, base?: string): string | null {
  const out: string[] = [];
  const add = (k: string, v: string | null | undefined) => { if (v) out.push(` ${k}="${esc(v)}"`); };
  if (name === "a") {
    const href = link(a.href, base, true);
    if (!href) return null; // a link that goes nowhere allowed is just its words
    add("href", href); out.push(' target="_blank" rel="noopener noreferrer nofollow"');
    add("title", a.title?.slice(0, 300));
  } else if (name === "img") {
    const src = link(a.src, base);
    if (!src || !src.startsWith("https:")) return null; // no picture rather than a broken or insecure one
    add("src", src); add("alt", (a.alt ?? "").slice(0, 300) || " "); add("width", int(a.width, 4000)); add("height", int(a.height, 4000));
    out.push(' loading="lazy" referrerpolicy="no-referrer"');
  } else if (name === "td" || name === "th") { add("colspan", int(a.colspan, 50)); add("rowspan", int(a.rowspan, 200)); }
  else if (name === "ol") add("start", int(a.start, 100000));
  return out.join("");
}

/** The HTML, rebuilt from the allowlist. `base` is the Canvas address (relative links become absolute). */
export function cleanHtml(raw: string, base?: string): string {
  const out: string[] = [], stack: string[] = [];
  let dropped = 0;
  for (const t of tokens(String(raw ?? "").slice(0, 2_000_000))) {
    if (t.t === "text") { out.push(esc(t.v)); continue; }
    if (!ALLOWED.has(t.name)) continue;
    if (t.t === "open") {
      const at = attrsFor(t.name, t.attrs, base);
      if (at === null) { if (t.name === "img" && t.attrs.alt) out.push(esc(`[${t.attrs.alt.slice(0, 200)}]`)); else if (t.name === "a") dropped++; continue; }
      out.push(`<${t.name}${at}>`);
      if (!VOID.has(t.name) && stack.length < 200) stack.push(t.name); else if (!VOID.has(t.name)) out.pop();
    } else {
      if (t.name === "a" && dropped && !stack.includes("a")) { dropped--; continue; } // the close of a link that was left out
      const at = stack.lastIndexOf(t.name);
      if (at < 0 || VOID.has(t.name)) continue;
      while (stack.length > at) out.push(`</${stack.pop()}>`);
    }
  }
  while (stack.length) out.push(`</${stack.pop()}>`);
  return out.join("").trim();
}

/** Plain text → the same kind of safe HTML (the calendar feed's descriptions, and what's typed by hand). */
export const textToHtml = (text: string) => String(text ?? "").replace(/\r\n?/g, "\n").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("\n");

/** A readable Markdown copy of the same content. */
export function toMarkdown(raw: string, base?: string): string {
  let out = "";
  const lists: { ol: boolean; n: number }[] = [];
  const hrefs: (string | null)[] = [];
  let pre = 0, quote = 0, cell = false;
  const block = () => { if (cell) return; out = out.replace(/[ \t]+$/, ""); if (out && !out.endsWith("\n\n")) out += out.endsWith("\n") ? "\n" : "\n\n"; if (quote) out += "> ".repeat(quote); };
  const line = () => { if (cell) { out += " "; return; } out = out.replace(/[ \t]+$/, ""); if (out && !out.endsWith("\n")) out += "\n"; };
  for (const t of tokens(String(raw ?? "").slice(0, 2_000_000))) {
    if (t.t === "text") {
      if (pre) { out += t.v; continue; }
      const v = t.v.replace(/\s+/g, " ");
      if (v === " " && (!out || /\s$/.test(out))) continue;
      out += (/\s$/.test(out) || !out ? v.replace(/^ /, "") : v).replace(/([\\*_`[\]])/g, "\\$1");
      continue;
    }
    if (!ALLOWED.has(t.name)) continue;
    const open = t.t === "open", n = t.name;
    if (/^h[1-6]$/.test(n)) { block(); if (open) out += `${"#".repeat(Math.min(6, +n[1] + 1))} `; continue; }
    switch (n) {
      case "p": case "div": case "dl": case "dt": case "dd": case "caption": block(); break;
      case "br": if (cell) out += " "; else out = `${out.replace(/[ \t]+$/, "")}\n${quote ? "> ".repeat(quote) : ""}`; break;
      case "hr": block(); out += "---"; block(); break;
      case "strong": case "b": out += "**"; break;
      case "em": case "i": out += "*"; break;
      case "s": case "del": out += "~~"; break;
      case "code": if (!pre) out += "`"; break;
      case "pre": block(); if (open) { out += "```\n"; pre++; } else { pre = Math.max(0, pre - 1); out = `${out.replace(/\n+$/, "")}\n\`\`\``; block(); } break;
      case "blockquote": if (open) { quote++; block(); } else { quote = Math.max(0, quote - 1); block(); } break;
      case "ul": case "ol": if (open) { if (!lists.length) block(); lists.push({ ol: n === "ol", n: Number((t as any).attrs?.start) || 1 }); } else { lists.pop(); if (!lists.length) block(); } break;
      case "li": if (open) { line(); const l = lists[lists.length - 1]; out += `${"  ".repeat(Math.max(0, lists.length - 1))}${l?.ol ? `${l.n++}.` : "-"} `; } break;
      case "a":
        if (open) { const h = link(t.attrs.href, base, true); hrefs.push(h); if (h) out += "["; }
        else { const h = hrefs.pop(); if (h) out += `](${h.replace(/[()\s]/g, encodeURIComponent)})`; }
        break;
      case "img": if (open) { const src = link(t.attrs.src, base); out += src ? `![${(t.attrs.alt ?? "").replace(/[[\]]/g, "")}](${src.replace(/[()\s]/g, encodeURIComponent)})` : t.attrs.alt ? `[${t.attrs.alt}]` : ""; } break;
      case "table": block(); break;
      case "tr": if (open) { line(); out += "|"; cell = true; } else { cell = false; out += "\n"; } break;
      case "td": case "th": if (open) out += " "; else out += " |"; break;
      default: break;
    }
  }
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** The Canvas files an assignment's description links to: on the Canvas address itself, as /courses/<id>/files/<id>
 *  (or /files/<id>), in a link's href, its data-api-endpoint or an image's src. */
export type FileLink = { courseId: string | null; fileId: string; label: string; href: string | null };
export function fileLinks(raw: string, origin: string): FileLink[] {
  const out = new Map<string, FileLink>();
  let host = "";
  try { host = new URL(origin).host; } catch { return []; }
  const toks = tokens(String(raw ?? "").slice(0, 2_000_000));
  toks.forEach((t, i) => {
    if (t.t !== "open" || (t.name !== "a" && t.name !== "img")) return;
    for (const v of [t.attrs["data-api-endpoint"], t.attrs.href, t.attrs.src]) {
      if (!v) continue;
      let u: URL;
      try { u = new URL(v.trim(), origin); } catch { continue; }
      if (u.host !== host) continue;
      const m = u.pathname.match(/^\/(?:api\/v1\/)?(?:courses\/(\d+)\/)?files\/(\d+)(?:\/|$)/);
      if (!m) continue;
      const next = toks[i + 1];
      // the link as the instructor wrote it (it can carry a "verifier" that lets the file be fetched when its details can't)
      let href: string | null = null;
      try { const h = new URL((t.attrs.href ?? t.attrs.src ?? "").trim(), origin); if (h.host === host && /\/files\/\d+/.test(h.pathname)) href = h.href; } catch {}
      if (!out.has(m[2])) out.set(m[2], { courseId: m[1] ?? null, fileId: m[2], label: (t.attrs.title || (next?.t === "text" ? next.v : "") || t.attrs.alt || "").trim().slice(0, 200), href });
      break;
    }
  });
  return [...out.values()].slice(0, 60);
}

/** A page that can be opened straight from the folder: the cleaned content, and a policy that runs nothing. */
export function htmlDoc(title: string, facts: [string, string][], body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>body{font:16px/1.55 system-ui,sans-serif;max-width:760px;margin:32px auto;padding:0 20px;color:#1d1f23}h1{font-size:26px;line-height:1.2}dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;padding:12px 14px;background:#f3f1ec;border-radius:8px;font-size:14px}dt{color:#5f646b}dd{margin:0}img{max-width:100%;height:auto}table{border-collapse:collapse}td,th{border:1px solid #cfcbc2;padding:4px 8px}pre{background:#f3f1ec;padding:10px;overflow:auto}</style>
</head><body>
<h1>${esc(title)}</h1>
<dl>${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
${body || "<p><em>No instructions were posted.</em></p>"}
</body></html>
`;
}
