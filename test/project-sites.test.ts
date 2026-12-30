// Site previews (server/project-sites.ts, server/site-serve.ts): a built site in a project's Web/ folder runs on a web
// address of its own, for the owner from the project's Web tab and, for a set time, for the people on the project's
// share link. A throwaway OS answering at os.bruceworks.test (the owner) and projects.bruceworks.test (sharing only),
// each with its own pattern for site addresses, on domains of their own (harbor-previews.test, harbor-try.test). Every
// name here is made up; nothing reaches the internet.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { linkSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { bothHeaders, headerRules, headersFor, locate, parseHeaders, partsOf, plainPathOf, refusesFrames, send } from "../server/site-serve.ts";

const OS = "os.bruceworks.test", SHARE = "projects.bruceworks.test";
const OWNER_COOKIE = `bwos=${TOKEN}`;
const FAMILY = "family-token-" + "f".repeat(24);
let box: Box, srv: ChildProcess, project = "", api = "", harbor = "";
let sharePath = "";

type Answer = { status: number; body: Buffer; text: string; headers: IncomingMessage["headers"] };
/** One request with the Host header given (fetch can't set it). */
function raw(path: string, host: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<Answer>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: box.port, path, method: opts.method ?? "GET", headers: { host, ...opts.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { const body = Buffer.concat(chunks); resolve({ status: res.statusCode ?? 0, body, text: body.toString("utf8"), headers: res.headers }); });
    });
    req.on("error", reject);
    req.end(opts.body);
  });
}
const owner = (path: string, opts: { method?: string; body?: unknown; host?: string; headers?: Record<string, string> } = {}) =>
  raw(path, opts.host ?? OS, {
    method: opts.method, body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    headers: { cookie: OWNER_COOKIE, ...(opts.body === undefined ? {} : { "content-type": "application/json", origin: `https://${opts.host ?? OS}` }), ...opts.headers },
  });
const json = (a: Answer) => JSON.parse(a.text);
const hostOf = (url: string) => new URL(url).host;
/** Follow a `go` answer to the site's own address: its host, and the pass cookie it hands out. */
async function openSite(location: string) {
  const to = new URL(location);
  const opened = await raw(to.pathname + to.search, to.host);
  const set = String(opened.headers["set-cookie"]?.[0] ?? "");
  return { host: to.host, opened, set, cookie: set.split(";")[0] };
}
const ownerGo = async (folder: string) => (await owner(`${api}/sites/go?folder=${encodeURIComponent(folder)}`)).headers.location ?? "";
const site = (host: string, path: string, cookie: string, opts: { method?: string; headers?: Record<string, string> } = {}) =>
  raw(path, host, { method: opts.method, headers: { cookie, ...opts.headers } });

before(async () => {
  box = await sandbox();
  harbor = join(box.dir, "work", "Harbor Street Bakery");
  const web = join(harbor, "Web"), one = join(web, "harbor-site");
  mkdirSync(join(one, "assets"), { recursive: true });
  mkdirSync(join(one, "media"), { recursive: true });
  mkdirSync(join(one, "menu"), { recursive: true });
  mkdirSync(join(one, ".well-known"), { recursive: true });
  mkdirSync(join(harbor, "Shared"), { recursive: true });
  mkdirSync(join(harbor, "Private"), { recursive: true });
  writeFileSync(join(harbor, "project.json"), JSON.stringify({ name: "Harbor Street Bakery" }));
  writeFileSync(join(harbor, "Private", "ledger.txt"), "PRIVATE-LEDGER-WORDS");
  writeFileSync(join(one, "index.html"), '<!doctype html><title>Harbor Street</title><link rel="stylesheet" href="/assets/site.css"><script type="module" src="/assets/app.mjs"></script><h1>HARBOR-HOME</h1>');
  writeFileSync(join(one, "about.html"), "<!doctype html><h1>HARBOR-ABOUT</h1>");
  writeFileSync(join(one, "404.html"), "<!doctype html><h1>HARBOR-LOST</h1>");
  writeFileSync(join(one, "menu", "index.html"), "<!doctype html><h1>HARBOR-MENU</h1>");
  writeFileSync(join(one, "assets", "site.css"), "h1{color:teal}");
  writeFileSync(join(one, "assets", "app.mjs"), "export const ready = true;");
  writeFileSync(join(one, "assets", "app.js"), "window.ready = true;");
  writeFileSync(join(one, "assets", "type.woff2"), Buffer.from("wOF2-made-up"));
  writeFileSync(join(one, "site.webmanifest"), JSON.stringify({ name: "Harbor Street" }));
  writeFileSync(join(one, "media", "tune.mp3"), Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251)));
  writeFileSync(join(one, "media", "clip.mp4"), Buffer.from("made-up-video-bytes"));
  writeFileSync(join(one, ".well-known", "security.txt"), "Contact: nobody\n");
  writeFileSync(join(one, ".env"), "SECRET=HIDDEN-ENV-WORDS");
  writeFileSync(join(one, "notes.docx"), "NOT-A-WEB-FILE");
  writeFileSync(join(one, "_headers"), [
    "/*", "  Content-Security-Policy: default-src 'self'; upgrade-insecure-requests", "  Referrer-Policy: no-referrer",
    "  Set-Cookie: planted=1", "  Location: https://elsewhere.example.test/", "/assets/*", "  Cross-Origin-Resource-Policy: same-origin", "",
  ].join("\n"));
  symlinkSync(join(harbor, "Private", "ledger.txt"), join(one, "ledger.txt"));
  linkSync(join(harbor, "Private", "ledger.txt"), join(one, "copy.txt"));
  symlinkSync(join(harbor, "Private"), join(one, "private"));
  // a site whose own headers refuse to be shown inside another page
  mkdirSync(join(web, "guarded"), { recursive: true });
  writeFileSync(join(web, "guarded", "index.html"), "<!doctype html><h1>GUARDED-HOME</h1>");
  writeFileSync(join(web, "guarded", "_headers"), "/*\n  Content-Security-Policy: default-src 'self'; frame-ancestors 'none'\n  X-Frame-Options: DENY\n");
  // not sites: a lone page, a folder with no index.html, a folder that is a link
  writeFileSync(join(web, "single.html"), "<!doctype html><h1>SINGLE</h1>");
  mkdirSync(join(web, "no-index"), { recursive: true });
  writeFileSync(join(web, "no-index", "page.html"), "<!doctype html>");
  symlinkSync(join(harbor, "Private"), join(web, "linked"));
  configure(box, (c) => {
    c.allowedHosts = [OS];
    c.projects = {
      roots: [{ path: join(box.dir, "work"), kind: "client" }], shareBaseUrl: `https://${SHARE}`,
      siteAddresses: { [OS]: "*.harbor-previews.test", [SHARE]: "*.harbor-try.test" },
    };
  });
  srv = await start(box, { BWOS_USERS: `kira:family:${FAMILY}` });
  project = (await client(box).get("/os/api/projects")).data.projects.find((p: any) => p.name === "Harbor Street Bakery").id;
  api = `/os/api/projects/${project}`;
});
after(async () => { await stop(srv); });

