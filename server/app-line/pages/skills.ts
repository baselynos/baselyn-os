// Skills on the phone: each agent's skills as Hermes keeps them, what each is for and how much it is used.
// Read-only: archiving and pinning are the agent's own.
//   ""                               the agents (with one agent: its skills)
//   agent/<profile>                  the skills it uses        …/unused   not used lately        …/archived
//   agent/<profile>/skill/<name>     one skill
import { existsSync } from "node:fs";
import { join } from "node:path";
import { config } from "../../config.ts";
import * as skills from "../../skills.ts";
import { plainLabel } from "../phone-words.ts";
import { count, cut, definePage, doc, fail, fields, finder, kept, LOADING, lookup, pathTo, row, say, section, slice, text, to, turn, type PageBlock, type PageCtx } from "./kit.ts";

type Agent = skills.AgentSkills;
type Skill = skills.Skill;
type View = "" | "unused" | "archived";

// Reading every agent's skills folder takes a moment (a file per skill), so it is done in the background, an agent
// at a time, and one reading serves every page and phone for a minute.
const reading = kept(async () => {
  const all: Agent[] = [];
  for (const profile of config.hermes.profiles) {
    await turn();
    const agent = skills.forAgent(profile.id);
    if (agent && (agent.skills.length > 0 || !!agent.curator) && existsSync(join(skills.homeOf(agent.profile), "skills"))) all.push(agent); // (as skills.all() lists them)
  }
  return all;
}, 60_000);

const used = (skill: Skill) => skill.uses ? count(skill.uses, "use") : "Not used";
// "2 hr ago", "yesterday", "Tue Nov 24": inside a sentence, so the day's own word is not capitalised
const since = (at: string) => say.lately(at).replace(/^(Today|Yesterday)$/, (day) => day.toLowerCase());
const lastUsed = (skill: Skill) => skill.lastUsedAt ? `Last used ${since(skill.lastUsedAt)}` : "";
const marks = (skill: Skill) => [skill.pinned ? "Pinned" : "", skill.bundled ? "Comes with Hermes" : "", skill.state === "stale" ? "Going stale" : ""].filter(Boolean);
const inView = (agent: Agent, view: View) => agent.skills.filter((skill) => view === "archived" ? skill.state === "archived" : view === "unused" ? skills.isUnused(skill) : skill.state !== "archived");
const agentPath = (agent: Agent, view: View = "") => pathTo("agent", agent.profile, ...(view ? [view] : []));

const skillRow = (agent: Agent, skill: Skill): PageBlock => row(cut(plainLabel(skill.name), 80), {
  id: skill.name, lines: 2, sub: [...marks(skill), lastUsed(skill), cut(skill.description, 160)].filter(Boolean).join(" · ") || undefined, value: used(skill),
  ...(skill.state === "archived" || !skill.uses ? { tone: "quiet" as const } : {}), open: to.path(pathTo("agent", agent.profile, "skill", skill.name)),
});

function crew(all: Agent[]) {
  const unused = all.reduce((sum, agent) => sum + agent.unused, 0);
  return doc("Skills", [section("Agents", all.length), ...all.map((agent) => row(cut(agent.name, 60), {
    id: agent.profile, lead: { face: agent.profile }, open: to.path(agentPath(agent)),
    sub: [count(agent.total, "skill"), agent.unused ? `${agent.unused} not used in ${skills.UNUSED_DAYS} days` : ""].filter(Boolean).join(" · "),
  }))], { sub: [count(all.reduce((sum, agent) => sum + agent.total, 0), "skill"), unused ? `${unused} not used lately` : ""].filter(Boolean).join(" · ") });
}

function curatorLine(agent: Agent) {
  const curator = agent.curator;
  if (!curator) return "";
  // (what the check wrote about its run is the agent's own words about its work: that stays on the OS)
  return curator.paused ? "Its skill check is paused." : curator.lastRunAt ? `Its skills were last checked ${since(curator.lastRunAt)}.` : "Its skills have not been checked yet.";
}

