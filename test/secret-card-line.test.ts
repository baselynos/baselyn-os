// The secret card on the phone line (server/app-line/index.ts, docs/SECRET-CARD.md): a waiting request is a Need of
// kind "secret" only for an app that booted with the feature word "secret-card" (an older app's Today is unchanged,
// counts included, phone by phone), only while the owner sign-in is on, and secrets.give hands a value over through the
// same function as the web card. Its answers are honest: "saved" (a repeated give answers with the recorded outcome),
// "taken", "replaces", or "retry" with the id when something may have been done. The value lands only where it was
// meant to go: never in the phone line's journals, files or the OS's output.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { phone, type Phone } from "./phone-pages/demo.ts";
import { AGENT_KEY } from "./helpers.ts";
import { SECRET_NOT_CHAT } from "../src/lib/secret-card.ts";

const MARKER = "PLVline4c7d2a-fake-phone-secret-xyz";
const REPO = resolve(import.meta.dirname, "..");
let ph: Phone, id = "", filerDir = "";
const askAsMira = async (body: unknown, base = ph.box.base) => {
  const r = await fetch(`${base}/os/api/agent/secrets/asks`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json() as Promise<any>;
};
const boot = (features?: string[]) => ph.call("boot", { protocol: 0, platform: "ios", app: "test", ...(features ? { features } : {}) });
const filerDoes = (mode: "ok" | "fail") => writeFileSync(join(filerDir, "mode"), mode);
const hookRuns = () => existsSync(join(filerDir, "runs.jsonl")) ? readFileSync(join(filerDir, "runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
const opOf = (argv: string[]) => argv[argv.indexOf("--op") + 1];

before(async () => {
  // a stand-in password-manager hook (outside every folder the OS hands agents): records its arguments, never stdin
  mkdirSync(join(REPO, ".artifacts"), { recursive: true });
  filerDir = mkdtempSync(join(REPO, ".artifacts", "line-filer-"));
  const filer = join(filerDir, "filer.mjs");
  writeFileSync(filer, `#!${process.execPath}
import fs from "node:fs";
const dir = ${JSON.stringify(filerDir)};
process.stdin.resume().on("end", () => {
  fs.appendFileSync(dir + "/runs.jsonl", JSON.stringify(process.argv.slice(2)) + "\\n");
  process.exit(fs.readFileSync(dir + "/mode", "utf8") === "ok" ? 0 : 1);
});
`, { mode: 0o700 });
  filerDoes("ok");
  ph = await phone({
    config: (cfg) => { cfg.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] }; cfg.secrets = { filer }; },
    seed: (box) => writeFileSync(join(box.dir, "env"), "BWOS_CONFIG=/made/up/config.json\n", { mode: 0o600 }),
  });
  id = (await askAsMira({ name: "Voice key for Studio", place: "os:voice.xai" })).id;
});
after(async () => { await ph?.stop(); if (filerDir) rmSync(filerDir, { recursive: true, force: true }); });

test("an app that didn't name the feature gets the same Today as before, and can't hand one over", async () => {
  const today = await ph.call("today.get", {});
  assert.ok(today.ok);
  assert.ok(!today.r.needs.some((n: any) => n.kind === "secret"), "no secret Need for an older app");
  const give = await ph.call("secrets.give" as any, { id: `secret:${id}`, value: MARKER });
  assert.equal(give.ok, false);
  assert.equal((give as any).error.kind, "update-app");
});

test("an app that names \"secret-card\" gets the Need (id, agent, name, where it goes, who sees it, and nothing else)", async () => {
  const booted = await boot(["secret-card"]);
  assert.ok(booted.ok);
  assert.ok((booted.r.has as string[]).includes("secretCard"));
  assert.equal((booted.r.today as any).secrets, 1);
  const today = await ph.call("today.get", {});
  assert.ok(today.ok);
  const need = today.r.needs.find((n: any) => n.kind === "secret") as any;
  assert.deepEqual(need, { kind: "secret", id: `secret:${id}`, agent: "Mira", name: "Voice key for Studio",
    where: ["Filed in the password manager.", "Loaded into Studio → Voice (xAI)."], sealed: "Mira never sees what you type." });
});

test("Today's counts go phone by phone: the secret count only to an app that can show the card", async () => {
  const older = await ph.another("Older app");
  const seen = ph.event((ev) => ev.e === "today.changed" && ev.p.secrets === 2, ph.device);
  const olderSeen = ph.event((ev) => ev.e === "today.changed", older.device);
  const second = await askAsMira({ name: "Second made-up key", place: "os:voice.xai" });
  assert.equal((await seen).p.secrets, 2);
  const forOlder = await olderSeen;
  assert.ok(!("secrets" in forOlder.p), JSON.stringify(forOlder.p));
  const olderToday = await older.call("today.get", {});
  assert.ok(olderToday.ok && !olderToday.r.needs.some((n: any) => n.kind === "secret"));
  assert.equal((await ph.owner.post(`/os/api/secrets/asks/${second.id}/close`, {})).status, 200);
});

test("when the asking agent closes a card the phone receives a new count and drops only that card", async () => {
  const extra = await askAsMira({ name: "Practice maps key" });
  const seen = ph.event((ev) => ev.e === "today.changed" && ev.p.secrets === 1, ph.device);
  const closed = await fetch(`${ph.box.base}/os/api/agent/secrets/asks/${extra.id}/close`, {
    method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: "{}",
  });
  assert.equal(closed.status, 200);
  assert.equal((await seen).p.secrets, 1);
  const today = await ph.call("today.get", {});
  assert.ok(today.ok);
  assert.deepEqual(today.r.needs.filter((n: any) => n.kind === "secret").map((n: any) => n.id), [`secret:${id}`]);
});

test("secrets.give: a refusal in plain words; \"retry\" with the id when it couldn't confirm; then saved, and a repeat gets the recorded outcome", async () => {
  const no = await ph.call("secrets.give" as any, { id: `secret:${id}`, value: "two\nlines" });
  assert.equal(no.ok, false);
  assert.equal((no as any).error.say, "Studio → Voice (xAI) takes it on one line. Paste it without line breaks. Nothing was saved.");
  filerDoes("fail");
  const unsure = await ph.call("secrets.give" as any, { id: `secret:${id}`, value: MARKER });
  assert.ok(unsure.ok, JSON.stringify(unsure));
  assert.deepEqual((unsure as any).r, { state: "retry", id: `secret:${id}`,
    say: 'Couldn\'t confirm it was filed in the password manager. Look there for "Voice key for Studio". Nothing was loaded. Press Try again to finish it under the same name.' });
  const need = ((await ph.call("today.get", {})) as any).r.needs.find((n: any) => n.kind === "secret");
  assert.deepEqual([need.frozen, need.status], [true, (unsure as any).r.say]);
  filerDoes("ok");
  const r = await ph.call("secrets.give" as any, { id: (unsure as any).r.id, value: MARKER });
  assert.ok(r.ok, JSON.stringify(r));
  const say = 'Saved as "Voice key for Studio". Filed in the password manager. Loaded into Studio → Voice (xAI).';
  assert.deepEqual((r as any).r, { state: "saved", say, id: `secret:${id}` });
  const runs = hookRuns();
  assert.equal(opOf(runs.at(-1)), opOf(runs.at(-2)), "the retry went under the same op id");
  assert.match(readFileSync(join(ph.box.dir, "env"), "utf8"), new RegExp(`^XAI_API_KEY='${MARKER}'$`, "m"));
  const again = await ph.call("secrets.give" as any, { id: `secret:${id}`, value: MARKER });
  assert.deepEqual((again as any).r, { state: "saved", say, id: `secret:${id}` });
  assert.equal(hookRuns().length, runs.length, "nothing ran again");
});

test("secrets.give: a key set there since the card said so is \"replaces\" first; with warned it's saved", async () => {
  const c = (await askAsMira({ name: "Third made-up key", place: "os:voice.xai" })).id;
  const first = await ph.call("secrets.give" as any, { id: `secret:${c}`, value: "made-up-line-third" });
  assert.deepEqual((first as any).r, { state: "replaces", id: `secret:${c}`, say: "This replaces the xAI key this OS uses now. Nothing was saved yet. Press Replace key to overwrite it." });
  const second = await ph.call("secrets.give" as any, { id: `secret:${c}`, value: "made-up-line-third", warned: true });
  assert.equal((second as any).r.state, "saved");
});

test("secrets.give started on the phone: its token makes a repeat the same request", async () => {
  const body = { token: "made-up-phone-token-01", name: "Made up from the phone", value: "made-up-phone-file" };
  const r = await ph.call("secrets.give" as any, body);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((r as any).r.say, 'Saved as "Made up from the phone". Filed in the password manager.');
  const before = hookRuns().length;
  const again = await ph.call("secrets.give" as any, body);
  assert.deepEqual((again as any).r, (r as any).r);
  assert.equal(hookRuns().length, before);
});

test("secrets.give started in a phone talk: the note goes to that talk's chat (the phone's talk id is turned into the chat's)", async () => {
  filerDoes("fail"); // so the request stays waiting, and its card says which chat it belongs to
  try {
    assert.ok((await boot(["secret-card"])).ok);
    const r = await ph.call("secrets.give" as any, { token: "made-up-phone-token-04", name: "Made up in a talk", agent: "default", talk: "h:default:made-up-chat-0042", value: "made-up-talk" });
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal((r as any).r.state, "retry");
    const cards = (await ph.owner.get("/os/api/secrets/asks")).data;
    const card = cards.waiting.find((c: any) => c.name === "Made up in a talk");
    assert.ok(card, JSON.stringify(cards.waiting));
    assert.equal(card.talk, "made-up-chat-0042");
    // a talk that isn't this agent's chat (a room, another agent's) is no chat to send the note to
    const other = await ph.call("secrets.give" as any, { token: "made-up-phone-token-05", name: "Made up in a room", agent: "default", talk: "room:made-up-room", value: "made-up-room" });
    assert.equal((other as any).r.state, "retry");
    const again = (await ph.owner.get("/os/api/secrets/asks")).data;
    assert.equal(again.waiting.find((c: any) => c.name === "Made up in a room").talk, null);
  } finally { filerDoes("ok"); }
});

test("a phone that was removed can't hand one over", async () => {
  const other = await ph.another("Made up second phone");
  await other.call("boot", { protocol: 0, platform: "ios", app: "test", features: ["secret-card"] });
  await ph.owner.del(`/os/api/app-line/devices/${other.device}`);
  const r = await other.call("secrets.give" as any, { token: "made-up-phone-token-02", name: "Made up after removal", place: "os:voice.xai", value: "made-up-removed" });
  assert.equal(r.ok, false);
  assert.match((r as any).error.kind, /removed|not-paired/);
});

test("the value is nowhere but the env file: not the line's journals or files, not the OS's output", () => {
  const hits: string[] = [], pieces = Array.from({ length: MARKER.length - 11 }, (_, i) => MARKER.slice(i, i + 12));
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.isFile() && path !== join(ph.box.dir, "env") && !e.name.startsWith("env.bak-bwos-")) {
        const bytes = readFileSync(path);
        if (pieces.some((p) => bytes.toString("latin1").includes(p) || bytes.toString("utf16le").includes(p))) hits.push(path);
      }
    }
  };
  walk(ph.box.dir);
  assert.deepEqual(hits, []);
  assert.ok(!pieces.some((p) => ph.log().includes(p)));
});

