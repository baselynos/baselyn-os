// A new person's OS from their OS sheet (deploy/template/setup.mjs, docs/NEW-OS.md): the setup writes the config, the
// sites directory, the agents' notes and the keys, and the real server started on what it wrote is that person's OS,
// with nothing of the owner's in it. Run again, the setup changes nothing.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { TOKEN, freePort, start, stop, type Box } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");
const servers: ChildProcess[] = [];
after(async () => { for (const s of servers) await stop(s); });

test("fresh setup creates the NAS Library only on the mounted share", (t) => {
  const home = mkdtempSync(join(tmpdir(), "bwos-setup-nas-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const nas = join(home, "nas"), sheet = join(home, "sheet.json"), preload = join(home, "mount.mjs");
  mkdirSync(nas);
  writeFileSync(preload, `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    const statfs = fs.statfsSync;
    fs.statfsSync = (path, ...args) => typeof path === "string" && path.startsWith("/proc/self/fd/")
      && fs.realpathSync(path) === ${JSON.stringify(nas)} ? { type: 0xff534d42 } : statfs(path, ...args);
    syncBuiltinESMExports();`);
  const run = (name: string, mounted: boolean) => {
    writeFileSync(sheet, JSON.stringify({ name, nas: { root: nas } }));
    return execFileSync(process.execPath, [...(mounted ? ["--import", preload] : []), join(REPO, "deploy/template/setup.mjs"),
      "--sheet", sheet, "--home", home, "--dir", REPO, "--yes"], { encoding: "utf8" });
  };
  const library = join(nas, "Library");
  assert.match(run("local-os", false), /NAS Library .* could not be made/);
  assert.equal(existsSync(library), false, "an unmounted placeholder stays empty");
  run("nas-os", true);
  assert.ok(statSync(library).isDirectory());
  rmdirSync(library);
  run("nas-os", true);
  assert.equal(existsSync(library), false, "an existing install is left alone");
});

test("the setup makes a person's own OS from their sheet, and the OS it starts is theirs", async () => {
  const home = mkdtempSync(join(tmpdir(), "bwos-newos-"));
  const nas = join(home, "nas");
  for (const d of ["Library", "Projects/Bakery", "AI Agents", "Notes"]) mkdirSync(join(nas, d), { recursive: true });
  // what install.sh leaves: the env file with the login token, and an agent with Hermes installed
  mkdirSync(join(home, ".config", "sam-os"), { recursive: true });
  writeFileSync(join(home, ".config", "sam-os", "env"), `BWOS_TOKEN=${TOKEN}\n`, { mode: 0o600 });
  mkdirSync(join(home, ".hermes"), { recursive: true });
  writeFileSync(join(home, ".hermes", ".env"), "SOME_PROVIDER=1\n", { mode: 0o600 });
  const port = await freePort();
  const sheet = {
    ...JSON.parse(readFileSync(join(REPO, "deploy", "template", "os-sheet.example.json"), "utf8")),
    port, nas: { root: nas }, memory: { vault: join(nas, "Notes"), about: "Sam runs a small bakery." },
  };
  const sheetFile = join(home, "sheet.json");
  writeFileSync(sheetFile, JSON.stringify(sheet));
  const run = () => execFileSync(process.execPath, [join(REPO, "deploy", "template", "setup.mjs"), "--sheet", sheetFile, "--home", home, "--dir", REPO, "--yes", "--hermes-api"], { encoding: "utf8", env: { ...process.env, USER: "sam" } });
  const out = run();
  assert.match(out, /Sam OS set up for Sam/);
  const conf = join(home, ".config", "sam-os");
  const env = readFileSync(join(conf, "env"), "utf8");
  for (const k of ["BWOS_TOKEN", "BWOS_AGENT_KEYS", "HERMES_KEY_DEFAULT"]) assert.match(env, new RegExp(`^${k}=`, "m"), `${k} is in the env file`);
  assert.equal(statSync(join(conf, "env")).mode & 0o777, 0o600, "the env file stays 600");
  const key = env.match(/^HERMES_KEY_DEFAULT=(.*)$/m)![1];
  assert.match(readFileSync(join(home, ".hermes", ".env"), "utf8"), new RegExp(`^API_SERVER_KEY=${key}$`, "m"), "the OS holds the key Hermes' API was given");
  for (const v of [key, env.match(/^BWOS_AGENT_KEYS=nova:(.*)$/m)![1]]) assert.ok(!out.includes(v), "no key is printed");
  const notes = readFileSync(join(conf, "AGENTS.md"), "utf8");
  assert.match(notes, /Sam's own OS, Sam OS/);
  assert.match(notes, new RegExp(`${nas}/Library`));
  // (case matters: the core's own path on a Mac can be /Users/<name>/…)
  assert.doesNotMatch(notes, /Bruce|Mira|Helios|truenas|bruceworks\.net|192\.168\.(?!1\.|5[01]\.)/, "nothing of Bruce's in the agents' notes");
  assert.match(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8"), /^@~\/\.config\/sam-os\/AGENTS\.md$/m, "Claude Code reads the notes");
  assert.match(readFileSync(join(home, ".codex", "AGENTS.md"), "utf8"), /~\/\.config\/sam-os\/AGENTS\.md/, "Codex reads the notes");
  assert.match(readFileSync(join(home, ".local", "bin", "sam-os-update"), "utf8"), /deploy\/template\/update\.sh" --dir ".*" --name sam-os/);

  // again: nothing changes (the files are as they should be; no second key)
  const again = run();
  assert.doesNotMatch(again, /Wrote:/, "a second run writes nothing");
  assert.equal(readFileSync(join(conf, "env"), "utf8"), env, "the env file is the same");

  // the real server on what the setup wrote (on 127.0.0.1 here rather than every address: a test listens on loopback only)
  const cfg = JSON.parse(readFileSync(join(conf, "config.json"), "utf8"));
  writeFileSync(join(conf, "config.json"), JSON.stringify({ ...cfg, host: "127.0.0.1" }));
  const box = { dir: conf, port, base: `http://127.0.0.1:${port}` } as unknown as Box;
  const srv = await start(box, { BWOS_DATA: join(home, ".local", "share", "sam-os"), BWOS_HERMES_HOME: join(home, ".hermes") });
  servers.push(srv);
  const get = async (p: string) => (await fetch(box.base + p, { headers: { cookie: `bwos=${TOKEN}` } })).json() as Promise<any>;
  const c = await get("/os/api/config");
  assert.equal(c.instance.product, "Sam OS");
  assert.equal(c.instance.owner, "Sam");
  assert.equal(c.instance.pronoun, "they");
  assert.equal(c.instance.agent, "Nova");
  assert.equal(c.instance.stock, false, "nobody's OS but Bruce's is stock");
  const sites = await get("/os/api/services");
  const names = (sites.groups as any[]).flatMap((g) => g.services.map((s: any) => s.name));
  assert.deepEqual(names.sort(), ["Bakery website", "NAS admin", "Sam OS"], "the directory is the sheet's sites and this OS, nobody else's");
  const ws = await get("/os/api/files/workspaces");
  assert.ok((ws.workspaces ?? ws).some((w: any) => w.name === "NAS · Sam"), "Files offers the NAS folder");
  const shell = await (await fetch(box.base + "/os/login")).text();
  assert.match(shell, /<title>Sam OS<\/title>/);
  assert.doesNotMatch(JSON.stringify([c, sites]), /Bruce|Mira|Helios|truenas|bruceworks\.net|192\.168\.(?!1\.|5[01]\.)/, "nothing of Bruce's reaches the page");
});
