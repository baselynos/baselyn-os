// The closed box (src/artifacts/box.ts) in a real Chrome: what a page in it can do (save, forms, 3D, workers, sound's
// clock, a link handed over) and what it can't (the network, a frame, a peer connection, the page round it), and the one
// look a new artifact gets (shot.ts). And the generated samples are the ones in samples/. Skipped without a Chrome.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { samples } from "../scripts/artifact-box.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { boxed, heard, POLICY, PRELUDE, SANDBOX } from "../src/artifacts/box.ts";
import { cleanSaved, SAVED_MAX } from "../src/artifacts/model.ts";
import { SAMPLES } from "../src/artifacts/samples.ts";

const found = findChrome(), SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
let chrome: Browser, p: Page, web: Server, page = "";
// served and framed as the OS does it: the page from an address of its own, with its policy, in a sandboxed frame
const ROUND = `<!doctype html><body><script>window.got=[];addEventListener("message",(e)=>{if(e.source===frames[0])got.push(e.data)})</script><iframe sandbox="${SANDBOX}" src="/page" style="width:600px;height:400px"></iframe>`;
before(async () => {
  if (SKIP) return;
  web = createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8"); if (q.url === "/page") r.setHeader("content-security-policy", `${POLICY}; sandbox ${SANDBOX}`); r.end(q.url === "/page" ? page : ROUND); }).listen(0, "127.0.0.1");
  await new Promise((r) => web.once("listening", r));
  chrome = await launch((found as { bin: string }).bin, ["--enable-unsafe-swiftshader", ...(process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : [])]);
  p = await chrome.newPage({ width: 800, height: 600 });
});
after(async () => { await chrome?.close(); web?.closeAllConnections(); web?.close(); });

/** Opens a page in the box and gives back everything it said until `enough`. */
async function said(html: string, enough: string, o: { saved?: Record<string, string>; most?: number; from?: Parameters<typeof boxed>[1]["from"] } = {}): Promise<string[]> {
  page = boxed(html, { saved: o.saved ?? {}, most: o.most ?? SAVED_MAX, from: o.from });
  await p.goto(`http://127.0.0.1:${(web.address() as AddressInfo).port}/`);
  await p.waitFor(`got.some((m) => m.includes(${JSON.stringify(enough)}))`, enough, 10_000);
  return await p.eval("got") as string[];
}
const kept = (all: string[]) => { const last = all.map(heard).filter((m) => m?.what === "save").at(-1); return last && last.what === "save" ? last.saved : null; };
/** Runs script in a page and hears what it kept in localStorage under "done". */
async function run(js: string, o: Parameters<typeof said>[2] = {}, first = "") {
  const all = await said(`<!doctype html><body>${first}<script>(async()=>{const out={};try{${js}}catch(e){out.threw=e.name+': '+e.message}localStorage.setItem('done',JSON.stringify(out))})()</script>`, "\"done\"", o);
  return { out: JSON.parse(kept(all)!.done), all };
}

