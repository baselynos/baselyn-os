// Slides → Import: pick a file from this video's folder or the slide library (Content Studio's class decks…), or
// upload one, and turn it into slides — an HTML class deck exactly as designed (with its speaker notes) or rebuilt
// as editable slides, notes drafted into slides, an image as a full-slide picture. server/slide-import.ts
import { useEffect, useMemo, useState } from "react";
import { FileCode2, FileText, Image as ImageIcon, Loader2, RotateCcw, Search, Sparkles, Upload } from "lucide-react";
import { HelperPick, useModel, useThinkers } from "../../components/HelperPick";
import { api, post } from "../../lib/api";
import { toast, useStore } from "../../lib/store";
import { ago } from "../../lib/format";
import { enqueue, retry } from "../../lib/chunk-upload";
import { isDemo } from "../../lib/demo-mode";
import type { Deck } from "./slides";
import { Button, EmptyLine, Loading, Seg } from "../../components/ui";
import { Dialog } from "../../components/Dialog";
import { FormError } from "../form-error";

type Source = { src: string; rel: string; name: string; where: string; kind: "deck" | "notes" | "image"; size: number; mtime: string; score: number };
type Listing = { sources: Source[]; libraries: { name: string; online: boolean }[]; hasFolder: boolean };
type Peek = { kind: string; slides: number | null; labels: string[] };
const ICON = { deck: FileCode2, notes: FileText, image: ImageIcon };
const KIND = (name: string) => (/\.(html?|dc\.html)$/i.test(name) ? "deck" : /\.(md|markdown|txt)$/i.test(name) ? "notes" : /\.(png|jpe?g|webp)$/i.test(name) ? "image" : null);

