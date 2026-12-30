// One assignment: when it's due and where it stands, the instructions (Canvas's HTML, cleaned on the server and again
// here, never run), the files that came from Canvas, her own files in My work (drop more in), notes, and handing it in.
// On an OS with a Winston AI key, a Word, Markdown or text file in My work can be scored for AI-written text (AI check,
// server/office-aicheck.ts): the score and the sentences to look at show here, and Show the lines opens it with them
// marked (lib/aicheck.ts handOff). No rewriting from here: the student rewrites their own lines.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { ArrowLeft, Check, Copy, Download, ExternalLink, FileText, FolderOpen, ListPlus, Loader2, Plus, ScanText, Send, Trash2, TriangleAlert } from "lucide-react";
import { useStore, toast } from "../../lib/store";
import { api, del, patch, post } from "../../lib/api";
import { Button, copyText, Empty, Loading, Menu, PageHead, Sec } from "../../components/ui";
import { openMenu, type MenuItem } from "../../components/ContextMenu";
import { useConfirm, usePrompt } from "../../components/Dialog";
import { bytes } from "../../lib/format";
import { has } from "../../lib/instance";
import { DEMO_BLOCKED, demoNet, isDemo } from "../../lib/demo-mode";
import { aiReadable, band, creditsNow, handOff, useAiCheck, VERDICT, type AiCheck } from "../../lib/aicheck";
import { fileLoc, officeOn } from "../../lib/office";
import { openOffice } from "../../office/open";
import { useRoomForSide } from "../../lib/viewport";
import { reloadSchool } from "../../lib/school-data";
import { bucketOf, fmtDue, fmtScore, STATUS_LABEL, SUBMIT_LABEL, timeLeft, type AssignmentDetail, type SchoolFile } from "../../lib/school";
import { setNav } from "./nav";
import { newKinds, newDocument, openFile, openFolder, schoolFileUrl, type Area } from "./open";
import { SubmitDialog } from "./submit";

// Canvas's markup, a second time: the server already rebuilt it from an allowlist; this is the browser's own check on
// whatever arrives. No scripts, styles, frames or forms; links open in a new tab and only go to http(s) or mailto.
const CLEAN = {
  ALLOWED_TAGS: ["p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "a", "strong", "b", "em", "i", "u", "s", "del", "sub", "sup", "blockquote", "pre", "code", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "img", "span", "div", "dl", "dt", "dd", "small", "mark"],
  ALLOWED_ATTR: ["href", "title", "src", "alt", "width", "height", "colspan", "rowspan", "start", "target", "rel", "loading", "referrerpolicy"],
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:)/i, ALLOW_DATA_ATTR: false,
};
function Instructions({ html }: { html: string }) {
  const safe = useMemo(() => {
    const out = DOMPurify.sanitize(html, CLEAN) as string;
    const box = document.createElement("template");
    box.innerHTML = out;
    box.content.querySelectorAll("a").forEach((a) => {
      if (!a.getAttribute("href")) return a.replaceWith(...a.childNodes); // a link with nowhere allowed to go is just its words
      a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener noreferrer nofollow");
    });
    box.content.querySelectorAll("img").forEach((i) => { i.setAttribute("loading", "lazy"); i.setAttribute("referrerpolicy", "no-referrer"); });
    return box.innerHTML;
  }, [html]);
  if (!safe.trim()) return <div className="muted">No instructions were posted.</div>;
  return <div className="md sch-instructions" dangerouslySetInnerHTML={{ __html: safe }} />;
}

