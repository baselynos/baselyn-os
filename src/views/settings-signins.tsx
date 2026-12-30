// Settings → Sign-ins: every account this OS leans on and whether it's signed in (server/signins.ts) — Claude Code and
// Codex on this machine, Google (Antigravity) where Studio's Google engine is set up, xAI (Grok) where Studio → Video's
// xAI engine is (the sign-in Hermes holds, never the API key), the xAI voice key, Spotify, Canvas, the Hermes agents. One list; each row says which account, since when, what last went wrong, and how to fix it: Sign in opens a
// terminal already running the sign-in (Codex uses a device code, so it works with no browser on the server; agy prints
// a link and takes back the code Google shows), Test sends one tiny real request (Google's reads the plan's limits). The server checks every 15 minutes
// and whenever a real run fails signing in; a sign-out also lands in Command's "needs you" and raises a notification.
// In demo mode it shows a made-up, all-good list.
// Under the list: Connect a computer (server/connect.ts). The owner's own Mac gets Claude's connector to this OS with a
// setup command that works once, and the computers connected so far, each with Remove.
import { useCallback, useEffect, useState } from "react";
import { Copy, FlaskConical, RefreshCw, SquareTerminal, Trash2 } from "lucide-react";
import { api, del, post, type Signin, type SigninState } from "../lib/api";
import { ask, last } from "../lib/answers";
import { useStore, toast } from "../lib/store";
import { useData } from "../lib/data";
import { FAMILY, has, PRODUCT } from "../lib/instance";
import { ago } from "../lib/format";
import { newTerminal } from "../lib/terminal";
import { refreshThinkers } from "../components/HelperPick";
import { confirmBox } from "../components/Dialog";
import { Button, copyText, IconButton, Loading, Menu } from "../components/ui";
import type { MenuItem } from "../components/ContextMenu";
import { Row, RowGroup } from "./settings-row";

// a dot for each, and a word at the right only when it isn't fine
const DOT: Record<SigninState, string> = { ok: "need-dot", warn: "need-dot signal", down: "need-dot alert", off: "dot offline" };
const WORD: Record<SigninState, string> = { ok: "", warn: "Needs a look", down: "Signed out", off: "Not set up" };
const word = (x: Signin) => (x.state === "down" && x.id === "hermes" ? "Not answering" : WORD[x.state]);
const ORDER: SigninState[] = ["down", "warn", "ok", "off"];
// what to do in the terminal Sign in opens
const SIGN_IN_STEPS: Record<string, string> = {
  codex: "Open the link in the terminal below, enter the code, then press Test",
  agy: "In the terminal below: answer agy's setup questions if it asks, pick Google OAuth, open the link, sign in, paste the code back. Then press Test",
  "xai-oauth": "Open the accounts.x.ai link in the terminal below and approve the code it shows; Hermes finishes by itself. Then press Test",
};
const TEST_TITLE: Record<string, string> = {
  agy: "Reads your Google plan's limits through agy (a few seconds, no model call)",
  "xai-oauth": "Asks xAI about a clip that doesn't exist: proves the sign-in, makes nothing",
};

type List = { items: Signin[]; checkedAt: string };

// ── Connect a computer: Claude on the owner's own Mac, with this OS's tools ──
type Computer = { id: string; agent: string; label: string; createdAt: string; lastUsedAt: string | null };
// a computer that renders for the Edit Bay (server/workers.ts): one connected here, or one on an agent key (the owner's Mac)
type Worker = { id: string; label: string; by: "computer" | "agent"; ready: boolean; why: string | null; online: boolean; busy: boolean; lastSeen: string;
  caps: { cpu: string; cores: number; memGB: number; gpus: { name: string; cores: number | null }[] }; kit: { state: string; progress: number | null; bytes: number | null } };
