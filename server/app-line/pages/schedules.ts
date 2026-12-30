// Schedules on the phone: every job, timer and background check, the ones that need a look first. Read-only.
//   ""                          the jobs that are on          "off"  the ones paused, switched off or finished
//   job/<source>/<id>           one job: its facts and what is coming up
// A phone is shown what a job is called and what it is for, never what it runs: no command line (a line of the
// crontab has no name of its own, so it is "A command on this computer"), no prompt, and nothing a run answered.
// What a job answered stays on the OS, so nothing here opens a run's file or starts anything to read one.
import * as schedules from "../../schedules.ts";
import { card, count, cut, definePage, doc, fail, fields, finder, kept, LOADING, lookup, pathTo, row, say, section, text, to, type PageBlock } from "./kit.ts";

type Job = schedules.Item;
// The list is read through a shell (this computer's timers and crontab), so it is read once for everyone, in the
// background, at most every 30 seconds: a phone's request never starts a second one, and never waits on one for long.
const reading = kept(() => schedules.list({ tz: say.tz }), 30_000);
const off = (job: Job) => job.state !== "active";
const needsLook = (job: Job) => !off(job) && (job.health === "failing" || job.health === "warn" || job.late || !!job.deliveryError);
/** What a job is called. A crontab line's only name is its command, which is not shown. */
const nameOf = (job: Job) => job.kind === "command" ? "A command on this computer" : cut(job.name, 90);
/** What it is for, where the OS itself says so: its own background checks, described in its own code. */
const purpose = (job: Job) => job.source === "os" && job.prompt ? cut(job.prompt, 300) : "";

/** A job's state in a word or two. Never the raw status. */
function stateWords(job: Job) {
  if (job.state === "paused") return "Paused";
  if (job.state === "disabled") return "Off";
  if (job.state === "done") return "Finished";
  if (job.health === "failing") return job.failureStreak > 1 ? `Failed ${job.failureStreak} times` : "Failed";
  if (job.late) return "Running late";
  if (job.deliveryError) return "Not delivered";
  if (job.health === "warn") return "Needs a look";
  if (job.health === "running" || job.runningSince) return "Running now";
  return "";
}
const dot = (job: Job) => off(job) || job.health === "never" ? "quiet" as const
  : needsLook(job) ? "alert" as const : job.health === "running" || job.runningSince ? "live" as const : "good" as const;
// a schedule the OS could not put into words reads as a code ("Cron 0 15 * * *"): say less instead
const rhythm = (job: Job) => /^(Cron |Calendar |Timer$|Unknown schedule$)/.test(job.schedule.human) ? "On its own timetable" : job.schedule.human.replace(/\b(\d+) s\b/, "$1 seconds");
const whatItIs = (job: Job) => ({ agent: "A job an agent does", script: "A script", timer: "A timer on this computer", command: "A command on this computer", loop: "A check this OS runs itself" })[job.kind];
const runs = (job: Job) => [job.lastRunAt ? `Last ran ${say.when(job.lastRunAt)}` : "Has not run yet",
  !off(job) && job.nextRunAt ? `next ${say.when(job.nextRunAt)}` : ""].filter(Boolean).join(" · ");

const jobRow = (job: Job): PageBlock => row(nameOf(job), {
  id: `${job.source}/${job.id}`, sub: runs(job), value: stateWords(job), lead: { dot: dot(job) },
  ...(needsLook(job) ? { tone: "alert" as const } : off(job) ? { tone: "quiet" as const } : {}),
  open: to.path(pathTo("job", job.source, job.id)),
});

