// The recap inside the phone's app (docs/RECAP.md). The app opens one page with no address and no network, made from this
// file by scripts/recap-page.ts, and draws its own buttons over it. The page only plays the show and makes the files; the
// app speaks to it through `window.recap`, and hears back in small messages.
import { drawPicture, filmOf, lasts, markOf, pictureSize, shared, type Cut } from "./film.ts";
import { canFilm, fileName, film, loadFonts, picture } from "./make.ts";
import { ground } from "./pen.ts";
import { play, type Player } from "./player.ts";
import { scenesFor, type Scene } from "./scenes.ts";
import type { Recap } from "./types.ts";

declare const FONTS: { display: string; sans: string };
type Said =
  | { do: "up"; of: number; /** seconds a video of each kind lasts */ short: number; all: number }
  | { do: "films"; /** whether a video is made faster than it plays; null: not at all */ how: "fast" | "slow" | null }
  | { do: "scene"; at: number; id: string; bg: string; fg: string; dark: boolean }
  | { do: "looks"; looks: { id: string; words: string; tall: number; src: string }[] }
  | { do: "way"; job: number; part: number }
  | { do: "file"; job: number; name: string; type: string; size: number; parts: number }
  | { do: "part"; job: number; n: number; data: string }
  | { do: "failed"; job: number };
/** A file goes over in parts this big, each one asked for. (A multiple of 3, so every part is whole on its own.) */
const PART = 3 * 256 * 1024;
const tell = (m: Said) => (window as unknown as { ReactNativeWebView?: { postMessage: (s: string) => void } }).ReactNativeWebView?.postMessage(JSON.stringify(m));

type Room = { /** what the app's own buttons cover at the top and the bottom */ top: number; bottom: number; /** where the bars go */ bars: number };
const free = { top: 0, bottom: 0 }, fit = (o: Room) => { free.top = o.top; free.bottom = o.bottom; document.documentElement.style.setProperty("--bars", `${o.bars}px`); };
let r: Recap | null = null, scenes: Scene[] = [], player: Player | null = null, busy: AbortController | null = null, made: { job: number; bytes: Uint8Array } | null = null;

const base64 = (b: Uint8Array) => {
  const own = (b as { toBase64?: () => string }).toBase64;
  if (own) return own.call(b);
  let s = "";
  for (let i = 0; i < b.length; i += 32_768) s += String.fromCharCode(...b.subarray(i, i + 32_768));
  return btoa(s);
};
async function hand(job: number, make: (signal: AbortSignal) => Promise<Blob>, what: string) {
  busy?.abort();
  const mine = busy = new AbortController(), y = r!;
  made = null;
  try {
    const b = await make(mine.signal), bytes = new Uint8Array(await b.arrayBuffer());
    if (mine.signal.aborted) return;
    made = { job, bytes };
    tell({ do: "file", job, name: fileName(y, what, b.type), type: b.type, size: bytes.length, parts: Math.ceil(bytes.length / PART) });
  } catch { if (!mine.signal.aborted) tell({ do: "failed", job }); }
  finally { if (busy === mine) busy = null; }
}

const recap = {
  async start(year: Recap, o: Room & { still: boolean }) {
    fit(o); r = year; scenes = scenesFor(year);
    await loadFonts(FONTS.display, FONTS.sans);
    player?.end();
    player = play(document.getElementById("show")!, scenes, { still: o.still, free, onScene(at) {
      const s = scenes[at], g = ground(s.ground);
      tell({ do: "scene", at, id: s.id, bg: g.bg, fg: g.fg, dark: s.ground === "blue" || s.ground === "navy" });
    } });
    const secs = (cut: Cut) => Math.round(lasts(filmOf(year, cut, false)));
    tell({ do: "up", of: scenes.length, short: secs("short"), all: secs("all") });
  },
  room(o: Room) { fit(o); player?.fit(); },
  hold(on: boolean) { player?.hold(on); },
  go(id: string) { const i = scenes.findIndex((s) => s.id === id); if (i >= 0) player?.go(i); },
  replay() { player?.replay(); },
  /** Every picture there is to share, small: the card first. (And, now that somebody means to share, how a video goes.) */
  looks(money: boolean) {
    if (!r) return;
    void canFilm().then((how) => tell({ do: "films", how }));
    const y = r, all = shared(y, money), card = all.filter((s) => s.id === "card");
    tell({ do: "looks", looks: [...card, ...all.filter((s) => s.id !== "card")].map((s) => {
      const { w, h } = pictureSize(s.id), c = document.createElement("canvas"), x = c.getContext("2d", { alpha: false })!;
      c.width = w; c.height = h; drawPicture(x, y, s.id);
      return { id: s.id, words: s.words, tall: h / w, src: c.toDataURL("image/jpeg", 0.86) };
    }) });
  },
  /** (`money`: the owner said yes to it for this one. Without that, a picture with money in it isn't made at all.) */
  picture(job: number, id: string, money: boolean) {
    const y = r;
    if (y) void hand(job, async () => { if (!shared(y, money === true).some((s) => s.id === id)) throw new Error("Not one to share"); return picture(y, id); }, id === "card" ? "Recap" : "Recap Screen");
  },
  film(job: number, cut: Cut, money: boolean) {
    const y = r;
    if (!y) return;
    let said = -1;
    void hand(job, (signal) => film(filmOf(y, cut, money === true), markOf(y), { signal, onWay(p) { const n = Math.floor(p * 100); if (n !== said) { said = n; tell({ do: "way", job, part: n / 100 }); } } }), "Recap");
  },
  part(job: number, n: number) { if (made?.job === job) tell({ do: "part", job, n, data: base64(made.bytes.subarray(n * PART, (n + 1) * PART)) }); },
  /** The app has it all, or doesn't want it any more. */
  stop() { busy?.abort(); busy = null; made = null; },
};
Object.defineProperty(window, "recap", { value: Object.freeze(recap) });
