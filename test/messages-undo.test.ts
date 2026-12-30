import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, readdirSync, statSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AGENT_KEY, start, stop } from "./helpers.ts";
import { sweepAt, undoProbe, call, holding, item, linkedTo, linksFile, outFile, person, sealFrom, side, standIn, thread, until, VIEWER, yesJoin, type Side } from "./messages-kit.ts";
import * as mc from "../server/messages-crypto.ts";

const base = "/os/api/messages", path = (link: string) => base + "/people/" + link;
async function fixture(t: TestContext, name = "Dune", extra = {}) {
  const os = await side(name, extra);
  t.after(async () => { await stop(os.srv); rmSync(os.box.dir, { recursive: true, force: true }); });
  return os;
}
async function pair(t: TestContext, old = false) {
  const a = await fixture(t, "Dune", { BWOS_MESSAGES_LIVE_MAX: "3" }), b = await fixture(t, "Ember");
  if (old) {
    await stop(b.srv);
    b.srv = await start(b.box, b.env, process.env.B41_UNDO_OLD_OS);
  }
  const code = (await a.api.post(base + "/invites", { url: a.box.base })).data.code;
  const link = (await b.api.post(base + "/join", yesJoin(code))).data.person.id;
  await a.api.post(path(link) + "/accept");
  for (const s of [a,b]) await until(() => person(s,link), p => p?.state === "active" && (old || p.undo), "connected");
  return { a, b, link };
}
const undo = async (s: Side, link: string, msg: string, operation = randomUUID(), lookup = false) =>
  (await s.api.post(path(link) + "/items/" + msg + "/undo", { operation, lookup })).data;
const send = async (s: Side, link: string, text: string) => (await s.api.post(path(link) + "/text", { text })).data.item;
const applied = (s: Side, link: string, msg: string) => until(() => item(s,link,msg), r => r?.undo?.state === "taken-back", "application answer");

test("Undo after read with receipts off, lost result, archives and restoration on both sides", async t => {
  const { a,b,link } = await pair(t);
  await b.api.put(base + "/settings", { receipts: false });
  const body = { operation: randomUUID(), text: "Green willow https://example.test/lostphrase" };
  const row = (await a.api.post(path(link) + "/text-once", body)).data.item;
  await until(() => item(b,link,row.id), Boolean, "original");
  assert.equal((await item(a,link,row.id)).undo.until, row.at + 120000);
  assert.equal((await undo(b,link,row.id)).reason, "wrong-side");
  assert.equal((await b.api.post(path(link) + "/read", { ids: [row.id] })).status, 200);
  assert.equal((await b.api.post(path(link) + "/items/" + row.id + "/preview", { url: "https://example.test/lostphrase" })).status, 200);
  for (let n = 0; n < 5; n++) await send(a,link,"following " + n);
  await until(() => thread(b,link), p => p.items.length === 6, "archive");
  for (const s of [a,b]) {
    await stop(s.srv);
    cpSync(join(s.data,"messages"), join(s.box.dir,"older"), { recursive: true });
    s.srv = await start(s.box,s.env);
  }
  const op = randomUUID();
  assert.equal((await undo(a,link,row.id,op,true)).status, "unknown");
  const receipt = await undo(a,link,row.id,op);
  assert.equal(receipt.status, "accepted");
  assert.deepEqual(await undo(a,link,row.id,op),receipt);
  assert.equal((await undo(a,link,mc.newId(),op)).reason,"send-changed");
  for (const s of [a,b]) {
    await applied(s,link,row.id);
    assert.deepEqual(holding(join(s.data,"messages"),"lostphrase"), []);
    await stop(s.srv);
    rmSync(join(s.data,"messages"), { recursive: true });
    cpSync(join(s.box.dir,"older"), join(s.data,"messages"), { recursive: true });
    s.srv = await start(s.box,s.env);
    const restored = await item(s,link,row.id);
    assert.equal(restored.undo.state, "taken-back");
    assert.equal(restored.seq, row.seq);
    assert.equal(restored.at, row.at);
    assert.deepEqual(holding(join(s.data,"messages"),"lostphrase"), []);
    assert.deepEqual((await thread(s,link)).previews, {});
  }
  assert.equal((await a.api.post(path(link) + "/text-result", body)).data.item.undo.state, "taken-back");
});

