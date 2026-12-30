// What a Crew reply draws besides Markdown and media (the conventions and
// their parsing are src/lib/chat-extras.ts, the agent learns them from the chat note, server/chat-note.ts):
//   • LivePage: a linked .html file running inside the message, in the file preview's own sandbox frame (a fit ticket,
//     server/preview.ts), made only when it's near the screen, sized to the page between a floor and a cap
//   • Choices: the CHOICE: buttons under the newest reply; a tap sends exactly that text as the owner's message
//   • ReplyText / DraftCard: ```draft blocks as a card with a Copy button
// Everything the agent wrote is drawn here as text, never as markup.
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, FileText, PanelRight } from "lucide-react";
import { Button, Markdown, copyText } from "../components/ui";
import { openDoc } from "../components/DocDrawer";
import { htmlTabUrl } from "../lib/api";
import { toast, useStore } from "../lib/store";
import { fitHeight, splitDrafts } from "../lib/chat-extras";
import "./chat-extras.css";

// the preview's frame, loaded with the first page a chat shows (the file previews are their own chunk)
const FitFrame = lazy(() => import("../preview/parts").then((m) => ({ default: m.FitFrame })));

// ── A web page, live ─────────────────────────────────────
const FLOOR = 160, START = 240;
const capNow = () => {
  const phone = window.innerWidth <= 700;
  return Math.max(FLOOR, Math.min(phone ? 420 : 560, Math.round(window.innerHeight * (phone ? 0.6 : 0.7))));
};
// a reason from the server reads as a sentence, or it isn't shown (no codes or file-system words on screen)
const plain = (why: string) => (/^[A-Z][^:{}<>]{8,200}[.!?]$/.test(why.trim()) && !/\bE[A-Z]{3,}\b/.test(why) ? why.trim() : "");

/** `settled`: the reply is finished and in the chat's history. Before that the server may not know the chat linked the
 *  page yet, so a page that can't be opened then gets asked for again once it is; only a failure after that is final. */
export function LivePages({ paths, from, settled }: { paths: string[]; from: string; settled: boolean }) {
  return <>{paths.map((p) => <LivePage key={p} path={p} from={from} settled={settled} />)}</>;
}

