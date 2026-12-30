// "Where we left off" (server/project-note.ts): the project's running note, a file in its folder that the agent is handed
// when a chat in the project starts and keeps up as chats go. The project page shows it with Edit (a plain textarea;
// a file changed since the editor opened it is never overwritten: both are shown and the owner picks), and a project
// chat's header chip opens it read-only. Drawn text-only (no pictures). Nothing here says a path, a code or a raw error:
// the server's words, or a plain line.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, NotebookPen, X } from "lucide-react";
import { api, ApiError, post, put } from "../lib/api";
import { ago } from "../lib/format";
import { toast, useStore } from "../lib/store";
import { ProjectDot, projectPage, type BwProject } from "../lib/projects";
import { Button, IconButton, Markdown, Popover, Sec } from "../components/ui";
import { CopyLink } from "./project-shelf";
import { Agent, OWNER, stock } from "../lib/instance";
import "./left-off.css";

type Note =
  | { state: "ok"; text: string; cut: boolean; at: string; by: string; rev: string }
  | { state: "none" | "offline" | "gone" }
  | { state: "unreadable"; why: string };

// what a made-up project shows in demo mode (no request is made)
const DEMO_BY = stock("Mira", Agent);
const DEMO_NOTE = `# Where we left off\nUpdated today by ${DEMO_BY}\n\n## Now\nThe spring menu is drafted; photos are booked for Thursday.\n\n## Decided\n- Dec 2: keep the two-page layout\n\n## Open\n- Final prices, waiting on the owner\n\n## Next\n- Send the proof once prices are in`;

// a server message is shown as it is when it's plain words; anything that reads like code talk becomes a plain line
const plain = (e: unknown, fallback: string) => {
  const m = e instanceof Error ? e.message : "";
  return !m || /\b[A-Z]{2,}[A-Z_]*:|\berrno\b|\/[\w.-]+\/|\bat \w+ \(|^\d{3}\b/.test(m) ? fallback : m;
};

/** The note itself: the file's heading and "Updated … by" line come off (the card says them). */
const body = (text: string) => {
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (/^#\s/.test(lines[i] ?? "")) i++;
  if (/^\s*Updated\b/i.test(lines[i] ?? "")) i++;
  return lines.slice(i).join("\n").trim();
};

// a project chat's chip asks by the chat (the server answers for the exact folder that chat was filed under); the project
// page asks by the project
type Chat = { profile: string; session: string };
function useNote(p: BwProject, chat?: Chat) {
  const { s } = useStore();
  const demo = !!p.demo || s.demo;
  const [note, setNote] = useState<Note | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    if (demo) { setNote({ state: "ok", text: DEMO_NOTE, cut: false, at: new Date(Date.now() - 40 * 60_000).toISOString(), by: DEMO_BY, rev: "demo" }); return; }
    let on = true;
    const url = chat ? `/os/api/comms/${encodeURIComponent(chat.profile)}/sessions/${encodeURIComponent(chat.session)}/note` : `/os/api/projects/${p.id}/note`;
    api<Note>(url).then((n) => { if (on) { setNote(n); setError(null); } })
      .catch((e) => { if (on) setError(plain(e, "The note couldn't be read just now.")); });
    return () => { on = false; };
  }, [p.id, chat?.profile, chat?.session, demo, rev]);
  return { note, setNote, error, demo, reload: () => setRev((n) => n + 1) };
}

/** "Updated 4m ago by Robin", the note's last line. Connected projects use it too. */
export function UpdatedLine({ at, by }: { at: string; by?: string | null }) {
  return <p className="lo-meta">Updated {ago(at)}{by ? ` by ${by}` : ""}</p>;
}
function Meta({ note }: { note: Extract<Note, { state: "ok" }> }) {
  return <UpdatedLine at={note.at} by={note.by} />;
}

// Notes are drawn text-only (no pictures, links or embeds): an agent writes the file, and a picture in it would be fetched
// the moment the page opened, without a click.
const NoteText = ({ text }: { text: string }) => <Markdown source={body(text) || "_Empty so far._"} textOnly />;

