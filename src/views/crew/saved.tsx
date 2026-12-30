// Crew → Saved: paste a link to anything worth copying (a Reel, a post, a video) and it stays here with its picture. Press
// one to have an agent make one like it, or to ask about it. The links are Content's ideas (src/views/content/ideas.tsx).
import { useEffect, useMemo, useRef, useState } from "react";
import { Archive, Clapperboard, Clock, Copy, ExternalLink, Link2, Loader2, MoreHorizontal, Search } from "lucide-react";
import { Button, copyText, Empty, EmptyLine, IconButton, LinkButton, Loading, PageHead, Tabs } from "../../components/ui";
import { SidePanel } from "../../components/Dialog";
import { openMenuFrom } from "../../components/ContextMenu";
import { patch, post, type Idea } from "../../lib/api";
import { draftKey, useDraft } from "../../lib/drafts";
import { ago } from "../../lib/format";
import { appOf, appsIn, linksIn, savedLine, savedLinks, savedName, type SavedApp } from "../../lib/saved-links";
import { toast, useStore } from "../../lib/store";
import { who } from "../content/common";
import { IdeaNote, useIdeas } from "../content/ideas";
import { Thumb } from "../content/linkcard";
import { NewProjectDialog } from "../content/new-project";

const PAGE = 24, FIND_FROM = 13;

export function SavedMain() {
  const { d } = useStore();
  const { ideas, reload, setIdeas } = useIdeas();
  const [text, setText] = useDraft(draftKey("crew", "saved"), "");
  const [app, setApp] = useState<SavedApp | "all">("all");
  const [q, setQ] = useState("");
  const [most, setMost] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [video, setVideo] = useState<Idea | null>(null);

  const all = useMemo(() => savedLinks(ideas ?? [], location.hostname), [ideas]), apps = useMemo(() => appsIn(all), [all]);
  const at = app !== "all" && apps.includes(app) ? app : "all"; // (its last one was put away)
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = all.filter((i) => (at === "all" || appOf(i.url) === at)
    && words.every((w) => [savedName(i), savedLine(i), i.title, i.note, i.tags.join(" "), i.url].join(" ").toLowerCase().includes(w)));
  const open = all.find((i) => i.id === openId) ?? null;

  const save = async (typed: string) => {
    const links = linksIn(typed);
    if (!links.length) return toast(d, "That isn't a link. Copy the link in the app, then paste it here.", true);
    setBusy(true);
    try {
      const r = await post<{ added: Idea[]; skipped: string[] }>("/os/api/content/ideas/paste", { text: links.join("\n") });
      toast(d, !r.added.length ? (r.skipped.length === 1 ? "You already have that one." : "You already have those.") : r.added.length === 1 ? "Saved." : `Saved ${r.added.length} links.`);
      setText(""); setApp("all"); setQ("");
      if (!r.added.length && r.skipped.length === 1) setOpenId(all.find((i) => i.url === r.skipped[0])?.id ?? null);
      reload();
    } catch (e: any) { toast(d, e.message, true); } finally { setBusy(false); }
  };
  // ⌘V anywhere on the page, outside a box, saves the link that was copied
  const saver = useRef(save);
  saver.current = save;
  useEffect(() => {
    const on = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable], dialog")) return;
      const got = e.clipboardData?.getData("text") ?? "";
      if (linksIn(got).length) { e.preventDefault(); void saver.current(got); }
    };
    document.addEventListener("paste", on);
    return () => document.removeEventListener("paste", on);
  }, []);
  const change = async (i: Idea, body: object, next: Partial<Idea> | null, said: string) => {
    setIdeas((xs) => (next ? xs?.map((x) => (x.id === i.id ? { ...x, ...next } : x)) : xs?.filter((x) => x.id !== i.id)) ?? null);
    try { await patch(`/os/api/content/ideas/${i.id}`, body); toast(d, said); } catch (e: any) { toast(d, e.message, true); }
    reload();
  };

  return (
    <div className="page sv-page">
      <PageHead title="Saved" help="Posts, videos and pages worth copying. Copy a link in any app and paste it here, anywhere on this page. Press one to have an agent make one like it." />
      <form className="sv-paste" onSubmit={(e) => { e.preventDefault(); void save(text); }}>
        <label className="search-field"><Link2 size={16} />
          <input data-draft="" className="input lg" aria-label="Paste a link" placeholder="Paste a link from Instagram, X, TikTok or YouTube" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <Button type="submit" size="lg" disabled={busy || !text.trim()} icon={busy ? <Loader2 size={14} className="spin" /> : undefined}>Save</Button>
      </form>
      {!ideas ? <Loading label="Loading what you saved…" /> : !all.length ? <Empty title="Nothing Saved Yet">See something you like? Copy its link and paste it above.</Empty> : <>
        <div className="sv-find">
          {apps.length > 1 ? <Tabs flush label="Where it's from" value={at} onChange={(v) => { setApp(v); setMost(PAGE); }} items={[{ id: "all" as const, label: "All" }, ...apps.map((id) => ({ id, label: id }))]} /> : <span />}
          {all.length >= FIND_FROM && <label className="search-field"><Search size={13} /><input className="input" type="search" aria-label="Search what you saved" placeholder="Search" value={q} onChange={(e) => { setQ(e.target.value); setMost(PAGE); }} /></label>}
        </div>
        <div className="sv-wall">
          {found.slice(0, most).map((i) => (
            <button key={i.id} type="button" className="sv-item" aria-pressed={i.id === openId} onClick={() => setOpenId(i.id)}>
              <Thumb p={i.preview} url={i.url} />
              <span className="sv-name">{savedName(i)}</span>
              <span className="sv-line ellipsis">{savedLine(i)}</span>
            </button>
          ))}
        </div>
        {!found.length && <EmptyLine>Nothing saved matches that.</EmptyLine>}
        {found.length > most && <Button className="sv-more" onClick={() => setMost((n) => n + PAGE)}>Show {Math.min(PAGE, found.length - most)} More</Button>}
      </>}
      {open && <Opened key={open.id} i={open} onClose={() => setOpenId(null)} onVideo={() => setVideo(open)} change={change} />}
      {video && <NewProjectDialog fromIdea={video} onClose={() => { setVideo(null); reload(); }} />}
    </div>
  );
}

