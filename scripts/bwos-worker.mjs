#!/usr/bin/env node
// This computer renders for Bruce Works OS (or the OS it was connected to: Settings → Sign-ins → Connect a computer
// puts this here and starts it).
// What it does, on its own, under this computer's own key (server/workers.ts on the OS):
//   1. says hello: this computer's name, CPU, memory and GPU, and where its render kit is at;
//   2. gets the render kit the first time, and again whenever the OS's changes: Remotion, pinned to the OS's own
//      lockfile, plus Remotion's headless Chrome (about 600 MB, once) and the OS's fence around that Chrome
//      (motion-chrome.sh: no network but this computer's loopback and Google's fonts);
//   3. asks for work every ~25 s. When the owner picks this computer under Render in the Edit Bay, it gets that
//      version's built preview, renders it at low priority, sends the MP4 back and deletes its copy.
// Nothing else: it never gets a film's notes, prompt or the Library, and the OS gives it only jobs meant for it.
//   bwos-worker               run (the LaunchAgent / systemd unit runs this)
//   bwos-worker --install     run it now and at every login (macOS LaunchAgent, Linux systemd user unit)
//   bwos-worker --uninstall   stop that; --uninstall --purge also deletes the render kit
//   bwos-worker --status      what it would tell the OS
// Which OS and whose key: BWOS_URL, BWOS_KEYCHAIN, BWOS_AGENT, as for bwos and bwos-usage (scripts/bwos-lib.mjs).
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { pipeline } from "node:stream/promises";
import os from "node:os";
import { dirname, join } from "node:path";
import { baseUrl, errorText, key, request } from "./bwos-lib.mjs";

const VERSION = "1";
const HOME = os.homedir();
const MAC = process.platform === "darwin";
// A computer connected to another person's OS names that OS's key store in BWOS_KEYCHAIN ("<its os>-agent"): its worker
// gets a name, a folder and a log of its own, so one computer can render for more than one OS.
const OTHER = process.env.BWOS_KEYCHAIN && /^[a-z0-9][a-z0-9-]{1,60}$/.test(process.env.BWOS_KEYCHAIN) ? process.env.BWOS_KEYCHAIN : "";
const NAME = OTHER || "bruce-works-os-agent";
const ROOT = MAC ? join(HOME, "Library", "Application Support", "bwos-worker", NAME) : join(process.env.XDG_DATA_HOME || join(HOME, ".local", "share"), "bwos", "worker", NAME);
const KIT = join(ROOT, "kit"), TOOLS = join(ROOT, "tools"), RUNS = join(ROOT, "runs"), BIN = join(ROOT, "bin");
const LABEL_ID = OTHER ? `com.bwos.worker.${OTHER}` : "com.bruceworks.bwos-worker";
const UNIT = `bwos-worker-${NAME}.service`;
const LOG = MAC ? join(HOME, "Library", "Logs", OTHER ? `bwos-worker-${OTHER}.log` : "bwos-worker.log") : null;
const PLIST = join(HOME, "Library", "LaunchAgents", `${LABEL_ID}.plist`);
const NODE_DIR = dirname(process.execPath);
// launchd and systemd start this with almost no PATH: npm (and the node it runs) are found beside this node
const PATH = [NODE_DIR, "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");