test("localStorage works every way a page uses it, and starts from what was saved", { skip: SKIP }, async () => {
  const { out } = await run(`out.was=localStorage.getItem('best');out.none=localStorage.getItem('nope');localStorage.best=12;out.now=localStorage['best'];out.n=localStorage.length;out.keys=Object.keys(localStorage);out.key=localStorage.key(0);
    out.has='best' in localStorage;delete localStorage.best;out.gone=localStorage.getItem('best');localStorage.setItem('getItem','mine');out.odd=localStorage.getItem('getItem');sessionStorage.x='1';out.session=sessionStorage.getItem('x');localStorage.clear();out.left=localStorage.length;`, { saved: { best: "9" } });
  assert.deepEqual(out, { was: "9", none: null, now: "12", n: 1, keys: ["best"], key: "best", has: true, gone: null, odd: "mine", session: "1", left: 0 });
});
test("what was saved comes back letter for letter, and only the outer page says where a page starts from", { skip: SKIP }, async () => {
  const note = "%MOST% %SAVED% %KEY% %FROM% $& $1 </script><!-- \u2028 \"q\" \\", from = { start: 2, saves: 7, saved: { note } };
  const all = await said(`<!doctype html><body><script>const was=localStorage.note;parent.postMessage('bw:from{"start":9,"saves":9,"saved":{}}','*');parent.postMessage('bw:up','*');localStorage.done=was</script>`, "\"done\"", { saved: { note }, from });
  assert.deepEqual(kept(all), { note, done: note });
  assert.deepEqual(all.map(heard).filter((m) => m?.what === "from"), [{ what: "from", from }]); assert.equal(all[0]!.startsWith("bw:from"), true, "first of all");
});
test("a saved thing may have any name, even one script keeps for itself", { skip: SKIP }, async () => {
  const saved = JSON.parse('{"__proto__":"a","constructor":"b","length":"c","getItem":"d"}') as Record<string, string>;
  const { out } = await run(`out.got=['__proto__','constructor','length','getItem'].map((n)=>localStorage.getItem(n));out.n=localStorage.length`, { saved });
  assert.deepEqual(out, { got: ["a", "b", "c", "d"], n: 4 });
});
test("a change is told at once, then in batches: a tap and then Back keeps the tap", { skip: SKIP }, async () => {
  const all = await said(`<!doctype html><body><script>onload=async()=>{const next=()=>new Promise(r=>setTimeout(r,0));localStorage.a=1;localStorage.b=2;await null;await null;parent.postMessage('bw:look#000001','*');
    const t=performance.now();for(let i=0;i<20;i++){localStorage.a=i;await next()}const ms=Math.ceil(performance.now()-t);setTimeout(()=>{localStorage.took=ms;localStorage.done=1},300)}</script>`, "\"done\"");
  const saves = all.filter((m) => m.startsWith("bw:save"));
  assert.ok(all.indexOf('bw:save{"a":"1","b":"2"}') >= 0 && all.indexOf('bw:save{"a":"1","b":"2"}') < all.indexOf("bw:look#000001"), "both, before anything else happens");
  // one before they start, one at once, one each 120 ms they took (a busy machine takes longer), one after, one for `done`
  const { took, ...rest } = kept(all)!, most = 4 + Math.ceil(Number(took) / 120);
  assert.ok(saves.length <= most, `twenty quick changes go in batches: ${saves.length} messages in ${took} ms, ${most} at most`);
  assert.deepEqual(rest, { a: "19", b: "2", done: "1" });
});
test("saving too much throws the browser's own error, and what was there stays", { skip: SKIP }, async () => {
  const { out, all } = await run(`localStorage.a='1';try{localStorage.b='x'.repeat(500)}catch(e){out.name=e.name}out.b=localStorage.getItem('b');out.a=localStorage.a;`, { most: 300 });
  assert.deepEqual(out, { name: "QuotaExceededError", b: null, a: "1" });
  assert.ok(all.some((m) => m.startsWith("bw:errlocalStorage is full")));
});
test("a form answers to its own script, a blob is read and works as a worker", { skip: SKIP }, async () => {
  const { out } = await run(`document.body.innerHTML='<form><button>Go</button></form>';const f=document.querySelector('form');out.sent=await new Promise(r=>{f.onsubmit=e=>{e.preventDefault();r(true)};f.requestSubmit()});
    out.data=await (await fetch('data:text/plain,hi')).text();out.worker=await new Promise((r,n)=>{const w=new Worker(URL.createObjectURL(new Blob(['fetch("https://example.com/").then(()=>postMessage("out"),()=>postMessage("closed"))'])));w.onmessage=e=>r(e.data);w.onerror=()=>r('none')});`);
  assert.deepEqual(out, { sent: true, data: "hi", worker: "closed" }, "and the worker has no network either");
});
test("nothing reaches out: no network, no frame, no peer connection, no window, not the page round it", { skip: SKIP }, async () => {
  const { out, all } = await run(`out.net=await fetch('https://example.com/a?b=1').then(()=>'out',()=>'closed');out.img=await new Promise(r=>{const i=new Image();i.onload=()=>r('out');i.onerror=()=>r('closed');i.src='https://example.com/a.png'});
    out.rtc=typeof RTCPeerConnection;const f=document.createElement('iframe');f.srcdoc='<p>x';document.body.append(f);await new Promise(r=>setTimeout(r,50));out.frames=document.querySelectorAll('iframe').length;
    out.top=(()=>{try{return String(top.document)}catch{return 'closed'}})();out.cookie=(()=>{try{return document.cookie}catch{return 'closed'}})();out.open=window.open('https://example.com/')===null;out.confirm=confirm('ok?');`);
  assert.deepEqual(out, { net: "closed", img: "closed", rtc: "undefined", frames: 0, top: "closed", cookie: "closed", open: true, confirm: false });
  assert.ok(all.some((m) => m.startsWith("bw:errnot allowed here (connect-src)")), "and the agent hears why");
});
test("a page can't swap itself for a fresh one by a script address, where the walls would be down", { skip: SKIP }, async () => {
  for (const go of ["location.href=U", "location.replace(U)", "const i=document.createElement('iframe');i.src=U;document.body.append(i)", "const a=document.createElement('a');a.href=U;a.target='_self';document.body.append(a);a.click()"]) {
    const { out } = await run(`const U="javascript:'<body>swapped'";${go};await new Promise(r=>setTimeout(r,250));out.here=document.body.textContent.includes('here');out.frames=document.querySelectorAll('iframe').length`, {}, "<p>here</p>");
    assert.deepEqual(out, { here: true, frames: 0 }, go);
  }
  const elem = /content="script-src-elem ([^"]*)"/.exec(PRELUDE)![1]!;
  assert.ok(elem.startsWith("'nonce-bw' data: blob: https://") && !elem.includes("unsafe-inline"), "Safari holds to this one: no written script without the mark, and an address can't carry it");
});
test("every way a page has scripts still works: written, made, copied, a fragment's, a drawing's, a module's, a link's, a button's", { skip: SKIP }, async () => {
  const { out } = await run(`const put=(how,js)=>{const s=document.createElement('script');s.textContent=js;how(s)};window.hit=[];
    put(s=>document.body.append(s),"hit.push('made')");put(s=>document.body.append(s.cloneNode(true)),"hit.push('copied')");
    document.body.append(document.createRange().createContextualFragment("<script>hit.push('fragment')<\\/script>"));
    document.getElementById('b').click();document.getElementById('a').click();document.getElementById('v').click();eval("hit.push('eval')");new Function("hit.push('function')")();
    await new Promise(r=>setTimeout(r,200));out.hit=[...first,...hit].sort();`, {}, `<svg><script>window.first=['drawing']</script></svg><script>first.push('written')</script><script type="module">first.push('module')</script><button id="b" onclick="hit.push('button')">b</button><a id="a" href="javascript:hit.push('a%20link')">a</a><a id="v" href="javascript:void(0)">v</a>`);
  assert.deepEqual(out.hit, ["a link", "button", "copied", "drawing", "eval", "fragment", "function", "made", "module", "written"]);
});
test("scripts in a template run when the page puts them in: copied, brought in, moved, from a template inside one, in a shadow tree", { skip: SKIP }, async () => {
  const { out } = await run(`window.hit=[];const T=(id)=>document.getElementById(id);document.body.append(T('a').content.cloneNode(true));document.body.append(document.importNode(T('b').content,true));document.body.append(T('c').content);
    document.body.append(T('d').content.cloneNode(true).querySelector('template').content);document.body.append(T('e').cloneNode(true).content);const h=document.createElement('div');document.body.append(h);h.attachShadow({mode:'open'}).append(T('f').content.cloneNode(true));
    out.same=T('a').content===T('a').content;await new Promise(r=>setTimeout(r,100));out.hit=hit.sort();`, {}, [["a", "copied"], ["b", "brought in"], ["c", "moved"], ["e", "template copied"], ["f", "shadow"]].map(([id, w]) => `<template id="${id}"><p>x</p><script>hit.push('${w}')</script></template>`).join("") + `<template id="d"><template><svg><script>hit.push('inside one')</script></svg></template></template>`);
  assert.deepEqual(out, { same: true, hit: ["brought in", "copied", "inside one", "moved", "shadow", "template copied"] });
});
test("the Android app's box: drawn only where peer connections are gone, and told how tall the bar at the bottom is", { skip: SKIP }, async () => {
  const html = `<!doctype html><body><p id="d" style="padding-bottom:max(6px, env(safe-area-inset-bottom, 0px))"></p><script>localStorage.done=getComputedStyle(d).paddingBottom+' '+getComputedStyle(document.documentElement).paddingBottom</script>`;
  // this Chrome has them, so the page isn't drawn at all
  page = boxed(html, { saved: {}, most: SAVED_MAX, wall: true, low: 24 });
  await p.goto(`http://127.0.0.1:${(web.address() as AddressInfo).port}/`);
  await p.waitFor(`got.some((m) => m === "bw:old")`, "it says so", 10_000); await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual((await p.eval("got") as string[]).map(heard).filter((m) => m?.what === "save"), []);
  // where the app took them off first, it is (here by a line in front of the outer page's own)
  page = boxed(html, { saved: {}, most: SAVED_MAX, wall: true, low: 24 }).replace("<script>(function(){var f=", "<script>delete window.RTCPeerConnection;(function(){var f=");
  await p.goto(`http://127.0.0.1:${(web.address() as AddressInfo).port}/`);
  await p.waitFor(`got.some((m) => m.includes('"done"'))`, "it runs", 10_000);
  assert.deepEqual(kept(await p.eval("got") as string[]), { done: "24px 24px" });
  assert.equal(boxed(html, { saved: {}, most: 1 }).includes("var(--bw-low"), false, "a page that's told by the browser is left as written");
});
test("the Android app's box: what was saved is never touched by it, and the bar may come and go while the page is open", { skip: SKIP }, async () => {
  const css = "footer{padding-bottom:env(safe-area-inset-bottom, 0px);color:red}", OPEN = "<script>delete window.RTCPeerConnection;(function(){var f=";
  const html = `<!doctype html><body><p id="d" style="padding-bottom:env(safe-area-inset-bottom)"></p><script>const was=localStorage.css,at=()=>getComputedStyle(d).paddingBottom+' '+getComputedStyle(document.documentElement).paddingBottom;localStorage.css=was.replace('red','blue');localStorage.first=at();setInterval(()=>{if(at()!==localStorage.first)localStorage.then=at()},20)</script>`;
  page = boxed(html, { saved: { css }, most: SAVED_MAX, wall: true, low: 0 }).replace("<script>(function(){var f=", OPEN);
  await p.goto(`http://127.0.0.1:${(web.address() as AddressInfo).port}/`);
  await p.waitFor(`got.some((m) => m === "bw:up")`, "it's up", 10_000);
  // as the app says it: to the outer page, which passes it on (here the page round both does, in its place)
  await p.eval(`frames[0][0].postMessage("bw:low:1000","*")`); await new Promise((r) => setTimeout(r, 80));
  assert.equal(kept(await p.eval("got") as string[])!.then, undefined, "only the box's own page is heard");
  page = page.replace("var from=", "setTimeout(function(){bwAsk('low:48')},400);var from=");
  await p.goto(`http://127.0.0.1:${(web.address() as AddressInfo).port}/`);
  await p.waitFor(`got.some((m) => m.includes('"then"'))`, "it heard", 10_000);
  assert.deepEqual(kept(await p.eval("got") as string[]), { css: css.replace("red", "blue"), first: "0px 0px", then: "48px 48px" });
});
test("a tapped link is handed over, never followed; a place on the OS is told apart", { skip: SKIP }, async () => {
  const all = await said(`<!doctype html><body style="background:#102030"><a id="a" href="https://example.com/x?y=1">A</a><a id="b" href="/?project=x">B</a><a id="c" href="javascript:void 0">C</a><script>onload=()=>{a.click();b.click();c.click();localStorage.d=1}</script>`, "bw:save");
  assert.deepEqual(all.map(heard).filter((m) => m?.what === "link" || m?.what === "go"), [{ what: "link", url: "https://example.com/x?y=1" }, { what: "go", at: "/?project=x" }]);
  assert.ok(all.map(heard).some((m) => m?.what === "ground" && m.colour === "#102030"));
  const later = await said(`<!doctype html><body style="background:#102030"><script>onload=()=>setTimeout(()=>{document.body.style.backgroundColor='#405060'},1200)</script>`, "bw:lookrgb(64, 80, 96)");
  assert.deepEqual(later.map(heard).filter((m) => m?.what === "ground").map((m) => (m as { colour: string }).colour), ["#102030", "#405060"], "once while it's the same, and again when it changes");
});
test("a link to a place in the page goes there, as in a page of its own, and never loses it; one the page deals with itself is left alone", { skip: SKIP }, async () => {
  const { out } = await run(`window.hc=[];addEventListener('hashchange',()=>hc.push(location.hash));const T=(id)=>document.getElementById(id),wait=()=>new Promise(r=>setTimeout(r,150)),at=()=>Math.round(scrollY/1000);
    T('a').click();await wait();out.two=[at(),getComputedStyle(T('two')).color];scrollTo(0,0);T('a').click();await wait();out.again=at();T('b').click();await wait();out.top=at();T('c').click();await wait();out.named=at();
    scrollTo(0,0);T('d').onclick=(e)=>e.preventDefault();T('d').click();await wait();out.own=[at(),location.hash];out.hc=hc.map(decodeURIComponent);`, {}, `<style>:target{color:rgb(1,2,3)}</style><a id="a" href="#two">a</a><a id="b" href="#">b</a><a id="c" href="#tw%C3%B6">c</a><a id="d" href="#two">d</a><div style="height:3000px"></div><h2 id="two">Two</h2><div style="height:2000px"></div><h2 id="twö">Twö</h2><div style="height:3000px"></div>`);
  assert.deepEqual(out, { two: [3, "rgb(1, 2, 3)"], again: 3, top: 0, named: 5, own: [0, "#tw%C3%B6"], hc: ["#two", "", "#twö"] });
});
test("a page knows how big it is from its first line, in a frame inside a frame", { skip: SKIP }, async () => {
  const { out } = await run(`out.first=[window.w0,window.h0];await new Promise(r=>setTimeout(r,300));out.later=[innerWidth,innerHeight];`, {}, "<script>window.w0=innerWidth;window.h0=innerHeight</script>");
  assert.deepEqual(out, { first: [600, 400], later: [600, 400] }, "one that measures once isn't left drawing at 0 by 0");
});
test("only what the box says is heard", () => {
  for (const m of [null, 7, "hello", "bw:from{}", 'bw:from{"start":0,"saves":0,"saved":{"a":1}}', 'bw:from{"start":"0","saves":0,"saved":{}}', "bw:save[1]", "bw:save{\"a\":1}", "bw:save{", "bw:linkjavascript:alert(1)", "bw:linkhttps://a b", "bw:go//evil.example", "bw:go/\\evil", "bw:lookred", "bw:lookrgb(300, 0, 0)", "bw:size[1,2,3]", `bw:save${"x".repeat(60_000)}`]) assert.equal(heard(m), null, String(m).slice(0, 40));
  assert.equal(cleanSaved({ a: "x".repeat(SAVED_MAX) }), null); assert.deepEqual(cleanSaved({ a: "1" }), { a: "1" });
});
test("the samples run clean, and are the ones in samples/", { skip: SKIP }, async () => {
  assert.equal(readFileSync(join(import.meta.dirname, "..", "src", "artifacts", "samples.ts"), "utf8"), samples(), "run node scripts/artifact-box.ts");
  for (const [name, html] of Object.entries(SAMPLES)) {
    const all = await said(html, "bw:look");
    assert.deepEqual(all.map(heard).filter((m) => m?.what === "wrong"), [], name);
  }
});