// AI check scores, by assignment and file, kept while the OS is open (a check costs Winston credits)
const checked = new Map<string, { check?: AiCheck; error?: string }>();
function FileList({ id, area, files, empty }: { id: string; area: Area; files: SchoolFile[]; empty: string }) {
  const { d } = useStore();
  const ai = useAiCheck();
  const room = useRoomForSide(); // (Show the lines needs the column beside the page, which a phone doesn't have)
  const [busy, setBusy] = useState<string | null>(null);
  const [listed, setListed] = useState<string | null>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  if (!files.length) return <div className="sch-file-empty">{empty}</div>;
  const key = (f: SchoolFile) => `${id}\n${f.rel}`;
  const check = async (f: SchoolFile) => {
    if (isDemo()) return toast(d, DEMO_BLOCKED);
    setBusy(f.rel);
    try { const c = await post<AiCheck>(`/os/api/school/assignments/${encodeURIComponent(id)}/aicheck`, { rel: f.rel }); checked.set(key(f), { check: c }); creditsNow(c.credits.left); }
    catch (e: any) { checked.set(key(f), { error: e?.message ?? String(e) }); }
    finally { setBusy(null); redraw(); }
  };
  // the document, opened with the sentences marked (no second check)
  const lines = (f: SchoolFile, c: AiCheck) => { if (!f.files) return; const loc = fileLoc(f.files.ws, f.files.path); handOff(loc, c); openOffice(d, loc, f.name); };
  const left = ai.credits === null ? "" : ` Winston said ${ai.credits.toLocaleString()} were left.`;
  return (
    <div className="sch-files">
      {files.map((f) => {
        const r = area === "work" ? checked.get(key(f)) : undefined;
        const flagged = r?.check ? r.check.sentences.filter((x) => band(x.score) !== "human") : [];
        const items: MenuItem[] = [
          { label: "Open", icon: <FileText size={14} />, onClick: () => openFile(d, id, area, f) },
          { label: "Download", icon: <Download size={14} />, onClick: () => { const a = document.createElement("a"); a.href = schoolFileUrl(id, area, f.rel, true); a.download = f.name; a.click(); } },
          ...(area === "work" && ai.on && aiReadable(f.name) ? ["sep" as const, {
            label: r?.check ? "AI check again" : "AI check", icon: <ScanText size={14} />, disabled: busy !== null, onClick: () => void check(f),
            note: `Scores how much of it reads as written by AI. Its words go to Winston AI (gowinston.ai), a credit a word.${left}`,
          }] : []),
        ];
        return (
          <div key={f.rel} className="sch-file-wrap">
            <div className="list-row sch-file" onContextMenu={(e) => openMenu(e, items)}>
              <FileText size={16} className="dim" />
              <button className="sch-file-open" onClick={() => openFile(d, id, area, f)} title={`Open ${f.rel}`}>{f.rel}</button>
              {busy === f.rel ? <span className="sch-due"><Loader2 size={12} className="spin" /> Checking…</span> : <span className="sch-due">{bytes(f.size)}</span>}
              <div className="row-acts"><Menu label={`More for ${f.name}`} size="sm" kind="ghost" align="end" items={items} /></div>
            </div>
            {r?.error && <div className="sch-aic err">{r.error}</div>}
            {r?.check && (
              <div className={`sch-aic ${band(r.check.score)}`}>
                <div className="sch-aic-head">
                  <span className="sch-aic-score"><b>{r.check.score}%</b> human</span>
                  <span>{VERDICT[band(r.check.score)]}</span>
                  <span className="grow" />
                  {flagged.length > 0 && <Button size="sm" kind="ghost" pressed={listed === f.rel} onClick={() => setListed(listed === f.rel ? null : f.rel)}>{flagged.length} sentence{flagged.length === 1 ? "" : "s"} to look at</Button>}
                  {f.files && officeOn() && room && flagged.length > 0 && <Button size="sm" onClick={() => lines(f, r.check!)} title="Open it with those sentences marked">Show the lines</Button>}
                </div>
                {r.check.shaky && <div className="dim">Under 600 characters: Winston says scores this short aren't reliable.</div>}
                {(r.check.tricks.zeroWidth || r.check.tricks.lookAlike) && <div className="sch-aic-warn"><TriangleAlert size={12} /> Winston found hidden characters in the text (invisible spaces or look-alike letters), which teachers' checkers treat as an attempt to fool a detector. Take them out.</div>}
                {listed === f.rel && (
                  <ol className="sch-aic-list">
                    {flagged.map((x, i) => <li key={i} className={band(x.score)}><span className="mono">{x.score}%</span> {x.text.trim()}</li>)}
                  </ol>
                )}
                <div className="sch-aic-foot dim">{[r.check.credits.used !== null && `${r.check.credits.used.toLocaleString()} credits used`, r.check.credits.left !== null && `${r.check.credits.left.toLocaleString()} left`].filter(Boolean).join(" · ")} · an estimate, not proof</div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function AssignmentPage({ id, back }: { id: string; back: string }) {
  const { s, d } = useStore();
  const [x, setX] = useState<AssignmentDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [now, setNow] = useState(Date.now());
  const input = useRef<HTMLInputElement>(null);
  const confirm = useConfirm(), ask = usePrompt();
  const load = useCallback(() => api<AssignmentDetail>(`/os/api/school/assignments/${encodeURIComponent(id)}`).then((r) => { setX(r); setErr(null); return r; }).catch((e) => { setErr(e.message); return null; }), [id]);
  useEffect(() => { load().then((r) => r && setNotes(r.notes)); }, [load]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  // files change outside this page (saved in Files, copied into the folder): look again when the page comes back into view
  useEffect(() => { const f = () => { if (document.visibilityState === "visible") load(); }; window.addEventListener("focus", f); document.addEventListener("visibilitychange", f); return () => { window.removeEventListener("focus", f); document.removeEventListener("visibilitychange", f); }; }, [load]);

  const backBtn = <Button kind="ghost" size="sm" icon={<ArrowLeft size={13} />} onClick={() => setNav({ open: null })}>{back}</Button>;
  if (err && !x) return <div className="page"><PageHead back={backBtn} title="Assignment" /><Empty title="Assignment Not Loaded" action={<Button onClick={() => void load()}>Try again</Button>}>{err}</Empty></div>;
  if (!x) return <div className="page"><Loading label="Opening the assignment…" /></div>;
  const a = x.assignment, c = x.course, zone = x.tz;
  const done = a.status === "done", handedIn = a.status === "submitted" || a.status === "graded";
  const act = async (f: () => Promise<unknown>, ok?: string) => { setBusy(true); try { await f(); if (ok) toast(d, ok); await load(); void reloadSchool(); } catch (e: any) { toast(d, e.message, true); } setBusy(false); };
  const upload = async (list: FileList | File[]) => {
    const files = [...list];
    if (!files.length) return;
    if (demoNet()) return toast(d, DEMO_BLOCKED);
    setBusy(true);
    let ok = 0;
    for (const f of files) {
      try {
        const r = await fetch(`/os/api/school/assignments/${encodeURIComponent(id)}/work?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
        ok++;
      } catch (e: any) { toast(d, `${f.name}: ${e.message}`, true); }
    }
    if (ok) toast(d, `Added ${ok} file${ok > 1 ? "s" : ""} to My work`);
    await load(); void reloadSchool();
    setBusy(false);
  };
  const saveNotes = () => { if (notes !== x.notes && !demoNet()) void patch(`/os/api/school/assignments/${id}`, { notes }).then((r: AssignmentDetail) => setX(r)).catch((e) => toast(d, e.message, true)); };
  const toJot = () => act(() => post("/os/api/jot", { kind: "task", text: `${c.code || c.name}: ${a.name}${a.dueAt ? ` (due ${fmtDue(a.dueAt, zone, a.allDay)})` : ""}` }), "Added to your Jot tasks");
  const remove = async () => {
    if (!(await confirm({ title: `Remove “${a.name}”?`, body: "It comes off School and your lists. Its folder and everything in it stay on disk.", yes: "Remove", danger: true }))) return;
    try { await del(`/os/api/school/assignments/${id}`); setNav({ open: null }); await reloadSchool(); toast(d, "Removed (the folder is still there)"); } catch (e: any) { toast(d, e.message, true); }
  };
  const bucket = bucketOf(a, now, zone);
  const types = a.submissionTypes.filter((t) => t !== "none" && t !== "not_graded").map((t) => SUBMIT_LABEL[t] ?? t).join(", ");
  // one word for where it stands; the date says the rest (red once it's late)
  const word = a.status === "graded" ? fmtScore(a) || "Graded" : a.status === "not-started" ? (a.missing ? "Missing" : "") : STATUS_LABEL[a.status];
  const folderFiles = x.folderFiles;
  const more: MenuItem[] = [
    ...(a.url ? [{ label: "Open in Canvas", icon: <ExternalLink size={14} />, onClick: () => void window.open(a.url!, "_blank", "noopener,noreferrer") }] : []),
    ...(has("jot") && !s.demo ? [{ label: "Add to Jot tasks", icon: <ListPlus size={14} />, disabled: busy, onClick: toJot }] : []),
    ...(folderFiles && has("files") ? [{ label: "Open its folder in Files", icon: <FolderOpen size={14} />, onClick: () => openFolder(d, s.files.open.School ?? [], folderFiles) }] : []),
    ...(x.folderAbs ? [{ label: "Copy the folder's path", icon: <Copy size={14} />, onClick: async () => toast(d, (await copyText(x.folderAbs!)) ? "Folder path copied" : "Couldn't copy") }] : []),
    ...(a.source === "manual" ? ["sep" as const, { label: "Remove", icon: <Trash2 size={14} />, danger: true, onClick: remove }] : []),
  ];
  const last = x.submissions.find((r) => r.ok);
  const workFolder = x.folderFiles ? { ws: x.folderFiles.ws, path: `${x.folderFiles.path}/My work` } : null;

  return (
    <div className="page sch-page" style={{ ["--c" as any]: c.color }}>
      <PageHead back={backBtn} title={a.name}
        sub={<>
          {word && <>{word} · </>}{a.dueAt ? "Due " : ""}{fmtDue(a.dueAt, zone, a.allDay)}
          {a.dueAt && bucket !== "done" && <> · <span className={`sch-left ${bucket === "overdue" ? "late" : ""}`}>{timeLeft(a.dueAt, now)}</span></>}
          {a.points !== null && a.status !== "graded" && ` · ${+a.points.toFixed(2)} points`}
          {types && ` · ${types}${x.allowedExtensions.length ? ` (${x.allowedExtensions.map((e) => `.${e}`).join(", ")})` : ""}`}
          {x.allowedAttempts !== null && ` · ${x.attempt ?? 0} of ${x.allowedAttempts} attempts used`}
        </>}
        actions={<>
          {!handedIn && <Button pressed={done} disabled={busy} icon={<Check size={14} />} onClick={() => act(() => patch(`/os/api/school/assignments/${id}`, { done: !done }), done ? "Back on your list" : "Ticked off")}>{done ? "Done" : "Mark done"}</Button>}
          {x.canSubmit.length > 0 && <Button kind="primary" icon={<Send size={14} />} disabled={busy} onClick={() => setSubmitting(true)}>{handedIn ? "Submit again…" : "Submit to Canvas…"}</Button>}
          {more.length > 0 && <Menu label="More for this assignment" align="end" items={more} />}
        </>} />
      {a.movedFrom !== null && <div className="banner sch-banner"><TriangleAlert size={14} /> <span>The due date moved{a.movedFrom ? ` (it was ${fmtDue(a.movedFrom, zone)})` : ""}. Your folder stays where it is, in {a.week}.</span></div>}
      {a.gone && <div className="banner alert sch-banner"><TriangleAlert size={14} /> <span>This assignment isn't in Canvas any more. Its folder and your files are still here.</span></div>}
      {last && <div className="banner sch-banner sch-sent"><Check size={14} /> <span>Submitted {fmtDue(last.confirmation?.submittedAt ?? last.at, zone)}{last.attempt ? ` · attempt ${last.attempt}` : ""}{last.confirmation?.id ? ` · Canvas confirmation #${last.confirmation.id}` : ""}{last.files.length ? ` · ${last.files.map((f) => f.name).join(", ")}` : ""}</span>
        {last.confirmation?.url && <a className="btn sm" href={last.confirmation.url} target="_blank" rel="noreferrer noopener"><ExternalLink size={12} /> See it in Canvas</a>}</div>}

      {x.submitNote && <div className="set-hint sch-note">{x.submitNote}</div>}

      <div className="sch-cols">
        <div>
          <Sec label="Instructions" />
          <div className="panel panel-body"><Instructions html={x.description} /></div>
          {x.rubric.length > 0 && <>
            <Sec label="Rubric" />
            <div className="panel sch-rubric">
              {x.rubric.map((r, i) => (
                <div key={i} className="sch-rubric-row">
                  <div><b>{r.description}</b>{r.long && <div className="set-hint">{r.long}</div>}</div>
                  <div className="num">{r.points !== null ? `${r.points} pts` : ""}</div>
                  <div className="set-hint">{r.ratings.map((t) => `${t.points !== null ? `${t.points}: ` : ""}${t.description}`).join(" · ")}</div>
                </div>
              ))}
            </div>
          </>}
          <Sec label="Notes" />
          <textarea className="textarea sch-notes" rows={5} value={notes} maxLength={20000} placeholder="Your own notes on this one. Saved here, never sent to Canvas." onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} />
        </div>

        <div>
          <Sec label="My Work" help="Files saved here go into this assignment's folder. You can drop files in too." right={x.folderAbs ? <>
            <Button size="sm" disabled={busy} onClick={() => input.current?.click()}>Add files</Button>
            {workFolder && newKinds().length > 0 && <Menu label="Make a new file here" icon={<Plus size={14} />} size="sm" align="end" disabled={busy} items={newKinds().map((k) => ({
              label: `New ${k.label.toLowerCase()}`,
              onClick: async () => { const name = await ask({ title: `New ${k.label}`, label: "Name", value: a.name, yes: "Make it" }); if (name?.trim() && (await newDocument(d, workFolder, k.kind, name))) void load(); },
            }))} />}
            <input ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files?.length) void upload(e.target.files); e.target.value = ""; }} />
          </> : undefined} />
          {!x.folderAbs ? (
            <div className="panel panel-body">
              <div className="set-hint sch-hint-top">This assignment has no folder yet{a.folder ? ": the School folder isn't reachable right now." : "."}</div>
              {!a.folder && <Button className="sch-make-folder" disabled={busy} icon={<FolderOpen size={14} />} onClick={() => act(() => post(`/os/api/school/assignments/${id}/folder`), "Folder made")}>Make the folder</Button>}
            </div>
          ) : (
            <div className={`panel sch-drop ${over ? "over" : ""}`}
              onDragOver={(e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); setOver(true); } }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); setOver(false); void upload(e.dataTransfer.files); }}>
              <FileList id={id} area="work" files={x.myWork} empty="Nothing here yet. Drop files in, or make a note to start." />
            </div>
          )}

          {(x.fromCanvas.length > 0 || x.skipped.length > 0) && <>
            <Sec label={x.materials} />
            <div className="panel">
              {x.fromCanvas.length > 0 && <FileList id={id} area="canvas" files={x.fromCanvas} empty="" />}
              {x.skipped.map((f) => <div key={f.name} className="sch-file skipped"><TriangleAlert size={14} className="dim" /><span><b>{f.name}</b>: {f.note}</span></div>)}
            </div>
          </>}

          {x.submissions.length > 0 && <>
            <Sec label="Sent from Here" />
            <div className="panel sch-sent-list">
              {x.submissions.map((r) => (
                <div key={r.id} className="list-row sch-sent-row">
                  <div className="sch-sent-what">{fmtDue(r.confirmation?.submittedAt ?? r.at, zone)} · {SUBMIT_LABEL[r.type] ?? r.type}{r.attempt && r.ok ? ` · attempt ${r.attempt}` : ""}{r.files.length ? ` · ${r.files.map((f) => f.name).join(", ")}` : ""}
                    {r.error && <span className="set-hint sch-block">{r.error}</span>}</div>
                  <span className={`sch-due ${r.ok ? "" : "late"}`}>{r.ok ? "Submitted" : "Not sent"}</span>
                </div>
              ))}
            </div>
          </>}
        </div>
      </div>
      {submitting && <SubmitDialog x={x} zone={zone} onClose={(changed) => { setSubmitting(false); if (changed) { void load(); void reloadSchool(); } }} />}
    </div>
  );
}
