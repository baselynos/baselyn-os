// Locked notes and the Vault (server/messages.ts, docs/MESSAGES.md "Locked notes"): a secret and a user name arrive
// exactly as typed (spaces at either end, a line break, nothing cleaned), a value the Vault can't hold is refused in
// plain words, and Save to Vault is safe to press again: a save that went through isn't made twice, one the Vault
// refused uses no open, and one cut off by a stop is finished by the OS. Two throwaway OSes. Every value is made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { start, stop } from "./helpers.ts";
import { holding, item, person, side, until, type Side, yesTo } from "./messages-kit.ts";

let robin: Side, sam: Side, link = "";
const envFile = () => join(sam.box.dir, "home", ".hermes", ".env");
const envLine = (name: string) => (existsSync(envFile()) ? readFileSync(envFile(), "utf8") : "").split("\n").filter((l) => l.startsWith(`${name}=`));
before(async () => {
  [robin, sam] = await Promise.all([side("Robin"), side("Sam")]);
  const inv = await robin.api.post("/os/api/messages/invites", { url: robin.box.base });
  link = (await sam.api.post("/os/api/messages/join", { code: inv.data.code, local: yesTo(inv.data.code) })).data.person.id;
  await robin.api.post(`/os/api/messages/people/${link}/accept`);
  await until(() => person(sam, link), (p) => p?.state === "active", "linked");
  await robin.api.post(`/os/api/messages/people/${link}/check`, { match: true });
});
after(async () => { await Promise.all([robin?.srv && stop(robin.srv), sam?.srv && stop(sam.srv)]); });

const send = async (fields: Record<string, unknown>) => {
  const r = await robin.api.post(`/os/api/messages/people/${link}/locked`, { label: "Test", ...fields });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const msg = r.data.item.id as string;
  await until(() => item(sam, link, msg), (i) => !!i, "Sam to get it");
  return msg;
};

test("D1: a secret and a user name arrive exactly as typed: spaces at either end and a line break kept", async () => {
  const secret = "  two  spaces\nline two\t ends ", username = " the user ";
  const msg = await send({ secret, username, opens: 3 });
  const open = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/open`);
  assert.equal(open.status, 200, JSON.stringify(open.data));
  assert.equal(open.data.value.secret, secret);
  assert.equal(open.data.value.username, username);
  // a value the Vault can't hold (a line break) is refused there in plain words, and uses no open
  const v = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/vault`, { profile: "default", name: "MULTI_LINE" });
  assert.equal(v.status, 400);
  assert.match(v.data.error, /one line/);
  assert.equal((await item(sam, link, msg)).locked.opensLeft, 2);
  // what can't be carried exactly is refused when it's sent, never changed to fit
  for (const [what, fields] of [["a NUL", { secret: "a\u0000b" }], ["half a character", { secret: "a\ud800b" }], ["a user name over two lines", { secret: "x", username: "one\ntwo" }]] as const) {
    const r = await robin.api.post(`/os/api/messages/people/${link}/locked`, { label: "Bad", ...fields });
    assert.equal(r.status, 400, `${what}: ${JSON.stringify(r.data)}`);
  }
  // and to the Vault, exactly: spaces at either end survive
  const spaced = " tok en ";
  const m2 = await send({ secret: spaced });
  const saved = await sam.api.post(`/os/api/messages/people/${link}/locked/${m2}/vault`, { profile: "default", name: "SPACED_TOKEN" });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.deepEqual(envLine("SPACED_TOKEN"), [`SPACED_TOKEN='${spaced}'`]);
});