// ── The file rules, asked directly ────────────────────────
test("paths: only plain names inside the folder", () => {
  assert.deepEqual(partsOf("/assets/app.js"), { parts: ["assets", "app.js"], folder: false });
  assert.deepEqual(partsOf("/menu/"), { parts: ["menu"], folder: true });
  assert.deepEqual(partsOf("/.well-known/security.txt")?.parts, [".well-known", "security.txt"]);
  for (const bad of ["/../config.json", "/a/../../b", "/%2e%2e/x", "/a%2fb", "/a%5cb", "/.env", "/.git/config", "/a/.hidden", "/_headers", "/_redirects", "/a%00b", "/%E0%A4%A", "relative"])
    assert.equal(partsOf(bad), null, bad);
});
test("the site's own _headers: a short list of headers, as the site wrote them", () => {
  const read = parseHeaders("# a note\n/*\n  X-Frame-Options: DENY\n  Set-Cookie: a=b\n  Content-Security-Policy: default-src 'self'; upgrade-insecure-requests\n/app/*\n  Cross-Origin-Opener-Policy: same-origin\n  Service-Worker-Allowed: /\n  Transfer-Encoding: chunked\n");
  const rules = read.rules;
  assert.equal(read.whole, true);
  const top = headersFor(rules, "/", true), app = headersFor(rules, "/app/sw.js", true);
  assert.equal(top["x-frame-options"], "DENY");
  assert.equal(top["set-cookie"], undefined);
  assert.equal(app["cross-origin-opener-policy"], "same-origin");
  assert.equal(app["service-worker-allowed"], undefined); // (a preview registers no service worker)
  assert.equal(app["transfer-encoding"], undefined);
  assert.match(top["content-security-policy"], /upgrade-insecure-requests/);
  // on this machine's own plain-http address the upgrade would break every file: left out there, and only there
  assert.doesNotMatch(headersFor(rules, "/", false)["content-security-policy"], /upgrade-insecure-requests/);
  // a path is tested the way it's written once decoded, so a path spelled another way gets the same headers
  assert.equal(plainPathOf("/%61pp/sw.js"), "/app/sw.js");
  assert.equal(plainPathOf("/app/"), "/app/");
  assert.equal(plainPathOf("/"), "/");
  assert.equal(plainPathOf("/../x"), null);
  assert.equal(headersFor(rules, plainPathOf("/%61pp/sw.js")!, true)["cross-origin-opener-policy"], "same-origin");
  // patterns: the rest of the path, one part, a star inside a part
  const fit = (pattern: string, path: string) => headersFor(parseHeaders(`${pattern}\n  X-Frame-Options: DENY\n`).rules, path)["x-frame-options"] === "DENY";
  for (const [pattern, path, want] of [
    ["/*", "/", true], ["/*", "/a/b/c.js", true], ["/assets/*", "/assets/app.js", true], ["/assets/*", "/assets/x/y.js", true], ["/assets/*", "/assetsx/app.js", false],
    ["/assets/*", "/assets", false], ["/*.js", "/app.js", true], ["/*.js", "/a/b.js", true], ["/*.js", "/app.css", false], ["/blog/:slug", "/blog/hello", true],
    ["/blog/:slug", "/blog/hello/more", false], ["/blog/:slug/*", "/blog/hello/more/x", true], ["/a*c/d", "/abc/d", true], ["/a*c/d", "/ab/c/d", false],
    ["/about", "/about", true], ["/about", "/about/", false], ["/", "/", true], ["/", "/x", false],
  ] as const) assert.equal(fit(pattern, path), want, `${pattern} on ${path}`);
  // a pattern written to make matching slow isn't a rule at all, and a long path costs nothing
  assert.deepEqual(parseHeaders("/*a*a*a*a*a*a*a*b\n  X-Frame-Options: DENY\n"), { rules: [], whole: false });
  const slow = parseHeaders(Array.from({ length: 100 }, (_, i) => `/a*a/:x/*${"a".repeat(i % 7)}b\n  X-Frame-Options: DENY`).join("\n")).rules;
  const began = Date.now();
  for (let i = 0; i < 200; i++) headersFor(slow, "/" + "a".repeat(1900) + "/x/" + "a".repeat(60));
  assert.ok(Date.now() - began < 500, `200 long paths against 100 rules took ${Date.now() - began} ms`);

  // a file this can't take in whole says so (what was left out may have been the site's frame guard): a rule past
  // the count, a frame rule too long to keep; a header it never takes (Set-Cookie) doesn't count
  assert.equal(parseHeaders(Array.from({ length: 101 }, (_, i) => `/p${i}\n  Referrer-Policy: no-referrer`).join("\n")).whole, false);
  assert.equal(parseHeaders(`/*\n  Content-Security-Policy: default-src 'self' ${"https://a.example.test ".repeat(300)}; frame-ancestors 'none'\n`).whole, false);
  assert.equal(parseHeaders(`/*\n  Referrer-Policy: ${"x".repeat(5000)}\n  Set-Cookie: a=b\n`).whole, true);
  // a page reached by two paths ("/" is "/index.html") gets the rules written for either
  assert.deepEqual(bothHeaders({ "x-frame-options": "DENY", "referrer-policy": "no-referrer" }, { "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'" }),
    { "x-frame-options": "DENY", "referrer-policy": "no-referrer", "content-security-policy": "frame-ancestors 'none'" });
  assert.equal(bothHeaders({ "content-security-policy": "default-src 'self'" }, { "content-security-policy": "frame-ancestors 'none'" })["content-security-policy"], "default-src 'self', frame-ancestors 'none'");

  // does the site refuse to be shown inside a page? (the page's host, and how it was opened when that's known)
  const page = "os.bruceworks.test";
  assert.equal(refusesFrames(top, page, "https"), true);
  assert.equal(refusesFrames({ "content-security-policy": "default-src 'self'; frame-ancestors 'none'" }, page, "https"), true);
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors 'self'" }, page, "https"), true);
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors https://os.bruceworks.test" }, page, "https"), false);
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors https://os.bruceworks.test" }, page, "http"), true);
  // (not known for sure how the page was opened: only a site that lets it in either way is framed)
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors https://os.bruceworks.test" }, page, null), true);
  // (a source with no scheme means the site's own scheme: an https site lets in the https page only)
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors os.bruceworks.test" }, page, null), true);
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors os.bruceworks.test" }, page, "https"), false);
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors os.bruceworks.test" }, page, "http"), true);
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors os.bruceworks.test" }, page, "http", false), false);
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors *.bruceworks.test" }, page, "https"), false);
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors https://*.bruceworks.test http://*.bruceworks.test" }, page, null), false);
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors *" }, page, null), false);
  assert.equal(refusesFrames({ "content-security-policy": "frame-ancestors https://elsewhere.example.test" }, page, "https"), true);
  assert.equal(refusesFrames({ "content-security-policy": "default-src 'self', frame-ancestors 'none'" }, page, "https"), true);
  assert.equal(refusesFrames({ "x-frame-options": "SAMEORIGIN" }, page, "https"), true);
  assert.equal(refusesFrames({ "content-security-policy": "default-src 'self'" }, page, null), false);
  assert.equal(refusesFrames({}, page, null), false);
});
test("finding a file: index pages, the slash, /about, the site's own 404, nothing outside", () => {
  const root = join(harbor, "Web", "harbor-site");
  const file = (path: string) => { const f = locate(root, path); if (f.kind === "file") f.file.close(); return f.kind === "file" ? `${f.status} ${f.path}` : f.kind === "redirect" ? `-> ${f.location}` : "missing"; };
  assert.equal(file("/"), "200 /index.html");
  assert.equal(file("/menu/"), "200 /menu/index.html");
  assert.equal(file("/menu"), "-> /menu/");
  assert.equal(locate(root, "/menu", "?a=1").kind === "redirect" && (locate(root, "/menu", "?a=1") as any).location, "/menu/?a=1");
  assert.equal(file("/about"), "200 /about.html");
  assert.equal(file("/assets/app.mjs"), "200 /assets/app.mjs");
  for (const gone of ["/nope", "/nope/", "/.env", "/notes.docx", "/ledger.txt", "/copy.txt", "/private/ledger.txt", "/_headers", "/../Private/ledger.txt", "/%2e%2e/%2e%2e/config.json", "/index.html/"])
    assert.equal(file(gone), "404 /404.html", gone);
  assert.deepEqual([headerRules(root).rules.length, headerRules(root).whole], [2, true]);
});
test("a file that gets shorter while it's being sent: the answer is cut off, never left waiting for the rest", async () => {
  const dir = realpathSync(join(box.dir, "work")), path = join(dir, "long.mp4"), size = 3_000_000;
  writeFileSync(path, Buffer.alloc(size, 7));
  const server = createServer((req, res) => {
    const found = locate(dir, "/long.mp4");
    if (found.kind !== "file") return void res.end();
    truncateSync(path, 1_000); // after its length was promised
    send(req, res, found.file, 200, { "content-type": found.type });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const port = (server.address() as { port: number }).port;
    const how = await new Promise<string>((done) => {
      const timer = setTimeout(() => done("still waiting"), 5_000);
      const req = request({ host: "127.0.0.1", port, path: "/long.mp4" }, (res) => {
        let got = 0;
        res.on("data", (chunk: Buffer) => { got += chunk.length; });
        const end = (word: string) => { clearTimeout(timer); done(`${word} ${res.headers["content-length"]} ${got < size ? "short" : "whole"}`); };
        res.on("end", () => end(res.complete ? "ended" : "cut off"));
        res.on("error", () => end("cut off"));
        res.on("close", () => end(res.complete ? "ended" : "cut off"));
      });
      req.on("error", () => { clearTimeout(timer); done("cut off before an answer"); });
      req.end();
    });
    assert.equal(how, `cut off ${size} short`);
  } finally { server.close(); }
});

// ── The owner ─────────────────────────────────────────────
test("the Web tab's list: folders with an index.html, and whether each can be shown in a frame", async () => {
  const seen = json(await owner(`${api}/sites`));
  assert.deepEqual(seen.sites.map((s: any) => [s.folder, s.frames, s.state]), [["guarded", false, "off"], ["harbor-site", true, "off"]]);
  assert.equal(seen.ready, true);
  assert.equal(seen.shareOn, false);
  assert.equal(seen.shareReady, true);
  // opened on a name with no pattern for it (this machine's own): the list is the same, previews aren't ready there
  const local = (await client(box).get(`${api}/sites`)).data;
  assert.equal(local.ready, false);
  assert.equal((await client(box).get(`${api}/sites/go?folder=harbor-site`)).status, 409);
});
test("only the owner's own sign-in: no agent key, no key with the cookie, nobody signed out", async () => {
  for (const headers of [{ authorization: `Bearer ${AGENT_KEY}` }, { authorization: `Bearer ${AGENT_KEY}`, cookie: OWNER_COOKIE }, { authorization: "", cookie: OWNER_COOKIE }]) {
    for (const [method, path] of [["GET", `${api}/sites`], ["GET", `${api}/sites/go?folder=harbor-site`], ["PUT", `${api}/sites/run`]] as const) {
      const r = await raw(path, OS, { method, headers: { ...headers, "content-type": "application/json", origin: `https://${OS}` }, body: method === "PUT" ? '{"folder":"harbor-site","hours":1}' : undefined });
      assert.ok(r.status === 403 || r.status === 401, `${method} ${path} ${JSON.stringify(Object.keys(headers))}: ${r.status}`);
      assert.equal(r.headers.location, undefined);
    }
  }
  assert.notEqual((await raw(`${api}/sites/go?folder=harbor-site`, OS)).status, 303);
  // a folder that isn't a site: a lone page, no index.html, a link, a way out
  for (const folder of ["single.html", "no-index", "linked", "..", "../Private", "harbor-site/assets", ""])
    assert.equal((await owner(`${api}/sites/go?folder=${encodeURIComponent(folder)}`)).status, 404, folder);
});

test("a site runs on an address of its own, and only for a browser that was handed a pass", async () => {
  const location = await ownerGo("harbor-site");
  const to = new URL(location);
  assert.match(to.host, /^[a-f0-9]{20}\.harbor-previews\.test$/);
  assert.equal(to.protocol, "https:");
  assert.equal(to.pathname, "/__bwos/open");
  // the name alone opens nothing: not the page, not a file, and nothing says whose it is
  for (const path of ["/", "/assets/app.js", "/media/tune.mp3", "/about"]) {
    const r = await raw(path, to.host);
    assert.equal(r.status, 401, path);
    assert.doesNotMatch(r.text, /HARBOR|Harbor|Bruce|window\.ready/);
    assert.equal(r.headers["cache-control"], "no-store");
  }
  const { host, opened, set, cookie } = await openSite(location);
  assert.equal(opened.status, 303);
  assert.equal(opened.headers.location, "/");
  assert.match(set, /^__Host-bwos-site-o=o\.[a-z0-9]+\.[A-Za-z0-9_-]+; Path=\/; HttpOnly; Max-Age=43200; SameSite=None; Secure; Partitioned$/);
  const home = await site(host, "/", cookie);
  assert.equal(home.status, 200);
  assert.match(home.text, /HARBOR-HOME/);
  assert.equal(home.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(home.headers["x-content-type-options"], "nosniff");
  assert.equal(home.headers["cache-control"], "no-store");
  // a second site has a name of its own, and one site's pass opens no other
  const other = await openSite(await ownerGo("guarded"));
  assert.notEqual(other.host, host);
  assert.equal((await site(other.host, "/", cookie)).status, 401);
  assert.match((await site(other.host, "/", other.cookie)).text, /GUARDED-HOME/);
  // the same site keeps its name
  assert.equal(hostOf(await ownerGo("harbor-site")), host);
});

test("the way in: a grant is for one site, once made a minute, and can't be made up", async () => {
  const location = await ownerGo("harbor-site"), to = new URL(location), grant = to.searchParams.get("k")!;
  const guarded = new URL(await ownerGo("guarded"));
  const tries: [string, string, number][] = [
    [guarded.host, `/__bwos/open?k=${grant}`, 403], // another site's grant
    [to.host, `/__bwos/open?k=${grant.slice(0, -2)}xx`, 403],
    [to.host, `/__bwos/open?k=${grant.replace(/^o\./, "s.")}`, 410], // no test run is open, so nothing shared opens
    [to.host, "/__bwos/open?k=o.zzzzzzzz.AAAAAAAAAAAA.AAAA", 403],
    [to.host, "/__bwos/open", 404], [to.host, "/__bwos/open?k=", 404], [to.host, "/__bwos/open?k=x.y.z", 404], [to.host, "/__bwos/other", 404], [to.host, "/__bwos", 404],
  ];
  for (const [host, path, status] of tries) {
    const r = await raw(path, host);
    assert.equal(r.status, status, path);
    assert.equal(r.headers["set-cookie"], undefined);
  }
  // a pass that was made up, cut short or meant for the shared kind
  const { host, cookie } = await openSite(location);
  const value = cookie.split("=")[1];
  for (const bad of ["__Host-bwos-site-o=o.zzzzzz.AAAA", cookie.slice(0, -3), cookie.replace("=o.", "=s."), `__Host-bwos-site-s=${value}`, `__Host-bwos-site-s=${value.replace(/^o\./, "s.")}`, `bwos-site-o=${value}`, `__Host-bwos-site=${value}`, OWNER_COOKIE]) {
    const r = await site(host, "/", bad);
    assert.ok(r.status === 401 || r.status === 410, `${bad.slice(0, 30)}: ${r.status}`);
    assert.doesNotMatch(r.text, /HARBOR/);
  }
  // a name that fits the pattern with no site behind it, and names that only look close
  for (const name of ["0123456789abcdef0123.harbor-previews.test", "nope.harbor-previews.test", "0123456789ABCDEF0123.harbor-previews.test"]) {
    const r = await raw("/", name);
    assert.equal(r.status, 404, name);
    assert.match(r.text, /Preview not found/);
  }
  // (not site addresses at all: names this OS doesn't answer at)
  for (const name of ["harbor-previews.test", "a.b.harbor-previews.test", "x.harbor-previews.test:8443", "harbor-previews.test.evil.example.test"])
    assert.equal((await raw("/", name)).status, 403, name);
});

test("the files: types, parts of a file for audio and video, folders, /about, the site's own 404", async () => {
  const { host, cookie } = await openSite(await ownerGo("harbor-site"));
  const get = (path: string, headers?: Record<string, string>, method?: string) => site(host, path, cookie, { headers, method });
  const types: [string, string][] = [
    ["/assets/app.js", "text/javascript; charset=utf-8"], ["/assets/app.mjs", "text/javascript; charset=utf-8"], ["/assets/site.css", "text/css; charset=utf-8"],
    ["/assets/type.woff2", "font/woff2"], ["/site.webmanifest", "application/manifest+json"], ["/media/tune.mp3", "audio/mpeg"], ["/media/clip.mp4", "video/mp4"],
    ["/.well-known/security.txt", "text/plain; charset=utf-8"],
  ];
  for (const [path, type] of types) {
    const r = await get(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers["content-type"], type, path);
  }
  // a part of a file
  const whole = readFileSync(join(harbor, "Web", "harbor-site", "media", "tune.mp3"));
  const full = await get("/media/tune.mp3");
  assert.equal(full.headers["accept-ranges"], "bytes");
  assert.equal(full.headers["content-length"], "1000");
  assert.ok(full.body.equals(whole));
  const part = await get("/media/tune.mp3", { range: "bytes=100-199" });
  assert.equal(part.status, 206);
  assert.equal(part.headers["content-range"], "bytes 100-199/1000");
  assert.equal(part.headers["content-length"], "100");
  assert.ok(part.body.equals(whole.subarray(100, 200)));
  const tail = await get("/media/tune.mp3", { range: "bytes=-50" });
  assert.equal(tail.headers["content-range"], "bytes 950-999/1000");
  assert.ok(tail.body.equals(whole.subarray(950)));
  const rest = await get("/media/tune.mp3", { range: "bytes=990-" });
  assert.equal(rest.headers["content-range"], "bytes 990-999/1000");
  const past = await get("/media/tune.mp3", { range: "bytes=2000-3000" });
  assert.equal(past.status, 416);
  assert.equal(past.headers["content-range"], "bytes */1000");
  // (several ranges at once, or anything that isn't a range: the whole file)
  assert.equal((await get("/media/tune.mp3", { range: "bytes=0-1,5-6" })).status, 200);
  assert.equal((await get("/media/tune.mp3", { range: "lines=1-2" })).status, 200);
  for (const headers of [undefined, { range: "bytes=0-0" }, { range: "bytes=5000-" }]) {
    const head = await get("/media/tune.mp3", headers, "HEAD");
    assert.equal(head.status, 200, JSON.stringify(headers));
    assert.equal(head.headers["content-length"], "1000");
    assert.equal(head.headers["content-range"], undefined);
    assert.equal(head.body.length, 0);
  }
  // (nothing here to compare an If-Range with, so the part a browser holds may be stale: the whole file)
  const ifRange = await get("/media/tune.mp3", { range: "bytes=100-199", "if-range": '"abc"' });
  assert.equal(ifRange.status, 200);
  assert.equal(ifRange.body.length, 1000);
  const one = await get("/media/tune.mp3", { range: "bytes=0-0" });
  assert.equal(one.status, 206);
  assert.equal(one.body.length, 1);
  assert.equal((await get("/media/tune.mp3", { range: "bytes=999-5000" })).headers["content-range"], "bytes 999-999/1000");
  // an empty file is an empty file
  writeFileSync(join(harbor, "Web", "harbor-site", "assets", "empty.css"), "");
  const empty = await get("/assets/empty.css", { range: "bytes=0-10" });
  assert.equal(empty.status, 200);
  assert.equal(empty.headers["content-length"], "0");
  // a preview registers no service worker: the script a browser fetches to register one is refused
  const worker = await get("/assets/app.js", { "service-worker": "script" });
  assert.equal(worker.status, 403);
  assert.doesNotMatch(worker.text, /window\.ready/);
  assert.equal((await get("/assets/app.js")).status, 200);
  // folders and pages
  const slash = await get("/menu?table=4");
  assert.equal(slash.status, 308);
  assert.equal(slash.headers.location, "/menu/?table=4");
  assert.match((await get("/menu/")).text, /HARBOR-MENU/);
  assert.match((await get("/about")).text, /HARBOR-ABOUT/);
  assert.match((await get("/about.html")).text, /HARBOR-ABOUT/);
  const lost = await get("/no/such/page");
  assert.equal(lost.status, 404);
  assert.match(lost.text, /HARBOR-LOST/);
  // nothing outside the folder, nothing hidden, nothing that isn't a web file
  for (const path of ["/.env", "/notes.docx", "/_headers", "/ledger.txt", "/copy.txt", "/private/ledger.txt", "/..%2fPrivate%2fledger.txt", "/%2e%2e%2f%2e%2e%2fconfig.json", "/assets/..%2f..%2f..%2fPrivate/ledger.txt", "/a%00b"]) {
    const r = await get(path);
    assert.equal(r.status, 404, path);
    assert.doesNotMatch(r.text, /PRIVATE-LEDGER|HIDDEN-ENV|NOT-A-WEB|Content-Security-Policy/, path);
  }
  for (const path of ["/../Private/ledger.txt", "/assets/../../Private/ledger.txt", "/%2e%2e/Private/ledger.txt"]) {
    const r = await get(path);
    assert.ok(r.status === 400 || r.status === 404, `${path}: ${r.status}`);
    assert.doesNotMatch(r.text, /PRIVATE-LEDGER/, path);
  }
  // view only
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) assert.equal((await get("/", undefined, method)).status, 405, method);
});

test("the site's own headers are kept; nothing else it writes there is sent", async () => {
  const { host, cookie } = await openSite(await ownerGo("harbor-site"));
  const home = await site(host, "/", cookie), asset = await site(host, "/assets/app.js", cookie);
  assert.equal(home.headers["content-security-policy"], "default-src 'self'; upgrade-insecure-requests");
  assert.equal(home.headers["referrer-policy"], "no-referrer");
  assert.equal(home.headers["set-cookie"], undefined);
  assert.equal(home.headers.location, undefined);
  assert.equal(home.headers["cross-origin-resource-policy"], undefined);
  assert.equal(asset.headers["cross-origin-resource-policy"], "same-origin");
  // the same file by a path spelled another way: the same headers (a site's own rules can't be stepped around)
  for (const path of ["/%61ssets/app.js", "/assets/%61pp.js", "/assets/app%2Ejs"]) {
    const r = await site(host, path, cookie);
    if (r.status !== 200) continue; // (an encoded dot is refused before it gets here)
    assert.equal(r.headers["cross-origin-resource-policy"], "same-origin", path);
    assert.equal(r.headers["content-security-policy"], "default-src 'self'; upgrade-insecure-requests", path);
  }
  assert.equal((await site(host, "/%61ssets/app.js", cookie)).status, 200);
  const guarded = await openSite(await ownerGo("guarded"));
  const page = await site(guarded.host, "/", guarded.cookie);
  assert.equal(page.headers["x-frame-options"], "DENY");
  assert.match(String(page.headers["content-security-policy"]), /frame-ancestors 'none'/);
});

test("nothing of the OS is on a site's address, and a previewed site gets nothing from the OS", async () => {
  const { host, cookie } = await openSite(await ownerGo("harbor-site"));
  // the OS's own doors, asked for on the site's address with the owner's sign-in cookie added: the site's 404 page
  for (const path of ["/os/login", "/os/api/me", "/os/api/projects", `${api}/sites`, "/share/p/abc", "/os/api/bridge/v1/project", "/os/api/bridge/v1/site-address/ask?domain=" + host, "/os/connect/abc", "/os/preview/abc/x"]) {
    const r = await site(host, path, `${cookie}; ${OWNER_COOKIE}`);
    assert.equal(r.status, 404, path);
    assert.match(r.text, /HARBOR-LOST/, path);
    const bare = await raw(path, host, { headers: { cookie: OWNER_COOKIE } });
    assert.equal(bare.status, 401, path);
    assert.doesNotMatch(bare.text, /"owner"|projects|Harbor/, path);
  }
  // no sockets there
  const socket = await new Promise<string>((resolve) => {
    const sock = connect(box.port, "127.0.0.1", () => sock.write(`GET /os/pty/abc HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nCookie: ${OWNER_COOKIE}\r\n\r\n`));
    let got = "";
    sock.on("data", (d) => (got += d));
    sock.on("close", () => resolve(got));
    sock.on("error", () => resolve(got));
    setTimeout(() => sock.destroy(), 1500);
  });
  assert.doesNotMatch(socket, /101/);
  // a page on a site's address asking the OS (or a share address) for anything: refused, signed in or not
  const from = `https://${host}`;
  assert.equal((await owner("/os/api/me")).status, 200);
  for (const headers of [{ origin: from }, { referer: `${from}/menu/` }, { origin: from, referer: `${from}/` }, { origin: from.toUpperCase() }, { referer: `${from}:443/x` }]) {
    for (const path of ["/os/api/me", `${api}/sites`, `${api}/sites/go?folder=harbor-site`, "/", "/os/logout"]) {
      const r = await owner(path, { headers });
      assert.equal(r.status, 403, `${path} ${JSON.stringify(headers)}`);
      assert.equal(r.headers.location, undefined);
      assert.equal(r.headers["set-cookie"], undefined);
    }
    assert.equal((await raw("/share/p/abc", SHARE, { headers })).status, 403);
  }
  // (previews are on a domain of their own here: what the OS's other neighbours ask for is as before)
  for (const headers of [{ "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" }, { "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate" },
    { "sec-fetch-site": "same-site", "sec-fetch-mode": "cors", origin: "https://docs.bruceworks.test" }, { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" }, { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" }])
    assert.equal((await owner("/os/api/me", { headers })).status, 200, JSON.stringify(headers));
});

test("only the OS's own page opens a preview or signs out: another site can't send the browser to do it", async () => {
  const go = `${api}/sites/go?folder=harbor-site`;
  for (const from of ["same-origin", "none"]) assert.equal((await owner(go, { headers: { "sec-fetch-site": from, "sec-fetch-dest": "iframe" } })).status, 303, from);
  assert.equal((await owner(go)).status, 303); // (a client that doesn't say, as before)
  for (const from of ["same-site", "cross-site"]) {
    const r = await owner(go, { headers: { "sec-fetch-site": from, "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" } });
    assert.equal(r.status, 403, from);
    assert.equal(r.headers.location, undefined);
    assert.match(json(r).error, /Web tab/);
    const out = await owner("/os/logout", { headers: { "sec-fetch-site": from, "sec-fetch-mode": "navigate" } });
    assert.equal(out.status, 303);
    assert.equal(out.headers["set-cookie"], undefined, `${from}: still signed in`);
  }
  // a browser too old to say where it's asking from still names the page (Referer, Origin): only this OS's own counts
  for (const headers of [{ referer: "https://elsewhere.example.test/page" }, { origin: "https://elsewhere.example.test" }, { origin: "null" }] as Record<string, string>[]) {
    assert.equal((await owner(go, { headers })).status, 403, JSON.stringify(headers));
    assert.equal((await owner("/os/logout", { headers })).headers["set-cookie"], undefined, JSON.stringify(headers));
  }
  assert.equal((await owner(go, { headers: { referer: `https://${OS}/` } })).status, 303);
  // signing in is the sign-in page's own form: one sent from another site signs nobody in (a site can't make this
  // browser someone else's with a code of its own)
  const form = (headers: Record<string, string>) => raw("/os/login", OS, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: `token=${FAMILY}` });
  for (const from of ["cross-site", "same-site"]) assert.equal((await form({ "sec-fetch-site": from })).headers["set-cookie"], undefined, from);
  for (const from of ["same-origin", "none"]) assert.match(String((await form({ "sec-fetch-site": from })).headers["set-cookie"]), /^bwos=/, from);
  assert.match(String((await form({})).headers["set-cookie"]), /^bwos=/);
  // the project's lasting name: a page showing another folder under this id opens and lists nothing
  const ref = json(await owner(api)).ref ?? (await client(box).get("/os/api/projects")).data.projects.find((p: any) => p.id === project).ref;
  assert.match(ref, /^p_[a-f0-9]{16}$/);
  assert.equal((await owner(`${go}&ref=${ref}`)).status, 303);
  assert.equal((await owner(`${api}/sites?ref=${ref}`)).status, 200);
  for (const path of [`${go}&ref=p_0000000000000000`, `${api}/sites?ref=p_0000000000000000`, `${go}&ref=nope`]) {
    const r = await owner(path);
    assert.equal(r.status, 409, path);
    assert.equal(r.headers.location, undefined);
  }
  const run = await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", hours: 1, projectRef: "p_0000000000000000" } });
  assert.equal(run.status, 409);
});