test("Undo before delivery, unread and inbox cleanup, only signed-in owners", async t => {
  const { a,b,link } = await pair(t);
  const row = await send(b,link,"Amber window");
  await until(() => person(a,link), p => p.unread === 1, "unread");
  for (const headers of [{ cookie: "bwos=" + VIEWER }, { authorization: "Bearer " + AGENT_KEY }]) {
    assert.equal((await b.api.raw("GET",path(link),undefined,headers)).status,403);
    assert.equal((await b.api.raw("POST",path(link) + "/items/" + row.id + "/undo",{ operation: randomUUID() },headers)).status,403);
  }
  assert.equal((await undo(b,link,row.id)).status,"accepted");
  await applied(b,link,row.id);
  const p = await person(a,link);
  assert.equal(p.unread,0);
  assert.equal(p.last,"Message taken back");
  assert.equal(p.preview,undefined);
  await stop(b.srv);
  const next = await send(a,link,"Never leaves this queue");
  const op = randomUUID();
  const answer = await undo(a,link,next.id,op);
  assert.equal(answer.status,"accepted");
  assert.ok(!outFile(a,link).items.some((o: any) => o.msg === next.id));
  await stop(a.srv);
  a.srv = await start(a.box,a.env);
  assert.deepEqual(await undo(a,link,next.id,op,true),answer);
  b.srv = await start(b.box,b.env);
  await applied(a,link,next.id);
  await applied(b,link,next.id);
  assert.deepEqual(holding(join(b.data,"messages"),"Never leaves this queue"),[]);
});

test("Authenticated commands before originals, a day offline, late bytes, wrong-side targets and bounded control reserve", async t => {
  const s = await fixture(t,"Arbor",{ BWOS_MESSAGES_QUEUE_MAX: "2" });
  const peer = standIn("Ash"), { link,pin,hostBox } = await linkedTo(s,peer);
  const who = { link, sign: peer.sign };
  const inbox = () => call(s.box.base,"/inbox",who,{ undo: 1, albums: 1 });
  await inbox();
  const mine = await send(s,link,"Must stay");
  while (outFile(s,link).items.length < 2) await send(s,link,"Full");
  const sent = Date.now() - 86400000, msg = mc.newId();
  let n = 0;
  const seal = (fields: object, id = mc.newId(), at = sent) => sealFrom(peer,{ link,toFp: mc.fp(pin),toBox:hostBox,n:++n,id,at,fields });
  const post = async (...envs: mc.Envelope[]) => (await call(s.box.base,"/send",who,{ envs })).data.results.map((x: any) => x.ok);
  const cmd = { kind:"control",what:"undo",original:"text",msg,sent,issued:sent + 119999,request:mc.newId() };
  const take = seal(cmd,mc.newId(),cmd.issued);
  assert.deepEqual(await post(seal({ ...cmd,issued:sent+120000 },mc.newId(),sent+120000),seal({ ...cmd,msg:mine.id },mc.newId(),cmd.issued)),[false,false]);
  assert.deepEqual(await post(take,take,seal({kind:"text",text:"Too late"},msg)),[true,true,true]);
  assert.equal((await item(s,link,mine.id)).text,"Must stay");
  assert.equal((await thread(s,link)).items.filter((i:any) => i.id === msg).length,1);
  assert.equal((await person(s,link)).unread,0);
  const batch = (await inbox()).data.items;
  const answers = batch.map((x:any) => JSON.parse(mc.open(x.env,() => peer.box,pin).body.toString())).filter((m:any) => m.what === "applied");
  assert.equal(answers.length,1);
  assert.equal(answers[0].request,cmd.request);
  const file = mc.newId();
  assert.deepEqual(await post(seal({ ...cmd,original:"file",msg:file },mc.newId(),cmd.issued),
    seal({ kind:"media",msg:file,part:0,data:Buffer.from("late part").toString("base64") })),[true,true]);
  assert.deepEqual(holding(join(s.data,"messages"),Buffer.from("late part").toString("base64")),[]);
  assert.equal((await undo(s,link,mine.id)).status,"accepted");
  await post(seal({kind:"receipt",what:"read",ids:[mine.id]}));
  assert.equal((await item(s,link,mine.id)).out,undefined);
});

