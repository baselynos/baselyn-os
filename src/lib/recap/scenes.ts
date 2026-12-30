// The recap's scenes, in order: each one a sentence and one drawing, worked out from the numbers alone (pen.ts). A scene
// that would have nothing true or interesting to say on this OS isn't in the list, so someone who started two weeks ago
// gets a shorter recap, never an empty one. An owner with one agent gets their own set in place of the crew's.
import { HABITS } from "./habits.ts";
import { dotUnit, tiles } from "./shapes.ts";
import { C, clamp, dice, EDGE, inOut, num, out, part, spring, W, type Bit, type Ground, type Pen } from "./pen.ts";
import type { Recap } from "./types.ts";
import { brief, clockName, dayName, hourName, KIND, listed, many, percent, spell, stretch } from "./words.ts";

export type Scene = {
  id: string; ground: Ground; /** seconds it stays up */ secs: number;
  /** All of it in words, for someone who can't see it. */ words: string;
  /** Has money in it: left out of what's shared unless the owner says so. */ money?: true;
  draw: (p: Pen) => void;
};
const { PI } = Math;
const pol = (x: number, y: number, r: number, a: number) => [x + r * Math.cos(a), y + r * Math.sin(a)] as const;
const plain = (bits: Bit[]) => bits.map((b) => (typeof b === "string" ? b : b.hot)).join("");

type Made = { bits: Bit[]; sub?: string; more?: string; secs?: number; money?: true; art: (p: Pen, top: number, bottom: number) => void };
const scene = (id: string, g: Ground, m: Made): Scene => ({
  id, ground: g, secs: m.secs ?? 6, words: [plain(m.bits), m.sub, m.more].filter(Boolean).join(" "), ...(m.money ? { money: true as const } : {}),
  draw: (p) => {
    const top = p.say(g, m.bits, m.sub ?? "");
    const ends = m.more ? p.note(m.more, p.room.bottom, g === "paper" ? C.ink : g === "lime" ? C.olive : C.pale, out(part(p.t, 1.1, 0.6)), { up: true }) - 16 : p.room.bottom;
    m.art(p, top + 20, ends);
  },
});
const counted = (n: number, before = "", after = ""): Bit => ({ hot: before + num(n) + after, count: n, before, after });

// ── the scenes ───────────────────────────────────────────
function messages(r: Recap, crew: string): Scene {
  const since = r.from.slice(5) > "01-14" ? `Since ${dayName(r.from, true)}, as far back as the records go.` : `${many(r.days.filter(Boolean).length, "day")} of the year had one in it.`;
  // the bubbles are as wide as the owner's messages are long
  const order = [4, 1, 6, 3, 8, 0, 5, 2, 7];
  return scene("messages", "blue", { bits: ["You sent ", crew, " ", counted(r.messages), r.messages === 1 ? " message." : " messages."], sub: since, art(p, top, bottom) {
    const tall = 30, gap = 8, n = Math.min(12, Math.floor((bottom - top) / (tall + gap)));
    for (let i = 0; i < n; i++) {
      const mine = i % 3 !== 1, words = r.lengths.mix[order[i % 9]] ?? 8, wide = mine ? 54 + clamp(Math.sqrt(words) / 9) * 200 : 90 + ((i * 53) % 90);
      const k = part(p.t, 0.25 + i * 0.13, 0.5), y = bottom - (i + 1) * (tall + gap) + gap, x = mine ? W - EDGE - wide : EDGE;
      const fade = clamp((y - top + tall) / 120, 0.25, 1);
      p.own(() => {
        p.fill(mine ? C.lime : C.mid, clamp(k * 2) * fade);
        p.c.translate(mine ? x + wide : x, y + tall + (1 - spring(k)) * 26); p.c.scale(0.7 + 0.3 * spring(k), 0.7 + 0.3 * spring(k));
        p.box(mine ? -wide : 0, -tall, wide, tall, mine ? [15, 15, 4, 15] : [15, 15, 15, 4]);
      });
    }
  } });
}

function hour(r: Recap): Scene {
  const most = Math.max(...r.hours, 1), top = r.hours.indexOf(most), night = r.hours.slice(0, 5).reduce((a, b) => a + b, 0) / Math.max(1, r.messages);
  const sub = night >= 0.01 ? `And ${percent(night)} of your messages came between midnight and 5 AM.` : night > 0 ? "You almost never write between midnight and 5 AM." : "Not one message between midnight and 5 AM.";
  return scene("hour", "paper", { bits: [{ hot: hourName(top) }, " is your hour."], sub, art(p, y0, y1) {
    const R = Math.min(W - EDGE * 2, y1 - y0) / 2 - 12, x = W / 2, y = (y0 + y1) / 2, inner = R * 0.42, wide = Math.min(15, R * 0.115);
    p.own(() => { p.c.globalAlpha = out(part(p.t, 0, 0.6)) * 0.9; p.arc(x, y, R + 4, 0, PI * 2, 1.5, "#D5DEF8"); });
    r.hours.forEach((v, h) => {
      const a = (h / 24) * 2 * PI - PI / 2, long = Math.max(0.02, v / most) * (R - inner) * out(part(p.t, 0.15 + h * 0.035, 0.7));
      if (long < 0.5) return;
      const [x1, y1] = pol(x, y, inner + wide / 2, a), [x2, y2] = pol(x, y, inner + Math.max(wide / 2 + 0.1, long - wide / 2), a);
      p.own(() => { const c = p.c; c.strokeStyle = h === top ? C.blue : h < 5 ? C.navy : C.soft; c.lineWidth = wide; c.lineCap = "round"; c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke(); });
    });
    for (const [h, l] of [[0, "12 AM"], [6, "6 AM"], [12, "12 PM"], [18, "6 PM"]] as const) {
      const [lx, ly] = pol(x, y, inner * (h % 12 ? 0.58 : 0.7), (h / 24) * 2 * PI - PI / 2);
      p.text(l, lx, ly + 5, { size: Math.min(14, inner * 0.24), weight: 600, color: C.ink, align: "center", alpha: out(part(p.t, 0.3, 0.5)) });
    }
    // the hour's own name, at the end of its spoke
    const k = spring(part(p.t, 1.15, 0.5)), [tx, ty] = pol(x, y, R + 2, (top / 24) * 2 * PI - PI / 2);
    p.at(clamp(tx, EDGE + 28, W - EDGE - 28), ty, k, () => { p.fill(C.blue); p.box(-28, -13, 56, 26, 13); p.text(hourName(top), 0, 5, { size: 14, weight: 700, align: "center" }); });
  } });
}

