// Asking someone for a key or password (server/messages.ts, docs/MESSAGES.md "Asking for a key or password"): the ask
// goes, they send it in a locked note that names the ask, and both sides show it answered. The value is never in the
// chat, a notice or a file it shouldn't be in; an older OS sees an ordinary ask; a note can only answer an ask that was
// really made, on that link. Then Save to password manager from the note itself, with a fake hook. Two throwaway OSes
// and a stand-in one. Every value is made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { start, stop } from "./helpers.ts";
import { CALLER, FAMILY, VIEWER, call, holding, item, linkedTo, notes, person, sealFrom, side, standIn, thread, until, type Side, yesTo } from "./messages-kit.ts";
import * as mc from "../server/messages-crypto.ts";
import { SECRET_CHOICES } from "../src/lib/messages.ts";

let robin: Side, sam: Side, link = "", hookDir = "";
const P = () => `/os/api/messages/people/${link}`;
const LINUX = process.platform === "linux"; // (the hook runs only where the checked file can be run exactly)
const mode = (m: string) => writeFileSync(join(hookDir, "mode"), m);
const runs = () => existsSync(join(hookDir, "runs")) ? readFileSync(join(hookDir, "runs"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
before(async () => {
  const art = join(resolve(import.meta.dirname, ".."), ".artifacts");
  mkdirSync(art, { recursive: true });
  hookDir = mkdtempSync(join(art, "note-filer-"));
  const filer = join(hookDir, "filer.mjs");
  writeFileSync(filer, `#!${process.execPath}
import fs from "node:fs";
const dir = ${JSON.stringify(hookDir)}, argv = process.argv.slice(2);
let stdin = "";
process.stdin.setEncoding("utf8").on("data", (c) => (stdin += c)).on("end", async () => {
  fs.appendFileSync(dir + "/runs", JSON.stringify({ argv, stdin }) + "\\n");
  const mode = fs.readFileSync(dir + "/mode", "utf8");
  if (mode === "slow") await new Promise((r) => setTimeout(r, 500));
  if (mode === "refuse") process.exit(4);
  if (mode === "unsure") process.exit(1);
  if (mode === "taken" && !argv.includes("--replace")) { process.stdout.write("mark-made-up\\n"); process.exit(3); }
  process.stdout.write("saved\\n");
});
`, { mode: 0o700 });
  mode("ok");
  [robin, sam] = await Promise.all([side("Robin", {}, (c) => { c.secrets = { filer }; }), side("Sam")]);
  const inv = await robin.api.post("/os/api/messages/invites", { url: robin.box.base });
  link = (await sam.api.post("/os/api/messages/join", { code: inv.data.code, local: yesTo(inv.data.code) })).data.person.id;
  await robin.api.post(`${P()}/accept`);
  await until(() => person(sam, link), (p) => p?.state === "active", "linked");
  await Promise.all([robin, sam].map((s) => s.api.post(`${P()}/check`, { match: true })));
});
after(async () => {
  await Promise.all([robin?.srv && stop(robin.srv), sam?.srv && stop(sam.srv)]);
  if (hookDir) rmSync(hookDir, { recursive: true, force: true });
});
/** Robin asks Sam; answers with the ask's id once Sam has it. */
async function asked(title = "Square API key", detail = "") {
  const r = await robin.api.post(`${P()}/ask`, { want: "secret", title, ...(detail && { detail }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await until(() => item(sam, link, r.data.item.id), (i) => !!i, "Sam to get the ask");
  return r.data.item.id as string;
}
async function given(ask: string | undefined, fields: Record<string, unknown> = {}) {
  const r = await sam.api.post(`${P()}/locked`, { label: "Square API key", secret: "made-up-value", ...(ask && { for: ask }), ...fields });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await until(() => item(robin, link, r.data.item.id), (i) => !!i, "Robin to get the note");
  return r.data.item.id as string;
}

test("asked, given in a locked note, and answered on both sides, with the value nowhere but the note", async () => {
  const secret = "ZQX-made-up-square-value-81", ask = await asked("Square API key", "For your website's checkout.");
  assert.deepEqual([(await thread(robin, link)).keys, (await thread(sam, link)).keys], [{ filer: true }, { filer: false }], "each phone app is told what its OS can do");
  const got = await item(sam, link, ask);
  assert.equal(got.ask.want, "secret");
  assert.deepEqual(got.ask.choices, SECRET_CHOICES);
  assert.ok((await notes(sam)).some((n) => n.title === "Robin is asking for a key or password"), JSON.stringify(await notes(sam)));
  const note = await given(ask, { secret, username: "shop" });
  const mine = await item(robin, link, note);
  assert.equal(mine.locked.for, ask);
  assert.equal((await item(robin, link, ask)).ask.answer.choice, SECRET_CHOICES[0]);
  assert.equal((await item(sam, link, ask)).ask.answer.choice, SECRET_CHOICES[0]);
  assert.ok((await notes(robin)).some((n) => n.title === "Sam sent what you asked for"));
  assert.ok(!JSON.stringify([await thread(robin, link), await thread(sam, link), await notes(robin)]).includes(secret), "no thread or notice holds it");
  assert.deepEqual(holding(sam.data, secret), [], "the giver's OS keeps it nowhere");
  const where = holding(robin.data, secret);
  assert.ok(where.length >= 1 && where.every((f) => /messages\/(locked-|journal)/.test(f)), `only the locked note's own file: ${where}`);
  const twice = await sam.api.post(`${P()}/locked`, { label: "Again", secret: "x", for: ask });
  assert.equal(twice.status, 409, "answered once");
  const open = await robin.api.post(`${P()}/locked/${note}/open`);
  assert.equal(open.data.value.secret, secret);
});

test("not now is an answer; 'a locked note' isn't one without the note; a key in the line is stopped", async () => {
  const ask = await asked("Domain login");
  const say = (body: object) => sam.api.post(`${P()}/asks/${ask}/answer`, body);
  assert.equal((await say({ choice: SECRET_CHOICES[0] })).status, 400);
  const leak = await say({ choice: SECRET_CHOICES[1], line: "use ghp_" + "aB3dE6gH9".repeat(4) });
  assert.equal(leak.status, 400);
  assert.match(leak.data.error, /looks like it holds a key/);
  assert.equal((await item(sam, link, ask)).ask.answer, null, "still open");
  assert.equal((await say({ choice: SECRET_CHOICES[1], line: "Call me first." })).status, 200);
  const back = await until(() => item(robin, link, ask), (i) => !!i?.ask.answer, "Robin to hear it");
  assert.equal(back.ask.answer.choice, SECRET_CHOICES[1]);
  assert.equal((await sam.api.post(`${P()}/locked`, { label: "x", secret: "x", for: ask })).status, 409);
});

test("a note answers only a request that was made to its sender: not an ordinary ask, their own, or a made-up one", async () => {
  const plain = (await robin.api.post(`${P()}/ask`, { title: "OK to order?" })).data.item.id;
  await until(() => item(sam, link, plain), (i) => !!i, "the ordinary ask");
  const own = (await sam.api.post(`${P()}/ask`, { want: "secret", title: "Your Wi-Fi" })).data.item.id;
  for (const [id, status] of [[plain, 404], [own, 404], ["made-up-id-0000000000", 404], ["../x", 404], [7, 404]] as const) {
    const r = await sam.api.post(`${P()}/locked`, { label: "x", secret: "x", for: id });
    assert.equal(r.status, status, `${id}: ${JSON.stringify(r.data)}`);
  }
  assert.equal((await item(sam, link, plain)).ask.answer, null);
  assert.equal((await robin.api.post(`${P()}/ask`, { want: "money", title: "x" })).status, 400);
  assert.equal((await robin.api.post(`${P()}/ask`, { want: "secret", title: "x", choices: ["Yes", "No"] })).data.item.ask.choices[0], SECRET_CHOICES[0], "its choices are its own");
});

test("over the wire: a bad `for` is let go and the note stands; `want` needs its own two choices", async () => {
  const kit = standIn("Kit"), { link: kl, pin, hostBox } = await linkedTo(robin, kit), path = `/os/api/messages/people/${kl}`;
  let n = 0;
  const sent = async (fields: Record<string, unknown>) => {
    const env = sealFrom(kit, { link: kl, toFp: mc.fp(pin), toBox: hostBox, n: ++n, fields });
    const r = await call(robin.box.base, "/send", { sign: kit.sign, link: kl }, { box: kit.boxKey, envs: [env] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return until(async () => ((await robin.api.get(path)).data.items as any[]).find((i) => i.id === env.id), (i) => !!i, `the ${fields.kind}`);
  };
  const locked = (f: unknown) => ({ kind: "locked", label: "A code", secret: "0000-made-up", opens: 1, expiresAt: Date.now() + 3_600_000, for: f });
  const other = await asked("On another link"), plain = (await robin.api.post(`${path}/ask`, { title: "OK?" })).data.item.id;
  for (const f of [other, plain, "made-up-id-0000000000", 7, { a: 1 }, "../../x"]) {
    const it = await sent(locked(f));
    assert.equal(it.locked.for, undefined, `for ${JSON.stringify(f)}`);
    assert.equal(it.locked.state, "sealed");
  }
  assert.equal((await item(robin, link, other)).ask.answer, null, "another person's request isn't answered by Kit");
  assert.equal((await sent({ kind: "ask", title: "x", choices: ["Yes", "No"], want: "secret" })).ask.want, undefined);
  assert.equal((await sent({ kind: "ask", title: "x", choices: [...SECRET_CHOICES], want: "other" })).ask.want, undefined);
  assert.equal((await sent({ kind: "ask", title: "x", choices: [...SECRET_CHOICES], want: "secret" })).ask.want, "secret");
  // an older OS answers with the button it was shown: said, and the note may still come after
  const real = (await robin.api.post(`${path}/ask`, { want: "secret", title: "Old OS" })).data.item.id;
  await sent({ kind: "answer", ask: real, choice: SECRET_CHOICES[0] });
  assert.equal(((await robin.api.get(path)).data.items as any[]).find((i) => i.id === real).ask.answer.choice, SECRET_CHOICES[0]);
  const first = await sent(locked(real));
  assert.equal(first.locked.for, real);
  // that's the answer: another note naming the same request changes nothing, and is only a note
  const ask = async (id: string) => ((await robin.api.get(path)).data.items as any[]).find((i) => i.id === id).ask;
  const was = await ask(real);
  assert.equal((await sent(locked(real))).locked.for, undefined);
  assert.deepEqual(await ask(real), was);
  // "Not now" stays "Not now"
  const no = (await robin.api.post(`${path}/ask`, { want: "secret", title: "Declined" })).data.item.id;
  await sent({ kind: "answer", ask: no, choice: SECRET_CHOICES[1] });
  const heard = (await notes(robin)).filter((x) => x.title === "Kit sent what you asked for").length;
  assert.equal((await sent(locked(no))).locked.for, undefined);
  assert.equal((await ask(no)).answer.choice, SECRET_CHOICES[1]);
  // a note that ran out on its way leaves the request open for a real one
  const open = (await robin.api.post(`${path}/ask`, { want: "secret", title: "Late" })).data.item.id;
  const late = await sent({ ...locked(open), at: Date.now() - 7_200_000, expiresAt: Date.now() - 3_600_000 });
  assert.deepEqual([late.locked.state, late.locked.for, (await ask(open)).answer], ["expired", undefined, null]);
  assert.equal((await notes(robin)).filter((x) => x.title === "Kit sent what you asked for").length, heard, "none of them says an answer came");
  assert.equal((await sent(locked(open))).locked.for, open);
});

test("Save to password manager: refused plainly when it can't, and no open is used", async () => {
  const note = await given(undefined, { secret: "two\nlines", opens: 3 });
  const save = (body: object, id = note) => robin.api.post(`${P()}/locked/${id}/file`, body);
  assert.equal((await save({ name: "Two lines" })).status, 400, "one line only");
  assert.equal((await save({ name: "x" })).status, 400, "a name of 3 letters or more");
  assert.equal((await save({ name: "Made up" }, "made-up-id-0000000000")).status, 404);
  assert.equal((await item(robin, link, note)).locked.opensLeft, 3);
  // Sam's OS has no password manager
  const back = (await robin.api.post(`${P()}/locked`, { label: "x", secret: "x" })).data.item.id;
  await until(() => item(sam, link, back), (i) => !!i, "Sam to get it");
  assert.equal((await sam.api.post(`${P()}/locked/${back}/file`, { name: "Made up" })).status, 409);
  assert.equal((await item(sam, link, back)).locked.opensLeft, 1);
  // no sign-in but the owner's saves one
  for (const who of [FAMILY, VIEWER, CALLER, "nobody"]) {
    const r = await fetch(`${robin.box.base}${P()}/locked/${note}/file`, { method: "POST", headers: { "content-type": "application/json", cookie: `bwos=${who}` }, body: JSON.stringify({ name: "Made up" }) });
    assert.ok(r.status === 401 || r.status === 403, `${who.slice(0, 6)}: ${r.status}`);
  }
});

test("Save to password manager: filed once, the rest handed back, a taken name replaced only on the owner's word", { skip: LINUX ? undefined : "the hook runs on Linux only" }, async () => {
  const secret = "QJW-made-up-filed-value-22";
  const note = await given(await asked(), { secret, username: "shop", url: "https://shop.example", note: "Owner login", opens: 3 });
  const save = (body: object, id = note) => robin.api.post(`${P()}/locked/${id}/file`, body);
  mode("refuse");
  const no = await save({ name: "Shop Square key" });
  assert.notEqual(no.status, 200);
  assert.equal((await item(robin, link, note)).locked.opensLeft, 3, "no open used by a save that didn't happen");
  mode("slow");
  const before = runs().length;
  const both = await Promise.all([save({ name: "Shop Square key" }), save({ name: "Shop Square key" })]);
  const ok = both.find((r) => r.status === 200)!;
  assert.ok(ok, JSON.stringify(both.map((r) => r.data)));
  assert.deepEqual(ok.data.rest, { username: "shop", url: "https://shop.example/", note: "Owner login" });
  assert.ok(!JSON.stringify(both.map((r) => r.data)).includes(secret), "the value never comes back");
  assert.equal(runs().length, before + 1, "two presses, one save");
  assert.match(both.find((r) => r.status !== 200)!.data.error, /being saved/, "the second is told so");
  assert.equal(runs().at(-1).stdin, secret, "exactly as typed, on its stdin");
  assert.ok(!JSON.stringify(runs().map((r) => r.argv)).includes(secret), "never on a command line");
  const it = await item(robin, link, note);
  assert.equal(it.locked.filed.name, "Shop Square key");
  assert.equal(it.locked.opensLeft, 2, "one open");
  assert.equal((await save({ name: "Shop Square key" })).status, 409, "saved already");
  mode("taken");
  const n2 = await given(undefined, { secret: "second-made-up" });
  const taken = await save({ name: "Shop Square key" }, n2);
  assert.equal(taken.status, 409);
  assert.equal(taken.data.taken, true, JSON.stringify(taken.data));
  assert.equal((await item(robin, link, n2)).locked.opensLeft, 1);
  assert.equal((await save({ name: "Shop Square key", replace: true }, n2)).status, 200);
  assert.equal((await item(robin, link, n2)).locked.state, "cleared");
  mode("ok");
});

test("while a save is going nothing else opens the note, and one the OS didn't live to finish is settled on its next start", { skip: LINUX ? undefined : "the hook runs on Linux only" }, async () => {
  const save = (id: string, body: object) => robin.api.post(`${P()}/locked/${id}/file`, body);
  const claims = () => { try { return JSON.parse(readFileSync(join(robin.data, "messages", `locked-${link}.json`), "utf8")).filing ?? {}; } catch { return {}; } };
  mode("slow");
  const note = await given(undefined, { secret: "last-copy-made-up" });
  const going = save(note, { name: "Last copy" });
  await until(async () => claims()[note], (x) => !!x, "the save to be claimed");
  const open = await robin.api.post(`${P()}/locked/${note}/open`);
  assert.equal(open.status, 409, "the one open isn't given out twice");
  assert.equal((await going).status, 200);
  assert.equal((await robin.api.post(`${P()}/locked/${note}/open`)).status, 410);
  assert.deepEqual(claims(), {});
  // the OS stops after the password manager has it and before the note is marked: finished on the next start, one open
  const cut = async (at: string, n: string) => {
    await stop(robin.srv);
    robin.srv = await start(robin.box, { ...robin.env, BWOS_MESSAGES_CRASH_AT: at });
    const r = await save(n, { name: `Cut ${at}` }).catch(() => null);
    assert.ok(!r || r.status !== 200, "(the OS stopped first)");
    await until(() => robin.srv.exitCode !== null || robin.srv.signalCode !== null, (x) => x, "Robin's OS to stop");
    robin.srv = await start(robin.box, robin.env);
  };
  mode("ok");
  const done = await given(undefined, { secret: "cut-made-up-1", opens: 3 });
  await cut("filed", done);
  const after = await until(() => item(robin, link, done), (i) => !!i?.locked.filed, "the save to be recorded");
  assert.deepEqual([after.locked.filed.name, after.locked.opensLeft], ["Cut filed", 2]);
  // the password manager can't say whether it has it: the note stays, and no card lets another value finish its save
  mode("unsure");
  const maybe = await given(undefined, { secret: "unsure-made-up", opens: 3 });
  assert.equal((await save(maybe, { name: "Not sure" })).status, 502);
  const cards = await robin.api.get("/os/api/secrets/asks");
  assert.equal(cards.status, 200, JSON.stringify(cards.data));
  assert.ok(!JSON.stringify(cards.data).includes("Not sure"), "not a card");
  const db1 = new DatabaseSync(join(robin.data, "secret-asks.sqlite"));
  const row = db1.prepare("select id from secret_asks where name = 'Not sure'").get() as { id: string };
  db1.close();
  assert.equal((await robin.api.post(`/os/api/secrets/asks/${row.id}/give`, { value: "another" })).status, 404);
  assert.equal((await robin.api.post(`/os/api/secrets/asks/${row.id}/close`)).status, 404);
  assert.equal((await item(robin, link, maybe)).locked.opensLeft, 3);
  mode("ok");
  assert.equal((await save(maybe, { name: "Not sure" })).status, 200, "Save again settles it");
  // stopped before the password manager was asked: let go, nothing used, and it can be saved again
  const not = await given(undefined, { secret: "cut-made-up-2", opens: 3 });
  await cut("filing", not);
  await until(async () => claims(), (x) => !x[not], "the claim to be let go");
  assert.equal((await item(robin, link, not)).locked.opensLeft, 3);
  assert.equal((await save(not, { name: "Second go" })).status, 200);
  // a save refused over a day ago isn't in the way of a note that's still good
  mode("refuse");
  const old = await given(undefined, { secret: "week-made-up", opens: 3, expires: "7d" });
  assert.notEqual((await save(old, { name: "Refused" })).status, 200);
  const db = new DatabaseSync(join(robin.data, "secret-asks.sqlite"));
  assert.equal(db.prepare("update secret_asks set created_at = ? where name = 'Refused'").run(new Date(Date.now() - 2 * 86_400_000).toISOString()).changes, 1);
  db.close();
  mode("ok");
  assert.equal((await save(old, { name: "Saved later" })).status, 200);
});
