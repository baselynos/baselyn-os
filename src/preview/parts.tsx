// File previews: the viewers behind <FilePreview> (src/preview/index.tsx). Each one fills the pane it is given and
// scrolls inside it. Rules they keep:
//   • text is read through the existing raw routes with a Range header and the read stops at the cap, so a huge file
//     never lands in memory; pictures, video and audio are handed to the browser as URLs and stream
//   • nothing from a file is put into the OS's own DOM as markup: code is coloured by highlight.js (which escapes it)
//     and still passed through DOMPurify; Markdown goes through the OS's sanitising <Markdown>; JSON and CSV are text nodes
//   • an HTML page is shown by the server's preview frame (server/preview.ts): a scriptless frame around
//     <iframe sandbox="allow-scripts"> — never allow-same-origin — holding the page with no origin, no cookie and no way
//     to reach the OS. The <iframe> below loads that frame and nothing else.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import DOMPurify from "dompurify";
import { ChevronRight, Loader2, Music } from "lucide-react";
import { post, type FileRef } from "../lib/api";
import { TABLE_ROWS, looksBinary } from "./kind";
import { fitHeight, heightFollower } from "../lib/chat-extras";

// ── Reading text ─────────────────────────────────────────
export type Loaded = { text: string; read: number; total: number; binary: boolean };

/** The first `max` bytes of a file as text. Stops reading at the cap, whatever the server sends. */
export async function loadText(url: string, max: number): Promise<Loaded> {
  const r = await fetch(url, { headers: { Range: `bytes=0-${Math.max(0, max - 1)}` } });
  if (!r.ok && r.status !== 416) {
    let why = `Couldn't read the file (${r.status})`;
    try { why = (await r.json()).error ?? why; } catch {}
    throw new Error(why);
  }
  const chunks: Uint8Array[] = [];
  let read = 0;
  const reader = r.status === 416 ? null : r.body?.getReader();
  while (reader && read < max) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    const take = value.subarray(0, max - read);
    chunks.push(take);
    read += take.length;
    if (take.length < value.length) break;
  }
  try { await reader?.cancel(); } catch {}
  const buf = new Uint8Array(read);
  let at = 0;
  for (const c of chunks) { buf.set(c, at); at += c.length; }
  const total = Number(r.headers.get("content-range")?.split("/")[1]) || Number(r.headers.get("content-length")) || read;
  const binary = looksBinary(buf);
  let text = binary ? "" : new TextDecoder("utf-8").decode(buf).replace(/^﻿/, "");
  // cut mid-file: drop the torn last line (and any half character with it)
  if (!binary && total > read) { const nl = text.lastIndexOf("\n"); if (nl > 0) text = text.slice(0, nl + 1); }
  return { text, read, total: Math.max(total, read), binary };
}

export const Busy = ({ what }: { what: string }) => <div className="pv-busy"><Loader2 size={15} className="spin" /> {what}</div>;

// ── Text and code ────────────────────────────────────────
/** Text with line numbers; coloured when `lang` is one highlight.ts knows and `colour` is on. Long lines scroll. */
export function CodeView({ text, lang, colour }: { text: string; lang: string | null; colour: boolean }) {
  const body = useMemo(() => text.replace(/\r\n?/g, "\n").replace(/\n$/, ""), [text]);
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    setHtml(null);
    if (!lang || !colour || !body) return;
    let live = true;
    import("./highlight").then((m) => {
      const h = m.colour(body, lang);
      if (live && h !== null) setHtml(DOMPurify.sanitize(h, { ALLOWED_TAGS: ["span"], ALLOWED_ATTR: ["class"] }));
    }).catch(() => {});
    return () => { live = false; };
  }, [body, lang, colour]);
  const gutter = useMemo(() => { let n = 1; for (let i = 0; i < body.length; i++) if (body.charCodeAt(i) === 10) n++; return Array.from({ length: n }, (_, i) => i + 1).join("\n"); }, [body]);
  if (!body) return <div className="pv-busy">This file is empty.</div>;
  return (
    <div className="pv-code">
      <pre className="pv-gutter" aria-hidden>{gutter}</pre>
      {html !== null ? <pre className="pv-src"><code dangerouslySetInnerHTML={{ __html: html }} /></pre> : <pre className="pv-src"><code>{body}</code></pre>}
    </div>
  );
}