type Connect = { computers: Computer[]; agent: string; connector: string; max: number; there: boolean; workers?: Worker[] };
type Setup = { command: string; expiresAt: string; minutes: number };
function ConnectComputer() {
  const { s, d } = useStore();
  const [st, setSt] = useState<Connect | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { const c = await api<Connect>("/os/api/connect"); setSt(c); return c; } catch { return null; }
  }, []);
  useEffect(() => { load(); }, [load, s.demo]);
  // the computers that render change on their own (a kit coming down, one going to sleep): kept current while it's open
  useEffect(() => {
    if (s.demo) return;
    const t = setInterval(() => { if (!document.hidden) void load(); }, 10_000);
    return () => clearInterval(t);
  }, [load, s.demo]);
  // while a setup command is out: watch for the computer it connects, and put it away when its time is up
  useEffect(() => {
    if (!setup) return;
    const had = st?.computers.length ?? 0;
    const watch = setInterval(async () => {
      const c = await load();
      if (c && c.computers.length > had) { setSetup(null); toast(d, `Connected: ${c.computers[c.computers.length - 1].label}`); }
    }, 4000);
    const end = setTimeout(() => setSetup(null), Math.max(0, Date.parse(setup.expiresAt) - Date.now()));
    return () => { clearInterval(watch); clearTimeout(end); };
  }, [setup]);
  if (!st || !st.there) return null;
  const start = async () => {
    setBusy(true);
    try { setSetup(await post<Setup>("/os/api/connect/start", { origin: window.location.origin })); } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  const copy = async () => {
    if (!setup) return;
    toast(d, (await copyText(setup.command)) ? "Copied. Paste it into Terminal on that computer." : "Select the line and copy it by hand.");
  };
  const remove = async (c: Computer) => {
    if (!(await confirmBox({ title: `Take ${c.label} off?`, body: `Claude on that computer stops reaching ${PRODUCT} until it's connected again.`, yes: "Take off", danger: true }))) return;
    try { setSt(await del<Connect>(`/os/api/connect/${encodeURIComponent(c.id)}`)); toast(d, `${c.label} is off`); } catch (e: any) { toast(d, e.message, true); }
  };
  const forget = async (w: Worker) => {
    if (!(await confirmBox({ title: `Stop listing ${w.label}?`, body: "It won't show as a computer that renders. If it's still running it comes back the next time it checks in.", yes: "Stop listing" }))) return;
    try { await del(`/os/api/workers/${encodeURIComponent(w.id)}`); await load(); } catch (e: any) { toast(d, e.message, true); }
  };
  const state = (w: Worker) => w.ready ? "ready to render" : w.kit.state === "installing" ? `getting its render kit${w.kit.progress != null ? ` · ${w.kit.progress}%` : ""}`
    : !w.online ? `away · last seen ${ago(w.lastSeen)}` : w.busy ? "rendering" : w.kit.state === "failed" ? "its render kit didn't install" : "not ready yet";
  return (
    <RowGroup title="Claude on Your Computer" help={`Gives Claude on your own Mac the tools of ${PRODUCT}: add a task, file something, draft a post. Its Claude Code and Codex use shows up under Crew → AI Usage. It can render Edit Bay videos too, and then it shows up under Render.`}>
      <Row label="Connect a computer" state="It can add and edit; it can't delete, publish, pay or change settings. Its Claude Code and Codex use is reported here, as token counts." hint="Makes a setup command for one computer.">
        <Button onClick={() => void start()} disabled={busy || s.demo || st.computers.length >= st.max}>{setup ? "New command" : "Connect a computer"}</Button>
      </Row>
      {setup && (
        <div className="set-block">
          <div className="set-hint">On that computer, open Terminal, paste this line and press Return. It works once, for {setup.minutes} minutes. The computer needs Node.js (nodejs.org). It then gets its render kit by itself, about 600 MB, once.</div>
          <div className="set-copy"><code className="code">{setup.command}</code><Button kind="primary" icon={<Copy size={14} />} onClick={() => void copy()}>Copy</Button></div>
        </div>
      )}
      {st.computers.map((c) => (
        <Row key={c.id} label={c.label} state={`Connected ${ago(c.createdAt)} · ${c.lastUsedAt ? `last used ${ago(c.lastUsedAt)}` : "not used yet"}`}>
          <IconButton label={`Take ${c.label} off`} disabled={s.demo} onClick={() => remove(c)} icon={<Trash2 size={14} />} />
        </Row>
      ))}
      {st.workers?.map((w) => (
        <Row key={w.id} label={w.label} state={<>Renders for the Edit Bay · <span className={w.kit.state === "failed" ? "set-err" : undefined}>{state(w)}</span>{w.why && !w.ready ? ` · ${w.why}` : ""}</>}
          hint={`${w.caps.cpu || "CPU"}${w.caps.gpus.length ? ` · ${w.caps.gpus.map((g) => (g.name === w.caps.cpu && g.cores ? `${g.cores}-core GPU` : g.name)).join(", ")}` : ""} · ${w.caps.cores} cores · ${w.caps.memGB} GB`}>
          <IconButton label={`Stop listing ${w.label}`} disabled={s.demo} onClick={() => forget(w)} icon={<Trash2 size={14} />} />
        </Row>
      ))}
    </RowGroup>
  );
}