function LivePage({ path, from, settled }: { path: string; from: string; settled: boolean }) {
  const { s } = useStore();
  const name = path.split("/").pop() || path;
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [cap, setCap] = useState(capNow);
  const [said, setSaid] = useState<number | null>(null); // the page's own height, as it last told us
  const [why, setWhy] = useState<string | null>(null); // no frame: why (shown with the card)
  const [early, setEarly] = useState(false); // it couldn't be opened before the reply was settled: ask again once it is
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { if (settled && early) { setEarly(false); setAttempt((n) => n + 1); } }, [settled, early]);
  useEffect(() => { const f = () => setCap(capNow()); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);
  // made only when it's near the screen, and let go again when it's well away: a chat with ten pages doesn't run ten.
  // Coming back makes it again (a ticket that lapsed meanwhile is simply a new one), at the height it had.
  useEffect(() => {
    if (s.demo) return;
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const root = el.closest(".studio-grid");
    const io = new IntersectionObserver((es) => setNear(es.some((e) => e.isIntersecting)), { root, rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [s.demo]);
  const height = fitHeight(said ?? START, FLOOR, cap);
  if (why !== null) return (
    <div className="doc-cards">
      <button className="doc-card" onClick={() => openDoc(path, from)} title={path}>
        <FileText size={15} />
        <span className="doc-card-text"><b className="ellipsis">{name}</b><small className="ellipsis">{why || "This page can't be shown here."}</small></span>
        <span className="doc-card-open">Open</span>
      </button>
    </div>
  );
  return (
    <div className="chat-page" ref={box}>
      <div className="chat-page-bar">
        <FileText size={12} />
        <span className="chat-page-name ellipsis" title={path}>{name}</span>
        <Button kind="ghost" size="sm" onClick={() => openDoc(path, from)} title="Open this page in the side panel"><PanelRight size={12} /> Open on the side</Button>
        {!s.demo && <a className="btn ghost sm" href={htmlTabUrl({ kind: "doc", abs: path, from })} target="_blank" rel="noreferrer" title="Open the page in a new tab (the same sandbox)"><ExternalLink size={12} /> New tab</a>}
      </div>
      <div className="chat-page-view" style={{ height }}>
        {s.demo ? <div className="chat-page-demo"><span className="chip">Live preview is hidden in demo mode</span></div>
          : near && !early ? <Suspense fallback={null}><FitFrame key={attempt} source={{ kind: "doc", abs: path, from }} name={name} height={height}
              floor={FLOOR} cap={cap} onHeight={(h) => setSaid(h)} onFail={(w) => (settled ? setWhy(plain(w)) : setEarly(true))} /></Suspense>
          : null}
      </div>
    </div>
  );
}

// ── Choices ──────────────────────────────────────────────
/** How the CHOICE: buttons under a reply behave: `live` only on the newest reply of a chat the owner can write to,
 *  once it's finished, while the agent isn't working, outside demo mode. `picked` is the one the owner sent. */
export type ChoiceState = { live: boolean; picked: string | null; onPick?: (text: string) => void | Promise<void> };

/** The latch is the chat's (src/views/comms.tsx, by the reply's message id): a tap makes them quiet with it marked; a
 *  send that failed makes them live again, one that was refused leaves them quiet with nothing marked. */
export function Choices({ choices, live, picked, onPick }: { choices: string[] } & ChoiceState) {
  const once = useRef(false);
  useEffect(() => { if (live) once.current = false; }, [live]);
  if (live && onPick) return (
    <div className="chat-choices" role="group" aria-label="Answers to pick from">
      {choices.map((c) => (
        <button key={c} type="button" className="btn chat-choice" onClick={() => {
          if (once.current) return; // all of them go quiet with the first tap
          once.current = true;
          void onPick(c);
        }}>{c}</button>
      ))}
    </div>
  );
  const mark = picked;
  return (
    <ul className="chat-choices quiet" aria-label="Answers that were offered">
      {choices.map((c) => (
        <li key={c} className={c === mark ? "picked" : undefined}>
          {c === mark ? <Check size={12} aria-label="Picked" /> : <span className="chat-choice-dot" aria-hidden />}
          <span>{c}</span>
        </li>
      ))}
    </ul>
  );
}

// ── Draft cards ──────────────────────────────────────────
/** A reply's Markdown, with each ```draft block as a card. */
export function ReplyText({ source, streaming }: { source: string; streaming: boolean }) {
  const parts = splitDrafts(source);
  if (parts.length === 1 && parts[0].kind === "md") return <Markdown source={parts[0].text} fences streaming={streaming} />;
  return <>{parts.map((p, i) => p.kind === "md" ? <Markdown key={i} source={p.text} fences streaming={streaming && i === parts.length - 1} /> : <DraftCard key={i} title={p.title} text={p.text} writing={streaming && p.open} />)}</>;
}

function DraftCard({ title, text, writing }: { title: string; text: string; writing: boolean }) {
  const { d } = useStore();
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 2000); return () => clearTimeout(t); }, [done]);
  return (
    <div className="chat-draft">
      <div className="chat-draft-head">
        <span className="label">Draft</span>
        {title && <b className="chat-draft-title ellipsis">{title}</b>}
        <button type="button" className="btn sm chat-draft-copy" disabled={writing} title="Copy the draft exactly as written"
          onClick={async () => { // copied inside the tap (Safari copies nothing later)
            const ok = await copyText(text);
            setDone(ok);
            if (!ok) toast(d, "Couldn't copy it. Select the text and copy it instead.", true);
          }}>
          {done ? <Check size={12} /> : <Copy size={12} />} {done ? "Copied" : "Copy"}
        </button>
      </div>
      <div className="chat-draft-body">{text}</div>
    </div>
  );
}