test("a cookie planted in front of the sign-in doesn't sign the owner out, or turn their browser into someone else's", async () => {
  const who = async (cookie: string) => { const r = await raw("/os/api/me", OS, { headers: { cookie } }); return r.status === 200 ? json(r).role : r.status; };
  for (const cookie of [`bwos=planted; ${OWNER_COOKIE}`, `bwos=; ${OWNER_COOKIE}`, `bwos=%E0%A4%A; ${OWNER_COOKIE}`, `${OWNER_COOKIE}; bwos=planted`,
    `bwos=${FAMILY}; ${OWNER_COOKIE}`, `${OWNER_COOKIE}; bwos=${FAMILY}`]) assert.equal(await who(cookie), "owner", cookie);
  assert.equal(await who(`bwos=${FAMILY}`), "family");
  assert.equal(await who(`bwos=planted; bwos=${FAMILY}`), "family");
  for (const cookie of ["bwos=planted", "bwos=planted; bwos=other", "xbwos=" + TOKEN, ""]) assert.notEqual(await who(cookie), "owner", cookie);
});

// ── A test run, and the share page ────────────────────────
test("a test run needs the share link on; then the share page lists the site, for the time the owner picked", async () => {
  const off = await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", hours: 24 } });
  assert.equal(off.status, 409);
  assert.match(json(off).error, /share link/);
  const share = json(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showFiles: true, showTasks: true } }));
  sharePath = `/share/p/${share.token}`;
  assert.doesNotMatch((await raw(sharePath, SHARE)).text, /Sites to Test/);
  for (const bad of [{ folder: "harbor-site" }, { folder: "harbor-site", hours: 0 }, { folder: "harbor-site", hours: 1.5 }, { folder: "harbor-site", hours: 24 * 91 }, { folder: "harbor-site", hours: "24" }, { folder: "no-index", hours: 1 }, { hours: 1 }, []]) {
    const r = await owner(`${api}/sites/run`, { method: "PUT", body: bad });
    assert.ok(r.status === 400 || r.status === 404, `${JSON.stringify(bad)}: ${r.status}`);
  }
  const before = Date.now();
  const run = json(await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", hours: 24 } }));
  const mine = run.sites.find((s: any) => s.folder === "harbor-site");
  assert.equal(mine.state, "live");
  assert.ok(Math.abs(Date.parse(mine.until) - (before + 24 * 3_600_000)) < 60_000);
  assert.equal(run.sites.find((s: any) => s.folder === "guarded").state, "off");
  assert.equal(run.shareOn, true);

  const page = await raw(sharePath, SHARE);
  assert.equal(page.status, 200);
  assert.match(page.text, /Sites to Test/);
  assert.match(page.text, /Harbor site/);
  assert.doesNotMatch(page.text, /guarded/);
  const id = /\/site\/([a-f0-9]{20})"/.exec(page.text)?.[1] ?? "";
  assert.ok(id, "the site's link");
  // the share page opened on a name with no pattern for sites lists none (nothing there could open one)
  assert.doesNotMatch((await raw(sharePath, `127.0.0.1:${box.port}`)).text, /Sites to Test/);

  // its preview page: the frame and the screen sizes, a policy that lets exactly that one address in, and no script but
  // the one static file under the link (Share Portal Phase 2's review script: no inline script, style or handler)
  const view = await raw(`${sharePath}/site/${id}`, SHARE);
  assert.equal(view.status, 200);
  const scripts = view.text.match(/<script[^>]*>/gi) ?? [];
  assert.deepEqual(scripts, [`<script src="${sharePath}/preview.js" defer>`]);
  assert.match(view.text, /<script src="[^"]+"[^>]*><\/script>/);
  assert.ok(!/\sstyle=/i.test(view.text) && !/\son[a-z]+=/i.test(view.text));
  assert.match(view.text, new RegExp(`<iframe src="${sharePath}/site/${id}/go"`));
  for (const word of ["Phone", "Tablet", "Desktop", "Open Full Tab", "Open until"]) assert.match(view.text, new RegExp(word));
  const policy = String(view.headers["content-security-policy"]);
  assert.match(policy, new RegExp(`frame-src 'self' https://${id}\\.harbor-try\\.test(;|$)`));
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /script-src 'self';/);
  assert.doesNotMatch(policy, /unsafe|\*/);

  // the way in from the share page, and the site running for someone who isn't signed in to anything
  const go = await raw(`${sharePath}/site/${id}/go`, SHARE);
  assert.equal(go.status, 303);
  assert.equal(go.headers["referrer-policy"], "no-referrer");
  const to = new URL(go.headers.location!);
  assert.equal(to.host, `${id}.harbor-try.test`);
  const guest = await openSite(go.headers.location!);
  assert.match(guest.set, /^__Host-bwos-site-s=s\..*Max-Age=43200;/);
  assert.match((await site(guest.host, "/", guest.cookie)).text, /HARBOR-HOME/);
  assert.equal((await site(guest.host, "/media/tune.mp3", guest.cookie, { headers: { range: "bytes=0-9" } })).status, 206);
  // the same site answers on the owner's pattern only with the owner's pass, and the other way round: a grant and a
  // pass are for one address
  const mineLocation = await ownerGo("harbor-site"), mineToo = await openSite(mineLocation);
  assert.equal(mineToo.host, `${id}.harbor-previews.test`);
  assert.match((await site(mineToo.host, "/", mineToo.cookie)).text, /HARBOR-HOME/);
  const fresh = new URL(await ownerGo("harbor-site"));
  assert.equal((await raw(fresh.pathname + fresh.search, guest.host)).status, 403);
  assert.notEqual((await site(guest.host, "/", mineToo.cookie)).status, 200);
  assert.notEqual((await site(mineToo.host, "/", guest.cookie)).status, 200);
  // a browser holding both (the owner looking at their own share page) keeps both: neither takes the other's place
  assert.equal(mineToo.cookie.split("=")[0], "__Host-bwos-site-o");
  assert.equal(guest.cookie.split("=")[0], "__Host-bwos-site-s");
  assert.equal((await site(guest.host, "/", `${guest.cookie}; __Host-bwos-site-o=o.zzzz.AAAA`)).status, 200);
  // only GET; a site that isn't open isn't there; another project's link opens nothing
  assert.equal((await raw(`${sharePath}/site/${id}/go`, SHARE, { method: "POST", headers: { origin: `https://${SHARE}` } })).status, 405);
  const closed = new URL(await ownerGo("guarded")).host.split(".")[0];
  assert.equal((await raw(`${sharePath}/site/${closed}`, SHARE)).status, 410);
  assert.equal((await raw(`${sharePath}/site/${closed}/go`, SHARE)).status, 410);
  assert.equal((await raw(`${sharePath}/site/0123456789abcdef0123/go`, SHARE)).status, 410);
  assert.equal((await raw(`/share/p/${"a".repeat(share.token.length)}/site/${id}/go`, SHARE)).headers.location, undefined);
});

