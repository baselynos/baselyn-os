// Messages' missing tests from the review (the fix list's F3): an answer lost on the way, on the first knock, on a send,
// on an inbox call and on an acknowledgment, ends with each message there exactly once; a locked note to someone whose
// check words weren't compared needs `anyway: true`, whichever of the two sends it; and a queue that's full tells the
// sender, never dropping the owner's message quietly. Two throwaway OSes, the caller reaching the host through a stand-in
// in between that can lose an answer after the host has acted on the call. All names and values are made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { stop } from "./helpers.ts";
import { DOOR, item, linkedTo, listen, outFile, person, side, standIn, thread, until, type Side, yesTo } from "./messages-kit.ts";

let robin: Side, sam: Side, proxy: Server, via = "", link = "";
const lose = new Map<string, number>(), lost: string[] = [];
before(async () => {
  [robin, sam] = await Promise.all([side("Robin"), side("Sam")]);
  // between the two: every call goes on to Robin's OS as it is; an answer marked to be lost is dropped after Robin's OS
  // has acted on the call (the connection is cut instead)
  proxy = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers: Record<string, string> = {};
    for (const h of ["content-type", "user-agent", "x-bwos-at", "x-bwos-nonce", "x-bwos-sig", "x-bwos-link"]) if (typeof req.headers[h] === "string") headers[h] = req.headers[h] as string;
    let r: Response;
    try { r = await fetch(robin.box.base + req.url, { method: req.method, headers, body: Buffer.concat(chunks) }); } catch { req.socket.destroy(); return; }
    const raw = Buffer.from(await r.arrayBuffer()), rel = String(req.url).slice(DOOR.length);
    if ((lose.get(rel) ?? 0) > 0) { lose.set(rel, lose.get(rel)! - 1); lost.push(rel); req.socket.destroy(); return; }
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json", ...(r.headers.get("x-bwos-sig") && { "x-bwos-sig": r.headers.get("x-bwos-sig")! }) });
    res.end(raw);
  });
  via = `http://127.0.0.1:${await listen(proxy)}`;
});
after(async () => {
  proxy?.closeAllConnections(); proxy?.close();
  await Promise.all([robin?.srv && stop(robin.srv), sam?.srv && stop(sam.srv)]);
});

test("F3: the first knock's answer lost: joining again with the same invite links once", async () => {
  const code = (await robin.api.post("/os/api/messages/invites", { url: via })).data.code;
  lose.set("/link", 1);
  const first = await sam.api.post("/os/api/messages/join", { code, local: yesTo(code) });
  assert.notEqual(first.status, 200, "the answer never came");
  assert.deepEqual(lost, ["/link"]);
  const robinSees = (await robin.api.get("/os/api/messages")).data.people;
  assert.equal(robinSees.length, 1, "Robin's OS made the link when the knock came");
  const again = await sam.api.post("/os/api/messages/join", { code, local: yesTo(code) });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  link = again.data.person.id;
  assert.equal(link, robinSees[0].id, "the same link, not a second one");
  assert.equal((await robin.api.get("/os/api/messages")).data.people.length, 1);
  await robin.api.post(`/os/api/messages/people/${link}/accept`);
  await until(() => person(sam, link), (p) => p?.state === "active", "linked");
});

test("F3: a send's answer lost: sent again, kept once", async () => {
  lose.set("/send", 1);
  const msg = (await sam.api.post(`/os/api/messages/people/${link}/text`, { text: "Sent once, answered never." })).data.item.id;
  await until(() => item(sam, link, msg), (i) => i?.out?.state === "sent" || i?.out?.state === "delivered", "Sam's copy to go", 30_000);
  assert.ok(lost.includes("/send"), "the first answer was lost");
  // sent again (Robin's OS says it has it already, which counts as taken), and out of Sam's queue
  await until(() => outFile(sam, link)?.items ?? [], (items) => !items.some((o: any) => o.msg === msg), "Sam's queue to let it go", 30_000);
  const copies = (await thread(robin, link)).items.filter((i: any) => i.id === msg);
  assert.equal(copies.length, 1, "Robin's OS kept it once");
});

