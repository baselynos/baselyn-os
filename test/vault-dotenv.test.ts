// The Vault's .env is read by Hermes with python-dotenv, so a value is kept exactly when python-dotenv itself gives it
// back exactly: each value here is saved through server/vault.ts and read back with python-dotenv (dotenv_values, its
// defaults: variables expanded). A value it can't give back exactly is refused before anything is written, in plain
// words. Needs a Python with python-dotenv: BWOS_DOTENV_PYTHON (several, split by ":", to check more than one release of
// python-dotenv: 1.2.2 reads a value ending in a backslash differently from 1.2.4), else Hermes' own
// (~/.hermes/hermes-agent/venv), else python3. Without one it says so loudly and is skipped, or fails with
// BWOS_REQUIRE_DOTENV=1. A made-up Hermes home; all values are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

const realHome = userInfo().homedir;
const box = mkdtempSync(join(tmpdir(), "bwos-dotenv-"));
writeFileSync(join(box, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4199, library: { root: box }, hermes: { api: "http://127.0.0.1:1", profiles: [{ id: "default", name: "Ada" }] } }));
process.env.BWOS_CONFIG = join(box, "config.json");
process.env.BWOS_DATA = join(box, "data");
process.env.HOME = join(box, "home");
mkdirSync(join(box, "data"), { recursive: true });
mkdirSync(join(box, "home", ".hermes"), { recursive: true });
const vault = await import("../server/vault.ts");
const env = join(box, "home", ".hermes", ".env");