/** A long note on the Overview: clamped with a fade and one quiet button, never folded section by section. */
export function Clamped({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false), [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setTall(el.scrollHeight > 280);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);
  return <>
    <div ref={ref} className={`lo-text${tall && !open ? " lo-clamped" : ""}`}><NoteText text={text} /></div>
    {tall && <Button kind="ghost" size="sm" className="lo-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? "Show less" : "Show full note"}</Button>}
  </>;
}

/** The project page's card, near the top of Overview. */
export function LeftOffCard({ p }: { p: BwProject }) {
  const { d } = useStore();
  const { note, setNote, error, demo, reload } = useNote(p);
  const [draft, setDraft] = useState<string | null>(null);
  const [base, setBase] = useState("none");
  const [clash, setClash] = useState<Extract<Note, { state: "ok" }> | { state: "none" | "unreadable" | "offline" | "gone" } | null>(null);
  const [busy, setBusy] = useState(false);
  const ok = note?.state === "ok" ? note : null;

  const edit = () => { if (!ok) return; setDraft(ok.text); setBase(ok.rev); setClash(null); };
  const done = (n: Note) => { setNote(n); setDraft(null); setClash(null); toast(d, "Note saved"); };
  // (while a save is out, the editor and its buttons are disabled: nothing typed meanwhile is lost when it comes back)
  async function send(text: string, against: string) {
    setBusy(true);
    try { done(await put<Note>(`/os/api/projects/${p.id}/note`, { text, base: against })); }
    catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.data?.conflict) {
        // both columns start at Now: the server puts the heading and the Updated line back on save
        setClash(e.data.conflict);
        setDraft(body(text));
      } else toast(d, plain(e, "The note couldn't be saved just now. Nothing was changed."), true);
    } finally { setBusy(false); }
  }
  async function startNote() {
    setBusy(true);
    try {
      const n = await post<Note>(`/os/api/projects/${p.id}/note/start`);
      setNote(n);
      if (n.state === "ok") { setDraft(n.text); setBase(n.rev); setClash(null); } // ready to write in
    }
    catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.data?.conflict) { setNote(e.data.conflict); toast(d, "A note was already there: showing it"); }
      else toast(d, plain(e, "The note couldn't be started just now."), true);
    } finally { setBusy(false); }
  }

  const card = (inside: React.ReactNode, right?: React.ReactNode) => (
    <section className="lo-card" aria-label="Where we left off">
      <Sec label="Where We Left Off" help="A short page of what's decided, what's open and what's next. The agent reads it whenever a chat in this project starts." right={right} />
      <div className="panel panel-body">{inside}</div>
    </section>
  );
  const say = (words: string) => card(<p className="lo-text muted">{words}</p>);

  if (error) return say(error);
  if (!note) return say("Loading…");

  // a save found the file changed since the editor opened it: both, and the owner picks (or copies across first)
  if (draft !== null && clash) {
    const theirs = clash.state === "ok" ? clash : null, who = theirs?.by || "";
    return card(<>
        <div className="lo-clash-banner" role="status">{theirs
          ? `${who || "Someone"} updated this note ${theirs.at ? ago(theirs.at) : "just now"} while you were editing. Nothing was saved yet. Copy anything you want into your draft, or pick which version to keep.`
          : "The note changed while you were editing: it isn't there now, or can't be read. Nothing was saved yet."}</div>
        <div className="lo-clash">
          <div className="lo-side">
            <div className="label">{theirs ? (who ? `${who}'s update` : "Latest saved") : "Latest saved"}</div>
            {theirs ? <div className="lo-text lo-theirs"><NoteText text={theirs.text} /></div> : <div className="muted lo-text">{clash.state === "none" ? "The file isn't there any more." : "The file can't be read right now."}</div>}
          </div>
          <div className="lo-side">
            <div className="label">Your draft</div>
            <textarea data-draft="" className="textarea lo-edit" rows={10} value={draft} disabled={busy} onChange={(e) => setDraft(e.target.value)} aria-label="Your draft of the note" />
          </div>
        </div>
        <div className="lo-actions">
          <Button kind="primary" disabled={busy || clash.state === "unreadable" || clash.state === "offline" || clash.state === "gone"}
            onClick={() => send(draft, theirs ? theirs.rev : "none")}>Save your draft</Button>
          {theirs
            ? <Button disabled={busy} onClick={() => { setNote(theirs); setDraft(null); setClash(null); }}>{who ? `Keep ${who}'s` : "Keep latest"}</Button>
            : <Button kind="ghost" disabled={busy} onClick={() => { setDraft(null); setClash(null); reload(); }}>Cancel</Button>}
        </div>
      </>);
  }

  if (draft !== null) return card(<>
    <textarea data-draft="" className="textarea lo-edit" rows={14} value={draft} disabled={busy} onChange={(e) => setDraft(e.target.value)} aria-label="The note" autoFocus />
    <div className="lo-actions">
      <Button kind="primary" disabled={busy} onClick={() => send(draft, base)}>{busy ? "Saving…" : "Save"}</Button>
      <Button kind="ghost" disabled={busy} onClick={() => setDraft(null)}>Cancel</Button>
      <span className="lo-hint">Keep the ## headings: your agent reads this when a chat starts.</span>
    </div>
  </>);

  if (note.state === "none") return card(<>
    <p className="lo-text lo-empty">No note yet. It's a short page of what's decided, what's open and what's next, handed to the agent whenever a chat in this project starts.</p>
    <div className="lo-actions"><Button disabled={busy || demo} onClick={startNote}>Start the note</Button></div>
  </>);
  if (note.state !== "ok") return say(note.state === "unreadable" ? note.why
    : note.state === "offline" ? "The project's folder isn't reachable right now (the NAS isn't mounted), so the note can't be read."
      : "This project's folder can't be found right now.");
  return card(<>
    <Clamped text={note.text} />
    {note.cut && <p className="lo-hint">This note is longer than the OS shows or edits; the rest is in the file. Open it in Files to shorten it.</p>}
    <Meta note={note} />
  </>, !demo && <>
    <CopyLink p={p} path="Where we left off.md" />
    {!note.cut && <Button kind="ghost" size="sm" onClick={edit}>Edit</Button>}
  </>);
}

