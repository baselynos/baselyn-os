import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { Recording, Segment } from "../../server/app-line/protocol/messages.ts";
import { Button, EmptyLine, Loading, Markdown, Sec } from "../components/ui";
import { api, ApiError, post } from "../lib/api";
import { audioTime, lookAfterError, nextLook, transcriptRows } from "../lib/recording-text";
import { toast, useStore } from "../lib/store";
import { fmtWhen } from "../lib/when";

type Entry = Pick<Recording, "id" | "title" | "started" | "seconds">;
type Page = { recordings: Entry[]; next: string | null };
type Detail = { recording: Recording; segments: Segment[]; audio: boolean; xaiAvailable?: boolean; summaryNote: string | null;
  transcriptMs: number | null; notesRun: { by: string; ms: number } | null; notesAttemptMs: number | null };
const endpoint = "/os/api/app-line/recordings";
const describe = (recording: Entry) => `${fmtWhen(recording.started)} · ${audioTime(recording.seconds)}`;
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const duration = (ms: number) => ms < 1000 ? "less than 1 s" : `${Math.round(ms / 1000)} s`;
const stateText = { recording: "Still recording", uploading: "Sending audio…", working: "Getting this recording ready…",
  failed: "The transcript couldn't be made.", ready: "" };

export function PhoneRecordings({ back }: { back: () => void }) {
  const { s } = useStore();
  const [page, setPage] = useState<Page | null>(null), [cursor, setCursor] = useState<string | null>(null);
  const [selected, select] = useState<string | null>(null), [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState(false), [retry, reload] = useState(0);
  // The recording as its page last showed it: a look that fails keeps the page and looks again (`lookAfterError`).
  const shown = useRef<Recording | null>(null);
  useEffect(() => {
    if (s.demo) { setPage({ recordings: [], next: null }); return; }
    if (selected || page && !cursor) return;
    const check = new AbortController();
    void api<Page>(endpoint + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""), { signal: check.signal }).then((answer) => {
      if (check.signal.aborted) return;
      setPage((previous) => ({ recordings: [...(cursor ? previous?.recordings ?? [] : []), ...answer.recordings], next: answer.next }));
      setCursor(null);
    }, () => { if (!check.signal.aborted) setError(true); });
    return () => check.abort();
  }, [s.demo, selected, cursor, page, retry]);

  useEffect(() => {
    if (!selected || s.demo) return;
    const check = new AbortController();
    let refresh: ReturnType<typeof setTimeout> | undefined;
    void api<Detail>(endpoint + "/" + encodeURIComponent(selected), { signal: check.signal }).then((answer) => {
      if (check.signal.aborted) return;
      setDetail(answer);
      shown.current = answer.recording;
      // Also while it failed with the OS's own try planned, so it doesn't keep saying it failed once that try worked.
      const wait = nextLook(answer.recording, Date.now());
      if (wait !== null) refresh = setTimeout(() => reload((n) => n + 1), wait);
    }, () => {
      if (check.signal.aborted) return;
      // One look that failed isn't the end: the page stays as it was and looks again. Only a first look says so.
      const wait = lookAfterError(shown.current, Date.now());
      if (wait === null) setError(true);
      else refresh = setTimeout(() => reload((n) => n + 1), wait);
    });
    return () => { check.abort(); clearTimeout(refresh); };
  }, [s.demo, selected, retry]);

  const open = (id: string | null) => { setDetail(null); shown.current = null; setError(false); select(id); };
  return <section className="phone-recordings" aria-label="Recordings">
    <div><Button kind="ghost" onClick={selected ? () => open(null) : back} icon={<ArrowLeft size={16} aria-hidden="true" />}>{selected ? "All recordings" : "Phones"}</Button></div>
    {!selected && <Sec label="Recordings" />}
    {error && <div className="banner alert" role="alert"><span className="grow">Couldn't load recordings.</span><Button size="sm" onClick={() => { setError(false); reload(retry + 1); }}>Try again</Button></div>}
    {!error && !selected && (!page ? <Loading label="Loading recordings…" /> : !page.recordings.length ? <div className="panel"><EmptyLine>No recordings yet.</EmptyLine></div> :
      <div className="panel">{page.recordings.map((recording) => <button type="button" key={recording.id} className="list-row phone-recording" onClick={() => open(recording.id)}>
        <span className="list-row-main"><strong className="list-row-title">{recording.title}</strong><span className="list-row-meta">{describe(recording)}</span></span>
      </button>)}</div>)}
    {!selected && page?.next && !error && <div><Button disabled={cursor !== null} onClick={() => setCursor(page.next)}>More recordings</Button></div>}
    {selected && !error && (detail ? <RecordingPage data={detail} again={() => { setDetail(null); shown.current = null; reload((n) => n + 1); }} /> : <Loading label="Loading recording…" />)}
  </section>;
}

function RecordingPage({ data, again }: { data: Detail; again: () => void }) {
  const { s, d } = useStore();
  const { recording, segments, audio, xaiAvailable, summaryNote, transcriptMs, notesRun, notesAttemptMs } = data;
  const status = stateText[recording.state];
  const [trying, setTrying] = useState(false);
  async function tryAgain(options?: { redo?: boolean; source?: "home" | "xai" }) {
    setTrying(true);
    try {
      await post(endpoint + "/" + encodeURIComponent(recording.id) + "/retry", options?.redo ? { redo: true, ...(options.source ? { source: options.source } : {}) } : undefined);
      toast(d, options?.redo ? (options.source === "xai" ? "Redoing speakers with xAI." : "Redoing speakers.") : "Trying this recording again.");
      again();
    } catch (error) {
      // The server's own plain words ("The audio for this recording is no longer on your OS.").
      toast(d, error instanceof ApiError && error.status < 500 && error.message ? error.message : "Couldn't try again. Wait a moment and try again.", true);
    } finally { setTrying(false); }
  }
  return <article>
    <Sec label={recording.title} />
    <p className="muted">{describe(recording)}</p>
    {audio && <audio controls preload="none" src={endpoint + "/" + encodeURIComponent(recording.id) + "/audio"} aria-label="Play recording" />}
    {status && <p role="status">{status}</p>}
    {recording.state === "failed" && <p>
      {recording.retryAt && <span className="muted">Your OS will try again by itself at {clock.format(new Date(recording.retryAt))}. </span>}
      <Button disabled={trying || s.demo} onClick={() => void tryAgain()}>Try again</Button>
    </p>}
    {recording.state === "ready" && audio && <p className="phone-recording-acts">
      <Button disabled={trying || s.demo} onClick={() => void tryAgain({ redo: true })}>
        {trying ? "Starting…" : "Redo speakers"}
      </Button>
      {xaiAvailable && <Button kind="ghost" disabled={trying || s.demo} onClick={() => void tryAgain({ redo: true, source: "xai" })}>
        Redo with xAI
      </Button>}
    </p>}
    {recording.state === "ready" && audio && xaiAvailable && <p className="muted small">Redo with xAI sends the recording’s audio to xAI on your Grok sign-in.</p>}
    {(recording.summary || summaryNote) && <section><h4>Notes</h4>
      {recording.summary && <Markdown source={recording.summary} textOnly />}
      {notesRun && <p className="muted small">Notes written in {duration(notesRun.ms)} by {notesRun.by}</p>}
      {summaryNote && <p role="status">{summaryNote}</p>}
      {summaryNote && notesAttemptMs !== null && <p className="muted small">Tried for {duration(notesAttemptMs)}</p>}
    </section>}
    {!!recording.todos.length && <section><h4>To-Dos</h4><ul>{recording.todos.map((todo, i) => <li key={i}>{todo}</li>)}</ul></section>}
    {recording.thoughts && <section><h4>My Thoughts</h4><p className="phone-recording-words">{recording.thoughts}</p></section>}
    {(segments.length > 0 || recording.marks.length > 0 || recording.parts.some((p) => p.gap)) && <section><h4>Transcript</h4>
      {transcriptMs !== null && <p className="muted small">Transcript ready in {duration(transcriptMs)}</p>}
      <ol>{transcriptRows(recording, segments).map((row, i) => <li key={i}>
      <span className="muted">{audioTime(row.at)}</span>
      <div>{"gap" in row ? <span className="muted">{row.gap}</span> : "marker" in row ? <mark>Marked</mark> : <>
        <strong>{row.speaker}</strong>{row.mark && <mark>Marked</mark>}<div className="phone-recording-words">{row.text}</div>
      </>}</div>
    </li>)}</ol></section>}
  </article>;
}