test("a site that refuses frames is offered in a tab of its own, never framed", async () => {
  const run = json(await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "guarded", hours: 1 } }));
  assert.equal(run.sites.find((s: any) => s.folder === "guarded").frames, false);
  const id = new URL(await ownerGo("guarded")).host.split(".")[0];
  const view = await raw(`${sharePath}/site/${id}`, SHARE);
  assert.equal(view.status, 200);
  assert.doesNotMatch(view.text, /<iframe/);
  assert.match(view.text, /opens in its own tab/);
  assert.match(view.text, new RegExp(`href="${sharePath}/site/${id}/go" target="_blank" rel="noopener"`));
  assert.doesNotMatch(String(view.headers["content-security-policy"]), /harbor-try\.test/);
  // and its own guard goes out untouched to the people it's shared with
  const guest = await openSite((await raw(`${sharePath}/site/${id}/go`, SHARE)).headers.location!);
  const page = await site(guest.host, "/", guest.cookie);
  assert.equal(page.headers["x-frame-options"], "DENY");
  assert.match(String(page.headers["content-security-policy"]), /frame-ancestors 'none'/);
});

test("a frame guard is never lost: one written for the page's own file, or in a headers file too big to read", async () => {
  const web = join(harbor, "Web");
  for (const [folder, headers] of [
    ["guard-index", "/index.html\n  X-Frame-Options: SAMEORIGIN\n"],
    ["guard-big", "/*\n  Content-Security-Policy: frame-ancestors 'none'\n" + "# a long note\n".repeat(6_000)],
    ["guard-odd", "/**/*\n  X-Frame-Options: DENY\n"],
  ]) {
    mkdirSync(join(web, folder), { recursive: true });
    writeFileSync(join(web, folder, "index.html"), `<!doctype html><h1>${folder}</h1>`);
    writeFileSync(join(web, folder, "_headers"), headers);
  }
  // a site that lets in the OS's https page only: framed there, never on a page opened another way (the browser says
  // how its page is open; the server can't always tell)
  mkdirSync(join(web, "guard-https"), { recursive: true });
  writeFileSync(join(web, "guard-https", "index.html"), "<!doctype html><h1>guard-https</h1>");
  writeFileSync(join(web, "guard-https", "_headers"), `/*\n  Content-Security-Policy: frame-ancestors https://${OS}\n`);
  const framed = async (how: string) => json(await owner(`${api}/sites${how}`)).sites.find((s: any) => s.folder === "guard-https").frames;
  assert.deepEqual([await framed("?https=1"), await framed("?https=0")], [true, false]);
  const seen = json(await owner(`${api}/sites`));
  for (const folder of ["guard-index", "guard-big", "guard-odd"]) assert.equal(seen.sites.find((s: any) => s.folder === folder).frames, false, folder);
  assert.equal(seen.sites.find((s: any) => s.folder === "harbor-site").frames, true);
  // the page itself goes out with the guard, by either of its paths
  const first = await openSite(await ownerGo("guard-index"));
  for (const path of ["/", "/index.html"]) assert.equal((await site(first.host, path, first.cookie)).headers["x-frame-options"], "SAMEORIGIN", path);
  // rules nobody could read whole: the site is sent as one that refuses frames
  for (const folder of ["guard-big", "guard-odd"]) {
    const way = await openSite(await ownerGo(folder));
    const page = await site(way.host, "/", way.cookie);
    assert.equal(page.status, 200);
    assert.equal(page.headers["x-frame-options"], "DENY", folder);
  }
});