async function list(showOff: boolean, q: string) {
  const found = await reading.now();
  if (!found) return doc("Schedules", [], { empty: LOADING, every: 5 });
  const { items, error } = found, has = finder(q), matches = (job: Job) => has(nameOf(job), job.agent);
  const shown = items.filter((job) => off(job) === showOff && matches(job));
  const look = shown.filter(needsLook), rest = shown.filter((job) => !needsLook(job));
  const groups = [...new Set(rest.map((job) => job.agent))];
  const on = items.filter((job) => !off(job)).length;
  return doc("Schedules", [
    error ? text("Some jobs could not be read just now.", "quiet") : null,
    ...(look.length ? [section("Needs a Look", look.length, true), ...look.map(jobRow)] : []),
    ...groups.flatMap((agent) => { const mine = rest.filter((job) => job.agent === agent); return [section(agent, mine.length), ...mine.map(jobRow)]; }),
  ], {
    sub: [count(on, "job") + " on", look.length && !showOff ? count(look.length, "needs a look", "need a look") : ""].filter(Boolean).join(" · "),
    tabs: [{ label: "On", path: "", on: !showOff, count: on }, { label: "Paused or Off", path: "off", on: showOff, count: items.length - on }],
    search: { hint: "Find a job" },
    empty: q ? "No job matches that." : showOff ? "Nothing is paused or switched off." : "No jobs are set up yet.",
    every: 60,
  });
}

async function one(source: string, id: string) {
  const found = await reading.now();
  if (!found) return doc("Schedules", [], { empty: LOADING, every: 5 });
  const job = lookup(found.items.find((item) => item.source === source && item.id === id), "That job is no longer on your OS.");
  // where an answer goes, in the OS's own words for a channel; "kept here" for the two that send nothing
  const places = (targets: schedules.Target[]) => job.source !== "hermes" ? "" : targets.map((target) =>
    target.kind === "local" || target.kind === "none" ? "Nowhere. Its answer is kept on your OS" : target.label).join(", ");
  const sends = places(job.deliver), tells = places(job.onFailure);
  return doc(nameOf(job), [
    job.health === "failing" && !off(job) ? card("The last run failed", { tone: "alert",
      body: (job.failureStreak > 1 ? `It has failed ${job.failureStreak} times in a row. ` : "") + "Open Schedules on your OS to see what went wrong." }) : null,
    job.late ? card("It is running late", { tone: "alert", body: `It was due ${say.when(job.nextRunAt)} and has not started.` }) : null,
    job.deliveryError && !off(job) ? card("Its last message did not go out", { tone: "alert", body: "The job ran, but its result could not be delivered. Open Schedules on your OS to see why." }) : null,
    purpose(job) ? text(purpose(job)) : null,
    fields(
      { label: "Runs", value: rhythm(job) },
      { label: "Run by", value: job.agent },
      { label: "What it is", value: whatItIs(job) },
      { label: "Right now", value: job.state === "paused" ? ["Paused", job.pausedAt ? `since ${say.when(job.pausedAt)}` : ""].filter(Boolean).join(" ") : stateWords(job) || "On" },
      { label: "Last run", value: say.when(job.lastRunAt) || "Has not run yet" },
      { label: "Next run", value: off(job) ? "None while it is off" : say.when(job.nextRunAt) || "Not known" },
      { label: "Has run", value: job.runsDone ? count(job.runsDone, "time") : null },
      { label: "Sends its result to", value: sends },
      { label: "If it fails, it tells", value: tells },
    ),
    ...(job.upcoming.length ? [section("Coming Up"), ...job.upcoming.slice(0, 5).map((at) => row(say.when(at), { lead: { dot: "quiet" } }))] : []),
    text("What it is asked to do and what its runs answered are in Schedules on your OS.", "quiet"),
  ], { sub: [job.agent, rhythm(job)].join(" · "), every: 60 });
}

export default definePage({
  area: "schedules",
  // (what the list last read: the row never waits on a read)
  async fact() {
    const found = await reading.now(400, 0);
    if (!found) return null;
    const on = found.items.filter((job) => !off(job)), look = on.filter(needsLook).length;
    return look ? { fact: count(look, "job needs a look", "jobs need a look"), alert: true } : { fact: count(on.length, "job") + " on" };
  },
  page(ctx) {
    const [kind, source, id, extra] = ctx.parts;
    if (!kind || (kind === "off" && !source)) return list(kind === "off", ctx.q);
    if (kind === "job" && source && id && !extra) return one(source, id);
    return fail("not-found", "That page is no longer there. Go back and open it again.");
  },
});
