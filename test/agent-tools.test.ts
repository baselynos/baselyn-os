// deploy/template/agent-tools.sh: keeps Claude Code and Codex at the version the OS asks for on a follower. A bad release must leave the old version running, a working agent must not have its files swapped, and
// nothing is ever installed that wasn't there. npm, curl and pgrep are stand-ins; the tools are small fake scripts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const SCRIPT = join(import.meta.dirname, "..", "deploy", "template", "agent-tools.sh");
const PINS = join(import.meta.dirname, "..", "deploy", "template", "agent-tools.versions");

function exe(path: string, body: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/bash\n${body}\n`); chmodSync(path, 0o755);
}
const tool = (v: string) => v.endsWith(".13") ? "exit 1" : `echo "tool ${v}"`; // a version ending in .13 doesn't start

function box() {
  const home = join(realpathSync(mkdtempSync(join(tmpdir(), "bwos-tools-"))), "home");
  const bin = join(home, "stubs");
  exe(join(bin, "pgrep"), `cat "$HOME/agents" 2>/dev/null; true`);
  exe(join(bin, "sleep"), "true");
  exe(join(bin, "npm"), `echo "npm $*" >> "$HOME/calls"
while [ $# -gt 0 ]; do case "$1" in --prefix) P="$2"; shift ;; @*) S="$1" ;; esac; shift; done
V="\${S##*@}"; D="$P/lib/node_modules/\${S%@*}"; rm -rf "$D"; mkdir -p "$D/bin"
[ "\${V##*.}" = 13 ] && B="exit 1" || B="echo tool $V"
printf '#!/bin/bash\\n%s\\n' "$B" > "$D/bin/run"; chmod +x "$D/bin/run"`);
  exe(join(bin, "curl"), `while [ $# -gt 0 ]; do case "$1" in -o) O="$2"; shift ;; http*) U="$1" ;; esac; shift; done
F="$HOME/web/\${U##*/}"; [ -f "$F" ] || exit 22
if [ -n "\${O:-}" ]; then cp "$F" "$O"; else cat "$F"; fi`);
  mkdirSync(join(home, ".local", "bin"), { recursive: true }); mkdirSync(join(home, "web"));
  return home;
}
function npmTool(home: string, name: string, pkg: string, v: string) {
  exe(join(home, ".local/lib/node_modules", pkg, "bin/run"), tool(v));
  symlinkSync(`../lib/node_modules/${pkg}/bin/run`, join(home, ".local/bin", name));
}
function run(home: string, ...args: string[]) {
  const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env: { HOME: home, PATH: `${join(home, "stubs")}:/usr/bin:/bin` } });
  return { code: r.status, out: (r.stdout + r.stderr).trim() };
}
const now = (home: string, name: string) => execFileSync(join(home, ".local/bin", name), { encoding: "utf8" }).trim();
const npmRan = (home: string) => existsSync(join(home, "calls"));
const CLAUDE = "@anthropic-ai/claude-code", CODEX = "@openai/codex";

test("an npm install is updated in its own prefix, and the versions can be read back", () => {
  const h = box(); npmTool(h, "claude", CLAUDE, "2.1.296"); npmTool(h, "codex", CODEX, "0.162.1");
  assert.equal(run(h, "versions").out, "claude=2.1.296 codex=0.162.1");
  const r = run(h, "update", "claude=2.1.357 codex=0.180.0");
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out, "claude: updated 2.1.296 -> 2.1.357\ncodex: updated 0.162.1 -> 0.180.0");
  assert.equal(now(h, "claude"), "tool 2.1.357");
  assert.match(readFileSync(join(h, "calls"), "utf8"), new RegExp(`--prefix ${join(h, ".local")} ${CLAUDE}@2.1.357`));
  assert.ok(!existsSync(join(h, ".cache/agent-tools/claude-2.1.296")), "the kept copy is gone after a good update");
});

test("a new version that doesn't start is put back, and the other tool still updates", () => {
  const h = box(); npmTool(h, "claude", CLAUDE, "2.1.296"); npmTool(h, "codex", CODEX, "0.162.1");
  const r = run(h, "update", "claude=2.2.13 codex=0.180.0");
  assert.equal(r.code, 1);
  assert.match(r.out, /^claude: FAILED, 2\.2\.13 didn't install or start; back on 2\.1\.296/);
  assert.equal(now(h, "claude"), "tool 2.1.296");
  assert.equal(now(h, "codex"), "tool 0.180.0");
});

test("nothing is installed, taken back a version, or changed when it's someone else's to manage", () => {
  const h = box(); npmTool(h, "claude", CLAUDE, "2.1.400");
  assert.deepEqual(run(h, "update", "claude=2.1.357 codex=0.180.0"), { code: 0, out: "claude: left at 2.1.400 (newer than 2.1.357)\ncodex: not installed here" });
  exe(join(h, "brew/Caskroom/codex/0.162.1/codex"), tool("0.162.1"));
  symlinkSync(join(h, "brew/Caskroom/codex/0.162.1/codex"), join(h, ".local/bin/codex"));
  assert.match(run(h, "update", "codex=0.180.0").out, /^codex: left at 0\.162\.1 \(installed another way/);
  assert.equal(run(h, "update", "claude=2.1.500;touch").code, 1, "only a plain version number is taken");
  assert.match(run(h, "update", "claude=2.1.500", "--dry-run").out, /would update 2\.1\.400 -> 2\.1\.500/);
  assert.equal(now(h, "claude"), "tool 2.1.400");
});

test("an npm tool is left for next time while an agent is working", () => {
  const h = box(); npmTool(h, "claude", CLAUDE, "2.1.296");
  exe(join(h, "stubs/ps"), `echo "/x/bin/codex exec fix it"`);
  writeFileSync(join(h, "agents"), "999999\n");
  const r = run(h, "update", "claude=2.1.357");
  assert.equal(r.code, 75);
  assert.equal(r.out, "claude: left at 2.1.296 for next time, an agent is working");
  assert.ok(!npmRan(h));
});

test("a session left open and idle in a terminal doesn't hold an update back", { skip: !existsSync("/proc/self/stat") }, () => {
  const h = box(); npmTool(h, "claude", CLAUDE, "2.1.296");
  exe(join(h, "stubs/ps"), `echo claude`);
  writeFileSync(join(h, "agents"), "1\n");
  assert.equal(run(h, "update", "claude=2.1.357").out, "claude: updated 2.1.296 -> 2.1.357");
});

test("latest is looked up", () => {
  const h = box(); npmTool(h, "codex", CODEX, "0.162.1");
  writeFileSync(join(h, "web/latest"), `{"name":"${CODEX}","version":"0.181.0","bin":{}}`);
  assert.equal(run(h, "update", "codex=latest").out, "codex: updated 0.162.1 -> 0.181.0");
});

function native(home: string, v: string) {
  const at = join(home, ".local/share/claude/versions", v);
  exe(at, `if [ "$1" = install ]; then N="$(dirname "$0")/$2"; [ "\${2##*.}" = 13 ] && B="exit 1" || B="echo tool $2"
printf '#!/bin/bash\\n%s\\n' "$B" > "$N"; chmod +x "$N"; ln -sfn "$N" "$HOME/.local/bin/claude"; else echo "tool ${v}"; fi`);
  symlinkSync(at, join(home, ".local/bin/claude"));
}
test("Claude Code's own installer is used where it put it, even with an agent working, and a bad one is put back", () => {
  const h = box(); native(h, "2.1.340");
  exe(join(h, "stubs/ps"), `echo "claude -p x"`); writeFileSync(join(h, "agents"), "999999\n");
  assert.match(run(h, "update", "claude=2.2.13").out, /^claude: FAILED, 2\.2\.13 .* still 2\.1\.340/);
  assert.equal(now(h, "claude"), "tool 2.1.340");
  assert.equal(run(h, "update", "claude=2.1.357").out, "claude: updated 2.1.340 -> 2.1.357");
  assert.equal(now(h, "claude"), "tool 2.1.357");
});

function release(home: string, v: string, sum?: string) {
  const file = `codex-package-${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-musl.tar.gz`;
  const src = join(home, "src", v); exe(join(src, "bin/codex"), tool(v));
  execFileSync("tar", ["-czf", join(home, "web", file), "-C", src, "bin"]);
  const real = createHash("sha256").update(readFileSync(join(home, "web", file))).digest("hex");
  writeFileSync(join(home, "web/codex-package_SHA256SUMS"), `${"0".repeat(64)}  other.tar.gz\n${sum ?? real}  ${file}\n`);
}
test("a Codex release folder: checksum checked, swapped by its link, the one before kept, older ones of ours tidied", { skip: process.platform !== "linux" }, () => {
  const h = box(), root = join(h, ".local/share/codex");
  exe(join(root, "0.169.0/bin/codex"), tool("0.169.0"));
  symlinkSync(join(root, "0.169.0/bin/codex"), join(h, ".local/bin/codex"));
  release(h, "0.180.0", "f".repeat(64));
  let r = run(h, "update", "codex=0.180.0");
  assert.equal(r.code, 1); assert.match(r.out, /match its checksum/); assert.equal(now(h, "codex"), "tool 0.169.0");
  assert.ok(!existsSync(join(root, "0.180.0")));
  for (const v of ["0.180.0", "0.181.0", "0.182.0"]) {
    release(h, v); r = run(h, "update", `codex=${v}`);
    assert.equal(r.code, 0, r.out); assert.equal(now(h, "codex"), `tool ${v}`);
  }
  assert.equal(readlinkSync(join(h, ".local/bin/codex")), join(root, "0.182.0/bin/codex"));
  assert.ok(existsSync(join(root, "0.181.0")), "the one before is kept");
  assert.ok(!existsSync(join(root, "0.180.0")), "an older one this script put there is tidied");
  assert.ok(existsSync(join(root, "0.169.0")), "one it didn't put there never is");
});

test("this release's versions file names plain versions", () => {
  const lines = readFileSync(PINS, "utf8").split("\n").filter(l => l && !l.startsWith("#"));
  assert.deepEqual(lines.map(l => l.split("=")[0]), ["claude", "codex"]);
  for (const l of lines) assert.match(l, /^[a-z]+=\d+\.\d+\.\d+$/);
});
