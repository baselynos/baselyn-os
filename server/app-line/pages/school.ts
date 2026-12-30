// School on the phone: what is due (late first), what is finished, the classes, and one assignment with its instructions
// and files. Read-only: ticking off, uploading and handing work in stay on the OS's own School screen.
//   ""  done  classes      what is due, what is finished, the classes
//   a/<id>                 one assignment          c/<id>   one class's assignments
// The School module is loaded the first time it is asked for, as the OS's own routes do: an OS with School off never
// opens its database (the kit refuses the page before it runs, and asks for no fact).
import { bucketOf, fmtScore, isDone, STATUS_LABEL, type Assignment, type Course, type SchoolFile } from "../../../src/lib/school.ts";
import { toMarkdown } from "../../school-html.ts";
import { card, count, cut, definePage, doc, fail, fields, finder, lookup, markdown, pathTo, row, say, section, shown as covered, size, slice, text, to, type FileHome, type FileRef, type PageBlock, type PageCtx } from "./kit.ts";

type School = typeof import("../../school.ts");
let loaded: Promise<School> | null = null;
const school = () => (loaded ??= import("../../school.ts").catch((error) => { loaded = null; throw error; }));

const GONE = "That page is no longer there. Go back and open it again.", MAX_TEXT = 60_000;
const GROUPS = { overdue: "Late", today: "Due today", week: "This week", upcoming: "Later", done: "Done" };
const ORDER = ["overdue", "today", "week", "upcoming"];
const TAG: Record<FileRef["kind"], string> = { note: "Note", pdf: "PDF", doc: "Doc", sheet: "Sheet", slides: "Deck", picture: "Pic", video: "Video", audio: "Audio", other: "File" };
const HOMES: FileHome[] = ["files", "projects"];
const group = (work: Assignment) => bucketOf(work, Date.now(), say.tz);
const due = (work: Assignment) => !work.dueAt ? "No due date" : work.allDay ? say.dayOfInstant(work.dueAt) : say.when(work.dueAt);
const points = (work: Assignment) => work.points === null ? "" : `${+work.points.toFixed(2)} ${work.points === 1 ? "point" : "points"}`;
const classWord = (course: Course | undefined) => course ? cut(course.code || course.name, 40) : "";
const standing = (work: Assignment) => isDone(work.status) ? fmtScore(work) || STATUS_LABEL[work.status] : work.missing ? "Missing" : work.status === "in-progress" ? "Started" : "";

function workRow(work: Assignment, course: Course | undefined, withClass = true): PageBlock {
  const where = group(work);
  return row(cut(work.name, 110), {
    sub: [withClass ? classWord(course) : "", where === "overdue" ? `was due ${due(work)}` : due(work), points(work)].filter(Boolean).join(" · "), value: standing(work),
    lead: { dot: where === "overdue" ? "alert" : where === "today" ? "live" : where === "done" ? "good" : "quiet" },
    ...(where === "overdue" ? { tone: "alert" as const } : where === "done" ? { tone: "quiet" as const } : {}), open: to.path(pathTo("a", work.id)),
  });
}
/** A list in parts with a heading wherever the group changes, also across parts. */
function grouped(all: Assignment[], courses: Map<string, Course>, cursor: string | null, withClass = true) {
  const { rows, next } = slice(all, cursor), from = rows.length ? all.indexOf(rows[0]) : 0;
  const blocks = rows.flatMap((work, i): PageBlock[] => {
    const before = all[from + i - 1], mine = group(work);
    return [...(before && group(before) === mine ? [] : [section(GROUPS[mine], all.filter((other) => group(other) === mine).length, mine === "overdue")]), workRow(work, courses.get(work.courseId), withClass)];
  });
  return { blocks, next };
}
const byDue = (a: Assignment, b: Assignment) => ORDER.indexOf(group(a)) - ORDER.indexOf(group(b)) || (a.dueAt ?? "9").localeCompare(b.dueAt ?? "9") || a.name.localeCompare(b.name);
const newestFirst = (a: Assignment, b: Assignment) => (b.dueAt ?? "").localeCompare(a.dueAt ?? "") || a.name.localeCompare(b.name);

