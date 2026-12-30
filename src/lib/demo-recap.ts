// Crew → Year Recap in demo mode: a made-up year, in the shape server/recap.ts answers.
import { DEMO_PROFILES } from "./demo-crew.ts";
import type { Recap, RecapAnswer } from "./recap/types.ts";
import { addDays, titleOf } from "./recap/words.ts";

export function demoRecap(): RecapAnswer {
  const year = 2026, from = `${year}-02-09`, count = 224;
  let seed = 7;
  const roll = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const days = Array.from({ length: count }, (_, i) => (i >= 60 && i < 101 ? 4 + Math.round(roll() * 22) : roll() < 0.16 ? 0 : 2 + Math.round(roll() * 20)));
  days[59] = 0; days[101] = 0; days[143] = 74;
  const messages = days.reduce((a, b) => a + b, 0), shape = [1, 0, 0, 0, 0, 1, 3, 6, 9, 12, 11, 8, 6, 8, 10, 9, 7, 5, 3, 3, 4, 4, 3, 2], whole = shape.reduce((a, b) => a + b, 0);
  const hours = shape.map((v) => Math.round((v / whole) * messages));
  hours[9] += messages - hours.reduce((a, b) => a + b, 0);
  const steps = 61_480, part = [0.58, 0.19, 0.13, 0.07, 0.03], names = DEMO_PROFILES.slice(0, 5), total = part.slice(0, names.length).reduce((a, b) => a + b, 0);
  const r: Omit<Recap, "title"> = {
    v: 1, year, from, to: addDays(from, count - 1), messages, hours, days, late: 44,
    streak: { days: 41, from: addDays(from, 60), to: addDays(from, 100) }, gap: { days: 3, back: 12 },
    best: { day: addDays(from, 143), messages: 74, steps: 1_912 },
    steps, asked: 39_300, jobs: 1_140,
    kinds: [{ kind: "read", n: 19_200 }, { kind: "commands", n: 15_700 }, { kind: "web", n: 9_850 }, { kind: "wrote", n: 6_400 }, { kind: "pages", n: 5_130 }, { kind: "other", n: 5_200 }],
    work: { minutes: 96, steps: 214 },
    lengths: { one: 88, median: 14, longest: 412, mix: [1, 3, 6, 9, 14, 21, 33, 58, 97] },
    said: { please: 141, thanks: 96, laugh: 188, sorry: 20, praise: 61 }, replyWords: 402_000,
    laughs: [{ how: "lol", n: 121 }, { how: "haha", n: 58 }, { how: "😂", n: 14 }], habits: [{ word: "honestly", n: 118 }, { word: "real quick", n: 41 }, { word: "just", n: 604 }],
    agents: names.map((p, i) => ({ id: p.id, name: p.name, share: part[i] / total, messages: Math.round((messages * part[i]) / total), steps: Math.round((steps * part[i]) / total) })),
    money: { used: 3_940, paid: 1_200 },
  };
  return { recap: { ...r, title: titleOf(r) }, counting: null, years: [year] };
}
