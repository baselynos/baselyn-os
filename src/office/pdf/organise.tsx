// Combine and Split, the two page jobs that make new files (Extract, Insert and Merge into this file live in the page
// rail, pages.tsx). Both read what's on screen (the open file with its unsaved changes) and write new PDFs next to it
// through the saver, which never overwrites: a name that's taken gets " 2", " 3"… The open file isn't changed.
import { useState } from "react";
import { ArrowDown, ArrowUp, Combine, FileText, Image as ImageIcon, Loader2, Plus, Scissors, Trash2 } from "lucide-react";
import { stemOf } from "../../lib/office";
import { pagesLabel, parseRange, parseSplit, splitEvery } from "./model.ts";
import { runOps } from "./run.ts";
import { openPdf } from "./view.tsx";
import { prepareImage } from "./media.ts";
import { PickFiles, type Picked } from "./picker.tsx";
import type { Paper, Part } from "./combine.ts";
import type { Saver } from "../file";
import type { Loc } from "../../lib/office";
import { Button, IconButton, Seg } from "../../components/ui";
import { Dialog, promptBox } from "../../components/Dialog";

type Item = { id: string; name: string; kind: "pdf" | "image"; count: number; range: string; bytes: Uint8Array; password?: string; type?: "png" | "jpeg"; self?: boolean };
let n = 0;

/** Read picked files: a PDF is opened once to count its pages (and ask for its password); a picture is made embeddable. */
async function readPicked(p: Picked): Promise<Item> {
  const blob = await p.get();
  if (p.kind === "image") { const pic = await prepareImage(blob); return { id: `i${++n}`, name: p.name, kind: "image", count: 1, range: "", bytes: pic.bytes, type: pic.type }; }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const l = await openPdf(bytes, async (again) => promptBox({ title: "Password Needed", body: again ? `That password didn't open ${p.name}.` : `${p.name} is protected.`, label: "Its password", yes: "Open", type: "password" }));
  const count = l.pages.length; void l.pdf.loadingTask.destroy();
  return { id: `p${++n}`, name: p.name, kind: "pdf", count, range: "", bytes, password: l.password };
}

