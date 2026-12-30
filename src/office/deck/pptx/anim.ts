// A slide's animations, read for a simple play in Present (ECMA-376 Part 1 §19.5, PresentationML animation: p:timing,
// the main sequence p:seq nodeType="mainSeq", its click groups, effects by presetClass, targets by p:spTgt spid).
// Each click group is one step; entrances show their shapes, exits hide them, emphasis and motion are left out. Groups
// that start by themselves (after or with the previous one, or the slide's start) run with the step before them. The
// timing XML itself is never changed: the deck keeps its animations exactly as written. Pure.
import { at, deep, elsOf, every, first, type X } from "./xml.ts";

export type Step = { show: string[]; hide: string[] };
export type Anim = { steps: Step[]; hiddenAtStart: string[]; auto: number }; // auto: steps that play when the slide opens

export function slideAnim(slide: X | undefined): Anim {
  const empty: Anim = { steps: [], hiddenAtStart: [], auto: 0 };
  const main = deep(at(slide, "p:timing"), "p:cTn").find((c) => c.attrs.nodeType === "mainSeq");
  if (!main) return empty;
  const groups = every(first(main, "p:childTnLst"), "p:par").map((par) => first(par, "p:cTn")).filter((c): c is X => !!c);
  const steps: Step[] = [];
  const first0 = new Map<string, string>(); // spid → the class of its first effect
  let auto = 0;
  groups.forEach((g, i) => {
    const effects = deep(g, "p:cTn").filter((c) => c.attrs.presetClass);
    const step: Step = { show: [], hide: [] };
    for (const e of effects) {
      const spid = deep(e, "p:spTgt")[0]?.attrs.spid;
      if (!spid) continue;
      if (!first0.has(spid)) first0.set(spid, e.attrs.presetClass);
      if (e.attrs.presetClass === "entr") step.show.push(spid);
      else if (e.attrs.presetClass === "exit") step.hide.push(spid);
    }
    // a group that starts without a click (its first effect is after / with the previous) joins the step before it
    const kind = effects[0]?.attrs.nodeType;
    const onClick = kind === "clickEffect" || first(first(g, "p:stCondLst"), "p:cond")?.attrs.delay === "indefinite" && kind !== "afterEffect" && kind !== "withEffect";
    if (!onClick && steps.length) { const prev = steps[steps.length - 1]; prev.show.push(...step.show); prev.hide.push(...step.hide); }
    else { steps.push(step); if (!onClick && i === 0) auto = 1; }
  });
  return { steps: steps.filter((s) => s.show.length || s.hide.length), hiddenAtStart: [...first0].filter(([, c]) => c === "entr").map(([id]) => id), auto };
}
/** Which shapes (by id) are hidden after `done` steps. */
export function hiddenAfter(a: Anim, done: number): Set<string> {
  const h = new Set(a.hiddenAtStart);
  for (const s of a.steps.slice(0, done)) { for (const id of s.show) h.delete(id); for (const id of s.hide) h.add(id); }
  return h;
}
export const hasAnim = (slide: X | undefined) => !!slide && elsOf(slide).some((k) => k.tag === "p:timing");
