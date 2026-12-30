// Settings → Sign-ins → Connect a computer (server/connect.ts, scripts/bwos-connect.sh; Robin's Mac
// "needs that same connector for his OS", and "that should help kira too"). The owner makes a setup command; the
// script it fetches is run here for real, in a throwaway home with a stand-in `claude` and `launchctl` and the key kept
// in a file (BWOS_KEY_STORE=file), so no test ever touches the developer's Keychain, Claude Code, Claude desktop app or
// background jobs. On a Mac the script also starts the computer's AI usage sender (scripts/bwos-usage.mjs).
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { AGENT_KEY, TOKEN, client, sandbox, start, stop, type Box } from "./helpers.ts";

const run = promisify(execFile);
const servers: ChildProcess[] = [];
after(async () => { for (const s of servers) await stop(s); });
const FAMILY = "f".repeat(32);
async function os(env: Record<string, string> = {}) {
  const box = await sandbox();
  const srv = await start(box, { BWOS_USERS: `kira:family:${FAMILY}`, ...env });
  servers.push(srv);
  return { box, srv, api: client(box) };
}
const codeOf = (command: string) => command.match(/\/os\/connect\/([a-f0-9]{40}) \| sh$/)?.[1] ?? "";
const plain = (box: Box, path: string, init?: RequestInit) => fetch(box.base + path, init); // no cookie: a computer's curl has none
const asAgent = (box: Box, key: string, path = "/os/api/agent/whoami") => fetch(box.base + path, { headers: { authorization: `Bearer ${key}` } });