export function CombineDialog({ name, folder, where, pageCount, current, saver, onClose, toast }: {
  name: string; folder: Loc | null; where: string; pageCount: number;
  current: () => Promise<{ bytes: Uint8Array; password?: string }>; saver: Saver; onClose: () => void; toast: (msg: string, bad?: boolean) => void;
}) {
  const [items, setItems] = useState<Item[]>([{ id: "self", name, kind: "pdf", count: pageCount, range: "", bytes: new Uint8Array(), self: true }]);
  const [picking, setPicking] = useState(false), [busy, setBusy] = useState(""), [paper, setPaper] = useState<Paper>("letter"), [out, setOut] = useState(`${stemOf(name)} combined.pdf`);
  const move = (i: number, by: number) => setItems((l) => { const a = [...l], [x] = a.splice(i, 1); a.splice(Math.max(0, Math.min(a.length, i + by)), 0, x); return a; });
  const set = (id: string, p: Partial<Item>) => setItems((l) => l.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const bad = items.find((x) => x.kind === "pdf" && x.range.trim() && !parseRange(x.range, x.count));
  const total = items.reduce((s, x) => s + (x.kind === "image" ? 1 : x.range.trim() ? parseRange(x.range, x.count)?.length ?? 0 : x.count), 0);
  const add = async (files: Picked[]) => {
    for (const f of files) {
      setBusy(`Reading ${f.name}…`);
      try { const it = await readPicked(f); setItems((l) => [...l, it]); } catch (e: any) { toast(`${f.name}: ${e?.message ?? e}`, true); }
    }
    setBusy("");
  };
  const go = async () => {
    setBusy("Combining…");
    try {
      const parts: Part[] = [];
      for (const x of items) {
        const pages = x.kind === "pdf" && x.range.trim() ? parseRange(x.range, x.count) : null;
        if (x.self) { const c = await current(); parts.push({ kind: "pdf", name: x.name, bytes: c.bytes, password: c.password, pages }); }
        else if (x.kind === "pdf") parts.push({ kind: "pdf", name: x.name, bytes: x.bytes, password: x.password, pages });
        else parts.push({ kind: "image", name: x.name, bytes: x.bytes, type: x.type! });
      }
      const { bytes, notes } = await runOps("combineNoted", parts, { paper });
      const m = await saver.exportFile(/\.pdf$/i.test(out.trim()) ? out.trim() : `${out.trim() || "Combined"}.pdf`, bytes, { open: true });
      if (notes.length) toast(notes.join(" ")); // (round 27: the form's own scripts that may act on another copy's fields, said)
      if (m !== undefined) onClose();
    } catch (e: any) { toast(e?.message ?? String(e), true); }
    finally { setBusy(""); }
  };
  return (
    <><Dialog title="Combine Files Into a New PDF" icon={<Combine size={14} aria-hidden />} onClose={onClose} busy={!!busy} size="wide" className="pdf-modal pdf-combine" bodyClassName="pdf-form" footer={<>{busy && <span className="pdf-busy mono dim" role="status"><Loader2 size={12} className="spin" /> {busy}</span>}<span className="grow" /><button className="btn" onClick={onClose} disabled={!!busy}>Cancel</button><button className="btn primary" disabled={!!busy || !!bad || items.length < 2 || !total} onClick={go}>Combine</button></>}>
          <p className="dim pdf-note">The files go in this order. Leave "Pages" empty for all of them, or write which ones, like 1-3, 5. Each file gets a bookmark. {name} isn't changed.</p>
          <div className="pdf-parts" role="list">
            {items.map((x, i) => (
              <div key={x.id} className="pdf-part" role="listitem">
                {x.kind === "pdf" ? <FileText size={14} /> : <ImageIcon size={14} />}
                <span className="ellipsis grow" title={x.name}>{x.name}{x.self && <span className="dim"> (this file)</span>}</span>
                {x.kind === "pdf" ? <><span className="mono dim">{x.count} p.</span><input className="input sm pdf-range" value={x.range} onChange={(e) => set(x.id, { range: e.target.value })} placeholder="Pages" aria-label={`Pages of ${x.name}`} aria-invalid={!!x.range.trim() && !parseRange(x.range, x.count)} /></> : <span className="dim">Picture</span>}
                <IconButton label="Move up" disabled={i === 0} onClick={() => move(i, -1)} icon={<ArrowUp size={13} />} />
                <IconButton label="Move down" disabled={i === items.length - 1} onClick={() => move(i, 1)} icon={<ArrowDown size={13} />} />
                <IconButton label={`Leave out ${x.name}`} disabled={items.length < 2} onClick={() => setItems((l) => l.filter((y) => y.id !== x.id))} icon={<Trash2 size={13} />} />
              </div>
            ))}
          </div>
          <div className="pdf-row start"><Button size="sm" icon={<Plus size={12} />} disabled={!!busy} onClick={() => setPicking(true)}>Add PDFs or pictures…</Button></div>
          {items.some((x) => x.kind === "image") && (
            <label><span className="label">Picture pages</span>
              <select className="select" value={paper} onChange={(e) => setPaper(e.target.value as Paper)}>
                <option value="letter">Letter, the picture fitted with a half-inch margin</option><option value="a4">A4, the picture fitted with a half-inch margin</option><option value="image">The picture's own size</option>
              </select></label>
          )}
          <label><span className="label">New file</span><input className="input" value={out} onChange={(e) => setOut(e.target.value)} aria-label="Name of the new file" /><span className="dim pdf-note">Saved in {where}{bad ? "" : ` · ${total} page${total === 1 ? "" : "s"}`}. A name that's taken gets a number.</span></label>
          {bad && <span className="pdf-note" role="alert">Pages for {bad.name}: write numbers from 1 to {bad.count}, like 1-3, 5.</span>}
        </Dialog>{picking && <PickFiles folder={folder} pictures many title="Add PDFs or pictures" onPick={(f) => void add(f)} onClose={() => setPicking(false)} />}</>
  );
}

export function SplitDialog({ name, where, count, current, saver, onClose, toast }: {
  name: string; where: string; count: number;
  current: () => Promise<{ bytes: Uint8Array; password?: string }>; saver: Saver; onClose: () => void; toast: (msg: string, bad?: boolean) => void;
}) {
  const [mode, setMode] = useState<"every" | "ranges">("every"), [every, setEvery] = useState(String(Math.max(1, Math.min(count - 1, 1)))), [ranges, setRanges] = useState("");
  const [busy, setBusy] = useState("");
  const k = Math.floor(Number(every));
  const groups = mode === "every" ? (k >= 1 && k < count ? splitEvery(count, k) : null) : parseSplit(ranges, count);
  const stem = stemOf(name), names = (groups ?? []).map((g) => `${stem} (${pagesLabel(g)}).pdf`);
  const go = async () => {
    if (!groups) return;
    setBusy("Splitting…");
    try {
      const c = await current(), files = await runOps("split", c.bytes, groups, c.password);
      let saved = 0;
      for (let i = 0; i < files.length; i++) { setBusy(`Saving ${i + 1} of ${files.length}…`); if (await saver.exportFile(names[i], files[i], { quiet: true })) saved++; }
      toast(saved ? `Saved ${saved} file${saved === 1 ? "" : "s"} in ${where}` : `${files.length} file${files.length === 1 ? "" : "s"} downloaded`);
      onClose();
    } catch (e: any) { toast(e?.message ?? String(e), true); }
    finally { setBusy(""); }
  };
  return (
    <Dialog title="Split Into Several Files" icon={<Scissors size={14} aria-hidden />} onClose={onClose} busy={!!busy} className="pdf-modal" bodyClassName="pdf-form" footer={<>{busy && <span className="pdf-busy mono dim" role="status"><Loader2 size={12} className="spin" /> {busy}</span>}<span className="grow" /><button className="btn" onClick={onClose} disabled={!!busy}>Cancel</button><button className="btn primary" disabled={!!busy || !groups || count < 2} onClick={go}>Split</button></>}>
          <Seg label="How to split it" value={mode} onChange={setMode} options={[{ id: "every", label: "Every few pages" }, { id: "ranges", label: "By page ranges" }]} />
          {mode === "every"
            ? <label><span className="label">Pages in each file</span><input className="input pdf-num" type="number" min={1} max={Math.max(1, count - 1)} value={every} onChange={(e) => setEvery(e.target.value)} aria-invalid={!groups} /></label>
            : <label><span className="label">One file for each range</span><input className="input" value={ranges} onChange={(e) => setRanges(e.target.value)} placeholder="1-3, 4-7, 8-" autoFocus aria-invalid={!!ranges.trim() && !groups} /><span className="dim pdf-note">Commas separate the files. "8-" means page 8 to the end. A page can go in more than one file.</span></label>}
          {groups ? <div className="pdf-note"><b>{groups.length} file{groups.length === 1 ? "" : "s"}</b>, saved in {where}:<ul className="pdf-names">{names.slice(0, 8).map((x, i) => <li key={i} className="mono ellipsis">{x}</li>)}{names.length > 8 && <li className="dim">and {names.length - 8} more</li>}</ul></div>
            : <span className="dim pdf-note">{mode === "every" ? `A number from 1 to ${count - 1}.` : `Page numbers from 1 to ${count}, like 1-3, 4-7.`}</span>}
          <p className="dim pdf-note">Each new file keeps its pages' form fields, links and bookmarks; nothing from the other pages goes with it. {name} isn't changed.</p>
        </Dialog>
  );
}

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
/** Reduce file size: pictures brought down to a resolution, streams compressed, unused parts dropped, into a new file. */
export function OptimiseDialog({ name, where, current, saver, onClose, toast }: { name: string; where: string; current: () => Promise<{ bytes: Uint8Array; password?: string }>; saver: Saver; onClose: () => void; toast: (msg: string, bad?: boolean) => void }) {
  const [dpi, setDpi] = useState(150), [busy, setBusy] = useState(""), [done, setDone] = useState<string | null>(null);
  const go = async () => {
    setBusy("Making it smaller…");
    try {
      const c = await current(), { bytes, report: r } = await runOps("optimise", c.bytes, { dpi, password: c.password });
      if (r.after >= r.before) { setDone(`It's already as small as this can make it (${kb(r.before)}). No new file was written.`); return; }
      const m = await saver.exportFile(`${stemOf(name).replace(/ \(smaller\)( \d+)?$/, "")} (smaller).pdf`, bytes, { quiet: true });
      const parts = [r.pictures && `${r.pictures} picture${r.pictures === 1 ? "" : "s"} brought down to ${dpi} dpi`, r.compressed && `${r.compressed} uncompressed part${r.compressed === 1 ? "" : "s"} compressed`, r.dropped && `${r.dropped} unused part${r.dropped === 1 ? "" : "s"} dropped`, r.kept && `${r.kept} picture${r.kept === 1 ? "" : "s"} left as they were (a kind this can't resample)`, r.unsigned && "its digital signature left out (a smaller copy is a new file, which the signature doesn't cover)"].filter(Boolean);
      setDone(`${kb(r.before)} → ${kb(r.after)} (${Math.round((r.after / r.before) * 100)}%)${parts.length ? `: ${parts.join(", ")}` : ""}. Saved as ${m?.name ?? "a download"}${m ? ` in ${m.where}` : ""}. ${name} isn't changed.`);
    } catch (e: any) { toast(e?.message ?? String(e), true); }
    finally { setBusy(""); }
  };
  return (
    <Dialog title="Reduce File Size" onClose={onClose} busy={!!busy} className="pdf-modal" bodyClassName="pdf-form" footer={<>{busy && <span className="pdf-busy mono dim" role="status"><Loader2 size={12} className="spin" /> {busy}</span>}<span className="grow" />{done ? <button className="btn primary" onClick={onClose}>Done</button> : <><button className="btn" onClick={onClose} disabled={!!busy}>Cancel</button><button className="btn primary" disabled={!!busy} onClick={go}>Make it smaller</button></>}</>}>
          {done ? <p role="status">{done}</p> : <>
            <label><span className="label">Pictures</span>
              <select className="select" value={dpi} onChange={(e) => setDpi(+e.target.value)}>
                <option value={100}>For the screen (100 dpi): smallest</option><option value={150}>For printing at home (150 dpi)</option><option value={225}>For good prints (225 dpi)</option>
              </select></label>
            <p className="dim pdf-note">Pictures drawn sharper than that are brought down to it; the words, shapes and form fields aren't touched. Uncompressed parts are compressed and anything unused is dropped. The smaller copy is saved in {where} as a new file.</p>
          </>}
        </Dialog>
  );
}