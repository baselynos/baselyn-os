// Demo mode is recorded for the website and YouTube, so nothing real may reach the screen while it's on
// (AGENTS.md "Demo mode"). This guards the two halves that can regress quietly:
// 1. the sample data: every route lib/demo-api.ts answers, scanned for anything that looks real — LAN addresses,
//    NAS / home paths, Hermes folders, real client and people's names;
// 2. the plumbing: unknown reads stay hidden, every write is refused, and no view builds a server file URL or opens a
//    socket without going through the demo-aware helpers.
import "./bruce-page.ts"; // The owner's own OS, as his server writes it into the page: before anything from src/
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { DEMO_SAMPLE_GETS, demoConfig, demoRoute } from "../src/lib/demo-api.ts";
import { demoDevices, demoNotices } from "../src/lib/demo.ts";
import { DEMO_PROJECT_CHATS, DEMO_PROJECTS } from "../src/lib/demo-projects.ts";
import { artSvg } from "../src/lib/demo-art.ts";
import { getFeatures, setFeatures } from "../src/lib/instance.ts";

setFeatures({ ...getFeatures(), school: true, pages: true, music: true, family: true, appLine: true, projectRepoInvites: true, projectAi: true, securityCheck: true, messages: true }); // School, Pages, Messages, GitHub repo invites, Open in ChatGPT or Claude and Security Check start off (Family is absent without a calendar); their samples are checked with them on

// What real data looks like. The house's own names (its clients, leads, bids and hosts) are kept beside its config in
// deploy/vm/demo-guard-real.json ({ "what it is": "pattern" }), which the core release leaves out; add a client or a
// person there the day they appear in the OS. Without it only the general checks run.
const HOUSE_REAL = resolve(import.meta.dirname, "../deploy/vm/demo-guard-real.json");
const REAL: [string, RegExp][] = [
  ["a LAN address", /\b(192\.168|10\.10|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+/],
  ["a Tailscale address", /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+/],
  ["a NAS or home path", /\/mnt\/|\/home\/[a-z]|\/Users\/[a-z]|truenas/i],
  ["a Hermes folder", /~\/\.hermes|\.hermes\//],
  ["an email address", /[\w.+-]+@(gmail|icloud|outlook|yahoo)\.\w+/i],
  ...(existsSync(HOUSE_REAL) ? Object.entries(JSON.parse(readFileSync(HOUSE_REAL, "utf8")) as Record<string, string>) : [])
    .map(([what, re]): [string, RegExp] => [what, new RegExp(re, "i")]),
];
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out); }
  return out;
}
const leaks = (where: string, v: unknown) =>
  strings(v).flatMap((s) => REAL.filter(([, re]) => re.test(s)).map(([what]) => `${where}: ${what} in “${s.slice(0, 100)}”`));

test("every demo route answers, with nothing real in it", () => {
  const found: string[] = [];
  for (const path of DEMO_SAMPLE_GETS) {
    const r = demoRoute("GET", path);
    assert.equal(r.status, 200, `${path} should have a sample (got ${r.status})`);
    found.push(...leaks(path, r.json ?? r.body));
  }
  found.push(...leaks("config", demoConfig()), ...leaks("notices", demoNotices), ...leaks("devices", demoDevices));
  found.push(...leaks("projects", DEMO_PROJECTS), ...leaks("project chats", DEMO_PROJECT_CHATS));
  assert.deepEqual(found, []);
});

