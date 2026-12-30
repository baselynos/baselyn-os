// What the owner reads when a request fails (src/lib/api.ts, src/lib/plain-error.ts, and the Catalog and Updates
// screens): the server's own plain words when it sent them as JSON, otherwise a fixed sentence. Never a status code, a
// raw response (a proxy's page, a crash's text), a file path, a system error code or the browser's network error.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { looksRaw, plainError } from "../src/lib/plain-error.ts";
import { OWNER_FALLBACK, ownerError, ownerFailure } from "../server/owner-words.ts";

const REPO = resolve(import.meta.dirname, "..");

// the interface's own imports leave off ".ts" (Vite finds them); so does this, for src/lib/api.ts
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier)) {
        for (const ext of [".ts", ".tsx"]) { try { return next(specifier + ext, context); } catch {} }
      }
      throw e;
    }
  },
});

test("plainError passes the server's own plain words and nothing else", () => {
  const FALLBACK = "Could not install the add-on. Nothing on your OS was changed.";
  const own = (message: string) => Object.assign(new Error(message), { plain: true });
  assert.equal(plainError(own("This add-on changed in the catalog since you opened it."), FALLBACK), "This add-on changed in the catalog since you opened it.");
  for (const raw of [
    "ENOENT: no such file or directory, open '/home/owner/bwos/addons/hello/addon.json'",
    "EACCES: permission denied",
    "EXDEV: cross-device link not permitted, rename",
    "Could not read /srv/os/data/catalog-addons/txn.json",
    "See ~/bwos/update.log",
    "HTTP 502",
    "<html><body>502 Bad Gateway</body></html>",
    "",
    "x".repeat(500),
  ]) assert.equal(plainError(own(raw), FALLBACK), FALLBACK, raw.slice(0, 60));
  // not the server's own words: a network error, a thrown string, nothing at all
  assert.equal(plainError(new TypeError("Failed to fetch"), FALLBACK), FALLBACK);
  assert.equal(plainError(Object.assign(new Error("HTTP 500"), { plain: false }), FALLBACK), FALLBACK);
  assert.equal(plainError("boom", FALLBACK), FALLBACK);
  assert.equal(plainError(null, FALLBACK), FALLBACK);
  // the catalog's own words with a repository name in them are fine
  assert.equal(plainError(own("Only official Bruce Works add-ons from baselynos/os-catalog can be installed in this version."), FALLBACK), "Only official Bruce Works add-ons from baselynos/os-catalog can be installed in this version.");
});

