// The word an owner can't stop typing, and how they laugh. The list is the whole of it: only a word on it is ever
// counted, so nothing out of a chat (a name, a place, a client) can turn up on a screen that gets shared.
// `usual` is how often a chatty person types it, as a part of their messages: "ok" is in everybody's, "bruh" isn't, and
// the one furthest past its own mark is the owner's. `line` is what the screen says under it.
export const HABITS = {
  bro: { usual: 0.006, line: "{one} is not your bro. {one} answered anyway." },
  bruh: { usual: 0.004, line: "One word, and {one} knew exactly what you meant." },
  dude: { usual: 0.006, line: "{one} decided to take it as a compliment." },
  yo: { usual: 0.006, line: "A very respectful way to start a work order." },
  "y'all": { usual: 0.008, line: "That covers everybody." },
  idk: { usual: 0.012, line: "{one} took it from there." },
  tbh: { usual: 0.006, line: "And the rest of the time?" },
  ngl: { usual: 0.004, line: "Noted. No lies detected." },
  fr: { usual: 0.004, line: "For real, for real." },
  lowkey: { usual: 0.004, line: "Said at full volume." },
  hella: { usual: 0.003, line: "That's a lot, for anyone keeping score." },
  sheesh: { usual: 0.003, line: "{one} took that as five stars." },
  omg: { usual: 0.008, line: "{one} gasped too, quietly." },
  ugh: { usual: 0.004, line: "{one} felt that one." },
  hmm: { usual: 0.01, line: "You could hear the gears from here." },
  sooo: { usual: 0.008, line: "{one} could feel a big one coming." },
  honestly: { usual: 0.01, line: "As opposed to all those other times." },
  literally: { usual: 0.008, line: "Figuratively, too." },
  basically: { usual: 0.01, line: "That was the short version." },
  actually: { usual: 0.04, line: "The sound of a plan changing." },
  definitely: { usual: 0.012, line: "Not one doubt on record." },
  crazy: { usual: 0.01, line: "Nothing surprises {one} anymore." },
  vibe: { usual: 0.005, line: "{one} is still working out how to measure that." },
  dope: { usual: 0.004, line: "{one} put that one on the fridge." },
  cool: { usual: 0.04, line: "High praise around here." },
  nice: { usual: 0.04, line: "{one} will take it." },
  bet: { usual: 0.004, line: "A whole contract in three letters." },
  gotcha: { usual: 0.008, line: "And that was that." },
  yeah: { usual: 0.09, line: "“Yes” was right there." },
  ok: { usual: 0.12, line: "The shortest contract there is." },
  btw: { usual: 0.012, line: "There's always one more thing." },
  anyway: { usual: 0.012, line: "And just like that, a new subject." },
  wait: { usual: 0.012, line: "{one} had already started." },
  "real quick": { usual: 0.006, line: "It was not quick." },
  asap: { usual: 0.006, line: "{one} heard “now.”" },
  kinda: { usual: 0.012, line: "Close enough. {one} ran with it." },
  maybe: { usual: 0.05, line: "{one} went with yes." },
  gonna: { usual: 0.03, line: "And then {one} did it." },
  just: { usual: 0.22, line: "It was never “just.”" },
} as const satisfies Record<string, { usual: number; line: string }>;
export type Habit = keyof typeof HABITS;

export const LAUGHS = ["lol", "lmao", "haha", "hehe", "jaja", "rofl", "😂"] as const;
export type Laugh = (typeof LAUGHS)[number];

/** The owner's own words, furthest past usual first: the first is theirs, the next two are the runners-up. One that
 *  turned up a handful of times isn't a habit. */
export function habitsOf(counts: Partial<Record<string, number>>, messages: number): { word: Habit; n: number }[] {
  const past = (w: Habit, n: number) => n / messages / HABITS[w].usual;
  return (Object.keys(HABITS) as Habit[]).map((word) => ({ word, n: counts[word] ?? 0 })).filter((h) => h.n >= 8)
    .sort((a, b) => past(b.word, b.n) - past(a.word, a.n)).slice(0, 3);
}
