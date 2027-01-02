// What's done in an artifact, on its way to the OS. The OS's screen and the phone app both save through this file (the app
// carries a copy, written by scripts/artifact-box.ts and never changed there). No DOM, no Node, no React.
//
// A page hands over all it keeps at every change. Only what changed since the last time goes to the OS (these words set,
// these gone), so two screens with the same artifact open don't undo each other. Whatever went out once keeps its number
// and its words until the OS answers: asked again, the OS sees it has that one already (`taken`), so an answer lost on the
// way can't put an old score back over a newer one. What's done meanwhile waits for its own turn. Each part says which
// start it counts from, so nothing from before a Start Over comes back after it.
import type { Saved } from "./model.ts";

export type Change = { /** counts Start Overs */ start: number; set: Saved; gone: string[] };
/** One send: the parts one screen hasn't heard back about, each by its number, in their order. */
export type Sent = { screen: string; parts: (Change & { n: number })[] };
/** What the store keeps for one artifact. `heard`: the last part taken from each screen, and the count of saves it made. */
export type Kept = { saved: Saved; heard: [screen: string, n: number, saves: number][] };
/** `saves`: the store's count now. `was`: everything counted after this one is this very send's. `start`: its Start Overs.
 *  `wait`: it didn't arrive, or nobody knows, and is asked again; without it, it's the OS's own no, and nothing was taken. */
export type Answer = { ok: true; saves: number; was: number; start: number } | { ok: false; wait?: boolean; words?: string };
export type Send = (sent: Sent, leaving: boolean) => Promise<Answer>;
/** Where a page starts: what the OS had, after how many saves, since which start. */
export type From = { start: number; saves: number; saved: Saved };

/** How many screens a store remembers for one artifact, and the most parts in one send. */
const SCREENS = 40, PARTS = 4;
export const PARTS_MAX = PARTS * 2;

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
export function changeOf(was: Saved, is: Saved, start: number): Change | null {
  const set = Object.entries(is).filter(([k, v]) => !has(was, k) || was[k] !== v), gone = Object.keys(was).filter((k) => !has(is, k));
  return set.length || gone.length ? { start, set: Object.fromEntries(set), gone } : null;
}
/** One change after another, both from the same start, as one. */
export function joined(a: Change, b: Change): Change {
  const out = new Set(b.gone);
  return { start: b.start, set: Object.fromEntries([...Object.entries(a.set).filter(([k]) => !out.has(k)), ...Object.entries(b.set)]), gone: [...new Set([...a.gone.filter((k) => !has(b.set, k)), ...b.gone])] };
}
export function applied(saved: Saved, c: Pick<Change, "set" | "gone">): Saved {
  const out = new Set(c.gone);
  return Object.fromEntries([...Object.entries(saved).filter(([k]) => !out.has(k)), ...Object.entries(c.set)]);
}
/** What a send does to the store: `kept` as it is after it, or null when nothing in it is new. The OS and the app's
 *  practice OS both go by this. */
export function taken(had: Kept, at: { saves: number; start: number }, sent: Sent): { kept: Kept | null; saves: number; was: number; start: number } {
  const last = had.heard.find((h) => h[0] === sent.screen), n = last?.[1] ?? 0;
  const fresh = sent.parts.filter((p) => p.n > n && p.start === at.start);
  // the last save was this one, and its answer got lost: it's still only this screen's
  const was = last && last[2] === at.saves && sent.parts.some((p) => p.n === n) ? at.saves - 1 : at.saves;
  if (!fresh.length) return { ...at, kept: null, was };
  const saves = at.saves + 1;
  return { start: at.start, saves, was, kept: { saved: fresh.reduce<Saved>(applied, had.saved), heard: [[sent.screen, fresh.at(-1)!.n, saves] as [string, number, number], ...had.heard.filter((h) => h !== last)].slice(0, SCREENS) } };
}

/** `saves`: the store's count up to which this page holds everything. `tell`: once, that it isn't saved. `old`: this page is
 *  from before a Start Over; it should open again. */
type Page = { start: number; saves: number; tell: (words: string) => void; old: () => void };
/** `held`: the pages that have it in them already. */
type Piece = Change & { held: Set<Page> };
type Line = {
  screen: string; send: Send; /** gone out, no answer yet: never changed again */ out: (Piece & { n: number })[]; waiting: Piece | null; going: boolean; turn: number; timer: ReturnType<typeof setTimeout> | null;
  /** the OS said no to what waits: it goes again with the next change, not by itself */ refused: boolean;
  told: boolean; hurry: boolean; pages: Set<Page>; idle: ((all: boolean) => void)[];
};

const MS = { wait: 700, again: 6_000, alone: 30_000, settle: 8_000 };
const lines = new Map<string, Line>();
let count = 0;
const both = (a: Piece | null, b: Piece): Piece => (a ? { ...joined(a, b), held: new Set([...a.held].filter((p) => b.held.has(p))) } : b);

