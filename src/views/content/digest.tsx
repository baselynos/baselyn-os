// Jade's Daily Digest — what she delivered each morning, as cards with previews. Stored runs, not a live feed.
import { useEffect, useMemo, useState } from "react";
import { Bookmark, BookmarkCheck, Clock, ExternalLink, Search } from "lucide-react";
import { api, post, type Idea, type Preview } from "../../lib/api";
import { stock } from "../../lib/instance";
import { DIGEST_TAG, shelfOf } from "../../lib/ideas";
import { toast, useStore } from "../../lib/store";
import { Button, EmptyLine, Field, IconButton, Loading, PageHead, Sec, Seg } from "../../components/ui";
import { Dialog } from "../../components/Dialog";
import { FormError } from "../form-error";
import { FilterButton } from "./common";
import { Thumb, hostOf, metaLine } from "./linkcard";
import "./content.css";

type Item = { n: number; title: string; summary: string; links: { text: string; url: string }[]; url: string; preview: Preview | null };
type Run = { file: string; date: string; ranAt: string; state: "ok" | "silent" | "failed" | "empty"; headline: string; intro: string; taste: string; skip: string; items: Item[] };
type Data = { configured: boolean; available: boolean; dir: string; name: string; runs: Run[] };

export function DigestView() {
  const { d } = useStore();
  const [data, setData] = useState<Data | null>(null);
  const [saved, setSaved] = useState<Map<string, Idea>>(new Map());
  const [q, setQ] = useState("");
  const [days, setDays] = useState(14);
  const [open, setOpen] = useState<{ run: Run; it: Item } | null>(null);
  const load = () => api<Data>(`/os/api/content/digest?limit=${days}`).then(setData).catch((e) => toast(d, e.message, true));
  useEffect(() => { load(); }, [days]);
  useEffect(() => { api<Idea[]>("/os/api/content/ideas").then((xs) => setSaved(new Map(xs.filter((x) => x.url).map((x) => [x.url, x])))).catch(() => {}); }, []);
  // thumbnails are fetched in the background the first time; look again shortly while any are missing
  const missing = data?.runs.some((r) => r.items.some((i) => i.url && !i.preview));
  useEffect(() => { if (!missing) return; const t = setTimeout(load, 3000); return () => clearTimeout(t); }, [data]);

  const save = async (run: Run, it: Item, queue: boolean, fail = (words: string) => toast(d, words, true)) => {
    const others = it.links.slice(1).map((l) => `${l.text}: ${l.url}`).join("\n");
    try {
      const idea = await post<Idea>("/os/api/content/ideas", {
        url: it.url, title: it.preview?.title || it.title, queue, source: "digest", tags: [DIGEST_TAG],
        note: [it.summary, others, `From ${data?.name ?? stock("Jade's digest", "Daily Digest")}, ${run.date} (pick ${it.n}).`].filter(Boolean).join("\n\n"),
      });
      setSaved((m) => new Map(m).set(idea.url, idea));
      toast(d, queue ? "Added to Watch Later" : "Saved to Ideas");
    } catch (e: any) { fail(e.message); }
  };

  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (it: Item) => !terms.length || terms.every((t) => [it.title, it.summary, it.preview?.title, it.preview?.description, it.preview?.site, it.preview?.author, ...it.links.map((l) => `${l.text} ${l.url}`)].filter(Boolean).join(" ").toLowerCase().includes(t));
  const runs = useMemo(() => (data?.runs ?? []).map((r) => ({ ...r, items: r.items.filter(hit) })).filter((r) => !terms.length || r.items.length), [data, q]);

  const kept = (url: string) => { const had = saved.get(url); return had && shelfOf(had) !== "old" ? had : undefined; }; // (one in Old can be added again)
  const video = (it: Item) => it.preview?.kind === "youtube";
  const day = (r: Run) => new Date(r.date + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const at = (r: Run) => (r.ranAt ? `Delivered ${new Date(r.ranAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}. ` : "");
  const none: Record<Run["state"], string> = { ok: "", failed: "This morning's run failed.", silent: "Nothing new that day.", empty: "No picks that day." };
  return (
    <div className="page digest">
      <PageHead title={data?.name || stock("Jade's Digest", "Daily Digest")} help="What came in each morning, kept as it was delivered. Open a pick to read why it's there." />
      <div className="find-bar">
        <label className="search-field"><Search size={13} /><input className="input" type="search" aria-label="Search the digest" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search every day's picks" /></label>
        <FilterButton on={days === 14 ? 0 : 1}><Field label="How many days back"><Seg label="How many days back" value={String(days)} onChange={(v) => setDays(Number(v))} options={["7", "14", "30", "60"].map((n) => ({ id: n, label: n }))} /></Field></FilterButton>
      </div>
      {!data && <Loading label="Reading the digest…" />}
      {data && !data.configured && <EmptyLine>No digest is set up on this OS.</EmptyLine>}
      {data?.configured && !data.available && <div className="banner alert"><span>The digest folder can't be reached right now.<span className="help code">{data.dir}</span></span></div>}
      {runs.map((r) => (
        <section key={r.file}>
          <Sec label={day(r)} help={`${at(r)}${r.intro}${r.taste ? ` ${r.taste}` : ""}`} />
          {!r.items.length ? <EmptyLine>{r.state === "failed" ? <span className="alert-text">{none.failed}</span> : none[r.state]}</EmptyLine> : <div className="card-grid">
            {r.items.map((it) => {
              const idea = kept(it.url), queue = video(it);
              return (
                <article key={it.n} className="lc-card row-hover">
                  <button type="button" className="lc-open" onClick={() => setOpen({ run: r, it })}>
                    <Thumb p={it.preview} url={it.url} />
                    <span className="lc-words"><span className="list-row-title">{it.title}</span><span className="list-row-meta">{it.summary || it.preview?.description || hostOf(it.url)}</span></span>
                  </button>
                  {idea ? <span className="lc-mark" title={idea.queue ? "In Watch Later" : "Saved"}>{idea.queue ? <Clock size={13} aria-label="In Watch Later" /> : <BookmarkCheck size={13} aria-label="Saved" />}</span>
                    : it.url && <span className="row-acts lc-mark"><IconButton label={queue ? "Watch later" : "Save"} icon={queue ? <Clock size={14} /> : <Bookmark size={14} />} onClick={() => save(r, it, queue)} /></span>}
                </article>
              );
            })}
          </div>}
        </section>
      ))}
      {data?.available && !runs.length && <EmptyLine>{terms.length ? "No picks match." : "Nothing delivered yet."}</EmptyLine>}
      {open && <Pick it={open.it} idea={kept(open.it.url)} video={video(open.it)} onSave={(queue, fail) => save(open.run, open.it, queue, fail)} onClose={() => setOpen(null)} />}
    </div>
  );
}

// One pick, whole: the picture, why it was picked, what the page says about itself and every link that came with it
function Pick({ it, idea, video, onSave, onClose }: { it: Item; idea?: Idea; video: boolean; onSave: (queue: boolean, fail: (words: string) => void) => void; onClose: () => void }) {
  const [err, setErr] = useState(""); // said in the window: a toast is drawn under it
  const keep = (queue: boolean) => { setErr(""); onSave(queue, setErr); };
  const p = it.preview, others = it.links.filter((l) => l.url !== it.url);
  return (
    <Dialog title={it.title} onClose={onClose} footer={<>
      {idea ? <span className="dim small">{idea.queue ? "In Watch Later" : "Saved to Ideas"}</span> : it.url ? <>
        {video && <Button kind="ghost" icon={<Bookmark size={13} />} onClick={() => keep(false)}>Just save</Button>}
        <Button icon={video ? <Clock size={13} /> : <Bookmark size={13} />} onClick={() => keep(video)}>{video ? "Watch later" : "Save"}</Button>
      </> : <span className="dim small">No link was given</span>}
      {it.url && <a className="btn primary" href={it.url} target="_blank" rel="noreferrer noopener"><ExternalLink size={13} /> Open</a>}
    </>}>
      <div className="dg-pick">
        <Thumb p={p} url={it.url} />
        {it.summary && <p>{it.summary}</p>}
        {p?.description && p.description !== it.summary && <p className="dim">{p.description}</p>}
        <p className="list-row-meta">{[p?.site || hostOf(it.url), metaLine(p)].filter(Boolean).join(" · ")}</p>
        {others.map((l) => <a key={l.url} className="small" href={l.url} target="_blank" rel="noreferrer noopener">{l.text} <ExternalLink size={10} /></a>)}
        <FormError>{err}</FormError>
      </div>
    </Dialog>
  );
}