export function ImportDialog({ projectId, deck, at, onClose, onDone }: { projectId: string; deck: Deck | null; at: number; onClose: () => void; onDone: (d: Deck) => void }) {
  const { d } = useStore();
  const [list, setList] = useState<Listing | null>(null);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<Source | null>(null);
  const [peek, setPeek] = useState<Peek | null>(null);
  const [into, setInto] = useState<"new" | "this">(deck ? "this" : "new");
  const [busy, setBusy] = useState<string | null>(null);
  // what went wrong is said in the window (a toast is drawn under it); an upload that gave up can be tried again
  const [noList, setNoList] = useState("");
  const [err, setErr] = useState("");
  const [lost, setLost] = useState<{ key: string; name: string } | null>(null);
  const say = (words: string) => { setLost(null); setErr(words); };
  const thinkers = useThinkers() ?? []; // the shared list every picker follows (HelperPick)
  const [via, setVia] = useState(() => { try { return localStorage.getItem("bwos.deck.via") ?? "codex"; } catch { return "codex"; } });
  const [model, setModel] = useModel(via);
  useEffect(() => {
    const t = setTimeout(() => api<Listing>(`/os/api/content/${projectId}/slide-sources?q=${encodeURIComponent(q)}`).then((l) => { setList(l); setNoList(""); }).catch((e) => setNoList(e.message)), q ? 200 : 0);
    return () => clearTimeout(t);
  }, [q, projectId]);
  useEffect(() => {
    setPeek(null);
    if (!pick || pick.kind !== "deck") return;
    api<Peek>(`/os/api/content/${projectId}/slide-sources/peek?src=${encodeURIComponent(pick.src)}&rel=${encodeURIComponent(pick.rel)}`).then(setPeek).catch((e) => say(e.message));
  }, [pick]);
  const groups = useMemo(() => {
    const m = new Map<string, Source[]>();
    for (const s of list?.sources ?? []) { const l = m.get(s.where) ?? []; l.push(s); m.set(s.where, l); }
    return [...m.entries()];
  }, [list]);
  const best = list?.sources[0] && list.sources[0].score > 0 && !q ? list.sources[0] : null;

  const run = async (mode: string) => {
    if (!pick) return;
    say("");
    setBusy(mode === "exact" || mode === "picture" ? "Importing…" : `Drafting with ${thinkers.find((t) => t.id === via)?.name ?? via}…`);
    try {
      const r = await post<Deck>(`/os/api/content/${projectId}/decks/import`, { src: pick.src, rel: pick.rel, mode, via, model, deckId: into === "this" ? deck?.id : undefined, after: at });
      toast(d, `${mode === "exact" ? "Imported" : mode === "picture" ? "Added" : "Drafted"} “${r.title}”`);
      onDone(r);
    } catch (e: any) { say(e.message); setBusy(null); }
  };
  const upload = (files: FileList) => {
    const f = files[0];
    if (!f) return;
    const kind = KIND(f.name);
    if (!kind) return say("Upload an HTML deck, a .md/.txt file of notes, or an image");
    if (!list?.hasFolder) return say("Create or link this video's folder first. The upload goes in it.");
    if (isDemo()) return say("Demo mode: nothing was uploaded");
    say("");
    setBusy(`Uploading ${f.name}…`);
    enqueue(projectId, [f], () => "slides", {
      onDone: (st) => {
        setBusy(null);
        if (!st.assetId) return say("The file didn't arrive. Try it again.");
        setPick({ src: "asset", rel: st.assetId, name: f.name, where: "Just uploaded", kind, size: f.size, mtime: new Date().toISOString(), score: 0 });
      },
      // refused, or every retry spent: the window can be used and closed again
      onFail: (why, key) => { setBusy(null); setErr(`“${f.name}” wasn't uploaded: ${why}`); setLost({ key, name: f.name }); },
    });
  };
  const again = () => { if (!lost) return; say(""); setBusy(`Uploading ${lost.name}…`); retry(lost.key); };

  const on = (x: Source) => pick?.rel === x.rel && pick.src === x.src;
  const row = (x: Source, isBest = false) => { const I = ICON[x.kind]; return (
    <button key={(isBest ? "best" : "") + x.src + x.rel} type="button" className={`si-row ${on(x) ? "on" : ""}`} aria-pressed={on(x)} onClick={() => { say(""); setPick(x); }} title={x.rel}>
      <I size={14} /><span className="ellipsis">{x.name}</span><span className="need-state">{isBest ? "Best match" : ago(x.mtime)}</span>
    </button>
  ); };
  const helper = (what: string) => (
    <div className="field si-helper"><span className="label">{what}</span>
      <div className="pop-form slides-helper"><HelperPick via={via} onVia={(v) => { setVia(v); try { localStorage.setItem("bwos.deck.via", v); } catch {} }} model={model} onModel={setModel} helpers={thinkers.length ? thinkers : undefined} className="select" /></div>
      <span className="field-hint">Sees only this file and the video's title.</span>
    </div>
  );
  return (
    <Dialog title="Import Into Slides" size="wide" className="slide-import" busy={!!busy} onClose={onClose}>
        <div className="si-body">
          <div className="si-list">
            <div className="si-tools">
              <label className="search-field"><Search size={13} /><input className="input" type="search" aria-label="Search file names" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" /></label>
              <label className="btn"><Upload size={13} /> Upload<input type="file" hidden accept=".html,.htm,.md,.markdown,.txt,image/png,image/jpeg,image/webp" onChange={(e) => { if (e.target.files) upload(e.target.files); e.target.value = ""; }} /></label>
            </div>
            <FormError>{noList}</FormError>
            {!list && !noList && <Loading label="Looking…" />}
            {best && row(best, true)}
            {groups.map(([where, items]) => { const rest = items.filter((x) => x !== best); return rest.length > 0 && (
              <div key={where}>
                <div className="label si-group">{where}</div>
                {rest.map((x) => row(x))}
              </div>
            ); })}
            {list && !list.sources.length && <EmptyLine>{q ? `Nothing here matches “${q}”.` : `No decks, notes or pictures in this video's folder${list.libraries.length ? ` or ${list.libraries.map((l) => l.name).join(", ")}` : ""} yet.`}</EmptyLine>}
            {list?.libraries.some((l) => !l.online) && <div className="alert-text small">Offline: {list.libraries.filter((l) => !l.online).map((l) => l.name).join(", ")}</div>}
          </div>

          <div className="si-detail">
            {!pick ? <EmptyLine>A deck comes in as designed, notes become a first draft, a picture becomes a slide.</EmptyLine> : (
              <>
                <div className="list-row-main"><span className="list-row-title">{pick.name}</span><span className="list-row-meta" title={pick.src !== "asset" ? pick.rel : undefined}>{[pick.where, peek?.slides != null && `${peek.slides} slide${peek.slides === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}</span></div>
                {pick.kind === "deck" && (peek ? peek.labels.length > 0 && <ol className="si-peek">{peek.labels.slice(0, 40).map((l, i) => <li key={i}>{l}</li>)}</ol> : !err && <Loading label="Reading the deck…" />)}
                {deck && (
                  <Seg label="Where the slides go" value={into} onChange={setInto} options={[
                    { id: "this", label: `After slide ${at + 1}`, title: `Into “${deck.title}”` },
                    { id: "new", label: "New deck" },
                  ]} />
                )}
                {pick.kind === "deck" && <>
                  <Button kind="primary" disabled={!!busy || peek?.slides === 0} icon={<FileCode2 size={13} />} onClick={() => run("exact")}>Import as designed</Button>
                  <span className="field-hint">With its speaker notes. Only the notes can be changed here.</span>
                  {helper("Or have it rebuilt")}
                  <Button disabled={!!busy} icon={<Sparkles size={13} />} onClick={() => run("editable")}>Rebuild as editable slides</Button>
                </>}
                {pick.kind === "notes" && <>{helper("Who drafts it")}<Button kind="primary" disabled={!!busy} icon={<Sparkles size={13} />} onClick={() => run("draft")}>Draft slides from this</Button></>}
                {pick.kind === "image" && <Button kind="primary" disabled={!!busy} icon={<ImageIcon size={13} />} onClick={() => run("picture")}>Add as a slide</Button>}
              </>
            )}
            <FormError>{err}</FormError>
            {lost && <Button icon={<RotateCcw size={13} />} onClick={again}>Try again</Button>}
            {busy && <div className="banner" role="status"><Loader2 size={13} className="spin" /> {busy}</div>}
          </div>
        </div>
    </Dialog>
  );
}