test("the proxy's question: is this a site address with a site behind it?", async () => {
  const id = new URL(await ownerGo("harbor-site")).host.split(".")[0];
  const ask = (domain: string, host = SHARE, method = "GET") => raw(`/os/api/bridge/v1/site-address/ask?domain=${encodeURIComponent(domain)}`, host, { method });
  for (const yes of [`${id}.harbor-try.test`, `${id}.harbor-previews.test`, `${id}.HARBOR-TRY.test.`]) {
    const r = await ask(yes);
    assert.equal(r.status, 200, yes);
    assert.equal(r.body.length, 0);
  }
  for (const no of ["0123456789abcdef0123.harbor-try.test", `${id}.harbor-other.test`, `x${id}.harbor-try.test`, OS, SHARE, "harbor-try.test", "", "a b", `${id}.harbor-try.test/x`])
    assert.equal((await ask(no)).status, 404, no);
  assert.equal((await ask(`${id}.harbor-try.test`, OS)).status, 200);
  assert.equal((await ask(`${id}.harbor-try.test`, SHARE, "POST")).status, 404);
  assert.equal((await ask(`${id}.harbor-try.test`, "elsewhere.example.test")).status, 403);
  assert.equal((await ask(`${id}.harbor-try.test:443`)).status, 404);
  // a name set aside for site previews can't be added as a web address for sharing
  const add = await owner("/os/api/share-addresses/check", { method: "POST", body: { name: `${id}.harbor-try.test`, label: "Sites" } });
  assert.equal(add.status, 400);
  assert.match(json(add).error, /set aside for site previews/);
  // nor can a name under the previews' own domain: a share page there would be a previewed site's neighbour
  const beside = await owner("/os/api/share-addresses/check", { method: "POST", body: { name: "share.pages.harbor-try.test", label: "Beside" } });
  assert.equal(beside.status, 400);
  assert.match(json(beside).error, /same domain as this OS’s site previews/);
});

