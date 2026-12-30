// Messages' storage (server/messages.ts, docs/MESSAGES.md "Files"): a change that writes several files survives a
// crash in the middle (a journal written first, finished on the next start); switching Messages off stops what's held
// and lets locked notes run out on time all the same; a door body is measured by its own bytes and read as strict UTF-8.
// Two throwaway OSes and a stand-in. All names are made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import * as mc from "../server/messages-crypto.ts";
import { start, stop } from "./helpers.ts";
import {
  call, holding, item, linkedTo, linksFile, outFile, person, side, sleep, standIn, thread, until, type Side, yesTo
} from "./messages-kit.ts";

let robin: Side, sam: Side, link = "";
before(async () => {
  [robin, sam] = await Promise.all([side("Robin"), side("Sam")]);
  const inv = await robin.api.post("/os/api/messages/invites", { url: robin.box.base });
  link = (await sam.api.post("/os/api/messages/join", { code: inv.data.code, local: yesTo(inv.data.code) })).data.person.id;
  await robin.api.post(`/os/api/messages/people/${link}/accept`);
  await until(() => person(sam, link), (p) => p?.state === "active", "linked");
});
after(async () => { await Promise.all([robin?.srv && stop(robin.srv), sam?.srv && stop(sam.srv)]); });

test("C1: a save cut off half way is finished on the next start, never left half done", async () => {
  // Sam's OS stops dead after the first file of the next save that writes several (its queue, its thread, its links)
  await stop(sam.srv);
  sam.srv = await start(sam.box, { ...sam.env, BWOS_MESSAGES_CRASH_AFTER: "1" });
  await sleep(1500);
  const r = await sam.api.post(`/os/api/messages/people/${link}/text`, { text: "Sent as the lights went out." }).catch(() => null);
  assert.ok(!r || r.status !== 200, "(the OS stopped before it answered)");
  await until(() => sam.srv.exitCode !== null || sam.srv.signalCode !== null, (x) => x, "Sam's OS to stop");
  assert.ok(existsSync(join(sam.data, "messages", "journal.json")), "the journal was written first");
  sam.srv = await start(sam.box, sam.env);
  const t = await until(() => thread(sam, link), (x) => x?.items?.some((i: any) => i.text === "Sent as the lights went out."), "the next start to finish the save");
  const mine = t.items.find((i: any) => i.text === "Sent as the lights went out.");
  assert.ok(!existsSync(join(sam.data, "messages", "journal.json")), "and the journal is gone");
  const n = linksFile(sam).links.find((l: any) => l.id === link).n;
  assert.ok(n >= 1, "the link's count moved with it");
  await until(() => thread(robin, link), (x) => x.items.some((i: any) => i.id === mine.id), "Robin to get it");
  await until(() => item(sam, link, mine.id), (i) => i?.out?.state === "delivered", "delivered");
});

test("round 2 G4: finishing a cut-off save never writes over a file that's there but can't be read", async () => {
  const first = await sam.api.post(`/os/api/messages/people/${link}/text`, { text: "The thread is there." });
  assert.equal(first.status, 200);
  await until(() => item(sam, link, first.data.item.id), (i) => i?.out?.state === "delivered", "(delivered, so nothing waits to be saved)");
  await sleep(1000);
  await stop(sam.srv);
  sam.srv = await start(sam.box, { ...sam.env, BWOS_MESSAGES_CRASH_AFTER: "1" });
  await sleep(1500);
  await sam.api.post(`/os/api/messages/people/${link}/text`, { text: "Cut off, then found." }).catch(() => null);
  await until(() => sam.srv.exitCode !== null || sam.srv.signalCode !== null, (x) => x, "Sam's OS to stop");
  const dir = join(sam.data, "messages"), journal = join(dir, "journal.json");
  assert.ok(existsSync(journal), "(the journal was written first)");
  // a file the cut-off save still has to write can't be read when the OS starts again
  const threadFile = join(dir, `thread-${link}.json`), was = readFileSync(threadFile);
  chmodSync(threadFile, 0o000);
  try {
    sam.srv = await start(sam.box, sam.env);
    assert.equal((await sam.api.get(`/os/api/messages/people/${link}`)).status, 503, "Messages says it can't be read");
    assert.equal(statSync(threadFile).mode & 0o777, 0, "the file is left as it is");
    chmodSync(threadFile, 0o600);
    assert.deepEqual(readFileSync(threadFile), was, "never written over");
    assert.ok(existsSync(journal), "and the journal is kept to finish the save later");
  } finally { chmodSync(threadFile, 0o600); }
  // readable again: the next start finishes it
  await stop(sam.srv);
  sam.srv = await start(sam.box, sam.env);
  await until(() => thread(sam, link), (x) => x?.items?.some((i: any) => i.text === "Cut off, then found."), "the next start to finish the save");
  assert.ok(!existsSync(journal));
});

