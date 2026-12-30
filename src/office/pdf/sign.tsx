// Signing in the PDF editor: the Sign panel (draw, type or upload a signature or initials; saved ones are listed and
// reused on any PDF) and the "Sign digitally" dialog (the certificate, the visible block, the honest small print).
// Rules it keeps:
//  - A signature is a transparent PNG made here, in the browser: drawn with the same pressure-sensitive strokes as the
//    pen, typed in a script face this device already has (nothing is downloaded), or an upload with its paper knocked out.
//  - Saved signatures live on the server (signapi.ts) so they're on every device. In demo mode, or on an install without
//    those routes, nothing is saved or fetched and a signature can still be drawn and placed.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Eraser, Keyboard, Loader2, PenLine, ShieldCheck, Signature, Trash2, Upload } from "lucide-react";
import { isDemo } from "../../lib/demo-mode";
import { OWNER } from "../../lib/instance"; // whose OS this is: the name a typed signature, a printed name and a new certificate start from
import { inkPath, penInput, penStart, type PenState } from "./pen.ts";
import type { Pt } from "./model.ts";
import { Unavailable, needsCert, sigApi, type Cert, type SigItem, type SigKind } from "./signapi.ts";
import { CAC_NOTE, CacChoice, CacPicker, CacStatus, PHONE_NOTE, cancelCac, useCacCards } from "./cac.tsx"; // a third way: the CAC on the owner's Mac
import { FINAL, cardKey, certOf, type CacJob, type CacOffer } from "./cacapi.ts";
import { IconButton, Seg } from "../../components/ui";
import { Dialog, confirmBox } from "../../components/Dialog";
import { PanelHead } from "../panel";

export type Picture = { blob: Blob; w: number; h: number };
const INKS = ["#111111", "#1a3fb0"];
const FACES = ['"Snell Roundhand", "Apple Chancery", "Segoe Script", cursive', '"Apple Chancery", "Lucida Handwriting", "Segoe Script", cursive', '"Segoe Script", "Bradley Hand", "Brush Script MT", cursive', '"Brush Script MT", "Savoye LET", "Lucida Handwriting", cursive'];
const MAX_BYTES = 1_000_000;

const toBlob = (c: HTMLCanvasElement) => new Promise<Blob | null>((ok) => c.toBlob(ok, "image/png"));
/** A canvas as a PNG no bigger than the server takes (scaled down until it fits). */
async function png(c: HTMLCanvasElement): Promise<Picture | null> {
  for (let k = 0; k < 6; k++) {
    const blob = await toBlob(c);
    if (!blob) return null;
    if (blob.size <= MAX_BYTES) return { blob, w: c.width, h: c.height };
    const s = document.createElement("canvas");
    s.width = Math.max(1, Math.round(c.width * 0.7)); s.height = Math.max(1, Math.round(c.height * 0.7));
    s.getContext("2d")!.drawImage(c, 0, 0, s.width, s.height);
    c = s;
  }
  return null;
}
/** Trim a canvas to what's actually drawn on it (anything not transparent), with a little room around. */
function trimmed(c: HTMLCanvasElement, pad = 6): HTMLCanvasElement | null {
  const ctx = c.getContext("2d")!, d = ctx.getImageData(0, 0, c.width, c.height).data;
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 16) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  const out = document.createElement("canvas");
  out.width = x1 - x0 + 1 + pad * 2; out.height = y1 - y0 + 1 + pad * 2;
  out.getContext("2d")!.drawImage(c, x0, y0, x1 - x0 + 1, y1 - y0 + 1, pad, pad, x1 - x0 + 1, y1 - y0 + 1);
  return out;
}