test("Stop ends it at once; so does the share link going off or being replaced", async () => {
  const id = new URL(await ownerGo("harbor-site")).host.split(".")[0];
  const way = async () => openSite((await raw(`${sharePath}/site/${id}/go`, SHARE)).headers.location!);
  const guest = await way(), mine = await openSite(await ownerGo("harbor-site"));
  assert.equal((await site(guest.host, "/", guest.cookie)).status, 200);

  // the share link off: nothing shared opens, the owner's own preview is as before
  await owner(`${api}/share`, { method: "PUT", body: { enabled: false } });
  assert.equal(json(await owner(`${api}/sites`)).sites.find((s: any) => s.folder === "harbor-site").state, "paused");
  const paused = await site(guest.host, "/", guest.cookie);
  assert.equal(paused.status, 410);
  assert.match(paused.text, /This preview has ended/);
  assert.equal(paused.headers["clear-site-data"], '"cache", "storage"');
  assert.doesNotMatch(paused.text, /HARBOR/);
  assert.equal((await site(guest.host, "/media/tune.mp3", guest.cookie)).status, 410);
  assert.equal((await site(mine.host, "/", mine.cookie)).status, 200);
  // on again is a new link (the old one stays dead): the run is still inside its time, for the new link's people
  const back = json(await owner(`${api}/share`, { method: "PUT", body: { enabled: true } }));
  assert.notEqual(`/share/p/${back.token}`, sharePath);
  assert.equal(json(await owner(`${api}/sites`)).sites.find((s: any) => s.folder === "harbor-site").state, "live");
  assert.notEqual((await site(guest.host, "/", guest.cookie)).status, 200);
  assert.equal((await raw(`${sharePath}/site/${id}/go`, SHARE)).headers.location, undefined);
  sharePath = `/share/p/${back.token}`;
  const second = await way();
  assert.equal((await site(second.host, "/", second.cookie)).status, 200);

  // a replaced link: passes handed out on the old one stop working, the new link's people get in
  const fresh = json(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, rotate: true } }));
  assert.notEqual(`/share/p/${fresh.token}`, sharePath);
  assert.notEqual((await site(second.host, "/", second.cookie)).status, 200);
  assert.equal((await raw(`${sharePath}/site/${id}/go`, SHARE)).headers.location, undefined);
  sharePath = `/share/p/${fresh.token}`;
  const again = await way();
  assert.equal((await site(again.host, "/", again.cookie)).status, 200);

  // a longer or shorter time on a run that's open only moves its end: the people already in stay in (their pass
  // lasts twelve hours whatever the run's end was when they came in; the run is asked about on every request)
  const moved = json(await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", hours: 1 } }));
  const until = Date.parse(moved.sites.find((s: any) => s.folder === "harbor-site").until);
  assert.ok(until - Date.now() <= 3_600_000 && until - Date.now() > 3_500_000);
  assert.equal((await site(again.host, "/", again.cookie)).status, 200);
  assert.match((await way()).set, /Max-Age=43200;/);
  await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", hours: 48 } });
  assert.equal((await site(again.host, "/", again.cookie)).status, 200);

  // Stop
  const stopped = json(await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", stop: true } }));
  assert.equal(stopped.sites.find((s: any) => s.folder === "harbor-site").state, "stopped");
  const gone = await site(again.host, "/", again.cookie);
  assert.equal(gone.status, 410);
  assert.equal(gone.headers["clear-site-data"], '"cache", "storage"');
  assert.equal((await raw(`${sharePath}/site/${id}/go`, SHARE)).status, 410);
  assert.equal((await raw(`${sharePath}/site/${id}`, SHARE)).status, 410);
  assert.doesNotMatch((await raw(sharePath, SHARE)).text, /Harbor site/);
  assert.equal((await site(mine.host, "/", mine.cookie)).status, 200);
  // a new run is a new run: a pass from the one before stays out
  await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", hours: 2 } });
  assert.notEqual((await site(again.host, "/", again.cookie)).status, 200);
  const third = await way();
  assert.equal((await site(third.host, "/", third.cookie)).status, 200);
  // the activity log says it in plain words
  const log = JSON.stringify(json(await owner(`${api}/collab`)).activity ?? []);
  assert.match(log, /opened “harbor-site” for testing until/);
  assert.match(log, /stopped the test run of “harbor-site”/);
});

