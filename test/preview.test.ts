// File previews against the real server (started WITH a token, as it runs in production): which previewer every type
// gets, and the sandboxed HTML preview — the CSP on every response, relative assets loading through the preview ticket
// with no cookie, everything the ticket must refuse, and the proof that a ticket is not a login.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, TOKEN, client, sandbox, start, stop, type Box } from "./helpers.ts";
import { COLOUR_MAX, IMAGE_FULL_MAX, TEXT_CAP, previewKind } from "../src/preview/kind.ts";
import { OFFICE_MAX } from "../src/lib/office.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const IDLE = 1500; // the server's ticket idle time for this run (BWOS_PREVIEW_IDLE_MS; production: 10 minutes)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const SITE = { ws: "p:night-school", path: "Web/site/index.html" };

// a request exactly as written: no cookie unless given, and no client-side tidying of ".." in the path
type Res = { status: number; headers: IncomingHttpHeaders; body: Buffer };
const raw = (path: string, headers: Record<string, string> = {}, method = "GET") => new Promise<Res>((done, fail) => {
  const r = request({ host: "127.0.0.1", port: box.port, path, method, headers }, (m) => {
    const chunks: Buffer[] = [];
    m.on("data", (c) => chunks.push(c));
    m.on("end", () => done({ status: m.statusCode ?? 0, headers: m.headers, body: Buffer.concat(chunks) }));
  });
  r.on("error", fail);
  r.end();
});
const mint = async (src: Record<string, unknown>) => {
  const r = await api.post("/os/api/preview/html", src);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const m = String(r.data.page).match(/^\/os\/preview\/([A-Za-z0-9_-]+)\/(.+)$/);
  assert.ok(m, `a ticket address: ${r.data.page}`);
  return { ticket: m![1], page: r.data.page as string, url: r.data.url as string, base: `/os/preview/${m![1]}` };
};
const csp = (r: Res) => String(r.headers["content-security-policy"] ?? "");
const directive = (policy: string, name: string) => policy.split(";").map((d) => d.trim()).find((d) => d === name || d.startsWith(name + " ")) ?? null;

