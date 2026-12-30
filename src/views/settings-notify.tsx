// Settings → Notifications: turn push on for this device, the devices that get it (what each gets, quiet hours, a
// test), and which cron runs raise one. All of it lives on the server (server/notify.ts), so every device sees the same.
import { Button, EmptyLine, FoldButton, Loading, Menu, Seg, Switch } from "../components/ui";
import { Row, RowGroup } from "./settings-row";
import { useEffect, useMemo, useState } from "react";
import { ExternalLink, Pencil, Send, Trash2 } from "lucide-react";
import { api, del, patch, post, put, type CronMode, type NoticeDevice, type NoticeSettings, type ProjectNotifyMode, type SchedData } from "../lib/api";
import { useProjects } from "../lib/projects";
import { NOTIFY_MODE_LABELS } from "../lib/project-collab";
import { useConnections } from "./connected-projects";
import { demoDevices } from "../lib/demo";
import { ago } from "../lib/format";
import { fmtClock, fmtWhen } from "../lib/when";
import { bannersOn, guessDevice, pushable, setBannersOn, thisDevice, turnOff, turnOn, useNotify } from "../lib/notify";
import { toast, useStore } from "../lib/store";
import { APP_NAME, has } from "../lib/instance";
import { confirmBox, promptBox } from "../components/Dialog";

const WHY: Record<string, string> = {
  insecure: "This device can't get notifications on this address: browsers only allow push on a secure (HTTPS) one.",
  "ios-browser": `On iPhone and iPad, notifications only work from the Home Screen app (iOS 16.4 or later). In Safari tap Share → Add to Home Screen, open ${APP_NAME} from the Home Screen, then turn them on here.`,
  unsupported: "This browser can't receive push notifications. Chrome, Safari, Edge and Firefox can.",
  denied: "Notifications are blocked for this site. Allow them in the browser's site settings, then reload this page.",
};
const CAT_OPTS: Record<string, { id: string; label: string }[]> = {
  crons: [{ id: "off", label: "Off" }, { id: "failures", label: "Failures" }, { id: "all", label: "Every run" }],
  projects: [{ id: "off", label: "Off" }, { id: "pings", label: "Pings & major" }, { id: "all", label: "All updates" }],
  default: [{ id: "on", label: "On" }, { id: "off", label: "Off" }],
};