test("D2: Save to Vault pressed again doesn't save twice or use another open; a refused save uses none", async () => {
  const secret = "tok-" + "9".repeat(20);
  const msg = await send({ secret, opens: 3 });
  const save = () => sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/vault`, { profile: "default", name: "SHOP_KEY" });
  const a = await save();
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.equal(a.data.opensLeft, 2);
  const b = await save();
  assert.equal(b.status, 200, JSON.stringify(b.data));
  assert.equal(b.data.opensLeft, 2, "the same save again: nothing more used");
  assert.deepEqual(envLine("SHOP_KEY"), [`SHOP_KEY=${secret}`]);
  assert.deepEqual((await item(sam, link, msg)).locked.saved.map((s: any) => [s.profile, s.name]), [["default", "SHOP_KEY"]]);
  // the Vault refuses (its file can't be written): the error is said, and no open is used
  chmodSync(envFile(), 0o400);
  try {
    const c = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/vault`, { profile: "default", name: "OTHER_KEY" });
    assert.notEqual(c.status, 200);
    assert.equal((await item(sam, link, msg)).locked.opensLeft, 2, "no open used");
  } finally { chmodSync(envFile(), 0o600); }
  const d = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/vault`, { profile: "default", name: "OTHER_KEY" });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(d.data.opensLeft, 1, "a save under another name is another open");
});

test("D2: a save cut off by a stop between the claim and the Vault is finished by the OS, once", async () => {
  const secret = "cut-" + "7".repeat(20);
  const msg = await send({ secret });
  await stop(sam.srv);
  sam.srv = await start(sam.box, { ...sam.env, BWOS_MESSAGES_CRASH_AT: "vault" });
  const r = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/vault`, { profile: "default", name: "CUT_KEY" }).catch(() => null);
  assert.ok(!r || r.status !== 200, "(the OS stopped before the Vault had it)");
  await until(() => sam.srv.exitCode !== null || sam.srv.signalCode !== null, (x) => x, "Sam's OS to stop");
  assert.deepEqual(envLine("CUT_KEY"), [], "(not in the Vault yet)");
  sam.srv = await start(sam.box, sam.env);
  await until(() => envLine("CUT_KEY"), (l) => l.length === 1, "the OS to finish the save on its own");
  assert.deepEqual(envLine("CUT_KEY"), [`CUT_KEY=${secret}`]);
  const it = await until(() => item(sam, link, msg), (i) => i?.locked?.state === "cleared", "the one open used");
  assert.deepEqual(it.locked.saved.map((s: any) => s.name), ["CUT_KEY"]);
  assert.deepEqual(holding(join(sam.data, "messages"), secret), [], "and the value is gone from Messages' own files");
  const again = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/vault`, { profile: "default", name: "CUT_KEY" });
  assert.equal(again.status, 200, "pressing it again just says it's done");
  assert.deepEqual(envLine("CUT_KEY"), [`CUT_KEY=${secret}`]);
});

test("round 2 C4: a value the agent's .env can't hold exactly is refused in plain words, and no open is used", async () => {
  for (const [secret, why] of [["pre${MADE_UP}post", /another setting/], ["${A:-b}", /another setting/], ["made-up-key\\", /ends with a backslash/]] as const) {
    const msg = await send({ secret, opens: 3 });
    const r = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/vault`, { profile: "default", name: "BRACE_KEY" });
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.match(r.data.error, why);
    assert.doesNotMatch(r.data.error, /[—–]/);
    assert.equal((await item(sam, link, msg)).locked.opensLeft, 3, "no open used");
    assert.deepEqual(envLine("BRACE_KEY"), [], "and nothing written");
  }
});

// ── review round 2: Save to Vault is done once, whatever stops it ──
const stopped = () => until(() => sam.srv.exitCode !== null || sam.srv.signalCode !== null, (x) => x, "Sam's OS to stop");
const vaultText = () => (existsSync(envFile()) ? readFileSync(envFile(), "utf8") : "");
const handoffOf = (msg: string) => { try { return JSON.parse(readFileSync(join(sam.data, "messages", `locked-${link}.json`), "utf8")).handoff?.[msg]; } catch { return undefined; } };
/** Save to Vault pressed with Sam's OS set to stop dead at `where` (the Vault's rename, or right after the Vault has it). */
async function cutOff(msg: string, name: string, where: { BWOS_VAULT_CRASH_AT?: string; BWOS_MESSAGES_CRASH_AT?: string }) {
  await stop(sam.srv);
  sam.srv = await start(sam.box, { ...sam.env, ...where });
  const r = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/vault`, { profile: "default", name }).catch(() => null);
  assert.ok(!r || r.status !== 200, "(the OS stopped before it answered)");
  await stopped();
}

test("round 2 C3: a save cut off during the Vault's write is done once on the next start", async () => {
  const secret = "mid-" + "5".repeat(20);
  const msg = await send({ secret });
  await cutOff(msg, "MID_KEY", { BWOS_VAULT_CRASH_AT: "rename" });
  assert.deepEqual(envLine("MID_KEY"), [], "(the .env is as it was)");
  sam.srv = await start(sam.box, sam.env);
  const it = await until(() => item(sam, link, msg), (i) => i?.locked?.state === "cleared", "the OS to finish the save, using the one open");
  assert.deepEqual(it.locked.saved.map((s: any) => s.name), ["MID_KEY"]);
  assert.deepEqual(envLine("MID_KEY"), [`MID_KEY=${secret}`]);
  await until(vaultText, (t) => !t.includes("bwos-messages-save"), "the save's mark to go once it's done");
  assert.deepEqual(readdirSync(dirname(envFile())).filter((n) => n.includes(".tmp")), [], "and no copy of the .env is left beside it");
});

test("round 2 C3: a save cut off after the Vault has it isn't written again; an edit made in between stays", async () => {
  const secret = "aft-" + "6".repeat(20);
  const msg = await send({ secret, opens: 3 });
  await cutOff(msg, "EDIT_KEY", { BWOS_MESSAGES_CRASH_AT: "vault-written" });
  assert.deepEqual(envLine("EDIT_KEY"), [`EDIT_KEY=${secret}`], "(the Vault had it)");
  assert.match(vaultText(), /bwos-messages-save/, "(with the save's mark, written in the same replace)");
  // the owner changes that key before the OS is back
  writeFileSync(envFile(), vaultText().replace(`EDIT_KEY=${secret}`, "EDIT_KEY=owner-newer"), { mode: 0o600 });
  sam.srv = await start(sam.box, sam.env);
  const it = await until(() => item(sam, link, msg), (i) => i?.locked?.saved?.length === 1, "the OS to finish the save");
  assert.equal(it.locked.opensLeft, 2, "one open used, once");
  assert.deepEqual(envLine("EDIT_KEY"), ["EDIT_KEY=owner-newer"], "the newer value isn't written over");
  await until(vaultText, (t) => !t.includes("bwos-messages-save"), "the save's mark to go");
});

test("round 2 C3: a save cut off before the Vault had it, with that key changed since, is let go and nothing is written over", async () => {
  const secret = "chg-" + "8".repeat(20);
  const msg = await send({ secret });
  await cutOff(msg, "CHANGED_KEY", { BWOS_VAULT_CRASH_AT: "rename" });
  writeFileSync(envFile(), vaultText() + "CHANGED_KEY=owner-newer\n", { mode: 0o600 });
  sam.srv = await start(sam.box, sam.env);
  await until(() => handoffOf(msg), (h) => h === undefined, "the OS to let that save go");
  assert.deepEqual(envLine("CHANGED_KEY"), ["CHANGED_KEY=owner-newer"]);
  const it = await item(sam, link, msg);
  assert.equal(it.locked.opensLeft, 1, "no open used");
  assert.ok(!it.locked.saved?.length, "and nothing is said saved");
  // the owner can still save it, on purpose
  const again = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/vault`, { profile: "default", name: "CHANGED_KEY" });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.deepEqual(envLine("CHANGED_KEY"), [`CHANGED_KEY=${secret}`]);
});

