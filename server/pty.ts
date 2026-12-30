// Terminal sessions for local agents (Claude Code, Codex), plain shells, and the sign-ins Settings → Sign-ins opens.
// Sessions outlive the browser tab: reconnecting replays the scrollback.
import pty from "node-pty";
import { existsSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { config, DATA } from "./config.ts";
import { agyEnv, agyLoginCommand, SSH_VARS } from "./agy.ts";
import { xaiLoginCommand, xaiLoginEnv, xaiVideoOn } from "./xai-oauth.ts";
import { terminalEnv } from "./child-env.ts";
import { homedir } from "node:os";

// systemd services often have no $SHELL; Ubuntu has no zsh by default
const SHELL = [process.env.SHELL, "/bin/zsh", "/bin/bash", "/bin/sh"].find((s) => s && existsSync(s))!;
const SCROLLBACK = 256 * 1024;
// Every shell, including the sign-in shells, starts from terminalEnv() (server/child-env.ts): the allowlist, the network,
// ssh and desktop groups and a few terminal conveniences (EDITOR, PAGER…), nothing else of the service's. The login shell
// reads the owner's profile, so their own variables come from there.
// claude-login / codex-login: Settings → Sign-ins opens a terminal already running the sign-in (codex: device code, so
// it works with no browser on this machine)
const LAUNCH: Record<string, string | null> = { claude: "claude", codex: "codex", shell: null, "claude-login": "claude auth login", "codex-login": "codex login --device-auth" };

// agy-login, only where Studio's Google engine is set up (studio.google): agy itself, interactive. Signed out, it asks
// how to sign in (Google OAuth), prints a link (xterm opens it) and takes back the code Google shows. It starts in agy's
// own folder, the one Studio runs it in, never a workspace, with Studio's environment (agy.ts) and no SSH variables.
function agyLogin() {
  const g = config.studio.google;
  if (!g) throw new Error("the Antigravity CLI isn't set up on this OS (studio.google)");
  const cwd = join(DATA, "studio-google");
  mkdirSync(cwd, { recursive: true });
  return { cmd: agyLoginCommand(g.bin), cwd };
}
// xai-login, only where Studio → Video's xAI engine is set up (studio.video.xai): Hermes' own device-code sign-in for
// The owner's SuperGrok account, in his home folder, with no xAI API key in the terminal at all (xai-oauth.ts)
function xaiLogin() {
  if (!xaiVideoOn()) throw new Error("xAI video isn't set up on this OS (studio.video.xai)");
  return { cmd: xaiLoginCommand(), cwd: homedir(), label: "hermes" };
}

type Session = {
  id: string; agent: string; workspace: string; cwd: string; createdAt: string;
  proc: pty.IPty; buffer: string; clients: Set<WebSocket>; exited: number | null;
};

const sessions = new Map<string, Session>();

export function list() {
  return [...sessions.values()].map(({ id, agent, workspace, cwd, createdAt, exited }) => ({ id, agent, workspace, cwd, createdAt, exited }));
}

export function create(agent: string, cwd?: string) {
  if (!(agent in LAUNCH) && agent !== "agy-login" && agent !== "xai-login") throw new Error("unknown agent");
  const own: { cmd: string; cwd: string; label?: string } | null = agent === "agy-login" ? agyLogin() : agent === "xai-login" ? xaiLogin() : null;
  const ws = config.workspaces.find((w) => cwd && (cwd === w.path || cwd.startsWith(w.path + "/"))) ?? config.workspaces[0];
  const dir = own?.cwd ?? (cwd && ws ? cwd : ws.path);
  // built by terminalEnv() on every path (test/child-env-guard.test.ts); agy's sign-in without the SSH names, xAI's without its key
  const term = { TERM: "xterm-256color", COLORTERM: "truecolor", BWOS: "1" };
  const env = agent === "agy-login" ? agyEnv(terminalEnv({ ...Object.fromEntries(SSH_VARS.map((k) => [k, undefined])), ...term }))
    : agent === "xai-login" ? xaiLoginEnv(terminalEnv(term)) : terminalEnv(term);
  const proc = pty.spawn(SHELL, ["-l"], {
    name: "xterm-256color", cols: 120, rows: 30, cwd: dir,
    env,
  });
  const s: Session = { id: randomUUID().slice(0, 8), agent, workspace: own ? own.label ?? "studio-google" : ws.name, cwd: dir, createdAt: new Date().toISOString(), proc, buffer: "", clients: new Set(), exited: null };
  proc.onData((d) => {
    s.buffer = (s.buffer + d).slice(-SCROLLBACK);
    for (const c of s.clients) c.send(d);
  });
  proc.onExit(({ exitCode }) => {
    s.exited = exitCode;
    for (const c of s.clients) c.close(4000, "exited");
    sessions.delete(s.id);
  });
  const cmd = own?.cmd ?? LAUNCH[agent];
  if (cmd) setTimeout(() => proc.write(`${cmd}\r`), 350);
  sessions.set(s.id, s);
  return list().find((x) => x.id === s.id)!;
}

// Close = gone now: drop it from the list immediately, HUP the shell, and SIGKILL if it hasn't exited in 1.5s.
export function kill(id: string) {
  const s = sessions.get(id);
  if (!s) return false;
  sessions.delete(id);
  for (const c of s.clients) c.close(4000, "exited");
  try { s.proc.kill(); } catch {}
  const pid = s.proc.pid;
  setTimeout(() => { if (s.exited === null) { try { process.kill(pid, "SIGKILL"); } catch {} } }, 1500);
  return true;
}

export function attach(id: string, socket: WebSocket) {
  const s = sessions.get(id);
  if (!s) return socket.close(4004, "no such session");
  s.clients.add(socket);
  if (s.buffer) socket.send(s.buffer);
  socket.on("message", (raw) => {
    const msg = String(raw);
    if (msg.startsWith("\u0000resize:")) {
      const [cols, rows] = msg.slice(8).split("x").map(Number);
      if (cols > 0 && rows > 0) s.proc.resize(cols, rows);
    } else s.proc.write(msg);
  });
  socket.on("close", () => s.clients.delete(socket));
}