test("a failed request never carries a status code or a raw reply as its words (src/lib/api.ts)", async () => {
  (globalThis as any).window = { dispatchEvent() {} };
  const replies: [number, string, string][] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    const [status, body, type] = replies.shift()!;
    return new Response(body, { status, headers: { "content-type": type } });
  }) as typeof fetch;
  try {
    const { api, SERVER_TROUBLE } = await import("../src/lib/api.ts");
    const fail = async (status: number, body: string, type = "application/json") => {
      replies.push([status, body, type]);
      try { await api("/os/api/x"); } catch (e: any) { return e; }
      assert.fail("should have failed");
    };
    const FALLBACK = "Could not load the catalog. Try again in a moment.";
    // a proxy's error page, with a path in it
    const page = await fail(502, "<html><body>502 Bad Gateway at /home/owner/bwos</body></html>", "text/html");
    assert.deepEqual([page.message, page.plain, page.status], [SERVER_TROUBLE, false, 502]);
    assert.equal(plainError(page, FALLBACK), FALLBACK);
    // a crash's plain text
    const text = await fail(500, "Error: ENOENT: no such file or directory, open '/srv/os/data/x'\n    at Object.openSync (node:fs:573:18)", "text/plain");
    assert.deepEqual([text.message, text.plain], [SERVER_TROUBLE, false]);
    // JSON without words of its own, or an empty reply
    assert.equal((await fail(500, "{}")).message, SERVER_TROUBLE);
    assert.equal((await fail(503, "")).message, SERVER_TROUBLE);
    assert.equal((await fail(500, JSON.stringify({ error: { code: "EACCES" } }))).message, SERVER_TROUBLE);
    // the server's own words, marked plain, come through, with its extra fields
    const own = await fail(409, JSON.stringify({ error: "An OS update or another add-on change is running. Try again when it's finished.", plain: true, extra: 1 }));
    assert.deepEqual([own.message, own.plain, own.status, own.data.extra], ["An OS update or another add-on change is running. Try again when it's finished.", true, 409, 1]);
    assert.equal(plainError(own, FALLBACK), own.message);
    // an "error" the server didn't mark plain (a library's, a parser's, an older route's) is never shown as it is, even
    // when it reads like a sentence
    for (const [body, words] of [
      [{ error: "Unexpected token h in JSON at position 7" }, "Unexpected token h in JSON at position 7"],
      [{ error: "The skin is broken.", plain: "true" }, "The skin is broken."],
      [{ error: "fonts/soft.woff2: not a font file", plain: 1 }, "fonts/soft.woff2: not a font file"],
    ] as const) {
      const unmarked = await fail(400, JSON.stringify(body));
      assert.deepEqual([unmarked.message, unmarked.plain], [words, false]);
      assert.equal(plainError(unmarked, FALLBACK), FALLBACK, words);
    }
    assert.doesNotMatch(SERVER_TROUBLE, /\d{3}|HTTP/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the Catalog and Updates screens show failed requests through plainError only", () => {
  for (const file of ["src/views/settings-catalog.tsx", "src/views/settings-updates.tsx", "src/lib/updates.ts"]) {
    const src = readFileSync(join(REPO, file), "utf8");
    assert.doesNotMatch(src, /\be\?\.message|\be\.message|String\(e\)|\bHTTP \$\{/, `${file} shows an error's own text`);
    assert.match(src, /plainError\(e, "/, `${file} maps its errors`);
  }
  const api = readFileSync(join(REPO, "src", "lib", "api.ts"), "utf8");
  assert.doesNotMatch(api, /text\.slice\(|`HTTP \$\{/, "api.ts never makes a reply's text or status into words");
});

test("the server marks only plain words for the owner as plain, and sends one fixed sentence otherwise (server/owner-words.ts)", () => {
  const warn = console.warn;
  const logged: string[] = [];
  console.warn = (m: string) => { logged.push(m); };
  try {
    assert.deepEqual(ownerError("An OS update is running right now. Try again when it's finished.", "updates"), { error: "An OS update is running right now. Try again when it's finished.", plain: true });
    for (const raw of [
      "ENOENT: no such file or directory, open '/srv/os/data/catalog-addons/txn.json'",
      "Could not read /home/owner/bwos/addons/defs.ts",
      "HTTP 502",
      "<b>oops</b>",
      "x".repeat(401),
      "",
      "   ",
      null,
      undefined,
      { code: "EACCES" },
    ]) assert.deepEqual(ownerError(raw, "catalog"), { error: OWNER_FALLBACK }, String(raw).slice(0, 40));
    assert.ok(logged.some((m) => m.includes("txn.json")), "what was held back goes to the log");
    // a thrown error: always the fixed sentence, whatever it says; its details to the log only
    logged.length = 0;
    assert.deepEqual(ownerFailure(new SyntaxError("Unexpected token } in JSON at position 12"), "catalog"), { error: OWNER_FALLBACK });
    assert.deepEqual(ownerFailure(new Error("This reads like a sentence."), "catalog"), { error: OWNER_FALLBACK });
    assert.match(logged.join("\n"), /SyntaxError: Unexpected token/);
  } finally {
    console.warn = warn;
  }
  assert.equal(looksRaw(OWNER_FALLBACK), false);
  for (const raw of ["EACCES: permission denied", "/etc/passwd", "HTTP 500", "<html>"]) assert.equal(looksRaw(raw), true, raw);
});

test("Settings → Updates and the Catalog's routes answer through the plain-words boundary only (server/index.ts)", () => {
  const src = readFileSync(join(REPO, "server", "index.ts"), "utf8");
  const routes = [...src.matchAll(/^on\("(?:GET|PUT|POST|DELETE)", "\/os\/api\/(?:updates|catalog)[^"]*", (.*)$/gm)];
  assert.ok(routes.length >= 11, `found ${routes.length}`);
  for (const r of routes) assert.match(r[1], /^ownerRoute\("(updates|catalog)", /, r[0]);
  const start = src.indexOf('on("GET", "/os/api/updates"');
  const block = src.slice(start, src.indexOf("\n// ", src.indexOf('on("DELETE", "/os/api/catalog/addons/:id"')));
  assert.doesNotMatch(block, /json\(res, \d{3}, \{ error/, "no route sends an error body of its own making");
});
