// What Family → Kitchen's page keeps (src/lib/kitchen-data.ts), in Node with a stand-in fetch: a save or a file load
// that comes back after demo mode was switched on (or off) is never kept, so the real kitchen can't show on the demo
// screen. The module's own imports have no file endings (Vite's way), so a small resolve hook adds ".ts" for them.
// Everything here is made up.
import "./bruce-page.ts"; // The owner's own OS, as his server writes it into the page: before anything from src/
import { register } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

register("data:text/javascript," + encodeURIComponent(`export async function resolve(spec, ctx, next) {
  try { return await next(spec, ctx); }
  catch (e) { if (e?.code === "ERR_MODULE_NOT_FOUND" && /^\\.\\.?\\//.test(spec) && !/\\.[a-z]+$/.test(spec)) return next(spec + ".ts", ctx); throw e; }
}`));
const data = await import("../src/lib/kitchen-data.ts");
const { setDemoView } = await import("../src/lib/demo-mode.ts");

const REAL = { tonight: { day: "2026-12-07", dinner: { kind: "words", text: "The real family's dinner" } }, dishes: [{ name: "The real family's dish" }] };
/** fetch answers when the test says so: the next request's answer waits on `answer`. */
function held() {
  let answer!: (r: Response) => void;
  const got = new Promise<Response>((r) => { answer = r; });
  globalThis.fetch = (async () => got) as typeof fetch;
  return (body: unknown, status = 200) => answer(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

test("a save that comes back after demo mode was switched on isn't kept, and says nothing", async () => {
  setDemoView(false);
  const answer = held();
  const saving = data.kitchenDo({ kind: "leftover", what: "Soup" });
  setDemoView(true); // pressed DEMO while the save was on its way
  answer({ ok: true, note: "The real family's dish added.", view: REAL });
  const r = await saving;
  assert.equal(data.kitchenSnapshot().data, null, "the real kitchen isn't in what the demo screen shows");
  assert.equal(r.note, undefined, "and no real words come back to say");
  setDemoView(false);
});

test("a file load that comes back after demo mode was switched on isn't kept either", async () => {
  setDemoView(false);
  const answer = held();
  const loading = data.kitchenImport({ dishes: [{ name: "Pie" }] });
  setDemoView(true);
  answer({ added: ["The real family's dish"], skipped: [], view: REAL });
  await loading;
  assert.equal(data.kitchenSnapshot().data, null);
  setDemoView(false);
});

test("one that comes back in the mode it started in is kept as before", async () => {
  setDemoView(false);
  const answer = held();
  const saving = data.kitchenDo({ kind: "leftover", what: "Soup" });
  answer({ ok: true, note: "Leftovers saved.", view: REAL });
  assert.equal((await saving).note, "Leftovers saved.");
  assert.deepEqual(data.kitchenSnapshot().data, REAL);
  setDemoView(true); // and switching the mode clears it
  assert.equal(data.kitchenSnapshot().data, null);
  setDemoView(false);
});

// ── final round, item 9: what a person is told when a request didn't go ──
const answers = (make: () => Promise<Response>) => { globalThis.fetch = (async () => make()) as typeof fetch; };
const reply = (body: string, status: number, type = "application/json") => Promise.resolve(new Response(body, { status, headers: { "content-type": type } }));
const OFFLINE = "Couldn't reach the OS just now. Try again in a moment.";
const told = async (run: Promise<unknown>) => { try { await run; } catch (e) { return (e as Error).message; } return "(it went through)"; };

test("a change that didn't reach the OS says so in one plain line, never the browser's or a proxy's own words", async () => {
  setDemoView(false);
  answers(() => Promise.reject(new TypeError("Failed to fetch")));
  assert.equal(await told(data.kitchenDo({ kind: "leftover", what: "Soup" })), OFFLINE);
  answers(() => reply("<html><body>502 Bad Gateway nginx</body></html>", 502, "text/html"));
  assert.equal(await told(data.kitchenDo({ kind: "leftover", what: "Soup" })), OFFLINE);
  answers(() => reply("", 504));
  assert.equal(await told(data.kitchenDo({ kind: "leftover", what: "Soup" })), OFFLINE);
  answers(() => reply(JSON.stringify({ error: "this feature is off on this OS" }), 404));
  assert.equal(await told(data.kitchenDo({ kind: "leftover", what: "Soup" })), OFFLINE);
  // Kitchen's own refusals are shown as they are, and so is demo mode's
  answers(() => reply(JSON.stringify({ error: "Someone changed Soup since you opened it. Look again, then make your change.", kitchen: true }), 409));
  assert.equal(await told(data.kitchenDo({ kind: "leftover", what: "Soup" })), "Someone changed Soup since you opened it. Look again, then make your change.");
  answers(() => reply(JSON.stringify({ error: "Demo mode — nothing was saved or sent" }), 423));
  assert.equal(await told(data.kitchenDo({ kind: "leftover", what: "Soup" })), "Demo mode — nothing was saved or sent");
});

test("a file that didn't load says so plainly; the kitchen's own refusal of it is shown as it is", async () => {
  answers(() => Promise.reject(new TypeError("Failed to fetch")));
  assert.equal(await told(data.kitchenImport({ dishes: [] })), "That file couldn't be loaded just now. Try again in a moment.");
  answers(() => reply(JSON.stringify({ error: "Nothing was added. Dish 1: Give the dish a name.", kitchen: true }), 400));
  assert.equal(await told(data.kitchenImport({ dishes: [{}] })), "Nothing was added. Dish 1: Give the dish a name.");
});

// ── round four, fix 1 (Neon N2): a scan typed as a 12-digit UPC-A, or with spaces, finds the picture the house keeps
// under its 13 digits ──
test("a scan's picture is found by the barcode as the house keeps it, however it was typed", async () => {
  setDemoView(false);
  const view = { ...REAL, pics: { "0088123456706": "v1" } };
  for (const typed of ["088123456706", "0 88123 45670 6", "0088123456706"]) {
    const answer = held();
    const saving = data.kitchenDo({ kind: "scan", code: typed } as any);
    answer({ unknown: true, view });
    assert.equal((await saving).pic, "v1", typed);
  }
  assert.equal(data.picCodeOf("088123456706"), "0088123456706");
  assert.equal(data.picCodeOf("12"), null, "not a barcode: no picture, nothing thrown");
});