/** A project chat's header: the project chip itself opens the note, read-only, ending with the way to the project page. */
export function LeftOffOpener({ p, chat }: { p: BwProject & { color?: string; folder?: string }; chat: Chat }) {
  const { d } = useStore();
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!at) return;
    const resize = () => setAt(null);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [at]);
  // it hangs from the chat's header, against the chat pane's right edge (so it doesn't sit over the first messages);
  // on a phone too (sheet={false}): 8px from each side, under the header, as the owner saw it
  const toggle = () => {
    if (at) return setAt(null);
    const b = btn.current!, header = b.closest(".studio-top") ?? b, pane = b.closest(".studio") ?? document.body;
    setAt({ x: Math.min(pane.getBoundingClientRect().right, window.innerWidth) - 8, y: header.getBoundingClientRect().bottom });
  };
  const close = () => setAt(null);
  return <>
    <button ref={btn} className="chip pj-chip lo-open" aria-expanded={!!at} aria-haspopup="dialog" onClick={toggle}
      title={`A ${p.name} chat${p.folder ? `, saved to ${p.folder}/Chats/ after every reply` : ""}. Open it for where this project left off.`}>
      <ProjectDot color={p.color} size={7} /> <span className="ellipsis">{p.name}</span> <NotebookPen size={11} className="lo-open-icon" aria-hidden />
    </button>
    {at && (
      <Popover anchor={at} onClose={close} label={`Where we left off: ${p.name}`} width={420} align="end" focus sheet={false}
        keep={(t) => !!btn.current?.contains(t as Node)} className="lo-pop">
        <div className="lo-pop-in" style={{ ["--pj" as any]: p.color }}>
          <div className="lo-pop-head">
            <span className="label">Where We Left Off</span>
            <span className="grow" />
            <IconButton className="lo-pop-close" label="Close" icon={<X size={14} />} onClick={close} />
          </div>
          <LeftOffRead p={p} chat={chat} />
          <div className="lo-actions lo-pop-foot">
            <Button kind="ghost" size="sm" onClick={() => { close(); d({ type: "open", tab: projectPage(p) }); }}>Open {p.name} <ArrowRight size={12} /></Button>
          </div>
        </div>
      </Popover>
    )}
  </>;
}

function LeftOffRead({ p, chat }: { p: BwProject; chat: Chat }) {
  const { note, error } = useNote(p, chat);
  const say = (t: string) => <div className="muted lo-text">{t}</div>;
  return (
    <div className="lo-pop-body">
      {note?.state === "ok" && <div className="lo-pop-meta"><Meta note={note} /></div>}
      {error ? say(error) : !note ? say("Loading…")
        : note.state === "ok" ? <div className="lo-text"><NoteText text={note.text} /></div>
          : note.state === "none" ? say(`No note yet. The agent was asked to start one when this chat decides something; ${OWNER} can start it from the project page too.`)
            : note.state === "unreadable" ? say(note.why)
              : note.state === "offline" ? say("The project's folder isn't reachable right now (the NAS isn't mounted), so the note can't be read.")
                : say("This project's folder can't be found right now.")}
    </div>
  );
}