test("Legacy peer cancellation requires proof of no handoff. Expiry, warnings and unknown destinations refuse", async t => {
  const os = await fixture(t), peer = standIn("Elm"), { link } = await linkedTo(os,peer);
  const row = await send(os,link,"Queued");
  assert.equal((await undo(os,link,row.id)).item.undo.state,"taken-back");
  const next = await send(os,link,"Handed");
  await call(os.box.base,"/inbox",{ link,sign:peer.sign },{});
  assert.equal((await undo(os,link,next.id)).reason,"unsupported");
  const other = await linkedTo(os,standIn("Reed"));
  assert.equal((await undo(os,other.link,next.id)).reason,"destination");
  const ask = (await os.api.post(path(link)+"/ask",{ title:"Ready?",choices:["Yes","No"] })).data.item;
  assert.equal((await undo(os,link,ask.id)).reason,"restricted");
  await stop(os.srv);
  const book = join(os.data,"messages","thread-"+link+".json"), data = JSON.parse(readFileSync(book,"utf8"));
  data.items.find((r:any) => r.id === next.id).at = Date.now() - 120001;
  writeFileSync(book,JSON.stringify(data));
  os.srv = await start(os.box,os.env);
  assert.equal((await undo(os,link,next.id)).reason,"expired");
  await stop(os.srv);
  const links = linksFile(os);
  links.links[0].mismatch = { sign:peer.sign.pub,name:"Elm",at:Date.now() };
  writeFileSync(join(os.data,"messages","links.json"),JSON.stringify(links));
  os.srv = await start(os.box,os.env);
  assert.equal((await undo(os,link,next.id)).reason,"identity");
});

test("Pre-Undo OS still exchanges texts both ways", { skip: !process.env.B41_UNDO_OLD_OS }, async t => {
  const { a,b,link } = await pair(t,true);
  const sent = await send(a,link,"For yesterday");
  await until(() => item(b,link,sent.id),Boolean,"old reader");
  assert.equal((await undo(a,link,sent.id)).reason,"unsupported");
  const incoming = await send(b,link,"From yesterday");
  await until(() => item(a,link,incoming.id),Boolean,"new reader");
  assert.equal((await undo(a,link,incoming.id)).reason,"wrong-side");
  await stop(b.srv);
  const queued = await send(a,link,"Only here");
  assert.equal((await undo(a,link,queued.id)).item.undo.state,"taken-back");
});

test("Undo through a crash clears legacy media, replays its operation and cannot be acknowledged by an unrelated control", async t => {
  const os = await fixture(t), peer = standIn("Elm"), { link, pin, hostBox } = await linkedTo(os,peer);
  const who = { link, sign:peer.sign };
  await call(os.box.base,"/inbox",who,{ undo:1 });
  const bytes = Buffer.alloc(65000, 4);
  await os.api.post(path(link)+"/upload",{ name:"One",mime:"image/gif",size:bytes.length,data:bytes.toString("base64"),offset:0 });
  const row = (await thread(os,link)).items[0], op = randomUUID();
  assert.ok(holding(join(os.data,"messages"),bytes.subarray(0,32000).toString("base64")).length);
  await stop(os.srv);
  os.srv = await start(os.box,{ ...os.env,BWOS_MESSAGES_CRASH_AFTER:"1" });
  await undo(os,link,row.id,op).catch(() => undefined);
  await until(() => os.srv.signalCode, Boolean, "journal interruption");
  os.srv = await start(os.box,os.env);
  assert.equal((await undo(os,link,row.id,op,true)).status,"accepted");
  assert.deepEqual(holding(join(os.data,"messages"),bytes.subarray(0,32000).toString("base64")),[]);
  assert.ok(!outFile(os,link).items.some((o:any) => o.kind === "media" || o.kind === "share"));
  const wrong = sealFrom(peer,{link,toFp:mc.fp(pin),toBox:hostBox,n:2,fields:{
    kind:"control",what:"applied",original:"file",msg:row.id,sent:row.at,issued:row.at,request:mc.newId()
  }});
  assert.equal((await call(os.box.base,"/send",who,{ envs:[wrong] })).data.results[0].ok,false);
  assert.notEqual((await item(os,link,row.id)).undo.state,"taken-back");
});