async function list(tab: "" | "done" | "classes", ctx: PageCtx) {
  const seen = (await school()).overview(), courses = new Map(seen.courses.map((course) => [course.id, course])), find = ctx.q, has = finder(find);
  const matches = (work: Assignment) => has(work.name, courses.get(work.courseId)?.name, courses.get(work.courseId)?.code);
  const open = seen.assignments.filter((work) => !isDone(work.status)), done = seen.assignments.filter((work) => isDone(work.status));
  const late = open.filter((work) => group(work) === "overdue").length;
  const more = {
    sub: [open.length ? `${open.length} to do` : "Nothing to do", late ? `${late} late` : ""].filter(Boolean).join(" · "),
    tabs: [{ label: "To Do", path: "", on: tab === "", count: open.length }, { label: "Done", path: "done", on: tab === "done", count: done.length }, { label: "Classes", path: "classes", on: tab === "classes", count: seen.courses.filter((course) => !course.hidden).length }],
    search: { hint: "Find an assignment" },
  };
  const stale = seen.lastError && !ctx.cursor ? text("School could not be brought up to date last time, so this may be old.", "quiet") : null;
  if (tab === "classes" && !find) {
    const shown = seen.courses.filter((course) => !course.hidden);
    return doc("School", shown.map((course) => {
      const todo = open.filter((work) => work.courseId === course.id).length;
      return row(cut(course.name, 100), { sub: [cut(course.code, 30), cut(course.term, 30), todo ? `${todo} to do` : "Nothing to do"].filter(Boolean).join(" · "),
        value: course.grade ?? (course.score === null ? undefined : `${+course.score.toFixed(1)}%`), open: to.path(pathTo("c", course.id)) });
    }), { ...more, empty: "No classes yet. Set School up on your OS." });
  }
  // typed words look through everything, finished or not
  const shown = (find ? [...open.sort(byDue), ...done.sort(newestFirst)] : tab === "done" ? done.sort(newestFirst) : open.sort(byDue)).filter(matches);
  const { blocks, next } = grouped(shown, courses, ctx.cursor);
  return doc("School", [blocks.length ? stale : null, ...blocks], { ...more, next,
    empty: find ? "No assignment matches that." : tab === "done" ? "Nothing is finished yet." : seen.courses.length ? "Nothing to do. You are caught up." : "No classes yet. Set School up on your OS." });
}

async function oneClass(id: string, ctx: PageCtx) {
  // (a class the owner has hidden is in no list: its own page, and its assignments' pages, are not there either)
  const seen = (await school()).overview(), course = lookup(seen.courses.find((found) => found.id === id && !found.hidden), "That class is no longer in School.");
  const mine = seen.assignments.filter((work) => work.courseId === id);
  const { blocks, next } = grouped([...mine.filter((work) => !isDone(work.status)).sort(byDue), ...mine.filter((work) => isDone(work.status)).sort(newestFirst)], new Map(), ctx.cursor, false);
  return doc(cut(course.name, 100), blocks, { sub: [cut(course.code, 30), cut(course.term, 30), course.grade ?? (course.score === null ? "" : `${+course.score.toFixed(1)}%`)].filter(Boolean).join(" · "),
    empty: "No assignments in this class yet.", next });
}

