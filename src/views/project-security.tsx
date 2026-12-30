// The Security Check on a project's page (server/project-security.ts): a row that opens in place. The owner names the
// project's own website and presses Run; the score, what to fix (each can become a task) and everything that was looked
// at stay with the project. The run goes on without this page.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { FileText, Plus } from "lucide-react";
import { Button, CheckMark, EmptyLine, FoldButton } from "../components/ui";
import { openProjectHtml } from "../components/DocDrawer";
import { api, ApiError, post } from "../lib/api";
import { ago } from "../lib/format";
import { toast, useStore } from "../lib/store";
import { SECURITY_SCOPE, STATUS_WORDS, byGroup, changeWords, fixBy, fixWords, gainWords, scoreWords, type ProjectSecurity, type SecurityFix, type SecurityStatus } from "../lib/project-security";
import type { Collab } from "./project-collab";
import { useConfirm } from "../components/Dialog";
import { PageFold, useFoldShown } from "./project-folds";
import { OnLink } from "./project-portal";
import "./project-security.css";

const MARK: Record<SecurityStatus, "pass" | "mixed" | "fail" | ""> = { pass: "pass", warn: "mixed", fail: "fail", unknown: "" };
const RUNNING_MS = 4_000;

export function SecurityCheck({ collab }: { collab: Collab }) {
  const { d } = useStore(), confirm = useConfirm();
  const [data, setData] = useState<ProjectSecurity | null>(null), [failed, setFailed] = useState(false), [busy, setBusy] = useState(false);
  const [site, setSite] = useState<string | null>(null), [all, setAll] = useState(false), allId = useId(), revision = useRef(0);
  const path = collab.base + "/security", shown = useFoldShown("security"), running = !!data?.running;
  const load = useCallback(async () => {
    const mine = ++revision.current;
    try { const next = await api<ProjectSecurity>(path); if (mine === revision.current) { setData(next); setFailed(false); } } catch { if (mine === revision.current) setFailed(true); }
  }, [path]);
  // read again with the page's own data (every 30 s and on coming back), and closer while a check runs
  useEffect(() => { void load(); }, [load, collab.data]);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), RUNNING_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  async function act(what: "run" | "task" | "report", fields: Record<string, unknown>, message: string) {
    if (busy) return null;
    setBusy(true);
    revision.current++;
    try {
      const next = await post<ProjectSecurity>(`${path}/${what}`, { ...fields, ...(collab.ref && { projectRef: collab.ref }) });
      revision.current++;
      setData(next);
      return next;
    } catch (error) {
      toast(d, error instanceof ApiError && error.status >= 400 && error.status < 500 ? error.message : message, true);
      return null;
    } finally { setBusy(false); }
  }
  const latest = data?.latest ?? null, typed = site ?? data?.site ?? "", other = !!latest && site !== null && site.trim() !== data?.site;
  const start = async () => { if (await act("run", { site: typed }, "Couldn’t start the check.")) setSite(null); };
  async function task(fix: SecurityFix) {
    if (!await act("task", { run: latest!.id, fix: fix.code }, "Couldn’t make the task.")) return;
    toast(d, "Added to Tasks.");
    void collab.load();
  }
  async function report() {
    const open = !data?.report && !!data?.docsOnLink;
    if (open && !await confirm({ title: "Save it where the share link reaches?", body: "This project’s Docs folder is on the share link, so anyone with the link can open the report.", yes: "Save Report" })) return;
    const saved = data?.report ?? (await act("report", { run: latest!.id, ...(open && { onLink: true }) }, "Couldn’t save the report."))?.report;
    if (!data?.report && !saved) void load();
    if (saved) openProjectHtml(`p:${collab.project}`, saved.path);
  }

  const state = running ? "Checking" : latest ? `${scoreWords(latest)} · ${fixWords(latest)}` : "Not run yet";
  return <PageFold id="security" label="Security Check" state={state}>{shown && (!data
    ? <div className="psc">{failed ? <p className="psc-say">Couldn’t load it. <Button size="sm" onClick={() => void load()}>Try Again</Button></p> : <EmptyLine>Loading…</EmptyLine>}</div>
    : <div className="psc">
      <form className="psc-run" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        <label className="field"><span className="label">This project’s website</span>
          <input className="input" required autoComplete="off" spellCheck={false} autoCapitalize="none" inputMode="url" maxLength={300} placeholder="harborbakery.com" disabled={running}
            value={running ? data.running!.site : typed} onChange={(e) => setSite(e.target.value)} /></label>
        <Button type="submit" disabled={busy || running || collab.stale || !typed.trim()}>{running ? "Checking…" : latest && !other ? "Check Again" : "Run Security Check"}</Button>
      </form>
      <p className="psc-say" role="status">{running ? "This takes up to two minutes. You can leave this page." : other ? "A different website starts fresh: the results below go." : SECURITY_SCOPE}</p>
      {data.failed && !running && <p className="psc-failed" role="alert">{data.failed.message}</p>}
      {latest && <>
        <div className="psc-score">
          <strong className="num">{latest.score ?? "—"}</strong>
          <div className="list-row-main"><span className="list-row-title">{latest.band}</span>
            <span className="list-row-meta">{[latest.site, `checked ${ago(latest.at)}`, changeWords(latest, data.change)].filter(Boolean).join(" · ")}</span></div>
          {data.reports && <Button size="sm" icon={<FileText size={13} />} disabled={busy || collab.stale} onClick={() => void report()}>{data.report ? "Open Report" : "Save Report"}</Button>}
        </div>
        {data.docsOnLink && data.saved && <p className="psc-failed" role="note">The project’s Docs folder is on the share link, so anyone with the link can open a report saved there.</p>}
        {data.change && data.change.worse.length > 0 && <p className="psc-failed">Slipped since last time: {data.change.worse.join(", ")}.</p>}
        {latest.fixes.length > 0 && <ul className="psc-list" aria-label="What to fix">{latest.fixes.map((fix) => <FixRow key={fix.code} fix={fix} task={data.tasks[fix.code]} busy={busy || collab.stale} make={() => void task(fix)} />)}</ul>}
        <div>
          <FoldButton open={all} onToggle={setAll} label="Everything that was checked" count={latest.items.length} controls={allId} />
          {all && <div id={allId} className="psc-all">{byGroup(latest.items).map(([group, items]) => <section key={group} aria-label={group}>
            <h4 className="psc-group">{group}</h4>
            <ul className="psc-list">{items.map((item) => <li key={item.code} className="psc-item">
              <span>{item.label}</span>
              <CheckMark state={MARK[item.status]} label={STATUS_WORDS[item.status]} />
            </li>)}</ul>
          </section>)}</div>}
        </div>
      </>}
      <OnLink collab={collab} share={collab.data?.share ?? null} field="showSecurity" note="People signed in with the PIN see it, and so do the ones you invite in ChatGPT or Claude." />
    </div>)}</PageFold>;
}

function FixRow({ fix, task, busy, make }: { fix: SecurityFix; task?: { id: string; done: boolean }; busy: boolean; make: () => void }) {
  const [open, setOpen] = useState(false), id = useId();
  return <li className="psc-fix">
    <div className="psc-fix-top">
      <div className="psc-fix-name"><FoldButton open={open} onToggle={setOpen} label={<span className="list-row-title">{fix.title}</span>} controls={id} />
        <span className="list-row-meta">{[fixBy(fix), gainWords(fix)].filter(Boolean).join(" · ")}</span></div>
      {task ? <span className="psc-made">{task.done ? "Done in Tasks" : "In Tasks"}</span>
        : <Button size="sm" kind="ghost" icon={<Plus size={13} />} disabled={busy} aria-label={`Make a task: ${fix.title}`} onClick={make}>Make Task</Button>}
    </div>
    {open && <div id={id} className="psc-fix-more">
      <p className="psc-say">{fix.wrong} {fix.do}</p>
      <div><p className="psc-say">For whoever runs the site</p><code className="code psc-tech">{fix.tech}</code></div>
    </div>}
  </li>;
}
