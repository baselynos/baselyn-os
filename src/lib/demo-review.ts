// Demo mode's overnight review and Crew → Skills (views/review.tsx, views/skills.tsx): made up, around today, with the
// sample crew's own names. Nothing here comes from the real OS.
import { DEMO_PROFILES, demoSkills } from "./demo-crew.ts";

const DAY = 86_400_000;
const iso = (ago: number) => new Date(Date.now() - ago).toISOString();
const first = () => DEMO_PROFILES[0], second = () => DEMO_PROFILES[1] ?? DEMO_PROFILES[0];

export function demoReview() {
  const a = first(), b = second();
  const ask = (profile: string, title: string, detail: string) => ({ profile, text: `From this morning's overnight review: ${title}. ${detail}\n\nLook into it and tell me what you'd change. Don't change anything yet.` });
  const t1 = "Weekly backup check failed 2 times in a row", d1 = "The sample share didn't answer within 30 seconds.";
  const t2 = `${b.name} has 6 skills nobody has used in 30 days`, d2 = "Of 18. The longest unused: old-slide-maker, rss-scraper, holiday-cards, sample-import.";
  return {
    review: {
      day: new Date().toISOString().slice(0, 10), at: iso(3 * 3_600_000),
      findings: [
        { id: "job:demo/backup", area: "jobs", level: "fix", title: t1, detail: d1, link: "/?crew=schedules", ask: ask(b.id, t1, d1) },
        { id: "asks:waiting", area: "asks", level: "look", title: "2 asks waiting on you for over a day", detail: `${a.name}: Post the sample flyer?; ${b.name}: Which thumbnail?`, link: "/?view=command", ask: null },
        { id: `skills:${b.id}`, area: "skills", level: "look", title: t2, detail: d2, link: `/?crew=skills&profile=${b.id}`, ask: ask(b.id, t2, d2) },
      ],
      checked: ["jobs", "signins", "asks", "approvals", "skills", "spend", "storage", "updates", "agent"].map((area) => ({ area, ok: true, note: "clear" })),
    },
    away: 0, at: "05:30", timezone: "UTC",
  };
}

const skillsOf = (profile: string) => demoSkills(profile).map((k, i) => ({
  ...k, category: "general", uses: [412, 160, 74, 21, 9, 3][i] ?? 1, views: 12, lastUsedAt: iso((i < 3 ? 1 : 45 + i) * DAY), createdAt: iso(200 * DAY),
  state: "active" as const, pinned: i === 0, bundled: false,
}));
const unusedOf = (profile: string) => skillsOf(profile).filter((k) => Date.now() - Date.parse(k.lastUsedAt) > 30 * DAY && !k.pinned);
const curator = { lastRunAt: iso(6 * DAY), summary: "auto: 1 marked stale, 0 archived", paused: false, runs: 12 };

export const demoSkillsList = () => ({
  agents: DEMO_PROFILES.map((p) => ({ profile: p.id, name: p.name, total: skillsOf(p.id).length, unused: unusedOf(p.id).length, used: skillsOf(p.id).length, curator })),
  unusedDays: 30,
});
export function demoSkillsOne(profile: string) {
  const p = DEMO_PROFILES.find((x) => x.id === profile);
  if (!p) return null;
  return { profile: p.id, name: p.name, skills: skillsOf(p.id), curator, unused: unusedOf(p.id).length, total: skillsOf(p.id).length, unusedDays: 30, unusedNames: unusedOf(p.id).map((k) => k.name) };
}
