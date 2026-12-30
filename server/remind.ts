// Reminders → Discord, as Mira. Deterministic: a due "remind me" is one message, never a model turn.
//   via "hermes"   `hermes send --to <to>` (default "discord" = Mira's home channel, #🤖-agent-commands). It reuses the
//                  gateway's own bot credentials from ~/.hermes/.env, needs no running gateway, and splits anything
//                  over Discord's limit. Chosen as the default: it's the path Hermes' cron jobs deliver through.
//   via "discord"  Discord's REST API as Mira's bot: DISCORD_BOT_TOKEN is read from her Hermes .env at send time (never
//                  kept, logged or returned), to a channel or a DM with the owner. `nonce` + `enforce_nonce` make a retry
//                  of the same reminder a no-op on Discord's side for a few minutes.
// The scheduler (server/jot.ts) claims each reminder in the database before calling send(), so it goes out at most
// once: an outcome we can't be sure of (a timeout after the request left) is reported as uncertain and not retried.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { config } from "./config.ts";
import { AGENT, Agent, OWNER } from "./instance.ts";
import { childEnv } from "./child-env.ts";

const R = config.jot.remind;
export type Sent = { ok: true } | { ok: false; error: string; retry: boolean; uncertain?: boolean };

const hermesBin = () => R.hermes || (existsSync(join(homedir(), ".local/bin/hermes")) ? join(homedir(), ".local/bin/hermes") : "hermes");

/** What the Jot page shows about delivery. Never includes a secret. */
export function describe() {
  if (R.via === "off") return { via: "off" as const, ready: false, target: "", note: "Reminders aren't sent from this server (jot.remind.via is off). They still show here, on Command and in the calendar." };
  if (R.via === "hermes") return { via: "hermes" as const, ready: true, target: R.to === "discord" ? `${Agent}'s Discord home channel` : R.to, note: `hermes send --to ${R.to}` };
  const target = R.channel ? `Discord channel ${R.channel}` : R.dm ? `a Discord DM to ${OWNER}` : "";
  return { via: "discord" as const, ready: !!target, target, note: target ? `Discord API as ${AGENT}'s bot` : "jot.remind needs a channel or dm id" };
}