test("Undo after upgrading an old queue removes just the parts for that file", async t => {
  const os = await fixture(t), peer = standIn("Elm"), { link } = await linkedTo(os,peer);
  await call(os.box.base,"/inbox",{ link, sign:peer.sign },{ undo:1 });
  const bytes = Buffer.alloc(65000, 4);
  for (const name of ["First","Second"]) {
    await os.api.post(path(link)+"/upload",{ name,mime:"image/gif",size:bytes.length,data:bytes.toString("base64"),offset:0 });
  }
  const [first, second] = (await thread(os,link)).items;
  await stop(os.srv);
  const queue = outFile(os,link);
  const keep = queue.items.filter((o:any) => o.target === first.id).map((o:any) => o.msg);
  assert.equal(keep.length, 3);
  for (const o of queue.items) delete o.target;
  writeFileSync(join(os.data,"messages","out-"+link+".json"), JSON.stringify(queue));
  os.srv = await start(os.box,os.env);
  assert.equal((await undo(os,link,second.id)).status,"accepted");
  assert.deepEqual(outFile(os,link).items.filter((o:any) => o.kind === "media").map((o:any) => o.msg), keep);
  assert.equal((await item(os,link,first.id)).share.title,"First");
});

async function guest(t: TestContext, extra = {}) {
  const os = await fixture(t,"Slate",extra), peer = standIn("Finch");
  const { link, pin, hostBox } = await linkedTo(os,peer);
  const who = { link, sign:peer.sign };
  const inbox = (args = {}) => call(os.box.base,"/inbox",who,{ undo:1, ...args });
  await inbox();
  let n = 0;
  const seal = (fields: object, id = mc.newId(), at = Date.now()) =>
    sealFrom(peer,{ link,toFp:mc.fp(pin),toBox:hostBox,n:++n,fields,id,at });
  const post = async (...envs: mc.Envelope[]) => (await call(os.box.base,"/send",who,{envs})).data.results;
  return { os,link,seal,post,inbox,peer };
}
const markers = (s: Side) => join(s.data,"messages-undo");
const marker = (s: Side) => JSON.parse(readFileSync(join(markers(s),readdirSync(markers(s))[0]),"utf8"));
const bookPath = (s: Side, id: string) => join(s.data,"messages","thread-"+id+".json");
const day = 86400000;

test("M3 unseen removals are bounded per link and expire even in archives", async t => {
  const { os,link,seal,post } = await guest(t,{ ...undoProbe, BWOS_MESSAGES_LIVE_MAX:"6" });
  const sent = Date.now() - 30*day - 60000;
  const cmds = Array.from({length:65}, () => ({kind:"control",what:"undo",original:"text",
    msg:mc.newId(),sent,issued:sent+119999,request:mc.newId()}));
  for (const batch of [cmds.slice(0,32),cmds.slice(32,64)]) assert.ok((await post(...batch.map(c=>seal(c)))).every((r:any)=>r.ok));
  assert.equal((await post(seal(cmds[64])))[0].ok,false);
  assert.equal(outFile(os,link).items.filter((o:any)=>o.urgent).length,64);
  assert.equal(readdirSync(markers(os)).length,1);
  assert.equal(marker(os).entries.length,64);
  const kept = await send(os,link,"Real");
  await undo(os,link,kept.id);
  await sweepAt(os,Date.now()+65000);
  assert.equal(marker(os).entries.length,1);
  assert.deepEqual((await thread(os,link)).items.map((r:any)=>r.id),[kept.id]);
  const fresh = { ...cmds[64], sent:Date.now(),issued:Date.now() };
  assert.equal((await post(seal(fresh)))[0].ok,true);
  assert.equal(marker(os).entries.length,2);
});

test("an aged-out placeholder leaves no hole that stops read marks", async t => {
  const { os,link,seal,post } = await guest(t,undoProbe);
  const sent = Date.now() - 30*day - 60000;
  assert.ok((await post(seal({kind:"control",what:"undo",original:"text",msg:mc.newId(),sent,issued:sent+119999,request:mc.newId()})))[0].ok);
  const ids = [mc.newId(),mc.newId()];
  assert.ok((await post(seal({kind:"text",text:"One"},ids[0]),seal({kind:"text",text:"Two"},ids[1]))).every((r:any)=>r.ok));
  assert.equal((await thread(os,link)).items.length,3);
  await sweepAt(os,Date.now()+65000);
  assert.deepEqual((await thread(os,link)).items.map((r:any)=>r.id),ids);
  assert.equal(linksFile(os).links.find((l:any)=>l.id===link).unseenUndo,undefined);
  assert.equal((await os.api.post(path(link)+"/read",{ids})).data.read,3);
  assert.equal((await person(os,link)).unread,0);
});

