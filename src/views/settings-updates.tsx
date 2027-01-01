// Settings → Updates: live updating progress bar, Stable / Nightly release tracks, per-update release notes,
// in-app Changelog, and one-click Ask <Agent> to fix if a custom branch overlaps. Plain English only.
import { useState, type ReactNode } from "react";
import { Button, copyText, Loading, Menu, Seg } from "../components/ui";
import { AlertTriangle, CheckCircle2, Copy, Download, RefreshCw, Wrench } from "lucide-react";
import { Row, RowGroup } from "./settings-row";
import { TrackMap } from "./track-map";
import { trackPicture, trackWords } from "../lib/track-map";
import { ago } from "../lib/format";
import { plainError } from "../lib/plain-error";
import { Agent, has, INSTANCE, PRODUCT } from "../lib/instance";
import { toast, useStore } from "../lib/store";
import { conflictFiles, conflictMessage, formatUpdateDate, useUpdates, type ChangelogPayload, type UpdateStatus } from "../lib/updates";

const TRACKS_ARE = "Stable: tested milestone releases. Nightly: each day's changes as they ship.";

function statusChip(st: UpdateStatus): { cls: string; text: string } {
  if (st.mode === "managed") return { cls: "quiet", text: "Managed" };
  if (st.mode === "disabled") return { cls: "quiet", text: "Off" };
  if (conflictFiles(st) > 0 && !st.running) return { cls: "alert", text: "Needs merge" };
  switch (st.state) {
    case "up_to_date": return { cls: "", text: "Up to date" };
    case "available": return { cls: "signal", text: `${st.availableCount} ${st.availableCount === 1 ? "update" : "updates"} ready` };
    case "running": return { cls: "signal", text: "Updating…" };
    case "waiting": return { cls: "signal", text: "Paused" };
    case "conflict":
    case "failed":
    case "broken":
      return { cls: "alert", text: "Needs attention" };
    default: return { cls: "quiet", text: "Ready" };
  }
}