// ── JSON ─────────────────────────────────────────────────
const PAGE = 200; // children drawn per object / array until "show more"
const count = (v: object) => (Array.isArray(v) ? `${v.length} item${v.length === 1 ? "" : "s"}` : `${Object.keys(v).length} key${Object.keys(v).length === 1 ? "" : "s"}`);

function JsonNode({ k, v, depth, openTo }: { k: string | number | null; v: unknown; depth: number; openTo: number }) {
  const [open, setOpen] = useState(depth < openTo);
  const [shown, setShown] = useState(PAGE);
  const pad = { paddingLeft: 10 + depth * 16 };
  const key = k === null ? null : <span className="pv-j-key">{typeof k === "number" ? k : JSON.stringify(k)}<span className="pv-j-dim">: </span></span>;
  if (v === null || typeof v !== "object") {
    const s = typeof v === "string" ? JSON.stringify(v.length > 4000 ? `${v.slice(0, 4000)}…` : v) : String(v);
    return <div className="pv-j-row" style={pad}><span className="pv-j-caret" />{key}<span className={`pv-j-${v === null ? "null" : typeof v}`}>{s}</span></div>;
  }
  const arr = Array.isArray(v);
  const entries: [string | number, unknown][] = arr ? (v as unknown[]).map((x, i) => [i, x]) : Object.entries(v as Record<string, unknown>);
  return (
    <>
      <button type="button" className="pv-j-row pv-j-fold" style={pad} onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="pv-j-caret"><ChevronRight size={12} className={`caret ${open ? "open" : ""}`} /></span>
        {key}<span className="pv-j-dim">{arr ? "[" : "{"}</span>{!open && <span className="pv-j-dim"> … {arr ? "]" : "}"}</span>} <span className="pv-j-count">{count(v as object)}</span>
      </button>
      {open && entries.slice(0, shown).map(([ck, cv]) => <JsonNode key={ck} k={ck} v={cv} depth={depth + 1} openTo={openTo} />)}
      {open && entries.length > shown && (
        <button type="button" className="pv-j-row pv-j-more" style={{ ["--pv-depth" as any]: depth + 1 }} onClick={() => setShown(shown + PAGE)}>
          Show {Math.min(PAGE, entries.length - shown)} more ({entries.length - shown} left)
        </button>
      )}
      {open && <div className="pv-j-row" style={pad}><span className="pv-j-caret" /><span className="pv-j-dim">{arr ? "]" : "}"}</span></div>}
    </>
  );
}

/** A collapsible tree: objects and arrays fold and show their counts, primitives are coloured by type. */
export function JsonTree({ value }: { value: unknown }) {
  const [mode, setMode] = useState({ openTo: 2, n: 0 });
  const folds = value !== null && typeof value === "object";
  return (
    <div className="pv-json">
      {folds && (
        <div className="pv-j-tools">
          <button type="button" className="btn ghost sm" onClick={() => setMode({ openTo: 64, n: mode.n + 1 })}>Expand all</button>
          <button type="button" className="btn ghost sm" onClick={() => setMode({ openTo: 1, n: mode.n + 1 })}>Collapse all</button>
        </div>
      )}
      <div className="pv-j-tree mono" key={mode.n}><JsonNode k={null} v={value} depth={0} openTo={mode.openTo} /></div>
    </div>
  );
}