function steps(r: Recap, crew: string, they: string): Scene {
  const { unit, dots } = dotUnit(r.steps);
  const jobs = r.jobs >= 10 ? ` ${they} also ran ${many(r.jobs, "job")} on a schedule while you did something else.` : "";
  return scene("steps", "blue", { bits: [`${crew} took `, counted(r.steps), " steps to get it done."], more: `${unit === 1 ? "Each dot is one step." : `Each dot is ${num(unit)}.`}${jobs}`, art(p, y0, y1) {
    const wide = W - EDGE * 2, tall = y1 - y0;
    let cols = 8;
    while (cols < 40 && Math.ceil(dots / cols) * (wide / cols) > tall) cols++;
    const cell = wide / cols, shown = Math.ceil(dots * (1 - Math.pow(1 - part(p.t, 0.2, 1.7), 1.5)));
    for (let i = 0; i < shown; i++) {
      const age = part(p.t, 0.2 + 1.7 * (1 - Math.pow(1 - i / dots, 1 / 1.5)), 0.3);
      p.fill(age < 1 ? C.lime : C.soft); p.dot(EDGE + ((i % cols) + 0.5) * cell, y0 + (Math.floor(i / cols) + 0.5) * cell, Math.min(8, cell * 0.36) * spring(Math.max(age, 0.4)));
    }
  } });
}

function sparked(r: Recap): Scene {
  const each = Math.round(r.asked / r.messages), per = each > 120 ? dotUnit(each * 4.3).unit : 1, n = Math.max(1, Math.round(each / per));
  return scene("sparked", "navy", { bits: ["Every message you sent set off ", counted(each), " steps."], sub: r.work.steps > each * 2 ? `The biggest one took ${num(r.work.steps)}.` : "", more: per > 1 ? `Each square is ${num(per)} steps.` : "", art(p, y0, y1) {
    const wide = W - EDGE * 2, tall = y1 - y0 - 62, x0 = EDGE, gy = y0 + 62;
    let cols = clamp(Math.floor(Math.sqrt((n * wide) / tall)), 1, n);
    while (cols < 26 && Math.ceil(n / cols) * (wide / cols) > tall) cols++;
    // (a last row that's full, or nearly, when a column or three more does it)
    if (n > 12) cols = [0, 1, 2, 3].map((x) => cols + x).sort((a, b) => ((a - (n % a)) % a) / a - ((b - (n % b)) % b) / b)[0];
    const cell = Math.min(104, wide / cols), pop = spring(part(p.t, 0.1, 0.45));
    // what falls out of it, in waves from the bubble's corner
    for (let i = 0; i < n; i++) {
      const cx = i % cols, cy = Math.floor(i / cols), k = part(p.t, 0.55 + (cx + cy) * 0.055, 0.4);
      if (k <= 0) continue;
      p.at(x0 + (cx + 0.5) * cell, gy + (cy + 0.5) * cell, spring(k), () => { const s = cell * 0.74; p.fill((cx * 7 + cy * 5) % 9 === 0 ? C.lime : C.mid); p.box(-s / 2, -s / 2, s, s, s * 0.24); });
    }
    const ring = part(p.t, 0.45, 0.6);
    if (ring > 0 && ring < 1) p.own(() => { p.c.globalAlpha = 1 - ring; p.arc(x0 + 48, y0 + 22, 20 + ring * 70, 0, PI * 2, 3, C.lime); });
    p.at(x0 + 48, y0 + 22, pop, () => { p.fill(C.lime); p.box(-48, -20, 96, 40, [20, 20, 20, 5]); p.fill(C.navy); for (const d of [-14, 0, 14]) p.dot(d, 0, 4); });
  } });
}