export function SigninSettings() {
  const { s, d } = useStore();
  const { config, reloadSessions, reloadSignins } = useData();
  // (each look asks the tools themselves, a second or more: what the page knew last shows meanwhile)
  const [st, setSt] = useState<List | null>(() => last<List>("/os/api/signins"));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async (fresh = false) => {
    try { setSt(fresh ? await api<List>("/os/api/signins?fresh=1") : await ask<List>("/os/api/signins")); setErr(null); } catch (e: any) { setErr(e.message); }
  }, []);
  useEffect(() => { load(); }, [load, s.demo]);
  // the computers that render change on their own (a kit coming down, one going to sleep): kept current while it's open
  useEffect(() => {
    if (s.demo) return;
    const t = setInterval(() => { if (!document.hidden) void load(); }, 10_000);
    return () => clearInterval(t);
  }, [load, s.demo]);
  const terminals = has("terminal") && config?.terminals !== false;

  const recheck = async () => { setBusy("all"); await load(true); reloadSignins(); refreshThinkers(); setBusy(null); };
  const test = async (x: Signin) => {
    setBusy(x.id);
    try {
      const r = await post<{ ok: boolean; message: string }>(`/os/api/signins/${x.id}/test`);
      toast(d, `${x.name}: ${r.message}`, !r.ok);
    } catch (e: any) { toast(d, e.message, true); }
    await load(); reloadSignins(); refreshThinkers(); // the helper pickers follow what this found
    setBusy(null);
  };
  const signIn = async (x: Signin) => {
    const f = x.fix;
    if (!f) return;
    if (f.kind === "settings") return d({ type: "settingsPage", page: f.page });
    if (f.kind !== "terminal") return;
    if (!terminals) {
      toast(d, (await copyText(f.command)) ? `Copied: ${f.command} — run it in a terminal on the server` : `Run this on the server: ${f.command}`);
      return;
    }
    await newTerminal(d, reloadSessions, f.launch);
    toast(d, SIGN_IN_STEPS[x.id] ?? "Open the link in the terminal below, approve, paste the code back, then press Test");
  };

  if (err && !st) return <div className="banner alert" role="alert"><span className="grow">{err}</span><Button size="sm" onClick={() => void load()}>Try again</Button></div>;
  if (!st) return <Loading label="Checking your sign-ins…" />;
  const items = [...st.items].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const down = items.filter((x) => x.state === "down").length;
  return (
    <div className="set-stack signins">
      {err && <div className="banner alert" role="alert"><span className="grow">Couldn't check your sign-ins just now, so this may be out of date. {err}</span><Button size="sm" disabled={busy === "all"} onClick={() => void recheck()}>Try again</Button></div>}
      <RowGroup title="Signed In Here" help="The accounts this OS leans on. When one signs out, whatever uses it fails until it's signed in again: it shows up here and in Command, and you get a notification."
        right={<span className="set-ok">{err ? "Not checked now" : down ? <span className="set-err">{down} signed out</span> : "All good"} · {err ? "last checked" : "checked"} {ago(st.checkedAt)}
          <IconButton label="Check them all again now" disabled={busy === "all"} onClick={() => void recheck()} icon={<RefreshCw size={14} className={busy === "all" ? "spin" : ""} />} /></span>}>
        {items.map((x) => {
          const f = x.fix, terminal = f?.kind === "terminal", can = !!f && f.kind !== "hint" && (x.state !== "ok" || terminal), fine = x.state === "ok";
          const go = f && f.kind !== "hint" ? f : null; // what can be pressed
          const about = !go ? "" : go.kind === "terminal" ? (terminals ? `Opens a terminal running: ${go.command}` : `Copies: ${go.command}`) : go.label;
          const more: MenuItem[] = [
            ...(x.test ? [{ label: busy === x.id ? "Testing…" : "Test it", note: TEST_TITLE[x.id] ?? "Sends one tiny real request", icon: <FlaskConical size={14} />, disabled: !!busy || s.demo, onClick: () => void test(x) }] : []),
            ...(can && fine ? [{ label: "Sign in again", note: about, icon: <SquareTerminal size={14} />, disabled: s.demo, onClick: () => void signIn(x) }] : []),
          ];
          const about2 = [!fine || !/^signed in\.?$/i.test(x.detail.trim()) ? x.detail : "", x.account, x.since ? `${x.account ? x.sinceLabel ?? "since" : (x.sinceLabel ?? "since").replace(/^./, (c) => c.toUpperCase())} ${ago(x.since)}` : "", x.lastOkAt ? `last worked ${ago(x.lastOkAt)}` : ""].filter(Boolean).join(" · ");
          return (
            <Row key={x.id} className={x.state === "off" ? "is-off" : undefined} hint={`Used by: ${x.powers}`}
              label={<><span className={DOT[x.state]} aria-hidden /> {x.name}</>}
              state={<>{about2}
                {x.lastError && <span className="set-err" title={x.lastError.message}><br />{ago(x.lastError.at)}: {x.lastError.message}</span>}
                {f?.kind === "hint" && !fine && <><br />{f.text}</>}
                {f?.kind === "terminal" && !terminals && !fine && <><br /><span className="code">{f.command}</span></>}</>}>
              {word(x) && <span className={`set-mark ${x.state === "down" ? "alert" : x.state === "warn" ? "signal" : ""}`}>{word(x)}</span>}
              {can && !fine && <Button kind={x.state === "down" ? "primary" : "default"} disabled={s.demo} title={about} onClick={() => void signIn(x)}>{go!.label}</Button>}
              {busy === x.id && <span className="set-mark" role="status">Testing…</span>}
              {more.length > 0 && <Menu label={`More for ${x.name}`} kind="ghost" align="end" items={more} />}
            </Row>
          );
        })}
      </RowGroup>
      {!FAMILY && <ConnectComputer />}
    </div>
  );
}
