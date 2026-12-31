// Help: "Where do I…?" Every answer is a few numbered steps that name the exact button, a "Take me there" button, and
// the how-to video beside it when one's been made (tutorials/make.ts, read from the Library by server/help.ts, so a new
// video shows up with no code change). The answers are data (lib/help-topics.ts) and this OS only shows the ones for
// areas it has and for the person signed in; lib/help.ts words each step for the screen it's read on.
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Bell, ChevronRight, CircleHelp, Ellipsis, PanelLeft, Play, Search, X, type LucideIcon } from "lucide-react";
import { navIcon, VIEW_ICON } from "../shell/Chrome";
import { itemFor, NAV_GROUPS } from "../lib/nav-groups";
import { useStore, allViews, navItems, type ViewId } from "../lib/store";
import { api, helpFileUrl as fileUrl } from "../lib/api";
import { isDemo } from "../lib/demo-mode";
import { AGENT, BRAND, has, INSTANCE, ME, OWNER } from "../lib/instance";
import { spaceDef, spaceForView, viewInSpace } from "../lib/spaces";
import { isPhone, usePhone } from "../lib/viewport";
import { HELP_TOPICS, LESSON_AREAS } from "../lib/help-topics";
import {
  AREAS, fill, goLink, lessonShown, lessonTopic, question, search, shown, stepsFor, videoFor,
  type HelpCtx, type HelpLesson, type HelpPart, type HelpRole, type HelpTopic,
} from "../lib/help";
import { helpTopics } from "../lib/help-mine";
import { useData } from "../lib/data";
import { titleCase } from "../lib/title-case";
import "./help.css";
import { Button, IconButton, LinkButton, PageHead, Sec } from "../components/ui";
import { ADDON_CLIENTS } from "../../addons/client";
import type { AddonClient } from "../lib/addon";
import { ReadSelection } from "../preview/read-selection";

type Lessons = { folder: string; lessons: HelpLesson[]; note: string | null; standard?: true };

// who's signed in (server/people.ts): the owner on any OS without separate sign-ins. A caller gets their own screen
// instead of the OS (views/portal), with its own Learn page; a view-only sign-in has no Help, and neither has a family
// sign-in's Family screen (views/family-screen).
const ROLE: HelpRole = ME.role;
const NAMES = { agent: AGENT, owner: OWNER, brand: BRAND, agentProfile: INSTANCE.agentProfile };
export const HELP_NAMES = NAMES;

/** The views whose buttons are on screen in the bar right now (a phone's bar holds only as many as fit, and so does a
 *  computer's in a short window). */
function useBar() {
  const [names, setNames] = useState<Set<string>>(new Set());
  useEffect(() => {
    const bar = document.querySelector(".activity");
    const read = () => setNames(new Set([...document.querySelectorAll(".activity .act-btn")].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => b.getAttribute("aria-label") ?? "")));
    read();
    if (!bar) return;
    const mo = new MutationObserver(read), ro = new ResizeObserver(read);
    mo.observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    ro.observe(bar);
    return () => { mo.disconnect(); ro.disconnect(); };
  }, []);
  return names;
}

/** Everything lib/help.ts needs to word a step for this person on this screen. */
export function useHelpCtx(): HelpCtx {
  const { s } = useStore();
  const phone = usePhone();
  const bar = useBar();
  const label = (v: ViewId) => allViews().find((x) => x.id === v)?.label ?? v;
  return {
    format: phone ? "phone" : "wide", names: NAMES, has, role: ROLE, label,
    place: (v) => {
      if (has("spaces") && !viewInSpace(v, s.space)) {
        const to = spaceForView(v, s.space);
        const there = navItems(s.prefs, to), item = itemFor(there, v);
        return { at: "space", from: spaceDef(s.space).name, to: spaceDef(to).name, then: !item || (phone && there.bottom.includes(item)) ? "more" : "bar", group: item?.group ? item.label : undefined };
      }
      if (s.prefs.navHidden.includes(v)) return { at: "hidden" };
      const item = itemFor(navItems(s.prefs, s.space), v), group = item?.group ? item.label : undefined; // (none: it lives in More)
      if (phone) return { at: item && bar.has(item.label) ? "bar" : "more", group };
      // a computer: on the bar unless it lives in More, or More is there (a short window) and this one's behind it
      return { at: !item || (bar.has("More") && !bar.has(item.label)) ? "more" : "bar", group };
    },
  };
}