function did(r: Recap): Scene {
  const known = r.kinds.filter((k) => k.kind !== "other"), [a, ...rest] = known, all = r.steps || 1;
  const share = a.n / all, four = known.slice(0, 4), look = [[C.blue, C.white], [C.navy, C.white], [C.soft, C.navy], [C.lime, C.navy]] as const;
  return scene("did", "paper", { bits: [{ hot: KIND[a.kind].lead }, share >= 0.45 ? " was half the job." : " led the way."], sub: rest.length ? `${KIND[a.kind].said(a.n)}, then ${listed(rest.slice(0, 2).map((k) => KIND[k.kind].said(k.n)))}.` : `${KIND[a.kind].said(a.n)}.`, art(p, y0, y1) {
    const blocks = tiles(four.map((k) => k.n), EDGE, y0, W - EDGE * 2, Math.min(330, y1 - y0), 8);
    blocks.forEach((b, i) => {
      const k = i ? out(part(p.t, 0.55 + i * 0.13, 0.55)) : spring(part(p.t, 0.1, 0.7));
      if (k <= 0) return;
      const [bg, fg] = look[i], w = b.w * (i ? 1 : k), h = b.h * (i ? 1 : k), dy = i ? (1 - k) * 60 : 0;
      p.own(() => {
        p.fill(bg, i ? clamp(k * 1.6) : 1); p.box(b.x, b.y + dy, w, h, 18);
        const seen = clamp((k - 0.5) * 2), size = clamp(Math.min(b.w / 5.2, b.h / 3.2), 17, 42);
        p.text(brief(four[i].n), b.x + 14, b.y + dy + 12 + size * 0.8, { size, face: "display", color: fg, alpha: seen, most: b.w - 24 });
        if (b.h > size + 34) p.text(KIND[four[i].kind].tag, b.x + 14, b.y + dy + 18 + size * 0.8 + 16, { size: 15, weight: 600, color: fg, alpha: seen, most: b.w - 24 });
      });
    });
  } });
}

function crew(r: Recap): Scene {
  const all = [...r.agents].sort((a, b) => b.share - a.share), [a, ...rest] = all, shown = rest.slice(0, 6);
  const big = shown.filter((x) => x.share >= 0.02), small = shown.filter((x) => x.share < 0.02);
  // (everybody's in it once: by name, or in the number at the end)
  const most = big.slice(0, 3), last = big.length < 4 && small.length < 4 ? small : [], left = rest.length - most.length - last.length;
  const sub = [most.length ? `${listed(most.map((x) => `${x.name} had ${percent(x.share)}`))}.` : "", last.length ? `${listed(last.map((x) => x.name))} ${last.length > 1 ? "split" : "had"} the last bit.` : "", left > 0 ? `${spell(left)} more pitched in.`.replace(/^./, (c) => c.toUpperCase()) : ""].filter(Boolean).join(" ");
  return scene("crew", "blue", { bits: [{ hot: a.name }, ` did ${percent(a.share)} of the thinking.`], sub, art(p, y0, y1) {
    const wide = W - EDGE * 2, cols = shown.length > 3 ? 2 : 1, side = shown.length > 3 ? 62 : 84;
    const lead = Math.min(wide - (side + 12) * cols, y1 - y0 - 30, 208), cy = (y0 + y1) / 2 - 8;
    const k = spring(part(p.t, 0.1, 0.6));
    p.face(EDGE + lead / 2, cy, lead, { pop: k, look: Math.sin(clamp((p.t - 1.2) / 0.9) * PI) * 1.2 });
    p.text(a.name, EDGE + lead / 2, cy + lead / 2 + 24, { size: 19, face: "display", align: "center", alpha: out(part(p.t, 0.7, 0.4)), most: lead });
    // the rest, the one that did the most first, read across: a row stands on one line
    const per = Math.ceil(shown.length / cols), row = Math.min((y1 - y0) / per, side + 36), x0 = EDGE + lead + 12 + side / 2, y = cy - (row * per) / 2;
    const size = (share: number) => clamp(Math.min(lead * Math.sqrt(share / Math.max(a.share, 0.01)), side * Math.sqrt(share / Math.max(shown[0].share, 0.01))), 38, side);
    shown.forEach((g, i) => {
      const s = size(g.share), gx = x0 + (i % cols) * (side + 12), foot = y + Math.floor(i / cols) * row + side;
      p.face(gx, foot - s / 2, s, { skin: C.soft, seed: i + 2, pop: spring(part(p.t, 0.45 + i * 0.12, 0.5)) });
      p.text(g.name, gx, foot + 19, { size: 15, weight: 600, align: "center", alpha: out(part(p.t, 0.8 + i * 0.12, 0.4)), most: side + 11 });
    });
  } });
}

function stretchOf(r: Recap): Scene {
  const one = r.agents[0].name, long = r.work.minutes >= 20;
  const bits: Bit[] = long ? [`${one} stayed on one job for `, { hot: stretch(r.work.minutes) }, " straight."] : [`${one} took `, counted(r.work.steps), " steps on a single job."];
  return scene("stretch", "blue", { bits, sub: long && r.work.steps > 20 ? `The busiest job took ${num(r.work.steps)} steps.` : "", art(p, y0, y1) {
    const R = Math.min(W - EDGE * 2, y1 - y0) / 2 - 18, x = W / 2, y = (y0 + y1) / 2, k = inOut(part(p.t, 0.4, 1.5));
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * 2 * PI - PI / 2, big = i % 5 === 0, [x1, y1] = pol(x, y, R + 8, a), [x2, y2] = pol(x, y, R + (big ? 17 : 13), a);
      p.own(() => { p.c.globalAlpha = out(part(p.t, i * 0.008, 0.4)); p.c.strokeStyle = i / 60 <= k && k > 0 ? C.lime : C.mid; p.c.lineWidth = big ? 3 : 1.6; p.c.beginPath(); p.c.moveTo(x1, y1); p.c.lineTo(x2, y2); p.c.stroke(); });
    }
    p.arc(x, y, R - 6, 0, PI * 2, 14, C.mid);
    p.arc(x, y, R - 6, -PI / 2, -PI / 2 + k * PI * 1.999, 14, C.lime);
    p.face(x, y - 8, R * 0.98, { pop: spring(part(p.t, 0.05, 0.55)), look: Math.sin(clamp((p.t - 0.6) / 1.3) * PI * 2) * 1.3 });
    p.text(one, x, y + R * 0.5 + 22, { size: 18, face: "display", align: "center", alpha: out(part(p.t, 0.6, 0.4)), most: R * 1.15 });
  } });
}

