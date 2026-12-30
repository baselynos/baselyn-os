// Handing an assignment in from the OS. Two steps, and the second can't be skipped: pick what to send, then a confirm
// page the server wrote — the class, the assignment, each file and its size, which attempt this is, whether the file
// types are allowed — and only "Submit to Canvas" on that page sends it. The server won't send without the confirm
// step's own check value, so what goes is exactly what was reviewed.
import { useState } from "react";
import { ArrowLeft, Check, ExternalLink, Send, TriangleAlert } from "lucide-react";
import { Button, Seg } from "../../components/ui";
import { Dialog } from "../../components/Dialog";
import { ApiError, post } from "../../lib/api";
import { bytes } from "../../lib/format";
import { extOf, fmtDue, SUBMIT_LABEL, type AssignmentDetail, type SentRow, type SubmitPreview, type SubmitType } from "../../lib/school";

type Review = SubmitPreview & { final: string };

export function SubmitDialog({ x, zone, onClose }: { x: AssignmentDetail; zone: string; onClose: (changed: boolean) => void }) {
  const a = x.assignment, id = a.id;
  const [type, setType] = useState<SubmitType>(x.canSubmit[0]);
  const [picked, setPicked] = useState<string[]>(x.myWork.length === 1 ? [x.myWork[0].rel] : []);
  const [body, setBody] = useState(""), [url, setUrl] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState<SentRow | null>(null);
  const [changed, setChanged] = useState(false);
  const what = () => ({ type, files: type === "online_upload" ? picked : [], body: type === "online_text_entry" ? body : "", url: type === "online_url" ? url : "" });
  const allowed = (name: string) => !x.allowedExtensions.length || x.allowedExtensions.includes(extOf(name));
  const ready = type === "online_upload" ? picked.length > 0 : type === "online_text_entry" ? !!body.trim() : !!url.trim();

  const toReview = async () => {
    setBusy(true); setErr(null);
    try { setReview(await post<Review>(`/os/api/school/assignments/${id}/submit/check`, what())); setSure(false); }
    catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const send = async () => {
    if (!review || !sure) return;
    setBusy(true); setErr(null);
    try {
      const r = await post<{ sent: SentRow }>(`/os/api/school/assignments/${id}/submit`, { ...what(), confirm: true, check: review.check });
      setSent(r.sent); setChanged(true);
    } catch (e: any) {
      setErr(e.message); setChanged(true);
      if (e instanceof ApiError && e.status === 409) setReview(null); // something changed since the review: back to step one
    }
    setBusy(false);
  };
  const close = () => { if (!busy) onClose(changed); };

  const title = sent ? "Submitted" : review ? `Step 2 of 2 · Check It, Then Submit to Canvas` : "Step 1 of 2 · What You're Handing In";
  const footer = sent ? <>
    {sent.confirmation?.url && <a className="btn" href={sent.confirmation.url} target="_blank" rel="noreferrer noopener"><ExternalLink size={13} /> See it in Canvas</a>}
    <Button kind="primary" onClick={close}>Done</Button>
  </> : review ? <>
    <Button kind="ghost" icon={<ArrowLeft size={13} />} disabled={busy} onClick={() => setReview(null)}>Change</Button>
    <span className="grow" />
    <Button kind="ghost" disabled={busy} onClick={close}>Cancel</Button>
    <Button kind="primary" icon={<Send size={13} />} disabled={busy || !sure || review.blocks.length > 0} onClick={send}>{busy ? "Submitting…" : `Submit to Canvas`}</Button>
  </> : <>
    <span className="set-hint grow sch-submit-note">Nothing is sent yet.</span>
    <Button kind="ghost" onClick={close}>Cancel</Button>
    <Button kind="primary" disabled={busy || !ready} onClick={toReview}>{busy ? "Checking…" : "Review"}</Button>
  </>;

  return (
    <Dialog title={title} label="Submit to Canvas" className="sch-submit" busy={busy} keepOnOutside={!sent} onClose={close} footer={footer}>
        {sent ? (
          <>
            <div className="sch-done"><Check size={22} /><div>
              <div className="set-label">Submitted {fmtDue(sent.confirmation?.submittedAt ?? sent.at, zone)}</div>
              <div className="set-hint">{[sent.attempt ? `Attempt ${sent.attempt}` : "", sent.confirmation?.id ? `Canvas confirmation #${sent.confirmation.id}` : "", sent.files.map((f) => f.name).join(", ")].filter(Boolean).join(" · ")}</div>
            </div></div>
          </>
        ) : review ? (
          <>
            <dl className="sch-review">
              <dt>Goes to</dt><dd>Canvas at {review.host}</dd>
              <dt>Class</dt><dd>{[review.course.code, review.course.name].filter(Boolean).join(" — ")}</dd>
              <dt>Assignment</dt><dd>{review.assignment.name}</dd>
              <dt>Due</dt><dd>{fmtDue(review.assignment.dueAt, zone, a.allDay)}{review.late ? " — past due" : ""}</dd>
              <dt>Attempt</dt><dd>{review.attempt}{review.attemptsAllowed ? ` of ${review.attemptsAllowed}` : " (no limit set)"}</dd>
              {review.type === "online_upload" && <><dt>Files</dt><dd>
                {review.files.map((f) => <div key={f.rel} className={`sch-review-file ${f.allowed ? "" : "bad"}`}><span className="ellipsis">{f.name}</span><span className="mono">{bytes(f.size)}</span><span className="mono">{f.allowed ? "type OK" : "type not allowed"}</span></div>)}
                {review.allowedExtensions.length > 0 && <div className="set-hint">This assignment takes {review.allowedExtensions.map((e) => `.${e}`).join(", ")}.</div>}
              </dd></>}
              {review.text && <><dt>Text</dt><dd>{review.text.words} word{review.text.words === 1 ? "" : "s"}, {review.text.chars} characters<div className="sch-review-text">{body.trim().slice(0, 400)}{body.trim().length > 400 ? "…" : ""}</div></dd></>}
              {review.url && <><dt>Link</dt><dd className="mono sch-break">{review.url}</dd></>}
            </dl>
            {review.blocks.map((b) => <div key={b} className="banner alert sch-banner"><TriangleAlert size={14} /> <span>{b}</span></div>)}
            {review.warnings.map((w) => <div key={w} className="banner sch-banner"><TriangleAlert size={14} /> <span>{w}</span></div>)}
            {!review.blocks.length && <label className="sch-sure"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> <span><b>{review.final}</b> This is what I want to hand in.</span></label>}
          </>
        ) : (
          <>
            {x.canSubmit.length > 1 && <Seg className="sch-submit-type" label="How to hand it in" value={type} onChange={setType} options={x.canSubmit.map((t) => ({ id: t, label: SUBMIT_LABEL[t] ?? t }))} />}
            {type === "online_upload" && (x.myWork.length ? (
              <div className="sch-pick">
                <div className="set-hint sch-hint-top">Pick from My work{x.allowedExtensions.length ? `. This assignment takes ${x.allowedExtensions.map((e) => `.${e}`).join(", ")}` : ""}.</div>
                {x.myWork.map((f) => (
                  <label key={f.rel} className={`sch-pick-row ${allowed(f.name) ? "" : "bad"}`}>
                    <input type="checkbox" checked={picked.includes(f.rel)} onChange={(e) => setPicked(e.target.checked ? [...picked, f.rel] : picked.filter((p) => p !== f.rel))} />
                    <span className="ellipsis">{f.rel}</span><span className="mono">{bytes(f.size)}</span>{!allowed(f.name) && <span className="chip alert">.{extOf(f.name) || "?"} not allowed</span>}
                  </label>
                ))}
              </div>
            ) : <div className="muted">There's nothing in My work yet. Add your file there first, then come back.</div>)}
            {type === "online_text_entry" && <textarea className="textarea" rows={10} data-autofocus value={body} maxLength={200000} onChange={(e) => setBody(e.target.value)} placeholder="Write or paste what you're handing in. It's sent as plain text." />}
            {type === "online_url" && <input className="input" data-autofocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… the page you're handing in" />}
          </>
        )}

        {err && <div className="banner alert sch-banner"><TriangleAlert size={14} /> <span>{err}</span></div>}
    </Dialog>
  );
}