export function NotifySettings() {
  const { s, d } = useStore();
  const { device: me, setDevice } = useNotify();
  const [cfg, setCfg] = useState<NoticeSettings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [name, setName] = useState(() => guessDevice().name);
  const [busy, setBusy] = useState(false);
  const [banners, setBanners] = useState(bannersOn), [how, setHow] = useState(false);
  const can = pushable();
  const load = () => api<NoticeSettings>("/os/api/notify/settings").then((c) => { setCfg(c); setErr(null); thisDevice(null, c.devices).then(setDevice).catch(() => {}); }).catch((e) => setErr(e.message));
  useEffect(() => { if (!s.demo) load(); }, [s.demo]);
  const devices = s.demo ? demoDevices : cfg?.devices ?? [];
  const mine = devices.find((x) => x.id === me) ?? null;
  const swap = (dev: NoticeDevice) => setCfg((c) => (c ? { ...c, devices: c.devices.map((x) => (x.id === dev.id ? dev : x)) } : c));

  const on = async () => {
    if (!cfg?.publicKey) return;
    setBusy(true);
    try { const dev = await turnOn(name.trim() || guessDevice().name, cfg.publicKey); setDevice(dev.id); await load(); toast(d, `Notifications on for ${dev.name}`); }
    catch (e: any) { toast(d, e.message, true); }
    finally { setBusy(false); }
  };
  const off = async () => {
    setBusy(true);
    try { await turnOff(me); setDevice(null); await load(); toast(d, "Notifications off for this device"); } finally { setBusy(false); }
  };

  return (
    <>
      <RowGroup title="This Device" help="The bell in the title bar shows everything. Only the devices turned on here get a push.">
        <Row label="Notifications" className="nf-this" state={<>
          {s.demo ? "Chrome on Android (app) gets notifications." : !can.ok ? WHY[can.why] : !cfg ? err ?? "Loading…" : !cfg.publicKey ? "Push is off on this server: its key file (data/vapid.json) can't be read." : mine ? `On, as ${mine.name}.` : "Not getting push yet. Name it and turn it on; the browser will ask to allow notifications."}
          {!s.demo && !can.ok && can.why === "insecure" && cfg?.https && <><br /><a className="btn sm nf-https" href={`${cfg.https}/?view=settings&section=notifications`}><ExternalLink size={12} /> Open {cfg.https.replace(/^https:\/\//, "")}</a></>}
        </>}>
          {s.demo ? <Button disabled>On</Button>
            : can.ok && cfg?.publicKey && (mine ? (
              <>
                <TestButton id={mine.id} onDone={load} />
                <Button kind="ghost" disabled={busy} onClick={() => void off()}>Turn off</Button>
              </>
            ) : (
              <>
                <input className="input nf-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Device name" />
                <Button kind="primary" disabled={busy} onClick={() => void on()}>Turn on for this device</Button>
              </>
            ))}
        </Row>
        <Row label="Banners at the top" hint="A new one shows while the OS is open here; high urgency (approvals, reminders) stays in a band above your tabs until you dismiss it. This browser only.">
          <Switch label="Banners at the top" checked={banners} onChange={(on) => { setBannersOn(on); setBanners(on); }} />
        </Row>
      </RowGroup>

      <RowGroup title="Devices" className="nf-devices">
        {devices.length ? devices.map((dev) => <DeviceRow key={dev.id} dev={dev} me={dev.id === me} demo={s.demo} cats={cfg?.categories ?? []} tz={cfg?.timezone ?? "America/Los_Angeles"} onChange={swap} onGone={load} />)
          : <EmptyLine>No devices yet. Open the OS on each one and turn notifications on there.</EmptyLine>}
        <div className="set-block nf-how">
          <FoldButton quiet open={how} onToggle={() => setHow(!how)} label="Adding your Android, iPhone and Mac" />
          {how && <ul>
            <li><b>Always use the HTTPS address</b>{cfg?.https ? <> (<span className="code">{cfg.https}</span>)</> : null}. On a plain http:// address browsers refuse push.</li>
            <li><b>Android:</b> open it in Chrome, or install it (menu → Add to Home screen / Install app) and open the app. Settings → Notifications → Turn on, then Allow.</li>
            <li><b>iPhone:</b>{` Safari → the HTTPS address → Share → Add to Home Screen. Open ${APP_NAME} from the Home Screen (iOS 16.4 or later), then Settings → Notifications → Turn on, then Allow. Safari tabs can't get push.`}</li>
            <li><b>Mac:</b> Chrome or Safari on the HTTPS address, or the installed app. Allow when asked; if nothing shows, check System Settings → Notifications for that browser.</li>
            <li>Pick <b>Send test</b> in a device's menu to check it. A device you're using right now gets the banner instead of a push.</li>
          </ul>}
        </div>
      </RowGroup>

      {has("projects") && <ProjectAlerts cfg={cfg} demo={s.demo} onSaved={setCfg} />}
      <CronSettings cfg={cfg} demo={s.demo} onSaved={setCfg} />
    </>
  );
}

/** Send one push to a device and say how it went. */
function useTest(id: string, onDone: () => void) {
  const { d } = useStore();
  const [busy, setBusy] = useState(false);
  const test = async () => {
    setBusy(true);
    try {
      const r = await post<{ ok: boolean; error: string | null; gone: boolean }>(`/os/api/notify/devices/${id}/test`);
      toast(d, r.ok ? "Test sent. It should pop up in a few seconds." : r.gone ? "That device's subscription is gone; it was removed. Turn notifications on again there." : `Not sent: ${r.error}`, !r.ok);
    } catch (e: any) { toast(d, e.message, true); }
    finally { setBusy(false); onDone(); }
  };
  return { busy, test };
}
function TestButton({ id, onDone }: { id: string; onDone: () => void }) {
  const { busy, test } = useTest(id, onDone);
  return <Button disabled={busy} onClick={() => void test()}>{busy ? "Sending…" : "Send test"}</Button>;
}

function DeviceRow({ dev, me, demo, cats, tz, onChange, onGone }: { dev: NoticeDevice; me: boolean; demo: boolean; cats: NoticeSettings["categories"]; tz: string; onChange: (d: NoticeDevice) => void; onGone: () => void }) {
  const { d } = useStore();
  const [open, setOpen] = useState(false);
  const { busy, test } = useTest(dev.id, onGone);
  const rename = async () => { const name = await promptBox({ title: `Rename ${dev.name}`, label: "Device name", value: dev.name, yes: "Save" }); if (name?.trim()) void save({ name: name.trim() }); };
  const save = async (body: any) => {
    if (demo) return;
    try { onChange(await patch<NoticeDevice>(`/os/api/notify/devices/${dev.id}`, body)); } catch (e: any) { toast(d, e.message, true); }
  };
  const remove = async () => {
    if (demo || !(await confirmBox({ title: `Stop sending notifications to ${dev.name}?`, yes: "Stop sending", danger: true }))) return;
    try { await del(`/os/api/notify/devices/${dev.id}`); onGone(); } catch (e: any) { toast(d, e.message, true); }
  };
  const okNewer = !!dev.lastOkAt && (!dev.lastFailAt || dev.lastOkAt > dev.lastFailAt);
  const last = okNewer ? `last push ${ago(dev.lastOkAt)}` : dev.lastFailAt ? `last push failed ${ago(dev.lastFailAt)}: ${dev.lastError ?? "unknown error"}` : "no pushes yet";
  const list = cats.length ? cats : Object.keys(dev.prefs.cats).filter((id) => id !== "school" || has("school")).map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1), hint: "" } as any));
  return (
    <div className={`nf-dev ${open ? "open" : ""}`}>
      <Row label={<FoldButton className="nf-dev-fold" open={open} onToggle={() => setOpen(!open)} label={<span className="nf-dev-name">{dev.name}</span>} title={open ? "Hide what it gets" : "Show what it gets"} />}
        state={<span className={!okNewer && dev.lastFailAt ? "set-err" : undefined}>{[me ? "This device" : dev.platform, last, dev.prefs.quiet.on ? `quiet ${fmtClock(dev.prefs.quiet.from)} to ${fmtClock(dev.prefs.quiet.to)}` : ""].filter(Boolean).join(" · ")}</span>}>
        {busy && <span className="set-mark" role="status">Sending…</span>}
        <Menu label={`More for ${dev.name}`} title={`Added ${fmtWhen(dev.createdAt)}`} kind="ghost" align="end" disabled={demo} items={[
          { label: "Send test", icon: <Send size={14} />, disabled: busy, onClick: () => void test() },
          { label: "Rename", icon: <Pencil size={14} />, onClick: () => void rename() }, "sep",
          { label: "Remove…", icon: <Trash2 size={14} />, danger: true, onClick: () => void remove() },
        ]} />
      </Row>
      {open && (
        <div className="nf-dev-body">
          {list.map((c: any) => (
            <Row key={c.id} label={c.label} hint={c.hint || undefined}>
              <Seg value={dev.prefs.cats[c.id as keyof NoticeDevice["prefs"]["cats"]]} disabled={demo} options={CAT_OPTS[c.id] ?? CAT_OPTS.default} onChange={(v) => save({ prefs: { cats: { [c.id]: v } } })} />
            </Row>
          ))}
          <Row label="Quiet hours" className="nf-quiet" state={`${(tz.split("/").pop() ?? tz).replace(/_/g, " ")} time. Approvals and reminders still come through.`} hint="Nothing else is pushed between these times. The bell still has it all.">
              <Switch label="Quiet hours" checked={dev.prefs.quiet.on} disabled={demo} onChange={(on) => save({ prefs: { quiet: { on } } })} />
              <input type="time" className="input" disabled={demo || !dev.prefs.quiet.on} value={dev.prefs.quiet.from} aria-label="Quiet from" onChange={(e) => e.target.value && save({ prefs: { quiet: { from: e.target.value } } })} />
              <span className="dim">to</span>
              <input type="time" className="input" disabled={demo || !dev.prefs.quiet.on} value={dev.prefs.quiet.to} aria-label="Quiet until" onChange={(e) => e.target.value && save({ prefs: { quiet: { to: e.target.value } } })} />
          </Row>
        </div>
      )}
    </div>
  );
}