export function UpdatesSettings() {
  const { d } = useStore();
  const { status: st, error: err, reconnecting, check, install, setTrack, loadChangelog } = useUpdates({ auto: false });
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [switchingTrack, setSwitchingTrack] = useState(false);
  const [showChangelog, setShowChangelog] = useState(false);
  const [changelog, setChangelog] = useState<ChangelogPayload | null>(null);
  const [logErr, setLogErr] = useState<string | null>(null);

  const checkNow = async () => {
    setChecking(true);
    const next = await check();
    setChecking(false);
    if (!next) return;
    if (next.fetchError) toast(d, next.fetchError, true);
    else if (next.availableCount > 0) toast(d, `${next.availableCount} ${next.availableCount === 1 ? "update is" : "updates are"} ready`);
    else toast(d, `${PRODUCT} is up to date`);
  };

  const installNow = async () => {
    setStarting(true);
    await install();
    setStarting(false);
  };

  const pickTrack = async (track: "stable" | "nightly") => {
    if (!st || st.track === track) return;
    setSwitchingTrack(true);
    await setTrack(track);
    setSwitchingTrack(false);
  };

  const toggleChangelog = async () => {
    if (showChangelog) {
      setShowChangelog(false);
      return;
    }
    setShowChangelog(true);
    setLogErr(null);
    try {
      setChangelog(await loadChangelog());
    } catch (e: any) {
      setLogErr(plainError(e, "Could not load the release notes. Try again in a moment."));
    }
  };

  const askAgentToFix = async (note: string) => {
    if (has("crew")) {
      d({ type: "crewDraft", profile: INSTANCE.agentProfile, text: note });
      toast(d, `Drafted a note for ${Agent} in Crew`);
      return;
    }
    toast(d, (await copyText(note)) ? `Copied a note for ${Agent}.` : "Select and copy the message by hand.");
  };

  const copyAgentNote = async (note: string) => {
    toast(d, (await copyText(note)) ? `Copied a note for ${Agent}. Paste it into Crew chat.` : "Select and copy the message by hand.");
  };

  if (err && !st) return <div className="banner alert">{err}</div>;
  if (!st) return <Loading label="Checking for updates…" />;

  const chip = statusChip(st);
  const isRunning = st.running || reconnecting;
  const mapped = trackPicture(st) !== null; // both tracks are published, so there are two to compare
  const merges = conflictFiles(st);
  const needsMerge = st.mode === "pull" && merges > 0 && !isRunning;
  const mergeNote = st.conflictAgentNote ?? st.lastResult?.agentNote ?? null;
  const pct = reconnecting ? 95 : st.progress?.percent ?? 15;
  const stepLabel = reconnecting
    ? "Restarting your OS with the new version… Waiting for it to come back online."
    : st.progress?.label ?? "Downloading, building, and restarting your OS…";

  const pendingReleases = st.pendingReleases.length
    ? st.pendingReleases
    : st.changes.length
      ? [{ id: "pending", title: "Latest update", date: null, notes: st.changes, pending: true }]
      : [];

  const askFix = (note: string) => <>
    {has("crew") && <Button kind="primary" icon={<Wrench size={14} />} onClick={() => void askAgentToFix(note)}>Ask {Agent} to fix</Button>}
    <Button kind="ghost" icon={<Copy size={14} />} onClick={() => void copyAgentNote(note)}>Copy note</Button>
  </>;
  const trouble = [
    st.fetchError && !isRunning && { key: "fetch", words: st.fetchError },
    needsMerge && { key: "merge", words: conflictMessage(merges, Agent), acts: mergeNote && askFix(mergeNote) },
    st.dirty && st.mode === "pull" && !isRunning && { key: "dirty", words: `Unsaved local edits are open in the OS folder. Ask ${Agent} to commit or clear them before running an update.` },
  ].filter((x) => !!x) as { key: string; words: string; acts?: ReactNode }[];
  const installed = st.mode === "managed" ? "This copy updates by itself when a new build is sent to its server."
    : st.mode === "disabled" ? "Self-service updates are turned off in this OS's server settings."
    : [st.currentDate && `Installed ${formatUpdateDate(st.currentDate)}`, st.checkedAt && `checked ${ago(st.checkedAt)}`].filter(Boolean).join(" · ") || "Connected to the core release channel.";

  return (
    <div className="set-stack">
      {trouble.map((x) => <div key={x.key} className="banner alert" role="status"><AlertTriangle size={16} /><span className="grow">{x.words}</span>{x.acts}</div>)}

      <RowGroup>
        <Row label={<>{st.product} <span className={`chip ${chip.cls}`}>{chip.text}</span></>} state={<>{installed}{st.mode === "pull" && st.availableCount > 0 && !needsMerge && !isRunning && <><br />Updating restarts the OS for a moment.</>}</>}
          hint={[st.mode === "pull" && st.currentSummary, st.customBranch && st.mode === "pull" && "Your own add-ons and skin stay untouched. Core updates merge in, and roll back by themselves if anything fails."].filter(Boolean).join(" ") || undefined}>
          {st.mode === "pull" && <>
            {st.availableCount > 0 && !needsMerge ? <Button kind="primary" icon={<Download size={14} />} disabled={starting || isRunning || !st.canUpdate} onClick={() => void installNow()}>{starting || isRunning ? "Updating…" : "Update now"}</Button>
              : <Button icon={<RefreshCw size={14} className={checking ? "upd-spin" : undefined} />} disabled={checking || starting || isRunning || !st.canCheck} onClick={() => void checkNow()}>{checking ? "Checking…" : "Check for updates"}</Button>}
            {st.availableCount > 0 && !needsMerge && <Menu label="More for updates" kind="ghost" align="end" items={[
              { label: checking ? "Checking…" : "Check for updates", icon: <RefreshCw size={14} />, disabled: checking || starting || isRunning || !st.canCheck, onClick: () => void checkNow() },
            ]} />}
          </>}
        </Row>
        {isRunning && <div className="set-row upd-now">
          <div className="upd-prog-row"><span>{stepLabel}</span><span className="dim">{pct}%</span></div>
          <div className="upd-bar" role="progressbar" aria-label="Update" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className="upd-bar-fill" style={{ width: `${pct}%` }} /></div>
          <div className="set-hint">If anything goes wrong, your OS goes back to its previous version by itself.</div>
        </div>}
        {st.mode === "pull" && <Row label="Update track" state={mapped ? trackWords(st) : TRACKS_ARE} hint={mapped ? TRACKS_ARE : undefined}>
          <Seg label="Update track" value={st.track} disabled={switchingTrack || isRunning} options={[{ id: "stable", label: "Stable" }, { id: "nightly", label: "Nightly" }]} onChange={(track) => void pickTrack(track)} />
        </Row>}
        {mapped && <div className="set-row trk-row"><TrackMap status={st} /></div>}
        {st.mode === "pull" && (st.addons?.length ?? 0) > 0 && <Row label="Add-ons kept" state={st.addons!.filter((a) => a.problem).map((a) => a.problem).join(" ") || undefined}
          hint="Every update is checked with your add-ons in a separate copy first. One that would break an add-on is stopped before it changes anything.">
          <span className="dim">{st.addons!.map((a) => a.name).join(", ")}</span>
        </Row>}
        {st.lastResult && !isRunning && <Row label="Last update" state={st.lastResult.state !== "ok" ? st.lastResult.message : undefined} hint={st.lastResult.state === "ok" ? st.lastResult.message : undefined}>
          {st.lastResult.agentNote && !needsMerge && askFix(st.lastResult.agentNote)}
          <span className={st.lastResult.state === "ok" ? "set-ok" : "alert-text"}>{st.lastResult.state === "ok" ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}{st.lastResult.state === "ok" ? "Worked" : "Didn't finish"}{st.lastResult.at ? ` · ${ago(st.lastResult.at)}` : ""}</span>
        </Row>}
      </RowGroup>

      {st.mode === "pull" && st.availableCount > 0 && pendingReleases.length > 0 && <RowGroup title="What's New"><Releases list={pendingReleases} /></RowGroup>}

      <RowGroup title="Release Notes" right={<Button kind="ghost" size="sm" aria-expanded={showChangelog} onClick={() => void toggleChangelog()}>{showChangelog ? "Hide" : "Show"}</Button>} className={showChangelog ? undefined : "is-shut"}>
        {logErr ? <div className="set-hint">{logErr}</div> : !changelog ? <div className="set-hint">Loading release notes…</div>
          : changelog.releases.length ? <Releases list={changelog.releases} /> : <div className="set-hint">No release notes recorded yet.</div>}
      </RowGroup>
    </div>
  );
}

/** A release note without its Markdown: "**Crew → Year Recap**" reads as Crew → Year Recap. */
const plainNote = (line: string) => line.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|__|`/g, "");

function Releases({ list }: { list: { id: string; title: string; notes: string[]; pending?: boolean }[] }) {
  return (
    <div className="upd-notes">
      {list.map((rel) => (
        <div key={rel.id} className="upd-rel">
          <div className="upd-rel-title">{rel.title}</div>
          <ul>{rel.notes.map((line, i) => <li key={i}>{plainNote(line)}</li>)}</ul>
        </div>
      ))}
    </div>
  );
}