// ── Draw ─────────────────────────────────────────────────
type Stroke = { points: Pt[]; real: boolean };
function DrawPad({ ink, onChange }: { ink: string; onChange: (make: (() => Promise<Picture | null>) | null) => void }) {
  const [strokes, setStrokes] = useState<Stroke[]>([]), [now, setNow] = useState<Stroke | null>(null);
  const ref = useRef<SVGSVGElement>(null), pen = useRef<PenState>(penStart(true));
  const size = 3.4, path = (s: Stroke, done = true) => inkPath({ points: s.points, real: s.real, tool: "pen", size }, false, done);
  useEffect(() => {
    onChange(strokes.length ? async () => {
      const k = 3, box = ref.current!.getBoundingClientRect(), c = document.createElement("canvas");
      c.width = Math.round(box.width * k); c.height = Math.round(box.height * k);
      const ctx = c.getContext("2d")!;
      ctx.scale(k, k); ctx.fillStyle = ink;
      for (const s of strokes) ctx.fill(new Path2D(path(s)));
      const t = trimmed(c, 8);
      return t ? png(t) : null;
    } : null);
  }, [strokes, ink]);
  const on = (type: "down" | "move" | "up" | "cancel") => (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), n = e.nativeEvent;
    if (type === "down") { try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* gone */ } }
    const many = type === "move" && typeof n.getCoalescedEvents === "function" ? n.getCoalescedEvents() : [];
    for (const ev of many.length ? many : [n]) {
      // in the pad a finger always signs unless a pen is writing right now (its palm is ignored)
      const step = penInput({ ...pen.current, fingerDraw: true }, { type, pointerType: ev.pointerType || "mouse", pointerId: ev.pointerId, pressure: ev.pressure, x: ev.clientX - r.left, y: ev.clientY - r.top, buttons: ev.buttons, button: type === "move" ? undefined : ev.button, tiltX: ev.tiltX, tiltY: ev.tiltY }, "pen");
      pen.current = step.state;
      const a = step.action;
      if (a.kind === "draw") { if (a.done) { setNow(null); setStrokes((s) => [...s, { points: a.points, real: a.real }]); } else setNow({ points: a.points, real: a.real }); }
      else if (a.kind === "abort") setNow(null);
      else if (a.kind === "erase" && a.done) setStrokes((s) => s.slice(0, -1)); // the pen's eraser end takes back the last stroke
    }
  };
  return (
    <div className="pdf-pad">
      <svg ref={ref} onPointerDown={on("down")} onPointerMove={on("move")} onPointerUp={on("up")} onPointerCancel={on("cancel")} onContextMenu={(e) => e.preventDefault()} role="img" aria-label="Draw your signature here">
        <line x1="6%" x2="94%" y1="76%" y2="76%" className="pdf-pad-rule" />
        {strokes.map((s, i) => <path key={i} d={path(s)} fill={ink} />)}
        {now && <path d={path(now, false)} fill={ink} />}
      </svg>
      {!strokes.length && !now && <span className="pdf-pad-hint">Sign here with a pen, a finger or the mouse</span>}
      <div className="pdf-pad-acts">
        <button className="btn sm ghost" disabled={!strokes.length} onClick={() => setStrokes((s) => s.slice(0, -1))}>Undo stroke</button>
        <button className="btn sm ghost" disabled={!strokes.length} onClick={() => setStrokes([])}><Eraser size={12} /> Clear</button>
      </div>
    </div>
  );
}

// ── Type ─────────────────────────────────────────────────
function TypePad({ ink, initial, onChange }: { ink: string; initial: string; onChange: (make: (() => Promise<Picture | null>) | null) => void }) {
  const [text, setText] = useState(initial), [face, setFace] = useState(0);
  useEffect(() => {
    const t = text.trim();
    onChange(t ? async () => {
      const px = 120, c = document.createElement("canvas"), ctx = c.getContext("2d")!;
      ctx.font = `${px}px ${FACES[face]}`;
      c.width = Math.ceil(ctx.measureText(t).width + px * 1.2); c.height = Math.ceil(px * 2.2);
      const g = c.getContext("2d")!;
      g.font = `${px}px ${FACES[face]}`; g.fillStyle = ink; g.textBaseline = "alphabetic";
      g.fillText(t, px * 0.5, px * 1.4);
      const out = trimmed(c, 10);
      return out ? png(out) : null;
    } : null);
  }, [text, face, ink]);
  return (
    <div className="pdf-type">
      <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Type your name" aria-label="Your name" maxLength={60} autoFocus />
      <div className="pdf-faces">
        {FACES.map((f, i) => <button key={i} className={`pdf-face${face === i ? " on" : ""}`} style={{ "--face": f, "--ink": ink } as CSSProperties} onClick={() => setFace(i)} aria-pressed={face === i}>{text.trim() || "Your name"}</button>)}
      </div>
      <p className="dim pdf-note">These are script faces already on this device, so they can look different on another one. The signature is saved as a picture, which looks the same everywhere.</p>
    </div>
  );
}