function streak(r: Recap): Scene {
  const first = r.streak.days >= r.days.length, from = Math.max(0, Math.round((Date.parse(r.streak.from) - Date.parse(r.from)) / 86_400_000)), n = r.days.length;
  const sub = first ? "Not one day missed since you started." : `${dayName(r.streak.from)} to ${dayName(r.streak.to)}. ${r.gap.days > 1 ? `Your longest break was ${many(r.gap.days, "day")}.` : "You never took two days off in a row."}`;
  return scene("streak", "paper", { bits: ["You showed up ", counted(r.streak.days), " days in a row."], sub, art(p, y0, y1) {
    const wide = W - EDGE * 2, tall = y1 - y0;
    let cols = 7;
    while (cols < 28 && Math.ceil(n / cols) * (wide / cols) > tall) cols++;
    const cell = wide / cols, s = cell * 0.8, run = part(p.t, 0.6, 1.4);
    const spot = (i: number) => [EDGE + ((i % cols) + 0.5) * cell, y0 + (Math.floor(i / cols) + 0.5) * cell] as const;
    for (let i = 0; i < n; i++) {
      const k = out(part(p.t, 0.05 + (i / n) * 0.4, 0.35)), [x, y] = spot(i);
      p.own(() => { p.fill(r.days[i] ? C.soft : "#DEE6FB", k); p.box(x - s / 2, y - s / 2, s, s, s * 0.28); });
    }
    const reach = r.streak.days * inOut(run);
    for (let i = 0; i < Math.ceil(reach); i++) {
      const [x, y] = spot(from + i), fresh = clamp((reach - i) / Math.max(3, r.streak.days * 0.06)), big = s * (1 + 0.22 * Math.sin(fresh * PI) * (run < 1 ? 1 : 0));
      p.fill(C.blue); p.box(x - big / 2, y - big / 2, big, big, big * 0.28);
    }
    const cap = (i: number, k: number) => { const [x, y] = spot(i); p.fill(C.lime); p.dot(x, y, s * 0.24 * spring(k)); };
    cap(from, part(p.t, 0.6, 0.3)); cap(from + r.streak.days - 1, part(p.t, 1.9, 0.4));
  } });
}

function loud(r: Recap): Scene {
  const at = Math.round((Date.parse(r.best.day) - Date.parse(r.from)) / 86_400_000), n = Math.min(15, r.days.length), start = clamp(at - 7, 0, r.days.length - n);
  const bars = r.days.slice(start, start + n), active = r.days.filter(Boolean).length, normal = r.messages / Math.max(1, active), times = r.best.messages / normal;
  const sub = `${many(r.best.messages, "message")}${r.best.steps ? ` and ${many(r.best.steps, "step")}` : ""}. ${times >= 1.8 ? `About ${spell(Math.round(times))} times a normal day.` : ""}`.trim();
  return scene("loud", "blue", { bits: [{ hot: dayName(r.best.day, true) }, " was your loudest day."], sub, art(p, y0, y1) {
    const wide = W - EDGE * 2, floor = y1 - 24, tall = floor - y0 - 10, w = wide / n, scale = tall / r.best.messages, line = floor - normal * scale;
    bars.forEach((v, i) => {
      const peak = start + i === at, k = peak ? spring(part(p.t, 0.95, 0.7)) : out(part(p.t, 0.3 + i * 0.03, 0.5)), h = Math.max(v ? 5 : 2, v * scale) * k;
      p.fill(peak ? C.lime : C.mid); p.box(EDGE + i * w + w * 0.13, floor - h, w * 0.74, h, 5);
      if (peak) p.text(dayName(r.best.day), clamp(EDGE + (i + 0.5) * w, EDGE + 22, W - EDGE - 22), floor + 19, { size: 15, weight: 700, align: "center", alpha: out(part(p.t, 1.3, 0.4)), color: C.lime });
    });
    const k = inOut(part(p.t, 0.1, 0.7));
    p.own(() => { p.c.setLineDash([5, 6]); p.c.strokeStyle = C.white; p.c.lineWidth = 1.6; p.c.beginPath(); p.c.moveTo(EDGE, line); p.c.lineTo(EDGE + wide * k, line); p.c.stroke(); });
    const right = at - start < n / 2;
    p.text("Normal day", right ? W - EDGE : EDGE, line - 9, { size: 15, weight: 600, align: right ? "right" : "left", alpha: out(part(p.t, 0.7, 0.4)) });
  } });
}

