// The steps of a Crew reply, drawn the way T3 Code and the phone app draw them, and the owner's own
// message with the files he handed over as tiles. The words and the folding are src/lib/chat-steps.ts.
//
// A reply that used tools opens with one quiet line: "Working for 1 min 46 s · 3 steps" while it's written, "Worked for
// 21 s · 2 steps" once it's done. What the agent said on the way always shows, in order, as quiet text; the line shows or hides only the tool steps between those words.
// A finished reply starts with them hidden and a click opens just that reply; on a reply still being written a click
// says how every later live reply starts, in this browser (Settings' prefs, `crewSteps`).
// While a reply is being written, the steps between two things the agent says are one line that changes in place ("Running
// a command", "Reading a file"), then adds them up once it speaks ("Ran 3 commands and read 1 file"). It opens only when
// it's pressed and stays as it was left (with T3 Code's own streaming: "this is good streaming"). Before,
// it opened by itself at every step and folded at every pause. When the reply ends the steps go at once; the words stay.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import "./chat-steps.css";
import {
  BookOpen, Bot, Brain, Calculator, Check, ChevronRight, CircleAlert, Clock, Copy, Eye, FileSearch, FileText, Globe, Image as ImageIcon,
  Lock, Maximize2, MousePointerClick, PenLine, Send, Terminal, Wrench, type LucideIcon,
} from "lucide-react";
import { aboutIsCode, folds, headLine, ownerMessage, resultText, runKind, runNow, runSummary, stepAbout, stepInput, stepItems, stepKind, stepNow, stepsShown, stepTime, stepTitle, turnPictures, type Kind, type StepTool } from "../lib/chat-steps";
import { ForwardQuote } from "./forward-quote";
import type { ForwardView } from "../lib/forward-view.ts";
import { copyText } from "../components/ui";
import { openDoc } from "../components/DocDrawer";
import { onViewClick, viewable } from "./chat-media";
import { crewFrom, mediaUrl, stepPictureUrl } from "../lib/api";
import { picturesShape, type StepPictures } from "../lib/step-pictures";
import { nearScreen, pictures as store, usePictures, type PictureState, type Watch } from "../lib/step-picture-store";

const ICON: Record<Kind, LucideIcon> = {
  command: Terminal, code: Calculator, read: FileText, find: FileSearch, edit: PenLine, write: PenLine, search: Globe, page: Globe,
  browser: MousePointerClick, image: Eye, made: ImageIcon, memory: Brain, skill: BookOpen, message: Send, agent: Bot, other: Wrench,
};

export type StepsMsg = { tools?: StepTool[]; notes?: string[]; order?: ("n" | "t")[]; pending?: boolean; thinking?: boolean; seconds?: number;
  /** The answer so far, and what's waiting on the owner's OK: only whether there is any. */
  content?: string; approvals?: { resolved?: string }[] };
type Props = {
  m: StepsMsg;
  /** When the reply started (ms), for the running time of one still being written; null when not known. */
  startedAt: number | null;
  /** The owner's choice for live replies in this browser, and how to change it. */
  pref: "shown" | "hidden" | undefined;
  setPref: (p: "shown" | "hidden") => void;
  /** What the agent said on the way, drawn by the chat (Markdown, its files). */
  note: (text: string) => ReactNode;
  /** Which chat this is ("crew:<profile>:<session>"): a step's pictures are asked for from it. */
  from?: string | null;
};

