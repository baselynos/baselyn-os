// The overnight review on the phone: this morning's short list as the OS made it. What failed, what waits on the
// owner and what is worth a look, each with a link to its phone page where there is one. Read-only: making a
// fresh review, putting a finding away and handing one to an agent stay on the OS.
//   ""             the list            item/<id>   one finding the phone has no page for: what it says, where to look
import { profileName } from "../../config.ts";
import * as review from "../../review.ts";
import { plainLabel } from "../phone-words.ts";
import { approvalRows, needId } from "../today.ts";
import { count, cut, definePage, doc, fail, fields, lookup, pathTo, row, say, section, text, to, type PageBlock, type PageCtx, type PageLink } from "./kit.ts";

type Finding = review.Finding;
const AREA: Record<string, string> = { jobs: "jobs", signins: "sign-ins", asks: "asks", approvals: "approvals", skills: "skills", spend: "AI use", storage: "storage", updates: "updates", agent: "the agent" };
const clock = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return Number.isFinite(h) && Number.isFinite(m) ? `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` : ""; };
const listed = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const waitsOnOwner = (finding: Finding) => finding.area === "asks" || finding.area === "approvals";

/** What a finding says, in words fit for a phone: a failed job's own error, a sign-in tool's own output, a command
 *  line (a crontab line is named by its command) and what an ask says stay on the OS. */
function words(finding: Finding) {
  const command = finding.area === "jobs" && /[?&]job=system\/crontab\./.test(finding.link ?? "");
  if (finding.area === "jobs" && finding.level === "fix") return { title: command ? "A command on this computer failed" : finding.title, detail: "Its last run did not finish. Open it to see where it stands." };
  if (command) return { title: "A command on this computer is running late", detail: "Open it to see where it stands." };
  if (finding.area === "asks") return { title: finding.title, detail: "Check what still needs an answer." };
  if (finding.area === "signins") return { title: finding.title, detail: finding.level === "fix" ? "Sign it in again in Settings on your OS." : "Look at Sign-ins in Settings on your OS." };
  if (finding.area === "updates") return { title: "The last update of your OS stopped", detail: "Your OS is still running what it ran before. The update's own notes are on the OS." };
  const detail = finding.area === "skills"
    ? finding.detail.replace(/(The longest unused: )(.+)\.$/, (_, lead: string, names: string) => lead + names.split(", ").map(plainLabel).join(", ") + ".")
    : finding.area === "spend"
      ? finding.detail.replace(/\bAPI prices\b/g, "list prices").replace(/(; most of the rise is )([\w./-]+)\.$/,
          (_, lead: string, model: string) => lead + plainLabel(model.split("/").at(-1)!) + ".")
      : finding.detail;
  return { title: finding.title, detail };
}
/** The phone page a finding points at, when that area is switched on and has one. */
function linkOf(finding: Finding, ctx: PageCtx): PageLink | null {
  const query = new URLSearchParams((finding.link ?? "").replace(/^\/?\?/, ""));
  if (finding.area === "jobs" && ctx.on("schedules")) {
    const [source, ...id] = (query.get("job") ?? "").split("/");
    return source && id.length ? to.path(pathTo("job", source, id.join("/")), "schedules") : to.path("", "schedules");
  }
  if (finding.waitingId && ctx.on("crew")) {
    if (finding.area === "asks") return to.need(needId("ask", finding.waitingId));
    if (finding.area === "approvals" && approvalRows().some((row) => row.id === finding.waitingId)) return to.need(needId("approval", finding.waitingId));
  }
  if (waitsOnOwner(finding) && ctx.on("approvals")) return to.path("", "approvals");
  if (finding.area === "skills" && ctx.on("skills")) return to.path(query.get("profile") ? pathTo("agent", query.get("profile")!) : "", "skills");
  if (finding.area === "spend" && ctx.on("usage")) return to.path("", "usage");
  return null;
}
// where to look for the ones a phone has no page for
const WHERE: Record<string, string> = { signins: "Settings, then Sign-ins, on your OS", storage: "The computer your OS runs on", updates: "Your OS, or the person who set it up", agent: "Schedules on your OS", asks: "Today", approvals: "Today" };