test("an older marker file copied beside the current one adds no second entry", async t => {
  const {os,link} = await guest(t);
  const sent = (await os.api.post(path(link)+"/text-once",{operation:randomUUID(),text:"North"})).data.item;
  await undo(os,link,sent.id);
  await stop(os.srv);
  const folder = markers(os), guard = marker(os);
  const row = JSON.parse(readFileSync(bookPath(os,link),"utf8")).items[0];
  const digest = createHash("sha256").update(JSON.stringify([link,row.id])).digest("hex");
  writeFileSync(join(folder,"undo-"+digest+".json"),JSON.stringify({
    link,peer:guard.peer,owner:guard.owner,dir:row.dir,undo:{...row.undo,applied:true},
  }));
  os.srv = await start(os.box,os.env);
  assert.equal((await thread(os,link)).items.length,1);
  assert.equal(readdirSync(folder).length,1);
  assert.deepEqual(marker(os).entries.map((g:any)=>[g.undo.msg,g.undo.applied]),[[sent.id,true]]);
});

test("Send again answers with the current Undo offer", async t => {
  const { os,link } = await guest(t);
  const row = await send(os,link,"Mist");
  await stop(os.srv);
  const book = JSON.parse(readFileSync(bookPath(os,link),"utf8"));
  book.items[0].out = { state:"failed" };
  writeFileSync(bookPath(os,link),JSON.stringify(book));
  const file = join(os.data,"messages","out-"+link+".json"), out = outFile(os,link);
  writeFileSync(file,JSON.stringify({...out,items:[],bytes:0}));
  os.srv = await start(os.box,os.env);
  const again = (await os.api.post(path(link)+"/items/"+row.id+"/again")).data;
  assert.ok(["available","failed"].includes(again.item.undo?.state));
});

test("M4 M5 markers contain no operation, keep the confirmed watermark and disappear on Forget", async t => {
  const {a,b,link} = await pair(t);
  const row = (await a.api.post(path(link)+"/text-once",{operation:randomUUID(),text:"Pink sand"})).data.item;
  await until(()=>item(b,link,row.id),Boolean,"delivered");
  await stop(b.srv);
  await stop(a.srv);
  const dir = join(a.data,"messages"), before = join(a.box.dir,"before");
  cpSync(dir,before,{recursive:true});
  a.srv = await start(a.box,a.env);
  await undo(a,link,row.id);
  b.srv = await start(b.box,b.env);
  await applied(a,link,row.id);
  const revision = (await person(a,link)).undoRevision;
  assert.equal(revision,2);
  await stop(b.srv);
  await stop(a.srv);
  rmSync(dir,{recursive:true});
  cpSync(before,dir,{recursive:true});
  a.srv = await start(a.box,a.env);
  assert.ok((await person(a,link)).undoRevision >= revision);
  assert.equal((await item(a,link,row.id)).removed,true);
  const guard = marker(a);
  assert.deepEqual(Object.keys(guard).sort(),["entries","link","owner","peer","revision","v"]);
  assert.deepEqual(Object.keys(guard.entries[0]).sort(),["dir","undo"]);
  assert.deepEqual(Object.keys(guard.entries[0].undo).sort(),["applied","issued","msg","original","request","sent"]);
  assert.equal((await a.api.del(path(link)+"?forget=1")).status,200);
  assert.deepEqual(readdirSync(markers(a)),[]);
  assert.ok(linksFile(a).links[0].forgotten);
});

test("M5 local removal and Forget erase markers before a host stub expires", async t => {
  const os = await fixture(t), {link} = await linkedTo(os,standIn("Elm"));
  const row = (await os.api.post(path(link)+"/text-once",{operation:randomUUID(),text:"Deep blue"})).data.item;
  await undo(os,link,row.id);
  const saved = JSON.stringify(marker(os));
  assert.equal((await os.api.del(path(link)+"?forget=1")).status,200);
  assert.deepEqual([saved.includes("operation"),readdirSync(markers(os)).length],[false,0]);
});

