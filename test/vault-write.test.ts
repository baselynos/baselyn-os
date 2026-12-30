// The Vault's .env (server/vault.ts): it's replaced whole, never rewritten in place. The new text is written beside it
// (mode 600), flushed and renamed over it, so a reader, or a stop half way, sees the old file or the new one, never half.
// A made-up Hermes home; all names and values are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const box = mkdtempSync(join(tmpdir(), "bwos-vault-"));
writeFileSync(join(box, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4199, library: { root: box }, hermes: { api: "http://127.0.0.1:1", profiles: [{ id: "default", name: "Ada" }, { id: "kit", name: "Kit" }] } }));
process.env.BWOS_CONFIG = join(box, "config.json");
process.env.BWOS_DATA = join(box, "data");
process.env.HOME = join(box, "home");
mkdirSync(join(box, "data"), { recursive: true });
mkdirSync(join(box, "home", ".hermes", "profiles", "kit"), { recursive: true });
const vault = await import("../server/vault.ts");
const env = join(box, "home", ".hermes", ".env");
const leftovers = (dir: string) => readdirSync(dir).filter((n) => n.includes(".tmp"));

test("a save replaces the .env whole: a reader holding the old file still sees all of it, and nothing is left beside it", () => {
  writeFileSync(env, "# made-up keys\nFIRST_KEY=one\nSECOND_KEY='two'\n", { mode: 0o600 });
  const held = join(box, "held-before-set");
  linkSync(env, held); // a reader holding the file as it was
  const was = readFileSync(held, "utf8"), inode = statSync(env).ino;
  vault.setVar("default", "SECOND_KEY", "changed-value");
  assert.equal(readFileSync(held, "utf8"), was, "the old file was never written into");
  assert.notEqual(statSync(env).ino, inode, "the .env is a new file, renamed into place");
  assert.match(readFileSync(env, "utf8"), /^SECOND_KEY=changed-value$/m);
  assert.match(readFileSync(env, "utf8"), /^FIRST_KEY=one$/m, "and every other line is kept");
  assert.equal(statSync(env).mode & 0o777, 0o600);
  assert.deepEqual(leftovers(join(box, "home", ".hermes")), []);
});

test("taking a key away replaces the .env whole too", () => {
  const held = join(box, "held-before-remove");
  linkSync(env, held);
  const was = readFileSync(held, "utf8");
  vault.removeVar("default", "FIRST_KEY");
  assert.equal(readFileSync(held, "utf8"), was);
  assert.doesNotMatch(readFileSync(env, "utf8"), /FIRST_KEY/);
  assert.equal(statSync(env).mode & 0o777, 0o600);
  assert.deepEqual(leftovers(join(box, "home", ".hermes")), []);
});

test("a .env that doesn't exist yet is made, mode 600", () => {
  const kit = join(box, "home", ".hermes", "profiles", "kit", ".env");
  vault.setVar("kit", "NEW_KEY", "fresh");
  assert.equal(readFileSync(kit, "utf8"), "NEW_KEY=fresh\n");
  assert.equal(statSync(kit).mode & 0o777, 0o600);
  assert.deepEqual(leftovers(join(box, "home", ".hermes", "profiles", "kit")), []);
});

test("a .env that is a link to the owner's own file: that file is the one replaced, and the link stays a link", () => {
  const real = join(box, "kept-elsewhere.env"), kit = join(box, "home", ".hermes", "profiles", "kit", ".env");
  writeFileSync(real, "OTHER_KEY=x\n", { mode: 0o600 });
  rmSync(kit);
  symlinkSync(real, kit);
  vault.setVar("kit", "LINKED_KEY", "through-the-link");
  assert.ok(lstatSync(kit).isSymbolicLink());
  assert.equal(readFileSync(real, "utf8"), "OTHER_KEY=x\nLINKED_KEY=through-the-link\n");
  assert.equal(statSync(real).mode & 0o777, 0o600);
  assert.deepEqual(leftovers(box), []);
});

test("a .env its owner made read-only is left as it is, and the save is refused", () => {
  const { chmodSync } = fs;
  const was = readFileSync(env, "utf8");
  chmodSync(env, 0o400);
  try { assert.throws(() => vault.setVar("default", "THIRD_KEY", "x"), /read-only/); }
  finally { chmodSync(env, 0o600); }
  assert.equal(readFileSync(env, "utf8"), was);
  assert.deepEqual(leftovers(join(box, "home", ".hermes")), []);
});

test("a copy of the .env a stop left beside it (its replace cut off before the rename) goes with the next save", () => {
  const dir = join(box, "home", ".hermes"), left = join(dir, ".env.tmp-bwos-0123456789abcdef");
  writeFileSync(left, "MADE_UP_KEY=left-behind\n", { mode: 0o600 });
  vault.setVar("default", "AFTER_STOP", "fine");
  assert.deepEqual(leftovers(dir), []);
  assert.match(readFileSync(env, "utf8"), /^AFTER_STOP=fine$/m);
});
