// School in demo mode: a made-up student, three made-up classes and a couple of weeks of assignments around today.
// Nothing here is anyone's real class, file or grade; paths are /demo/…, the Canvas address is an .example one.
import { mondayOf, NOTIFY_DEFAULTS, SYNC_DEFAULTS, weekOf, ymdKey, ymdOf, addDays, type Assignment, type AssignmentDetail, type Course, type SchoolEvent, type SchoolOverview, type SchoolSettings, type Status } from "./school.ts";

const TZ = "America/Los_Angeles", HOST = "canvas.school.example", ROOT = "/demo/school";
const courses: Course[] = [
  { id: "demo-c1", source: "canvas", name: "Introduction to Biology", code: "BIO 110", term: "Fall term", termStart: null, color: "#3fa37a", folder: "Fall term/BIO 110 — Introduction to Biology", score: 91.5, grade: "A-", url: `https://${HOST}/courses/1`, hidden: false },
  { id: "demo-c2", source: "canvas", name: "College Composition", code: "ENGL 101", term: "Fall term", termStart: null, color: "#c97fb0", folder: "Fall term/ENGL 101 — College Composition", score: 88, grade: "B+", url: `https://${HOST}/courses/2`, hidden: false },
  { id: "demo-c3", source: "canvas", name: "World History to 1500", code: "HIST 140", term: "Fall term", termStart: null, color: "#5b7bd6", folder: "Fall term/HIST 140 — World History to 1500", score: null, grade: null, url: `https://${HOST}/courses/3`, hidden: false },
];
// [id, class, name, days from this week's Monday, hour, points, how it's handed in, where it stands]
const SEED: [string, string, string, number | null, number, number, string[], Status][] = [
  ["demo-a1", "demo-c1", "Lab 3: Enzyme Activity", 3, 23, 20, ["online_upload"], "in-progress"],
  ["demo-a2", "demo-c1", "Chapter 4 Quiz", 4, 17, 15, ["online_quiz"], "not-started"],
  ["demo-a3", "demo-c1", "Lab 2: Microscopy", -4, 23, 20, ["online_upload"], "graded"],
  ["demo-a4", "demo-c2", "Essay 1: Rhetorical Analysis", 6, 23, 100, ["online_upload"], "in-progress"],
  ["demo-a5", "demo-c2", "Reading Response 3", 0, 9, 10, ["online_text_entry"], "not-started"],
  ["demo-a6", "demo-c2", "Annotated Bibliography", 9, 23, 40, ["online_url", "online_upload"], "not-started"],
  ["demo-a7", "demo-c3", "Map Quiz: River Valleys", 2, 12, 10, ["on_paper"], "not-started"],
  ["demo-a8", "demo-c3", "Primary Source Analysis", 8, 23, 50, ["online_upload"], "not-started"],
  ["demo-a9", "demo-c3", "Reading Notes, Week 4", -5, 10, 5, ["online_upload"], "submitted"],
  ["demo-a10", "demo-c1", "Field Journal", null, 0, 30, ["online_text_entry"], "not-started"],
];
const at = (day: number, hour: number, now: number) => {
  const m = mondayOf(ymdOf(now, TZ)!), d = addDays(m, day);
  return new Date(Date.UTC(d.y, d.m - 1, d.d, hour + 7, hour === 23 ? 59 : 0)).toISOString(); // close enough to Pacific time for a sample
};
const termStart = (now: number) => ymdKey(addDays(mondayOf(ymdOf(now, TZ)!), -28));

function assignments(now: number): Assignment[] {
  const start = termStart(now);
  return SEED.map(([id, courseId, name, day, hour, points, types, status]) => {
    const dueAt = day === null ? null : at(day, hour, now), c = courses.find((x) => x.id === courseId)!;
    const week = dueAt ? weekOf(dueAt, start, TZ)!.label : "No due date";
    return {
      id, courseId, source: "canvas" as const, name, dueAt, allDay: false, points, submissionTypes: types, status, submittedAt: status === "submitted" || status === "graded" ? at((day ?? 0) - 1, 20, now) : null,
      score: status === "graded" ? 18 : null, grade: status === "graded" ? "18" : null, late: false, missing: false, doneAt: null, workFiles: status === "in-progress" ? 2 : 0,
      folder: `${c.folder}/${week}/${name.replace(/[:/]/g, "")}`, week, movedFrom: null, url: `https://${HOST}/courses/${courseId.slice(-1)}/assignments/${id.slice(6)}`, locked: false, gone: false,
    };
  }).sort((a, b) => (a.dueAt ?? "9").localeCompare(b.dueAt ?? "9"));
}
const events = (now: number): SchoolEvent[] => [
  { id: "demo-e1", courseId: "demo-c1", kind: "event", title: "BIO 110 lab section", startAt: at(2, 14, now), endAt: at(2, 16, now), allDay: false, location: "Science 204", url: null },
  { id: "demo-e2", courseId: null, kind: "todo", title: "Buy a lab notebook", startAt: at(4, 9, now), endAt: null, allDay: false, location: "", url: null },
];
const root = { set: true, online: true, label: "Demo school folder", path: ROOT, from: "picked" as const, message: null, ws: null };