const args = process.argv.slice(2);
const say = (s) => console.log(`${new Date().toISOString()} ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── This computer ───────────────────────────────────────
// A random id made once and kept: which computer this is to the OS (with its key), whatever it's renamed to.
function device() {
  const f = join(ROOT, "device");
  try { const d = readFileSync(f, "utf8").trim(); if (/^[a-z0-9-]{8,64}$/.test(d)) return d; } catch {}
  mkdirSync(ROOT, { recursive: true });
  const d = `${MAC ? "mac" : "pc"}-${randomBytes(8).toString("hex")}`;
  writeFileSync(f, d + "\n");
  return d;
}
function label() {
  try { if (MAC) return execFileSync("scutil", ["--get", "ComputerName"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().slice(0, 60); } catch {}
  return os.hostname().replace(/\.local$/, "").slice(0, 60);
}
let capsCache = null;
function caps() {
  if (capsCache) return capsCache;
  const cpus = os.cpus();
  const gpus = [];
  try {
    if (MAC) {
      const j = JSON.parse(execFileSync("system_profiler", ["SPDisplaysDataType", "-json"], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }));
      for (const g of j.SPDisplaysDataType ?? []) {
        const mem = String(g.spdisplays_vram ?? g.spdisplays_vram_shared ?? "").match(/([\d.]+)\s*(GB|MB)/i);
        gpus.push({ name: String(g.sppci_model ?? g._name ?? "GPU"), cores: Number(g.sppci_cores) || null, memGB: mem ? +(mem[2].toUpperCase() === "MB" ? +mem[1] / 1024 : +mem[1]).toFixed(1) : null });
      }
    } else {
      const out = execFileSync("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] });
      for (const l of out.split("\n").filter(Boolean)) { const [name, mb] = l.split(",").map((x) => x.trim()); gpus.push({ name, cores: null, memGB: Number(mb) ? +(Number(mb) / 1024).toFixed(1) : null }); }
    }
  } catch { /* no GPU it can name: it still renders, on the CPU, as the OS does */ }
  return (capsCache = { platform: process.platform, arch: process.arch, cpu: (cpus[0]?.model ?? "").trim(), cores: os.availableParallelism?.() ?? cpus.length, memGB: Math.round(os.totalmem() / 1e9), gpus, node: process.versions.node });
}

// ── The render kit ──────────────────────────────────────
const kitState = { state: "missing", lock: null, step: null, progress: null, error: null, bytes: null };
function readyKit() {
  try { const r = JSON.parse(readFileSync(join(KIT, ".ready"), "utf8")); return r?.lock && r?.chrome && existsSync(r.chrome) ? r : null; } catch { return null; }
}
{ const r = readyKit(); if (r) Object.assign(kitState, { state: "ready", lock: r.lock, bytes: r.bytes }); }

// What a child (npm, Remotion, Chrome) gets of this computer's environment: only these, by name. Never a key, a token or
// the OS's own settings, whatever the shell that started this had exported (Codex review, 2026-11-16).
const PASS = /^(HOME|USER|LOGNAME|SHELL|TMPDIR|TMP|TEMP|LANG|LC_[A-Z_]+|TZ|TERM|XDG_[A-Z_]+|npm_config_cache|NPM_CONFIG_CACHE|npm_config_registry|NPM_CONFIG_REGISTRY|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|__CF_USER_TEXT_ENCODING)$/;
const env = () => {
  const e = Object.fromEntries(Object.entries(process.env).filter(([k]) => PASS.test(k)));
  return { ...e, PATH: `${PATH}:${process.env.PATH ?? ""}` };
};
let current = null; // the render running now, so a stop can end it (and Chrome and ffmpeg under it)
const children = new Set(); // every child it started (npm, Chrome downloads, renders): a shutdown ends them all
let leaving = false; // a stop has begun: nothing new is started
function run(cmd, argv, o = {}) {
  if (leaving) return Promise.resolve({ code: null, out: "", err: "stopping", timedOut: false });
  return new Promise((done) => {
    let out = "", err = "", settled = false, timedOut = false;
    const child = spawn(cmd, argv, { cwd: o.cwd ?? ROOT, env: { ...env(), ...o.env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
    children.add(child);
    if (o.track) current = child;
    const cap = (s) => (s.length > 400_000 ? s.slice(-200_000) : s);
    const lines = (add) => { let buf = ""; return (d) => { const s = String(d); add(s); buf += s; let i; while ((i = buf.search(/[\r\n]/)) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) o.onLine?.(l); } }; };
    child.stdout.on("data", lines((s) => (out = cap(out + s))));
    child.stderr.on("data", lines((s) => (err = cap(err + s))));
    const timer = o.timeoutMs ? setTimeout(() => { timedOut = true; kill(child); }, o.timeoutMs) : null;
    const end = (code) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); children.delete(child); if (current === child) current = null; done({ code, out, err, timedOut }); };
    child.on("error", (e) => { err += `\n${e.message}`; end(null); });
    child.on("close", end);
  });
}
function kill(child) {
  try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch {} }
  setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} }, 5000).unref();
}
const tail = (r, max = 3000) => {
  const s = `${r.out}\n${r.err}`.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/[\r\n]+/).map((l) => l.trimEnd()).filter((l) => l.trim() && !/^\s*(Rendered \d+\/\d+|Encoded \d+\/\d+|Getting composition|\[INFO\])/.test(l)).slice(-40).join("\n");
  return s.length > max ? "…" + s.slice(-max) : s || "it exited without saying why";
};

// The tools beside the kit (the fence and the Chrome finder) are the OS's current ones, rewritten whenever they change
// (the OS's hello says what they hash to: server/workers.ts toolsHash).
const toolsHash = () => {
  try { return createHash("sha1").update(readFileSync(join(TOOLS, "motion-chrome.sh"))).update("\0").update(readFileSync(join(TOOLS, "motion-tools.mjs"))).digest("hex"); } catch { return ""; }
};
function writeTools(files) {
  mkdirSync(TOOLS, { recursive: true });
  for (const [name, mode] of [["motion-chrome.sh", 0o755], ["motion-tools.mjs", 0o644]]) {
    const body = files[name];
    if (typeof body !== "string" || !body) throw new Error(`the OS's kit has no ${name}`);
    const f = join(TOOLS, name);
    if (!existsSync(f) || readFileSync(f, "utf8") !== body) writeFileSync(f, body, { mode });
    chmodSync(f, mode);
  }
}
async function install(k) {
  const step = (s, p) => Object.assign(kitState, { state: "installing", step: s, progress: p, error: null });
  try {
    writeTools(k.files);
    step("installing Remotion (npm ci)", 2);
    say("render kit: installing (first time, or the OS's Remotion changed)");
    if (existsSync(join(KIT, "node_modules"))) await run("chmod", ["-R", "u+w", join(KIT, "node_modules")]);
    rmSync(KIT, { recursive: true, force: true });
    mkdirSync(KIT, { recursive: true });
    writeFileSync(join(KIT, "package.json"), k.files["package.json"]);
    writeFileSync(join(KIT, "package-lock.json"), k.files["package-lock.json"]);
    const npm = existsSync(join(NODE_DIR, "npm")) ? join(NODE_DIR, "npm") : "npm";
    const ci = await run(npm, ["ci", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: KIT, timeoutMs: 30 * 60_000 });
    if (ci.code !== 0) throw new Error(`npm ci didn't finish${ci.timedOut ? " (timed out)" : ""}: ${tail(ci, 800)}`);
    step("getting Remotion's headless Chrome", 50);
    const br = await run(process.execPath, [join(KIT, "node_modules/@remotion/cli/remotion-cli.js"), "browser", "ensure"], {
      cwd: KIT, timeoutMs: 30 * 60_000,
      onLine: (l) => { const m = l.match(/([\d.]+) Mb\/([\d.]+) Mb/); if (m) step(`getting Remotion's headless Chrome · ${m[1]}/${m[2]} MB`, 50 + Math.round((40 * +m[1]) / +m[2])); },
    });
    if (br.code !== 0) throw new Error(`couldn't get Remotion's Chrome: ${tail(br, 800)}`);
    const where = await run(process.execPath, [join(TOOLS, "motion-tools.mjs"), "chrome", KIT], { cwd: KIT, timeoutMs: 5 * 60_000, env: { BWOS_CHROME_WRAPPER: join(TOOLS, "motion-chrome.sh") } });
    let chrome = null;
    for (const l of where.out.split("\n").reverse()) { try { chrome = JSON.parse(l).path; break; } catch {} }
    if (where.code !== 0 || typeof chrome !== "string" || !existsSync(chrome)) throw new Error(`Remotion's Chrome isn't where it said: ${tail(where, 600)}`);
    step("finishing", 95);
    await run("chmod", ["-R", "a-w", join(KIT, "node_modules")]); // nothing a render loads can change the kit
    const du = await run("du", ["-sk", KIT]);
    const bytes = (parseInt(du.out) || 0) * 1024;
    writeFileSync(join(KIT, ".ready"), JSON.stringify({ lock: k.lock, bytes, chrome, at: new Date().toISOString() }));
    Object.assign(kitState, { state: "ready", lock: k.lock, step: null, progress: null, error: null, bytes });
    say(`render kit: ready (${Math.round(bytes / 1e6)} MB)`);
  } catch (e) {
    Object.assign(kitState, { state: "failed", step: null, progress: null, error: String(e.message ?? e).slice(0, 300) });
    say(`render kit: failed: ${e.message ?? e}`);
    throw e;
  }
}

