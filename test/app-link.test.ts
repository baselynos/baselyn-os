// A link into this OS on a phone: "Open in Baselyn" on the page the phone's browser landed on, the sign-in that goes on to
// what was tapped, and the links agents are given once the app knows them (a link an agent sent in
// another app opened the browser's sign-in, and what was tapped was gone).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { CARRIER, askedOf, carried, inApp } from "../src/lib/app-link.ts";

const at = (q: string, places?: Parameters<typeof inApp>[1]) => inApp(new URLSearchParams(q), places);

test("a link names the same place in the app: a chat, a Crew page or the one thing in it, a project", () => {
  assert.equal(at("crew=chat&profile=vulcan&session=20261230_101500_ab12cd"), "bruceworks://agent/vulcan");
  assert.equal(at("crew=approvals"), "bruceworks://area/approvals");
  assert.equal(at("crew=channel&channel=ch-0123abcd"), "bruceworks://area/channels?path=ch-0123abcd");
  assert.equal(at(`crew=schedules&job=${encodeURIComponent("hermes/daily look/1")}`), `bruceworks://area/schedules?path=${encodeURIComponent("job/hermes/daily%20look%2F1")}`);
  assert.equal(at("crew=skills&profile=jade"), "bruceworks://area/skills?path=agent%2Fjade");
  assert.equal(at("project=x&ref=p_0123456789abcdef&file=Kit%2Fa.html"), "bruceworks://area/projects?path=p%2Fp_0123456789abcdef");
  // an add-on's own link, where it says its phone page shows it
  const places = [{ key: "thing", feature: "things", max: 10, phone: "play/" }, { key: "other", feature: "others", max: 10 }];
  assert.equal(at("thing=a-1", places), "bruceworks://area/things?path=play%2Fa-1");
  assert.equal(at("thing=../../x", places), "bruceworks://area/things");
  assert.equal(at("other=a-1", places), null);
});

test("a place the app has no screen for is not offered, and nothing odd gets into the address", () => {
  for (const q of ["", "view=settings", "ws=2&file=a.html", "crew=roster", "crew=constructor", "project=x", "project=x&ref=..%2Fx"]) assert.equal(at(q), null, q);
  assert.equal(at("crew=chat&profile=..%2Fx"), "bruceworks://area/crew");
  assert.equal(at("crew=channel&channel=javascript:1"), "bruceworks://area/channels");
});

test("the app's website carries a whole link behind the #, once", () => {
  assert.equal(carried("https://os.example.com/?crew=approvals"), `${CARRIER}#os.example.com/?crew=approvals`);
  assert.equal(carried("http://192.0.2.8:8790/?crew=approvals"), `${CARRIER}#http://192.0.2.8:8790/?crew=approvals`);
  assert.equal(carried(carried("https://os.example.com/?crew=approvals")), `${CARRIER}#os.example.com/?crew=approvals`);
  assert.equal(carried("/?project=x"), "/?project=x");
});

test("what the sign-in goes on to is only ever this OS's own front page", () => {
  assert.equal(askedOf("/?crew=approvals"), "/?crew=approvals");
  for (const bad of [null, "", "/", "/?", "//evil.example/?x", "https://evil.example/", "/os/logout", "/\\evil.example?x", "/?a\nSet-Cookie: x", "/?a b", '/?"><script>', "/?" + "a".repeat(2000)]) assert.equal(askedOf(bad), null, String(bad));
});

let box: Box, srv: Awaited<ReturnType<typeof start>>;
before(async () => { box = await sandbox(); srv = await start(box); });
after(() => stop(srv));
const signIn = (body: Record<string, string>) => fetch(box.base + "/os/login", { method: "POST", redirect: "manual", body: new URLSearchParams(body) });