// ── CSV as a plain table (when the sheet viewer can't take it) ──
export function parseCsv(text: string, maxRows: number): { rows: string[][]; more: boolean } {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false, i = 0;
  const first = text.slice(0, text.indexOf("\n") === -1 ? text.length : text.indexOf("\n"));
  const sep = (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? "\t" : (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ";" : ",";
  for (; i < text.length && rows.length < maxRows; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; }
    else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (rows.length < maxRows && (cell || row.length)) { row.push(cell); rows.push(row); }
  return { rows, more: i < text.length };
}
export function TableView({ text }: { text: string }) {
  const { rows, more } = useMemo(() => parseCsv(text, TABLE_ROWS + 1), [text]);
  if (!rows.length) return <div className="pv-busy">This file is empty.</div>;
  const [head, ...body] = rows;
  const cols = Math.min(rows.reduce((n, r) => Math.max(n, r.length), 0), 60);
  const cells = (r: string[]) => Array.from({ length: cols }, (_, i) => r[i] ?? "");
  return (
    <div className="pv-tablewrap">
      <table className="pv-table">
        <thead><tr><th className="pv-rown" />{cells(head).map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
        <tbody>{body.slice(0, TABLE_ROWS - 1).map((r, i) => <tr key={i}><td className="pv-rown">{i + 2}</td>{cells(r).map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
      {(more || body.length > TABLE_ROWS - 1) && <div className="pv-tablemore mono">The first {TABLE_ROWS} rows. Download the file for the rest.</div>}
    </div>
  );
}

// ── Pictures, video, audio ───────────────────────────────
/** Fit to the pane; click for actual size (the pane scrolls), click again to fit. A checkerboard shows through transparency. */
export function ImageView({ src, alt, onSize, onError }: { src: string; alt: string; onSize: (w: number, h: number) => void; onError: () => void }) {
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    if (!zoom) return;
    // Esc leaves actual size first; whatever else listens for Esc (close) doesn't hear this one
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); e.preventDefault(); setZoom(false); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [zoom]);
  return (
    <div className={`pv-image ${zoom ? "zoom" : ""}`} onClick={() => setZoom(!zoom)} title={zoom ? "Click to fit the picture to the pane" : "Click for actual size"}>
      <img src={src} alt={alt} draggable={false} onLoad={(e) => onSize(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} onError={onError} />
    </div>
  );
}
export function MediaView({ kind, src, onError }: { kind: "video" | "audio"; src: string; onError: () => void }) {
  return kind === "video"
    ? <div className="pv-media"><video src={src} controls playsInline preload="metadata" onError={onError} /></div>
    : <div className="pv-media audio"><Music size={44} strokeWidth={1.4} /><audio src={src} controls preload="metadata" onError={onError} /></div>;
}

// ── An HTML page, rendered ───────────────────────────────
/** Asks the server for a preview ticket (a cookie route) and shows its frame. `nonce` reloads the page. */
export function HtmlFrame({ source, name, nonce }: { source: FileRef; name: string; nonce: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const body = source.kind === "files" ? { ws: source.ws, path: source.path } : source.kind === "library" ? { library: source.path } : { doc: source.abs, ...(source.from ? { from: source.from } : {}) };
  const key = JSON.stringify(body);
  useEffect(() => {
    let live = true;
    setUrl(null); setErr(null);
    const mint = () => post<{ url: string }>("/os/api/preview/html", JSON.parse(key));
    mint().then((r) => {
      if (!live) return;
      if (!/^\/os\/preview\/[A-Za-z0-9_-]+\/[^?#]+\?frame=1$/.test(r.url)) return setErr("The server sent an address this preview doesn't open.");
      setUrl(r.url);
    }, (e) => { if (live) setErr(e.message); });
    // a ticket lapses after 10 idle minutes: asking again keeps the same one alive while the page is on screen
    const keep = setInterval(() => { mint().catch(() => {}); }, 4 * 60_000);
    return () => { live = false; clearInterval(keep); };
  }, [key, nonce]);
  if (err) return <div className="pv-pad"><div className="banner alert">{err}</div></div>;
  if (!url) return <Busy what="Opening the page…" />;
  // No sandbox attribute here on purpose: this loads the server's scriptless frame, and that frame holds the page in
  // <iframe sandbox="allow-scripts">. Sandboxing this one too would make the frame origin-less, and the page's own
  // frame-ancestors check would then refuse to load inside it. Every response on that route is CSP-sandboxed anyway.
  return <iframe className="pv-frame" key={`${url}:${nonce}`} src={url} title={name} referrerPolicy="no-referrer" allow="" />;
}

/** The same frame for a page a Crew chat shows live (src/views/chat-extras.tsx): a fit ticket (server/preview.ts), whose
 *  page also reports its height. `onHeight` gets that number only from the page inside this frame (its exact window,
 *  with the sandbox's opaque origin), only as a number, clamped to `floor`…`cap`, at most once an animation frame, and
 *  only while the page behaves: one that keeps changing (a height that depends on the frame's own height bounces) stops
 *  being followed and keeps the tallest height it reported (heightFollower, src/lib/chat-extras.ts). Nothing is ever
 *  sent the other way. `onFail` gets the reason when no ticket can be had (the chat shows the file's card instead). */
export function FitFrame({ source, name, height, floor, cap, onHeight, onFail }: { source: Extract<FileRef, { kind: "doc" }>; name: string; height: number; floor: number; cap: number; onHeight: (h: number) => void; onFail: (why: string) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const said = useRef({ onHeight, onFail, floor, cap });
  said.current = { onHeight, onFail, floor, cap };
  const key = JSON.stringify({ doc: source.abs, ...(source.from ? { from: source.from } : {}), fit: true });
  useEffect(() => {
    let live = true;
    setUrl(null);
    const mint = () => post<{ url: string }>("/os/api/preview/html", JSON.parse(key));
    mint().then((r) => {
      if (!live) return;
      if (!/^\/os\/preview\/[A-Za-z0-9_-]+\/[^?#]+\?frame=1$/.test(r.url)) return said.current.onFail("");
      setUrl(r.url);
    }, (e) => { if (live) said.current.onFail(String(e?.message ?? "")); });
    // a ticket lapses after 10 idle minutes: asking again keeps the same one alive while the page is on screen
    const keep = setInterval(() => { mint().catch(() => {}); }, 4 * 60_000);
    return () => { live = false; clearInterval(keep); };
  }, [key]);
  useEffect(() => {
    if (!url) return;
    const follow = heightFollower();
    let queued: number | null = null, raf = 0;
    const apply = () => { raf = 0; if (queued !== null) { const h = queued; queued = null; said.current.onHeight(h); } };
    const on = (e: MessageEvent) => {
      const page = frame.current?.contentWindow?.frames?.[0]; // the sandboxed page inside the scriptless frame
      if (!page || e.source !== page || e.origin !== "null") return;
      const m = e.data;
      if (!m || typeof m !== "object" || m.bwosFit !== 1 || typeof m.height !== "number" || !Number.isFinite(m.height)) return;
      const h = follow.offer(fitHeight(m.height, said.current.floor, said.current.cap));
      if (h === null) return;
      queued = h;
      raf ||= requestAnimationFrame(apply);
    };
    window.addEventListener("message", on);
    return () => { window.removeEventListener("message", on); if (raf) cancelAnimationFrame(raf); };
  }, [url]);
  if (!url) return <Busy what="Opening the page…" />;
  // (no sandbox attribute here, as in HtmlFrame above: this loads the server's scriptless frame, which sandboxes the page)
  return <iframe ref={frame} className="pv-frame" src={url} title={name} referrerPolicy="no-referrer" allow="" style={{ height }} />;
}

// ── The card for anything else ───────────────────────────
export function InfoCard({ icon, name, rows, note, children }: { icon: ReactNode; name: string; rows: [string, ReactNode][]; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="pv-cardwrap">
      <div className="pv-card">
        <div className="pv-card-icon">{icon}</div>
        <div className="pv-card-name">{name}</div>
        {note && <div className="pv-card-note">{note}</div>}
        <dl className="pv-kv">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {children && <div className="pv-card-acts">{children}</div>}
      </div>
    </div>
  );
}