/** A reply's head line and its steps. Draws nothing for a reply with no steps and nothing said on the way. */
export function ChatSteps({ m, startedAt, pref, setPref, note, from }: Props) {
  const live = !!m.pending;
  const tools = m.tools ?? [];
  const [override, setOverride] = useState<boolean | undefined>(undefined);
  const [openRuns, setOpenRuns] = useState<Set<string>>(() => new Set());
  const [openStep, setOpenStep] = useState<number | null>(null);
  const [, tick] = useState(0);
  useEffect(() => { if (!live) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [live]);
  useEffect(() => { if (!live) setOverride(undefined); }, [live]); // a reply that has just ended folds, whatever the live one did
  const items = stepItems(m);
  if (!items.length) return null;
  const shown = stepsShown(live, pref, override);
  const now = Date.now();
  const seconds = live ? (startedAt ? (now - startedAt) / 1000 : null) : m.seconds;
  const toggle = () => {
    if (live) setPref(shown ? "hidden" : "shown"); // remembered for every later live reply
    else setOverride(!shown); // this reply only
  };
  const at = live ? runNow(items, !!m.content) : null; // the run it's in now
  const asking = !!m.approvals?.some((a) => !a.resolved);
  // nothing under way since the agent last spoke: a line where the next step's will be, so the step takes its place
  const waiting = live && shown && tools.length > 0 && !m.content && !at && !asking;
  // A time slot only in a list where some row has a time (a batch of calls saved together has none of its own); there every
  // row keeps it, so marks and times line up in columns. Elsewhere none, so a mark sits beside its chevron. Each list counts
  // alone: the reply's own rows (a folded run's line has no time), and each open run's.
  const hasTime = (ts: readonly StepTool[]) => ts.some((t) => !!stepTime(t, now));
  const topTimed = live ? hasTime(tools) : items.some((it) => it.type === "run" && !folds(it) && hasTime(it.tools));
  const row = (t: StepTool, j: number, timed: boolean, alone?: { going: boolean }) =>
    <StepRow key={j} t={t} now={now} timed={timed} from={from} open={openStep === j} onToggle={() => setOpenStep(openStep === j ? null : j)} going={alone?.going} bare={!!alone} />;
  // the pictures the steps looked at or made: in a row under the head line while the steps are hidden, under a long run's
  // line while it's folded, and under each step, larger, once it shows
  const pictures = (ts: readonly StepTool[]) => picsFor(ts, from);
  // "+N" opens the steps and goes: the keyboard's place moves to the line that opened them, which stays
  const openFrom = (e: MouseEvent<HTMLButtonElement>, line: string, open: () => void) => {
    (e.currentTarget.closest(line === ".cs-head" ? ".chat-steps" : ".cs-run")?.querySelector(line) as HTMLElement | null)?.focus();
    open();
  };
  const body: ReactNode[] = [];
  for (const it of items) {
    if (it.type === "note") { body.push(<div key={it.key} className="crew-note cs-note">{note(it.text)}</div>); continue; }
    if (!shown) continue;
    if (!live && !folds(it)) { body.push(...it.tools.map((t, x) => row(t, it.from + x, topTimed))); continue; }
    const going = it.key === at;
    // a live run of one step is that step's own row, in the place its line will have once there are more
    if (live && it.tools.length === 1) {
      body.push(
        <div key={it.key} className="cs-run">
          {row(it.tools[0], it.from, topTimed, { going })}
          <PictureStrip wide pics={pictures(it.tools)} line=".cs-row" onMore={() => setOpenStep(it.from)} />
        </div>,
      );
      continue;
    }
    // (a step opened while it was the only one keeps its run open when the next one starts)
    const inside = openStep !== null && openStep >= it.from && openStep < it.from + it.tools.length;
    const open = openRuns.has(it.key) || (live && inside);
    const flip = () => {
      if (open && inside) setOpenStep(null);
      setOpenRuns((s) => { const n = new Set(s); if (open) n.delete(it.key); else n.add(it.key); return n; });
    };
    const newest = going && !open ? stepNow(it.tools) : null; // the one its line is about
    const about = newest ? stepAbout(newest) : "";
    const Icon = ICON[newest ? stepKind(newest.name) : runKind(it.tools)];
    body.push(
      <div key={it.key} className={`cs-run${going ? " going" : ""}`}>
        <button type="button" className="cs-row cs-runline" aria-expanded={open} onClick={flip}>
          <Icon className="cs-ico" size={14} aria-hidden />
          <span className="cs-text">
            <span className="cs-title">{newest ? stepTitle(newest) : runSummary(it.tools)}</span>
            {newest && about && <span className={`cs-about${aboutIsCode(newest.name) ? " mono" : ""}`} title={about}>{about}</span>}
          </span>
          <span className="cs-end">
            {(newest ? newest.state === "failed" : it.tools.some((t) => t.state === "failed")) && <CircleAlert className="cs-bad" size={13} aria-hidden />}
            {going && <span className="cs-going" aria-label="Under way" />}
            {topTimed && <span className="cs-time">{newest ? stepTime(newest, now) : ""}</span>}
            <ChevronRight className="cs-chev" size={13} aria-hidden />
          </span>
        </button>
        {!open && <PictureStrip wide={live} pics={pictures(it.tools)} line=".cs-runline" onMore={(e) => openFrom(e, ".cs-runline", () => setOpenRuns((s) => new Set(s).add(it.key)))} />}
        {open && <div className="cs-sub">{it.tools.map((t, x) => row(t, it.from + x, hasTime(it.tools)))}</div>}
      </div>,
    );
  }
  if (waiting) body.push(
    <div key="waiting" className="cs-row cs-thinking" role="status">
      <Brain className="cs-ico" size={14} aria-hidden />
      <span className="cs-text"><span className="cs-title">{m.thinking ? "Thinking" : "Working"}</span></span>
      <span className="cs-end"><span className="cs-going" aria-hidden />{topTimed && <span className="cs-time" />}<span className="cs-chev-none" aria-hidden /></span>
    </div>,
  );
  return (
    <div className="chat-steps" data-shown={shown ? "" : undefined} data-live={live ? "" : undefined}>
      {tools.length > 0 && (
        <button type="button" className="cs-head" data-nofind aria-expanded={shown} onClick={toggle}
          title={live ? (shown ? "Hide the steps (and on the next replies)" : "Show the steps (and on the next replies)") : shown ? "Hide the steps" : "Show the steps"}>
          <span>{headLine(live, tools.length, seconds)}</span>
          <ChevronRight className="cs-chev" size={13} aria-hidden />
        </button>
      )}
      {!shown && <PictureStrip pics={pictures(tools)} line=".cs-head" onMore={(e) => openFrom(e, ".cs-head", toggle)} />}
      {body.length > 0 && <div className={`cs-list${shown && tools.length ? " open" : tools.length ? " folded" : ""}`}>{body}</div>}
    </div>
  );
}

/** The line a reply's working line says when its steps are folded: the step under way in plain words, or null. */
export function underWay(m: StepsMsg): string | null {
  const t = [...(m.tools ?? [])].reverse().find((x) => x.state === "running");
  return t ? stepTitle(t) : null;
}

/** `going`: the reply is still in this step's run, so its mark stays through the pause after it. `bare`: whoever draws it
 *  shows its pictures. */
function StepRow({ t, now, timed, from, open, onToggle, going, bare }: { t: StepTool; now: number; timed: boolean; from?: string | null; open: boolean; onToggle: () => void; going?: boolean; bare?: boolean }) {
  const Icon = ICON[stepKind(t.name)];
  const about = stepAbout(t);
  const went = stepInput(t), back = resultText(t);
  const opens = !!went || !!back;
  const time = stepTime(t, now);
  const pics = picsFor([t], from);
  const links = picsOf(t).links;
  // the end of the row: [mark] [time] [chevron], the time in a box of its own width so every time lines up down a list
  const inner = <>
    <Icon className="cs-ico" size={14} aria-hidden />
    <span className="cs-text">
      <span className="cs-title">{stepTitle(t)}</span>
      {about && <span className={`cs-about${aboutIsCode(t.name) ? " mono" : ""}`} title={about}>{about}</span>}
    </span>
    <span className="cs-end">
      {t.state === "failed" && <CircleAlert className="cs-bad" size={13} aria-label="Didn't work" />}
      {(going || t.state === "running") && <span className="cs-going" aria-label="Under way" />}
      {timed && <span className="cs-time">{time}</span>}
      {opens ? <ChevronRight className="cs-chev" size={13} aria-hidden /> : <span className="cs-chev-none" aria-hidden />}
    </span>
  </>;
  return (
    <div className={`cs-step${t.state === "failed" ? " failed" : ""}${t.state === "running" ? " going" : ""}`}>
      {opens ? <button type="button" className="cs-row" aria-expanded={open} onClick={onToggle}>{inner}</button> : <div className="cs-row">{inner}</div>}
      {((!bare && pics.length > 0) || links.length > 0) && (
        <div className="cs-shots" data-nofind>
          {!bare && pics.map((p) => <BigPicture key={p.path} pic={p} />)}
          {links.map((u) => <WebPicture key={u} url={u} />)}
        </div>
      )}
      {open && opens && <StepDetail t={t} went={went} back={back} />}
    </div>
  );
}

// One more click in: what went in and what came back. This level may be technical: the tool's own name shows, small and
// quiet, at the right of the first section's line.
function StepDetail({ t, went, back }: { t: StepTool; went: string; back: string }) {
  const name = <span className="cs-detail-name mono">{t.name}</span>;
  return (
    <div className="cs-detail">
      {went && <DetailBlock label="What Went In" text={went} name={name} />}
      <DetailBlock label="What Came Back" text={back} name={went ? null : name}
        empty={t.state === "running" ? "Still running. What came back shows when it finishes." : "Nothing came back."} />
    </div>
  );
}
function DetailBlock({ label, text, empty, name }: { label: string; text: string; empty?: string; name?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(t); }, [copied]);
  return (
    <div className="cs-block">
      <div className="cs-block-head">
        <span className="cs-block-label">{label}</span>
        {name}
        {text && <button type="button" className="cs-copy" onClick={async () => setCopied(await copyText(text))} aria-label={`Copy ${label.toLowerCase()}`}>
          {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}{copied ? "Copied" : "Copy"}
        </button>}
      </div>
      {text ? <pre className="cs-pre mono">{text}</pre> : <div className="cs-empty">{empty}</div>}
    </div>
  );
}