// ── Talking to the OS ───────────────────────────────────
let wid = "";
const call = (method, path, o = {}) => request(method, path, { ...o, timeoutMs: o.timeoutMs ?? 60_000, headers: { "x-bwos-worker": wid } });
class Refused extends Error { constructor(r) { super(errorText(r)); this.status = r.status; } }
const ok = (r) => { if (r.status !== 200) throw new Refused(r); return r.data; };

// the job's folder (a .tar.gz) into dir: streamed to disk, then unpacked by tar (which refuses absolute paths and "..")
function download(path, file) {
  const u = new URL(baseUrl() + path);
  const mod = u.protocol === "https:" ? https : http;
  return new Promise((done, fail) => {
    const req = mod.request(u, { method: "GET", headers: { authorization: `Bearer ${key()}`, "x-bwos-worker": wid, "user-agent": "bwos-worker/1" }, timeout: 5 * 60_000 }, (res) => {
      if (res.statusCode !== 200) { let t = ""; res.setEncoding("utf8"); res.on("data", (c) => (t += c)); res.on("end", () => fail(new Error(`${res.statusCode}: ${t.slice(0, 200)}`))); return; }
      // one pipeline: a cut-off download or a full disk closes the file and the connection both
      pipeline(res, createWriteStream(file)).then(done, (e) => { req.destroy(); fail(e); });
    });
    req.on("timeout", () => req.destroy(new Error("the download stalled")));
    req.on("error", fail);
    req.end();
  });
}

