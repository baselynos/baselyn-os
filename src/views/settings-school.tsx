// Settings → School (shown while the `school` feature is on): link Canvas with an access token, or only its calendar
// feed; where the class folders live; how often to sync and what to download; which reminders go out. All of it is kept
// on the server (server/school-settings.ts). The token and the feed link are write-only: typed here, never shown again.
import { Button, FoldButton, IconButton, Loading, Menu, Switch } from "../components/ui";
import { Row, RowGroup } from "./settings-row";
import { useEffect, useState } from "react";
import { Check, Link2Off, PlugZap, RefreshCw, TriangleAlert } from "lucide-react";
import { api, del, post, put } from "../lib/api";
import { ago } from "../lib/format";
import { useStore, toast } from "../lib/store";
import { reloadSchool } from "../lib/school-data";
import type { SchoolSettings as Settings } from "../lib/school";
import { setNav } from "./school/nav";
import "./school/school.css";
import { confirmBox } from "../components/Dialog";


export function SchoolSettings() {
  const { s, d } = useStore();
  const [cfg, setCfg] = useState<Settings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [address, setAddress] = useState(""), [token, setToken] = useState(""), [feed, setFeed] = useState("");
  const [tested, setTested] = useState<string | null>(null);
  const [base, setBase] = useState(""), [path, setPath] = useState("School");
  const [termName, setTermName] = useState(""), [termStart, setTermStart] = useState("");
  const [log, setLog] = useState(false);
  const take = (c: Settings) => {
    setCfg(c); setErr(null);
    setAddress((a) => a || c.canvas?.baseUrl || "");
    setBase((b) => c.root.pick?.base ?? (b || c.root.bases[0]?.id || ""));
    if (c.root.pick) setPath(c.root.pick.path);
    setTermName((v) => v || c.term.name); setTermStart((v) => v || c.term.start); // what's being typed isn't wiped by another setting's save
  };
  useEffect(() => { api<Settings>("/os/api/school/settings").then(take).catch((e) => setErr(e.message)); }, [s.demo]);
  const run = async (what: string, f: () => Promise<Settings | void>, ok?: string) => {
    setBusy(what);
    try { const r = await f(); if (r) take(r); if (ok) toast(d, ok); void reloadSchool(); }
    catch (e: any) { toast(d, e.message, true); }
    setBusy(null);
  };
  const save = (body: Record<string, unknown>, ok?: string) => run("save", () => put<Settings>("/os/api/school/settings", body), ok);
  const sync = () => run("sync", async () => {
    const r = await post<{ ok: boolean; note: string }>("/os/api/school/sync");
    toast(d, r.ok ? `Synced: ${r.note}` : r.note, !r.ok);
    return api<Settings>("/os/api/school/settings");
  });
  const test = () => run("test", async () => { const r = await post<{ user: string; host: string }>("/os/api/school/canvas/test", { baseUrl: address, token }); setTested(`It works: ${r.host} knows you as ${r.user}.`); });
  const connect = () => run("connect", async () => {
    const r = await put<Settings>("/os/api/school/canvas", { baseUrl: address, token });
    setToken(""); setTested(null);
    toast(d, `Connected as ${r.canvas?.user ?? "you"}. Fetching your classes…`);
    void post("/os/api/school/sync").then(() => { void reloadSchool(); return api<Settings>("/os/api/school/settings").then(take); }).catch(() => {});
    return r;
  });
  const linkFeed = () => run("feed", async () => {
    const r = await put<Settings>("/os/api/school/feed", { url: feed, baseUrl: address || undefined, term: termStart || termName ? { name: termName, start: termStart } : undefined });
    setFeed("");
    toast(d, "Calendar feed linked. Fetching due dates…");
    void post("/os/api/school/sync").then(() => { void reloadSchool(); return api<Settings>("/os/api/school/settings").then(take); }).catch(() => {});
    return r;
  });

  if (err && !cfg) return <div className="banner alert">{err}</div>;
  if (!cfg) return <Loading />;
  const connected = !!cfg.canvas?.user, off = busy !== null || s.demo;
  const synced = cfg.lastOkAt ? `last sync ${ago(cfg.lastOkAt)}` : "not synced yet";

  const problem = cfg.lastError && <span className="set-err"><br /><TriangleAlert size={12} /> {cfg.lastError}</span>;
  const syncNow = <IconButton label="Sync now" disabled={off || cfg.syncing} onClick={() => void sync()} icon={<RefreshCw size={14} className={busy === "sync" || cfg.syncing ? "spin" : ""} />} />;
  return (
    <div className="set-stack">
      <RowGroup title="Canvas" help="Link Canvas and your classes, assignments and due dates show up in School, on the calendar and on Command. Each assignment gets a folder with what the class handed out and a place for your work.">
        {connected ? (
          <Row label={`Connected as ${cfg.canvas!.user}`} hint="The access token is kept on this server and never shown again."
            state={<>{cfg.canvas!.host} · {cfg.syncing ? "syncing now…" : synced}{problem}</>}>
            {syncNow}
            <Menu label="More for Canvas" kind="ghost" align="end" disabled={off} items={[
              { label: "Test connection", icon: <PlugZap size={14} />, onClick: () => void run("test", async () => { const r = await post<{ user: string }>("/os/api/school/canvas/test", {}); toast(d, `Still connected as ${r.user}`); }) }, "sep",
              { label: "Disconnect…", icon: <Link2Off size={14} />, danger: true, onClick: async () => { if (await confirmBox({ title: "Disconnect Canvas?", body: "The token is forgotten. Your classes, folders and files stay.", yes: "Disconnect", danger: true })) void run("disconnect", () => del<Settings>("/os/api/school/canvas"), "Disconnected. Your folders and files are still there."); } },
            ]} />
          </Row>
        ) : (
          <div className="set-block">
            <div className="set-label">With an access token<span className="help">Everything: assignments with their instructions and files, what you've handed in, grades, and submitting from here. In Canvas: Account → Settings → New Access Token, then paste it below.</span></div>
            <div className="sch-set-line">
              <input className="input" value={address} onChange={(e) => { setAddress(e.target.value); setTested(null); }} placeholder="https://myschool.instructure.com" aria-label="Canvas address" autoComplete="off" spellCheck={false} />
              <input className="input" type="password" value={token} onChange={(e) => { setToken(e.target.value); setTested(null); }} placeholder="Access token" aria-label="Canvas access token" autoComplete="off" />
              <Button disabled={off || !address.trim() || !token.trim()} onClick={() => void test()}>Test connection</Button>
              <Button kind="primary" disabled={off || !address.trim() || !token.trim()} onClick={() => void connect()}>{busy === "connect" ? "Connecting…" : "Connect"}</Button>
            </div>
            {tested && <div className="set-hint" role="status"><Check size={12} /> {tested}</div>}
            <div className="set-hint">With the token this OS can read your classes, files and grades, and hand in work when you submit it here. It's kept on this server and never shown again.</div>
          </div>
        )}

        {!connected && (cfg.feed ? (
          <Row label="Calendar feed linked" state={<>{cfg.feed.host} · {cfg.feed.items ?? 0} dated items · {cfg.syncing ? "syncing now…" : synced}{problem}</>}
            hint="Due dates and events only: no files, no “submitted” or grades, and no submitting from here.">
            {syncNow}
            <Menu label="More for the calendar feed" kind="ghost" align="end" disabled={off} items={[
              { label: "Unlink…", icon: <Link2Off size={14} />, danger: true, onClick: async () => { if (await confirmBox({ title: "Unlink the calendar feed?", body: "What's already here stays.", yes: "Unlink", danger: true })) void run("feed", () => del<Settings>("/os/api/school/feed"), "Feed unlinked."); } },
            ]} />
          </Row>
        ) : (
          <div className="set-block">
            <div className="set-label">No token? Link the calendar feed<span className="help">In Canvas: Calendar → Calendar Feed, and copy the link (it ends in .ics). If your school's Canvas isn't on instructure.com, type its address in the box above first. The feed doesn't say when the term starts: with the first day, folders are numbered (“Week 05”); without it they're dated (“Week of Sep 28 – Oct 4”).</span></div>
            <div className="sch-set-line">
              <input className="input" type="password" value={feed} onChange={(e) => setFeed(e.target.value)} placeholder="Calendar feed link (…/feeds/calendars/user_….ics)" aria-label="Calendar feed link" autoComplete="off" />
            </div>
            <div className="sch-set-line">
              <label>Term <input className="input narrow" value={termName} onChange={(e) => setTermName(e.target.value)} placeholder="Fall 2026" aria-label="Term name" /></label>
              <label>First day of term <input className="input" type="date" value={termStart} onChange={(e) => setTermStart(e.target.value)} aria-label="First day of term" /></label>
              <Button disabled={off || !feed.trim()} onClick={() => void linkFeed()}>{busy === "feed" ? "Linking…" : "Link feed"}</Button>
            </div>
            <div className="set-hint">Due dates and events only: no files or grades, and no submitting from here. The link is private, so it's kept like a password.</div>
          </div>
        ))}

        <Row label="By hand" hint="No Canvas needed. Add a class, then its assignments: same lists, same folders, and you tick them off yourself.">
          <Button onClick={() => { setNav({ form: "course", open: null }); d({ type: "view", view: "school" }); }}>Add a class</Button>
          <Button onClick={() => { setNav({ form: "assignment", open: null }); d({ type: "view", view: "school" }); }}>Add an assignment</Button>
        </Row>
      </RowGroup>

      <RowGroup title="Folders and Sync">
        <div className="set-block">
          <div className="set-label">School folder<span className="help">Where the class folders live: Term / Class / Week / Assignment, each with “From Canvas” and “My work”. Sync only ever adds folders and files; it never overwrites, moves or deletes, and never touches My work.</span></div>
          {cfg.root.from === "config" ? (
            <div className="set-hint"><span className="code">{cfg.root.path}</span>, set in this OS's config (school.root), so it's changed there.</div>
          ) : cfg.root.bases.length ? (
            <div className="sch-set-line">
              <select className="select" value={base} onChange={(e) => setBase(e.target.value)} aria-label="Inside">{cfg.root.bases.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select>
              <input className="input" value={path} onChange={(e) => setPath(e.target.value)} placeholder="School" aria-label="Folder" spellCheck={false} />
              <Button title={cfg.root.set ? `Now ${cfg.root.path}` : undefined} disabled={off || !base} onClick={() => save({ root: { base, path } }, "School folder set")}>{cfg.root.set ? "Change" : "Use this folder"}</Button>
            </div>
          ) : <div className="set-hint">There's no workspace or project folder to put it in. Add one to this OS's config (workspaces), or set school.root there.</div>}
          {cfg.root.set && cfg.root.from !== "config" && <div className="set-hint">{cfg.root.online ? "" : "Not reachable right now. "}Changing it doesn't move what's already there.</div>}
          {cfg.root.set && !cfg.root.online && <div className="banner alert sch-banner"><TriangleAlert size={14} /> <span>{cfg.root.message}</span></div>}
        </div>
        <Row label="Sync every" hint="How often the OS asks Canvas what's new. “Sync now” works any time.">
          <select className="select" style={{ width: 150 }} disabled={off} value={cfg.sync.minutes} aria-label="Sync every" onChange={(e) => save({ sync: { minutes: Number(e.target.value) } })}>
            {[...new Set([15, 30, 60, 120, 360, cfg.sync.minutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : m === 60 ? "hour" : `${m / 60} hours`}</option>)}
          </select>
        </Row>
        <Row label="Download assignment files" state={connected ? undefined : "Needs the access token."} hint="The files an assignment's instructions link to, into its From Canvas folder.">
          <Switch label="Download assignment files" checked={cfg.sync.attachments} disabled={off} onChange={(on) => save({ sync: { attachments: on } })} />
        </Row>
        <Row label="Download all course files" state={connected ? "Can be a lot of files." : "Needs the access token. Can be a lot of files."} hint="Everything in each class's Files in Canvas, into its “Course files” folder.">
          <Switch label="Download all course files" checked={cfg.sync.courseFiles} disabled={off} onChange={(on) => save({ sync: { courseFiles: on } })} />
        </Row>
        <Row label="Size limits" className="sch-limits" hint="A file over the first is skipped (open it in Canvas). Once a sync has downloaded the second, the rest wait for the next one.">
          <label>Per file <input className="input" type="number" min={1} max={2000} defaultValue={cfg.sync.maxFileMB} key={`f${cfg.sync.maxFileMB}`} disabled={off} onBlur={(e) => Number(e.target.value) !== cfg.sync.maxFileMB && save({ sync: { maxFileMB: Number(e.target.value) } })} aria-label="MB per file" /> MB</label>
          <label>Per sync <input className="input" type="number" min={1} max={20000} defaultValue={cfg.sync.maxSyncMB} key={`s${cfg.sync.maxSyncMB}`} disabled={off} onBlur={(e) => Number(e.target.value) !== cfg.sync.maxSyncMB && save({ sync: { maxSyncMB: Number(e.target.value) } })} aria-label="MB per sync" /> MB</label>
        </Row>
        <Row label="Term" className="sch-term" hint={`Used when Canvas doesn't say: the term's name (the top folder) and its first day (week 1 is the Monday–Sunday week it falls in; times are ${cfg.tz.replace(/_/g, " ")}).`}>
          <input className="input" value={termName} onChange={(e) => setTermName(e.target.value)} placeholder="Fall 2026" aria-label="Term name" disabled={off} onBlur={() => termName !== cfg.term.name && save({ term: { name: termName, start: termStart } })} />
          <input className="input" type="date" value={termStart} onChange={(e) => setTermStart(e.target.value)} aria-label="First day of term" disabled={off} onBlur={() => termStart !== cfg.term.start && save({ term: { name: termName, start: termStart } })} />
        </Row>
        {cfg.log.length > 0 && <div className="set-block">
          <FoldButton quiet open={log} onToggle={() => setLog(!log)} label="Recent syncs" />
          {log && <div className="sch-log">{cfg.log.map((l, i) => <div key={i} className={l.ok ? "" : "bad"}><span>{ago(l.at)}</span><span>{l.note}</span></div>)}</div>}
        </div>}
      </RowGroup>

      <RowGroup title="Reminders" help="What School tells you about. Which devices get them is under Notifications → each device → School.">
        {([["posted", "A new assignment is posted", "After a sync finds one in a class you already had."], ["tomorrow", "Due tomorrow", "The evening before, for anything not handed in."],
          ["soon", "Due in 2 hours and not handed in", "Comes through a device's quiet hours."], ["graded", "Graded", "The score stays in the OS; the notification only says which one."]] as const).map(([k, label, hint]) => (
          <Row key={k} label={label} hint={k === "soon" ? undefined : hint} state={k === "soon" ? hint : undefined}>
            {k === "tomorrow" && cfg.notify.tomorrow && <input className="input sch-at" type="time" defaultValue={cfg.notify.tomorrowAt} key={cfg.notify.tomorrowAt} disabled={off} onBlur={(e) => e.target.value && e.target.value !== cfg.notify.tomorrowAt && save({ notify: { tomorrowAt: e.target.value } })} aria-label="Time for due-tomorrow reminders" />}
            <Switch label={label} checked={!!cfg.notify[k]} disabled={off} onChange={(on) => save({ notify: { [k]: on } })} />
          </Row>
        ))}
      </RowGroup>
    </div>
  );
}