/** "Take me there": a link inside the OS, or the palette / the space picker. */
export function takeMeThere(t: HelpTopic, d: (a: any) => void) {
  const go = goLink(t, NAMES);
  if (go === "palette") return d({ type: "palette", open: true });
  if (go === "spaces") return window.dispatchEvent(new Event("bwos:open-spaces"));
  d({ type: "link", url: go });
}

export function useLessons() {
  const [data, setData] = useState<Lessons | null>(null);
  useEffect(() => { let live = true; api<Lessons>("/os/api/help/lessons").then((r) => live && setData(r)).catch(() => live && setData({ folder: "", lessons: [], note: null })); return () => { live = false; }; }, []);
  return data;
}

export function HelpSide() {
  const { d } = useStore();
  const topics = helpTopics(useData().config);
  const jump = (id: string) => {
    d({ type: "help", q: "" });
    if (isPhone()) d({ type: "side", open: false }); // the list covers a phone's page
    requestAnimationFrame(() => document.getElementById(`help-area-${id}`)?.scrollIntoView({ block: "start" }));
  };
  return (
    <>
      {AREAS.map((a) => {
        const n = topics.filter((t) => t.area === a.id).length;
        return n ? <button key={a.id} className="row" onClick={() => jump(a.id)}><span className="ellipsis">{titleCase(a.label)}</span></button> : null;
      })}
    </>
  );
}

export function HelpMain() {
  const { s, d } = useStore();
  const ctx = useHelpCtx();
  const lessons = useLessons();
  const topics = helpTopics(useData().config);
  const q = s.helpQuery;
  const found = useMemo(() => (q.trim() ? search(topics, q, ctx) : topics), [q, topics.length, ctx.format, s.space]);
  // which video goes with which answer; a video for an area this OS doesn't have stays out, one that fits no answer
  // goes under More videos
  const byTopic = new Map<string, HelpLesson>(), extra: HelpLesson[] = [];
  for (const l of lessons?.lessons ?? []) {
    if (!lessonShown(l, LESSON_AREAS, has)) continue;
    const t = lessonTopic(l, HELP_TOPICS, NAMES);
    if (!t) extra.push(l);
    else if (topics.includes(t) && !byTopic.has(t.id)) byTopic.set(t.id, l);
  }
  // a link (?help=<id>) or the palette opened one answer: bring it into view
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!s.helpTopic || opened.current === s.helpTopic) return;
    opened.current = s.helpTopic;
    requestAnimationFrame(() => document.getElementById(`help-${s.helpTopic}`)?.scrollIntoView({ block: "start" }));
  }, [s.helpTopic]);
  const input = useRef<HTMLInputElement>(null);

  return (
    <div className="page help-view">
      <PageHead title="Help"
        help="Where do I…? Pick a question. Each answer is a few clicks, with a short video when there is one." />
      <div className="search-field help-search">
        <Search size={14} />
        <input ref={input} className="input" value={q} onChange={(e) => d({ type: "help", q: e.target.value })}
          placeholder="What are you looking for?" aria-label="Search the answers" />
        {q && <IconButton label="Clear the search" onClick={() => { d({ type: "help", q: "" }); input.current?.focus(); }} icon={<X size={14} />} />}
      </div>

      {q.trim() ? (
        <section className="help-group">
          <Sec label={found.length ? `${found.length} Answer${found.length === 1 ? "" : "s"}` : "No Answer for That Yet"} />
          {!found.length && <p className="help-none">Try one word, like <b>files</b>, <b>calls</b> or <b>{AGENT}</b>. Or ask {AGENT} in a chat.</p>}
          {found.length > 0 && <div className="panel">{found.map((t) => <Answer key={t.id} t={t} ctx={ctx} lesson={byTopic.get(t.id) ?? null} />)}</div>}
        </section>
      ) : AREAS.map((a) => {
        const list = topics.filter((t) => t.area === a.id);
        return list.length ? (
          <section key={a.id} className="help-group" id={`help-area-${a.id}`}>
            <Sec label={titleCase(a.label)} />
            <div className="panel">{list.map((t) => <Answer key={t.id} t={t} ctx={ctx} lesson={byTopic.get(t.id) ?? null} />)}</div>
          </section>
        ) : null;
      })}

      {!q.trim() && extra.length > 0 && (
        <section className="help-group" id="help-area-videos">
          <Sec label="More Videos" />
          <div className="help-more">{extra.map((l) => <Video key={l.id} l={l} ctx={ctx} />)}</div>
        </section>
      )}
      {lessons?.note && !lessons.lessons.length && <p className="help-foot dim">{lessons.note}</p>}
    </div>
  );
}

