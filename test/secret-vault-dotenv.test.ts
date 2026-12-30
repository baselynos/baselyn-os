// The Vault's write (server/vault.ts setVar), which the secret card's agent place uses, read back the way Hermes reads
// its .env: python-dotenv 1.2's rules (ported below: single quotes decode \\ and \', double quotes decode \\ \' \" and
// \a \b \f \n \r \t \v, unquoted values lose a trailing " #comment", ${NAME} is expanded in any of them, the last line
// for a name wins). With BWOS_PYTHON_DOTENV=<a folder holding the dotenv package> each file is also read by the real
// python-dotenv. Every value here is made up.
//
// The quoting and the whole-file replace are the Messages branch's (test/vault-dotenv.test.ts reads the same write back
// with python-dotenv 1.2.2 and 1.2.4). What can't be written so it reads back exactly is refused in plain words before
// anything is written (server/vault.ts cantHold): a ${NAME} the reader would expand, a backslash at the very end.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

/** python-dotenv 1.2.1's reading of a file (dotenv/parser.py + main.py resolve_variables), for the cases written here. */
function dotenvValues(text: string, env: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  const decode = (s: string, re: RegExp) => s.replace(re, (m) => ({ "\\\\": "\\", "\\'": "'", '\\"': '"', "\\a": "\x07", "\\b": "\b", "\\f": "\f", "\\n": "\n", "\\r": "\r", "\\t": "\t", "\\v": "\v" } as Record<string, string>)[m] ?? m);
  for (const line of text.split(/\r\n|\n|\r/)) {
    const m = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.]*)[ \t]*=[ \t]*(.*)$/.exec(line);
    if (!m) continue;
    const rest = m[2];
    let value: string;
    if (rest.startsWith("'")) { const q = /^'((?:\\'|[^'])*)'/.exec(rest); if (!q) continue; value = decode(q[1], /\\[\\']/g); }
    else if (rest.startsWith('"')) { const q = /^"((?:\\"|[^"])*)"/.exec(rest); if (!q) continue; value = decode(q[1], /\\[\\'"abfnrtv]/g); }
    else value = rest.replace(/\s+#.*/, "").trimEnd();
    out[m[1]] = value.replace(/\$\{([^}:]*)(?::-([^}]*))?\}/g, (_w, n, d) => out[n] ?? env[n] ?? d ?? "");
  }
  return out;
}
/** The same file read by the real python-dotenv, when BWOS_PYTHON_DOTENV says where it is (else null). */
function realValues(path: string): Record<string, string> | null {
  const real = process.env.BWOS_PYTHON_DOTENV;
  if (!real) return null;
  const py = spawnSync("python3", ["-I", "-c", "import sys, json; sys.path.insert(0, sys.argv[1]); from dotenv import dotenv_values; print(json.dumps(dotenv_values(sys.argv[2])))", real, path],
    { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/nonexistent-made-up-home" } });
  assert.equal(py.status, 0, py.stderr);
  return JSON.parse(py.stdout);
}

let box: Box, srv: ChildProcess;
const envPath = () => join(box.dir, "home", ".hermes", ".env");
before(async () => {
  box = await sandbox();
  configure(box, (c) => { c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Ada" }] }; });
  srv = await start(box);
});
after(async () => { if (srv) await stop(srv); });

const VALUES = ["$&", "a$1b", "$$", "$`x$'", "made\\up", "two\\\\back", "it's made up", 'say "hi"', `both ' and "`, "mix\\'q\\\"", "tab\there",
  "# not a comment", "  spaced  ", "x #y", "made-up-$HOME"];
/** What the reader would give back changed: refused, each with the Vault's words for why. */
const REFUSED: [string, RegExp][] = [
  ["ends with \\", /ends with a backslash/],
  ["made-up-${HOME}-x", /looks like \$\{NAME\}/],
  ["${UNSET_MADE_UP}", /looks like \$\{NAME\}/],
  ["it's ${HOME}", /looks like \$\{NAME\}/],
];

for (const value of VALUES) {
  test(`${JSON.stringify(value)} comes back from Hermes's reader exactly as typed (and from the real python-dotenv when asked)`, async () => {
    const api = client(box);
    assert.equal((await api.put("/os/api/vault/default/vars", { name: "OTHER_ONE", value: "stays" })).status, 200);
    const r = await api.put("/os/api/vault/default/vars", { name: "SHOP_TOKEN", value });
    assert.equal(r.status, 200, `${JSON.stringify(value)}: ${JSON.stringify(r.data)}`);
    const read = dotenvValues(readFileSync(envPath(), "utf8"));
    assert.equal(read.SHOP_TOKEN, value, `${JSON.stringify(value)} reads back as ${JSON.stringify(read.SHOP_TOKEN)}`);
    assert.equal(read.OTHER_ONE, "stays");
    const real = realValues(envPath());
    if (real) {
      assert.equal(real.SHOP_TOKEN, value, `the real python-dotenv: ${JSON.stringify(value)} reads back as ${JSON.stringify(real.SHOP_TOKEN)}`);
      assert.equal(real.OTHER_ONE, "stays");
    }
  });
}

for (const [value, why] of REFUSED) {
  test(`${JSON.stringify(value)} is refused in plain words, and the file stays as it was`, async () => {
    const api = client(box);
    assert.equal((await api.put("/os/api/vault/default/vars", { name: "SHOP_TOKEN", value: "made-up-before" })).status, 200);
    const was = readFileSync(envPath(), "utf8");
    const r = await api.put("/os/api/vault/default/vars", { name: "SHOP_TOKEN", value });
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.match(String(r.data?.error), why);
    assert.equal(readFileSync(envPath(), "utf8"), was);
  });
}

// (fix pass 2, E3: the first line for the name becomes the new one, and any later line for it goes)
test("a file that already has the key twice ends with one line, the new value", async () => {
    const api = client(box);
    writeFileSync(envPath(), "SHOP_TOKEN=made-up-old-one\nOTHER_ONE=stays\nexport SHOP_TOKEN='made-up-old-two'\n", { mode: 0o600 });
    assert.equal(dotenvValues(readFileSync(envPath(), "utf8")).SHOP_TOKEN, "made-up-old-two", "(the reader takes the last one)");
    const r = await api.put("/os/api/vault/default/vars", { name: "SHOP_TOKEN", value: "made-up-new" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const text = readFileSync(envPath(), "utf8");
    assert.equal(dotenvValues(text).SHOP_TOKEN, "made-up-new");
    assert.equal(realValues(envPath())?.SHOP_TOKEN ?? "made-up-new", "made-up-new");
    assert.equal(text.split("\n").filter((l) => /SHOP_TOKEN\s*=/.test(l)).length, 1);
    assert.equal(dotenvValues(text).OTHER_ONE, "stays");
  });
