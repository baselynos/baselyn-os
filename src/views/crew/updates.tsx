// Crew → Updates: what the agents got done and noticed, in one list, newest first. It reads the channels' posts
// (server/channels.ts `updates`); a check that says the same thing all day is one row. What was on the page is read.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCheck, ExternalLink, Hash, MessageSquare, MoreHorizontal } from "lucide-react";
import { Button, Empty, EmptyLine, IconButton, LinkButton, Loading, Markdown, Menu, PageHead, Portrait, Sec } from "../../components/ui";
import { openMenuFrom } from "../../components/ContextMenu";
import { api, post } from "../../lib/api";
import { isDemo, onDemoChange } from "../../lib/demo-mode";
import { useData } from "../../lib/data";
import { agentId, VIEW_ONLY } from "../../lib/instance";
import { toast, useStore } from "../../lib/store";
import { bodyOf, byDay, dayName, fold, gist, headline, placesOf, type Update, type UpdateRow, type Updates, waitingOn } from "../../lib/crew-updates";
import { useProfiles } from "../comms";
import { HERE, whenClock } from "../crew-when";

const PAGE = 40;
const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

export function UpdatesMain() {
  const { d } = useStore();
  const { agents } = useData();
  const prof = useProfiles();
  const [got, setGot] = useState<Updates | null>(null);
  const [failed, setFailed] = useState(false);
  const [from, setFrom] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isNew = useRef(new Set<string>()), asked = useRef(new Map<string, Update>()), told = useRef(new Set<string>()), ask = useRef(0); // (what was new, or needed the owner, when the page opened stays so while it's open)

  const url = (next?: string) => `/os/api/channels/updates?limit=${PAGE}${from ? `&channel=${from}` : ""}${next ? `&next=${encodeURIComponent(next)}` : ""}`;
  const load = useCallback(async (next?: string) => {
    const n = ++ask.current, demo = isDemo();
    try {
      const r = await api<Updates>(url(next));
      if (n !== ask.current || demo !== isDemo()) return;
      r.posts.forEach((p) => { if (p.fresh) isNew.current.add(p.id); });
      waitingOn(r).forEach((p) => asked.current.set(p.id, p));
      setFailed(false);
      setGot((had) => {
        if (next && had) return { ...had, posts: [...had.posts, ...r.posts], next: r.next };
        // asked again while older ones are open: those stay under the new first page (it reaches them, or they're asked for again)
        const last = r.posts.at(-1)?.id, at = had && r.next ? had.posts.findIndex((p) => p.id === last) : -1;
        return at < 0 ? r : { ...r, posts: [...r.posts, ...had!.posts.slice(at + 1)], next: had!.next };
      });
    } catch { if (n === ask.current) setFailed(true); }
  }, [from]);
  useEffect(() => { setGot(null); void load(); }, [load]);
  // read once it's drawn on a page somebody has in front of them, and only what's on it: a channel with more unread than
  // that stays unread from there up (Show Older reaches them, or Mark All Read)
  useEffect(() => {
    if (!got || isDemo() || VIEW_ONLY || document.visibilityState !== "visible") return;
    const seen = placesOf([...asked.current.values(), ...got.posts]), news = Object.entries(seen).flatMap(([id, at]) => at.map((n) => `${id}.${n}`));
    if (news.every((x) => told.current.has(x))) return;
    news.forEach((x) => told.current.add(x));
    void post("/os/api/channels/updates/seen", { seen }).catch(() => news.forEach((x) => told.current.delete(x)));
  }, [got]);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { clearTimeout(t); t = setTimeout(() => void load(), 600); }, back = () => { if (document.visibilityState === "visible") soon(); };
    addEventListener("channels-live", soon); addEventListener("notify-hello", soon); document.addEventListener("visibilitychange", back);
    const demo = onDemoChange(() => { asked.current.clear(); setGot(null); soon(); });
    return () => { clearTimeout(t); removeEventListener("channels-live", soon); removeEventListener("notify-hello", soon); document.removeEventListener("visibilitychange", back); demo(); };
  }, [load]);

  const waits = useMemo(() => fold([...asked.current.values()].filter((p) => got && (!from || p.channel === from)).sort((a, b) => b.at.localeCompare(a.at))), [got, from]);
  const days = useMemo(() => byDay((got?.posts ?? []).filter((p) => !asked.current.has(p.id)), HERE), [got]); // (what's under Needs You isn't said twice)
  const sources = got?.sources ?? [], name = sources.find((x) => x.id === from)?.name;
  const nameOf = (p: Update) => agents.find((a) => a.id === p.by)?.name ?? p.byName;
  const about = (p: Update) => {
    const to = prof?.profiles.find((x) => agentId(x.id) === p.by)?.id ?? prof?.profiles[0]?.id;
    if (to) d({ type: "crewDraft", profile: to, text: `About this update, "${headline(p)}" (${dayName(p.at, Date.now(), HERE)}, ${whenClock(p.at)}):\n\n${p.body.trim().slice(0, 1500).split("\n").map((l) => `> ${l}`).join("\n")}\n\n` });
  };
  const older = async () => { setBusy(true); try { await load(got?.next ?? undefined); } finally { setBusy(false); } };

  const unread = Object.keys(got?.tops ?? {}).length > 0;
  const allRead = async () => {
    try { await post("/os/api/channels/updates/seen", { upTo: got?.tops ?? {} }); isNew.current.clear(); await load(); toast(d, name ? `${title(name)} is all read` : "Every update is read"); }
    catch { toast(d, "Couldn't mark them read. Try again in a moment.", true); }
  };

  const row = ({ post: newest, earlier }: UpdateRow, waits = false) => {
    // (the one being read stays on screen when a newer one comes in over it)
    const all = [newest, ...earlier], reading = all.find((x) => x.id === openId), open = !!reading, p = reading ?? newest;
    const day = dayName(p.at, Date.now(), HERE), at = (x: Update) => `${waits && dayName(x.at, Date.now(), HERE) !== "Today" ? `${dayName(x.at, Date.now(), HERE)}, ` : ""}${whenClock(x.at)}`;
    return (
      <article key={newest.id} className={`up-row ${open ? "open" : ""}`}>
        <span className="crew-face"><Portrait id={p.by} name={nameOf(p)} /></span>
        <div className="up-main">
          <button type="button" className="up-open" aria-expanded={open} onClick={() => setOpenId(open ? null : p.id)}>
            <span className="up-top"><span>{nameOf(p)} · {title(p.source)}</span><span className="up-at num">{at(p)}</span></span>
            <span className="up-title">{waits ? <span className="cm-dot needs" role="img" aria-label="Needs you" /> : all.some((x) => isNew.current.has(x.id)) && <span className="cm-dot" role="img" aria-label="New" />}{headline(p)}</span>
            {!open && <span className="up-gist">{gist(p)}</span>}
            {earlier.length > 0 && !open && <span className="up-again">{waits ? `Asked ${all.length} times` : `${all.length} times ${day === "Today" ? "today" : "that day"}`}</span>}
          </button>
          {open && <>
            {earlier.length > 0 && <div className="up-times" role="group" aria-label="Every time it said this">{all.map((x) => <Button key={x.id} size="sm" kind="ghost" pressed={x.id === p.id} pressedLook="plain" onClick={() => setOpenId(x.id)}>{at(x)}</Button>)}</div>}
            <div className="up-body"><Markdown source={bodyOf(p)} webOnly /></div>
            {p.links.length > 0 && <p className="up-links">{p.links.map((l) => <LinkButton key={l.url} href={l.url} target="_blank" rel="noreferrer noopener">{l.label || l.url} <ExternalLink size={12} /></LinkButton>)}</p>}
            {!VIEW_ONLY && <Button className="up-ask" icon={<MessageSquare size={14} />} onClick={() => about(p)}>Ask About It</Button>}
          </>}
        </div>
      </article>
    );
  };

  return (
    <div className="page narrow up-page">
      <PageHead title="Updates" help="What your agents got done and noticed. Press one to read all of it. The same check saying the same thing all day is one line; press it, then a time, to read each one." actions={<>
        {sources.length > 1 && <Menu caret align="end" label="Which updates" text={name ? title(name) : "Everything"} items={() => [
          { label: "Everything", on: !from, onClick: () => setFrom(null) }, "sep", ...sources.map((x) => ({ label: title(x.name), on: x.id === from, onClick: () => setFrom(x.id) }))]} />}
        <IconButton label="More" aria-haspopup="menu" icon={<MoreHorizontal size={16} />} onClick={(e) => openMenuFrom(e.currentTarget, [
          ...(!VIEW_ONLY && !isDemo() && unread ? [{ label: "Mark All Read", icon: <CheckCheck size={13} />, onClick: () => void allRead() }] : []),
          { label: "Open Channels", icon: <Hash size={13} />, onClick: () => d({ type: "crew", mode: "channel" }) }], undefined, "end")} />
      </>} />
      {failed && <div className="banner alert">Updates can't be reached right now. <Button size="sm" onClick={() => void load()}>Try Again</Button></div>}
      {!got && !failed && <Loading label="Loading updates…" />}
      {got && !got.posts.length && (from ? <EmptyLine>Nothing here yet.</EmptyLine> : <Empty title="Nothing Yet">When an agent finishes something or notices something, it shows here.</Empty>)}
      {waits.length > 0 && <section className="up-day waits"><Sec label="Needs You" />{waits.map((r) => row(r, true))}</section>}
      {days.map(({ day, rows }) => <section key={day} className="up-day"><Sec label={dayName(rows[0].post.at, Date.now(), HERE)} />{rows.map((r) => row(r))}</section>)}
      {got?.next && <Button className="sv-more" disabled={busy} onClick={() => void older()}>{busy ? "Loading…" : "Show Older"}</Button>}
    </div>
  );
}