/** The owner's own message: his words in the bubble, then the files he handed over as tiles (a picture as a thumbnail,
 *  anything else as a card with its name and size), but only the files the OS says it took in (`files`: the history's,
 *  server/chat-files.ts, or this page's own uploads). Anything else is his whole text. Only what's drawn changes: the
 *  text itself is the same everywhere else (history, search, exports, what the agent got). */
export function OwnerMessage({ text, owner, files: verified, from, dim, forwarded, at }: { text: string; owner: string; files?: readonly { path: string }[] | null; from?: string; dim?: boolean; forwarded?: ForwardView; at?: number | null }) {
  if (typeof forwarded !== "object") forwarded = undefined; // older history sent only a flag
  const { words, files } = forwarded
    ? { words: forwarded.note, files: verified?.filter((f): f is import("../lib/chat-steps").OwnerFile => "name" in f && "size" in f && "type" in f) ?? [] }
    : ownerMessage(text, owner, verified);
  const pics = files.some((f) => f.type === "image");
  return (
    <>
      <div className="crew-bubble" style={{ opacity: dim ? 0.7 : 1 }}>{words}{forwarded && <ForwardQuote view={forwarded} sentAt={at ? at * 1000 : undefined} />}</div>
      {files.length > 0 && (
        <div className={`cs-files${pics ? "" : " compact"}`} style={{ opacity: dim ? 0.7 : 1 }}>
          {files.map((f, i) => <FileTile key={`${i}:${f.path}`} path={f.path} name={f.name} size={f.size} image={f.type === "image"} from={from} />)}
        </div>
      )}
    </>
  );
}
// A picture loads through the media route, which serves only the OS's media folders (never "any file this chat linked").
// A card's name is text beside its button, not in it, so Find in a conversation finds it.
function FileTile({ path, name, size, image, from }: { path: string; name: string; size: string; image: boolean; from?: string }) {
  const [broken, setBroken] = useState(false);
  if (image && !broken) {
    return (
      <a className="cs-tile cs-pic" href={mediaUrl(path)} title={path} aria-label={`${name}, ${size}`} {...viewable(mediaUrl(path), name)} onClick={onViewClick}>
        <img src={mediaUrl(path)} alt="" loading="lazy" onError={() => setBroken(true)} />
      </a>
    );
  }
  return (
    <div className="cs-tile cs-card" title={path}>
      <button type="button" className="cs-card-open" aria-label={`Open ${name}, ${size}`} onClick={() => openDoc(path, from)} />
      {image ? <ImageIcon className="cs-card-ico" size={16} aria-hidden /> : <FileText className="cs-card-ico" size={16} aria-hidden />}
      <span className="cs-card-text"><span className="cs-card-name ellipsis">{name}</span><small>{size}</small></span>
    </div>
  );
}