// ── Upload ───────────────────────────────────────────────
function UploadPad({ onChange }: { onChange: (make: (() => Promise<Picture | null>) | null) => void }) {
  const [src, setSrc] = useState<HTMLCanvasElement | null>(null), [cut, setCut] = useState(205), [err, setErr] = useState("");
  const view = useRef<HTMLCanvasElement>(null);
  const knock = (from: HTMLCanvasElement) => { // paper (near white) → transparent, with a soft edge so the ink isn't jagged
    const c = document.createElement("canvas"); c.width = from.width; c.height = from.height;
    const ctx = c.getContext("2d")!; ctx.drawImage(from, 0, 0);
    const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data, soft = 36;
    for (let i = 0; i < d.length; i += 4) {
      const light = Math.min(d[i], d[i + 1], d[i + 2]);
      if (light >= cut) d[i + 3] = 0; else if (light > cut - soft) d[i + 3] = Math.round(d[i + 3] * ((cut - light) / soft));
    }
    ctx.putImageData(img, 0, 0);
    return c;
  };
  useEffect(() => {
    if (!src) { onChange(null); return; }
    const out = trimmed(knock(src), 6), v = view.current;
    if (v && out) { v.width = out.width; v.height = out.height; v.getContext("2d")!.drawImage(out, 0, 0); }
    else if (v) { v.width = v.height = 1; }
    onChange(out ? () => png(out) : null);
  }, [src, cut]);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setErr("");
    try {
      const bmp = await createImageBitmap(f), k = Math.min(1, 1400 / Math.max(bmp.width, bmp.height)), c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
      const ctx = c.getContext("2d")!; ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
      setSrc(c);
    } catch { setErr("That picture couldn't be read. Try a PNG or a JPEG."); }
  };
  return (
    <div className="pdf-upload">
      <label className="btn sm"><Upload size={12} /> Choose a picture of your signature<input type="file" accept="image/*" hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} /></label>
      {err && <p className="pdf-note pdf-err" role="alert">{err}</p>}
      {src && (
        <>
          <div className="pdf-upload-view"><canvas ref={view} /></div>
          <label className="pdf-slider"><span className="label">Remove the paper</span><input type="range" min={90} max={254} value={cut} onChange={(e) => setCut(+e.target.value)} /><span className="mono dim">{Math.round(((cut - 90) / 164) * 100)}%</span></label>
          <p className="dim pdf-note">Slide left if the paper still shows, right if the ink is fading.</p>
        </>
      )}
    </div>
  );
}