/** One page's saving. `key`: the OS and the artifact. `screen`: a word of this app's or tab's own, 6 to 40 letters. */
export function makeSaver(key: string, screen: string, send: Send, on: { tell: (words: string) => void; old: () => void }, ms = MS) {
  const l: Line = lines.get(key) ?? { screen, send, out: [], waiting: null, going: false, turn: 0, timer: null, refused: false, told: false, hurry: false, pages: new Set(), idle: [] };
  lines.set(key, l);
  l.send = send;
  const me: Page = { start: 0, saves: 0, ...on };
  let had: Saved = {};

  const stop = () => { if (l.timer) clearTimeout(l.timer); l.timer = null; };
  const later = (after: number) => { stop(); l.timer = setTimeout(() => void go(), after); };
  const tell = (words?: string) => { if (l.told) return; const last = [...l.pages].at(-1); if (last) { l.told = true; last.tell(words ?? "What you did in it isn’t saved yet."); } };
  const rest = (all: boolean) => { for (const f of l.idle.splice(0)) f(all); };
  const pieces = (): Piece[] => (l.waiting ? [...l.out, l.waiting] : l.out);
  const busy = () => l.going || (pieces().length > 0 && !l.refused);
  async function go(leaving = false): Promise<void> {
    stop();
    if (l.going && !leaving) { l.hurry = true; return; }
    if (l.waiting && (!l.out.length || (leaving && l.out.length < PARTS))) { l.out.push({ ...l.waiting, n: ++count }); l.waiting = null; }
    const parts = [...l.out];
    if (!parts.length) return rest(true);
    const turn = ++l.turn, open = [...l.pages].map((p) => [p, p.start] as const);
    l.going = true; l.refused = false;
    const r = await l.send({ screen: l.screen, parts: parts.map(({ n, start, set, gone }) => ({ n, start, set, gone })) }, leaving).catch((): Answer => ({ ok: false, wait: true }));
    if (r.ok) {
      l.told = false; l.out = l.out.filter((p) => !parts.includes(p));
      for (const [p, start] of open) {
        if (!l.pages.has(p) || p.start !== start) continue; // (it opened again meanwhile)
        if (start !== r.start) p.old();
        else if (r.was <= p.saves && parts.every((x) => x.held.has(p))) p.saves = Math.max(p.saves, r.saves);
      }
    }
    if (turn !== l.turn) return; // a later send holds all of it
    l.going = false;
    if (!r.ok && !r.wait) { // none of it was taken, so it can still change: with what was done meanwhile it may fit
      l.refused = !l.waiting;
      l.waiting = pieces().reduce<Piece | null>(both, null); l.out = [];
    }
    if (!r.ok && (r.wait ? r.words : l.refused)) tell(r.words);
    const hurry = l.hurry;
    l.hurry = false;
    if (!busy()) return rest(true);
    const lost = !r.ok && !!r.wait;
    if (lost) rest(false);
    later(lost ? (l.pages.size ? ms.again : ms.alone) : hurry ? 0 : ms.wait);
  }

  return {
    /** A page starts from here. */
    open(from: From) {
      me.start = from.start; me.saves = from.saves; had = from.saved;
      l.out = l.out.filter((x) => x.start >= from.start);
      if (l.waiting && (l.refused || l.waiting.start < from.start)) l.waiting = null;
      l.refused = false; l.pages.add(me);
      const on = pieces();
      if (!changeOf(from.saved, on.reduce<Saved>(applied, from.saved), 0)) for (const x of on) x.held.add(me);
    },
    /** What the OS has, with what's still on its way there. */
    whole: (from: From): Saved => (l.refused ? from.saved : pieces().filter((x) => x.start === from.start).reduce<Saved>(applied, from.saved)),
    /** What the page keeps now: all of it, as the page hands it over. */
    changed(saved: Saved) {
      const c = changeOf(had, saved, me.start);
      had = saved;
      if (!c) return;
      if (l.waiting && l.waiting.start > c.start) return me.old();
      if (l.waiting && l.waiting.start < c.start) l.waiting = null;
      l.waiting = both(l.waiting, { ...c, held: new Set([me]) }); l.refused = false;
      if (!l.timer && !l.going) later(ms.wait);
    },
    /** Now, not in a moment. `leaving`: the tab is going away, so all of it goes again, even what's on its way. */
    now(leaving = false) { if (busy()) void go(leaving); },
    /** Everything has arrived (true), or it can't just now. Asked before a page opens, so it starts from the last of it. */
    settle(): Promise<boolean> {
      if (!busy()) return Promise.resolve(true);
      return new Promise((ok) => { const t = setTimeout(() => ok(false), ms.settle); l.idle.push((all) => { clearTimeout(t); ok(all); }); void go(); });
    },
    busy,
    /** It was started over: what waited from before never goes. */
    over(start: number) {
      l.out = l.out.filter((x) => x.start >= start);
      if (l.waiting && l.waiting.start < start) { l.waiting = null; l.refused = false; }
      if (!pieces().length) stop();
    },
    /** More was done in it elsewhere than this page holds (`saves`: the OS's count), and nothing waits here: open it again. */
    behind: (saves: number) => !busy() && saves > me.saves,
    /** The page is gone. What's still waiting goes on by itself. */
    leave() { l.pages.delete(me); if (busy()) void go(); },
  };
}
export type Saver = ReturnType<typeof makeSaver>;