test("C1: a save never writes over a file that's there but can't be read, nor writes any of the others", async () => {
  const name = join(sam.data, "messages", `out-${link}.json`);
  const before = existsSync(name) ? readFileSync(name) : null;
  const { chmodSync } = await import("node:fs");
  const threadFile = join(sam.data, "messages", `thread-${link}.json`);
  const was = readFileSync(threadFile);
  chmodSync(threadFile, 0o000);
  try {
    await stop(sam.srv);
    sam.srv = await start(sam.box, sam.env);
    const r = await sam.api.post(`/os/api/messages/people/${link}/text`, { text: "Won't fit." });
    assert.equal(r.status, 503);
    assert.deepEqual(existsSync(name) ? readFileSync(name) : null, before, "the queue wasn't touched either");
  } finally { chmodSync(threadFile, 0o600); }
  assert.deepEqual(readFileSync(threadFile), was);
  await stop(sam.srv);
  sam.srv = await start(sam.box, sam.env);
});

test("C3: a door body is measured by its own bytes, and a sealed body must be strict UTF-8", async () => {
  const kit = standIn("Kit");
  const { link: kl, pin, hostBox } = await linkedTo(robin, kit);
  const as = { sign: kit.sign, link: kl };
  let n = 0;
  const sealRaw = (body: Buffer) => mc.seal({ id: JSON.parse(body.toString("latin1")).id, link: kl, body, sign: kit.sign, to: hostBox });
  const bodyOf = (text: string) => ({ v: 1, id: mc.newId(), link: kl, from: kit.fp, to: mc.fp(pin), n: ++n, at: Date.now(), kind: "text", text });
  // a message whose signed body isn't valid UTF-8 (one 0xff byte in its text) is refused, not "repaired"
  const b = bodyOf("bad byte here");
  const bytes = Buffer.from(JSON.stringify(b), "utf8");
  bytes[bytes.indexOf(Buffer.from("bad")) + 3] = 0xff;
  const env = sealRaw(bytes);
  const r = await call(robin.box.base, "/send", as, { envs: [env] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.results[0].ok, false);
  assert.equal((await thread(robin, kl)).items.length, 0, "and nothing is shown");
  // an envelope that's small as written canonically, padded out with escapes on the wire, is refused by its real size
  const good = sealRaw(Buffer.from(JSON.stringify(bodyOf("fine " + "x".repeat(2000))), "utf8"));
  const padded = JSON.stringify({ envs: [good] }).replace(good.ct, good.ct.replace(/./g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")));
  assert.ok(padded.length > JSON.stringify({ envs: [good] }).length + 1024, "(the padding is there)");
  const p = await call(robin.box.base, "/send", as, null, { raw: padded });
  assert.equal(p.status, 400, JSON.stringify(p.data));
  // the same envelope as written plainly goes
  assert.equal((await call(robin.box.base, "/send", as, { envs: [good] })).data.results[0].ok, true);
  // and a door body that isn't valid UTF-8 at all is refused
  const junk = Buffer.concat([Buffer.from('{"envs":[], "x":"'), Buffer.from([0xc3, 0x28]), Buffer.from('"}')]);
  assert.equal((await call(robin.box.base, "/send", as, null, { raw: junk })).status, 400);
});

test("C2: switching Messages off answers a held request with nothing, and locked notes still run out on time", async () => {
  // a held request on Robin's door, then the switch: it answers at once, with a plain 404
  const kit = standIn("Lee");
  const { link: kl } = await linkedTo(robin, kit);
  const { q } = (await call(robin.box.base, "/inbox", { sign: kit.sign, link: kl }, { after: 0, wait: 0 })).data;
  const t0 = Date.now();
  const held = call(robin.box.base, "/inbox", { sign: kit.sign, link: kl }, { q, after: 0, wait: 20 });
  await sleep(400);
  assert.equal((await robin.api.put("/os/api/features", { messages: false })).status, 200);
  const r = await held;
  assert.equal(r.status, 404, JSON.stringify(r.data));
  assert.ok(Date.now() - t0 < 5000, "at once");
  assert.ok(!JSON.stringify(r.data).includes("items"), "with nothing in it");
  assert.equal((await robin.api.put("/os/api/features", { messages: true })).status, 200);

  // a locked note waiting on Sam's OS; Sam switches Messages off; two hours on, it's wiped anyway
  const secret = "late-" + randomBytes(9).toString("hex");
  await robin.api.post(`/os/api/messages/people/${link}/check`, { match: true });
  const msg = (await robin.api.post(`/os/api/messages/people/${link}/locked`, { label: "Alarm", secret, expires: "1h" })).data.item.id;
  await until(() => item(sam, link, msg), (i) => !!i, "Sam to get it");
  assert.equal(holding(sam.data, secret).length, 1);
  assert.equal((await sam.api.put("/os/api/features", { messages: false })).status, 200);
  await stop(sam.srv);
  sam.srv = await start(sam.box, { ...sam.env, NODE_OPTIONS: `--import=${resolve(import.meta.dirname, "clock-on.ts")}`, BWOS_TEST_CLOCK_SHIFT: String(2 * 3600_000) });
  await until(() => holding(sam.data, secret), (x) => x.length === 0, "the sweep to wipe it while Messages is off");
  await stop(sam.srv);
  sam.srv = await start(sam.box, sam.env);
  assert.equal((await sam.api.put("/os/api/features", { messages: true })).status, 200);
  assert.equal((await item(sam, link, msg)).locked.state, "expired");
  assert.ok(outFile(sam, link) !== undefined);
});

test("round 2 C1: a locked note's save cut off before its rename leaves nothing of the value once the note has run out", async () => {
  const dir = join(sam.data, "messages"), secret = "cut-" + randomBytes(9).toString("hex");
  await robin.api.post(`/os/api/messages/people/${link}/check`, { match: true });
  // Sam's OS stops dead with the note's file written beside its name, right before the rename
  await stop(sam.srv);
  sam.srv = await start(sam.box, { ...sam.env, BWOS_MESSAGES_CRASH_AT: "locked-rename" });
  await sleep(1500);
  await robin.api.post(`/os/api/messages/people/${link}/locked`, { label: "Shed", secret, expires: "1h" });
  await until(() => sam.srv.exitCode !== null || sam.srv.signalCode !== null, (x) => x, "Sam's OS to stop as it saves the note");
  const left = readdirSync(dir).filter((n) => n.startsWith(".tmp-"));
  assert.ok(left.some((n) => readFileSync(join(dir, n)).includes(secret)), "(the cut-off save left the value in a temporary file)");
  // started again at once (that file is seconds old), two hours on: the note has run out
  sam.srv = await start(sam.box, { ...sam.env, NODE_OPTIONS: `--import=${resolve(import.meta.dirname, "clock-on.ts")}`, BWOS_TEST_CLOCK_SHIFT: String(2 * 3600_000) });
  await until(() => person(sam, link), (p) => !!p, "Sam's OS to be back");
  await until(() => holding(sam.data, secret), (x) => x.length === 0, "no file anywhere in Sam's data to hold the value", 30_000);
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith(".tmp-")), [], "and no temporary file is left");
  await stop(sam.srv);
  sam.srv = await start(sam.box, sam.env);
});

test("round 2 C7: a box key's private half never outlives its 37 days, however late the sweep that replaces it", async () => {
  const ola = await side("Ola");
  const ident = () => JSON.parse(readFileSync(join(ola.data, "messages", "identity.json"), "utf8"));
  try {
    assert.equal((await ola.api.post("/os/api/messages/invites", { url: ola.box.base })).status, 200); // (its keys are made with its first invite)
    const first = ident().boxes[0];
    // off for 40 days: the first sweep after that replaces a key that's past its whole life (7 days live, 30 kept)
    await stop(ola.srv);
    ola.srv = await start(ola.box, { ...ola.env, NODE_OPTIONS: `--import=${resolve(import.meta.dirname, "clock-on.ts")}`, BWOS_TEST_CLOCK_SHIFT: String(40 * 86_400_000) });
    const now = await until(ident, (i) => i.boxes.some((b: any) => b.id !== first.id), "a new box key");
    assert.ok(!now.boxes.some((b: any) => b.id === first.id), "the old private half is gone, not kept another 30 days");
  } finally { await stop(ola.srv); }
});
