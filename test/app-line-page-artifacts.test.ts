// Artifacts on the phone app (server/app-line/pages/artifacts.ts) through the phone-page kit: the shelf and one of them as any
// build shows them, the same as data for the app's own player, its page as a file, and what the player may send.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, test } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
configure(box, (c: any) => { c.features = { appLine: true, artifacts: true }; });
useSandbox(box);
const { makeFiles } = await import("../server/app-line/files.ts");
const { makePages } = await import("../server/app-line/pages/kit.ts");
const shelf = await import("../server/artifacts.ts");
const { default: phonePage } = await import("../server/app-line/pages/artifacts.ts");
const files = makeFiles(() => { throw new Error("unused"); }, (area) => pages.isOn(area));
const pages = makePages([phonePage], files);
after(() => rmSync(box.dir, { recursive: true, force: true }));

async function bytes(transfer: string) {
  const all: Buffer[] = [];
  for (let seq = 0; ; seq++) { const part = await files.chunk("dev-1", transfer, seq); all.push(part.bytes); if (part.last) return Buffer.concat(all); }
}
async function open(path = "", o: { act?: object; can?: string[]; platform?: string } = {}) {
  const r = await pages.open({ area: "artifacts", path, q: "", ...(o.act ? { act: o.act } : {}), can: o.can ?? [] } as any, "dev-1", new AbortController().signal, o.platform as any);
  return JSON.parse((await bytes(r.transfer)).toString("utf8"));
}
const call = (id: string, act: string, body: unknown) => open(`play/${id}`, { act: { id: act, text: JSON.stringify(body) }, can: ["data"] });
const press = async (id: string, label: string) => { const page = await open(`play/${id}`), b = page.blocks.flatMap((x: any) => x.actions ?? []).find((x: any) => x.label === label); assert.ok(b, label); return open(`play/${id}`, { act: { id: b.id } }); };

test("the shelf and one of them, for any app; as data only for one that says so", async () => {
  assert.match(JSON.stringify(await open()), /Nothing here yet/);
  const a = shelf.make({ title: "Stack It", about: "One thumb.", kind: "game", html: "<p>go</p>" }, "default");
  const plain = await open(), row = plain.blocks.find((x: any) => x.kind === "row");
  assert.equal(row.title, "Stack It"); assert.match(row.sub, /^Game by /); assert.deepEqual(row.open, { path: `play/${a.id}` }); assert.equal(plain.data, undefined);
  const { data } = await open("", { can: ["data"] });
  assert.deepEqual([data.v, data.items.length, data.items[0].id, data.items[0].picture, data.items[0].saved], [1, 1, a.id, null, false]);
  const one = await open(`play/${a.id}`);
  assert.equal(one.title, "Stack It"); assert.ok(one.blocks.some((x: any) => x.kind === "file")); assert.match(JSON.stringify(one), /Update the app/);
  const mine = (await open(`play/${a.id}`, { can: ["data"] })).data;
  assert.deepEqual([mine.v, mine.item.id, mine.saved], [1, a.id, {}]);
  assert.equal(mine.page.fileName ?? mine.page.name, "artifact.html"); assert.equal(mine.page.size, 9);
  await assert.rejects(open("play/a-ffffffff"), /isn't here any more/);
});
test("the player saves, starts over, pins and puts away; nothing else gets in", async () => {
  const id = shelf.list()[0].id;
  const change = (set: unknown, n = 1, start = 0) => ({ screen: "the-phone", parts: [{ n, start, set, gone: [] }] });
  assert.deepEqual((await call(id, "artifact_save", change({ best: "7" }))).data, { v: 1, saves: 1, was: 0, start: 0 });
  assert.deepEqual(shelf.saved(id), { best: "7" });
  assert.deepEqual((await open(`play/${id}`, { can: ["data"] })).data.saved, { best: "7" });
  await assert.rejects(call(id, "artifact_save", change({ a: 1 }, 2)), /about 19,000 characters/);
  await assert.rejects(call("a-ffffffff", "artifact_save", change({}, 2)), /isn't here any more/);
  await assert.rejects(open("", { act: { id: "artifact_save", text: "{}" }, can: ["data"] }), /out of date/);
  const over = (await call(id, "artifact_clear", {})).data.item;
  assert.deepEqual([over.saved, over.start, over.saves], [false, 1, 2]); assert.deepEqual(shelf.saved(id), {});
  assert.deepEqual((await call(id, "artifact_save", change({ best: "8" }, 3))).data, { v: 1, saves: 2, was: 2, start: 1 }); assert.deepEqual(shelf.saved(id), {});
  assert.equal((await call(id, "artifact_set", { pinned: true, version: 9, away: "yes" })).data.item.pinned, true); assert.equal(shelf.one(id).version, 1);
  await press(id, "Unpin"); assert.equal(shelf.one(id).pinned, false);
  await press(id, "Put Away"); assert.equal(shelf.one(id).away, true);
  assert.match(JSON.stringify(await open()), /Put Away/);
  await press(id, "Put Back"); assert.equal(shelf.one(id).away, false);
});