export function demoSchool(now = Date.now()): SchoolOverview {
  const start = termStart(now);
  return {
    mode: "token", tz: TZ, now: new Date(now).toISOString(), canvas: { host: HOST, user: "Sam Student (demo)" }, feed: null, root,
    syncing: false, lastSyncAt: new Date(now - 7 * 60_000).toISOString(), lastOkAt: new Date(now - 7 * 60_000).toISOString(), lastError: null, nextSyncAt: new Date(now + 23 * 60_000).toISOString(),
    courses: courses.map((c) => ({ ...c, termStart: start })), assignments: assignments(now), events: events(now),
  };
}
export function demoAssignment(id: string, now = Date.now()): AssignmentDetail | null {
  const a = assignments(now).find((x) => x.id === id);
  if (!a) return null;
  const c = { ...courses.find((x) => x.id === a.courseId)!, termStart: termStart(now) };
  const file = (name: string, size: number) => ({ name, rel: name, size, mtime: new Date(now - 3 * 3_600_000).toISOString(), files: null });
  const upload = a.submissionTypes.includes("online_upload");
  return {
    assignment: a, course: c, tz: TZ, notes: a.id === "demo-a1" ? "Ask about the control group on Tuesday." : "",
    description: `<p>This is a <strong>sample assignment</strong> for demo mode.</p><ul><li>Read the handout in From Canvas.</li><li>Put your own files in My work.</li><li>Submit from here when it's ready.</li></ul>`,
    rubric: a.id === "demo-a1" ? [{ description: "Hypothesis", long: "States a testable hypothesis.", points: 5, ratings: [{ description: "Clear and testable", points: 5 }, { description: "Missing", points: 0 }] }, { description: "Analysis", long: "", points: 15, ratings: [{ description: "Thorough", points: 15 }, { description: "Partial", points: 8 }] }] : [],
    allowedExtensions: upload ? ["pdf", "docx"] : [], allowedAttempts: a.id === "demo-a4" ? 2 : null, attempt: a.status === "submitted" || a.status === "graded" ? 1 : null, lockAt: null, unlockAt: null,
    folderAbs: `${ROOT}/${a.folder}`, folderFiles: null, materials: "From Canvas",
    fromCanvas: [file("Instructions.html", 2_400), file("Instructions.md", 900), ...(upload ? [file("Handout.pdf", 184_000)] : [])],
    myWork: a.workFiles ? [file("Draft.docx", 48_200), file("Notes.md", 1_300)] : [], skipped: [],
    canSubmit: a.submissionTypes.filter((t) => ["online_upload", "online_text_entry", "online_url"].includes(t)) as AssignmentDetail["canSubmit"],
    submitNote: a.submissionTypes.includes("online_quiz") ? "This is a Canvas quiz: it's taken in Canvas." : a.submissionTypes.includes("on_paper") ? "This one is handed in on paper." : null,
    submissions: a.status === "submitted" || a.status === "graded" ? [{ id: 1, at: a.submittedAt!, type: "online_upload", ok: true, attempt: 1, files: [{ name: "Report.pdf", size: 120_000 }], error: null, confirmation: { id: "550001", submittedAt: a.submittedAt, url: null } }] : [],
  };
}
export function demoSchoolSettings(now = Date.now()): SchoolSettings {
  const o = demoSchool(now);
  return {
    mode: "token", tz: TZ, canvas: { host: HOST, baseUrl: `https://${HOST}`, user: "Sam Student (demo)", connectedAt: new Date(now - 20 * 86_400_000).toISOString() }, feed: null,
    root: { ...root, pick: { base: "ws:Demo workspace", path: "School" }, bases: [{ id: "ws:Demo workspace", label: "Demo workspace", path: "/demo/workspace" }] },
    sync: SYNC_DEFAULTS, term: { name: "Fall term", start: termStart(now) }, notify: NOTIFY_DEFAULTS,
    lastSyncAt: o.lastSyncAt, lastOkAt: o.lastOkAt, lastError: null, syncing: false,
    log: [{ at: o.lastOkAt!, ok: true, mode: "token", note: "3 classes · 10 assignments", took: 1800 }, { at: new Date(now - 37 * 60_000).toISOString(), ok: true, mode: "token", note: "3 classes · 10 assignments · 1 new · 3 folders made · 1 file downloaded", took: 2400 }],
  };
}
export const DEMO_ASSIGNMENT_IDS = SEED.map((x) => x[0]);