const PATH_ONLY = { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C.UTF-8" };
/** The python-dotenv release a Python has, or null when it has none. */
function dotenvRelease(py: string): string | null {
  if (py.includes("/") && !existsSync(py)) return null;
  try { return execFileSync(py, ["-I", "-c", "import importlib.metadata as m; print(m.version('python-dotenv'))"], { env: PATH_ONLY, stdio: ["ignore", "pipe", "ignore"] }).toString("utf8").trim(); } catch { return null; }
}
/** Every Python asked for that has python-dotenv (BWOS_DOTENV_PYTHON, split by ":"), else the first that has it. */
function dotenvPythons(): { py: string; release: string }[] {
  const asked = (process.env.BWOS_DOTENV_PYTHON ?? "").split(":").filter(Boolean);
  if (asked.length) return asked.map((py) => ({ py, release: dotenvRelease(py) })).filter((x): x is { py: string; release: string } => !!x.release);
  for (const py of [join(realHome, ".hermes", "hermes-agent", "venv", "bin", "python"), "python3"]) {
    const release = dotenvRelease(py);
    if (release) return [{ py, release }];
  }
  return [];
}
const PYS = dotenvPythons();
const REQUIRED = process.env.BWOS_REQUIRE_DOTENV === "1";
const NONE = "python-dotenv isn't installed here, so nothing was read back with it (set BWOS_DOTENV_PYTHON to a Python that has it)";
if (!PYS.length) console.error(`\n!!! vault-dotenv: ${NONE}${REQUIRED ? "" : ". SKIPPED."}\n`);
else console.log(`vault-dotenv: reading back with python-dotenv ${PYS.map((x) => x.release).join(" and ")}`);
/** The .env as python-dotenv gives it back (as Hermes loads it: variables expanded). */
const readBack = (py: string): Record<string, string> => JSON.parse(execFileSync(py, ["-I", "-c", "import json,sys\nfrom dotenv import dotenv_values\nprint(json.dumps(dotenv_values(sys.argv[1])))", env], { env: PATH_ONLY, stdio: ["ignore", "pipe", "ignore"] }).toString("utf8"));

const EXACT: [string, string][] = [
  ["PLAIN", "abc-123_./:@+=,%~"],
  ["ONE_BACKSLASH", "a\\b"],
  ["TWO_BACKSLASHES", "a\\\\b"],
  ["BACKSLASH_THEN_QUOTE", "ends\\'"],
  ["SINGLE_QUOTE", "it's"],
  ["DOUBLE_QUOTE", 'say "hi"'],
  ["BOTH_QUOTES", `it's "both"`],
  ["ESCAPED_LOOKING", "\\'\\\"\\n\\t\\x41"],
  ["DOLLAR", "$HOME and $1 and $"],
  ["OPEN_BRACE_ONLY", "${never closed"],
  ["COLON_IN_BRACES", "${a:b}"],
  ["HASH", "a # not a comment"],
  ["SPACES", "  padded  "],
  ["TAB", "a\tb"],
  ["EQUALS", "k=v=w"],
  ["UNICODE", "café ✓ 雪 🔑"],
  ["LOOKS_LIKE_A_LINE", "export OTHER=1"],
];

test("every value saved through the Vault is what python-dotenv gives back, character for character", { skip: PYS.length || REQUIRED ? false : NONE }, () => {
  assert.ok(PYS.length, NONE);
  writeFileSync(env, "# made-up keys\n", { mode: 0o600 });
  for (const [name, value] of EXACT) vault.setVar("default", name, value);
  // and saved again over itself (the line is replaced, not added)
  for (const [name, value] of EXACT) vault.setVar("default", name, value);
  for (const { py, release } of PYS) {
    const got = readBack(py);
    for (const [name, value] of EXACT) assert.equal(got[name], value, `python-dotenv ${release}: ${name} came back as ${JSON.stringify(got[name])}`);
    assert.equal(Object.keys(got).length, EXACT.length, `python-dotenv ${release}: one line each`);
  }
});

test("a value python-dotenv would change is refused, in plain words, before anything is written", () => {
  writeFileSync(env, "KEEP_ME=yes\n", { mode: 0o600 });
  const was = readFileSync(env, "utf8");
  for (const value of ["${HOME}", "pre${TOKEN}post", "${A:-fallback}", "${}"]) {
    assert.match(vault.cantHold(value) ?? "", /another setting/, value);
    assert.throws(() => vault.setVar("default", "REFUSED", value), /another setting/);
  }
  assert.match(vault.cantHold("two\nlines") ?? "", /one line/);
  // a value ending in a backslash: python-dotenv 1.2.2 reads its last \' as a quote and runs on to the next quote in
  // the file, losing this key and the line that holds that quote
  for (const value of ["\\\\\\\\", "trailing\\", "a\\b\\"]) {
    assert.match(vault.cantHold(value) ?? "", /ends with a backslash/, value);
    assert.throws(() => vault.setVar("default", "REFUSED", value), /ends with a backslash/);
  }
  assert.equal(vault.cantHold("\\ starts with one"), null, "(only the last character)");
  assert.match(vault.cantHold("a\ud800b") ?? "", /can't be saved as they are/);
  assert.equal(vault.cantHold("${a:b}"), null, "(no closing ${...} pattern: kept as it is)");
  assert.equal(readFileSync(env, "utf8"), was, "nothing was written");
  for (const value of ["${HOME}", "two\nlines", "a\ud800b", "trailing\\"]) assert.doesNotMatch(vault.cantHold(value)!, /[—–]/, "plain words, no dashes");
});

test("a refused value leaves a quoted line after it as it was, and python-dotenv still reads every key", { skip: PYS.length || REQUIRED ? false : NONE }, () => {
  assert.ok(PYS.length, NONE);
  writeFileSync(env, "# made-up keys\n", { mode: 0o600 });
  vault.setVar("default", "FIRST", "plain");
  vault.setVar("default", "SECOND", "has 'quotes' and spaces");
  assert.throws(() => vault.setVar("default", "FIRST", "now ends in\\"), /ends with a backslash/);
  vault.setVar("default", "THIRD", "it's after");
  for (const { py, release } of PYS) {
    assert.deepEqual(readBack(py), { FIRST: "plain", SECOND: "has 'quotes' and spaces", THIRD: "it's after" }, `python-dotenv ${release}`);
  }
});