function laughs(r: Recap): Scene {
  const n = r.said.laugh, every = Math.round(r.messages / n), sub = every <= 40 ? `That's a laugh every ${every < 2 ? "message" : `${every} messages`}.` : "Mostly business. Mostly.";
  // theirs, as they type it: the bubbles are shared out the way the laughs were
  const [first, ...others] = r.laughs, all = r.laughs.reduce((sum, l) => sum + l.n, 0), only = !others.length || first.n > all * 0.9;
  const how = `${only ? "Always" : first.n > all / 2 ? "Mostly" : "Usually"} ${first.how === "😂" ? "the crying-laughing face." : `“${first.how}.”`}`;
  const drawn = (i: number) => { let left = ((i * 0.618 + 0.2) % 1) * all; for (const l of r.laughs) { left -= l.n; if (left < 0) return l.how; } return first.how; };
  return scene("laugh", "lime", { bits: ["You laughed ", counted(n), n === 1 ? " time." : " times."], sub: `${how} ${sub}`, art(p, y0, y1) {
    const names = r.agents.slice(0, 5), x = W / 2, size = names.length > 1 ? 84 : Math.min(150, (y1 - y0) * 0.38), floor = y1 - size / 2 - 8, roll = dice(11);
    const many = clamp(Math.round((floor - size / 2 - y0) / 17), 6, 16);
    // the laughs go up like bubbles and stay up at the end, spread out so none sits on another
    for (let i = 0; i < many; i++) {
      const s = 17 + roll() * 17, lx = EDGE + 20 + ((0.3 + i * 0.7549) % 1) * (W - EDGE * 2 - 40), ly = y0 + 20 + ((0.1 + i * 0.5698) % 1) * Math.max(20, floor - size / 2 - y0 - 44), k = part(p.t, 0.25 + i * 0.1, 0.7);
      if (k <= 0) continue;
      p.at(lx + Math.sin(p.t * 1.6 + i) * 3, floor + (ly - floor) * out(k), spring(clamp(k * 1.4)), () => {
        const how = drawn(i), color = i % 4 === 0 ? C.blue : C.navy, alpha = 0.35 + 0.65 * k;
        if (how === "😂") p.joy(s * 0.62, color, alpha); else p.text(how, 0, s / 3, { size: s, face: "display", color, align: "center", alpha });
      }, (roll() - 0.5) * 0.5);
    }
    names.forEach((_, i) => {
      const fx = names.length > 1 ? x + (i - (names.length - 1) / 2) * Math.min(size + 6, (W - EDGE * 2) / names.length) : x, s = names.length > 1 ? Math.min(size, (W - EDGE * 2) / names.length - 8) : size;
      p.face(fx, floor - Math.abs(Math.sin(p.t * 7 + i * 1.1)) * 7 * clamp(1 - (p.t - 3.6)), s, { skin: C.white, mood: p.t > 0.5 ? "laugh" : "open", seed: i, pop: spring(part(p.t, 0.05 + i * 0.07, 0.5)) });
    });
  } });
}

/** The word that's most theirs: a wall of it, and the owner saying it one more time. */
function habit(r: Recap, one: string): Scene {
  const [mine, ...next] = r.habits, line = HABITS[mine.word].line.replaceAll("{one}", one);
  return scene("habit", "navy", { bits: ["You said ", { hot: `“${mine.word.replace(" ", "\u00a0")}”` }, " ", counted(mine.n), " times."], sub: line, more: next.length ? `Also very you: ${listed([...next].sort((a, b) => b.n - a.n).map((h) => `“${h.word}” (${num(h.n)})`))}.` : undefined, art(p, y0, y1) {
    const tall = 46, rows = Math.max(3, Math.floor((y1 - y0 + 8) / tall)), top = y0 + (y1 - y0 - rows * tall) / 2, mid = Math.floor((rows - 1) / 2), size = 40;
    p.font(size, "display");
    const step = p.width(mine.word) + 20, before = Math.ceil(W / step); // (it runs on past both sides: a tablet is wider)
    for (let i = 0; i < rows; i++) {
      const y = top + i * tall + size * 0.82, way = i % 2 ? 1 : -1, slide = (((i * 0.37 * step + way * p.t * 9) % step) + step) % step - step;
      for (let n = -before, x = slide - before * step; x < W * 2; x += step, n++) p.text(mine.word, x, y, { size, face: "display", color: C.mid, alpha: 0.42 * out(part(p.t, 0.15 + Math.abs(i - mid) * 0.09 + Math.max(0, n) * 0.05, 0.5)) });
    }
    // said once more, out loud
    const k = spring(part(p.t, 0.95, 0.5)), big = 62, cy = top + (mid + 0.5) * tall;
    p.font(big, "display");
    const wide = Math.min(W - EDGE * 2 - 40, p.width(mine.word) + 52), high = 96, right = W - EDGE;
    p.at(right - 8, cy + high / 2, k, () => { p.fill(C.lime); p.box(8 - wide, -high, wide, high, [28, 28, 7, 28]); p.text(mine.word, 8 - wide / 2, -high / 2 + big * 0.3, { size: big, face: "display", color: C.navy, align: "center", most: wide - 40 }); }, Math.sin(p.t * 2.2) * 0.012 * k);
    p.face(EDGE + 40, Math.min(y1 - 42, cy + high / 2 + 58), 80, { skin: C.white, mood: p.t > 1.15 && p.t < 2.5 ? "wide" : "open", look: 0.7, pop: spring(part(p.t, 0.5, 0.5)) });
  } });
}

