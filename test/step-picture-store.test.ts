// What a page holds of the step pictures it draws (src/lib/step-picture-store.ts): a picture is asked about and fetched only
// while a tile of it is near the screen, through a small queue; the bytes held stay under the page's budget however many
// pictures a chat has (one off screen is let go, its address revoked once, and fetched again when it comes back); a check
// that failed for a moment is asked again and recovers; a file removed between the check and the fetch settles on "gone";
// nothing is asked again once nobody is looking; a late answer never replaces a newer one; what's known is bounded; and no
// bytes are fetched until every picture near the screen has said its size and the screen has been drawn with them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPictureStore } from "../src/lib/step-picture-store.ts";

const MB = 1024 * 1024;
type Reply = { status?: number; json?: unknown; bytes?: number; fail?: boolean; wait?: Promise<void> };
function harness(opts: Record<string, number> = {}, screen = false) {
  const routes = new Map<string, () => Reply>();
  const asked: string[] = [];
  const made = new Map<string, number>(); // object address → bytes
  const revoked: string[] = [];
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let clock = 0, ids = 0;
  const frames: (() => void)[] = []; // what waits for the page to be drawn again (only with `screen`)
  const store = createPictureStore({
    ...(screen ? { afterLayout: (fn: () => void) => { frames.push(fn); } } : {}),
    fetch: (async (u: string) => {
      asked.push(u);
      const r = routes.get(u)?.() ?? { status: 404, json: { state: "gone" } };
      if (r.wait) await r.wait;
      if (r.fail) throw new TypeError("Failed to fetch");
      const status = r.status ?? 200;
      return {
        ok: status >= 200 && status < 300, status,
        json: async () => r.json,
        blob: async () => new Blob([new Uint8Array(r.bytes ?? 10)]),
      } as unknown as Response;
    }) as typeof fetch,
    createURL: (b: Blob) => { const u = `blob:${++ids}`; made.set(u, b.size); return u; },
    revokeURL: (u: string) => { revoked.push(u); },
    setTimeout: (fn: () => void, ms: number) => { const id = ++ids; timers.push({ at: clock + ms, fn, id }); return id; },
    clearTimeout: (id: number) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
  }, opts);
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  const advance = async (ms: number) => {
    clock += ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= clock).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      due.fn();
      await settle();
    }
    await settle();
  };
  const held = () => { let n = 0; for (const [u, b] of made) if (!revoked.includes(u)) n += b; return n; };
  /** The page is drawn: first the screen says what's near now (`says`), then what waited for the drawing runs. */
  const draw = async (says: () => void = () => {}) => { says(); for (const fn of frames.splice(0)) fn(); await settle(); };
  return { store, routes, asked, made, revoked, settle, advance, held, draw };
}
const pic = (h: ReturnType<typeof harness>, name: string, bytes: number) => {
  const url = `/p?path=${name}`, check = `${url}&check=1`;
  h.routes.set(check, () => ({ json: { state: "kept", width: 10, height: 10, bytes } }));
  h.routes.set(url, () => ({ bytes }));
  return { url, check };
};

test("a chat with more than 64 MB of pictures stays under the budget; one off screen is let go once, and drawn again when it's back", async () => {
  const h = harness();
  const pics = [0, 1, 2, 3, 4].map((k) => pic(h, `p${k}.png`, 20 * MB));
  const tiles = pics.map((p) => h.store.watch(p.url, p.check, true));
  // nothing near the screen: nothing asked
  await h.settle();
  assert.deepEqual(h.asked, []);
  for (const t of tiles.slice(0, 4)) t.near(true);
  await h.settle();
  assert.ok(h.held() <= 64 * MB, `held ${h.held() / MB} MB`);
  assert.equal(pics.slice(0, 4).filter((p) => h.store.picture(p.url).src).length, 3, "three of the four near ones drawn; the fourth waits for room");
  assert.ok(!h.asked.includes(pics[4].check), "the one far off isn't even asked about");
  // the first scrolls away: it's let go (once), and the waiting one is drawn
  tiles[0].near(false);
  await h.settle();
  assert.ok(h.store.picture(pics[3].url).src, "the fourth drawn once there's room");
  assert.equal(h.store.picture(pics[0].url).src, undefined);
  assert.equal(h.store.picture(pics[0].url).state, "kept", "still known as kept: only its bytes went");
  assert.ok(h.held() <= 64 * MB, `held ${h.held() / MB} MB`);
  // back on screen, with another gone off
  tiles[1].near(false);
  tiles[0].near(true);
  await h.settle();
  assert.ok(h.store.picture(pics[0].url).src, "drawn again");
  assert.ok(h.held() <= 64 * MB, `held ${h.held() / MB} MB`);
  assert.equal(new Set(h.revoked).size, h.revoked.length, "each address revoked exactly once");
  for (const t of tiles) t.release();
});