test("sample art is drawn, never fetched", () => {
  for (const seed of ["Inbox/Apollo/op01-thumb-a.png", "motion/de000001/renders/v2.jpg", "anything"]) {
    const svg = artSvg(seed);
    assert.match(svg, /^<svg /);
    assert.doesNotMatch(svg.replace(/ xmlns="[^"]+"/, ""), /href=|url\((?!#)|<image|https?:\/\//, "a sample picture must not load anything");
  }
  const r = demoRoute("GET", "/os/api/library/thumb?path=Inbox%2FBruce%2Fsomething.png&w=360");
  assert.equal(r.type, "image/svg+xml");
});

test("anything without a sample stays hidden, and nothing is ever written", () => {
  for (const path of ["/os/api/jot", "/os/api/finance/overview", "/os/api/vault/default", "/os/api/files/list?ws=0&path=", "/os/api/doc?path=%2Fx.md",
    "/os/api/content/storage", "/os/api/some-route-added-later", "/os/api/content/not-a-demo-project", "/os/api/rooms/real-room", "/os/api/school/assignments/a12345", "/os/api/pages/abcdefghijkl"]) {
    const r = demoRoute("GET", path);
    assert.equal(r.status, 404, path);
    assert.match(String((r.json as any)?.error), /Hidden in demo mode/, path);
  }
  for (const [m, path] of [["POST", "/os/api/app-line/pair"], ["POST", "/os/api/app-line/waiting/sample-waiting-phone"], ["DELETE", "/os/api/app-line/pair/sample-panel"], ["DELETE", "/os/api/app-line/devices/sample-phone"], ["POST", "/os/api/studio/generate"], ["POST", "/os/api/tts"], ["POST", "/os/api/library/upload?folder=Inbox"], ["PUT", "/os/api/content/demo-op02/script"],
    ["PATCH", "/os/api/content/x/demo-x1"], ["DELETE", "/os/api/ig/demo-ig1"], ["POST", "/os/api/comms/default/sessions/demo-mira-1/stream"], ["POST", "/os/api/spotify/control"],
    ["POST", "/os/api/approvals/x/decide"], ["POST", "/os/api/pty"], ["POST", "/os/api/youtube/jobs"], ["PUT", "/os/api/vault/default/vars"],
    ["POST", "/os/api/pages"], ["PATCH", "/os/api/pages/dmstart00001"], ["POST", "/os/api/pages/import"], ["POST", "/os/api/pages/school"], ["POST", "/os/api/pages/music"], ["DELETE", "/os/api/pages/trash"],
    ["POST", "/os/api/school/sync"], ["PUT", "/os/api/school/canvas"], ["POST", "/os/api/school/assignments/demo-a1/submit"], ["POST", "/os/api/school/assignments/demo-a1/work?name=x.pdf"], ["PATCH", "/os/api/school/assignments/demo-a1"]]) {
    const r = demoRoute(m, path);
    assert.equal(r.status, 423, `${m} ${path} must be refused`);
    assert.equal(r.pass, undefined);
  }
  // the only things that reach the server: the tab's presence (so no push lands on the recording machine) and which
  // push device this browser is (ids and hashes only; the sandbox strips the rest)
  assert.equal(demoRoute("POST", "/os/api/notify/presence").pass, true);
  assert.equal(demoRoute("GET", "/os/api/notify/settings").pass, "devices");
});

// ── the plumbing, read from the source ──
const SRC = resolve(import.meta.dirname, "../src");
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : []; });
const all = files(SRC).map((p) => ({ rel: relative(SRC, p), text: readFileSync(p, "utf8") }));

test("sockets and streams are opened only where demo mode is handled", () => {
  const bad = all.filter((f) => /new (WebSocket|EventSource)\(/.test(f.text) && !/s\.demo|isDemo\(|demoNet\(/.test(f.text)).map((f) => f.rel);
  assert.deepEqual(bad, [], "a view that opens a socket must not open it in demo mode (lib/demo-mode.ts)");
});

test("server file URLs go through the demo-aware helpers", () => {
  // <img src>, <video>, <a href> skip fetch, so a URL built by hand would show a real file in demo mode. These few are
  // in views demo mode hides, or point at a demo id the server doesn't have.
  const ALLOWED = new Set([
    "components/DocDrawer.tsx", // the document drawer: a placeholder in demo mode
    "views/files.tsx", // Files: a placeholder in demo mode
    "views/projects.tsx", // a project's Web pages: demo projects have none
    "views/content/instagram.tsx", // the export ZIP link: a demo post id the server doesn't have
  ]);
  const raw = all.filter((f) => /(src|href|poster)=\{`\/os\/|(src|href|poster)="\/os\//.test(f.text)).map((f) => f.rel);
  assert.deepEqual(raw.filter((r) => !ALLOWED.has(r)), [], "use assetUrl / thumbUrl / mediaUrl / contentFileUrl … from lib/api.ts");
});
