// The OS Signer (deploy/mac-signer) builds with the Swift compiler and passes its own self-test: the DER reader, what
// it will and won't sign, key usage and the OS's address. No card, no keychain, no network, no dialog. On a machine
// without swiftc (the Linux VM) it's skipped, saying why. The signing itself is checked by hand with a throwaway
// keychain (deploy/mac-signer/README.md) and against a real card by the owner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const HERE = resolve(import.meta.dirname, "..", "deploy", "mac-signer");
const swift = process.platform === "darwin" && spawnSync("swiftc", ["--version"], { encoding: "utf8" }).status === 0;

test("the OS Signer builds and passes its self-test", { skip: swift ? false : "no Swift compiler here (the helper runs on a Mac)", timeout: 300_000 }, () => {
  const out = mkdtempSync(join(tmpdir(), "os-signer-"));
  try {
    const built = spawnSync(join(HERE, "build.sh"), [out], { encoding: "utf8" });
    assert.equal(built.status, 0, built.stderr);
    const bin = join(out, "os-signer");
    const self = spawnSync(bin, ["self-test"], { encoding: "utf8" });
    assert.equal(self.status, 0, self.stdout + self.stderr);
    assert.match(self.stdout, /self-test: \d+ checks passed$/m);
    assert.doesNotMatch(self.stdout, /FAILED/);
    assert.match(spawnSync(bin, ["version"], { encoding: "utf8" }).stdout, /^OS Signer \d+\.\d+\.\d+/);
    // "--yes" (skip the question on screen) is only for a test keychain, never for a card
    const yes = spawnSync(bin, ["run", "--server", "http://127.0.0.1:9", "--yes"], { encoding: "utf8" });
    assert.equal(yes.status, 1);
    assert.match(yes.stderr, /--yes only works with a test keychain/);
    // plain http over the network is refused without saying so outright
    const lan = spawnSync(bin, ["pair", "--server", "http://192.168.50.13:3000", "--code", "ABCDE-FGHJK"], { encoding: "utf8" });
    assert.equal(lan.status, 1);
    assert.match(lan.stderr, /https:\/\//);
  } finally { rmSync(out, { recursive: true, force: true }); }
});
