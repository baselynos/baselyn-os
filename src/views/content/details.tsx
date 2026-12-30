// The plan, the brief and what goes on YouTube: sources, title ideas, thumbnails, description, tags, the live link.
import { useEffect, useRef, useState } from "react";
import { ExternalLink, Plus, X } from "lucide-react";
import { put, type Fields, type Project, type ProjectDetail } from "../../lib/api";
import { toast, useStore } from "../../lib/store";
import { demoNet } from "../../lib/demo-mode";
import { Button, EmptyLine, Field, IconButton, Sec } from "../../components/ui";
import { AssetThumb } from "./common";
import { DownloadButton } from "./youtube";
import { useProjectEdit } from "./project-edit";

export function DetailsTab({ detail, changed }: { detail: ProjectDetail; changed: (d?: Partial<ProjectDetail>) => void }) {
  const { d } = useStore();
  const p = detail.project;
  const [f, setF] = useState<Fields>(p.fields);
  const pending = useRef<Partial<Fields>>({});
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => { if (!Object.keys(pending.current).length) setF(p.fields); }, [p.updatedAt]);
  const flush = async () => {
    const fields = pending.current;
    pending.current = {};
    if (!Object.keys(fields).length || demoNet()) return; // demo: the fields change on screen only
    try { changed({ project: await put<Project>(`/os/api/content/${p.id}`, { fields }) }); } catch (e: any) { toast(d, e.message, true); }
  };
  useEffect(() => () => { clearTimeout(timer.current); flush(); }, []);
  const set = <K extends keyof Fields>(k: K, v: Fields[K], now = false) => {
    setF((x) => ({ ...x, [k]: v }));
    pending.current[k] = v;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, now ? 0 : 800);
  };
  const area = (k: "topic" | "outcome" | "context" | "constraints" | "notes", label: string, help: string, rows = 2) => (
    <Field label={<>{label}{help && <span className="help">{help}</span>}</>}><textarea className="textarea" rows={rows} value={f[k] ?? ""} onChange={(e) => set(k, e.target.value)} /></Field>
  );
  const images = detail.assets.filter((a) => a.kind === "image");
  const thumbs = f.thumbnails ?? {};
  const [newTitle, setNewTitle] = useState("");
  const [src, setSrc] = useState({ url: "", title: "" });
  const tagsText = (f.tags ?? []).join(", ");
  const tagChars = (f.tags ?? []).join(",").length, descChars = f.description?.length ?? 0;
  const addTitle = () => { set("titles", [...(f.titles ?? []), newTitle.trim()], true); setNewTitle(""); };
  const addSource = () => { set("sources", [...(f.sources ?? []), { url: src.url.trim(), title: src.title.trim() }], true); setSrc({ url: "", title: "" }); };

  return (
    <div className="details">
      <div>
        <Plan p={p} />

        <Sec label="Brief" />
        {area("topic", "Topic", "")}
        {area("outcome", "Outcome", "What the viewer walks away with.")}
        {area("context", "Context", "What they need to know, and what already exists.", 3)}
        {area("constraints", "Limits", "Length, format, anything it has to follow.")}
        {area("notes", "Notes", "", 3)}

        <Sec label="Sources" />
        {!!f.sources?.length && <div className="panel">{f.sources.map((s, i) => (
          <div key={s.url} className="list-row">
            <a className="list-row-main" href={s.url} target="_blank" rel="noreferrer noopener"><span className="list-row-title">{s.title || s.url}</span><span className="list-row-meta">{safeHost(s.url)}</span></a>
            <span className="row-acts">
              <DownloadButton url={s.url} />
              <IconButton label="Remove this source" onClick={() => set("sources", (f.sources ?? []).filter((_, j) => j !== i), true)} icon={<X size={12} />} />
            </span>
          </div>
        ))}</div>}
        <div className="add-line">
          <input className="input" aria-label="Link" placeholder="Paste a link" value={src.url} onChange={(e) => setSrc({ ...src, url: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter" && src.url.trim()) addSource(); }} />
          {src.url.trim() && <input className="input" aria-label="What it is" placeholder="What it is (optional)" value={src.title} onChange={(e) => setSrc({ ...src, title: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") addSource(); }} />}
          <IconButton label="Add the source" disabled={!src.url.trim()} onClick={addSource} icon={<Plus size={14} />} />
        </div>
      </div>

      <div>
        <Sec label="Title" help="The ideas for its name on YouTube, which shows about 70 characters. The ticked one is used." />
        {!!f.titles?.length && <div className="panel">{f.titles.map((t, i) => (
          <div key={i} className="list-row">
            <label className="title-pick"><input type="radio" name="yt-title" checked={f.title === t} onChange={() => set("title", t, true)} /><span className="list-row-title">{t}</span></label>
            {t.length > 70 && <span className="need-state alert" title="YouTube shows about 70">{t.length} characters</span>}
            <span className="row-acts"><IconButton label="Remove this title" onClick={() => set("titles", (f.titles ?? []).filter((_, j) => j !== i), true)} icon={<X size={12} />} /></span>
          </div>
        ))}</div>}
        <div className="add-line">
          <input className="input" aria-label="A title idea" placeholder="Add a title idea" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && newTitle.trim()) addTitle(); }} />
          <IconButton label="Add the title" disabled={!newTitle.trim()} onClick={addTitle} icon={<Plus size={14} />} />
        </div>

        <Sec label="Thumbnail" help="Two to compare side by side, big and at the size YouTube's sidebar shows. It's only a look in here: run YouTube's own test in YouTube Studio once the video is up." />
        {images.length ? <div className="thumb-ab">
          {(["a", "b"] as const).map((slot) => {
            const a = detail.assets.find((x) => x.id === thumbs[slot]), name = slot.toUpperCase();
            return (
              <div key={slot} className="ab">
                <div className="ab-big">{a ? <AssetThumb a={a} w={640} /> : <span className="dim small">None picked</span>}</div>
                <div className="ab-bar">
                  {a && <span className="ab-small" title="At the sidebar's size"><AssetThumb a={a} w={200} /></span>}
                  <select className="select" aria-label={`Picture ${name}`} value={thumbs[slot] ?? ""} onChange={(e) => set("thumbnails", { ...thumbs, [slot]: e.target.value || null }, true)}>
                    <option value="">Choose a picture</option>
                    {images.map((im) => <option key={im.id} value={im.id}>{im.name}</option>)}
                  </select>
                  <Button size="sm" pressed={thumbs.chosen === slot} disabled={!a} onClick={() => set("thumbnails", { ...thumbs, chosen: slot }, true)}>{thumbs.chosen === slot ? "Using it" : "Use it"}</Button>
                </div>
              </div>
            );
          })}
        </div> : <EmptyLine>No pictures yet. Upload thumbnail ideas in Media.</EmptyLine>}

        <Sec label="On YouTube" />
        <Field label="Description" error={descChars > 5000 ? `${descChars} characters. YouTube takes 5,000.` : undefined}>
          <textarea className="textarea" rows={7} value={f.description ?? ""} onChange={(e) => set("description", e.target.value)} /></Field>
        <Field label={<>Tags<span className="help">Commas between them. YouTube takes 500 characters in all.</span></>} error={tagChars > 500 ? `${tagChars} characters. YouTube takes 500.` : undefined}>
          <input className="input" defaultValue={tagsText} key={tagsText} onBlur={(e) => set("tags", e.target.value.split(",").map((t) => t.trim()).filter(Boolean), true)} /></Field>
        <Field label="Link, once it's live">
          <span className="add-line">
            <input className="input" aria-label="Link, once it's live" placeholder="https://youtu.be/…" defaultValue={f.publishedUrl ?? ""} key={f.publishedUrl ?? ""} onBlur={(e) => e.target.value !== (f.publishedUrl ?? "") && set("publishedUrl", e.target.value.trim(), true)} />
            {f.publishedUrl && <a className="icon-btn" href={f.publishedUrl} target="_blank" rel="noreferrer noopener" aria-label="Open the video on YouTube" title="Open the video on YouTube"><ExternalLink size={13} /></a>}
          </span></Field>
      </div>
    </div>
  );
}

// Where the video stands: the same fields the page's head shows in one line, saved the same way
function Plan({ p }: { p: Project }) {
  const { draft, set, setField } = useProjectEdit(p);
  return (
    <>
      <Sec label="Plan" />
      <Field label="Next step"><input className="input" value={draft.nextAction} onChange={(e) => set("nextAction", e.target.value)} /></Field>
      <Field label="Blocked by"><input className="input" value={draft.blocker} placeholder="Nothing" onChange={(e) => set("blocker", e.target.value)} /></Field>
      <div className="field-row vid-plan">
        <Field label="Waiting on"><input className="input" value={draft.waitingOn} onChange={(e) => set("waitingOn", e.target.value)} /></Field>
        <Field label="Ship date"><input type="date" className="input" value={draft.fields.shipDate ?? ""} onChange={(e) => setField("shipDate", e.target.value || null, true)} /></Field>
        <Field label={<>Code<span className="help">Its short number, used in its folder and file names.</span></>}><input className="input mono" value={draft.code} onChange={(e) => set("code", e.target.value)} /></Field>
      </div>
    </>
  );
}

function safeHost(u: string) { try { return new URL(u).host; } catch { return ""; } }