test("F3: an inbox answer lost: asked for again, kept once, and the sender's copy says it went", async () => {
  lose.set("/inbox", 1);
  const msg = (await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "Through a lost inbox answer." })).data.item.id;
  await until(() => thread(sam, link), (t) => t.items?.some((i: any) => i.id === msg), "Sam to get it", 30_000);
  assert.ok(lost.includes("/inbox"), "an inbox answer was lost");
  assert.equal((await thread(sam, link)).items.filter((i: any) => i.id === msg).length, 1, "kept once");
  await until(() => item(robin, link, msg), (i) => i?.out?.state === "sent" || i?.out?.state === "delivered", "Robin's copy to go");
});

test("F3: an acknowledgment's answer lost: the next inbox call says the same, and the sender's copy goes", async () => {
  lose.set("/ack", 1);
  const msg = (await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "Through a lost acknowledgment." })).data.item.id;
  await until(() => thread(sam, link), (t) => t.items?.some((i: any) => i.id === msg), "Sam to get it", 30_000);
  await until(() => lost, (l) => l.includes("/ack"), "the acknowledgment's answer to be lost");
  await until(() => item(robin, link, msg), (i) => i?.out?.state === "sent" || i?.out?.state === "delivered", "Robin's copy to go", 40_000);
  assert.ok(!(outFile(robin, link)?.items ?? []).some((o: any) => o.msg === msg), "and it left the queue");
  assert.equal((await thread(sam, link)).items.filter((i: any) => i.id === msg).length, 1);
});

test("F3: a locked note to someone whose words weren't compared needs anyway: true, whichever of the two sends it", async () => {
  for (const [from, name] of [[robin, "Sam"], [sam, "Robin"]] as const) {
    const no = await from.api.post(`/os/api/messages/people/${link}/locked`, { label: "Gate", secret: "made-up-1234" });
    assert.equal(no.status, 409, JSON.stringify(no.data));
    assert.equal(no.data.unchecked, true);
    assert.equal(no.data.error, `You haven't compared check words with ${name} yet. Compare them first, or send it anyway.`);
    const yes = await from.api.post(`/os/api/messages/people/${link}/locked`, { label: "Gate", secret: "made-up-1234", anyway: true });
    assert.equal(yes.status, 200, JSON.stringify(yes.data));
    // compared, it goes without
    assert.equal((await from.api.post(`/os/api/messages/people/${link}/check`, { match: true })).status, 200);
    assert.equal((await from.api.post(`/os/api/messages/people/${link}/locked`, { label: "Door", secret: "made-up-5678" })).status, 200);
  }
});

test("F3: a full queue tells the sender, and nothing of the owner's is dropped quietly", async () => {
  const ola = await side("Ola", { BWOS_MESSAGES_QUEUE_MAX: "5", BWOS_MESSAGES_QUEUE_BYTES: "12000" });
  try {
    // a person whose OS never picks anything up
    const { link: a } = await linkedTo(ola, standIn("Away"));
    const ids: string[] = [];
    for (let n = 1; n <= 5; n++) {
      const r = await ola.api.post(`/os/api/messages/people/${a}/text`, { text: `Number ${n}` });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      ids.push(r.data.item.id);
    }
    const sixth = await ola.api.post(`/os/api/messages/people/${a}/text`, { text: "Number 6" });
    assert.equal(sixth.status, 507);
    assert.match(sixth.data.error, /^Not sent: Away's OS hasn't picked up messages for a while, so there's no room to hold more here\. Nothing was sent\.$/);
    assert.deepEqual(outFile(ola, a).items.map((o: any) => o.msg), ids, "the five wait, in order");
    assert.ok(!(await thread(ola, a)).items.some((i: any) => i.text === "Number 6"), "the sixth isn't shown as sent");
    // the same by size: two long ones fit, the third doesn't
    const { link: b } = await linkedTo(ola, standIn("Far"));
    const long = "x".repeat(3900);
    for (let n = 1; n <= 2; n++) assert.equal((await ola.api.post(`/os/api/messages/people/${b}/text`, { text: long + n })).status, 200);
    const third = await ola.api.post(`/os/api/messages/people/${b}/text`, { text: long + 3 });
    assert.equal(third.status, 507);
    assert.match(third.data.error, /^Not sent: Far's OS/);
    assert.equal(outFile(ola, b).items.length, 2);
  } finally { await stop(ola.srv); }
});