function one(agent: Agent, view: View, ctx: PageCtx, alone: boolean) {
  const find = ctx.q, has = finder(find), all = inView(agent, view);
  const found = all.filter((skill) => has(plainLabel(skill.name), skill.description, plainLabel(skill.category)));
  const { rows, next } = slice(found, ctx.cursor);
  const title = alone ? "Skills" : `${cut(agent.name, 40)}'s skills`;
  if (ctx.cursor) return doc(title, rows.map((skill) => skillRow(agent, skill)), { next });
  const label = view === "unused" ? `Not Used in ${skills.UNUSED_DAYS} Days` : view === "archived" ? "Archived" : "Most Used First";
  return doc(title, [
    !view && !find && curatorLine(agent) ? text(curatorLine(agent), "quiet") : null,
    rows.length ? section(label, found.length) : null,
    ...rows.map((skill) => skillRow(agent, skill)),
  ], {
    sub: [alone ? agent.name : "", count(agent.total, "skill"), agent.unused ? `${agent.unused} not used lately` : ""].filter(Boolean).join(" · "),
    tabs: [{ label: "In Use", path: agentPath(agent), on: !view, count: agent.total }, { label: "Unused", path: agentPath(agent, "unused"), on: view === "unused", count: agent.unused },
      { label: "Archived", path: agentPath(agent, "archived"), on: view === "archived", count: inView(agent, "archived").length }],
    search: { hint: "Find a skill" }, next,
    empty: find ? "No skill matches that." : view === "unused" ? `Every skill ${agent.name} has was used in the last ${skills.UNUSED_DAYS} days.` : view === "archived" ? "Nothing is archived." : `${agent.name} has no skills yet.`,
  });
}

function skillPage(agent: Agent, name: string) {
  const skill = lookup(agent.skills.find((found) => found.name === name), "That skill is no longer there.");
  return doc(cut(plainLabel(skill.name), 80), [
    skill.description ? text(skill.description) : null,
    fields(
      { label: "Whose it is", value: agent.name },
      { label: "Kind", value: skill.category ? cut(plainLabel(skill.category), 60) : null },
      { label: "Used", value: skill.uses ? count(skill.uses, "time") : "Never" },
      { label: "Last used", value: skill.lastUsedAt ? since(skill.lastUsedAt).replace(/^[a-z]/, (letter) => letter.toUpperCase()) : null },
      { label: "Read by the agent", value: skill.views ? count(skill.views, "time") : null },
      { label: "Made", value: skill.createdAt ? say.dayOfInstant(skill.createdAt) : null },
      { label: "Right now", value: skill.state === "archived" ? "Archived" : skills.isUnused(skill) ? `Not used in ${skills.UNUSED_DAYS} days` : skill.state === "stale" ? "Going stale" : "In use" },
      { label: "Pinned", value: skill.pinned ? "Yes, so it is never archived" : null },
      { label: "Where it came from", value: skill.bundled ? "It comes with Hermes" : null },
    ),
  ], { sub: [agent.name, used(skill)].join(" · ") });
}

export default definePage({
  area: "skills",
  async fact() {
    const total = (await reading.now(400, 0))?.reduce((sum, agent) => sum + agent.total, 0);
    return total ? { fact: count(total, "skill") } : null;
  },
  async page(ctx) {
    const all = await reading.now(), [kind, profile, view, name, extra] = ctx.parts;
    if (!all) return doc("Skills", [], { empty: LOADING, every: 5 });
    const missing = () => fail("not-found", "That page is no longer there. Go back and open it again.");
    if (!kind) return !all.length ? doc("Skills", [], { empty: "No agent on this OS has skills yet." }) : all.length === 1 ? one(all[0], "", ctx, true) : crew(all);
    if (kind !== "agent" || !profile || extra) return missing();
    const agent = lookup(all.find((found) => found.profile === profile), "That agent has no skills on this OS.");
    if (view === "skill" && name) return skillPage(agent, name);
    if (name || (view && view !== "unused" && view !== "archived")) return missing();
    return one(agent, (view ?? "") as View, ctx, all.length === 1);
  },
});
