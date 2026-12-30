// Editor handoff links: /os/share/<token>. No login — the token is the key — but each link only ever reaches one
// project's script, its open notes and the files the owner ticked. Nothing else on the NAS is addressable through it:
// downloads are by asset id from the link's own list, never by path. Links expire and can be revoked.
// Served as plain server-rendered HTML (no app bundle, no script), so an editor's browser gets nothing else.
import type { IncomingMessage, ServerResponse } from "node:http";
import * as content from "./content.ts";
import { thumbAbs } from "./library.ts";
import { writeZip, zipLength, type ZipEntry } from "./zip.ts";
import { excerpt } from "../src/lib/script-text.ts";
import { BRAND, OWNER, PRODUCT } from "./instance.ts";

type SendFile = (req: IncomingMessage, res: ServerResponse, abs: string, cache?: string, sandbox?: boolean, extra?: Record<string, string>) => void;

const HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
};
const PAGE_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const mb = (n: number | null) => (n == null ? "" : n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

function page(res: ServerResponse, code: number, title: string, body: string) {
  res.writeHead(code, { ...HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": PAGE_CSP });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`);
}

function gone(res: ServerResponse, state: "expired" | "revoked" | "missing") {
  const msg = state === "missing" ? "This link doesn't exist." : state === "expired" ? "This link has expired." : "This link was turned off.";
  page(res, state === "missing" ? 404 : 410, `${BRAND} — link unavailable`, `<div class="wrap narrow"><div class="kicker">${esc(BRAND.toUpperCase())} // EDIT HANDOFF</div><h1>${msg}</h1><p class="muted">Ask ${esc(OWNER)} for a new one.</p></div>`);
}

/** Handles every /os/share/* request. Returns false if the path isn't a share path. */
export async function handleShare(req: IncomingMessage, res: ServerResponse, url: URL, sendFile: SendFile) {
  const m = url.pathname.match(/^\/os\/share\/([A-Za-z0-9_-]+)(?:\/(file|thumb)\/([a-z0-9]+)|\/(zip))?\/?$/);
  if (!m) return false;
  const found = content.shareByToken(m[1]);
  if (!found) { gone(res, "missing"); return true; }
  if (found.state !== "ok") { gone(res, found.state); return true; }
  const s = found.share;
  const token = m[1];

  if (m[2] === "file" || m[2] === "thumb") {
    let f: ReturnType<typeof content.shareAsset>;
    try { f = content.shareAsset(s, m[3]); } catch { res.writeHead(404, HEADERS); res.end("not found"); return true; }
    if (m[2] === "thumb") {
      const t = await thumbAbs(f.abs, 480).catch(() => null);
      if (!t) {
        // no frame to show (unreadable video, odd codec): a plain tile with the file type, never a broken image
        const ext = esc((f.asset.name.split(".").pop() ?? "").toUpperCase().slice(0, 4));
        res.writeHead(200, { ...HEADERS, "content-type": "image/svg+xml" });
        res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100" viewBox="0 0 160 100"><rect width="160" height="100" fill="#20252a"/><text x="80" y="58" text-anchor="middle" font-family="Menlo,monospace" font-size="18" fill="#8a8f94">${ext}</text></svg>`);
        return true;
      }
      sendFile(req, res, t, "no-store", false, HEADERS);
      return true;
    }
    if (!req.headers.range || /^bytes=0-/.test(req.headers.range)) content.touchShare(s, f.asset.name);
    sendFile(req, res, f.abs, "no-store", true, { ...HEADERS, "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.asset.name)}` });
    return true;
  }

  const b = content.shareBundle(s);
  if (m[4] === "zip") {
    const entries: ZipEntry[] = [];
    const notesMd = notesMarkdown(b);
    if (b.text) entries.push({ name: "script.md", data: Buffer.from(b.text, "utf8") });
    entries.push({ name: "edit-notes.md", data: Buffer.from(notesMd, "utf8") });
    const used = new Set<string>();
    for (const a of b.files) {
      let f: Awaited<ReturnType<typeof content.assetForZip>>;
      try { content.shareAsset(s, a.id); f = await content.assetForZip(a.id); } catch { continue; } // missing on disk: listed on the page, skipped here
      let name = `media/${zipPath(a, b.folder)}`;
      for (let n = 1; used.has(name); n++) name = name.replace(/(\.[^./]*)?$/, `-${n}$1`);
      used.add(name);
      entries.push({ name, abs: f.abs, size: f.size, crc: f.crc });
    }
    const file = `${b.project.code}-handoff-${new Date().toISOString().slice(0, 10)}.zip`;
    res.writeHead(200, {
      ...HEADERS, "content-type": "application/zip", "content-length": zipLength(entries),
      "content-disposition": `attachment; filename="${file}"`,
    });
    content.touchShare(s, `the ZIP (${entries.length} files)`);
    try { await writeZip(res, entries); res.end(); } catch (e) { console.error("share zip:", e); res.destroy(); }
    return true;
  }

  content.touchShare(s, "page");
  page(res, 200, `${b.project.code} ${b.project.title} — edit handoff`, render(b, s, token));
  return true;
}

type Bundle = ReturnType<typeof content.shareBundle>;
type Note = Bundle["notes"][number];

const zipPath = (a: { rootId: string; rel: string; name: string }, folder: string | null) =>
  a.rootId === "library" ? `Library/${a.name}` : folder && a.rel.startsWith(folder + "/") ? a.rel.slice(folder.length + 1) : a.name;

function notesMarkdown(b: Bundle) {
  const lines = [`# ${b.project.code} — ${b.project.title}: edit notes`, "", `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC from ${PRODUCT}.`, ""];
  if (!b.notes.length) lines.push("_No notes on the script._", "");
  b.notes.forEach((n, i) => {
    lines.push(`## ${i + 1}. ${n.state === "orphaned" ? "(passage no longer in the script)" : ""}`.trimEnd(), "", `> ${n.quote.replace(/\n+/g, " ")}`, "", n.body || "_(no note — see files)_", "");
    if (n.assets.length) { lines.push("Files:"); for (const a of n.assets) lines.push(`- media/${zipPath(a, b.folder)}`); lines.push(""); }
  });
  const onNotes = new Set(b.notes.flatMap((n) => n.assets.map((a) => a.id)));
  const loose = b.files.filter((a) => !onNotes.has(a.id));
  if (loose.length) { lines.push("## Other files", ""); for (const a of loose) lines.push(`- media/${zipPath(a, b.folder)}`); lines.push(""); }
  return lines.join("\n");
}

// The script as written (whitespace kept), with each noted passage marked and numbered to match the notes list.
function scriptHtml(text: string, notes: (Note & { n: number })[]) {
  const placed = notes.filter((n) => n.state !== "orphaned" && n.end > n.start && n.end <= text.length);
  const cuts = new Set<number>([0, text.length]);
  for (const n of placed) { cuts.add(n.start); cuts.add(n.end); }
  const points = [...cuts].sort((a, b) => a - b);
  let out = "";
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const seg = esc(text.slice(a, b));
    const covering = placed.filter((n) => n.start <= a && n.end >= b);
    if (!covering.length) { out += seg; continue; }
    const first = covering.find((n) => n.start === a);
    out += `<mark${first ? ` id="p${first.n}"` : ""}>${seg}</mark>`;
    for (const n of covering.filter((n) => n.end === b)) out += `<sup><a href="#n${n.n}">${n.n}</a></sup>`;
  }
  return out;
}

function fileRow(a: Bundle["files"][number], token: string, folder: string | null) {
  const href = `/os/share/${token}/file/${a.id}`;
  const thumb = a.kind === "image" || a.kind === "video" ? `<img src="/os/share/${token}/thumb/${a.id}" alt="" loading="lazy">` : `<span class="ext">${esc((a.name.split(".").pop() ?? "").toUpperCase().slice(0, 4))}</span>`;
  return `<li class="file${a.missing ? " missing" : ""}">${thumb}<div><div class="fname">${esc(a.name)}</div><div class="fmeta">${esc(zipPath(a, folder))}${a.size ? ` · ${mb(a.size)}` : ""}${a.missing ? " · <b>not on disk right now</b>" : ""}</div></div>${a.missing ? "" : `<a class="btn" href="${href}">Download</a>`}</li>`;
}

function render(b: Bundle, s: content.Share, token: string) {
  const notes = b.notes.map((n, i) => ({ ...n, n: i + 1 }));
  const total = b.files.reduce((t, a) => t + (a.size ?? 0), 0);
  const noteItems = notes.map((n) => `
    <li id="n${n.n}"><div class="nhead"><span class="num">${n.n}</span>${n.state === "orphaned" ? `<span class="warn">passage no longer in the script</span>` : `<a href="#p${n.n}">“${esc(excerpt(n.quote, 120))}”</a>`}</div>
      ${n.body ? `<p>${esc(n.body).replace(/\n/g, "<br>")}</p>` : ""}
      ${n.assets.length ? `<ul class="files">${n.assets.map((a) => fileRow(a, token, b.folder)).join("")}</ul>` : ""}
    </li>`).join("");
  return `
  <div class="wrap">
    <div class="kicker">${esc(BRAND.toUpperCase())} // EDIT HANDOFF <span class="pill">Read-only</span> <span class="muted">Link expires ${day(s.expiresAt)}</span></div>
    <h1><span class="code">${esc(b.project.code)}</span> ${esc(b.project.title)}</h1>
    ${s.note ? `<p class="lead">${esc(s.note).replace(/\n/g, "<br>")}</p>` : ""}
    <section class="dl">
      <div class="dlhead"><div><b>${b.files.length} file${b.files.length === 1 ? "" : "s"}</b> <span class="muted">${mb(total)}</span></div>
      ${b.files.length || b.text ? `<a class="btn primary" href="/os/share/${token}/zip">Download all (ZIP)</a>` : ""}</div>
      ${b.files.length ? `<ul class="files">${b.files.map((a) => fileRow(a, token, b.folder)).join("")}</ul>` : `<p class="muted">No files in this handoff.</p>`}
      <p class="muted small">The ZIP has the script, <code>edit-notes.md</code> (every note with the passage it belongs to), and the files in their project folders.</p>
    </section>
    <div class="grid">
      <article><div class="sec">Script</div>${b.text ? `<div class="script">${scriptHtml(b.text, notes)}</div>` : `<p class="muted">No script yet.</p>`}</article>
      <aside><div class="sec">Notes ${notes.length ? `· ${notes.length}` : ""}</div>${notes.length ? `<ol class="notes">${noteItems}</ol>` : `<p class="muted">${s.includeComments ? "No notes on the script." : "Notes aren't included in this link."}</p>`}</aside>
    </div>
  </div>`;
}

const CSS = `
:root{--bg:#15181c;--bg2:#1a1e22;--bg3:#20252a;--line:#2c3237;--text:#e8e4da;--text2:#b9bdc2;--text3:#8a8f94;--signal:#feb019;--alert:#e2675a;color-scheme:dark}
@media (prefers-color-scheme:light){:root{--bg:#f6f3ec;--bg2:#efebe2;--bg3:#e6e1d5;--line:#d8d2c4;--text:#15181c;--text2:#3a4046;--text3:#5b6167;--signal:#b57800;--alert:#b3321f;color-scheme:light}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--signal)}.wrap{max-width:1200px;margin:0 auto;padding:28px 16px 64px}.narrow{max-width:560px;padding-top:80px}
.kicker{font:600 11px/1.6 ui-monospace,Menlo,monospace;letter-spacing:1.6px;color:var(--text3);display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.pill{border:1px solid var(--line);padding:1px 6px;color:var(--text2)}h1{font:800 clamp(26px,5vw,40px)/1.05 system-ui,sans-serif;letter-spacing:.3px;margin:10px 0 12px;text-transform:uppercase}
.code{color:var(--signal);font-family:ui-monospace,Menlo,monospace;font-size:.6em;vertical-align:middle;margin-right:6px}.lead{color:var(--text2);max-width:70ch}
.muted{color:var(--text3)}.small{font-size:12.5px}.sec{font:600 11px/1 ui-monospace,Menlo,monospace;letter-spacing:1.6px;text-transform:uppercase;color:var(--text3);border-bottom:1px solid var(--line);padding-bottom:8px;margin:0 0 14px}
.dl{background:var(--bg2);border:1px solid var(--line);padding:14px 16px;margin:18px 0 28px}.dlhead{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px}
.btn{display:inline-block;border:1px solid var(--line);background:var(--bg3);color:var(--text);text-decoration:none;font:600 13px/1 system-ui,sans-serif;padding:8px 12px;white-space:nowrap}
.btn.primary{background:var(--signal);border-color:var(--signal);color:#15181c}
.files{list-style:none;margin:0;padding:0;display:grid;gap:6px}.file{display:grid;grid-template-columns:64px minmax(0,1fr) auto;gap:12px;align-items:center;padding:6px;border:1px solid var(--line);background:var(--bg)}
.file img,.file .ext{width:64px;height:40px;object-fit:cover;display:grid;place-items:center;background:var(--bg3);font:600 11px ui-monospace,Menlo,monospace;color:var(--text3)}
.file.missing{opacity:.6}.fname{font-weight:600;overflow-wrap:anywhere}.fmeta{font:12px/1.4 ui-monospace,Menlo,monospace;color:var(--text3);overflow-wrap:anywhere}
.grid{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);gap:28px}@media (max-width:860px){.grid{grid-template-columns:1fr}}
.script{white-space:pre-wrap;overflow-wrap:anywhere;font-size:16px;line-height:1.7}
mark{background:rgba(254,176,25,.22);color:inherit;border-bottom:2px solid var(--signal);padding:1px 0}sup a{font:700 11px ui-monospace,Menlo,monospace;text-decoration:none;padding:0 2px}
.notes{list-style:none;padding:0;margin:0;display:grid;gap:12px}.notes>li{background:var(--bg2);border:1px solid var(--line);padding:12px 14px;scroll-margin-top:16px}
.notes>li:target{border-color:var(--signal)}.nhead{display:flex;gap:8px;align-items:baseline}.num{font:700 12px ui-monospace,Menlo,monospace;color:#15181c;background:var(--signal);padding:1px 6px}
.nhead a{color:var(--text2);text-decoration:none;font-style:italic}.warn{color:var(--alert);font:600 12px ui-monospace,Menlo,monospace}.notes p{margin:8px 0}
mark:target{outline:2px solid var(--signal)}code{font:12.5px ui-monospace,Menlo,monospace}
`;