test("a run past its end is over, with nobody pressing anything", async () => {
  const id = new URL(await ownerGo("harbor-site")).host.split(".")[0];
  const guest = await openSite((await raw(`${sharePath}/site/${id}/go`, SHARE)).headers.location!);
  assert.equal((await site(guest.host, "/", guest.cookie)).status, 200);
  await stop(srv);
  const file = join(box.dir, "data", "project-sites.json"), store = JSON.parse(readFileSync(file, "utf8"));
  // the signing key is a file of its own, made once and never replaced (the store is a new file at every save), and
  // no file route opens it, under its own name or a second one someone gave it
  const keyFile = join(box.dir, "data", "project-sites.key"), key = readFileSync(keyFile, "utf8").trim(), keyWas = statSync(keyFile);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(keyWas.mode & 0o777, 0o600);
  assert.equal(store.secret, undefined);
  assert.doesNotMatch(readFileSync(file, "utf8"), new RegExp(key));
  linkSync(keyFile, join(box.library, "Inbox", "Bruce", "notes.txt"));
  for (const s of store.sites) if (s.id === id) s.run.until = new Date(Date.now() - 1000).toISOString();
  // (and records that don't read whole: a name used twice, a run with a date that isn't one, a folder that isn't a name)
  const other = store.sites.find((s: any) => s.id !== id);
  store.sites.push({ ...other, folder: "copy-of-a-name" }, { id: "0123456789abcdef0123", path: other.path, folder: "../Private", createdAt: "x", run: null },
    { id: "abcdef0123456789abcd", path: other.path, folder: "odd-run", createdAt: "x", run: { until: "never", startedAt: "x", by: 5, stoppedAt: null } });
  writeFileSync(file, JSON.stringify(store));
  srv = await start(box, { BWOS_USERS: `kira:family:${FAMILY}` });
  assert.equal(json(await owner(`${api}/sites`)).sites.find((s: any) => s.folder === "harbor-site").state, "ended");
  const over = await site(guest.host, "/", guest.cookie);
  assert.equal(over.status, 410);
  assert.match(over.text, /This preview has ended/);
  assert.equal((await raw(`${sharePath}/site/${id}/go`, SHARE)).status, 410);
  // (the other site's run is still open: the list stays, without this one)
  const listed = (await raw(sharePath, SHARE)).text;
  assert.match(listed, /Sites to Test/);
  assert.doesNotMatch(listed, /Harbor site/);
  // the site keeps its name across a restart, and the owner's own preview still opens
  const mine = await openSite(await ownerGo("harbor-site"));
  assert.equal(mine.host, `${id}.harbor-previews.test`);
  assert.equal((await site(mine.host, "/", mine.cookie)).status, 200);
  // a save later the key is still the same file, and its second name opens nowhere
  assert.equal((await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "guarded", hours: 2 } })).status, 200);
  assert.equal(statSync(keyFile).ino, keyWas.ino);
  assert.equal(readFileSync(keyFile, "utf8").trim(), key);
  const peek = await owner(`/os/api/library/file?path=${encodeURIComponent("Inbox/Bruce/notes.txt")}`);
  assert.notEqual(peek.status, 200);
  assert.doesNotMatch(peek.text, new RegExp(key));
  // a run that's waiting on the share link can still be stopped; a store with records that don't read whole keeps the rest
  await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", hours: 1 } });
  await owner(`${api}/share`, { method: "PUT", body: { enabled: false } });
  assert.equal(json(await owner(`${api}/sites`)).sites.find((s: any) => s.folder === "harbor-site").state, "paused");
  assert.equal(json(await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", stop: true } })).sites.find((s: any) => s.folder === "harbor-site").state, "stopped");
  // the site's folder gone: its address says the preview has ended (within a couple of seconds), and the proxy is told no
  renameSync(join(harbor, "Web", "harbor-site"), join(harbor, "Web", "harbor-site-old"));
  await new Promise((r) => setTimeout(r, 2_200));
  assert.equal((await site(mine.host, "/", mine.cookie)).status, 410);
  assert.equal((await raw(`/os/api/bridge/v1/site-address/ask?domain=${mine.host}`, SHARE)).status, 404);
  assert.deepEqual(json(await owner(`${api}/sites`)).sites.map((s: any) => s.folder), ["guard-big", "guard-https", "guard-index", "guard-odd", "guarded", "harbor-site-old"]);
  // (a renamed folder is another site, with another name of its own)
  assert.notEqual(hostOf(await ownerGo("harbor-site-old")), mine.host);
});