function Opened({ i, onClose, onVideo, change }: { i: Idea; onClose: () => void; onVideo: () => void; change: (i: Idea, body: object, next: Partial<Idea> | null, said: string) => void }) {
  const { s, d } = useStore();
  const name = savedName(i), app = appOf(i.url), note = i.note && i.note !== i.title ? i.note : "";
  // an agent gets it as a new chat with the words typed in: nothing goes until the owner sends it, and To: picks who
  const ask = (text: string) => d({ type: "crewDraft", profile: s.commsProfile, text });
  return (
    <SidePanel backdrop className="sv-panel" title={app === "Other" ? "Saved" : app} onClose={onClose} actions={
      <IconButton label="More" aria-haspopup="menu" icon={<MoreHorizontal size={16} />} onClick={(e) => openMenuFrom(e.currentTarget, [
        { label: "Copy the Link", icon: <Copy size={13} />, onClick: () => { void copyText(i.url).then((ok) => toast(d, ok ? "Copied." : "It wouldn't copy. Open it and copy it there.", !ok)); } },
        ...(i.preview?.kind === "youtube" && !i.queue ? [{ label: "Put on Watch Later", icon: <Clock size={13} />, onClick: () => change(i, { queue: true }, { queue: true }, "On Watch Later.") }] : []),
        { label: "Start a Video From It", icon: <Clapperboard size={13} />, onClick: onVideo },
        "sep",
        { label: "Archive", icon: <Archive size={13} />, onClick: () => { onClose(); change(i, { archived: true }, null, "Archived."); } },
      ], name, "end")} />}>
      <a className="sv-big" href={i.url} target="_blank" rel="noreferrer noopener" aria-label={`Open it${app === "Other" ? "" : ` on ${app}`}`}><Thumb p={i.preview} url={i.url} /></a>
      <p className="sv-title">{name}</p>
      <p className="sv-line">{savedLine(i)}</p>
      <div className="sv-acts">
        <Button size="lg" onClick={() => ask(`Make one like this for me: ${i.url}\n\nWhat I like about it: `)}>Make One Like This</Button>
        <Button size="lg" kind="ghost" onClick={() => ask(`${i.url}\n\n`)}>Ask About It</Button>
      </div>
      {i.takeaway && i.takeawayState === "done" && <IdeaNote text={i.takeaway} big />}
      {note && <IdeaNote text={note} big />}
      <p className="sv-foot"><LinkButton href={i.url} target="_blank" rel="noreferrer noopener">Open It{app === "Other" ? "" : ` on ${app}`} <ExternalLink size={12} /></LinkButton><span>Saved {ago(i.createdAt)}{i.createdBy === "bruce" ? "" : ` by ${who(i.createdBy)}`}</span></p>
    </SidePanel>
  );
}