// Reviewed built-in instructions only. Do not opt in search, videos, buttons, or Help topics about credentials.
const READABLE_ANSWERS = new Set(["my-files", "add-a-file", "new-document"]);

function Answer({ t, ctx, lesson }: { t: HelpTopic; ctx: HelpCtx; lesson: HelpLesson | null }) {
  const { s, d } = useStore();
  const open = s.helpTopic === t.id;
  const q = question(t, NAMES);
  const prose = open && (
    <>
      {t.intro && <p className="help-intro">{t.intro}</p>}
      <ol className="help-steps">
        {stepsFor(t, ctx).map((st, i) => <li key={i}><span className="help-n">{i + 1}</span><span className="help-step">{st.parts.map((p, j) => <Part key={j} p={p} phone={ctx.format === "phone"} />)}</span></li>)}
      </ol>
      {t.tip && <p className="help-tip">{t.tip}</p>}
    </>
  );
  return (
    <article className={`help-q ${open ? "open" : ""}`} id={`help-${t.id}`}>
      <button className="help-q-head" aria-expanded={open} onClick={() => d({ type: "help", topic: open ? null : t.id })}>
        <span className="help-q-text">{q}</span>
        {lesson && <Play size={14} className="help-has-video" aria-label="There's a how-to video for this" />}
        <ChevronRight size={14} className="help-chev" />
      </button>
      {open && (
        <div className={`help-a ${lesson ? "with-video" : ""}`}>
          <div className="help-a-steps">
            {!s.demo && READABLE_ANSWERS.has(t.id) ? <ReadSelection section="answer">{prose}</ReadSelection> : prose}
            <Button kind="primary" className="help-go" onClick={() => takeMeThere(t, d)}>Take me there <ArrowRight size={14} /></Button>
          </div>
          {lesson && <Video l={lesson} ctx={ctx} />}
        </div>
      )}
    </article>
  );
}

// <Name> in a step: a button that's an icon on screen, drawn as that icon (its name stays in the text for a screen reader
// and the search). The bar's buttons show their name under the icon on a phone, as the bar does; the search box shows
// its word beside the magnifier on a computer.
const ICON: Record<string, LucideIcon> = { More: Ellipsis, Search, "Show side panel": PanelLeft, Notifications: Bell, Help: CircleHelp };
function iconOf(name: string): { Icon: LucideIcon; bar: boolean } | null {
  const view = allViews().find((v) => v.label === name);
  if (ICON[name]) return { Icon: ICON[name], bar: name === "More" };
  if (view) return { Icon: VIEW_ICON[view.id], bar: true };
  const group = NAV_GROUPS.find((g) => g.label === name);
  return group ? { Icon: navIcon(group.id), bar: true } : null;
}
function Part({ p, phone }: { p: HelpPart; phone: boolean }) {
  if (p.t === "icon") {
    const i = iconOf(p.v);
    if (!i) return <span className="help-btn">{p.v}</span>;
    const named = phone ? i.bar : p.v === "Search";
    return <span className={`help-icon ${named ? "named" : ""}`} title={p.v}><i.Icon size={16} strokeWidth={1.9} aria-hidden /><span className={named ? "help-icon-name" : "help-sr"} data-no-copy={!named || undefined}>{p.v}</span></span>;
  }
  if (p.t === "button") return <span className="help-btn">{p.v}</span>;
  if (p.t === "key") return <kbd>{p.v}</kbd>;
  return <>{p.v}</>;
}