test("a picture that's near the screen or being drawn is never let go under it", async () => {
  const h = harness();
  const [a, b, c, d] = [0, 1, 2, 3].map((k) => pic(h, `q${k}.png`, 30 * MB));
  const ta = h.store.watch(a.url, a.check, true), tb = h.store.watch(b.url, b.check, true);
  ta.near(true); tb.near(true);
  await h.settle();
  const src = h.store.picture(a.url).src;
  assert.ok(src && h.store.picture(b.url).src);
  const tc = h.store.watch(c.url, c.check, true), td = h.store.watch(d.url, d.check, true);
  tc.near(true); td.near(true);
  await h.settle();
  assert.equal(h.store.picture(a.url).src, src, "the near one keeps its address");
  assert.ok(!h.revoked.includes(src!));
  assert.ok(h.held() <= 64 * MB);
  for (const t of [ta, tb, tc, td]) t.release();
});

test("a check that failed for a moment is asked again and recovers; it isn't remembered as 'can't be shown'", async () => {
  const h = harness();
  const p = pic(h, "blip.png", 1000);
  let first = true;
  h.routes.set(p.check, () => (first ? ((first = false), { fail: true }) : { json: { state: "kept", width: 4, height: 3, bytes: 1000 } }));
  const t = h.store.watch(p.url, p.check, true);
  t.near(true);
  await h.settle();
  assert.equal(h.store.picture(p.url).state, "loading", "still being asked about");
  await h.advance(2000);
  assert.equal(h.store.picture(p.url).state, "kept");
  assert.ok(h.store.picture(p.url).src);
  t.release();
});

test("a file removed between the check and the fetch settles on the 'gone' message, not a tile that spins", async () => {
  const h = harness();
  const p = pic(h, "removed.png", 1000);
  h.routes.set(p.url, () => ({ status: 404, json: { state: "gone", error: "This image isn't kept any more." } }));
  const t = h.store.watch(p.url, p.check, true);
  t.near(true);
  await h.settle();
  await h.advance(20_000);
  assert.equal(h.store.picture(p.url).state, "gone");
  t.release();
});

test("one retry sequence per picture across remounts, and none once nobody is looking", async () => {
  const h = harness();
  const p = pic(h, "down.png", 1000);
  h.routes.set(p.check, () => ({ fail: true }));
  const t1 = h.store.watch(p.url, p.check, true);
  t1.near(true);
  await h.settle();
  // drawn again (a fold and an open): the same picture, still one sequence
  const t2 = h.store.watch(p.url, p.check, true);
  t2.near(true);
  await h.settle();
  assert.equal(h.asked.filter((u) => u === p.check).length, 1, "asked once, not once per tile");
  t1.release(); t2.release();
  const before = h.asked.length;
  await h.advance(60_000);
  assert.equal(h.asked.length, before, "nothing asked once nobody is looking");
  // looked at again later: asked afresh
  const t3 = h.store.watch(p.url, p.check, true);
  t3.near(true);
  await h.settle();
  assert.equal(h.asked.length, before + 1);
  t3.release();
});