function manners(r: Recap, one: string): Scene {
  const n = r.said.please + r.said.thanks, rate = n / r.messages, spot = clamp(rate / 0.3, 0.06, 0.94);
  const sub = rate < 0.05 ? `Straight to business. ${one} didn't take it personally.` : rate < 0.2 ? `Just in case ${one} remembers later.` : "Somebody raised you right.";
  return scene("manners", "paper", { bits: n ? ["You said please and thanks ", counted(n), n === 1 ? " time." : " times."] : ["You never once said ", { hot: "please" }, "."], sub, art(p, y0, y1) {
    const y = (y0 + y1) / 2, wide = W - EDGE * 2, k = out(part(p.t, 0.1, 0.5)), at = spot * spring(part(p.t, 0.5, 1.1)), x = EDGE + 34 + (wide - 68) * at;
    p.fill("#DEE6FB"); p.box(EDGE, y - 17, wide * k, 34, 17);
    p.fill(C.blue); p.box(EDGE, y - 17, x - EDGE, 34, 17);
    p.face(x, y, 88, { skin: C.navy, screen: C.navy, eyes: C.lime, mood: p.t > 2.2 && rate >= 0.05 ? "laugh" : "open", pop: spring(part(p.t, 0.2, 0.5)) });
    p.text("All Business", EDGE, y + 74, { size: 15, weight: 600, color: C.ink, alpha: k }); p.text("Raised Right", W - EDGE, y + 74, { size: 15, weight: 600, color: C.ink, align: "right", alpha: k });
  } });
}

function essay(r: Recap, one: string): Scene {
  const n = r.lengths.longest;
  return scene("essay", "blue", { bits: ["Your shortest message was 1\u00a0word. Your longest was ", counted(n), "."], sub: r.lengths.one > 9 ? `${one} got ${num(r.lengths.one)} of the short ones.` : `${one} rolled with both.`, art(p, y0, y1) {
    const small = spring(part(p.t, 0.2, 0.4)), wide = W - EDGE * 2;
    p.at(W - EDGE, y0 + 16, small, () => { p.fill(C.lime); p.box(-40, -14, 40, 28, [14, 14, 4, 14]); p.fill(C.navy); p.box(-28, -3, 16, 6, 3); });
    p.text("1 word", W - EDGE - 52, y0 + 21, { size: 14, weight: 600, align: "right", alpha: small });
    const full = y1 - y0 - 48, tall = Math.max(0, full * inOut(part(p.t, 0.85, 1.2)));
    if (tall < 24) return;
    p.fill(C.lime); p.box(EDGE, y0 + 48, wide, tall, [20, 20, 5, 20]);
    const roll = dice(29);
    for (let y = y0 + 68; y < y0 + 48 + full - 48; y += 17) { const w = (wide - 40) * (0.62 + roll() * 0.38); if (y < y0 + 48 + tall - 14) { p.fill(C.navy, 0.8); p.box(EDGE + 20, y, w, 6.5, 3.2); } }
    p.text(`${num(n)} words`, EDGE + 20, y0 + 48 + full - 18, { size: 17, weight: 700, color: C.navy, alpha: out(part(p.t, 1.9, 0.4)) });
  } });
}

function ghost(r: Recap, one: string): Scene {
  const n = r.gap.days;
  return scene("ghost", "navy", { bits: [`You left ${one} waiting `, { hot: many(n, "day") }, " once."], sub: r.gap.back > 1 ? `Then you came back with ${many(r.gap.back, "message")}.` : "Then you came back like nothing happened.", art(p, y0, y1) {
    const size = Math.min(150, (y1 - y0) * 0.45), cy = y0 + (y1 - y0 - 70) / 2, y = cy + size / 2 + 56, k = spring(part(p.t, 0.05, 0.5));
    const shown = Math.min(n, 12), x0 = EDGE, gap = (W - EDGE * 2 - 58) / shown, done = 0.5 + shown * 0.1, home = part(p.t, done + 0.25, 0.5);
    p.face(W / 2, cy, size, { pop: k, look: home < 1 ? clamp((p.t - 0.4) * 3) : 0.4, mood: p.t > done + 0.35 ? "wide" : p.t > 0.9 && p.t < done - 0.1 && Math.floor(p.t * 2.2) % 3 === 0 ? "shut" : "open" });
    for (let i = 0; i < shown; i++) { p.fill(C.mid, out(part(p.t, 0.5 + i * 0.1, 0.3))); p.dot(x0 + (i + 0.5) * gap, y, Math.min(7, gap * 0.3)); }
    [[0, 0, 13], [19, -17, 9], [17, 18, 10], [-10, -23, 7], [-7, 25, 7]].forEach(([dx, dy, s], i) => { p.fill(C.lime); p.dot(W - EDGE - 27 + dx * 0.9, y + dy, s * spring(clamp(home * 1.6 - i * 0.13))); });
  } });
}

function lateNight(r: Recap, one: string): Scene {
  const m = r.late!;
  return scene("late", "navy", { bits: ["Your latest message went out at ", { hot: clockName(m) }, "."], sub: `No judgment. ${one} was already up.`, art(p, y0, y1) {
    const floor = y1 - 66, R = Math.min(W / 2 - EDGE - 8, floor - y0 - 10), x = W / 2, k = inOut(part(p.t, 0.1, 0.9)), roll = dice(41);
    for (let i = 0; i < 34; i++) { const sx = EDGE + roll() * (W - EDGE * 2), sy = y0 + roll() * (floor - y0 - 50), s = 0.8 + roll() * 1.6; p.fill(C.pale, (0.3 + 0.5 * Math.abs(Math.sin(p.t * 1.1 + i))) * out(part(p.t, i * 0.02, 0.5))); p.dot(sx, sy, s); }
    p.arc(x, floor, R, PI, PI + PI * k, 3, C.mid);
    const a = PI + PI * clamp(m / 300) * inOut(part(p.t, 0.4, 1.1)), [mx, my] = pol(x, floor, R, a);
    p.fill(C.lime); p.dot(mx, my, 13); p.fill(C.navy); p.dot(mx + 5.5, my - 3.5, 10.5);
    p.text("12 AM", x - R - 8, floor + 26, { size: 15, weight: 600, color: C.soft, alpha: k }); p.text("5 AM", x + R + 8, floor + 26, { size: 15, weight: 600, color: C.soft, align: "right", alpha: k });
    p.face(x, floor - R * 0.2, Math.min(110, R * 0.8), { pop: spring(part(p.t, 0.25, 0.5)), mood: p.t > 1.6 ? "open" : "wide", look: 0 });
  } });
}