test("with the owner sign-in off: no secret card on the phone, and secrets.give says to turn it on", async () => {
  const off = await phone({
    config: (cfg) => { cfg.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] }; },
    env: () => ({ BWOS_TOKEN: "" }),
  });
  try {
    await askAsMira({ name: "Made up while signed out", place: "os:voice.xai" }, off.box.base);
    const booted = await off.call("boot", { protocol: 0, platform: "ios", app: "test", features: ["secret-card"] });
    assert.ok(booted.ok);
    assert.ok(!(booted.r.has as string[]).includes("secretCard"));
    assert.ok(!("secrets" in (booted.r.today as any)));
    const today = await off.call("today.get", {});
    assert.ok(today.ok && !today.r.needs.some((n: any) => n.kind === "secret"));
    const give = await off.call("secrets.give" as any, { token: "made-up-phone-token-03", name: "Made up while signed out", value: "made-up" });
    assert.equal(give.ok, false);
    assert.deepEqual((give as any).error, { kind: "off", say: "Secrets can only be handed over with the owner sign-in on. Turn it on first." });
  } finally { await off.stop(); }
});

test("the phone's ordinary chat refuses a /secret line before anything is kept or sent (fix pass 2, A3)", async () => {
  const LINE = "QHLphone8d1f-made-up-chat-value";
  const files = (dir: string, out: string[] = []): string[] => {
    for (const name of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const p = join(dir, name.name);
      if (name.isDirectory()) files(p, out); else if (name.isFile()) out.push(p);
    }
    return out;
  };
  let n = 0;
  for (const text of [`/secret MADE_UP_KEY ${LINE}`, `/queue /secret MADE_UP_KEY ${LINE}`, `hello\n  /steer /SECRET made_up ${LINE}`]) {
    const r = await ph.call("talks.say" as any, { talk: "h:default:made-up-chat-0042", key: `secret-line-${++n}`, text });
    assert.equal(r.ok, false, text);
    assert.equal((r as any).error.say, SECRET_NOT_CHAT);
    assert.equal((r as any).error.kind, "failed");
    // the same key again is refused the same way: nothing was kept to find
    const again = await ph.call("talks.say" as any, { talk: "h:default:made-up-chat-0042", key: `secret-line-${n}`, text });
    assert.equal((again as any).error.say, SECRET_NOT_CHAT);
  }
  // pasted words that come as an upload are read, refused, and the upload is let go
  const words = Buffer.from(`a long paste\n/now /secret MADE_UP_KEY ${LINE}\n`);
  const transfer = (await ph.call("upload.begin" as any, { for: "text", size: words.length, name: "pasted.txt", mime: "text/plain" }) as any).r.transfer;
  assert.equal((await ph.frame({ chunk: { transfer, seq: 0, data: words.toString("base64") } })).next, 1);
  assert.equal((await ph.frame({ finish: transfer })).done, true);
  const pasted = await ph.call("talks.say" as any, { talk: "h:default:made-up-chat-0042", key: "secret-line-pasted", text: "", textTransfer: transfer });
  assert.equal((pasted as any).error.say, SECRET_NOT_CHAT);
  for (const f of files(ph.box.dir)) assert.ok(!readFileSync(f).includes(LINE), `${f.slice(ph.box.dir.length)} never holds it`);
  assert.ok(!ph.log().includes(LINE), "the OS's output never holds it");
});
