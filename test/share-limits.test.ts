// The share link's own limits (server/share-limits.ts; share page review round 2, 2026-12-09): every request counted
// against its visitor before the link is looked up, and against its link before any file is opened; the visitor read
// from X-Forwarded-For only past proxies the OS trusts (this machine, and config trustedProxies); a HEAD of the page
// answered from the link alone. And the sizes: a big project reloaded again and again, every visitor looking like one,
// never hears "too many". Every name and address here is made up.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import sharp from "sharp";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const EDGE = "192.0.2.1"; // the edge server in front of the bridge Caddy, as the OS sees it (config trustedProxies)
let box: Box, srv: ChildProcess, alpha = "", beta = "";

async function project(dir: string, name: string, files: number) {
  mkdirSync(join(dir, "Shared"), { recursive: true });
  writeFileSync(join(dir, "project.json"), JSON.stringify({ name }));
  for (let i = 0; i < files; i++) {
    const png = await sharp({ create: { width: 64, height: 40, channels: 3, background: { r: (i * 37) % 256, g: 90, b: 160 } } }).png().toBuffer();
    writeFileSync(join(dir, "Shared", `shot-${String(i + 1).padStart(2, "0")}.png`), png);
  }
}
const ask = async (b: Box, path: string, from?: string, method = "GET") => {
  const res = await fetch(b.base + path, { method, redirect: "manual", headers: from ? { "x-forwarded-for": from } : {} });
  await res.arrayBuffer();
  return res;
};

before(async () => {
  box = await sandbox();
  await project(join(box.dir, "Projects", "Alpha"), "Corner Bakery", 2);
  await project(join(box.dir, "Projects", "Beta"), "Harbor Street", 1);
  configure(box, (c) => {
    c.projects = { roots: [{ path: join(box.dir, "Projects"), kind: "client" }] };
    c.trustedProxies = [EDGE];
  });
  // small limits, to see them work (the real ones are sized below, on an OS of their own)
  srv = await start(box, { BWOS_SHARE_VISITOR_BURST: "20", BWOS_SHARE_VISITOR_RATE: "0.2", BWOS_SHARE_LINK_BURST: "100", BWOS_SHARE_LINK_RATE: "0.2" });
  const me = client(box);
  alpha = "/share/p/" + (await me.put("/os/api/projects/alpha/share", { enabled: true, showFiles: true })).data.token;
  beta = "/share/p/" + (await me.put("/os/api/projects/beta/share", { enabled: true, showFiles: true })).data.token;
});
after(async () => {
  if (srv) await stop(srv);
  if (box) rmSync(box.dir, { recursive: true, force: true });
});

test("each visitor is counted before the link is even looked up; another visitor isn't held up", async () => {
  // links that aren't links count too: a visitor guessing tokens runs out like anyone else
  for (let i = 0; i < 20; i++) assert.equal((await ask(box, `/share/p/${i.toString(16).padStart(32, "0")}`, "198.51.100.7")).status, 404);
  const turned = await ask(box, alpha, "198.51.100.7");
  assert.equal(turned.status, 429);
  assert.equal(turned.headers.get("retry-after"), "5");
  assert.equal(turned.headers.get("cache-control"), "private, no-store");
  assert.equal((await ask(box, alpha, "198.51.100.8")).status, 200, "a different visitor");
});

test("the visitor is read past trusted proxies only: a HEAD, a face, a stale preview all count; a made-up address on the left doesn't help", async () => {
  // twenty of anything: a HEAD of the page, the brand's face, a preview asked for by a version that doesn't match
  const kinds = [[alpha, "HEAD"], [alpha + "/fonts/body-400.woff2", "GET"], [alpha + "/preview/shot-01.png?v=000000000000", "GET"], [alpha + "/brand/logo", "HEAD"]] as const;
  for (let i = 0; i < 20; i++) { const [p, m] = pick(kinds, i); assert.notEqual((await ask(box, p, "203.0.113.5, 198.51.100.20", m)).status, 429, `${m} ${p}`); }
  // the same visitor, whatever they write further left: the right-most address no trusted proxy added is who they are
  assert.equal((await ask(box, alpha, "1.2.3.4, 198.51.100.20")).status, 429);
  // behind the edge (trusted): the visitor the edge saw, the same one with or without the edge in between
  for (let i = 0; i < 20; i++) assert.equal((await ask(box, alpha, `198.51.100.30, ${EDGE}`)).status, 200);
  assert.equal((await ask(box, alpha, "198.51.100.30")).status, 429);
  // an address that isn't trusted can't speak for anyone: every claim it makes is the same visitor (itself)
  assert.equal((await ask(box, alpha, `198.51.100.31, ${EDGE}, 203.0.113.99`)).status, 200);
});
const pick = <T,>(list: readonly T[], i: number) => list[i % list.length];

test("each link is counted too, before any file is opened: a link run hot is turned away, another link still answers", async () => {
  let refused = 0;
  for (let i = 0; i < 110; i++) if ((await ask(box, beta + "/files/shot-01.png", `198.51.101.${i}`)).status === 429) refused++;
  assert.ok(refused >= 5, `${refused} refused`);
  assert.equal((await ask(box, alpha, "198.51.102.1")).status, 200);
});

test("a HEAD of the page is answered from the link alone, with the page's own headers and nothing drawn", async () => {
  const [g, h] = [await ask(box, alpha, "198.51.103.1"), await ask(box, alpha, "198.51.103.1", "HEAD")];
  assert.deepEqual([g.status, h.status], [200, 200]);
  for (const name of ["content-type", "content-security-policy", "referrer-policy", "cache-control", "x-content-type-options"]) {
    assert.equal(h.headers.get(name), g.headers.get(name), name);
  }
});

test("a big project, reloaded twenty times in a row by what looks like one visitor, never hears too many", async () => {
  const b = await sandbox();
  try {
    await project(join(b.dir, "Projects", "Studio"), "Studio Reel", 27);
    configure(b, (c) => { c.projects = { roots: [{ path: join(b.dir, "Projects"), kind: "client" }] }; });
    const s2 = await start(b); // the real limits
    try {
      const page = "/share/p/" + (await client(b).put("/os/api/projects/studio/share", { enabled: true, showFiles: true, showTasks: true, showLinks: true })).data.token;
      const statuses: number[] = [];
      for (let view = 0; view < 20; view++) {
        const res = await fetch(b.base + page);
        statuses.push(res.status);
        const html = await res.text();
        // everything a browser loads for the page, each time (no-store: it keeps none): its pictures and faces, and every
        // card's preview (made or not yet)
        const loads = new Set([...html.matchAll(/(?:src|href)="(\/share\/p\/[^"]+\/(?:preview|brand|fonts)\/[^"]+)"/g), ...html.matchAll(/url\((\/share\/p\/[^)]+)\)/g)].map((m) => m[1].replaceAll("&amp;", "&")));
        for (let i = 1; i <= 27; i++) loads.add(`${page}/preview/shot-${String(i).padStart(2, "0")}.png`);
        statuses.push(...(await Promise.all([...loads].map((p) => ask(b, p)))).map((r) => r.status));
      }
      assert.ok(statuses.length > 20 * 28, `${statuses.length} requests`);
      assert.deepEqual(statuses.filter((s) => s === 429 || s === 503), [], "never too many, never busy");
    } finally { await stop(s2); }
  } finally { rmSync(b.dir, { recursive: true, force: true }); }
});