test("M6 backdated text and single file use envelope time", async t => {
  const { os,link,post,seal } = await guest(t);
  const at = Date.now(), id = mc.newId();
  const results = await post(seal({kind:"text",text:"Here",sent:1},mc.newId(),at),
    seal({kind:"media",msg:id,part:0,data:"YQ=="}),
    seal({kind:"share",sent:1,share:{kind:"file",title:"Test",detail:"",size:1,mime:"image/gif"}},id,at));
  assert.ok(results.every((r:any)=>r.ok));
  assert.deepEqual((await thread(os,link)).items.map((r:any)=>r.at),[at,at]);
});

test("a take-back signed with an old date cannot remove a message this OS has held past its own allowance", async t => {
  const { os,link,post,seal } = await guest(t,{ BWOS_UNDO_LATE: "1500" });
  const take = (msg: string, sent: number) => {
    const cmd = { kind:"control",what:"undo",original:"text",msg,sent,issued:sent+1000,request:mc.newId() };
    return post(seal(cmd,mc.newId(),Date.now()));
  };
  const kept = mc.newId(), then = Date.now();
  assert.ok((await post(seal({kind:"text",text:"Keep me"},kept,then)))[0].ok);
  await new Promise(r => setTimeout(r,1700));
  assert.equal((await take(kept,then))[0].ok,false);
  assert.equal((await item(os,link,kept)).text,"Keep me");
  assert.ok(!(await item(os,link,kept)).removed);
  const gone = mc.newId(), now = Date.now();
  assert.ok((await post(seal({kind:"text",text:"Take me"},gone,now)))[0].ok);
  assert.ok((await take(gone,now))[0].ok);
  assert.ok((await item(os,link,gone)).removed);
  assert.equal((await item(os,link,kept)).text,"Keep me");
});

test("S1 archived duplicate lookups neither rewrite pages nor reopen the index", async t => {
  const { os,link,post,seal } = await guest(t,{ ...undoProbe, BWOS_MESSAGES_LIVE_MAX:"4" });
  const rows = Array.from({length:5},()=>seal({kind:"text",text:"Once"}));
  await post(...rows);
  const archive = join(os.data,"messages","thread-"+link+".older-1.json");
  const before = statSync(archive).ino;
  const probe = join(os.data,"probe");
  writeFileSync(probe,"");
  for (let n=0;n<3;n++) {
    const preview = await os.api.post(path(link)+"/items/"+rows[0].id+"/preview",{url:""});
    assert.equal(preview.status,400);
  }
  assert.equal(readFileSync(probe,"utf8").includes("j"),false);
  // A valid but mismatching request must also look up the archived row.
  for (let n=0;n<3;n++) await post(seal({kind:"control",what:"undo",msg:rows[0].id,
    original:"file",sent:Date.now(),issued:Date.now(),request:mc.newId()}));
  assert.deepEqual([statSync(archive).ino === before,readFileSync(probe,"utf8").includes("i")],[true,false]);
});

test("S2 a disagreeing restored timestamp still strips the content and keeps Messages readable", async t => {
  const { os,link,post,seal } = await guest(t);
  const sent = Date.now(), msg = mc.newId();
  await post(seal({kind:"control",what:"undo",original:"text",msg,sent,issued:sent,request:mc.newId()}));
  await stop(os.srv);
  const file = bookPath(os,link), book = JSON.parse(readFileSync(file,"utf8"));
  delete book.items[0].undo;
  Object.assign(book.items[0],{at:sent-123,text:"Should disappear"});
  writeFileSync(file,JSON.stringify(book));
  os.srv = await start(os.box,os.env);
  assert.equal((await os.api.get(base)).status,200);
  assert.equal((await item(os,link,msg)).removed,true);
  assert.deepEqual(holding(os.data,"Should disappear"),[]);
});

test("S6 N3 pending removal reports identity after key change even on fresh requests", async t => {
  const {os,link} = await guest(t);
  const body = {operation:randomUUID(),text:"Mist"};
  const row = (await os.api.post(path(link)+"/text-once",body)).data.item;
  await undo(os,link,row.id);
  await stop(os.srv);
  const links = linksFile(os);
  links.links[0].state = "keyChanged";
  writeFileSync(join(os.data,"messages","links.json"),JSON.stringify(links));
  os.srv = await start(os.box,os.env);
  for (const r of [await item(os,link,row.id),(await undo(os,link,row.id)).item,
    (await os.api.post(path(link)+"/text-result",body)).data.item])
    assert.deepEqual(r.undo,{state:"failed",reason:"identity"});
});

