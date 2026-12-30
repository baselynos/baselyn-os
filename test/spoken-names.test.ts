// Names to Spell Right (server/spoken-names.ts): the owner's one list, changed in Settings and read each time the OS
// listens. The first change takes the config's names along; only the owner, signed in, sees or changes it.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { spelled, splitNames } from "../src/lib/spelled-names.ts";
import { AGENT_KEY, configure, sandbox, start, stop, TOKEN, useSandbox, type Box } from "./helpers.ts";

const ROBIN = "robin-view-token-" + "r".repeat(24), NAMES = "/os/api/voice/names";
const own = await sandbox();
configure(own, (cfg) => { cfg.content.whisper = { url: "http://127.0.0.1:9", names: ["Marisol", "Harborline", 7, " "] }; });
useSandbox(own);
const { changeSpokenNames, readSpokenNames, setSpokenNames, spokenNames } = await import("../server/spoken-names.ts");
const { hintOf, ownNames } = await import("../server/spoken.ts");
const { DATA } = await import("../server/config.ts");
const file = join(DATA, "spoken-names.json");

let box: Box, srv: ChildProcess;
before(async () => {
  box = await sandbox();
  configure(box, (cfg) => { cfg.content.whisper = { url: "http://127.0.0.1:9", names: ["Marisol"] }; });
  srv = await start(box, { BWOS_TOKEN: "", BWOS_USERS: `sam:owner:${TOKEN}, robin:viewer:${ROBIN}` });
});
after(async () => { await stop(srv); for (const b of [own, box]) rmSync(b.dir, { recursive: true, force: true }); });
beforeEach(() => rmSync(file, { force: true }));

const call = async (method: string, body?: unknown, headers: Record<string, string> = { cookie: `bwos=${TOKEN}` }) => {
  const r = await fetch(box.base + NAMES, { method, headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json() as any };
};

test("typed names: one on each line or between commas, each once, nothing that isn't a name", () => {
  assert.deepEqual(splitNames("Marisol, Harborline;  Oak   Street\nmarisol,, -"), ["Marisol", "Harborline", "Oak Street"]);
  assert.deepEqual(spelled(["Zoë", "ZOË", 5, null, "<b>", "a".repeat(61)]), ["Zoë", "b"]);
});

test("until it's first changed the list is the config's; then it's the owner's own, and an empty one stays empty", () => {
  assert.deepEqual(spokenNames(), ["Marisol", "Harborline"]);
  assert.equal(existsSync(file), false, "looking writes nothing");
  assert.deepEqual(changeSpokenNames({ add: "Fernhill" }), ["Marisol", "Harborline", "Fernhill"]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(changeSpokenNames({ remove: "marisol" }), ["Harborline", "Fernhill"]);
  assert.deepEqual(setSpokenNames([]), []);
  assert.deepEqual(spokenNames(), []);
});

test("a change counts at once, and the newest names are the ones a full hint keeps", () => {
  changeSpokenNames({ add: "Fernhill" });
  assert.ok(ownNames().indexOf("Fernhill") < ownNames().indexOf("Marisol"));
  setSpokenNames(Array.from({ length: 100 }, (_, i) => `Made Up Name ${i + 1}`));
  assert.match(hintOf(ownNames()), /Made Up Name 100,/);
  assert.doesNotMatch(hintOf(ownNames()), /Made Up Name 1,/);
});

test("too many, too long or nothing typed is refused with a plain line, and the list stays as it was", () => {
  setSpokenNames(Array.from({ length: 100 }, (_, i) => `Name ${i}`));
  for (const [change, line] of [[{ add: "One More" }, /Keep up to 100 names/], [{ add: "x".repeat(61) }, /60 characters or fewer/], [{ add: `Fernhill, ${"x".repeat(61)}` }, /60 characters or fewer/], [{ add: " , " }, /Type a name first/], [{}, /Say which name/], [{ add: 5 }, /Say which name/]] as const)
    assert.throws(() => changeSpokenNames(change), (e: any) => e.status === 400 && e.plain === true && line.test(e.message));
  assert.throws(() => setSpokenNames(["ok", 5]), /as a list/);
  assert.equal(spokenNames().length, 100);
});

test("a list put in place of an older one changes only what differs from that one", () => {
  setSpokenNames(["Marisol", "Harborline"]);
  changeSpokenNames({ add: "Fernhill" });
  changeSpokenNames({ remove: "Harborline" });
  // a phone that read the first list adds one name and takes one off
  assert.deepEqual(setSpokenNames(["Harborline", "Oak Street"], ["Marisol", "Harborline"]), ["Fernhill", "Oak Street"]);
  assert.deepEqual(setSpokenNames(["Harborline"]), ["Harborline"], "with no older one, it's the whole list");
});

test("a list that can't be read never stops the hearing, and is never shown as another or written over", (t) => {
  const warned = t.mock.method(console, "warn", () => {});
  const many = JSON.stringify({ names: Array.from({ length: 101 }, (_, i) => `Name ${i}`) });
  for (const broken of ["{ half a fi", "null", "[]", "{}", '{"names":"Marisol"}', '{"names":["Marisol",null,"Fernhill"]}', '{"names":["Marisol",""]}', many]) {
    writeFileSync(file, broken);
    assert.deepEqual(spokenNames(), ["Marisol", "Harborline"]);
    for (const act of [() => readSpokenNames(), () => changeSpokenNames({ add: "Fernhill" }), () => setSpokenNames(["Fernhill"])])
      assert.throws(act, (e: any) => e.status === 503 && e.plain === true, broken);
    assert.equal(readFileSync(file, "utf8"), broken);
  }
  assert.equal(warned.mock.callCount(), 8);
});

test("the owner sees and changes it; a viewer, an agent's key or nobody never does", async () => {
  assert.deepEqual((await call("GET")).data, { names: ["Marisol"] });
  assert.deepEqual((await call("PATCH", { add: "Fernhill, Harborline" })).data, { names: ["Marisol", "Fernhill", "Harborline"] });
  assert.deepEqual((await call("PATCH", { remove: "Marisol" })).data, { names: ["Fernhill", "Harborline"] });
  const long = await call("PATCH", { add: "x".repeat(61) });
  assert.deepEqual([long.status, long.data.error], [400, "Keep each name to 60 characters or fewer."]);
  for (const headers of [{ cookie: `bwos=${ROBIN}` }, { authorization: `Bearer ${AGENT_KEY}` }, { cookie: `bwos=${TOKEN}`, authorization: `Bearer ${AGENT_KEY}` }, {}] as Record<string, string>[]) {
    assert.equal((await call("GET", undefined, headers)).status, 403, JSON.stringify(Object.keys(headers)));
    assert.equal((await call("PATCH", { remove: "Fernhill" }, headers)).status, 403);
  }
  assert.deepEqual((await call("GET")).data, { names: ["Fernhill", "Harborline"] });
});

test("with the owner sign-in off nobody gets the list", async () => {
  const open = await sandbox();
  configure(open, (cfg) => { cfg.content.whisper = { url: "http://127.0.0.1:9", names: ["Marisol"] }; });
  const os = await start(open, { BWOS_TOKEN: "", BWOS_USERS: "" });
  try {
    for (const method of ["GET", "PATCH"]) {
      const r = await fetch(open.base + NAMES, { method, headers: { "content-type": "application/json" }, body: method === "PATCH" ? '{"add":"Fernhill"}' : undefined });
      assert.equal(r.status, 403, method);
      assert.doesNotMatch(await r.text(), /Marisol/);
    }
  } finally {
    await stop(os);
    rmSync(open.dir, { recursive: true, force: true });
  }
});