const MODE_OPTS: { id: CronMode; label: string }[] = [{ id: "failures", label: "Failures" }, { id: "every", label: "Every run" }, { id: "off", label: "Off" }];
function CronSettings({ cfg, demo, onSaved }: { cfg: NoticeSettings | null; demo: boolean; onSaved: (c: NoticeSettings) => void }) {
  const { d } = useStore();
  const [jobsOpen, setJobsOpen] = useState(false);
  const [sched, setSched] = useState<SchedData | null>(null);
  const [q, setQ] = useState("");
  const crons = cfg?.crons ?? { runs: "failures" as CronMode, jobs: {}, stall: { jobs: 2, minutes: 20 } };
  const save = async (c: Partial<NoticeSettings["crons"]> | { jobs: Record<string, CronMode | null> }) => {
    if (demo) return;
    try { onSaved(await put<NoticeSettings>("/os/api/notify/settings", { crons: c })); } catch (e: any) { toast(d, e.message, true); }
  };
  useEffect(() => { if (jobsOpen && !sched && !demo) api<SchedData>("/os/api/schedules").then(setSched).catch((e) => toast(d, e.message, true)); }, [jobsOpen]);
  const jobs = useMemo(() => (sched?.items ?? []).filter((i) => !q || `${i.name} ${i.agent}`.toLowerCase().includes(q.toLowerCase())), [sched, q]);
  const set = Object.keys(crons.jobs).length;
  return (
    <RowGroup title="Schedules">
      <Row label="Scheduled jobs" hint="From Crew → Schedules. A notification says which job, which agent and a one-line reason, never the run's output.">
        <Seg value={crons.runs} disabled={demo} options={MODE_OPTS} onChange={(runs) => save({ runs })} />
      </Row>
      <Row label="When nothing is starting" className="nf-stall" hint="A System notification when this many jobs are late and nothing has started for this long.">
          <input className="input" type="number" min={1} max={50} disabled={demo} defaultValue={crons.stall.jobs} key={`j${crons.stall.jobs}`} aria-label="Late jobs" onBlur={(e) => Number(e.target.value) !== crons.stall.jobs && save({ stall: { jobs: Number(e.target.value), minutes: crons.stall.minutes } })} />
          <span className="dim">jobs late ·</span>
          <input className="input" type="number" min={5} max={720} disabled={demo} defaultValue={crons.stall.minutes} key={`m${crons.stall.minutes}`} aria-label="Minutes" onBlur={(e) => Number(e.target.value) !== crons.stall.minutes && save({ stall: { jobs: crons.stall.jobs, minutes: Number(e.target.value) } })} />
          <span className="dim">min</span>
      </Row>
      <div className="nf-jobs">
        <FoldButton quiet open={jobsOpen} onToggle={() => setJobsOpen(!jobsOpen)} label="Per job" count={set ? `${set} set` : undefined} />
        {jobsOpen && (
          <div className="nf-jobs-body">
            <input className="input" placeholder="Filter jobs" value={q} onChange={(e) => setQ(e.target.value)} />
            {!sched ? <div className="set-hint">Loading the schedule…</div> : (
              <div className="nf-job-list">
                {jobs.map((i) => {
                  const k = `${i.source}/${i.id}`;
                  return (
                    <label key={k} className="nf-job">
                      <span className="ellipsis"><b>{i.name}</b> <span className="dim">· {i.agent}</span></span>
                      <select className="select" value={crons.jobs[k] ?? "default"} onChange={(e) => save({ jobs: { [k]: e.target.value === "default" ? null : (e.target.value as CronMode) } })}>
                        <option value="default">Default ({MODE_OPTS.find((m) => m.id === crons.runs)!.label.toLowerCase()})</option>
                        {MODE_OPTS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                      </select>
                    </label>
                  );
                })}
                {!jobs.length && <div className="set-hint">No job matches.</div>}
              </div>
            )}
          </div>
        )}
      </div>
    </RowGroup>
  );
}

// Project alerts: what activity on a project (yours, or one connected from another OS) reaches the bell and phone.
// Pings & major (the default): someone pinged you, new build checks, a file in Shared/Inbox, a preview someone else
// published. All updates adds routine edits (links, tasks, comments…), gathered so a burst is one notice. Your own changes
// never notify you.
const PROJECT_OPTS: { id: ProjectNotifyMode; label: string }[] = (["pings", "all", "off"] as const).map((id) => ({ id, label: NOTIFY_MODE_LABELS[id] }));
function ProjectAlerts({ cfg, demo, onSaved }: { cfg: NoticeSettings | null; demo: boolean; onSaved: (c: NoticeSettings) => void }) {
  const { d } = useStore();
  const { projects } = useProjects();
  const connections = useConnections();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const prefs = cfg?.projects ?? { mode: "pings" as ProjectNotifyMode, projects: {} };
  const save = async (input: { mode?: ProjectNotifyMode; projects?: Record<string, ProjectNotifyMode | null> }) => {
    if (demo) return;
    try { onSaved(await put<NoticeSettings>("/os/api/notify/settings", { projects: input })); } catch (e: any) { toast(d, e.message, true); }
  };
  const rows = useMemo(() => [
    // a project of this OS goes by its lasting name (its id is a slug another folder can take while a root is offline)
    ...projects.filter((p) => !p.demo && p.ref).map((p) => ({ key: p.ref!, name: p.name, where: "" })),
    ...connections.list.map((c) => ({ key: `connected:${c.id}`, name: c.label, where: c.ownerLabel ? `${c.ownerLabel}’s OS` : "Connected" })),
  ].filter((r) => !q || `${r.name} ${r.where}`.toLowerCase().includes(q.toLowerCase())), [projects, connections.list, q]);
  const set = Object.keys(prefs.projects).length;
  const defaultLabel = PROJECT_OPTS.find((m) => m.id === prefs.mode)!.label;
  return (
    <RowGroup title="Projects">
      <Row label="Project alerts" hint="Pings & major: someone pinged you, new build checks, a file dropped in a share link, a preview someone else published. All updates adds routine edits (links, tasks, comments), gathered so a burst is one notice. Your own changes never notify you.">
        <Seg value={prefs.mode} disabled={demo} options={PROJECT_OPTS} onChange={(mode) => void save({ mode })} />
      </Row>
      <div className="nf-jobs">
        <FoldButton quiet open={open} onToggle={() => setOpen(!open)} label="Per project" count={set ? `${set} set` : undefined} />
        {open && (
          <div className="nf-jobs-body">
            <input className="input" placeholder="Filter projects" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="nf-job-list">
              {rows.map((r) => (
                <label key={r.key} className="nf-job">
                  <span className="ellipsis"><b>{r.name}</b>{r.where && <span className="dim"> · {r.where}</span>}</span>
                  <select className="select" value={Object.hasOwn(prefs.projects, r.key) ? prefs.projects[r.key] : "default"} onChange={(e) => void save({ projects: { [r.key]: e.target.value === "default" ? null : (e.target.value as ProjectNotifyMode) } })}>
                    <option value="default">Default ({defaultLabel.toLowerCase()})</option>
                    {PROJECT_OPTS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                </label>
              ))}
              {!rows.length && <div className="set-hint">{q ? "No project matches." : "No projects yet."}</div>}
            </div>
          </div>
        )}
      </div>
    </RowGroup>
  );
}