// ── The panel ────────────────────────────────────────────
export type SignOptions = { kind: SigKind; date: boolean; name: string };
export function SignPanel({ target, printedName, onPlace, onClose }: { target: boolean; printedName: string; onPlace: (pic: Picture, o: SignOptions) => void; onClose: () => void }) {
  const demo = isDemo();
  const [items, setItems] = useState<SigItem[] | null>(null), [avail, setAvail] = useState<"wait" | "yes" | "no">(demo ? "no" : "wait");
  const [urls, setUrls] = useState<Record<string, string>>({}), made = useRef<string[]>([]);
  const [making, setMaking] = useState<null | "draw" | "type" | "upload">(null), [kind, setKind] = useState<SigKind>("signature"), [label, setLabel] = useState("");
  const [ink, setInk] = useState(INKS[0]), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const [withDate, setWithDate] = useState(false), [withName, setWithName] = useState(false), [name, setName] = useState(printedName || OWNER);
  const make = useRef<(() => Promise<Picture | null>) | null>(null), [ready, setReady] = useState(false);
  const opts = (k: SigKind): SignOptions => ({ kind: k, date: withDate, name: withName ? name.trim() : "" });

  const load = async () => {
    try { const list = await sigApi.list(); setItems(list); setAvail("yes"); if (!list.length) setMaking((m) => m ?? "draw"); }
    catch (e) { if (e instanceof Unavailable) { setAvail("no"); setMaking((m) => m ?? "draw"); } else { setAvail("yes"); setItems([]); setErr(String((e as Error).message)); } }
  };
  useEffect(() => { if (demo) setMaking("draw"); else void load(); return () => { for (const u of made.current) URL.revokeObjectURL(u); }; }, []);
  useEffect(() => { // pictures come through fetch, as blob URLs
    let live = true;
    for (const it of items ?? []) if (!urls[it.id]) void sigApi.image(it.id).then((b) => { if (!live) return; const u = URL.createObjectURL(b); made.current.push(u); setUrls((m) => ({ ...m, [it.id]: u })); }).catch(() => {});
    return () => { live = false; };
  }, [items]);

  const place = async (it: SigItem) => {
    setBusy(true); setErr("");
    try { onPlace({ blob: await sigApi.image(it.id), w: it.width, h: it.height }, opts(it.kind)); }
    catch (e) { setErr(String((e as Error).message)); }
    finally { setBusy(false); }
  };
  const finish = async (save: boolean) => {
    if (!make.current) return;
    setBusy(true); setErr("");
    try {
      const pic = await make.current();
      if (!pic) { setErr("There's nothing to use yet."); return; }
      if (save) { await sigApi.add(kind, label.trim() || (kind === "initials" ? "Initials" : "Signature"), pic.blob); setMaking(null); setLabel(""); await load(); }
      onPlace(pic, opts(kind));
    } catch (e) { setErr(e instanceof Unavailable ? "Saved signatures aren't available on this install. It was placed without saving." : String((e as Error).message)); if (e instanceof Unavailable) setAvail("no"); }
    finally { setBusy(false); }
  };
  const remove = async (it: SigItem) => {
    if (!(await confirmBox({ title: `Delete the saved ${it.kind === "initials" ? "initials" : "signature"} “${it.name}”?`, body: "PDFs already signed keep theirs.", yes: "Delete", danger: true }))) return;
    try { await sigApi.remove(it.id); await load(); } catch (e) { setErr(String((e as Error).message)); }
  };

  return (
    <aside className="pdf-side pdf-sign" aria-label="Sign">
      <PanelHead icon={<Signature size={14} />} title="Sign" onClose={onClose} />
      <div className="pdf-side-body">
        {target && <div className="banner pdf-mini">Pick or make a signature: it goes into the box you chose.</div>}
        {demo ? <p className="dim pdf-note">Demo mode: a signature you make here stays on screen. Nothing is saved.</p>
          : avail === "no" ? <p className="dim pdf-note">Saved signatures aren't available on this install. You can still make one and place it on this PDF.</p> : null}
        {avail === "wait" && <p className="dim pdf-note"><Loader2 size={12} className="spin" /> Loading your signatures…</p>}
        {items && items.length > 0 && (
          <div className="pdf-sigs">
            {items.map((it) => (
              <div key={it.id} className="pdf-sig">
                <button className="pdf-sig-pic" onClick={() => place(it)} disabled={busy} title={`Place “${it.name}” on the page`}>{urls[it.id] ? <img src={urls[it.id]} alt={it.name} /> : <Loader2 size={14} className="spin" />}</button>
                <div className="pdf-sig-meta"><span className="ellipsis" title={it.name}>{it.name}</span><span className="chip quiet">{it.kind === "initials" ? "Initials" : "Signature"}</span>
                  <IconButton label={`Delete ${it.name}`} onClick={() => remove(it)} title="Delete this saved signature" icon={<Trash2 size={12} />} /></div>
              </div>
            ))}
          </div>
        )}
        {!making && <button className="btn sm" onClick={() => setMaking("draw")}><PenLine size={12} /> New signature or initials</button>}
        {making && (
          <div className="pdf-make">
            <Seg label="How to make it" value={making} onChange={(m) => { setMaking(m); setReady(false); }}
              options={[{ id: "draw", label: <><PenLine size={11} aria-hidden /> Draw</> }, { id: "type", label: <><Keyboard size={11} aria-hidden /> Type</> }, { id: "upload", label: <><Upload size={11} aria-hidden /> Upload</> }]} />
            {making !== "upload" && <div className="pdf-inks" role="group" aria-label="Ink colour">{INKS.map((c) => <button key={c} className={`pdf-swatch${ink === c ? " on" : ""}`} style={{ "--swatch": c } as CSSProperties} onClick={() => setInk(c)} aria-label={c === INKS[0] ? "Black ink" : "Blue ink"} aria-pressed={ink === c} />)}</div>}
            {making === "draw" && <DrawPad ink={ink} onChange={(m) => { make.current = m; setReady(!!m); }} />}
            {making === "type" && <TypePad ink={ink} initial={printedName || OWNER} onChange={(m) => { make.current = m; setReady(!!m); }} />}
            {making === "upload" && <UploadPad onChange={(m) => { make.current = m; setReady(!!m); }} />}
            <div className="pdf-make-row">
              <Seg label="Signature or initials" value={kind} onChange={setKind} options={[{ id: "signature", label: "Signature" }, { id: "initials", label: "Initials" }]} />
              {avail === "yes" && <input className="input sm grow" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name it (optional)" aria-label="A name for this signature" maxLength={40} />}
            </div>
            <div className="pdf-make-row">
              {avail === "yes" && <button className="btn sm primary" disabled={!ready || busy} onClick={() => finish(true)}>Save and place</button>}
              <button className={`btn sm${avail === "yes" ? "" : " primary"}`} disabled={!ready || busy} onClick={() => finish(false)}>{avail === "yes" ? "Place without saving" : "Place on the page"}</button>
              {items && items.length > 0 && <button className="btn sm ghost" onClick={() => setMaking(null)}>Cancel</button>}
            </div>
          </div>
        )}
        <div className="pdf-with">
          <span className="label">Place with it</span>
          <label><input type="checkbox" checked={withDate} onChange={(e) => setWithDate(e.target.checked)} /> Today's date</label>
          <label><input type="checkbox" checked={withName} onChange={(e) => setWithName(e.target.checked)} /> Printed name</label>
          {withName && <input className="input sm" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name, printed" aria-label="Printed name" maxLength={80} />}
        </div>
        {err && <div className="banner alert pdf-mini" role="alert">{err}</div>}
        <p className="dim pdf-note">A placed signature can be moved and resized until the PDF is saved; then it is part of the page.</p>
      </div>
    </aside>
  );
}

// ── Sign digitally ───────────────────────────────────────
const b64 = async (f: File) => { const b = new Uint8Array(await f.arrayBuffer()); let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const day = (iso: string) => { const d = new Date(iso); return isNaN(+d) ? iso : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }); };
export const SELF_SIGNED_NOTE = "A certificate the OS made itself proves the file hasn't changed since you signed it. Acrobat will show the signer as not verified by a certificate authority (“the signer's identity is unknown”) until the reader chooses to trust your certificate. You can import your own .p12 certificate instead.";
const READERS_NOTE = "Preview on a Mac doesn't check digital signatures at all, and saving the file from Preview destroys the signature.";

/** Where a signing certificate can come from. A new source (a smart card) adds an entry here and its own panel below. */
export type CertSource = "make" | "import" | "cac";
const CERT_SOURCES: { id: CertSource; label: string }[] = [{ id: "make", label: "Make one" }, { id: "import", label: "Import a .p12" }, { id: "cac", label: "Your CAC" }];
/** `card`: sign with the CAC on the owner's Mac instead (cac.tsx); `onStatus` hears where that signature is. */
export type DigitalChoice = { cert: Extract<Cert, { exists: true }>; picture: Picture | null; reason: string; location: string; once?: { p12: string; password: string }; card?: CacOffer; onStatus?: (j: CacJob) => void };
/** `already`: the open PDF carries a signature. Either way the earlier signatures stay good: "clean" = nothing changed
 *  here, the file is signed as it is; "edited" = what was changed here goes in after them first (refused, saying why,
 *  when they forbid it), then the signature. A signature after another is drawn in its own box, so nothing on the page
 *  changes. */
export function SignDigitalDialog({ newName, where, already, onSign, onClose }: { newName: string; where: string; already: "no" | "clean" | "edited"; onSign: (c: DigitalChoice) => Promise<void>; onClose: () => void }) {
  const [cert, setCert] = useState<Cert | null>(null), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const [name, setName] = useState(OWNER), [email, setEmail] = useState(""), [mode, setMode] = useState<CertSource>("make");
  const [p12, setP12] = useState<File | null>(null), [pass, setPass] = useState(""), [onceOnly, setOnceOnly] = useState(false);
  const [once, setOnce] = useState<{ cert: Extract<Cert, { exists: true }>; p12: string; password: string } | null>(null); // a .p12 used for this signature only
  const [items, setItems] = useState<SigItem[]>([]), [urls, setUrls] = useState<Record<string, string>>({}), [pick, setPick] = useState<string | null>(null);
  const [reason, setReason] = useState(""), [location, setLocation] = useState(""), [swap, setSwap] = useState(false);
  // a CAC in a paired Mac's reader is picked by itself, and skips "make or import a certificate first" — unless the same
  // card shows up on two Macs: then the owner picks the Mac (one of them may not be his)
  const cac = useCacCards(), [cardId, setCardId] = useState<string | null>(null), [chose, setChose] = useState(false), [job, setJob] = useState<CacJob | null>(null);
  const card = cac.cards?.find((c) => cardKey(c) === cardId) ?? null, pickCard = (c: CacOffer | null) => { setCardId(c ? cardKey(c) : null); setChose(true); setOnce(null); setSwap(false); setJob(null); };
  useEffect(() => {
    if (chose || cardId || !cert) return;
    if (cac.cards?.some((c) => c.alsoOn.length)) { setMode("cac"); setSwap(!!cert.exists); setChose(true); return; } // make him choose, with the warning in sight
    const auto = cac.cards?.find((c) => c.inReader && c.online) ?? (cert.exists ? undefined : cac.cards?.[0]);
    if (auto) setCardId(cardKey(auto));
  }, [cac.cards, cert, chose]);
  useEffect(() => {
    let live = true; const mine: string[] = [];
    sigApi.cert().then((c) => live && setCert(c)).catch((e) => live && setErr(e instanceof Unavailable ? "Digital signing isn't available on this install." : String(e.message)));
    sigApi.list().then(async (list) => {
      if (!live) return;
      const sigs = list.filter((i) => i.kind === "signature");
      setItems(sigs); setPick(sigs[0]?.id ?? null);
      for (const it of sigs) { try { const u = URL.createObjectURL(await sigApi.image(it.id)); mine.push(u); if (live) setUrls((m) => ({ ...m, [it.id]: u })); } catch { /* shown without a picture */ } }
    }).catch(() => {});
    return () => { live = false; for (const u of mine) URL.revokeObjectURL(u); };
  }, []);
  const run = async (f: () => Promise<Cert>) => { setBusy(true); setErr(""); try { setCert(await f()); setSwap(false); setPass(""); setP12(null); } catch (e) { setErr(String((e as Error).message)); } finally { setBusy(false); } };
  const useOnce = async () => { setBusy(true); setErr(""); try { const data = await b64(p12!), c = await sigApi.peekCert(data, pass); setOnce({ cert: c, p12: data, password: pass }); setSwap(false); setP12(null); setPass(""); } catch (e) { setErr(String((e as Error).message)); } finally { setBusy(false); } };
  const removeCert = async () => {
    if (!cert?.exists || !(await confirmBox({ title: "Remove your signing certificate from this OS?", body: "Its private key is deleted from this machine. PDFs you already signed stay signed, and their signatures still check out. To sign again you'll make or import a certificate.", yes: "Remove", danger: true }))) return;
    setBusy(true); setErr("");
    try { await sigApi.dropCert(); setCert({ exists: false }); setSwap(false); } catch (e) { setErr(String((e as Error).message)); } finally { setBusy(false); }
  };
  const sign = async () => {
    const using = card ? certOf(card) : once?.cert ?? (cert?.exists ? cert : null);
    if (!using) return;
    setBusy(true); setErr(""); setJob(null);
    try { const it = items.find((i) => i.id === pick); await onSign({ cert: using, picture: it ? { blob: await sigApi.image(it.id), w: it.width, h: it.height } : null, reason: reason.trim(), location: location.trim(), ...(once ? { once: { p12: once.p12, password: once.password } } : {}), ...(card ? { card, onStatus: setJob } : {}) }); }
    catch (e) {
      if ((e as { cac?: unknown })?.cac) { /* the status line already says how it ended */ }
      else if (needsCert(e)) { setCert({ exists: false }); setErr("Your certificate is missing, damaged or out of date. Make or import one, then sign again."); }
      else setErr(String((e as Error).message));
      setBusy(false);
    }
  };
  const setup = cert && !once && !card && (!cert.exists || swap), shown = card ? certOf(card) : once?.cert ?? (cert?.exists ? cert : null);
  const signing = !!job && !FINAL.includes(job.state);
  return (
    <Dialog title="Sign Digitally" icon={<ShieldCheck size={14} aria-hidden />} onClose={onClose} busy={busy} className="pdf-modal" bodyClassName="pdf-form" footer={<>
          <span className="grow" />
          <button className="btn" onClick={() => (signing ? void cancelCac(job!).catch(() => {}) : swap ? setSwap(false) : onClose())} disabled={busy && !signing}>{swap ? "Back" : signing ? "Cancel the signature" : "Cancel"}</button>
          {setup && mode === "make" && <button className="btn primary" disabled={busy || !name.trim() || !/.+@.+/.test(email)} onClick={() => run(() => sigApi.makeCert(name.trim(), email.trim(), cert.exists))}>{busy ? "Making it…" : "Make the certificate"}</button>}
          {setup && mode === "import" && (onceOnly
            ? <button className="btn primary" disabled={busy || !p12} onClick={useOnce}>{busy ? "Reading it…" : "Use it once"}</button>
            : <button className="btn primary" disabled={busy || !p12} onClick={() => run(async () => sigApi.importCert(await b64(p12!), pass, cert.exists))}>{busy ? "Importing…" : "Import it"}</button>)}
          {shown && !swap && <button className="btn primary" disabled={busy} onClick={sign}>{busy ? (card ? "Waiting for your CAC…" : "Signing…") : card ? "Sign with your CAC" : "Sign and save a new file"}</button>}
        </>}>
          {!cert && !err && <p className="dim"><Loader2 size={12} className="spin" /> Checking your certificate…</p>}
          {setup && (
            <>
              <p>{mode === "cac" ? "Pick your card, on the Mac it's in. The signature goes to that Mac only." : cert.exists ? "Replace your signing certificate. The one you have now is removed; PDFs already signed with it stay signed." : "Signing digitally needs a certificate: it's what proves the file is yours and hasn't changed. Make one here, or bring your own."}</p>
              <Seg label="Where the certificate comes from" value={mode} onChange={setMode} options={CERT_SOURCES} />
              {mode === "cac" ? <CacPicker cards={cac.cards} paired={cac.paired} onPick={pickCard} /> : mode === "make" ? (
                <>
                  <label><span className="label">Your name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={80} /></label>
                  <label><span className="label">Email</span><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={120} /></label>
                  <p className="dim pdf-note">{SELF_SIGNED_NOTE}</p>
                </>
              ) : (
                <>
                  <label><span className="label">Certificate file (.p12 or .pfx)</span><input className="input" type="file" accept=".p12,.pfx,application/x-pkcs12" onChange={(e) => setP12(e.target.files?.[0] ?? null)} /></label>
                  <label><span className="label">Its password</span><input className="input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" /></label>
                  <div className="pdf-with"><label><input type="checkbox" checked={onceOnly} onChange={(e) => setOnceOnly(e.target.checked)} /> Use it for this one signature only, don't keep it</label></div>
                  <p className="dim pdf-note">{onceOnly ? "The certificate and its password go to the OS with this signature only. The key is read in memory, used for this one signature, and forgotten when it's done: nothing is written to disk, and the next signature asks for it again." : "The certificate is kept on the OS's own disk, for signing here. The password is used once to open it."}</p>
                </>
              )}
            </>
          )}
          {shown && !swap && (
            <>
              {card ? <div className="cac-choices"><CacChoice card={card} on onPick={() => {}} disabled={busy} /><button className="btn sm ghost" disabled={busy} onClick={() => pickCard(null)}>{cert?.exists ? "Use the OS's certificate instead" : "Use another certificate"}</button></div> : <div className="pdf-cert">
                <ShieldCheck size={16} />
                <div><b>{shown.name}</b> <span className="dim">{shown.email}</span><br /><span className="dim">{shown.selfSigned ? "Made by this OS (self-signed)" : `Issued by ${shown.issuer}`} · good until {day(shown.notAfter)}{once ? " · for this signature only, not kept" : ""}</span></div>
                {once ? <button className="btn sm ghost" onClick={() => setOnce(null)}>Don't use it</button> : <><button className="btn sm ghost" onClick={() => setSwap(true)}>Change</button><button className="btn sm ghost" disabled={busy} onClick={removeCert} title="Delete the certificate and its key from this OS">Remove</button></>}
                {!!cac.cards?.length && <button className="btn sm ghost" onClick={() => { const one = cac.cards!.length === 1 && !cac.cards![0].alsoOn.length ? cac.cards![0] : null; if (one) pickCard(one); else { setMode("cac"); setSwap(true); } }}>Use your CAC</button>}
              </div>}
              {already === "clean" && <div className="banner pdf-mini">This PDF is already signed. Yours is added after it, and the earlier signature stays good. Your signature is drawn in its own box, in the place you chose, so nothing else on the page changes.</div>}
              {already === "edited" && <div className="banner pdf-mini">This PDF is already signed. What you filled in here goes in after the earlier signature, then yours, drawn in its own box, and the earlier signature stays good. If it locked a field you changed, or doesn't allow a change you made, signing stops and says which.</div>}
              <div>
                <span className="label">Signature shown in the block</span>
                <div className="pdf-picks">
                  <button className={`pdf-pick${pick === null ? " on" : ""}`} onClick={() => setPick(null)}>Text only</button>
                  {items.map((it) => <button key={it.id} className={`pdf-pick${pick === it.id ? " on" : ""}`} onClick={() => setPick(it.id)} title={it.name}>{urls[it.id] ? <img src={urls[it.id]} alt={it.name} /> : it.name}</button>)}
                </div>
                {!items.length && <p className="dim pdf-note">Save a signature in the Sign panel to show it here.</p>}
              </div>
              <label><span className="label">Reason (optional)</span><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="I approve this document" maxLength={120} /></label>
              <label><span className="label">Place (optional)</span><input className="input" value={location} onChange={(e) => setLocation(e.target.value)} maxLength={80} /></label>
              <p className="dim pdf-note">{already === "clean" ? "The file is signed as it is" : already === "edited" ? "What you changed is added after the earlier signature, then the file is signed" : "Everything on screen is put into the pages, then the file is signed"} and saved as <b>{newName}</b> in {where}. The file that is open isn't changed.</p>
              <p className="dim pdf-note">{card ? `${PHONE_NOTE} ${CAC_NOTE} ` : shown.selfSigned ? `${SELF_SIGNED_NOTE} ` : ""}{READERS_NOTE}</p>
            </>
          )}
          {job && <CacStatus job={job} />}
          {err && <div className="banner alert pdf-mini" role="alert">{err}</div>}
        </Dialog>
  );
}