test("a late answer never replaces a newer one", async () => {
  const h = harness({ entries: 1 });
  const p = pic(h, "slow.png", 1000);
  let open!: () => void;
  const late = new Promise<void>((r) => { open = r; });
  let n = 0;
  h.routes.set(p.check, () => (++n === 1 ? { wait: late, json: { state: "gone" } } : { json: { state: "kept", width: 1, height: 1, bytes: 1000 } }));
  const t1 = h.store.watch(p.url, p.check, true);
  t1.near(true);
  await h.settle();
  t1.release();
  // what it knew is let go (another picture took its place), then it's drawn again and answered at once
  const other = pic(h, "other.png", 10);
  const to = h.store.watch(other.url, other.check, false);
  to.near(true);
  await h.settle();
  to.release();
  const t2 = h.store.watch(p.url, p.check, true);
  t2.near(true);
  await h.settle();
  assert.equal(h.store.picture(p.url).state, "kept");
  open();
  await h.settle();
  assert.equal(h.store.picture(p.url).state, "kept", "the first, late answer is dropped");
  t2.release();
});

test("what's known of pictures nobody draws any more is bounded", async () => {
  const h = harness({ entries: 50 });
  for (let k = 0; k < 300; k++) {
    const p = pic(h, `m${k}.png`, 10);
    const t = h.store.watch(p.url, p.check, false);
    t.near(true);
    await h.settle();
    t.release();
  }
  assert.ok(h.store.size() <= 50, `${h.store.size()} kept`);
});

test("checks and fetches go through a small queue", async () => {
  const h = harness();
  let inFlight = 0, most = 0, open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const tiles = [];
  for (let k = 0; k < 10; k++) {
    const p = pic(h, `z${k}.png`, 10);
    h.routes.set(p.check, () => { inFlight++; most = Math.max(most, inFlight); return { wait: gate.then(() => { inFlight--; }), json: { state: "kept", width: 1, height: 1, bytes: 10 } }; });
    const t = h.store.watch(p.url, p.check, true);
    t.near(true);
    tiles.push(t);
  }
  await h.settle();
  assert.ok(most <= 4, `at most a few at once: ${most}`);
  open();
  await h.settle();
  await h.settle();
  for (const t of tiles) t.release();
});

test("no bytes until every picture near the screen has said its size and the screen is drawn with them: six small boxes open, four stay near", async () => {
  // six steps open as six small boxes, all near the screen; with their sizes the last two are pushed away
  const h = harness({}, true);
  const pics = [0, 1, 2, 3, 4, 5].map((k) => pic(h, `open${k}.png`, 10));
  const tiles = pics.map((p) => h.store.watch(p.url, p.check, true));
  for (const t of tiles) t.near(true);
  await h.settle();
  const bytes = () => h.asked.filter((u) => !u.includes("check=1"));
  assert.equal(h.asked.filter((u) => u.includes("check=1")).length, 6, "all six were asked about");
  assert.deepEqual(bytes(), [], "nothing fetched before the page was drawn with their sizes");
  for (const p of pics) assert.equal(h.store.picture(p.url).state, "kept");
  // drawn: the screen says the last two are away now
  await h.draw(() => { tiles[4].near(false); tiles[5].near(false); });
  assert.deepEqual(bytes(), pics.slice(0, 4).map((p) => p.url), "only the four still near");
  // one comes back near: fetched then
  tiles[4].near(true);
  await h.settle();
  assert.deepEqual(bytes().at(-1), pics[4].url);
  assert.equal(bytes().length, 5);
  for (const t of tiles) t.release();
});

test("a picture whose check keeps failing doesn't hold the others' bytes back", async () => {
  const h = harness({}, true);
  const a = pic(h, "fine.png", 10), b = pic(h, "stuck.png", 10);
  h.routes.set(b.check, () => ({ fail: true }));
  const ta = h.store.watch(a.url, a.check, true), tb = h.store.watch(b.url, b.check, true);
  ta.near(true); tb.near(true);
  await h.settle();
  await h.draw();
  assert.ok(h.store.picture(a.url).src, "the one that answered is drawn while the other waits to be asked again");
  ta.release(); tb.release();
});