test("a pattern that would take in one of the OS's own names, or sit beside one unasked, stops the start", async () => {
  const other = await sandbox();
  const tryStart = async (siteAddresses: unknown, more: Record<string, unknown> = {}, names: string[] = []) => {
    configure(other, (c) => { c.allowedHosts = ["os.bruceworks.test", ...names]; c.projects = { roots: [], shareBaseUrl: "https://projects.bruceworks.test", siteAddresses, ...more }; });
    const child = await start(other);
    await stop(child);
  };
  // it would take in an OS name; it isn't a pattern
  for (const bad of ["*.bruceworks.test", "*s.bruceworks.test", "harbor-previews.test", "*.*.harbor-previews.test", "https://*.harbor-previews.test", "*.harbor-previews.test/path", "*", "*.harbor-previews.test:0", 5])
    await assert.rejects(tryStart({ "os.bruceworks.test": bad }), /exited|siteAddresses/, String(bad));
  // (whatever port either is on: a browser's cookies know no ports)
  await assert.rejects(tryStart({ "os.bruceworks.test": "*.harbor-previews.test" }, {}, ["0123456789abcdef0123.harbor-previews.test:8443"]), /would take in|exited/);
  await assert.rejects(tryStart({ "os.bruceworks.test": "*.harbor-previews.test:8443" }, {}, ["0123456789abcdef0123.harbor-previews.test"]), /would take in|exited/);
  await assert.rejects(tryStart({ "os.bruceworks.test": "*.sites.bruceworks.test:8443" }), /same domain|exited/);
  // under the OS's own domain: only with the owner's say-so
  await assert.rejects(tryStart({ "os.bruceworks.test": "*.sites.bruceworks.test" }), /same domain|exited/);
  await assert.rejects(tryStart({ "os.bruceworks.test": "site-*.bruceworks.test" }), /same domain|exited/);
  await assert.rejects(tryStart({ "os.bruceworks.test": "*.sites.bruceworks.test" }, { siteAddressesSameDomain: "yes" }), /same domain|exited/);
  // two patterns one name could fit; a page name twice
  await assert.rejects(tryStart({ "os.bruceworks.test": "*.harbor-previews.test", "projects.bruceworks.test": "review-*.harbor-previews.test" }), /two patterns|exited/);
  await assert.rejects(tryStart({ "os.bruceworks.test": "*.harbor-previews.test", "OS.bruceworks.test.": "*.harbor-try.test" }), /twice|exited/);
  await assert.rejects(tryStart({ "os.bruceworks.test": "a*.harbor-previews.test", "projects.bruceworks.test": "*a.harbor-previews.test" }), /two patterns|exited/);
  await assert.rejects(tryStart({ "os.bruceworks.test:04100": "*.harbor-previews.test", "os.bruceworks.test:4100": "*.harbor-try.test" }), /twice|exited/);
  // a share address written as plain text in the config counts as one of the OS's names too
  await assert.rejects(tryStart({ "os.bruceworks.test": "*.harbor-previews.test" }, { shareAddresses: ["https://share.harbor-previews.test"] }), /would take in|same domain|exited/);
  // fine: a domain of its own (the usual port written or not), one pattern for two page names, this machine's own names
  await tryStart({ "os.bruceworks.test:443": "*.harbor-previews.test:443", "projects.bruceworks.test": "*.harbor-previews.test" });
  await tryStart({ "localhost:4100": "*.sites.localhost:4100" });
});

test("previews under the OS's own domain, with the owner's say-so: a neighbour that hides who it is gets nothing", async () => {
  const near = await sandbox();
  const web = join(near.dir, "work", "Corner Cafe", "Web", "menu");
  mkdirSync(web, { recursive: true });
  writeFileSync(join(near.dir, "work", "Corner Cafe", "project.json"), JSON.stringify({ name: "Corner Cafe" }));
  writeFileSync(join(web, "index.html"), "<!doctype html><h1>CAFE-HOME</h1>");
  configure(near, (c) => {
    c.allowedHosts = ["os.bruceworks.test:443"];
    c.projects = { roots: [{ path: join(near.dir, "work"), kind: "client" }], siteAddresses: { "os.bruceworks.test:443": "*.sites.bruceworks.test:443" }, siteAddressesSameDomain: true };
  });
  const child = await start(near);
  try {
    const ask = (path: string, host: string, headers: Record<string, string> = {}) => new Promise<Answer>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: near.port, path, headers: { host, cookie: OWNER_COOKIE, ...headers } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => { const body = Buffer.concat(chunks); resolve({ status: res.statusCode ?? 0, body, text: body.toString("utf8"), headers: res.headers }); });
      });
      req.on("error", reject);
      req.end();
    });
    const id = (await client(near).get("/os/api/projects")).data.projects[0].id;
    // (the usual port is never part of a name: the page's and the sites' are both written without it)
    const go = await ask(`/os/api/projects/${id}/sites/go?folder=menu`, "os.bruceworks.test:443");
    assert.equal(go.status, 303);
    const to = new URL(go.headers.location!);
    assert.match(to.host, /^[a-f0-9]{20}\.sites\.bruceworks\.test$/);
    const opened = await ask(to.pathname + to.search, to.host);
    assert.equal(opened.status, 303);
    assert.match((await ask("/", to.host, { cookie: String(opened.headers["set-cookie"]?.[0]).split(";")[0] })).text, /CAFE-HOME/);
    // a neighbour asking for something (not a page being opened) without saying who it is: refused; anything else as before
    for (const mode of ["no-cors", "cors", "websocket"]) assert.equal((await ask("/os/api/me", "os.bruceworks.test:443", { "sec-fetch-site": "same-site", "sec-fetch-mode": mode })).status, 403, mode);
    assert.equal((await ask("/os/api/me", "os.bruceworks.test:443", { "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate" })).status, 200);
    assert.equal((await ask("/os/api/me", "os.bruceworks.test:443", { "sec-fetch-site": "same-site", "sec-fetch-mode": "cors", origin: "https://docs.bruceworks.test" })).status, 200);
    assert.equal((await ask("/os/api/me", "os.bruceworks.test:443", { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" })).status, 200);
    assert.equal((await ask("/os/api/me", "os.bruceworks.test:443", { "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors", referer: `https://${to.host}/` })).status, 403);
  } finally { await stop(child); }
});
