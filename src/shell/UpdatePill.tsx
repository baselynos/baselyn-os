// Title-bar Update pill & quick popover: quiet when up to date, visible when an update is ready, running, or paused.
// Clicking opens plain-English per-update release notes, live step progress, an in-app Changelog view, and one-click
// Update now / Ask <Agent> to fix without burying updates inside Settings.
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, BookOpen, Download, RefreshCw, Settings2, Wrench, X } from "lucide-react";
import { Agent, has, INSTANCE, ME } from "../lib/instance";
import { toast, useStore } from "../lib/store";
import { conflictFiles, conflictMessage, formatUpdateDate, useUpdates, type ChangelogPayload } from "../lib/updates";
import { Button, copyText, IconButton } from "../components/ui";

export function UpdatePill() {
  const { s, d } = useStore();
  const { status: st, reconnecting, install, loadChangelog } = useUpdates({ auto: true });
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [changelog, setChangelog] = useState<ChangelogPayload | null>(null);
  const [logErr, setLogErr] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (ME.role !== "owner" || s.demo || !st) return null;

  const isRunning = st.running || reconnecting;
  const hasUpdates = st.mode === "pull" && st.availableCount > 0;
  const merges = conflictFiles(st);
  const needsMerge = merges > 0 && !isRunning;
  const hasProblem = needsMerge || st.state === "conflict" || st.state === "failed" || st.state === "broken";
  if (!isRunning && !hasUpdates && !hasProblem) return null;
  const agentNote = (needsMerge ? st.conflictAgentNote : null) ?? st.lastResult?.agentNote ?? null;

  const pct = reconnecting ? 95 : st.progress?.percent ?? 15;
  const stepLabel = reconnecting
    ? "Restarting your OS… Waiting for it to come back online."
    : st.progress?.label ?? "Updating your OS…";

  const pillClass = isRunning ? "upd-pill running" : hasProblem ? "upd-pill alert" : "upd-pill";
  const pillText = isRunning
    ? (reconnecting ? "Restarting…" : `Updating… ${pct}%`)
    : needsMerge
      ? "Update needs merge"
      : hasProblem
      ? "Update paused"
      : st.availableCount === 1
        ? "Update ready"
        : `${st.availableCount} updates`;

  const openChangelog = async () => {
    if (showLog) {
      setShowLog(false);
      return;
    }
    setShowLog(true);
    setLogErr(null);
    try {
      setChangelog(await loadChangelog());
    } catch (e: any) {
      setLogErr(e?.message ?? "Could not load changelog.");
    }
  };

  const openSettings = () => {
    setOpen(false);
    d({ type: "settingsPage", page: "updates" });
    d({ type: "open", tab: { id: "view:settings", kind: "view", view: "settings", title: "Settings" } });
  };

  const askAgentToFix = async (note: string) => {
    setOpen(false);
    if (has("crew")) {
      d({ type: "crewDraft", profile: INSTANCE.agentProfile, text: note });
      toast(d, `Drafted a note for ${Agent} in Crew`);
      return;
    }
    toast(d, (await copyText(note)) ? `Copied a note for ${Agent}` : "Open Settings → Updates for details.");
  };

  const startUpdate = async () => {
    setStarting(true);
    await install();
    setStarting(false);
  };

  const releases = st.pendingReleases.length
    ? st.pendingReleases
    : st.changes.length
      ? [{ id: "pending", title: "Latest update", date: null, notes: st.changes, pending: true }]
      : [];

  return (
    <div className="upd-wrap" ref={wrap}>
      <button
        type="button"
        className={`btn sm ${pillClass}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={isRunning ? stepLabel : "OS updates"}
        onClick={() => setOpen((v) => !v)}
      >
        {isRunning
          ? <RefreshCw size={12} className="upd-spin" />
          : hasProblem
            ? <AlertTriangle size={12} />
            : <span className="upd-dot" aria-hidden />}
        <span>{pillText}</span>
      </button>

      {open && (
        <div className="nb-pop upd-pop" role="dialog" aria-label="OS updates">
          <div className="upd-head">
            <div>
              <div className="upd-title">{st.product}</div>
              <div className="upd-sub">
                {st.track === "nightly" ? "Nightly track" : "Stable track"}
                {st.currentDate ? ` · Installed ${formatUpdateDate(st.currentDate)}` : ""}
              </div>
            </div>
            <IconButton label="Close" icon={<X size={14} />} onClick={() => setOpen(false)} />
          </div>

          <div className="upd-body">
            {isRunning && (
              <div className="upd-prog">
                <div className="upd-prog-row">
                  <span>{stepLabel}</span>
                  <span className="mono dim">{pct}%</span>
                </div>
                <div className="upd-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                  <div className="upd-bar-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="set-hint" style={{ marginTop: 8 }}>
                  You can keep working. If anything fails, your previous version stays safe.
                </div>
              </div>
            )}

            {needsMerge && (
              <div className="banner alert" style={{ marginBottom: 12 }}>
                <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                <span>{conflictMessage(merges, Agent)}</span>
              </div>
            )}

            {hasProblem && !needsMerge && !isRunning && st.lastResult && (
              <div className="banner alert" style={{ marginBottom: 12 }}>
                <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                <span>{st.lastResult.message}</span>
              </div>
            )}

            {!isRunning && !showLog && releases.length > 0 && (
              <div className="upd-notes">
                <div className="label" style={{ marginBottom: 8 }}>What's new</div>
                {releases.map((rel) => (
                  <div key={rel.id} className="upd-rel">
                    <div className="upd-rel-title">{rel.title}</div>
                    <ul>
                      {rel.notes.map((line, idx) => <li key={idx}>{line}</li>)}
                    </ul>
                  </div>
                ))}
              </div>
            )}

            {showLog && (
              <div className="upd-notes">
                <div className="label" style={{ marginBottom: 8 }}>Changelog</div>
                {logErr && <div className="banner alert">{logErr}</div>}
                {!logErr && !changelog && <div className="set-hint">Loading release notes…</div>}
                {changelog && changelog.releases.length === 0 && <div className="set-hint">No release notes recorded yet.</div>}
                {changelog && changelog.releases.map((rel) => (
                  <div key={rel.id} className="upd-rel">
                    <div className="upd-rel-title">
                      <span>{rel.title}</span>
                      {rel.pending && <span className="chip signal" style={{ marginLeft: 8 }}>New</span>}
                    </div>
                    <ul>
                      {rel.notes.map((line, idx) => <li key={idx}>{line}</li>)}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="upd-foot">
            <div className="upd-acts">
              <Button kind="ghost" icon={<BookOpen size={13} />} onClick={() => void openChangelog()}>{showLog ? "Back" : "Changelog"}</Button>
              <Button kind="ghost" icon={<Settings2 size={13} />} onClick={openSettings}>Settings</Button>
            </div>
            <div className="upd-acts">
              {hasProblem && !isRunning && agentNote && (
                <Button kind={needsMerge ? "primary" : "default"} icon={<Wrench size={13} />} onClick={() => void askAgentToFix(agentNote)}>Ask {Agent} to fix</Button>
              )}
              {hasUpdates && !isRunning && !needsMerge && (
                <Button kind="primary" icon={<Download size={13} />} disabled={starting || !st.canUpdate} onClick={() => void startUpdate()}>{starting ? "Starting…" : "Update now"}</Button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