// The report-back (POST /os/api/help/report → data/help-video-report.jsonl, server/help.ts): what the player on this
// device said, so a video that won't play on one phone says why without anyone holding that phone to a Mac.
function tell(lesson: string, file: string, event: string, el: HTMLVideoElement) {
  const e = el.error;
  const standalone = (navigator as { standalone?: boolean }).standalone === true || matchMedia("(display-mode: standalone)").matches;
  const body = { lesson, file, event, code: e?.code ?? null, message: e?.message ?? "", network: el.networkState, ready: el.readyState, standalone, videos: document.querySelectorAll("video").length };
  fetch("/os/api/help/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
}

export function Video({ l, ctx }: { l: HelpLesson; ctx: HelpCtx }) {
  const [on, setOn] = useState(false); // the player is made on the tap, as the Library's lightbox makes its own
  const [cc, setCc] = useState(false); // the captions join once it's playing
  const [missed, setMissed] = useState(false); // it didn't load: said under it, with a way to try again
  const [go, setGo] = useState(0); // each try is a new player: one that failed never loads again by itself
  const told = useRef(new Set<string>());
  const q = fill(l.question, ctx.names), next = fill(l.next, ctx.names); // a standard video's words use this OS's own names
  const v = videoFor(l, ctx.format);
  if (!v) return null;
  const tall = !!l.video.phone && v === l.video.phone;
  const len = v.seconds ? `${Math.round(v.seconds)} s` : "";
  const poster = v.poster ? fileUrl(v.poster) : undefined;
  const once = (event: string, el: HTMLVideoElement) => {
    if (told.current.has(event)) return;
    told.current.add(event);
    tell(l.id, v.mp4.split("/").pop() ?? "", event, el);
  };
  return (
    <figure className={`help-video ${tall ? "tall" : ""}`}>
      {isDemo()
        ? <div className="help-video-demo"><img src={fileUrl(v.poster ?? v.mp4)} alt="" /><span>Videos play when demo mode is off</span></div>
        // The Library's player is the one that plays in the iPhone home-screen app, so this is built the same way: the
        // picture until it's tapped, then <video src autoPlay>, made right then, with no <track> in it. Put on the page up
        // front, each with its captions file, the videos failed in the owner's home-screen app over Tailscale and 5G
        // (2026-11-05, 11-06) while a Safari tab played them: 00:00 / 00:00 with preload="none", the crossed-out play
        // with preload="metadata". The captions are added once it plays, for ⋯ → Subtitles.
        : on
          ? <video key={go} src={fileUrl(v.mp4)} controls autoPlay playsInline poster={poster} aria-label={`How-to video: ${q}`}
              onPlaying={(e) => { setCc(true); once("playing", e.currentTarget); }}
              onError={(e) => { once("error", e.currentTarget); setMissed(true); }} onStalled={(e) => once("stalled", e.currentTarget)}>
              {cc && v.vtt && <track kind="captions" srcLang="en" label="English" src={fileUrl(v.vtt)} />}
            </video>
          : <button type="button" className="help-video-start" onClick={() => setOn(true)} aria-label={`Play the how-to video: ${q}`}>
              {poster && <img src={poster} alt="" loading="lazy" />}
              <span className="help-video-play" aria-hidden><Play size={26} fill="currentColor" /></span>
            </button>}
      <figcaption><span>{q}{len && <span className="muted"> · {len}</span>}</span>
        {missed ? <span role="status">That video didn't load. <LinkButton onClick={() => { setMissed(false); setCc(false); setGo(go + 1); }}>Try again</LinkButton></span> : next && <span className="muted">Watch next: {next}</span>}</figcaption>
    </figure>
  );
}