test("a signed-out phone keeps the link through the sign-in", async () => {
  const link = "/?project=x&ref=p_0123456789abcdef&file=Kit%2Fa%20b.html";
  const out = await fetch(box.base + link, { redirect: "manual" });
  assert.equal(out.headers.get("location"), `/os/login?to=${encodeURIComponent(link)}`);
  const page = await (await fetch(box.base + out.headers.get("location"))).text();
  assert.match(page, /<input type=hidden name=to value="\/\?project=x&amp;ref=p_0123456789abcdef&amp;file=Kit%2Fa%20b\.html">/);
  const wrong = await signIn({ token: "nope", to: link });
  assert.equal(wrong.status, 401);
  assert.match(await wrong.text(), /name=to value="\/\?project=x/);
  assert.equal((await signIn({ token: TOKEN, to: link })).headers.get("location"), link);
  // anything but a link to this page goes to the front page, as it always did
  for (const to of ["https://evil.example/", "//evil.example", "/os/logout"]) assert.equal((await signIn({ token: TOKEN, to })).headers.get("location"), "/", to);
  assert.equal((await signIn({ token: TOKEN })).headers.get("location"), "/");
  assert.equal((await fetch(box.base + "/", { redirect: "manual" })).headers.get("location"), "/os/login");
  assert.ok(!(await (await fetch(`${box.base}/os/login?to=${encodeURIComponent("https://evil.example/")}`)).text()).includes("evil"));
});

test("the sign-in page offers the app only with Phones on, and only for a place the app has", async () => {
  const page = async (q: string) => (await fetch(`${box.base}/os/login?to=${encodeURIComponent(q)}`)).text();
  assert.ok(!(await page("/?crew=approvals")).includes("Open in Baselyn"), "Phones is off");
  assert.equal((await client(box).put("/os/api/features", { appLine: true })).status, 200);
  assert.match(await page("/?crew=approvals"), /<div class=app hidden><a href="bruceworks:\/\/area\/approvals">Open in Baselyn<\/a>/);
  assert.ok(!(await page("/?view=settings")).includes("Open in Baselyn"));
  assert.ok(!(await (await fetch(box.base + "/os/login")).text()).includes("Open in Baselyn"));
});

//
test("with App Links on, an agent's link opens on a phone whatever address the OS has, and none of them is Bruce's", async () => {
  for (const [hosts, before, carries] of [
    [(port: number) => ["box.tail1234.ts.net"], "https://box.tail1234.ts.net/?", "box.tail1234.ts.net/?"], // Tailscale's own name for it
    [(port: number) => [`127.0.0.1:${port}`, `localhost:${port}`], "/?", "http://127.0.0.1:PORT/?"], // the install command's: no web name
    [(port: number) => [`100.64.0.9:${port}`], "/?", "http://100.64.0.9:PORT/?"], // opened at its Tailscale number
    [(port: number) => [], "/?", "http://127.0.0.1:PORT/?"],
  ] as const) {
    const own = await sandbox(), root = join(own.dir, "Projects");
    mkdirSync(join(root, "Alpha", "Docs"), { recursive: true });
    writeFileSync(join(root, "Alpha", "Docs", "plan.md"), "# Plan\n");
    configure(own, (c) => { c.projects = { roots: [{ path: root, kind: "mine" }] }; c.allowedHosts = hosts(own.port); });
    const up = await start(own);
    try {
      const link = async () => (await (await fetch(`${own.base}/os/api/agent/projects/alpha/files/latest?n=1`, { headers: { authorization: `Bearer ${AGENT_KEY}` } })).json()).files[0].link as string;
      assert.ok((await link()).startsWith(before + "project=alpha&ref=p_"), await link());
      assert.equal((await client(own).put("/os/api/features", { appLine: true, appLinks: true })).status, 200);
      const sent = await link();
      assert.ok(sent.startsWith(`${CARRIER}#${carries.replace("PORT", String(own.port))}project=alpha&ref=p_`), sent);
      assert.ok(!sent.includes("bruceworks.net"), sent);
    } finally { await stop(up); }
  }
});