// the progress Remotion prints, as the OS reads it on its own renders
function progressOf(line) {
  const s = line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  let m;
  if ((m = s.match(/Rendered (\d+)\/(\d+)/))) return { p: 5 + Math.round((85 * +m[1]) / +m[2]), a: `rendered ${m[1]}/${m[2]} frames` };
  if ((m = s.match(/Encoded (\d+)\/(\d+)/))) return { p: 90 + Math.round((10 * +m[1]) / +m[2]), a: "encoding" };
  return null;
}

async function render(job) {
  const ready = readyKit();
  if (!ready) throw new Error("this computer's render kit isn't ready");
  mkdirSync(RUNS, { recursive: true });
  const dir = mkdtempSync(join(RUNS, "job-"));
  const t0 = Date.now();
  let stopped = false, last = { p: 0, a: "getting the version", at: 0 };
  const tell = async (force = false) => {
    if (!force && Date.now() - last.at < 2000) return;
    last.at = Date.now();
    try {
      const r = await call("POST", `/os/api/worker/jobs/${job.jid}/progress`, { body: { progress: last.p, activity: last.a }, timeoutMs: 20_000 });
      if (r.status === 404 || r.data?.stop) { stopped = true; if (current) kill(current); }
    } catch { /* a missed word: the next one says it */ }
  };
  const beat = setInterval(() => void tell(true), 15_000); // a word at least this often, even while Remotion is quiet
  try {
    say(`job ${job.jid.slice(0, 8)}: v${job.version}, ${job.width}×${job.height}, ${job.frames} frames`);
    await tell(true);
    await download(`/os/api/worker/jobs/${job.jid}/files`, join(dir, "bundle.tgz"));
    mkdirSync(join(dir, "bundle"));
    const un = await run("tar", ["-xzf", join(dir, "bundle.tgz"), "-C", join(dir, "bundle")], { timeoutMs: 5 * 60_000 });
    if (un.code !== 0) throw new Error(`couldn't unpack the version: ${tail(un, 500)}`);
    rmSync(join(dir, "bundle.tgz"), { force: true });
    if (!existsSync(join(dir, "bundle", "index.html"))) throw new Error("the version came without its page");
    if (stopped) return;
    last = { p: 5, a: "starting the renderer", at: 0 };
    await tell(true);
    const out = join(dir, "out.mp4");
    // its own empty folder to run in: Remotion reads a config or .env from where it runs, and there's none here
    mkdirSync(join(dir, "cwd"));
    const cli = [join(KIT, "node_modules/@remotion/cli/remotion-cli.js"), "render", join(dir, "bundle"), String(job.comp), out, "--overwrite", "--log=info",
      `--width=${job.width}`, `--height=${job.height}`, `--fps=${job.fps}`, `--duration=${job.frames}`, `--browser-executable=${join(TOOLS, "motion-chrome.sh")}`];
    // low priority, so the computer stays quick for whoever's using it
    const nice = existsSync("/usr/bin/nice") ? ["/usr/bin/nice", ["-n", "10", process.execPath, ...cli]] : [process.execPath, cli];
    const res = await run(nice[0], nice[1], {
      cwd: join(dir, "cwd"), track: true, timeoutMs: Number(job.timeoutMs) || 10 * 60_000, env: { BWOS_CHROME_REAL: ready.chrome },
      onLine: (l) => { const p = progressOf(l); if (p) { last = { ...p, at: last.at }; void tell(); } },
    });
    if (stopped) { say(`job ${job.jid.slice(0, 8)}: stopped by the OS`); return; }
    if (res.timedOut) throw new Error(`the render took longer than ${Math.round((Number(job.timeoutMs) || 600_000) / 60_000)} min`);
    if (res.code !== 0 || !existsSync(out) || !statSync(out).size) throw new Error(tail(res));
    if (statSync(out).size > Number(job.maxBytes || Infinity)) throw new Error(`the MP4 came out over ${Math.round(Number(job.maxBytes) / 1e6)} MB`);
    clearInterval(beat);
    last = { p: 100, a: "sending the MP4 back", at: 0 };
    await tell(true);
    const up = await request("PUT", `/os/api/worker/jobs/${job.jid}/result`, { file: out, timeoutMs: 15 * 60_000, headers: { "x-bwos-worker": wid } });
    if (up.status !== 200) throw new Error(`the OS didn't take the MP4: ${errorText(up)}`);
    say(`job ${job.jid.slice(0, 8)}: done in ${Math.round((Date.now() - t0) / 1000)} s (${(statSync(out).size / 1e6).toFixed(1)} MB)`);
  } catch (e) {
    say(`job ${job.jid.slice(0, 8)}: didn't render: ${String(e.message ?? e).split("\n")[0]}`);
    if (!stopped) await call("POST", `/os/api/worker/jobs/${job.jid}/fail`, { body: { error: String(e.message ?? e) } }).catch(() => {});
  } finally {
    clearInterval(beat);
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── The loop ────────────────────────────────────────────
let fresh = true;
async function hello() {
  const d = ok(await call("POST", "/os/api/worker/hello", { body: { device: device(), label: label(), caps: caps(), kit: kitState, fresh, version: VERSION } }));
  fresh = false;
  wid = d.worker;
  return d;
}
// One of these per OS on this computer: a second copy would take the same jobs and clear the first one's folders. The
// lock is one loopback port, picked from this OS's name, that only this process listens on: taking it is atomic, and
// the operating system lets it go the moment the process ends, crash or not, so there's no stale lock to clear. If some
// other program holds that port, the worker waits for it rather than run unlocked (Codex review, round 3).
const LOCK_HELLO = `bwos-worker ${NAME}\n`;
const LOCK_PORT = 20000 + (parseInt(createHash("sha1").update(NAME).digest("hex").slice(0, 8), 16) % 30000);
async function lockOrQuit() {
  const take = () => new Promise((ok) => {
    const srv = net.createServer((c) => c.end(LOCK_HELLO));
    srv.once("error", () => ok(false));
    srv.listen({ port: LOCK_PORT, host: "127.0.0.1", exclusive: true }, () => { srv.unref(); ok(true); });
  });
  const ask = () => new Promise((ok) => {
    const c = net.connect({ port: LOCK_PORT, host: "127.0.0.1" });
    let got = "";
    c.setTimeout(2000, () => c.destroy());
    c.on("data", (d) => { got += d; });
    c.on("close", () => ok(got));
    c.on("error", () => ok(""));
  });
  for (let told = false; ; told = true) {
    if (await take()) return;
    if ((await ask()) === LOCK_HELLO) { say("already running here; this copy stops"); process.exit(0); }
    if (!told) say(`another program is using 127.0.0.1:${LOCK_PORT}, which this worker uses as its lock; waiting for it to be free`);
    await sleep(60_000);
  }
}
async function main() {
  await lockOrQuit();
  mkdirSync(ROOT, { recursive: true });
  // a stop (launchd, systemd, Ctrl-C) ends everything it started, Chrome and npm included, and starts nothing more. The
  // process groups are noted when the stop begins: a group whose first process has already gone may still hold Chrome.
  const bye = () => {
    if (leaving) return;
    leaving = true;
    const groups = [...children].map((c) => c.pid).filter(Boolean);
    for (const g of groups) { try { process.kill(-g, "SIGTERM"); } catch {} }
    setTimeout(() => {
      for (const g of [...groups, ...[...children].map((c) => c.pid)]) { try { process.kill(-g, "SIGKILL"); } catch {} }
      process.exit(0);
    }, groups.length ? 3000 : 0);
  };
  process.on("SIGTERM", bye);
  process.on("SIGINT", bye);
  for (const old of existsSync(RUNS) ? readdirSync(RUNS) : []) rmSync(join(RUNS, old), { recursive: true, force: true }); // left by a crash

  say(`renders for ${baseUrl()} as ${label()} (${caps().cpu}, ${caps().cores} cores${caps().gpus.length ? `, ${caps().gpus.map((g) => g.name).join(", ")}` : ""})`);
  let wait = 5_000, said = "", greeted = 0, lock = "";
  while (!leaving) {
    try {
      if (!wid || Date.now() - greeted > 10 * 60_000) {
        const h = await hello();
        lock = h.lock;
        greeted = Date.now();
        // the fence and the Chrome finder follow the OS's own, without a reinstall
        if (readyKit() && kitState.lock === lock && h.tools !== toolsHash()) writeTools(ok(await call("GET", "/os/api/worker/kit", { timeoutMs: 60_000 })).files);
      }
      if (lock && kitState.lock !== lock && kitState.state !== "installing") {
        const k = ok(await call("GET", "/os/api/worker/kit", { timeoutMs: 60_000 }));
        // while it installs, the OS hears how far along it is (Settings and the Edit Bay show it)
        const ping = setInterval(() => void call("POST", "/os/api/worker/hello", { body: { device: device(), label: label(), caps: caps(), kit: kitState, version: VERSION } }).catch(() => {}), 10_000);
        try { await install(k); } finally { clearInterval(ping); }
        lock = (await hello()).lock;
      }
      const r = ok(await call("POST", "/os/api/worker/next", { body: { lock: kitState.lock, kit: kitState, waitMs: 25_000 }, timeoutMs: 45_000 }));
      if (r.lock && r.lock !== lock) { lock = r.lock; continue; }
      if (said) { say("back in touch with the OS"); said = ""; }
      wait = 5_000;
      if (r.job && !leaving) await render(r.job);
    } catch (e) {
      const status = e instanceof Refused ? e.status : 0;
      const msg = status === 403 || status === 401 ? "the OS doesn't take this computer's key any more (it was taken off in Settings → Sign-ins). Waiting; connect it again to render."
        : status === 404 ? "the OS has no render door (an older OS, or Motion is switched off there). Waiting."
        : status === 409 && /say hello/.test(e.message) ? "" : String(e.message ?? e).split("\n")[0];
      if (status === 409) wid = ""; // say hello again
      if (msg && msg !== said) { say(msg); said = msg; }
      if (kitState.state === "failed") wait = Math.max(wait, 10 * 60_000); // a kit that didn't install: not again at once
      await sleep(status === 401 || status === 403 || status === 404 ? 10 * 60_000 : wait);
      wait = Math.min(wait * 2, 60_000);
      if (kitState.state === "failed") kitState.state = "missing";
    }
  }
}

// ── Install / uninstall ─────────────────────────────────
function install_() {
  mkdirSync(BIN, { recursive: true });
  for (const f of ["bwos-worker.mjs", "bwos-lib.mjs"]) copyFileSync(join(import.meta.dirname, f), join(BIN, f));
  const keep = ["BWOS_URL", "BWOS_KEYCHAIN", "BWOS_AGENT"].filter((k) => process.env[k]);
  if (MAC) {
    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const envXml = [["PATH", PATH], ...keep.map((k) => [k, process.env[k]])].map(([k, v]) => `<key>${k}</key><string>${esc(v)}</string>`).join("");
    mkdirSync(dirname(PLIST), { recursive: true });
    mkdirSync(dirname(LOG), { recursive: true });
    writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL_ID}</string>
  <key>ProgramArguments</key><array><string>${esc(process.execPath)}</string><string>${esc(join(BIN, "bwos-worker.mjs"))}</string></array>
  <key>EnvironmentVariables</key><dict>${envXml}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>${esc(LOG)}</string>
  <key>StandardErrorPath</key><string>${esc(LOG)}</string>
</dict></plist>
`);
    const gui = `gui/${process.getuid()}`;
    try { execFileSync("launchctl", ["bootout", gui, PLIST], { stdio: "ignore" }); } catch {}
    execFileSync("launchctl", ["bootstrap", gui, PLIST]);
    console.log(`✓ Renders for ${baseUrl()} from now on (${PLIST}); log: ${LOG.replace(HOME, "~")}`);
  } else {
    const dir = join(process.env.XDG_CONFIG_HOME || join(HOME, ".config"), "systemd", "user");
    mkdirSync(dir, { recursive: true });
    const q = (s) => `"${String(s).replace(/(["\\$`])/g, "\\$1")}"`;
    writeFileSync(join(dir, UNIT), `[Unit]
Description=Renders for ${baseUrl().replace(/[^\w.:/-]/g, "")} (bwos-worker)
After=network-online.target

[Service]
ExecStart=${q(process.execPath)} ${q(join(BIN, "bwos-worker.mjs"))}
${[["PATH", PATH], ...keep.map((k) => [k, process.env[k]])].map(([k, v]) => `Environment=${q(`${k}=${v}`)}`).join("\n")}
Restart=always
RestartSec=30
Nice=10

[Install]
WantedBy=default.target
`);
    execFileSync("systemctl", ["--user", "daemon-reload"]);
    execFileSync("systemctl", ["--user", "enable", "--now", UNIT]);
    execFileSync("systemctl", ["--user", "restart", UNIT]); // one already running takes the new address and code
    console.log(`✓ Renders for ${baseUrl()} from now on (systemd user unit ${UNIT}); log: journalctl --user -u ${UNIT}`);
  }
}
function uninstall() {
  if (MAC) {
    try { execFileSync("launchctl", ["bootout", `gui/${process.getuid()}`, PLIST], { stdio: "ignore" }); } catch {}
    rmSync(PLIST, { force: true });
  } else {
    try { execFileSync("systemctl", ["--user", "disable", "--now", UNIT], { stdio: "ignore" }); } catch {}
    rmSync(join(process.env.XDG_CONFIG_HOME || join(HOME, ".config"), "systemd", "user", UNIT), { force: true });
  }
  if (args.includes("--purge")) {
    try { execFileSync("chmod", ["-R", "u+w", ROOT], { stdio: "ignore" }); } catch {}
    rmSync(ROOT, { recursive: true, force: true });
    console.log(`✓ Stopped rendering for ${baseUrl()}, and the render kit is deleted`);
  } else console.log(`✓ Stopped rendering for ${baseUrl()} (the render kit stays in ${ROOT.replace(HOME, "~")}; --uninstall --purge deletes it)`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("bwos-worker.mjs")) {
  if (args.includes("--uninstall")) uninstall();
  else if (args.includes("--install")) install_();
  else if (args.includes("--status")) console.log(JSON.stringify({ os: baseUrl(), device: device(), label: label(), caps: caps(), kit: kitState, folder: ROOT }, null, 2));
  else await main();
}
