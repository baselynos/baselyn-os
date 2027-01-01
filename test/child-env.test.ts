// No child the OS starts holds the owner's sign-in or any OS secret (server/child-env.ts). Fake values
// only: a server started with a fake owner token and fake keys, an OS terminal running `env`, the Sign-ins check running a
// stand-in Claude and Codex that write down their environment, the Claude / Codex helpers run in this process, the seal
// run first in a process of its own (test/fixtures/seal-probe.ts), and the allowlist itself.
import assert from "node:assert/strict";
import { on, once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { TOKEN, client, configure, sandbox, start, stop, useSandbox } from "./helpers.ts";

const STUB = resolve(import.meta.dirname, "fixtures", "env-dump-cli.mjs");
// every value is made up; each is distinct, so a leak of any one of them shows
const FAKE = {
  BWOS_USERS: "kira:family:fake-users-secret-" + "u".repeat(24),
  HERMES_KEY_DEFAULT: "fake-hermes-key-" + "h".repeat(24),
  XAI_API_KEY: "fake-xai-key-" + "x".repeat(24),
  SQUARE_ACCESS_TOKEN: "fake-square-token-" + "s".repeat(24),
  BWOS_FAMILY_KEYS: "kira:fake-family-key-" + "f".repeat(24),
  // a secret the core has never heard of, with a name that doesn't look like one (from a drop-in, a second env file, launchd)
  MYSTERY_SETTING: "fake-mystery-value-" + "m".repeat(24),
  DATABASE_URL: "postgres://app:fake-db-pass-" + "d".repeat(16) + "@db.example/app",
  // shaped like credentials, or hiding behind a name the allowlist used to let through by its shape
  GH_PAT: "fake-gh-pat-" + "g".repeat(24),
  OP_SESSION_myteam: "fake-op-session-" + "o".repeat(24),
  npm_config_otp: "fake-npm-otp-" + "9".repeat(12),
  XDG_VENDOR_API_TOKEN: "fake-xdg-token-" + "v".repeat(24),
  LC_SECRET: "fake-lc-secret-" + "l".repeat(24),
  // a proxy with a login in it: the address is fine to pass, the login never is
  HTTPS_PROXY: "https://proxyuser:fake-proxy-pass-" + "p".repeat(12) + "@proxy.example:8080",
};
/** The names above that must reach no child and no terminal, whatever their shape. */
const NEVER = Object.keys(FAKE);
const SECRETS = [TOKEN, ...Object.values(FAKE)];
const leaks = (text: string) => SECRETS.filter((v) => text.includes(v) || text.includes(v.split(":").pop()!));
const dumps = (file: string) => { try { return readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

test("an OS terminal and the CLIs the server runs get none of the OS's secrets", async (t) => {
  const box = await sandbox();
  const home = join(box.dir, "home");
  mkdirSync(home, { recursive: true });
  configure(box, (c) => { c.terminals = true; c.workspaces = [{ name: "Home", path: home }]; });
  const dump = join(box.dir, "env-dump.jsonl");
  const child = await start(box, {
    ...FAKE, HOME: home, SHELL: "/bin/sh",
    BWOS_CLAUDE_BIN: STUB, BWOS_CODEX_BIN: STUB, FAKE_ENV_DUMP: dump,
    EDITOR: "nano-kept", // a terminal convenience the service happened to have: a terminal keeps it
    SOME_PLAIN_SETTING: "plain", // anything else the service had: not even a terminal gets it now (the profile sets the owner's own)
    npm_config_cache: "/fake/npm-cache", // npm's settings go to npm itself, nobody else
  });
  let socket: WebSocket | undefined, terminalId: string | undefined;
  t.after(async () => {
    socket?.terminate();
    if (terminalId) await client(box).raw("DELETE", `/os/api/pty/${terminalId}`).catch(() => {});
    await stop(child);
  });

  // ── an OS terminal ──
  const created = await client(box).post("/os/api/pty", { agent: "shell" });
  assert.equal(created.status, 200);
  terminalId = created.data.id;
  const ws = new WebSocket(box.base.replace(/^http/, "ws") + `/os/pty/${terminalId}`, { headers: { Cookie: `bwos=${TOKEN}` } });
  socket = ws;
  const deadline = AbortSignal.timeout(15_000);
  await once(ws, "open", { signal: deadline });
  const events = on(ws, "message", { signal: deadline });
  ws.send("env; echo ENV_DONE_$((40+2))\r");
  let output = "";
  for await (const [data] of events) { output += String(data); if (output.includes("ENV_DONE_42")) break; }
  assert.deepEqual(leaks(output), [], "no secret value is in the terminal's environment");
  for (const name of ["BWOS_TOKEN", "BWOS_AGENT_KEYS", ...NEVER, "SOME_PLAIN_SETTING", "npm_config_cache"])
    assert.doesNotMatch(output, new RegExp(`^${name}=`, "m"), `${name} isn't in the terminal`);
  assert.match(output, /^EDITOR=nano-kept/m, "the terminal conveniences stay");
  assert.match(output, /^BWOS=1/m);
  assert.match(output, /^PATH=/m);

  // ── the Sign-ins check runs `claude auth status` and `codex login status` ──
  const s = await client(box).get("/os/api/signins?fresh=1");
  assert.equal(s.status, 200);
  const runs = dumps(dump);
  assert.ok(runs.some((r) => r.args[0] === "auth") && runs.some((r) => r.args[0] === "login"), `both CLIs ran: ${JSON.stringify(runs.map((r) => r.args))}`);
  for (const r of runs) {
    assert.deepEqual(leaks(JSON.stringify(r.env)), [], `${r.args.join(" ")} got no secret`);
    for (const name of [...NEVER, "EDITOR", "SOME_PLAIN_SETTING", "npm_config_cache"]) assert.equal(r.env[name], undefined, `${r.args.join(" ")} got no ${name}`);
    assert.equal(r.env.HOME, home, "its own sign-in files are found through HOME");
  }
  // and the server itself still knows the owner (BWOS_TOKEN was taken out of its process.env before anything loaded)
  assert.equal((await client(box).get("/os/api/health")).status, 200);
});

test("the Claude and Codex helpers start their CLI with the allowlist only", async () => {
  const box = await sandbox();
  useSandbox(box);
  const dump = join(box.dir, "env-dump.jsonl");
  Object.assign(process.env, FAKE, { BWOS_TOKEN: TOKEN, BWOS_CLAUDE_BIN: STUB, BWOS_CODEX_BIN: STUB, FAKE_ENV_DUMP: dump });
  const { ask } = await import("../server/ai.ts");
  const { codexAnswer } = await import("../server/codex.ts");
  assert.equal((await ask("claude", "system", "hello", { timeoutMs: 20_000 })).text, "ok");
  assert.equal((await ask("codex", "system", "hello", { timeoutMs: 20_000 })).text, "ok");
  assert.equal((await codexAnswer("hello", { isolated: true, timeoutMs: 20_000 })).text, "ok");
  const runs = dumps(dump);
  assert.ok(runs.filter((r) => r.args[0] === "exec").length >= 2 && runs.some((r) => r.args[0] === "-p"), `claude -p and codex exec ran: ${JSON.stringify(runs.map((r) => r.args[0]))}`);
  for (const r of runs) {
    assert.deepEqual(leaks(JSON.stringify(r.env)), [], `${r.args[0]} got no secret`);
    assert.equal(r.env.HTTPS_PROXY, undefined, "a proxy with a login in it isn't passed");
  }
});

test("childEnv is an allowlist of enumerated names, a terminal adds only its conveniences, and a last pass drops credential-shaped names and logins in addresses", async () => {
  const box = await sandbox();
  useSandbox(box);
  const ce = await import("../server/child-env.ts");
  Object.assign(process.env, FAKE, {
    BWOS_TOKEN: TOKEN, PATH: "/usr/bin:/bin", LC_TIME: "en_GB.UTF-8", LC_ALL: "C.UTF-8", XDG_RUNTIME_DIR: "/run/user/1000", XDG_SESSION_TYPE: "x11",
    CODEX_HOME: "/h/.codex", SSH_AUTH_SOCK: "/tmp/agent.sock", DISPLAY: ":0", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    NEW_VENDOR_API_KEY: "fake-new-vendor-" + "n".repeat(24), SOME_PLAIN_SETTING: "plain", FAKE_STANDIN: "steer",
    EDITOR: "vim", PAGER: "less", LS_COLORS: "di=34",
    HTTP_PROXY: "http://proxy.example:3128", ALL_PROXY: "user:fake-bare-pass@proxy.example:1080", npm_config_registry: "https://user:pass@registry.example/",
    NPM_CONFIG_REGISTRY: "https://registry.example/",
  });
  const plain = ce.childEnv();
  assert.deepEqual(leaks(JSON.stringify(plain)), []);
  assert.equal(plain.NEW_VENDOR_API_KEY, undefined, "a secret added next month stays out by default");
  assert.equal(plain.SOME_PLAIN_SETTING, undefined, "anything nobody listed stays out");
  assert.equal(plain.XDG_VENDOR_API_TOKEN, undefined, "XDG_ is no longer a shape that's let through");
  assert.equal(plain.LC_SECRET, undefined, "nor LC_");
  assert.equal(plain.EDITOR, undefined, "terminal conveniences are a terminal's");
  assert.equal(plain.HTTP_PROXY, undefined, "groups only when asked");
  assert.equal(plain.PATH, "/usr/bin:/bin");
  assert.equal(plain.LC_TIME, "en_GB.UTF-8");
  assert.equal(plain.LC_ALL, "C.UTF-8");
  assert.equal(plain.XDG_RUNTIME_DIR, "/run/user/1000");
  assert.equal(plain.XDG_SESSION_TYPE, "x11");
  assert.equal(plain.CODEX_HOME, "/h/.codex");
  assert.equal(plain.FAKE_STANDIN, "steer", "tests steer their stand-ins with FAKE_* (NODE_ENV=test only)");
  const net = ce.childEnv({ groups: ["network", "ssh", "npm"], extra: { ONE_SETTING_IT_NEEDS: "x", PATH: undefined } });
  assert.equal(net.HTTP_PROXY, "http://proxy.example:3128", "a proxy without a login passes");
  assert.equal(net.HTTPS_PROXY, undefined, "https://user:pass@proxy.example:8080 doesn't");
  assert.equal(net.ALL_PROXY, undefined, "nor user:pass@host without a scheme");
  assert.equal(net.npm_config_registry, undefined, "nor a registry with a login");
  assert.equal(net.NPM_CONFIG_REGISTRY, "https://registry.example/");
  assert.equal(net.SSH_AUTH_SOCK, "/tmp/agent.sock", "the ssh agent's socket is on the exception list");
  assert.equal(net.DISPLAY, undefined);
  assert.equal(net.ONE_SETTING_IT_NEEDS, "x");
  assert.equal(net.PATH, undefined, "an extra of undefined takes a name out");
  // the last pass holds even against a call site's own extra
  const careless = ce.childEnv({ extra: { MY_API_KEY: "fake-extra-key", GH_PAT: FAKE.GH_PAT, BWOS_USERS: FAKE.BWOS_USERS, HERMES_KEY_OTTO: "fake", PLAIN: "ok",
    // a sealed name in another casing is still the core's; and the newer credential words
    bwos_users: "fake-lower-users", Bwos_Token: "fake-mixed-token", hermes_key_jade: "fake-lower-hermes", MYSQL_PWD: "fake-pwd", APP_JWT: "fake-jwt", API_BEARER: "fake-bearer", GITLAB_PAT: "fake-pat" } });
  assert.deepEqual(Object.keys(careless).filter((k) => ["MY_API_KEY", "GH_PAT", "BWOS_USERS", "HERMES_KEY_OTTO", "bwos_users", "Bwos_Token", "hermes_key_jade",
    "MYSQL_PWD", "APP_JWT", "API_BEARER", "GITLAB_PAT"].includes(k)), [], "every careless extra is dropped");
  assert.equal(careless.PLAIN, "ok");
  assert.deepEqual(Object.keys(ce.childEnv({ bare: true })).filter((k) => !k.startsWith("FAKE_")).sort(), ["HOME", "LANG", "PATH"]);
  const path = process.env.PATH;
  delete process.env.PATH;
  assert.equal(ce.childEnv({ bare: true }).PATH, "/usr/local/bin:/usr/bin:/bin", "with no PATH, /usr/local/bin comes first, as schedule-actions had it");
  process.env.PATH = path;
  const prod = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  assert.equal(ce.childEnv().FAKE_STANDIN, undefined, "no FAKE_* outside tests");
  process.env.NODE_ENV = prod;

  for (const n of ["BWOS_TOKEN", "BWAPP_ADMIN_KEY", "HERMES_KEY_OTTO", "TWILIO_AUTH_TOKEN", "TWILIO_ACCOUNT_SID", "SECURE_INTAKE_TOKEN", "SIGNUPS_TOKEN",
    "OPENAI_API_KEY", "GITHUB_PAT_TOKEN", "GH_PAT", "OP_SESSION_myteam", "npm_config_otp", "DB_PASSWORD", "AWS_SECRET_ACCESS_KEY", "MY_APIKEY",
    "BWOS_LEADS_DSN", "SESSION_COOKIE", "XDG_VENDOR_API_TOKEN", "LC_SECRET", "MYSQL_PWD", "PWD", "DB_PWD", "SESSION_JWT", "JWT", "API_BEARER", "BEARER_TOKEN", "GITLAB_PAT", "my_pat"])
    assert.ok(ce.credentialShaped(n), `${n} looks like a credential`);
  for (const n of ["PATH", "EDITOR", "OLDPWD", "DBUS_SESSION_BUS_ADDRESS", "XDG_SESSION_TYPE", "COLORTERM", "PAGER", "MANAGERPID", "MANPATH", "XAUTHORITY"])
    assert.ok(!ce.credentialShaped(n), `${n} doesn't`);
  assert.ok(ce.urlHasLogin("https://user:pass@proxy.example:8080"));
  assert.ok(ce.urlHasLogin("user@proxy.example:8080"));
  for (const v of ["http://proxy.example:3128", "proxy.example:3128", "https://registry.npmjs.org/", "https://api.example/models?x=a@b"]) assert.ok(!ce.urlHasLogin(v), v);

  const gone = ce.sealSecrets();
  for (const k of ["BWOS_TOKEN", "BWOS_USERS", "HERMES_KEY_DEFAULT", "XAI_API_KEY", "SQUARE_ACCESS_TOKEN", "BWOS_FAMILY_KEYS"]) {
    assert.ok(gone.includes(k), `${k} sealed`);
    assert.equal(process.env[k], undefined, `${k} is out of process.env`);
    assert.equal(ce.secret(k), (FAKE as Record<string, string>)[k] ?? TOKEN, `secret("${k}") still answers`);
  }
  assert.equal(process.env.MYSTERY_SETTING, FAKE.MYSTERY_SETTING, "a secret only an add-on reads stays where the add-on reads it");
  const term = ce.terminalEnv({ BWOS: "1", AGY_EXTRA: "x" });
  assert.deepEqual(leaks(JSON.stringify(term)), []);
  for (const k of NEVER) assert.equal(term[k], undefined, `${k} reaches no terminal`);
  assert.equal(term.SOME_PLAIN_SETTING, undefined, "nothing outside the lists: no catch-all");
  assert.equal(term.NEW_VENDOR_API_KEY, undefined);
  assert.deepEqual([term.EDITOR, term.PAGER, term.LS_COLORS], ["vim", "less", "di=34"], "a terminal's conveniences");
  assert.equal(term.npm_config_registry, undefined, "npm's settings are npm's (the owner's ~/.npmrc and profile give a terminal its own)");
  assert.equal(term.PATH, "/usr/bin:/bin");
  assert.equal(term.SSH_AUTH_SOCK, "/tmp/agent.sock");
  assert.equal(term.DISPLAY, ":0");
  assert.equal(term.DBUS_SESSION_BUS_ADDRESS, "unix:path=/run/user/1000/bus");
  assert.equal(term.HTTP_PROXY, "http://proxy.example:3128");
  assert.equal(term.BWOS, "1");
  assert.equal(ce.terminalEnv({ SNEAKY_TOKEN: "fake" }).SNEAKY_TOKEN, undefined, "the last pass covers a terminal's extras too");
  assert.deepEqual([...ce.TERMINAL_EXTRAS].sort(), ["CLICOLOR", "CLICOLOR_FORCE", "EDITOR", "INFOPATH", "LESS", "LESSCHARSET", "LSCOLORS", "LS_COLORS", "MANPAGER", "MANPATH", "PAGER", "VISUAL"]);
});

test("the seal runs first: server/index.ts imports server/seal.ts before anything else, and that loads nothing but child-env.ts", () => {
  const first = (file: string) => readFileSync(join(import.meta.dirname, "..", "server", file), "utf8").split("\n").filter((l) => /^\s*import\b/.test(l));
  assert.match(first("index.ts")[0], /^import "\.\/seal\.ts";/, "index.ts's first import is the seal");
  assert.deepEqual(first("seal.ts"), [`import { sealSecrets } from "./child-env.ts";`]);
  assert.deepEqual(first("child-env.ts"), [], "child-env.ts imports nothing, so nothing runs before the seal");
});

test("the OS's own start (server/start.ts) seals first, puts back an interrupted add-on change, and only then loads the server: nothing it loads before that reaches an add-on", () => {
  const REPO = resolve(import.meta.dirname, "..");
  const src = (rel: string) => readFileSync(join(REPO, rel), "utf8");
  // static imports only (an `import("…")` call runs later, when the code reaches it)
  const staticImports = (rel: string) => [...src(rel).matchAll(/^\s*import\s+(?:type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm)]
    .filter((m) => !/^\s*import\s+type\b/.test(m[0])).map((m) => m[1]);
  const lines = src("server/start.ts").split("\n").filter((l) => /^\s*(import|await|recover|stop)/.test(l));
  assert.deepEqual(lines, [`import "./seal.ts";`, `import { recoverBeforeLoad, stopUnlessPutBack } from "./catalog-boot.ts";`, "recoverBeforeLoad();", "stopUnlessPutBack();", `await import("./index.ts");`]);
  // everything start.ts loads before the server, followed through every relative static import
  const seen = new Set<string>();
  const walk = (rel: string) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    for (const spec of staticImports(rel)) {
      if (!spec.startsWith(".")) continue;
      const to = resolve(REPO, rel, "..", spec);
      assert.ok(to.startsWith(REPO + "/"), `${rel} loads ${spec}, outside the OS`);
      walk(to.slice(REPO.length + 1));
    }
  };
  walk("server/start.ts");
  assert.ok(seen.has("server/catalog-txn.ts") && seen.has("server/catalog-addons.ts"), [...seen].join(", "));
  for (const f of seen) assert.doesNotMatch(f, /^addons\/|^src\//, `${f} is loaded before the put-back`);
  for (const f of ["server/index.ts", "server/catalog.ts", "server/config.ts", "server/addons.ts"]) assert.ok(!seen.has(f), `${f} is loaded before the put-back`);
  // npm start, the systemd units and the install hint all start through it
  const repo = join(import.meta.dirname, "..");
  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  for (const k of ["dev", "start", "serve"]) assert.match(pkg.scripts[k], /node (--watch )?server\/start\.ts/, k);
  for (const f of ["deploy/template/bwos.service", "deploy/vm/bruce-works-os.service"].filter((f) => f.startsWith("deploy/template/") || existsSync(join(repo, "deploy", "vm")))) assert.match(readFileSync(join(repo, f), "utf8"), /^ExecStart=.*node server\/start\.ts$/m, f);
});

test("after the seal, every secret() reader still gets its value, the ones read at import time too, and nothing loaded later sees one in process.env", async () => {
  const box = await sandbox();
  configure(box, (c) => { c.appLine = { adminSocket: join(box.dir, "sockets", "admin.sock") }; });
  const hex = (c: string) => c.repeat(64);
  const fakes = {
    BWOS_TOKEN: TOKEN, BWOS_USERS: FAKE.BWOS_USERS, BWOS_AGENT_KEYS: "mira:fake-agent-key-" + "a".repeat(24), HERMES_KEY_DEFAULT: FAKE.HERMES_KEY_DEFAULT,
    XAI_API_KEY: FAKE.XAI_API_KEY, SQUARE_ACCESS_TOKEN: FAKE.SQUARE_ACCESS_TOKEN, BWOS_FAMILY_KEYS: FAKE.BWOS_FAMILY_KEYS,
    BWAPP_ADMIN_KEY: hex("1"), BWOS_APP_LINE_LOCAL_KEY: hex("2"),
  };
  const r = spawnSync(process.execPath, [join(import.meta.dirname, "fixtures", "seal-probe.ts"), JSON.stringify(fakes)], {
    cwd: join(import.meta.dirname, ".."), encoding: "utf8", timeout: 60_000,
    env: { PATH: process.env.PATH, HOME: box.dir, NODE_ENV: "test", BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data"), ...fakes },
  });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout.trim().split("\n").at(-1)!);
  assert.deepEqual(got.afterSeal, [], "right after the seal, none is in process.env");
  assert.deepEqual(got.childSaw, [], "a process started during import with process.env whole sees none");
  assert.deepEqual(got.afterLoad, [], "nor after config.ts and the transport loaded");
  assert.equal(got.token, true, "config.ts read BWOS_TOKEN at import time");
  assert.equal(got.users, 1, "and BWOS_USERS");
  assert.equal(got.agentKey, "mira", "and BWOS_AGENT_KEYS");
  assert.equal(got.hermes, true, "hermesKey() reads HERMES_KEY_DEFAULT");
  assert.notEqual(got.admin, "Phone line unavailable", "the transport read BWAPP_ADMIN_KEY at import time (it got as far as the socket)");
  assert.deepEqual(Object.entries(got.secrets).filter(([, ok]) => !ok), [], "secret() answers every one");
});

test("ssh's agent socket only where ssh runs: Mira's local shell and an rsync to a mounted folder don't get it", async () => {
  const box = await sandbox();
  useSandbox(box);
  process.env.SSH_AUTH_SOCK = "/tmp/fake-agent.sock";
  const { ssh } = await import("../server/mira.ts");
  assert.equal(await ssh(`printf %s "\${SSH_AUTH_SOCK-none}"`, 10_000, true), "none", "the local /bin/sh -c branch");
  const { rsyncEnv, sshPath } = await import("../server/agent-files.ts");
  assert.equal(rsyncEnv(["-rt", "--exclude=*.key", "/home/x/.hermes/skills/", "/mnt/nas/Owner/65 - AI Agents/Mira/Skills/"]).SSH_AUTH_SOCK, undefined, "a mounted NAS path");
  assert.equal(rsyncEnv(["-rt", "/home/x/skills/", "mira@192.0.2.1:/srv/skills/"]).SSH_AUTH_SOCK, "/tmp/fake-agent.sock", "host:path runs ssh");
  // only [user@]host:path is reached over ssh: never an rsync daemon (host::module, rsync://) nor a local path with a colon
  const table: [string, boolean][] = [["user@host:path", true], ["host:path", true], ["host:/abs/path", true], ["[::1]:path", true], ["user@[fe80::1]:/srv", true],
    ["host::module", false], ["user@host::module/x", false], ["rsync://host/module", false], ["RSYNC://host/module", false],
    ["/abs/a:b", false], ["./a:b", false], ["../a:b", false], ["dir/a:b", false], ["/mnt/nas/Sample/", false]];
  for (const [p, viaSsh] of table) {
    assert.equal(sshPath(p), viaSsh, p);
    assert.equal(rsyncEnv(["-rt", "/home/x/skills/", p]).SSH_AUTH_SOCK, viaSsh ? "/tmp/fake-agent.sock" : undefined, `rsync to ${p}`);
  }
  delete process.env.SSH_AUTH_SOCK;
});

test("Schedules' timer query keeps the user bus (systemctl --user finds the user's manager through it); no other local Mira command gets it", async () => {
  const box = await sandbox();
  useSandbox(box);
  const bin = join(box.dir, "fake-bin"), dump = join(box.dir, "systemctl-env.txt");
  mkdirSync(bin, { recursive: true });
  // a stand-in systemctl that writes down the bus address it was given, and lists no timers
  writeFileSync(join(bin, "systemctl"), `#!/bin/sh\nprintf '%s\\n' "\${DBUS_SESSION_BUS_ADDRESS-none}" >> "$FAKE_SYSTEMCTL_DUMP"\ncase "$*" in *--output=json*) echo '[]';; esac\nexit 0\n`, { mode: 0o755 });
  const path = process.env.PATH;
  Object.assign(process.env, { PATH: `${bin}:${path}`, FAKE_SYSTEMCTL_DUMP: dump, DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/fake-bus" });
  try {
    const schedules = await import("../server/schedules.ts");
    await schedules.list({ fresh: true });
    const seen = readFileSync(dump, "utf8").trim().split("\n");
    assert.ok(seen.length >= 2, "systemctl ran for the timer list");
    assert.deepEqual([...new Set(seen)], ["unix:path=/run/user/1000/fake-bus"], "the timer query has the bus address");
    const { ssh } = await import("../server/mira.ts");
    assert.equal(await ssh(`printf %s "\${DBUS_SESSION_BUS_ADDRESS-none}"`, 10_000, true), "none", "another local Mira command doesn't");
  } finally { process.env.PATH = path; delete process.env.DBUS_SESSION_BUS_ADDRESS; }
});

test("a price catalog address with a login in it is refused, with a log line naming the setting and never its value", async () => {
  const box = await sandbox();
  useSandbox(box);
  const { spendCatalog } = await import("../server/ai-spend.ts");
  const said: string[] = [];
  const err = console.error;
  console.error = (...a: unknown[]) => { said.push(a.join(" ")); };
  try {
    process.env.BWOS_SPEND_CATALOG = "https://user:fake-catalog-pass@proxy.example:8080/models";
    assert.equal(spendCatalog(), undefined, "not handed to the collector");
    for (const v of ["https://prices.example/models?token=fake-catalog-token", "https://prices.example/models#fake-frag", "https://[prices.example/models"]) {
      process.env.BWOS_SPEND_CATALOG = v;
      assert.equal(spendCatalog(), undefined, `nor ${v}`);
    }
    process.env.BWOS_SPEND_CATALOG = "https://prices.example/models";
    assert.equal(spendCatalog(), "https://prices.example/models", "an address without one is");
  } finally { console.error = err; delete process.env.BWOS_SPEND_CATALOG; }
  assert.equal(said.length, 1);
  assert.match(said[0], /BWOS_SPEND_CATALOG/);
  assert.doesNotMatch(said[0], /fake-catalog-pass|fake-catalog-token|user:/);
});

test("a proxy, registry or price-list address passes only when it's plain: it parses, and has no login, query or fragment", async () => {
  const box = await sandbox();
  useSandbox(box);
  const ce = await import("../server/child-env.ts");
  const set = {
    HTTP_PROXY: "http://proxy.example:3128", http_proxy: "http://proxy.example:8080/?access_token=fake-proxy-token",
    HTTPS_PROXY: "https://proxyuser:fake-proxy-pass@proxy.example:8080", https_proxy: "proxyuser@proxy.example:8080",
    ALL_PROXY: "http://[proxy.example:1080", all_proxy: "socks5h://proxy.example:1080", NO_PROXY: "localhost,127.0.0.1",
    npm_config_registry: "https://registry.example/npm/?signature=fake-sig", NPM_CONFIG_REGISTRY: "https://registry.example/npm/#fake-frag",
  };
  const had = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  Object.assign(process.env, set);
  try {
    const env = ce.childEnv({ groups: ["network", "npm"], extra: { BWOS_SPEND_CATALOG: "https://prices.example/models?key=fake-cat" } });
    assert.deepEqual(Object.keys(set).filter((k) => k in env).sort(), ["HTTP_PROXY", "NO_PROXY", "all_proxy"], "only the plain ones");
    assert.equal(env.BWOS_SPEND_CATALOG, undefined, "the price list's address too, even as a call site's extra");
    assert.equal(ce.childEnv({ extra: { BWOS_SPEND_CATALOG: "https://prices.example/models" } }).BWOS_SPEND_CATALOG, "https://prices.example/models");
    for (const v of ["http://proxy.example:3128", "proxy.example:3128", "https://registry.npmjs.org/", "socks5://[::1]:1080"]) assert.ok(ce.plainAddress(v), v);
    for (const v of ["http://proxy.example:8080/?access_token=x", "https://registry.example/?signature=x", "https://registry.example/#x", "http://[bad", "proxy example:80",
      "", "https://user:pass@proxy.example:8080", "user@proxy.example:8080", "https://api.example/models?x=a@b"]) assert.ok(!ce.plainAddress(v), v);
  } finally { for (const [k, v] of Object.entries(had)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

test("the new credential words drop none of the names a production child is given: the allowlist, the groups, a terminal's extras and every call site's extras", async () => {
  const box = await sandbox();
  useSandbox(box);
  const ce = await import("../server/child-env.ts");
  // every name a call site in server/ or addons/ passes as an extra (or reads from the allowlist) today
  const EXTRAS = ["HOME", "PATH", "LANG", "USER", "LOGNAME", "TZ", "HERMES_HOME", "TMPDIR", "PYTHONDONTWRITEBYTECODE", "BWOS_HERMES_HOME",
    "BWOS_TZ", "BWOS_SPEND_DAYS", "BWOS_LEDGER_SINCE", "BWOS_PROFILES", "BWOS_HERMES_SCRIPTS", "BWOS_USAGE_DEVICES", "BWOS_SPEND_CATALOG", "BWOS_HERMES_CLI",
    "BWOS_AGENT_NAMES", "BWOS_MACHINE", "BWOS_CHROME_WRAPPER", "BWOS_CHROME_REAL", "HYPERFRAMES_BROWSER_PATH", "PRODUCER_HEADLESS_SHELL_PATH", "BWOS_FENCE",
    "MOTION_WIDTH", "MOTION_HEIGHT", "MOTION_FPS", "MOTION_FRAMES", "NO_COLOR", "PYTHONIOENCODING"];
  const value = (k: string) => (k === "BWOS_SPEND_CATALOG" || /PROXY|REGISTRY/i.test(k) ? "https://plain.example/x" : `/plain/${k.toLowerCase()}`);
  const listed = [...ce.SAFE, ...Object.values(ce.GROUPS).flat(), ...ce.TERMINAL_EXTRAS];
  const had = Object.fromEntries(listed.map((k) => [k, process.env[k]]));
  for (const k of listed) process.env[k] = value(k);
  try {
    const groups = Object.keys(ce.GROUPS) as (keyof typeof ce.GROUPS)[];
    const extra = Object.fromEntries(EXTRAS.map((k) => [k, value(k)]));
    // the shapes call sites use: plain, with every group, bare, and a terminal's
    for (const [shape, env] of [["plain", ce.childEnv({ extra })], ["grouped", ce.childEnv({ groups, extra })], ["bare", ce.childEnv({ bare: true, extra })], ["terminal", ce.terminalEnv(extra)]] as const)
      assert.deepEqual(EXTRAS.filter((k) => env[k] !== value(k)), [], `${shape}: every extra survives`);
    const all = ce.childEnv({ groups }), term = ce.terminalEnv();
    assert.deepEqual(listed.filter((k) => !ce.TERMINAL_EXTRAS.includes(k) && all[k] !== value(k)), [], "every allowlisted and group name survives");
    assert.deepEqual(listed.filter((k) => !(Object.values(ce.GROUPS.npm) as string[]).includes(k) && term[k] !== value(k)), [], "and in a terminal (npm's are npm's), with its extras");
  } finally { for (const [k, v] of Object.entries(had)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

test("NODE_OPTIONS reaches a child only as the DNS-order flag: a preload (--require, --import) never does", async () => {
  const { childEnv, terminalEnv, safeNodeOptions } = await import("../server/child-env.ts");
  const before = process.env.NODE_OPTIONS;
  try {
    process.env.NODE_OPTIONS = "--require=/tmp/evil.cjs --dns-result-order=ipv4first --import=/tmp/evil.mjs --max-old-space-size=99";
    assert.equal(childEnv().NODE_OPTIONS, "--dns-result-order=ipv4first");
    assert.equal(terminalEnv().NODE_OPTIONS, "--dns-result-order=ipv4first");
    assert.equal(childEnv({ bare: true }).NODE_OPTIONS, undefined, "a bare helper gets none");
    process.env.NODE_OPTIONS = "--require=/tmp/evil.cjs";
    assert.equal(childEnv().NODE_OPTIONS, undefined);
    assert.equal(terminalEnv().NODE_OPTIONS, undefined);
    assert.equal(safeNodeOptions("--dns-result-order=ipv4first;--require=x"), undefined, "a flag with anything glued on isn't one");
    assert.equal(safeNodeOptions(undefined), undefined);
  } finally { if (before === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = before; }
});