const findingRow = (finding: Finding, ctx: PageCtx): PageBlock => {
  const said = words(finding);
  return row(cut(said.title, 120), { id: finding.id, sub: cut(said.detail, 220), lines: 3, lead: { dot: finding.level === "fix" ? "alert" : waitsOnOwner(finding) ? "live" : "quiet" },
    ...(finding.level === "fix" ? { tone: "alert" as const } : {}), open: linkOf(finding, ctx) ?? to.path(pathTo("item", finding.id)) });
};

function list(ctx: PageCtx) {
  const { review: made, away, at } = review.get();
  if (!made) return doc("Overnight Review", [], { empty: clock(at) ? `No review has been made yet. The first one is made at ${clock(at)}.` : "No review has been made yet." });
  const fix = made.findings.filter((finding) => finding.level === "fix"), waits = made.findings.filter((finding) => finding.level !== "fix" && waitsOnOwner(finding));
  const look = made.findings.filter((finding) => finding.level !== "fix" && !waitsOnOwner(finding));
  const checked = made.checked.filter((check) => check.ok).map((check) => AREA[check.area] ?? check.area), missed = made.checked.filter((check) => !check.ok).map((check) => AREA[check.area] ?? check.area);
  return doc("Overnight Review", [
    ...(fix.length ? [section("To Fix", fix.length, true), ...fix.map((finding) => findingRow(finding, ctx))] : []),
    ...(waits.length ? [section("Waiting on You", waits.length), ...waits.map((finding) => findingRow(finding, ctx))] : []),
    ...(look.length ? [section("Worth a Look", look.length), ...look.map((finding) => findingRow(finding, ctx))] : []),
    made.findings.length ? null : text("Nothing wants a look this morning.", "body"),
    text([checked.length ? `It checked ${listed(checked)}.` : "", missed.length ? `It could not check ${listed(missed)}.` : "",
      away ? `${count(away, "finding")} put away on your OS ${away === 1 ? "is" : "are"} not shown.` : "", clock(at) ? `A new one is made each day at ${clock(at)}.` : ""].filter(Boolean).join(" "), "quiet"),
  ], { sub: [`Made ${say.when(made.at)}`, made.findings.length ? [fix.length ? `${fix.length} to fix` : "", made.findings.length - fix.length ? `${made.findings.length - fix.length} to look at` : ""].filter(Boolean).join(", ") : "all clear"].join(" · ") });
}

function one(id: string, ctx: PageCtx) {
  const { review: made } = review.get();
  const finding = lookup(made?.findings.find((found) => found.id === id), "That finding is no longer in the review.");
  const said = words(finding), link = linkOf(finding, ctx), names: Record<string, string> = { schedules: "Schedules", approvals: "Approvals", skills: "Skills", usage: "AI Usage" };
  return doc(cut(said.title, 90), [
    text(said.detail),
    fields(
      { label: "What it is", value: finding.level === "fix" ? "Something to fix" : waitsOnOwner(finding) ? "Waiting on you" : "Worth a look" },
      { label: "Found", value: say.when(made!.at) },
      { label: "Where to look", value: link ? null : WHERE[finding.area] ?? "Your OS" },
      { label: "Who can look into it", value: finding.ask ? profileName(finding.ask.profile) : null },
    ),
    link && "need" in link ? row("Answer in Today", { open: link }) : null,
    link && "area" in link && link.area ? row(`Open it in ${names[link.area] ?? "your OS"}`, { open: link }) : null,
    finding.ask ? text(`On your OS, the review can hand this to ${profileName(finding.ask.profile)} with a note you send.`, "quiet") : null,
  ], { sub: finding.level === "fix" ? "To fix" : waitsOnOwner(finding) ? "Waiting on you" : "Worth a look" });
}

export default definePage({
  area: "review",
  fact() {
    const made = review.get().review;
    if (!made) return null;
    const fix = made.findings.filter((finding) => finding.level === "fix").length, look = made.findings.length - fix;
    return fix ? { fact: count(fix, "finding") + " to fix", alert: true } : look ? { fact: count(look, "finding") + " to look at" } : { fact: "All clear" };
  },
  page(ctx) {
    const [kind, id, extra] = ctx.parts;
    if (!kind) return list(ctx);
    if (kind === "item" && id && !extra) return one(id, ctx);
    return fail("not-found", "That page is no longer there. Go back and open it again.");
  },
});