// Anything in the owner's text that Hermes or Discord would act on is defused: MEDIA:<path> would attach a file from this
// machine, [[as_document]] is a Hermes directive, and @everyone / @here / <@…> would ping people.
export function defuse(s: string) {
  return s.replace(/MEDIA(\s*):/gi, "MEDIA​$1:").replace(/\[\[/g, "[​[").replace(/@(everyone|here)\b/gi, "@​$1").replace(/<(@[!&]?|#)(?=\d)/g, "<​$1");
}
// Discord allows 2000 characters; stay under it with room for the mention and the "due" note. `label` heads it
// ("⏰ Reminder", or "📌 Don't forget" for a daily item that isn't ticked off by its time).
export function message(text: string, lateNote = "", label = "⏰ Reminder") {
  const head = `${R.mention && (R.via === "discord" || R.to.startsWith("discord")) ? `<@${R.mention}> ` : ""}${label}: `;
  let body = defuse(text.trim()) || "(no text)";
  const room = 1900 - head.length - lateNote.length;
  if (body.length > room) body = body.slice(0, room - 1) + "…";
  return head + body + lateNote;
}

// Error text is stored and shown in the UI: never let a token-shaped string through, whatever the backend echoed.
const scrub = (s: string) => s.replace(/[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}/g, "[redacted]").replace(/Bot\s+\S+/g, "Bot [redacted]").slice(0, 400);

export async function send(content: string, nonce: string): Promise<Sent> {
  if (R.via === "hermes") return viaHermes(content);
  if (R.via === "discord") return viaDiscord(content, nonce);
  return { ok: false, error: "reminder delivery is off on this server", retry: false };
}

function viaHermes(content: string): Promise<Sent> {
  return new Promise((done) => {
    // a small environment: Hermes loads Mira's credentials itself, and this server's own secrets stay out of it
    const env = childEnv({ bare: true, extra: {
      HOME: homedir(), PATH: `${join(homedir(), ".local/bin")}:${process.env.PATH ?? "/usr/bin:/bin"}`, LANG: process.env.LANG ?? "C.UTF-8",
      USER: process.env.USER, LOGNAME: process.env.LOGNAME, TZ: process.env.TZ, HERMES_HOME: R.hermesHome || undefined,
    } });
    let out = "", err = "", settled = false;
    const finish = (r: Sent) => { if (!settled) { settled = true; clearTimeout(kill); done(r); } };
    // the message goes in on stdin, so nothing in it can be read as a flag
    const p = spawn(hermesBin(), ["send", "--to", R.to, "--json", "--file", "-"], { env, stdio: ["pipe", "pipe", "pipe"] });
    const kill = setTimeout(() => { p.kill("SIGKILL"); finish({ ok: false, error: "hermes send didn't finish in 90 s — it may or may not have reached Discord", retry: false, uncertain: true }); }, 90_000);
    p.stdout.on("data", (d) => { out += d; if (out.length > 100_000) out = out.slice(-50_000); });
    p.stderr.on("data", (d) => { err += d; if (err.length > 100_000) err = err.slice(-50_000); });
    p.on("error", (e: any) => finish({ ok: false, error: e?.code === "ENOENT" ? `hermes isn't installed here (${hermesBin()})` : String(e?.message ?? e), retry: true }));
    p.on("close", (code) => {
      let j: any = null;
      try { j = JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1)); } catch {}
      if (code === 0 && (j?.success || j?.skipped || !j)) return finish({ ok: true });
      // exit 1: the platform refused or couldn't be reached (nothing posted); exit 2: a usage error, retrying won't help
      const why = j?.error ?? (err.trim().split("\n").pop() || `hermes send exited ${code}`);
      finish({ ok: false, error: scrub(`hermes send: ${why}`), retry: code === 1 && !j?.partial_success });
    });
    p.stdin.on("error", () => {});
    p.stdin.end(content);
  });
}

// Mira's bot token, read fresh each time from her Hermes .env (dotenv syntax, as Hermes reads it). Never cached.
function botToken() {
  try {
    for (const line of readFileSync(R.envFile, "utf8").split("\n")) {
      const m = line.match(/^\s*(?:export\s+)?DISCORD_BOT_TOKEN\s*=\s*(.*)$/);
      if (!m) continue;
      let v = m[1].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      else v = v.replace(/\s+#.*$/, "");
      return v;
    }
  } catch {}
  return "";
}

async function viaDiscord(content: string, nonce: string): Promise<Sent> {
  const token = botToken();
  if (!token) return { ok: false, error: `no DISCORD_BOT_TOKEN in ${R.envFile}`, retry: false };
  const call = async (path: string, body: unknown) => {
    const r = await fetch(`${R.api}${path}`, {
      method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bot ${token}`, "content-type": "application/json", "user-agent": "BaselynOS (jot reminders, 1.0)" },
    });
    const d: any = await r.json().catch(() => null);
    return { status: r.status, d };
  };
  try {
    let channel = R.channel;
    if (!channel && R.dm) {
      const dm = await call("/users/@me/channels", { recipient_id: R.dm });
      if (dm.status >= 400 || !dm.d?.id) return { ok: false, error: scrub(`Discord (opening the DM): ${dm.d?.message ?? dm.status}`), retry: dm.status === 429 || dm.status >= 500 };
      channel = String(dm.d.id);
    }
    if (!channel) return { ok: false, error: "jot.remind needs a channel or dm id", retry: false };
    const r = await call(`/channels/${channel}/messages`, {
      content, nonce: nonce.slice(0, 25), enforce_nonce: true,
      allowed_mentions: { parse: [], users: R.mention ? [R.mention] : [] },
    });
    if (r.status < 300) return { ok: true };
    return { ok: false, error: scrub(`Discord: ${r.d?.message ?? `HTTP ${r.status}`}`), retry: r.status === 429 || r.status >= 500 };
  } catch (e: any) {
    // unreachable or timed out: the nonce makes a retry within minutes a no-op if the first one did land
    return { ok: false, error: scrub(`Discord unreachable: ${e?.cause?.code ?? e?.name ?? e?.message}`), retry: true };
  }
}