test("N3 text send and lookup include the current offer", async t => {
  const {os,link} = await guest(t);
  const body = {operation:randomUUID(),text:"Fog"};
  for (const route of ["/text-once","/text-result"])
    assert.equal((await os.api.post(path(link)+route,body)).data.item.undo?.state,"available");
});


test("M2 a stale box waits through renewal and queued sweeps do not rewrite files", async t => {
  const {os,link,inbox,peer} = await guest(t,undoProbe);
  const row = await send(os,link,"Stone");
  await stop(os.srv);
  const state = linksFile(os);
  state.links[0].boxes[0].createdAt -= 38*day;
  const links = join(os.data,"messages","links.json");
  writeFileSync(links,JSON.stringify(state));
  os.srv = await start(os.box,os.env);
  const answer = await undo(os,link,row.id);
  assert.equal(answer.item.undo.state,"waiting");
  assert.equal((await item(os,link,row.id)).undo.state,"waiting");
  const before = statSync(links).mtimeMs;
  await sweepAt(os,Date.now()+61000);
  assert.equal(statSync(links).mtimeMs,before);
  const box = mc.signBox(peer.sign,{id:mc.newId(12),pub:mc.boxPair().pub,createdAt:Date.now()});
  await inbox({box,n:100});
  assert.ok(outFile(os,link).items.find((o:any)=>o.urgent).env);
  assert.equal((await item(os,link,row.id)).undo.state,"waiting");
});

test("M5 upgrade merges earlier guard files and drops every operation digest", async t => {
  const {os,link} = await guest(t);
  const ids = [];
  for (const text of ["North","West"]) {
    const sent = (await os.api.post(path(link)+"/text-once",{operation:randomUUID(),text})).data.item;
    ids.push(sent.id);
    await undo(os,link,sent.id);
  }
  await stop(os.srv);
  const folder = markers(os), guard = marker(os);
  const book = JSON.parse(readFileSync(bookPath(os,link),"utf8"));
  for (const f of readdirSync(folder)) rmSync(join(folder,f));
  for (const row of book.items) {
    const digest = createHash("sha256").update(JSON.stringify([link,row.id])).digest("hex");
    writeFileSync(join(folder,"undo-"+digest+".json"),JSON.stringify({
      link,peer:guard.peer,owner:guard.owner,dir:row.dir,undo:row.undo,operation:row.operation,
    }));
  }
  // A first restore can predate the link itself. Migrate the guard then
  // too, and keep the evidence for a later restore of the conversation.
  const links = join(os.data,"messages","links.json"), saved = linksFile(os);
  writeFileSync(links,JSON.stringify({...saved,links:[]}));
  os.srv = await start(os.box,os.env);
  assert.equal((await os.api.get(base)).status,200);
  assert.equal(readdirSync(folder).length,1);
  await stop(os.srv);
  writeFileSync(links,JSON.stringify(saved));
  os.srv = await start(os.box,os.env);
  assert.equal((await thread(os,link)).items.length,2);
  assert.equal(readdirSync(folder).length,1);
  assert.deepEqual(marker(os).entries.map((g:any)=>g.undo.msg).sort(),ids.sort());
  assert.equal(holding(folder,"operation").length,0);
  await stop(os.srv);
  writeFileSync(join(folder,readdirSync(folder)[0]),"{");
  os.srv = await start(os.box,os.env);
  assert.equal((await os.api.get(base)).status,503);
});

test("N2 a take-back during a preview says nothing was kept", async t => {
  const {os,link} = await guest(t);
  const url = "https://example.test/fog";
  const row = await send(os,link,url);
  await stop(os.srv);
  const {useSandbox} = await import("./helpers.ts");
  useSandbox(os.box);
  process.env.BWOS_PREVIEWS = "off";
  process.env.BWOS_TOKEN = randomUUID();
  const {previewLink,phoneMessages} = await import("../server/messages.ts");
  const pending = previewLink(link,row.id,{url});
  const check = assert.rejects(pending,/That message was taken back, so nothing was kept\./);
  const result = await phoneMessages({method:"POST",path:"/people/"+link+"/items/"+row.id+"/undo",
    body:{operation:randomUUID()}},new AbortController().signal,"test");
  assert.equal((result.value as any).status,"accepted");
  await check;
});