// ── A step's pictures ──
// A picture loads only through the chat's own step-picture route (server/step-pictures.ts), which serves it only when a
// step of this chat names it and it passes the chat's file rules. Which pictures a step has is only ever what the server
// read for it (its `pics`, from Hermes' saved rows), never read again here from what the step said. The page first asks
// the route what it is now (kept, gone, too big, can't be shown) and its size, so a picture holds its room before it's
// drawn and one it can't draw says why in plain words: never a broken tile, a path, a file name or an error. Both the
// asking and the bytes follow the screen (src/lib/step-picture-store.ts): only what's near it is asked about and held.
// A tile opens the picture in a tab of its own, as a message's pictures do; "+N" opens the steps.
type Pic = { path: string; url: string | null; check: string | null; kind: "made" | "shot" | "look" };
const PICS_SHOWN = 3;
const NOT_SHOWN: Record<"gone" | "big" | "hidden", { words: string; Icon: LucideIcon }> = {
  gone: { words: "This image isn't kept any more", Icon: Clock },
  big: { words: "This image is too big to show here", Icon: Maximize2 },
  hidden: { words: "This image can't be shown here", Icon: Lock },
};
// what a picture is, in the words of what the step did (never its file's name)
const KIND_WORDS: Record<Pic["kind"], string> = { made: "Image it made", shot: "Image of the page", look: "Image it looked at" };
const showable = (s: PictureState) => s === "loading" || s === "kept" || s === "copy";