function money(r: Recap): Scene {
  const { used, paid } = r.money!, times = paid > 0 ? used / paid : 0;
  if (times < 1.5) return scene("money", "lime", { money: true, bits: ["You ran ", counted(used, "$"), " of AI this year."], sub: "At list prices, coding tools included.", art: stack(1, Math.round(clamp(used / 50, 1, 12)), null) });
  return scene("money", "lime", { money: true, bits: [counted(used, "$"), ` of AI for $${num(paid)} in plans.`], sub: `${times >= 2 ? `About ${num(times)} times` : "Half again"} what you paid, at list prices, coding tools included.`, art: stack(1, Math.min(40, Math.round(times)), [`$${num(paid)}`, `$${num(used)}`]) });
}
/** Two piles, every bill worth the same: as big as there's room for, so three of them fill the screen as well as forty do. */
const stack = (paid: number, used: number, cost: [string, string] | null) => (p: Pen, y0: number, y1: number) => {
  const floor = y1 - 30, w = 136, tall = floor - y0 - (cost ? 34 : 8), step = Math.min(66, tall / used), h = Math.max(2, step - Math.min(5, step * 0.18));
  const bill = (x: number, y: number, color: string, k: number) => {
    if (k <= 0) return;
    p.own(() => {
      const c = p.c;
      c.translate(x, y - (1 - out(k)) * 130); p.fill(color, clamp(k * 3)); p.box(0, 0, w, h, Math.min(9, h / 3));
      if (h > 34) {
        // big enough to look at: an agent where the president goes
        c.strokeStyle = C.lime; c.lineWidth = 1.5; c.beginPath(); c.roundRect(5, 5, w - 10, h - 10, 5); c.stroke();
        p.fill(C.lime); p.dot(w / 2, h / 2, h * 0.31); for (const cx of [19, w - 19]) p.dot(cx, h / 2, 4);
        p.fill(color); for (const side of [-1, 1]) p.box(w / 2 + side * h * 0.11 - h * 0.05, h * 0.41, h * 0.1, h * 0.18, 1.4);
      } else if (h > 5) { p.fill(C.lime); p.box(w / 2 - 10, h / 2 - Math.min(2.5, h / 5), 20, Math.min(5, h / 2.5), 2.5); }
    });
  };
  const x1 = EDGE + 6, x2 = cost ? W - EDGE - 6 - w : (W - w) / 2, k = out(part(p.t, 0.3, 0.5));
  if (cost) for (let i = 0; i < paid; i++) bill(x1, floor - h - i * step, C.navy, part(p.t, 0.1, 0.45));
  for (let i = 0; i < used; i++) bill(x2, floor - h - i * step, C.blue, part(p.t, 0.35 + (i / used) * 1.3, 0.4));
  const under = (text: string, x: number) => p.text(text, x + w / 2, floor + 23, { size: 15, weight: 600, color: C.navy, align: "center", alpha: k });
  const over = (text: string, x: number, n: number, late: number) => p.text(text, x + w / 2, floor - n * step - 9, { size: 20, face: "display", color: C.navy, align: "center", alpha: out(part(p.t, late, 0.45)), most: w });
  under("What you used", x2);
  if (cost) { under("What you paid", x1); over(cost[0], x1, paid, 0.5); over(cost[1], x2, used, 1.75); }
};