test("round 2 D1: locked notes only over https or from the machine itself; texts still go over plain http", async () => {
  // as the owner's browser would reach this OS from another machine on the home network through a proxy on this one,
  // over plain http: the proxy says who it came from and how
  const host = new URL(robin.box.base).host, samHost = new URL(sam.box.base).host;
  const lan = (h: string, proto = "http", origin = `http://${h}`) => ({ "x-forwarded-for": "192.168.50.20", "x-forwarded-proto": proto, origin });
  const plain = "Open your OS by its https address to use locked notes.";
  const sent = await robin.api.raw("POST", `/os/api/messages/people/${link}/locked`, { label: "LAN", secret: "lan-" + "1".repeat(20) }, lan(host));
  assert.equal(sent.status, 403, JSON.stringify(sent.data));
  assert.equal(sent.data.error, plain);
  // a text goes as before
  const text = await robin.api.raw("POST", `/os/api/messages/people/${link}/text`, { text: "Over plain http" }, lan(host));
  assert.equal(text.status, 200, JSON.stringify(text.data));
  // a note sent from the machine itself arrives, and opening it or saving it over plain http is refused with no open used
  const msg = await send({ secret: "box-" + "2".repeat(20), opens: 3 });
  const open = await sam.api.raw("POST", `/os/api/messages/people/${link}/locked/${msg}/open`, {}, lan(samHost));
  assert.equal(open.status, 403, JSON.stringify(open.data));
  assert.equal(open.data.error, plain);
  assert.equal(open.data.value, undefined);
  const vault = await sam.api.raw("POST", `/os/api/messages/people/${link}/locked/${msg}/vault`, { profile: "default", name: "LAN_KEY" }, lan(samHost));
  assert.equal(vault.status, 403, JSON.stringify(vault.data));
  assert.equal(vault.data.error, plain);
  assert.deepEqual(envLine("LAN_KEY"), []);
  assert.equal((await item(sam, link, msg)).locked.opensLeft, 3, "no open used");
  // the same over https: the proxy says so, or the page the browser sent it from is an https page
  const viaHttps = await sam.api.raw("POST", `/os/api/messages/people/${link}/locked/${msg}/open`, {}, lan(samHost, "https"));
  assert.equal(viaHttps.status, 200, JSON.stringify(viaHttps.data));
  const fromHttpsPage = await sam.api.raw("POST", `/os/api/messages/people/${link}/locked/${msg}/open`, {}, lan(samHost, "http", `https://${samHost}`));
  assert.equal(fromHttpsPage.status, 200, JSON.stringify(fromHttpsPage.data));
  assert.equal((await item(sam, link, msg)).locked.opensLeft, 1);
});
