// The port a test OS is started on (test/helpers.ts freePort). It's asked for a moment before the OS listens on it, so
// it must not be one the machine hands out by itself in the meantime: on Mira, 2026-12-05, a test's health check was
// answered by some other program that had been given the same port ("404 page not found"), once in 3,771 tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { claimPort, freePort } from "./helpers.ts";

test("a test OS's port is free, never repeated, and below the ports the machine hands out by itself", async () => {
  const ports: number[] = [];
  for (let i = 0; i < 40; i++) ports.push(await freePort());
  assert.equal(new Set(ports).size, ports.length, "no port twice in one test process");
  // Linux hands out 32768-60999 and a Mac 49152-65535 (listen(0) and every outgoing connection)
  assert.deepEqual(ports.filter((p) => p < 20000 || p >= 32768), [], "all below the automatic ranges");
  const s = createServer();
  await new Promise<void>((res, rej) => { s.once("error", rej); s.listen(ports[0], "127.0.0.1", () => res()); });
  await new Promise<void>((res) => s.close(() => res()));
});

test("a port something already listens on is never given", async () => {
  // fill a stretch of the range, then ask many times: none of the answers is a held port
  const held: ReturnType<typeof createServer>[] = [], taken = new Set<number>();
  for (let p = 20000; p < 20040; p++) {
    const s = createServer();
    const ok = await new Promise<boolean>((res) => { s.once("error", () => res(false)); s.listen(p, "127.0.0.1", () => res(true)); });
    if (ok) { held.push(s); taken.add(p); }
  }
  try {
    for (let i = 0; i < 200; i++) assert.ok(!taken.has(await freePort()));
  } finally { await Promise.all(held.map((s) => new Promise<void>((res) => s.close(() => res())))); }
});

// Two test files run side by side, and each picks its port a while before anything listens on it: without a claim both
// could be given the same one, and one's texts went to the other's phone door (2026-12-24).
test("a port one test process was given can't be given to another until it ends", async () => {
  const elsewhere = (port: number) => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e",
      `const { claimPort } = await import(${JSON.stringify(join(import.meta.dirname, "helpers.ts"))}); console.log("took", claimPort(${port}));`], { encoding: "utf8" });
    return /took (true|false)/.exec(r.stdout)?.[1] ?? r.stderr;
  };
  const mine = await freePort();
  assert.equal(elsewhere(mine), "false", "another process can't have it, though nothing listens on it yet");
  assert.equal(claimPort(mine), false, "nor can it be handed out twice here");
  const outside = 19_999; // not in the range freePort draws from
  assert.equal(elsewhere(outside), "true");
  assert.equal(elsewhere(outside), "true", "and it's free again once that process has ended");
});