/** The four numbers on the card: each with its unit, none of them nought. */
export function cardStats(r: Recap): [string, string][] {
  const one = r.agents.length < 2, top = r.hours.indexOf(Math.max(...r.hours)), each = Math.round(r.asked / Math.max(1, r.messages));
  return ([
    [brief(r.messages), "messages"], ...(r.steps ? [[brief(r.steps), one ? "steps" : "crew steps"]] : []),
    ...(r.jobs >= 10 ? [[brief(r.jobs), "jobs on a schedule"]] : []), [hourName(top), "busiest hour"],
    ...(r.streak.days > 2 ? [[String(r.streak.days), "days in a row"]] : []), ...(each > 1 ? [[String(each), "steps per message"]] : []), [String(r.days.filter(Boolean).length), "days on the job"],
  ] as [string, string][]).slice(0, 4);
}
/** The blue card itself, `h` tall: the last scene, and the picture that gets shared. */
export function card(p: Pen, r: Recap, x: number, y: number, w: number, h: number) {
  const pad = 22, n = Math.min(r.agents.length, 7), inner = w - pad * 2;
  p.fill(C.blue); p.box(x, y, w, h, 24);
  p.mark(x + pad, y + pad, 0.44, C.white, C.lime, `Baselyn ${r.year}`);
  const stats = cardStats(r), rows = Math.ceil(stats.length / 2), base = y + h - pad - rows * 56 + 4;
  const name = Math.min(50, (h - 200) / 4.6), titleY = base - 46, faces = (y + pad + 34 + titleY - name) / 2;
  if (n < 2) {
    const s = clamp(titleY - name - (y + pad + 34) - 24, 56, 112), cx = x + w / 2;
    for (const side of [-1, 1]) [0, 1].forEach((i) => { const k = part((p.t - 0.7 - i * 0.18) % 2.6, 0, 1.2), a = p.t > 6 ? 0.8 : 0.35 + 0.65 * Math.sin(k * PI); p.own(() => { p.c.globalAlpha = p.t < 0.7 ? 0 : a; p.arc(cx, faces, s * 0.78 + i * 17, side > 0 ? -0.5 : PI - 0.5, side > 0 ? 0.5 : PI + 0.5, 5, C.soft); }); });
    p.face(cx, faces, s, { skin: C.lime, pop: spring(part(p.t, 0.25, 0.55)), eyes: C.amber });
  } else {
    // the one that did the most stands in the middle, a size up
    const s = Math.min(n < 4 ? 60 : n < 5 ? 54 : 46, (inner - (n - 1) * 7 - 12) / n), mid = Math.floor(n / 2), whole = n * s + 14 + (n - 1) * 7;
    let fx = x + (w - whole) / 2;
    for (let i = 0; i < n; i++) { const lead = i === mid, size = lead ? s + 14 : s; p.face(fx + size / 2, faces, size, { skin: lead ? C.lime : C.white, eyes: lead ? C.amber : C.lime, seed: i * 1.7, pop: spring(part(p.t, 0.25 + i * 0.07, 0.5)) }); fx += size + 7; }
  }
  const k = out(part(p.t, 0.45, 0.6));
  p.text(r.title.name, x + pad - 1, titleY - 8, { size: name, face: "display", alpha: k, most: inner });
  p.text(r.title.line, x + pad, titleY + 16, { size: 16, color: C.pale, alpha: k, most: inner });
  stats.forEach(([big, small], i) => {
    const sx = x + pad + (i % 2) * (inner / 2 + 4), sy = base + Math.floor(i / 2) * 56, a = out(part(p.t, 0.6 + i * 0.09, 0.5));
    p.text(big, sx, sy + 22, { size: 27, face: "display", alpha: a, most: inner / 2 - 8 }); p.text(small, sx, sy + 41, { size: 14.5, color: C.pale, alpha: a, most: inner / 2 - 4 });
  });
}
function last(r: Recap): Scene {
  return { id: "card", ground: "paper", secs: 7, words: `${r.title.name}. ${r.title.line} ${cardStats(r).map(([a, b]) => `${a} ${b}`).join(", ")}.`, draw(p) {
    const k = spring(part(p.t, 0, 0.6)), h = Math.min(500, p.room.bottom - p.room.top + 6), y0 = (p.room.top - 6 + p.room.bottom - h) / 2;
    p.at(W / 2, y0 + h / 2, 0.86 + 0.14 * k, () => { p.c.globalAlpha = clamp(k * 2); p.c.translate(-W / 2, -(y0 + h / 2)); card(p, r, EDGE - 4, y0, W - (EDGE - 4) * 2, h); }, (1 - k) * -0.05);
  } };
}

// ── which ones, and in what order ────────────────────────
export function scenesFor(r: Recap): Scene[] {
  const solo = r.agents.length < 2, one = r.agents[0]?.name ?? "your agent", crewName = solo ? one : "your crew", Crew = solo ? one : "Your crew";
  const polite = r.said.please + r.said.thanks, laughing = r.said.laugh >= 10;
  const pick = (yes: unknown, make: () => Scene) => (yes ? [make()] : []);
  const each = r.asked / Math.max(1, r.messages);
  return [
    messages(r, crewName),
    hour(r),
    ...pick(solo && r.late !== null, () => lateNight(r, one)),
    ...pick(r.steps >= 20, () => steps(r, Crew, solo ? one : "They")),
    ...pick(each >= 3, () => sparked(r)),
    ...pick(r.kinds.filter((k) => k.kind !== "other").length > 1 && r.steps >= 50 && !(solo && r.work.steps >= 10), () => did(r)),
    ...pick(!solo, () => crew(r)),
    ...pick(solo && (r.work.minutes >= 20 || r.work.steps >= 10), () => stretchOf(r)),
    ...pick(r.streak.days >= 3, () => streak(r)),
    ...pick(!solo && r.days.length >= 5 && r.best.messages >= 10, () => loud(r)),
    ...pick(laughing && r.laughs.length, () => laughs(r)),
    ...pick(r.habits.length, () => habit(r, one)),
    ...pick(solo || (!laughing && polite >= 10), () => manners(r, one)),
    ...pick(solo && r.lengths.one > 0 && r.lengths.longest >= 40, () => essay(r, one)),
    ...pick(solo && r.gap.days >= 3, () => ghost(r, one)),
    ...pick(r.money && r.money.used >= 20, () => money(r)),
    last(r),
  ];
}
/** The short video: five scenes, each cut soon after it lands. */
export function shortCut(all: Scene[]): { scene: Scene; secs: number }[] {
  const by = (ids: string[]) => ids.map((id) => all.find((s) => s.id === id)).find(Boolean);
  const theirs = by(all.some((s) => s.id === "crew") ? ["habit", "hour"] : ["habit", "laugh", "manners", "essay", "ghost", "late", "hour"]);
  const picks = [by(["messages"]), by(["steps", "sparked"]), theirs, by(["crew", "stretch", "streak"]), by(["card"])];
  const found = picks.filter((s, i): s is Scene => !!s && picks.indexOf(s) === i);
  return found.map((scene, i) => ({ scene, secs: i === found.length - 1 ? 3.4 : 2.9 }));
}

