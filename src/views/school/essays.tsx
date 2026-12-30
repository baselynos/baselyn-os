import { useCallback, useEffect, useRef, useState } from "react";
import { Download, FileText, RefreshCw } from "lucide-react";
import { CommsMain } from "../comms";
import { api, post } from "../../lib/api";
import { Agent, has, INSTANCE, ME } from "../../lib/instance";
import { ScopedChatStore, useStore } from "../../lib/store";
import { ESSAYS_API as P, ESSAY_TEXT_MAX, essayChatPrompt, essayScanLabel, essayWords, type EssayDetail, type EssayRevision, type EssayRow, type EssayScan, type EssayStatus } from "../../lib/school-essays";
import { fmtWhen } from "../../lib/when";
import { bytes } from "../../lib/format";
import { Button, EmptyLine, Field, FoldButton, Menu, PageHead, Sec } from "../../components/ui";
import { useConfirm } from "../../components/Dialog";
import "./essays.css";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const key = (id: string, revision: string) => `bwos.essay-check.${id}.${revision}`;
function pendingId(id: string, revision: string) {
  try { const v = localStorage.getItem(key(id, revision)); return v && UUID.test(v) ? v : null; } catch { return null; }
}

export function SchoolEssays() {
  const { s, d } = useStore();
  const confirm = useConfirm();
  const [rows, setRows] = useState<EssayRow[]>([]), [status, setStatus] = useState<EssayStatus | null>(null);
  const [detail, setDetail] = useState<EssayDetail | null>(null), [picked, setPicked] = useState("");
  const [title, setTitle] = useState(""), [instructions, setInstructions] = useState(""), [text, setText] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [confirmScan, setConfirmScan] = useState(false), [uncertain, setUncertain] = useState(false);
  const [proof, setProof] = useState(false);
  const active = useRef(false), handedOff = useRef(false), file = useRef<HTMLInputElement>(null);
  const allowed = !s.demo && ME.role === "owner" && has("school");
  const selected = detail?.revisions.find((r) => r.id === picked) ?? null;
  const latest = detail?.revisions.at(-1);
  const dirty = selected ? selected.title !== title || selected.instructions !== instructions || selected.text !== text : !!(title || instructions || text);
  const scans = detail?.scans.filter((scan) => scan.revisionId === picked) ?? [], scan = scans.at(-1);
  const estimate = essayWords(selected?.text ?? "");

  function fill(value: EssayDetail, revision?: string) {
    const r = value.revisions.find((x) => x.id === revision) ?? value.revisions.at(-1)!;
    setDetail(value); setPicked(r.id); setTitle(r.title); setInstructions(r.instructions); setText(r.text); setConfirmScan(false);
    setUncertain(!!pendingId(value.id, r.id) && !value.scans.some((sc) => sc.requestId === pendingId(value.id, r.id) && sc.state !== "pending"));
  }
  async function refresh() {
    const next = await api<{ essays: EssayRow[]; status: EssayStatus }>(P);
    setRows(next.essays); setStatus(next.status);
    return next;
  }
  async function act(work: () => Promise<void>) {
    if (!allowed || active.current) return;
    active.current = true; setBusy(true); setError(""); setNotice("");
    try { await work(); } catch (e: any) { setError(e.message ?? "Essays are unavailable."); } finally { active.current = false; setBusy(false); }
  }

  useEffect(() => {
    let live = true;
    setRows([]); setStatus(null); setDetail(null); setPicked(""); setTitle(""); setInstructions(""); setText("");
    if (!allowed) return;
    api<{ essays: EssayRow[]; status: EssayStatus }>(P).then((v) => { if (live) { setRows(v.essays); setStatus(v.status); } }).catch((e) => live && setError(e.message));
    const query = new URLSearchParams(location.search), essay = query.get("essayChat"), revision = query.get("revision");
    if (essay && revision && UUID.test(essay) && UUID.test(revision) && !handedOff.current) {
      api<EssayDetail>(`${P}/${essay}`).then((value) => {
        if (!live || handedOff.current) return;
        const rev = value.revisions.find((r) => r.id === revision);
        if (!rev) throw Error("That saved revision is unavailable.");
        if (!has("crew")) throw Error("Crew chat is off on this OS. Enable Crew to discuss the essay.");
        handedOff.current = true;
        d({ type: "crewDraft", profile: INSTANCE.agentProfile, text: essayChatPrompt(rev), send: false });
      }).catch((e) => live && setError(e.message));
    }
    return () => { live = false; };
  }, [allowed]);

  useEffect(() => {
    if (!allowed || !detail || !detail.scans.some((sc) => sc.state === "pending")) return;
    const timer = setInterval(() => {
      api<EssayDetail>(`${P}/${detail.id}`).then((next) => { setDetail(next); void refresh().catch(() => {}); }).catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [allowed, detail?.id, detail?.scans.some((sc) => sc.state === "pending")]);

  const abandon = async () => !dirty || await confirm({ title: "Discard these edits?", body: "The edits you haven't saved go. Saved revisions and original uploads stay as they are.", yes: "Discard", danger: true });
  const open = async (id: string) => { if (await abandon()) void act(async () => fill(await api<EssayDetail>(`${P}/${id}`))); };
  const save = () => void act(async () => {
    const value = detail ? await post<EssayDetail>(`${P}/${detail.id}/revisions`, { base: latest!.id, title, instructions, text }) : await post<EssayDetail>(P, { title, instructions, text });
    fill(value); await refresh(); setNotice("Saved as a new revision. It isn't checked until you ask for a check.");
  });
  const upload = (fileObj: File) => void act(async () => {
    if (!detail || dirty) throw Error("Save your draft before importing another file.");
    if (fileObj.size > (/\.docx$/i.test(fileObj.name) ? 25 * 1024 ** 2 : 2_000_000)) throw Error("File too large: Word 25 MB; text 2 MB.");
    try {
      fill(await api<EssayDetail>(`${P}/${detail.id}/uploads?name=${encodeURIComponent(fileObj.name)}&base=${latest!.id}`, { method: "POST", body: fileObj }));
      setNotice("Your file is kept as it was. Its text is a new revision, not checked yet.");
    } catch (e) { const current = await api<EssayDetail>(`${P}/${detail.id}`).catch(() => null); if (current) setDetail(current); throw e; }
    await refresh();
  });
  const check = () => void act(async () => {
    if (!detail || !selected || dirty || !confirmScan) return;
    const requestId = pendingId(detail.id, selected.id) ?? crypto.randomUUID();
    localStorage.setItem(key(detail.id, selected.id), requestId); setUncertain(true); setConfirmScan(false);
    try {
      const result = await post<EssayScan>(`${P}/${detail.id}/checks`, { revisionId: selected.id, requestId, confirm: true });
      if (result.state !== "pending") { localStorage.removeItem(key(detail.id, selected.id)); setUncertain(false); }
      const value = await api<EssayDetail>(`${P}/${detail.id}`); setDetail(value); await refresh();
      setNotice(result.state === "complete" ? "Winston's Human score is saved with this revision." : "No clear score came back. The request is kept, and nothing is sent again on its own.");
    } catch (e) { setNotice("It isn't clear whether that check went through. Look up the saved check before you send another. Nothing is sent again on its own."); throw e; }
  });
  const lookup = () => void act(async () => {
    if (!detail || !selected) return;
    const requestId = pendingId(detail.id, selected.id); if (!requestId) { setUncertain(false); return; }
    try {
      const result = await api<EssayScan>(`${P}/${detail.id}/checks/${requestId}`);
      if (result.state !== "pending") { localStorage.removeItem(key(detail.id, selected.id)); setUncertain(false); }
      setDetail(await api<EssayDetail>(`${P}/${detail.id}`)); await refresh();
      setNotice(result.state === "pending" ? "That check is still running. No new one was sent." : "Loaded the saved result. No new check was sent.");
    } catch (e: any) {
      if (e.status !== 404) throw e;
      await refresh(); setUncertain(false);
      setNotice("No saved check was found. If you check again it counts as the same request, so it can't spend twice.");
    }
  });
  const acceptReply = async (reply: string) => {
    if (!(await abandon())) return;
    setText(reply);
    setNotice("The reply is in your draft for you to read. It isn't saved or checked yet. Take out any commentary and check the sources before you save.");
    const editor = document.querySelector<HTMLTextAreaElement>(".essay-text");
    editor?.focus({ preventScroll: true });
    editor?.scrollIntoView({ behavior: "instant", block: "center" });
  };

  return (
    <div className="page school-essays">
      <PageHead title="Essays" help="Your drafts, the files you brought in and every saved revision. Separate from Canvas: nothing is handed in or marked done here."
        actions={allowed && <>
          <Button disabled={busy} onClick={async () => { if (await abandon()) { setDetail(null); setPicked(""); setTitle(""); setInstructions(""); setText(""); setError(""); } }}>New essay</Button>
          <Menu label="More for Essays" align="end" items={[{ label: "Refresh the list and credits", icon: <RefreshCw size={14} />, disabled: busy, onClick: () => void act(async () => { await refresh(); }) }]} />
        </>} />
      {!allowed ? (
        <div className="panel panel-body" role="status">{s.demo ? "Demo — private essays and paid checks are unavailable. Nothing is read, saved or sent." : "Owner sign-in and School are required."}</div>
      ) : (
        <>
          {error && <div className="banner alert" role="alert">{error}</div>}
          {notice && <div className="banner" role="status">{notice}</div>}
          <section className="panel essay-list" aria-label="Saved essays">
            {rows.map((row) => (
              <button key={row.id} className={`list-row essay-row ${detail?.id === row.id ? "selected" : ""}`} aria-current={detail?.id === row.id || undefined} disabled={busy} onClick={() => void open(row.id)}>
                <span className="list-row-main">
                  <span className="list-row-title">{row.title}</span>
                  <span className="list-row-meta">{fmtWhen(row.at)} · {row.revisionCount} revision{row.revisionCount === 1 ? "" : "s"}</span>
                </span>
                <span className="essay-mark">{essayScanLabel(row.scan)}</span>
              </button>
            ))}
            {!rows.length && <EmptyLine>No saved essays yet. Paste a draft below, or save a title first and import a file.</EmptyLine>}
          </section>
          <section className="panel panel-body essay-editor" aria-label="Essay editor">
            <Sec label={detail ? "Saved Essay" : "New Essay"} help="The file you bring in never changes: its plain text becomes a separate revision. The Word download is a new plain document, not the original formatting." />
            {detail && (
              <Field label="Revision">
                <select className="select" value={picked} disabled={busy} onChange={async (e) => { const to = e.target.value; if (await abandon()) fill(detail, to); }}>
                  {detail.revisions.map((r, i) => <option key={r.id} value={r.id}>Revision {i + 1} · {fmtWhen(r.at)}</option>)}
                </select>
              </Field>
            )}
            {selected && selected.id !== latest?.id && <p className="banner">This is an earlier revision. Saving your edits makes a new latest one; nothing is overwritten.</p>}
            <Field label="Title"><input className="input" value={title} maxLength={240} onChange={(e) => setTitle(e.target.value)} /></Field>
            <Field label="Instructions, rubric, citations and notes on your voice"><textarea className="textarea" rows={4} maxLength={30000} value={instructions} onChange={(e) => setInstructions(e.target.value)} /></Field>
            <Field label="Your draft"><textarea className="textarea essay-text" rows={16} maxLength={ESSAY_TEXT_MAX} value={text} onChange={(e) => setText(e.target.value)} /></Field>
            <div className="essay-actions">
              <Button kind="primary" disabled={busy || !title.trim() || (detail !== null && !dirty)} onClick={save}>{busy ? "Working…" : detail ? "Save new revision" : "Save essay"}</Button>
              <Button disabled={busy || !detail || dirty} onClick={() => file.current?.click()}>Import a file</Button>
              {selected && <Menu label="Download this revision" text="Download" icon={<Download size={14} />} items={(["text", "word"] as const).map((as) => ({
                label: as === "text" ? "As text" : "As a Word document", icon: <FileText size={14} />,
                onClick: () => { const a = document.createElement("a"); a.href = `${P}/${detail!.id}/revisions/${selected.id}/${as}`; a.click(); },
              }))} />}
              <input ref={file} type="file" accept=".docx,.md,.markdown,.txt" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} />
              {(!detail || dirty) && <span className="set-hint">Save first, then import a file.</span>}
            </div>
            {selected && <>
              <FoldButton quiet open={proof} onToggle={() => setProof(!proof)} label="Details" />
              {proof && <p className="essay-hash code">Revision {selected.id}<br />SHA-256 {selected.sha256}<br />Saved {selected.at}</p>}
            </>}
            {!!detail?.originals.length && (
              <div>
                <Sec level={3} label="Original Uploads" />
                {detail.originals.map((o) => <p key={o.id}><a href={`${P}/${detail.id}/originals/${o.id}`}>{o.name}</a> <span className="muted"> · {bytes(o.size)} · {fmtWhen(o.at)}</span></p>)}
              </div>
            )}
          </section>
          {selected && detail && (
            <>
              <section className="panel panel-body essay-check" aria-label="Winston check">
                <Sec label="Winston AI Check" help="The Human score is the percentage Winston itself reports, not 100 minus another score. No score is guaranteed. A key that's set isn't proof Winston accepts it: a refused or missing answer counts as no score." />
                <strong>{essayScanLabel(scan)}</strong>
                <p className="set-hint">A detector's score is an estimate, not proof of who wrote it.</p>
                <p>One check sends this saved revision's words to Winston and may use credits. About <b>{estimate.toLocaleString()} word credits</b>; last known balance: <b>{status?.credits === null || status?.credits === undefined ? "unknown" : status.credits.toLocaleString()}</b>{status?.at ? ` (${fmtWhen(status.at)})` : ""}. Nothing is checked, rewritten, sent again or bought on its own.</p>
                {status && !status.on && <p className="banner alert">This OS has no Winston key, so checks are off. Set WINSTON_API_KEY in the OS's env file to turn them on. No check has been sent.</p>}
                {status?.credits !== null && status?.credits !== undefined && status.credits < estimate && <p className="banner alert">There aren't enough credits left for this one. Nothing will be sent.</p>}
                {selected.text.trim().length < 600 && <p className="set-hint">Winston needs at least 300 characters; under 600 its score is less reliable.</p>}
                {dirty && <p className="banner">These edits aren't saved. Save a new revision before you check or discuss them.</p>}
                {uncertain ? (
                  <Button className="essay-go" disabled={busy} onClick={lookup}>Look up the saved check (sends nothing new)</Button>
                ) : (
                  <>
                    <label className="essay-consent">
                      <input type="checkbox" checked={confirmScan} onChange={(e) => setConfirmScan(e.target.checked)} disabled={busy || dirty} /> I approve sending this exact saved revision to Winston for one paid check.
                    </label>
                    <Button className="essay-go" onClick={check} disabled={busy || dirty || !confirmScan || !status?.on || status.inflight || selected.text.trim().length < 300 || selected.text.trim().length > 150000 || (status.credits !== null && status.credits < estimate)}>Check once with Winston</Button>
                  </>
                )}
                {(status?.inflight || scan?.state === "pending") && <p role="status">One check is running. Refreshing this page won't send another.</p>}
                {scans.map((item) => <ScanReport key={item.requestId} scan={item} essay={detail.id} />)}
              </section>
              <EssayChat key={detail.id} essay={detail.id} revision={selected} dirty={dirty} onUseReply={acceptReply} />
            </>
          )}
        </>
      )}
    </div>
  );
}

function EssayChat({ essay, revision, dirty, onUseReply }: { essay: string; revision: EssayRevision; dirty: boolean; onUseReply: (text: string) => void }) {
  const storage = `bwos.essay-chat.${INSTANCE.agentProfile}.${essay}`;
  const [session] = useState<string | null>(() => {
    try { const id = localStorage.getItem(storage); return id && /^[A-Za-z0-9._:-]{1,200}$/.test(id) ? id : null; } catch { return null; }
  });
  const remember = useCallback((id: string | null) => {
    try { if (id) localStorage.setItem(storage, id); else localStorage.removeItem(storage); } catch {}
  }, [storage]);
  const [draft, setDraft] = useState<{ text: string; nonce: number }>();
  return (
    <section className="panel essay-chat" aria-label={`Essay chat with ${Agent}`}>
      <div className="panel-body">
        <Sec label={`Draft or Discuss With ${Agent}`} help={`A separate chat with ${Agent}, just for this essay; your other chats stay as they are. A finished reply has a “Review reply in draft editor” button: edit it and save it as a new revision. The chat's history stays in Crew, and this browser remembers which chat goes with this essay.`}
          right={<Button size="sm" disabled={dirty || !has("crew")} title={dirty ? "Save your edits first" : undefined} onClick={() => setDraft({ text: essayChatPrompt(revision), nonce: Date.now() })}>Put this revision in the chat</Button>} />
        <p className="set-hint">It fills in a message for you to read; you send it. Nothing is checked or handed in on its own.</p>
        {!has("crew") && <p className="banner alert">Crew is off on this OS. Enable Crew in Settings → Features to use agent chat.</p>}
      </div>
      {has("crew") && (
        <div className="essay-chat-host">
          <ScopedChatStore profile={INSTANCE.agentProfile} session={session} onSession={remember}>
            <CommsMain draft={draft} onUseReply={onUseReply} isolatedWorkspace />
          </ScopedChatStore>
        </div>
      )}
    </section>
  );
}

function ScanReport({ scan, essay }: { scan: EssayScan; essay: string }) {
  const [proof, setProof] = useState(false);
  return (
    <details className="essay-report" open={scan.state !== "complete"}>
      <summary>{essayScanLabel(scan)} · {fmtWhen(scan.at)}</summary>
      {proof && <p className="essay-hash code">
        Request {scan.requestId}<br />
        Revision {scan.revisionId}<br />
        Revision SHA-256 {scan.revisionSha256}<br />
        Scanned text SHA-256 {scan.inputSha256}
        {scan.finishedAt && <><br />Finished {scan.finishedAt}</>}
      </p>}
      {scan.error && <p role="status">{scan.error}</p>}
      {scan.result && (
        <>
          <p>{scan.result.credits.used ?? "Unknown"} credits used · {scan.result.credits.left ?? "unknown"} left</p>
          {scan.result.shaky && <p>Short text, so the score is less reliable.</p>}
          {(scan.result.tricks.zeroWidth || scan.result.tricks.lookAlike) && <p className="banner alert">Winston flagged invisible spaces or look-alike characters. Review the original text.</p>}
          <Sec level={3} label="Human Score by Sentence" />
          {scan.result.sentences.length ? (
            <ol>{scan.result.sentences.map((line, i) => <li key={i}><b>{line.score}%</b> {line.text}</li>)}</ol>
          ) : (
            <p>Winston sent no scores by sentence.</p>
          )}
        </>
      )}
      <div className="essay-actions">
        <a className="btn sm" href={`${P}/${essay}/checks/${scan.requestId}`}>Download Winston's full answer</a>
        <FoldButton quiet open={proof} onToggle={() => setProof(!proof)} label="Details" />
      </div>
    </details>
  );
}