async function one(id: string, ctx: PageCtx) {
  const module = await school();
  let found: ReturnType<School["detail"]>;
  try { found = module.detail(id); } catch { return fail("not-found", "That assignment is no longer in School."); }
  if (found.course.hidden) return fail("not-found", "That assignment is no longer in School.");
  const work = found.assignment, course = found.course, where = `${cut(course.code || course.name, 40)} · ${cut(work.name, 60)}`;
  let away = 0;
  // a file opens on the phone when the School folder sits in a place the phone's file store can offer
  async function fileRows(files: SchoolFile[], area: "canvas" | "work") {
    const rows: PageBlock[] = [];
    // the OS's own copies of the instructions and the rubric are already on this page
    for (const file of files.filter((item) => !item.dir && !/^(Instructions|Rubric)( \([^)]*\))?\.(html|md)$/.test(item.name)).slice(0, 40)) {
      let ref: FileRef | null = null;
      try { const abs = module.fileAbs(id, area, file.rel); for (const home of HOMES) if ((ref = await ctx.ref.file(abs, home, where))) break; } catch { /* gone since it was listed */ }
      if (ref) rows.push(row(cut(file.name.replace(/\.[a-z0-9]{1,8}$/i, ""), 90), { sub: size(file.size), lead: { tag: TAG[ref.kind] }, value: say.dayOfInstant(file.mtime), open: to.file(ref) }));
      else away++;
    }
    return rows;
  }
  const handouts = await fileRows(found.fromCanvas, "canvas"), mine = await fileRows(found.myWork, "work");
  const words = covered(toMarkdown(found.description)).trim(), late = group(work) === "overdue"; // (covered whole, before it is cut to length)
  return doc(cut(work.name, 110), [
    late ? card("It is late", { tone: "alert", body: `It was due ${due(work)}.${work.missing ? " Your class marks it missing." : ""}` }) : null,
    fields(
      { label: "Class", value: course.name }, { label: "Due", value: due(work) }, { label: "Worth", value: points(work) },
      { label: "Where it stands", value: [STATUS_LABEL[work.status], work.late && isDone(work.status) ? "handed in late" : ""].filter(Boolean).join(", ") },
      { label: "Score", value: fmtScore(work) }, { label: "Handed in", value: say.when(work.submittedAt) },
      { label: "Tries", value: found.allowedAttempts && found.allowedAttempts > 0 ? `${found.attempt ?? 0} of ${found.allowedAttempts}` : "" },
      { label: "Opens", value: say.when(found.unlockAt) }, { label: "Closes", value: say.when(found.lockAt) },
    ),
    section("Instructions"),
    words ? markdown(words.slice(0, MAX_TEXT)) : text("No instructions were posted.", "quiet"),
    words.length > MAX_TEXT ? text("The rest is in School on your OS.", "quiet") : null,
    ...(found.notes.trim() ? [section("Your Notes"), text(found.notes.trim())] : []),
    ...(found.rubric.length ? [section("How It Is Graded", found.rubric.length), ...found.rubric.slice(0, 30).map((line) => row(cut(line.description, 110) || "A part of the grade",
      { sub: cut(line.long, 200), lines: 3, value: line.points === null ? undefined : `${+line.points.toFixed(2)} pts` }))] : []),
    ...(handouts.length ? [section("From the Class", handouts.length), ...handouts] : []),
    ...(mine.length ? [section("Your Work", mine.length), ...mine] : []),
    away ? text(`${count(away, "file")} can only be opened on your OS.`, "quiet") : null,
    isDone(work.status) ? null : text("To hand it in or tick it off, open School on your OS.", "quiet"),
    work.url && to.url(work.url) ? row("Open it on the class site", { sub: "Opens in your browser", open: to.url(work.url) }) : null,
  ], { sub: [classWord(course), GROUPS[group(work)]].filter(Boolean).join(" · ") });
}

export default definePage({
  area: "school",
  async fact() {
    const open = (await school()).overview().assignments.filter((work) => !isDone(work.status));
    const late = open.filter((work) => group(work) === "overdue").length, soon = open.filter((work) => group(work) === "today" || group(work) === "week").length;
    return late ? { fact: count(late, "late assignment"), alert: true } : { fact: soon ? count(soon, "assignment") + " due this week" : "Nothing due this week" };
  },
  page(ctx) {
    const [first, id, extra] = ctx.parts;
    if (!id && (!first || first === "done" || first === "classes")) return list((first ?? "") as "" | "done" | "classes", ctx);
    if (first === "a" && id && !extra) return one(id, ctx);
    if (first === "c" && id && !extra) return oneClass(id, ctx);
    return fail("not-found", GONE);
  },
});