// A computer: its own home, a `claude` that writes down what it was told, and the real node, curl and sh.
function computer(opts: { desktop?: boolean; node?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), "bwos-computer-")), bin = join(home, "fakebin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${home}/claude-calls.txt"\n`);
  chmodSync(join(bin, "claude"), 0o755);
  // scutil says the real Mac's name; the test wants a made-up one, with a character the OS drops
  writeFileSync(join(bin, "scutil"), `#!/bin/sh\necho "Pat's MacBook <Pro>"\n`);
  chmodSync(join(bin, "scutil"), 0o755);
  // launchctl would start a real background job for the developer: this one only writes down what it was asked
  writeFileSync(join(bin, "launchctl"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${home}/launchctl-calls.txt"\n`);
  chmodSync(join(bin, "launchctl"), 0o755);
  // and on Linux, systemctl would start the render worker for real
  writeFileSync(join(bin, "systemctl"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${home}/systemctl-calls.txt"\n`);
  chmodSync(join(bin, "systemctl"), 0o755);
  // one Claude Code message from an hour ago, as Claude Code logs it (what the usage sender counts)
  mkdirSync(join(home, ".claude", "projects", "p"), { recursive: true });
  writeFileSync(join(home, ".claude", "projects", "p", "s.jsonl"), JSON.stringify({ timestamp: new Date(Date.now() - 3_600_000).toISOString(), requestId: "r1", sessionId: "s1",
    message: { id: "m1", model: "claude-test-5", usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 30000, cache_creation_input_tokens: 4000 } } }) + "\n");
  if (opts.desktop) {
    const cfg = join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
    mkdirSync(dirname(cfg), { recursive: true });
    writeFileSync(cfg, JSON.stringify({ preferences: { theme: "dark" }, mcpServers: { other: { command: "other-server" } } }));
  }
  // Without Node: only the stand-ins, since /usr/bin has a node of its own on some machines (Mira's Ubuntu, 2026-12-05);
  // the script asks for node before it uses anything outside the shell.
  const path = (opts.node === false ? [bin] : [bin, dirname(process.execPath), "/usr/bin", "/bin"]).join(":");
  const env = { HOME: home, PATH: path, BWOS_KEY_STORE: "file", LANG: "C" };
  return { home, env, setup: (script: string) => run("/bin/sh", ["-c", script], { env, encoding: "utf8" }) };
}

test("the owner makes a setup command; an agent key, a family sign-in and a foreign address can't", async () => {
  const { box, api } = await os();
  const first = await api.get("/os/api/connect");
  assert.equal(first.status, 200);
  assert.deepEqual(first.data, { computers: [], agent: "claude", connector: "bruce-works-os", max: 20, there: true, workers: [] });

  const key = { authorization: `Bearer ${AGENT_KEY}` };
  assert.equal((await api.raw("GET", "/os/api/connect", undefined, key)).status, 403, "an agent key, even with the owner's cookie");
  assert.equal((await api.raw("POST", "/os/api/connect/start", { origin: box.base }, key)).status, 403);
  const family = { cookie: `bwos=${FAMILY}`, "content-type": "application/json" };
  assert.equal((await plain(box, "/os/api/connect", { headers: family })).status, 403, "a family sign-in");
  assert.equal((await plain(box, "/os/api/connect/start", { method: "POST", headers: family, body: JSON.stringify({ origin: box.base }) })).status, 403);
  assert.equal((await plain(box, "/os/api/connect")).status, 403, "nobody signed in");

  for (const origin of ["https://evil.example", "not an address", `${box.base}/os/login`, ""]) {
    const r = await api.post("/os/api/connect/start", { origin });
    assert.equal(r.status, 400, origin);
  }
  const made = await api.post("/os/api/connect/start", { origin: box.base });
  assert.equal(made.status, 200);
  assert.equal(made.data.minutes, 10);
  assert.match(made.data.command, new RegExp(`^curl -fsS ${box.base}/os/connect/[a-f0-9]{40} \\| sh$`));
  assert.ok(Date.parse(made.data.expiresAt) > Date.now());
});

test("the script holds no key, runs on the computer, claims its key once, and the OS knows the computer", async () => {
  const { box, api } = await os();
  const code = codeOf((await api.post("/os/api/connect/start", { origin: box.base })).data.command);
  assert.ok(code);

  // wrong codes: the same answer for a bad shape and for one that was never made
  for (const bad of ["nope", "0".repeat(40), `${code}x`]) assert.equal((await plain(box, `/os/connect/${bad}`)).status, 404, bad);
  assert.equal((await plain(box, `/os/connect/${code}`, { method: "POST" })).status, 405);
  assert.equal((await plain(box, `/os/connect/${code}/claim`)).status, 405, "claiming is a POST");

  const got = await plain(box, `/os/connect/${code}`);
  assert.equal(got.status, 200);
  assert.match(got.headers.get("content-type") ?? "", /^text\/plain/);
  assert.equal(got.headers.get("cache-control"), "no-store");
  const script = await got.text();
  assert.ok(script.startsWith("#!/bin/sh\n"));
  assert.ok(script.includes(`URL='${box.base}'`) && script.includes(`CODE='${code}'`) && script.includes("NAME='bruce-works-os'") && script.includes("SERVICE='bruce-works-os-agent'"));
  assert.ok(!script.includes("__BWOS_"), "every blank is filled in");
  for (const f of ["bwos-lib.mjs", "bwos.mjs", "bwos-mcp.mjs", "bwos-usage.mjs", "bwos-worker.mjs"]) assert.ok(script.includes(`cat > "$DIR/${f}" <<'BWOS_CONNECT_FILE_END'`), f);
  assert.ok(!script.includes(TOKEN) && !script.includes(AGENT_KEY), "nothing of the OS's own secrets");
  assert.equal((await api.get("/os/api/connect")).data.computers.length, 0, "fetching the script connects nothing");

  // a computer without Node is told so before the key is asked for, and the same command still works afterwards
  const bare = computer({ node: false });
  await assert.rejects(bare.setup(script), (e: any) => /needs Node\.js first/.test(e.stderr) && e.code === 1);
  assert.equal((await api.get("/os/api/connect")).data.computers.length, 0);

  const mac = computer({ desktop: true });
  const out = await mac.setup(await (await plain(box, `/os/connect/${code}`)).text());
  assert.match(out.stdout, /Connected: Baselyn OS answers this computer as "claude"\./);
  const keyFile = join(mac.home, ".config", "bwos", "bruce-works-os-agent.key");
  assert.equal(statSync(keyFile).mode & 0o777, 0o600);
  const key = readFileSync(keyFile, "utf8").trim();
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.ok(!out.stdout.includes(key) && !out.stderr.includes(key), "the key is never printed");

  // Claude Code was told, with this OS's address and where the key is; the desktop app's file kept what it had
  const told = readFileSync(join(mac.home, "claude-calls.txt"), "utf8").trim().split("\n");
  assert.equal(told[0], "mcp remove -s user bruce-works-os");
  assert.equal(told[1], `mcp add -s user bruce-works-os -e BWOS_AGENT=claude -e BWOS_URL=${box.base} -e BWOS_KEYCHAIN=bruce-works-os-agent -- ${process.execPath} ${mac.home}/.local/share/bwos/bwos-mcp.mjs`);
  assert.ok(!told.join("\n").includes(key));
  const cfgFile = join(mac.home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
  assert.deepEqual(cfg.preferences, { theme: "dark" });
  assert.deepEqual(cfg.mcpServers.other, { command: "other-server" });
  assert.deepEqual(cfg.mcpServers["bruce-works-os"], { command: process.execPath, args: [`${mac.home}/.local/share/bwos/bwos-mcp.mjs`], env: { BWOS_AGENT: "claude", BWOS_URL: box.base, BWOS_KEYCHAIN: "bruce-works-os-agent" } });
  assert.ok(existsSync(`${cfgFile}.before-bwos-connect`), "the file as it was is kept beside it");

  // the CLI it left behind reaches this OS by itself, and the connector says whose OS it is
  const who = JSON.parse((await run(join(mac.home, ".local", "bin", "bwos"), ["whoami"], { env: mac.env, encoding: "utf8" })).stdout);
  assert.equal(who.agent, "claude");
  const mcp = await run("sh", ["-c", `printf '%s\\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' | "${process.execPath}" "${mac.home}/.local/share/bwos/bwos-mcp.mjs"`],
    { env: { ...mac.env, BWOS_URL: box.base, BWOS_KEYCHAIN: "bruce-works-os-agent", BWOS_AGENT: "claude" }, encoding: "utf8" });
  // whose OS and which agent first; then what the OS already has (its capabilities brief, since 2026-12-05); then the rules
  const said = JSON.parse(mcp.stdout.split("\n")[0]).result.instructions;
  assert.match(said, /^Baselyn OS \(http:\/\/127\.0\.0\.1:\d+\) as agent "claude"\. /);
  assert.match(said, /bwos_capabilities/, "the brief tells the agent to check what the OS has before building");
  assert.match(said, / Rules: Build, never destroy/);

  // on a Mac the computer's own AI use is sent every 30 minutes from then on: a LaunchAgent that knows which OS and key
  if (process.platform === "darwin") {
    assert.match(out.stdout, /This computer's Claude Code and Codex use goes to Baselyn OS every 30 minutes \(token counts only\)/);
    const plist = readFileSync(join(mac.home, "Library", "LaunchAgents", "com.bwos.usage.bruce-works-os-agent.plist"), "utf8");
    assert.ok(plist.includes(`<string>${mac.home}/.local/share/bwos/usage/bwos-usage.mjs</string><string>--device</string><string>pats-macbook-pro</string><string>--label</string><string>Pats MacBook Pro</string>`));
    assert.ok(plist.includes(`<key>EnvironmentVariables</key><dict><key>BWOS_URL</key><string>${box.base}</string><key>BWOS_KEYCHAIN</key><string>bruce-works-os-agent</string><key>BWOS_AGENT</key><string>claude</string></dict>`));
    assert.ok(plist.includes("<key>StartInterval</key><integer>1800</integer>") && !plist.includes(key));
    assert.match(readFileSync(join(mac.home, "launchctl-calls.txt"), "utf8"), /bootstrap gui\/\d+ .*com\.bwos\.usage\.bruce-works-os-agent\.plist/);
  }
  // and it renders for the OS from then on (scripts/bwos-worker.mjs): started at every login, knowing which OS and key
  assert.match(out.stdout, /Baselyn OS can render videos on this computer: it's getting its render kit now/);
  if (process.platform === "darwin") {
    const plist = readFileSync(join(mac.home, "Library", "LaunchAgents", "com.bwos.worker.bruce-works-os-agent.plist"), "utf8");
    const folder = join(mac.home, "Library", "Application Support", "bwos-worker", "bruce-works-os-agent");
    assert.ok(plist.includes(`<string>${process.execPath}</string><string>${folder}/bin/bwos-worker.mjs</string>`));
    assert.ok(plist.includes(`<key>BWOS_URL</key><string>${box.base}</string><key>BWOS_KEYCHAIN</key><string>bruce-works-os-agent</string><key>BWOS_AGENT</key><string>claude</string>`));
    assert.ok(plist.includes("<key>KeepAlive</key><true/>") && !plist.includes(key));
    assert.ok(existsSync(join(folder, "bin", "bwos-lib.mjs")), "it runs from its own copy");
    assert.match(readFileSync(join(mac.home, "launchctl-calls.txt"), "utf8"), /bootstrap gui\/\d+ .*com\.bwos\.worker\.bruce-works-os-agent\.plist/);
  } else assert.match(readFileSync(join(mac.home, "systemctl-calls.txt"), "utf8"), /--user enable --now bwos-worker-bruce-works-os-agent\.service/);
  // one send, as that job would make it: counts only, kept by the OS under this computer's name
  const sent = await run(process.execPath, [join(mac.home, ".local", "share", "bwos", "bwos-usage.mjs"), "--device", "pats-macbook-pro", "--label", "Pats MacBook Pro"],
    { env: { ...mac.env, BWOS_URL: box.base, BWOS_KEYCHAIN: "bruce-works-os-agent", BWOS_AGENT: "claude" }, encoding: "utf8" });
  assert.match(sent.stdout, /sent: Claude Code 35K tokens in 1 sessions/);
  const report = JSON.parse(readFileSync(join(box.dir, "data", "usage-devices", "claude--pats-macbook-pro.json"), "utf8"));
  assert.equal(report.label, "Pats MacBook Pro");
  assert.deepEqual(report.window.claudeCode, { "claude-test-5": { input: 1000, output: 200, cache_read: 30000, cache_write: 4000 } });

  // the code is spent; the OS lists the computer by its name (cleaned), never its key
  assert.equal((await plain(box, `/os/connect/${code}`)).status, 404);
  assert.equal((await plain(box, `/os/connect/${code}/claim`, { method: "POST" })).status, 404);
  const listed = (await api.get("/os/api/connect")).data.computers;
  assert.equal(listed.length, 1);
  assert.deepEqual(Object.keys(listed[0]).sort(), ["agent", "createdAt", "id", "label", "lastUsedAt"]);
  assert.equal(listed[0].label, "Pats MacBook Pro");
  assert.ok(listed[0].lastUsedAt, "it has been used");
  const kept = readFileSync(join(box.dir, "data", "connect-keys.json"), "utf8");
  assert.equal(statSync(join(box.dir, "data", "connect-keys.json")).mode & 0o777, 0o600);
  assert.ok(!kept.includes(key), "the OS keeps the key's hash, never the key");

  // the key opens the agent door and nothing else; taken off, it opens nothing
  assert.equal((await asAgent(box, key)).status, 200);
  assert.equal((await asAgent(box, key, "/os/api/connect")).status, 403, "an owner route");
  assert.equal((await asAgent(box, key, "/os/api/finance/overview")).status, 403, "or any other route of the owner's");
  assert.equal((await asAgent(box, "0".repeat(64))).status, 403, "a key that was never handed out");
  assert.equal((await api.del("/os/api/connect/nope")).status, 404);
  assert.equal((await api.raw("DELETE", `/os/api/connect/${listed[0].id}`, undefined, { authorization: `Bearer ${key}` })).status, 403, "a computer can't take itself, or another, off");
  const gone = await api.del(`/os/api/connect/${listed[0].id}`);
  assert.equal(gone.status, 200);
  assert.equal(gone.data.computers.length, 0);
  assert.equal((await asAgent(box, key)).status, 403, "taken off: the key opens nothing");
});

test("a connected computer stays connected through a restart; a setup command doesn't", async () => {
  const { box, srv, api } = await os();
  const code = codeOf((await api.post("/os/api/connect/start", { origin: box.base })).data.command);
  const mac = computer();
  await mac.setup(await (await plain(box, `/os/connect/${code}`)).text());
  const key = readFileSync(join(mac.home, ".config", "bwos", "bruce-works-os-agent.key"), "utf8").trim();
  const waiting = codeOf((await api.post("/os/api/connect/start", { origin: box.base })).data.command);
  assert.equal((await plain(box, `/os/connect/${waiting}`)).status, 200);

  await stop(srv);
  servers.push(await start(box, { BWOS_USERS: `kira:family:${FAMILY}` }));
  assert.equal((await asAgent(box, key)).status, 200, "the computer's key still works");
  assert.equal((await api.get("/os/api/connect")).data.computers.length, 1);
  assert.equal((await plain(box, `/os/connect/${waiting}`)).status, 404, "a command made before the restart is gone");
});

test("a setup command runs out, and wrong codes are counted", async () => {
  const { box, api } = await os({ BWOS_CONNECT_TTL_MS: "400" });
  const code = codeOf((await api.post("/os/api/connect/start", { origin: box.base })).data.command);
  assert.equal((await plain(box, `/os/connect/${code}`)).status, 200);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal((await plain(box, `/os/connect/${code}`)).status, 404, "out of time");
  assert.equal((await plain(box, `/os/connect/${code}/claim`, { method: "POST" })).status, 404);
  assert.equal((await api.get("/os/api/connect")).data.computers.length, 0);

  // twenty wrong codes shut the door for everyone for a while, a fresh right one included
  for (let i = 0; i < 18; i++) assert.equal((await plain(box, `/os/connect/${String(i).padStart(40, "a")}`)).status, 404);
  const fresh = codeOf((await api.post("/os/api/connect/start", { origin: box.base })).data.command);
  const r = await plain(box, `/os/connect/${fresh}`);
  assert.equal(r.status, 429);
  assert.match(await r.text(), /Too many wrong setup codes/);
});

test("another person's OS: the connector carries that OS's name", async () => {
  const box = await sandbox();
  const { configure } = await import("./helpers.ts");
  configure(box, (c) => { c.instance = { product: "Blue Anchor RW OS", owner: "Robin" }; });
  servers.push(await start(box));
  const api = client(box);
  assert.equal((await api.get("/os/api/connect")).data.connector, "blue-anchor-rw-os");
  const code = codeOf((await api.post("/os/api/connect/start", { origin: box.base })).data.command);
  const mac = computer();
  const out = await mac.setup(await (await plain(box, `/os/connect/${code}`)).text());
  assert.match(out.stdout, /Connected: Blue Anchor RW OS answers this computer as "claude"\./);
  assert.ok(existsSync(join(mac.home, ".config", "bwos", "blue-anchor-rw-os-agent.key")));
  assert.match(readFileSync(join(mac.home, "claude-calls.txt"), "utf8"), /mcp add -s user blue-anchor-rw-os -e BWOS_AGENT=claude /);
});