const NO_PICS: StepPictures = { files: [], links: [] };
const picsOf = (t: StepTool): StepPictures => picturesShape(t.pics) ?? NO_PICS;
/** The pictures of some steps, once each (src/lib/chat-steps.ts turnPictures), with the addresses they're asked at. */
function picsFor(ts: readonly StepTool[], from: string | null | undefined): Pic[] {
  return turnPictures(ts).map(({ path, kind, chat }) => {
    const at = crewFrom(from, chat);
    return { path, kind, url: stepPictureUrl(at, path), check: stepPictureUrl(at, path, true) };
  });
}
/** Watches these pictures while `el` is near the screen (`bytes`: this draws their bytes, else only counts them). The
 *  watching lasts as long as the pictures do; only what says "near" follows the element, which changes when a tile is
 *  drawn (a box while it loads, then the picture). */
function useWatched(el: Element | null, pics: readonly Pic[], bytes: boolean) {
  usePictures();
  const key = pics.map((p) => `${p.url ?? ""}\t${p.check ?? ""}`).join("\n");
  const watching = useRef<Watch[]>([]);
  useEffect(() => {
    const ws = pics.filter((p) => p.url && p.check).map((p) => store().watch(p.url!, p.check!, bytes));
    watching.current = ws;
    return () => { for (const w of ws) w.release(); if (watching.current === ws) watching.current = []; };
  }, [key, bytes]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!el || !watching.current.length) return;
    const ws = watching.current;
    return nearScreen(el, (on) => { for (const w of ws) w.near(on); });
  }, [el, key, bytes]);
}
const picture = (url: string | null) => store().picture(url);

/** Under a folded line: the first three pictures that can be shown, then "+N" for the rest that can; only when none can,
 *  one box saying why. `wide` (a reply being written): two across and big enough to read, four of them or three and "+N",
 *  so it fills its rows. `line`: the line above it, where the keyboard's place goes when "+N" goes away under it. */