before(async () => {
  box = await sandbox();
  const biz = join(box.dir, "nas", "20 - Business");
  const site = join(biz, "Night School", "Web", "site"), other = join(biz, "Night School", "Web", "other");
  const outside = join(box.dir, "outside"), code = join(box.dir, "code"), invoices = join(box.dir, "invoices"), docs = join(box.library, "Documents");
  for (const d of [join(site, "img"), join(site, "fonts"), join(site, "sub", ".dot"), other, outside, join(code, "site"), invoices, docs, join(biz, "Night School", "Docs")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(site, "index.html"), `<!doctype html><title>Site</title><link rel="stylesheet" href="style.css"><img src="img/pic.png"><script src="app.js"></script>`);
  writeFileSync(join(site, "page2.htm"), "<p>second page</p>");
  writeFileSync(join(site, "style.css"), "body { color: red }");
  writeFileSync(join(site, "app.js"), "document.title = 'ran'; fetch('/os/api/config');");
  writeFileSync(join(site, "data.json"), `{"ok":true}`);
  writeFileSync(join(site, "img", "pic.png"), PNG);
  writeFileSync(join(site, "fonts", "f.woff2"), Buffer.from("wOF2 not really a font"));
  writeFileSync(join(site, ".env"), "SECRET=1");
  writeFileSync(join(site, ".hidden.html"), "<p>hidden</p>");
  writeFileSync(join(site, "notes.ts"), "export const secret = 1;");
  writeFileSync(join(site, "db.sqlite"), "SQLite format 3\u0000");
  writeFileSync(join(site, "plain.txt"), "not a web asset");
  writeFileSync(join(site, "sub", ".dot", "x.css"), "a{}");
  writeFileSync(join(other, "other.css"), "b{}");
  writeFileSync(join(other, "index.html"), "<p>other folder</p>");
  writeFileSync(join(outside, "secret.html"), "<p>not yours</p>");
  writeFileSync(join(outside, "secret.js"), "var secret = 1;");
  symlinkSync(outside, join(site, "leak"));                          // a folder link leading out
  symlinkSync(join(outside, "secret.js"), join(site, "linked.js"));  // a file link leading out
  symlinkSync(join(site, ".env"), join(site, "env.js"));             // a web name on something that isn't
  writeFileSync(join(biz, "Night School", "Docs", "notes.md"), "# Notes\n");
  writeFileSync(join(biz, "Night School", "Docs", "photo.png"), PNG);
  writeFileSync(join(code, "site", "index.html"), "<p>read-only workspace</p>");
  writeFileSync(join(docs, "page.html"), `<link rel="stylesheet" href="lib.css"><p>library page</p>`);
  writeFileSync(join(docs, "lib.css"), "p{}");
  writeFileSync(join(invoices, "report.html"), "<p>a report an agent linked</p>");
  writeFileSync(join(invoices, "beside.css"), "p{}");
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.projects = { roots: [{ path: biz, kind: "mine" }] };
  cfg.workspaces = [{ name: "code", path: code }];
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { BWOS_NAS_ROOT: join(box.dir, "no-nas"), BWOS_PREVIEW_IDLE_MS: String(IDLE) });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("every type gets a previewer, and anything else the info card", () => {
  const MB = 1024 * 1024;
  const table: [string, number, string, string | null][] = [
    // name, size, viewer, highlight language
    ["photo.png", 5000, "image", null], ["logo.SVG", 900, "image", null], ["anim.gif", 1, "image", null], ["p.webp", 1, "image", null], ["p.avif", 1, "image", null], ["IMG_0001.HEIC", 3 * MB, "image", null],
    ["clip.mp4", 900 * MB, "video", null], ["talk.mov", 1, "video", null], ["song.mp3", 8 * MB, "audio", null], ["memo.m4a", 1, "audio", null],
    ["Paper.pdf", MB, "office", null], ["Essay.docx", MB, "office", null], ["Budget.xlsx", MB, "office", null], ["Slides.pptx", MB, "office", null], ["Scores.csv", 1000, "office", null], ["Intro.bwdeck", 1000, "office", null],
    ["notes.md", 400, "markdown", "markdown"], ["README.markdown", 400, "markdown", "markdown"],
    ["index.html", 2000, "html", "xml"], ["old.htm", 2000, "html", "xml"],
    ["roster.json", 60_000, "json", "json"], ["board.excalidraw", 100, "json", "json"],
    ["grades.ts", 900, "code", "typescript"], ["App.tsx", 900, "code", "typescript"], ["tool.py", 300, "code", "python"], ["run.sh", 10, "code", "bash"], ["a.yaml", 1, "code", "yaml"], ["a.toml", 1, "code", "ini"],
    ["q.sql", 1, "code", "sql"], ["main.go", 1, "code", "go"], ["lib.rs", 1, "code", "rust"], ["A.java", 1, "code", "java"], ["a.c", 1, "code", "c"], ["a.cpp", 1, "code", "cpp"], ["a.php", 1, "code", "php"],
    ["a.rb", 1, "code", "ruby"], ["a.swift", 1, "code", "swift"], ["a.kt", 1, "code", "kotlin"], ["fix.diff", 1, "code", "diff"], ["style.css", 1, "code", "css"], ["feed.xml", 1, "code", "xml"], ["app.jsx", 1, "code", "javascript"],
    ["readme.txt", 40, "code", null], ["server.log", 40, "code", null], ["Dockerfile", 80, "code", "dockerfile"], ["Makefile", 80, "code", null], ["LICENSE", 80, "code", null], [".gitignore", 20, "code", null],
    ["archive.zip", 100, "info", null], ["design.psd", 2000, "info", null], ["old.doc", 2000, "info", null], ["font.ttf", 2000, "info", null], ["data.xyz", 28, "info", null], ["NOTES", 38, "info", null], ["blob", 0, "info", null],
  ];
  for (const [name, size, viewer, lang] of table) {
    const p = previewKind(name, size);
    assert.equal(p.viewer, viewer, name);
    assert.equal(p.lang, lang, `${name}: language`);
    assert.ok(p.type.length > 0, `${name}: says what it is`);
  }
  // a path is judged by its file name
  assert.equal(previewKind("Web/site/index.html", 10).viewer, "html");
  // the card for a known binary never offers "View as text"; an unknown type that may be text does (unless it's empty)
  assert.deepEqual(["archive.zip", "design.psd", "data.xyz", "NOTES", "blob"].map((n) => previewKind(n, n === "blob" ? 0 : 50).asText), [false, false, true, true, false]);
  // Office kinds keep their Office address whatever shows them (Edit / Open in Documents)
  assert.deepEqual(["a.md", "a.txt", "a.csv", "a.pdf", "a.png"].map((n) => previewKind(n, 1).office), ["doc", "doc", "sheet", "pdf", null]);

  // ── large files ──
  const log = previewKind("big.log", 38 * MB);
  assert.deepEqual([log.viewer, log.load, log.capped, log.colour, log.note], ["code", TEXT_CAP, true, false, "Showing the first 2 MB of 38 MB"]);
  assert.equal(previewKind("a.ts", COLOUR_MAX).colour, true);
  assert.equal(previewKind("a.ts", COLOUR_MAX + 1).colour, false, "big text shows without colours");
  assert.equal(previewKind("a.ts", 300).load, 300);
  const bigJson = previewKind("dump.json", TEXT_CAP + 1);
  assert.deepEqual([bigJson.viewer, bigJson.capped, bigJson.lang], ["code", true, "json"], "a JSON file over the cap can't be a tree");
  assert.match(bigJson.note ?? "", /too big for the tree/);
  assert.equal(previewKind("dump.json", TEXT_CAP).viewer, "json");
  assert.equal(previewKind("book.md", TEXT_CAP + 1).viewer, "code", "Markdown over the cap shows as text");
  const bigHtml = previewKind("page.html", 9 * MB);
  assert.deepEqual([bigHtml.viewer, bigHtml.load, bigHtml.capped], ["html", TEXT_CAP, true], "the page still renders; its source view is capped");
  for (const name of ["clip.mp4", "song.mp3"]) { const m = previewKind(name, 1024 * MB); assert.deepEqual([m.load, m.capped, m.scaled], [0, false, false], `${name} streams, whatever its size`); }
  assert.equal(previewKind("photo.png", IMAGE_FULL_MAX).scaled, false);
  assert.deepEqual([previewKind("photo.png", IMAGE_FULL_MAX + 1).scaled, previewKind("IMG.heic", 1).scaled, previewKind("scan.tiff", 1).scaled], [true, true, true], "a huge picture, HEIC and TIFF go through the thumbnail route");
  const bigDoc = previewKind("Thesis.docx", OFFICE_MAX.docx + 1);
  assert.equal(bigDoc.viewer, "info");
  assert.match(bigDoc.note ?? "", /up to 30 MB/);
  const bigCsv = previewKind("rows.csv", OFFICE_MAX.csv + 1);
  assert.deepEqual([bigCsv.viewer, bigCsv.load, bigCsv.capped], ["table", TEXT_CAP, true]);

  // ── Office switched off ──
  assert.equal(previewKind("Scores.csv", 1000, false).viewer, "table");
  for (const name of ["Essay.docx", "Budget.xlsx", "Slides.pptx", "Paper.pdf", "Intro.bwdeck"]) {
    const p = previewKind(name, 1000, false);
    assert.equal(p.viewer, "info", name);
    assert.match(p.note ?? "", /Office is turned off/);
  }
  assert.equal(previewKind("notes.md", 10, false).viewer, "markdown", "Markdown never needed Office");
});

test("only the logged-in user can ask for a ticket, and only for a page that passes the path checks", async () => {
  const body = JSON.stringify(SITE), json = { "content-type": "application/json" };
  assert.equal((await raw("/os/api/preview/html", json, "POST")).status, 403, "no cookie");
  const agentOnly = await fetch(`${box.base}/os/api/preview/html`, { method: "POST", headers: { ...json, authorization: `Bearer ${AGENT_KEY}` }, body });
  assert.equal(agentOnly.status, 403, "an agent key is not a login");
  const agentWithCookie = await api.raw("POST", "/os/api/preview/html", SITE, { authorization: `Bearer ${AGENT_KEY}` });
  assert.equal(agentWithCookie.status, 403, "an agent key is refused even next to the cookie");
  const crossSite = await api.raw("POST", "/os/api/preview/html", SITE, { origin: "https://evil.example" });
  assert.equal(crossSite.status, 403, "another site can't ask on Bruce's behalf");
  for (const url of [`/os/api/preview/info?ws=p:night-school&path=Web/site/index.html`, `/os/api/preview/open?ws=p:night-school&path=Web/site/index.html`, `/os/api/preview/thumb?ws=p:night-school&path=Docs/photo.png`]) {
    assert.equal((await raw(url)).status, 403, `${url} without the cookie`);
    assert.equal((await api.raw("GET", url, undefined, { authorization: `Bearer ${AGENT_KEY}` })).status, 403, `${url} with an agent key`);
  }

  const refused: [Record<string, unknown>, number][] = [
    [{ ws: "p:night-school", path: "../../../outside/secret.html" }, 400],      // out of the workspace
    [{ ws: "p:night-school", path: "Web/site/leak/secret.html" }, 400],         // through a link leading out
    [{ ws: "p:night-school", path: "Web/site/nope.html" }, 404],
    [{ ws: "p:night-school", path: "Web/site" }, 400],                          // a folder
    [{ ws: "p:night-school", path: "Web/site/style.css" }, 400],                // not a page
    [{ ws: "p:night-school", path: "Web/site/.hidden.html" }, 400],             // a dot-file
    [{ ws: "p:no-such-project", path: "index.html" }, 404],
    [{ ws: 99, path: "index.html" }, 400],
    [{ path: "Web/site/index.html" }, 400],                                     // no workspace named
    [{ library: "../outside/secret.html" }, 400],
    [{ library: "Documents/lib.css" }, 400],
    [{ doc: join(box.dir, "outside", "secret.html") }, 400],                    // an absolute path outside the agents' readable folders
    [{ doc: "/etc/hosts" }, 400],
    [{}, 400],
  ];
  for (const [src, code] of refused) {
    const r = await api.post("/os/api/preview/html", src);
    assert.equal(r.status, code, `${JSON.stringify(src)} → ${JSON.stringify(r.data)}`);
    assert.doesNotMatch(JSON.stringify(r.data), /\/os\/preview\//, "no ticket for a refused file");
  }

  const t = await mint(SITE);
  assert.ok(Buffer.from(t.ticket, "base64url").length >= 16, "at least 128 random bits");
  assert.equal(t.url, `${t.page}?frame=1`);
  assert.equal((await mint(SITE)).ticket, t.ticket, "one live ticket per folder");
  assert.equal((await mint({ ws: "p:night-school", path: "Web/site/page2.htm" })).ticket, t.ticket, "a page beside it shares the folder's ticket");
  assert.notEqual((await mint({ ws: "p:night-school", path: "Web/other/index.html" })).ticket, t.ticket, "another folder gets its own");
  assert.notEqual((await mint({ library: "Documents/page.html" })).ticket, t.ticket);
  await mint({ ws: 0, path: "site/index.html" }); // a read-only workspace previews too

  // the plain link for "open in a new tab": the same ticket, by redirect
  const loc = await fetch(`${box.base}/os/api/preview/open?ws=p:night-school&path=Web/site/index.html`, { headers: { cookie: `bwos=${TOKEN}` }, redirect: "manual" });
  assert.equal(loc.status, 303);
  assert.equal(loc.headers.get("location"), (await mint(SITE)).url);
  assert.equal(loc.headers.get("set-cookie"), null);
});

test("a page and everything beside it carry the sandbox policy, and load with the ticket alone", async () => {
  const t = await mint(SITE);
  const page = await raw(t.page); // no cookie
  assert.equal(page.status, 200);
  assert.match(String(page.headers["content-type"]), /^text\/html/);
  assert.match(page.body.toString(), /<title>Site<\/title>/);
  const want: [string, RegExp][] = [["style.css", /^text\/css/], ["app.js", /^text\/javascript/], ["img/pic.png", /^image\/png$/], ["fonts/f.woff2", /^font\/woff2$/], ["data.json", /^application\/json$/], ["page2.htm", /^text\/html/]];
  const all = [page];
  for (const [rel, type] of want) {
    const r = await raw(`${t.base}/${rel}`);
    assert.equal(r.status, 200, rel);
    assert.match(String(r.headers["content-type"]), type, rel);
    all.push(r);
  }
  assert.deepEqual(all[3].body, PNG, "the bytes of the file");
  for (const r of all) {
    const p = csp(r);
    assert.equal(directive(p, "sandbox"), "sandbox allow-scripts", "scripts only, and no origin");
    assert.doesNotMatch(p, /allow-same-origin|allow-top-navigation|allow-popups|allow-forms|allow-modals|allow-downloads/);
    assert.equal(directive(p, "default-src"), "default-src 'none'");
    assert.equal(directive(p, "connect-src"), "connect-src 'none'");
    assert.equal(directive(p, "form-action"), "form-action 'none'");
    assert.equal(directive(p, "base-uri"), "base-uri 'none'");
    assert.equal(directive(p, "frame-ancestors"), "frame-ancestors 'self'");
    assert.equal(directive(p, "webrtc"), "webrtc 'block'", "no WebRTC connection, where the browser knows the directive");
    // what it may load is its own folder through its own ticket: nothing else on this server, nothing elsewhere
    for (const d of ["img-src", "style-src", "script-src", "font-src", "media-src", "frame-src"]) {
      const sources = directive(p, d)!.split(" ").slice(1).filter((s) => /^https?:|^\*|^'self'/.test(s));
      assert.deepEqual(sources, [`http://127.0.0.1:${box.port}${t.base}/`, `https://127.0.0.1:${box.port}${t.base}/`], d);
    }
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.headers["referrer-policy"], "no-referrer");
    assert.equal(r.headers["set-cookie"], undefined, "the ticket route never sets a cookie");
  }
  // an origin-less page fetches fonts and module scripts with CORS; nothing else is readable from another origin
  assert.equal(all[4].headers["access-control-allow-origin"], "*");
  assert.equal(all[2].headers["access-control-allow-origin"], "*");
  for (const i of [0, 1, 3, 5, 6]) assert.equal(all[i].headers["access-control-allow-origin"], undefined);

  // HEAD and range requests (a video beside the page) work; anything but GET / HEAD doesn't
  const head = await raw(`${t.base}/style.css`, {}, "HEAD");
  assert.deepEqual([head.status, head.body.length, head.headers["content-length"]], [200, 0, "19"]);
  const part = await raw(`${t.base}/style.css`, { range: "bytes=0-3" });
  assert.deepEqual([part.status, part.body.toString(), part.headers["content-range"]], [206, "body", "bytes 0-3/19"]);
  assert.match(csp(part), /sandbox allow-scripts/);
  for (const m of ["POST", "PUT", "DELETE", "PATCH"]) assert.equal((await raw(t.page, {}, m)).status, 405, m);

  // the Library and a read-only workspace go through the same route
  const lib = await mint({ library: "Documents/page.html" });
  assert.equal((await raw(`${lib.base}/lib.css`)).status, 200);
  assert.match((await raw(lib.page)).body.toString(), /library page/);
});

test("what the OS loads is a scriptless frame that holds the page in a sandboxed iframe", async () => {
  const t = await mint(SITE);
  const frame = await raw(t.url);
  assert.equal(frame.status, 200);
  const p = csp(frame), html = frame.body.toString();
  assert.equal(directive(p, "default-src"), "default-src 'none'");
  assert.equal(directive(p, "script-src"), null, "no script can run in the frame");
  assert.equal(directive(p, "connect-src"), null);
  assert.equal(directive(p, "frame-src"), `frame-src http://127.0.0.1:${box.port}${t.base}/ https://127.0.0.1:${box.port}${t.base}/`, "the page inside can only ever be navigated within its own folder");
  assert.equal(directive(p, "frame-ancestors"), "frame-ancestors 'self'");
  assert.deepEqual([frame.headers["x-content-type-options"], frame.headers["cache-control"], frame.headers["set-cookie"]], ["nosniff", "no-store", undefined]);
  const frames = html.match(/<iframe[^>]*>/g) ?? [];
  assert.equal(frames.length, 1);
  assert.match(frames[0], new RegExp(`^<iframe sandbox="allow-scripts" src="${t.page.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" `));
  assert.doesNotMatch(html, /<script|allow-same-origin|javascript:/i);
  // an awkward file name can't write markup into the frame
  const odd = `a"><img src=x onerror=alert(1)><script>.html`;
  writeFileSync(join(box.dir, "nas", "20 - Business", "Night School", "Web", "site", odd), "<p>odd</p>");
  const o = await mint({ ws: "p:night-school", path: `Web/site/${odd}` });
  const oddFrame = (await raw(o.url)).body.toString();
  assert.doesNotMatch(oddFrame, /<script|<img/i);
  assert.equal((oddFrame.match(/<iframe/g) ?? []).length, 1);
  assert.equal((await raw(o.page)).body.toString(), "<p>odd</p>");

  // and from the source: nothing in the preview code ever loosens a sandbox
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
  const dir = resolve(import.meta.dirname, "../src/preview");
  const sources = [...readdirSync(dir).filter((n) => /\.tsx?$/.test(n)).map((n) => join(dir, n)), resolve(import.meta.dirname, "../server/preview.ts")];
  let sandboxes = 0, iframes = 0;
  for (const file of sources) {
    const code = strip(readFileSync(file, "utf8"));
    assert.doesNotMatch(code, /allow-same-origin|allow-top-navigation|allow-popups|allow-forms|allow-modals|allow-downloads|allow-pointer-lock|allow-presentation/, file);
    for (const m of code.matchAll(/sandbox=(?:"([^"]*)"|\{([^}]*)\})/g)) { sandboxes++; assert.equal(m[1], "allow-scripts", `${file}: every sandbox attribute is exactly allow-scripts`); }
    for (const m of code.matchAll(/<iframe\b[^>]*>/g)) {
      iframes++;
      // the one iframe the OS's own page draws loads the server's frame (its src is the address the ticket route gave),
      // never a file's bytes, a blob, or markup: no srcDoc anywhere
      assert.doesNotMatch(m[0], /srcDoc|srcdoc|dangerouslySetInnerHTML/, file);
    }
    assert.doesNotMatch(code, /srcDoc|document\.write|\.innerHTML\s*=/, file);
  }
  assert.ok(sandboxes >= 1 && iframes >= 2, "the sandboxed iframe is in the server's frame; the OS's page loads that frame");
  const parts = strip(readFileSync(join(dir, "parts.tsx"), "utf8"));
  assert.match(parts, /\^\\\/os\\\/preview\\\//, "the OS only ever frames an address on the ticket route");
});

test("the ticket opens that folder's web assets and nothing else", async () => {
  const t = await mint(SITE);
  const refused = [
    "/os/preview/AAAAAAAAAAAAAAAAAAAAAA/index.html",          // a wrong ticket
    `/os/preview/${t.ticket.slice(0, -1)}${t.ticket.endsWith("A") ? "B" : "A"}/index.html`,
    `/os/preview/${t.ticket}`, `${t.base}/`,                  // no file named
    `${t.base}/../other/other.css`, `${t.base}/img/../../other/other.css`, `${t.base}/../../../../outside/secret.html`,
    `${t.base}/%2e%2e/other/other.css`, `${t.base}/..%2fother%2fother.css`, `${t.base}/img%2f..%2f..%2fother%2fother.css`, `${t.base}/..%5cother%5cother.css`,
    `${t.base}//etc/passwd`, `${t.base}/%2fetc%2fpasswd`, `${t.base}/${encodeURIComponent(join(box.dir, "outside", "secret.html"))}`, // absolute paths
    `${t.base}/.env`, `${t.base}/.hidden.html`, `${t.base}/sub/.dot/x.css`, `${t.base}/%2eenv`,                                       // dot-files
    `${t.base}/leak/secret.html`, `${t.base}/leak/secret.js`, `${t.base}/linked.js`, `${t.base}/env.js`,                              // links leading out, or to a dot-file
    `${t.base}/notes.ts`, `${t.base}/db.sqlite`, `${t.base}/plain.txt`,                                                               // not web assets
    `${t.base}/img`, `${t.base}/sub`, `${t.base}/nope.css`, `${t.base}/index.html%00.png`, `${t.base}/%zz`,
  ];
  for (const path of refused) {
    const r = await raw(path);
    // (a path whose ".." climbs out of /os/preview is no longer the ticket route at all: the app's own login redirect; a
    // path the URL parser would rewrite is refused at the front door, 400, before any route: server/index.ts plainPath)
    assert.ok(r.status === 400 || r.status === 404 || r.status === 403 || (r.status === 303 && r.headers.location === "/os/login"), `${path} → ${r.status}`);
    assert.doesNotMatch(r.body.toString(), /SECRET|not yours|secret = 1|b\{\}|SQLite/, path);
    assert.equal(r.headers["set-cookie"], undefined);
  }
  // a refusal is as locked down as a page
  const no = await raw(`${t.base}/.env`);
  assert.equal(no.status, 404);
  assert.match(csp(no), /^sandbox; default-src 'none'$/);
  assert.equal(no.headers["x-content-type-options"], "nosniff");
  // the other folder's own ticket reaches its own files, and only those
  const o = await mint({ ws: "p:night-school", path: "Web/other/index.html" });
  assert.equal((await raw(`${o.base}/other.css`)).status, 200);
  assert.equal((await raw(`${o.base}/style.css`)).status, 404);

  // a document an agent linked from outside the Library and the workspaces: that one file, nothing beside it
  const d = await mint({ doc: join(box.dir, "invoices", "report.html") });
  assert.match((await raw(d.page)).body.toString(), /a report an agent linked/);
  assert.match((await raw(d.url)).body.toString(), /<iframe sandbox="allow-scripts"/);
  assert.equal((await raw(`${d.base}/beside.css`)).status, 404);
});

test("a fit ticket (a page a Crew chat shows live): the same fence, plus one script of ours that only reports the page's height", async () => {
  const file = join(box.dir, "invoices", "report.html");
  const plain = await mint({ doc: file }), fit = await mint({ doc: file, fit: true });
  assert.notEqual(fit.ticket, plain.ticket, "kept apart from the plain ticket, so the drawer and a new tab never get the script");
  assert.equal((await mint({ doc: file, fit: true })).ticket, fit.ticket, "one fit ticket per file, reused");
  assert.equal((await mint({ doc: file, fit: "yes" })).ticket, plain.ticket, "only fit: true asks for one");
  const page = await raw(fit.page), html = page.body.toString();
  assert.equal(html, `<p>a report an agent linked</p><script src="__bwos-fit.js"></script>`);
  assert.equal(Number(page.headers["content-length"]), page.body.length);
  assert.equal(csp(page), csp(await raw(plain.page)).replaceAll(plain.ticket, fit.ticket), "the very same policy as the plain preview");
  assert.equal((await raw(plain.page)).body.toString(), "<p>a report an agent linked</p>", "the plain ticket's page is untouched");
  const frame = (await raw(fit.url)).body.toString();
  assert.doesNotMatch(frame, /<script/i, "the frame around it stays scriptless");
  const js = await raw(`${fit.base}/__bwos-fit.js`);
  assert.equal(js.status, 200);
  assert.equal(js.body.toString(), readFileSync(resolve(import.meta.dirname, "../server/chat-page-fit.js"), "utf8"));
  assert.match(String(js.headers["content-type"]), /^text\/javascript/);
  assert.match(csp(js), /^sandbox allow-scripts; default-src 'none'/);
  assert.match(js.body.toString(), /postMessage\(\{ bwosFit: 1, height: h \}/);
  assert.doesNotMatch(js.body.toString().replace(/\/\/.*$/gm, ""), /addEventListener\("message"|onmessage|fetch\(|XMLHttpRequest|WebSocket|location\s*=|\.innerHTML|eval\(|Function\(/, "it reports one number and listens to nothing");
  assert.equal((await raw(`${plain.base}/__bwos-fit.js`)).status, 404, "a plain ticket has no such file");
  assert.equal((await raw(`${fit.base}/beside.css`)).status, 404, "still that one file and nothing beside it");
  assert.equal((await raw(`${fit.base}/__bwos-fit.js`, {}, "POST")).status, 405);
  // a page with a body gets the script inside it, at the end
  const t = await mint({ ...SITE, path: "Web/site/page2.htm", fit: true });
  writeFileSync(join(box.dir, "nas", "20 - Business", "Night School", "Web", "site", "fit.html"), "<html><body><p>x</p><!-- </body> --></body></html>");
  const f = await mint({ ws: "p:night-school", path: "Web/site/fit.html", fit: true });
  assert.equal((await raw(f.page)).body.toString(), `<html><body><p>x</p><!-- </body> --><script src="__bwos-fit.js"></script></body></html>`);
  assert.match((await raw(t.page)).body.toString(), /^<p>second page<\/p><script src="__bwos-fit.js"><\/script>$/);
  assert.equal((await raw(`${f.base}/style.css`)).status, 200, "a folder's fit ticket loads its own assets as before");
});

test("a fit page's script goes in with one pass over the page: a page full of </body> can't stall the server", async () => {
  // half the file one </body> after another, then half with none: a look-ahead for a later </body> from each one rescans
  // the whole second half every time
  const dir = join(box.dir, "invoices"), half = 3 * 1024 * 1024;
  writeFileSync(join(dir, "worst.html"), "</body>".repeat(Math.floor(half / 7)) + "x".repeat(half));
  const t = await mint({ doc: join(dir, "worst.html"), fit: true });
  const t0 = Date.now(), r = await raw(t.page);
  assert.equal(r.status, 200);
  assert.ok(Date.now() - t0 < 3000, `served in ${Date.now() - t0} ms`);
  const body = r.body.toString(), at = body.lastIndexOf("<script");
  assert.equal(body.slice(at, at + 39), `<script src="__bwos-fit.js"></script></`, "just before the last </body>");
  assert.equal(body.length, Math.floor(half / 7) * 7 + half + `<script src="__bwos-fit.js"></script>`.length);
});

test("a single-file ticket opens only its own file: one swapped for a link later can't serve a file beside it", async () => {
  const dir = join(box.dir, "invoices");
  writeFileSync(join(dir, "swapped.html"), "<p>the page that was linked</p>");
  writeFileSync(join(dir, "sibling.html"), "<p>a file beside it</p>");
  const t = await mint({ doc: join(dir, "swapped.html") });
  assert.equal((await raw(t.page)).body.toString(), "<p>the page that was linked</p>");
  rmSync(join(dir, "swapped.html"));
  symlinkSync(join(dir, "sibling.html"), join(dir, "swapped.html"));
  const r = await raw(t.page);
  assert.equal(r.status, 404);
  assert.doesNotMatch(r.body.toString(), /beside it/);
});

test("a ticket is not a login: a page holding one can't reach the OS's own routes", async () => {
  const t = await mint(SITE);
  // what a page in the sandbox could try, with the only secret it has
  const tries: Record<string, string>[] = [{}, { cookie: `bwos=${t.ticket}` }, { authorization: `Bearer ${t.ticket}` }, { cookie: `bwos=${t.ticket}`, referer: `${box.base}${t.page}` }, { "x-preview-ticket": t.ticket }];
  for (const headers of tries) {
    for (const path of ["/os/api/config", `/os/api/config?ticket=${t.ticket}`, "/os/api/files/list?ws=p:night-school&path=", "/os/api/files/raw?ws=p:night-school&path=Web/site/.env",
      "/os/api/library/file?path=Documents/page.html", "/os/api/preview/info?ws=p:night-school&path=Web/site/index.html", "/os/api/agent/projects"]) {
      const r = await raw(path, headers);
      assert.equal(r.status, 403, `GET ${path} with ${JSON.stringify(Object.keys(headers))}`);
      assert.doesNotMatch(r.body.toString(), /workspaces|SECRET/);
    }
    for (const [method, path] of [["POST", "/os/api/files/write"], ["POST", "/os/api/preview/html"], ["POST", "/os/api/files/mkdir"], ["PUT", "/os/api/office/file?loc=f/p:night-school/Docs/x.docx"], ["DELETE", "/os/api/office/recent?loc=x"]]) {
      const r = await raw(path, { ...headers, "content-type": "application/json" }, method);
      assert.equal(r.status, 403, `${method} ${path} with ${JSON.stringify(Object.keys(headers))}`);
    }
    // the app itself: sent to the login page
    const home = await raw("/", headers);
    assert.deepEqual([home.status, home.headers.location], [303, "/os/login"]);
  }
  // a request from the sandbox says so: its Origin is "null", and the server refuses it even with the owner's cookie
  const nullOrigin = await raw("/os/api/files/write", { cookie: `bwos=${TOKEN}`, origin: "null", "content-type": "application/json" }, "POST");
  assert.equal(nullOrigin.status, 403, "a write from an origin-less page is refused");
  // and the login cookie is never needed, read or set on the ticket route
  const withCookie = await raw(t.page, { cookie: `bwos=${TOKEN}` });
  assert.deepEqual([withCookie.status, withCookie.headers["set-cookie"]], [200, undefined]);
});

test("a ticket lapses when it sits idle", async () => {
  const t = await mint({ ws: "p:night-school", path: "Web/other/index.html" });
  assert.equal((await raw(t.page)).status, 200);
  await new Promise((r) => setTimeout(r, IDLE * 0.6));
  assert.equal((await raw(`${t.base}/other.css`)).status, 200, "in use: still good, and the clock starts again");
  await new Promise((r) => setTimeout(r, IDLE * 0.6));
  assert.equal((await raw(t.page)).status, 200);
  await new Promise((r) => setTimeout(r, IDLE + 300));
  assert.equal((await raw(t.page)).status, 404, "idle past the limit: gone");
  assert.equal((await raw(`${t.base}/other.css`)).status, 404);
  const again = await mint({ ws: "p:night-school", path: "Web/other/index.html" });
  assert.notEqual(again.ticket, t.ticket, "asking again gives a new one");
  assert.equal((await raw(again.page)).status, 200);
});

test("info and thumbnails: what the preview header shows, through the same path checks", async () => {
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  const md = await api.get(`/os/api/preview/info?${q({ ws: "p:night-school", path: "Docs/notes.md" })}`);
  assert.equal(md.status, 200, JSON.stringify(md.data));
  assert.deepEqual([md.data.name, md.data.size, md.data.editable, md.data.where, md.data.at], ["notes.md", 8, true, "Night School → Docs", null]);
  assert.ok(!Number.isNaN(Date.parse(md.data.mtime)));
  const ro = await api.get(`/os/api/preview/info?${q({ ws: "0", path: "site/index.html" })}`);
  assert.deepEqual([ro.data.name, ro.data.editable], ["index.html", false], "a read-only workspace: nothing to edit");
  const lib = await api.get(`/os/api/preview/info?${q({ library: "Documents/page.html" })}`);
  assert.deepEqual([lib.status, lib.data.name, lib.data.where, lib.data.at.library], [200, "page.html", "Library → Documents", "Documents/page.html"]);
  // an agent's absolute path that is really inside a project is found there, so its page gets its folder
  const doc = await api.get(`/os/api/preview/info?${q({ doc: join(box.dir, "nas", "20 - Business", "Night School", "Web", "site", "index.html") })}`);
  assert.equal(doc.status, 200, JSON.stringify(doc.data));
  assert.deepEqual(doc.data.at.files, { ws: "p:night-school", path: "Web/site/index.html" });
  for (const bad of [{ ws: "p:night-school", path: "../../../outside/secret.html" }, { ws: "p:night-school", path: "Web/site/leak/secret.html" }, { library: "../outside/secret.html" }, { doc: join(box.dir, "outside", "secret.html") }, { ws: "p:night-school", path: "Docs/nope.md" }, { ws: "p:night-school", path: "Docs" }]) {
    const r = await api.get(`/os/api/preview/info?${q(bad as any)}`);
    assert.ok(r.status === 400 || r.status === 404, `${JSON.stringify(bad)} → ${r.status}`);
  }
  const thumb = await fetch(`${box.base}/os/api/preview/thumb?${q({ ws: "p:night-school", path: "Docs/photo.png", w: "64" })}`, { headers: { cookie: `bwos=${TOKEN}` } });
  assert.deepEqual([thumb.status, thumb.headers.get("content-type")], [200, "image/webp"]);
  assert.equal((await api.get(`/os/api/preview/thumb?${q({ ws: "p:night-school", path: "Docs/notes.md" })}`)).status, 404, "no picture of a text file");
  assert.equal((await api.get(`/os/api/preview/thumb?${q({ ws: "p:night-school", path: "../../../outside/secret.html" })}`)).status, 400);
});