function PictureStrip({ pics, line, wide, onMore }: { pics: readonly Pic[]; line: string; wide?: boolean; onMore: (e: MouseEvent<HTMLButtonElement>) => void }) {
  const [el, ref] = useState<HTMLDivElement | null>(null);
  useWatched(el, pics, false);
  if (!pics.length) return null;
  const can = pics.filter((p) => showable(picture(p.url).state));
  if (!can.length) {
    const states = pics.map((p) => picture(p.url).state);
    const why = states.includes("gone") ? "gone" : states.includes("big") ? "big" : "hidden";
    return <div className="cs-strip" data-nofind ref={ref}><NotShown why={why} /></div>;
  }
  const show = wide && can.length === PICS_SHOWN + 1 ? can.length : PICS_SHOWN;
  const more = can.length - show;
  return (
    <div className={`cs-strip${wide ? " wide" : ""}`} data-nofind ref={ref}>
      {can.slice(0, show).map((p) => <PictureTile key={p.path} pic={p} />)}
      {more > 0 && <MoreButton more={more} line={line} onMore={onMore} />}
    </div>
  );
}
// "+N": when a later answer takes it away (a picture it counted turned out not to be showable) while it has the keyboard,
// the keyboard's place goes to the line above, not to the page's start
function MoreButton({ more, line, onMore }: { more: number; line: string; onMore: (e: MouseEvent<HTMLButtonElement>) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    return () => {
      if (!el || document.activeElement !== el) return;
      const to = el.closest(line === ".cs-head" ? ".chat-steps" : ".cs-run")?.querySelector(line) as HTMLElement | null;
      if (to?.isConnected) to.focus();
    };
  }, [line]);
  return <button ref={ref} type="button" className="cs-strip-more" onClick={onMore} aria-label={`Show the steps and ${more} more image${more === 1 ? "" : "s"}`}>+{more}</button>;
}

function PictureTile({ pic }: { pic: Pic }) {
  const [el, ref] = useState<HTMLElement | null>(null);
  useWatched(el, [pic], true);
  const p = picture(pic.url);
  const words = KIND_WORDS[pic.kind];
  if (!p.src || !pic.url) return <div ref={ref} className="cs-shot loading" role="img" aria-label={words} title={words} />;
  return (
    <a ref={ref} className="cs-shot" href={pic.url} title={words} aria-label={words} {...viewable(pic.url, words)} onClick={onViewClick}>
      <img src={p.src} alt="" />
    </a>
  );
}

function NotShown({ why, big }: { why: "gone" | "big" | "hidden"; big?: boolean }) {
  const { words, Icon } = NOT_SHOWN[why];
  return (
    <div className={`cs-shot none${big ? " big" : ""}`} role="img" aria-label={words} title={big ? undefined : words}>
      <Icon className="cs-none-ico" size={big ? 15 : 14} aria-hidden />
      {big && <span>{words}</span>}
    </div>
  );
}

/** Under a step once it shows: the picture as it is (its shape kept, never cropped, never drawn wider than it is), its room
 *  held by its size. */
function BigPicture({ pic }: { pic: Pic }) {
  const [el, ref] = useState<HTMLDivElement | null>(null);
  useWatched(el, [pic], true);
  const p = picture(pic.url);
  const words = KIND_WORDS[pic.kind];
  const ar = p.width && p.height ? ({ "--cs-ar": p.width / p.height, "--cs-w": `${p.width}px` } as CSSProperties) : undefined;
  // (one element that holds the place, so it stays watched while what's in it changes)
  return (
    <div ref={ref} className="cs-shot-wrap">
      {!showable(p.state) ? <NotShown why={p.state as "gone" | "big" | "hidden"} big />
        : !p.src || !pic.url ? <div className={`cs-shot big loading${ar ? " sized" : ""}`} style={ar} role="img" aria-label={words} />
        : (
          <a className={`cs-shot big${ar ? " sized" : ""}`} style={ar} href={pic.url} title={words} aria-label={words} {...viewable(pic.url, words)} onClick={onViewClick}>
            <img src={p.src} alt="" />
          </a>
        )}
    </div>
  );
}

/** A picture on the web: a plain link line, never fetched by the page or the server. Its address without the query or
 *  fragment (where sign-in tokens ride). */
function WebPicture({ url }: { url: string }) {
  let plain: string, shown: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    plain = `${u.protocol}//${u.host}${u.pathname}`;
    shown = `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch { return null; }
  return (
    <div className="cs-weblink">
      <Globe className="cs-ico" size={13} aria-hidden />
      <span className="cs-weblink-label">Image on the web</span>
      <a href={plain} target="_blank" rel="noreferrer noopener" className="ellipsis">{shown}</a>
    </div>
  );
}
