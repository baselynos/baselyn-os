// School in Pages: the owner's classes and assignments (server/school.ts) as two linked databases on a School page, so
// they can sit next to her own notes, columns and views. "Bring School into Pages" (POST /os/api/pages/school) makes:
//   🎓 School                 the page, with both databases shown on it
//     Classes                 Name, Code, Term, Grade, Score, Canvas, Assignments (linked from), Not started (rollup)
//     Assignments             Name, Class (→ Classes), Due, Points, Status, Score, Grade, Canvas
// School owns what it syncs: the names, those properties and their values are locked here (changed in School or Canvas)
// and refreshed whenever a School page or database is opened. Everything else is hers: columns she adds, views, notes in
// a row's page, where the pages sit. A sync never touches those. Rows are found again by their key in School (pages.ext
// "school:course:<id>" / "school:assignment:<id>"), never by name. Nothing is ever deleted: a class or assignment that
// leaves School stays here until she deletes it, and a row she put in the trash stays there.
// Needs both the pages and school features; with School off, nothing here loads School's database.
import * as pages from "./pages.ts";
import * as features from "./features.ts";
import { STATUS_LABEL, type Assignment, type Course, type Status } from "../src/lib/school.ts";
import type { Block, Option, Prop, Schema, Values, View } from "../src/lib/pages-model.ts";

type School = typeof import("./school.ts");
let mod: Promise<School> | null = null;
const school = () => (mod ??= import("./school.ts").catch((e) => { mod = null; throw e; }));
const fail = (code: number, message: string) => Object.assign(new Error(message), { code });

// Fixed ids, so a sync finds its own properties and options again (12 characters, a–z 0–9, like every page id)
const C = { title: "scname000000", code: "sccode000000", term: "scterm000000", grade: "scgrade00000", score: "scscore00000", canvas: "sccanvas0000", assignments: "scassign0000", left: "scleft000000" };
const A = { title: "saname000000", cls: "saclass00000", due: "sadue0000000", points: "sapoints0000", status: "sastatus0000", score: "sascore00000", grade: "sagrade00000", canvas: "sacanvas0000" };
const STATUS_ID: Record<Status, string> = { "not-started": "stnotstarted", "in-progress": "stinprogress", submitted: "stsubmitted0", graded: "stgraded0000", done: "stdone000000", excused: "stexcused000" };
const STATUS_COLOR: Record<Status, Option["color"]> = { "not-started": "grey", "in-progress": "yellow", submitted: "blue", graded: "purple", done: "green", excused: "default" };
const EXT = { root: "school:root", classes: "school:classes", assignments: "school:assignments", course: (id: string) => `school:course:${id}`, assignment: (id: string) => `school:assignment:${id}` };

function classesSchema(assignmentsDb: string): Schema {
  const lock = { locked: true };
  const props: Prop[] = [
    { id: C.title, name: "Name", type: "title" },
    { id: C.code, name: "Code", type: "text", ...lock },
    { id: C.term, name: "Term", type: "text", ...lock },
    { id: C.grade, name: "Grade", type: "text", ...lock },
    { id: C.score, name: "Score", type: "number", ...lock },
    { id: C.canvas, name: "Canvas", type: "url", ...lock },
    { id: C.assignments, name: "Assignments", type: "backrel", from: assignmentsDb, via: A.cls },
    { id: C.left, name: "Not started", type: "rollup", rel: C.assignments, fn: "count-where", of: A.status, where: STATUS_LABEL["not-started"] },
  ];
  const views: View[] = [
    { id: "scvtable0000", name: "Classes", type: "table", widths: { [C.title]: 240 } },
    { id: "scvgallery00", name: "Cards", type: "gallery", show: [C.code, C.grade, C.left] },
  ];
  return { props, views };
}
function assignmentsSchema(classesDb: string): Schema {
  const lock = { locked: true };
  const options = (Object.keys(STATUS_LABEL) as Status[]).map((s) => ({ id: STATUS_ID[s], name: STATUS_LABEL[s], color: STATUS_COLOR[s] }));
  const props: Prop[] = [
    { id: A.title, name: "Name", type: "title" },
    { id: A.cls, name: "Class", type: "relation", to: classesDb, ...lock },
    { id: A.due, name: "Due", type: "date", ...lock },
    { id: A.status, name: "Status", type: "status", options, ...lock },
    { id: A.points, name: "Points", type: "number", ...lock },
    { id: A.score, name: "Score", type: "number", ...lock },
    { id: A.grade, name: "Grade", type: "text", ...lock },
    { id: A.canvas, name: "Canvas", type: "url", ...lock },
  ];
  const views: View[] = [
    { id: "savtable0000", name: "Due next", type: "table", sort: [{ prop: A.due, dir: "asc" }], widths: { [A.title]: 260 } },
    { id: "savboard0000", name: "By status", type: "board", group: A.status, show: [A.cls, A.due] },
    { id: "savcalendar0", name: "Calendar", type: "calendar", date: A.due, show: [A.cls] },
  ];
  return { props, views };
}

/** An instant as the day (and time, unless it's an all-day item) it falls on in School's time zone. */
export function localStamp(at: string | null, tz: string, allDay: boolean): string | null {
  if (!at) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return at;
  const d = new Date(at);
  if (isNaN(+d)) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  const day = `${p.year}-${p.month}-${p.day}`;
  return allDay ? day : `${day}T${p.hour}:${p.minute}`;
}
const courseValues = (c: Course): Values => ({ [C.code]: c.code || null, [C.term]: c.term || null, [C.grade]: c.grade || null, [C.score]: c.score ?? null, [C.canvas]: c.url || null });
const assignmentValues = (a: Assignment, classRow: string | undefined, tz: string): Values => ({
  [A.cls]: classRow ? [classRow] : null, [A.due]: localStamp(a.dueAt, tz, a.allDay), [A.status]: STATUS_ID[a.status] ?? null,
  [A.points]: a.points ?? null, [A.score]: a.score ?? null, [A.grade]: a.grade || null, [A.canvas]: a.url || null,
});

/** Is School in Pages, and where. Null when it was never brought in (or its page is gone for good). */
export function linked() {
  const root = pages.byExt(EXT.root);
  return root ? { root: root.id as string } : null;
}

let last = 0, running = false;
const EVERY = process.env.NODE_ENV === "test" ? 0 : 15_000;

/** Copy School's classes and assignments into their databases. Only what School owns is written. */
export async function sync(): Promise<{ classes: number; assignments: number } | null> {
  if (!features.on("school") || !features.on("pages")) return null;
  const root = pages.byExt(EXT.root);
  if (!root) return null;
  const s = await school();
  const o = s.overview();
  return pages.inTx(() => {
    const classes = pages.byExt(EXT.classes), assignments = pages.byExt(EXT.assignments);
    const rowOf = new Map<string, string>();
    let nc = 0, na = 0;
    if (classes) for (const c of o.courses) {
      const known = pages.byExt(EXT.course(c.id));
      if (!known && c.hidden) continue; // a class hidden in School isn't brought in; one that's already here keeps updating
      const r = pages.upsertSynced({ ext: EXT.course(c.id), source: "school", kind: "page", db: classes.id, title: c.name, values: courseValues(c) });
      if (!r.trashed) { rowOf.set(c.id, r.id); nc++; }
    }
    if (assignments) for (const a of o.assignments) {
      const r = pages.upsertSynced({ ext: EXT.assignment(a.id), source: "school", kind: "page", db: assignments.id, title: a.name, values: assignmentValues(a, rowOf.get(a.courseId), o.tz) });
      if (!r.trashed) na++;
    }
    last = Date.now();
    return { classes: nc, assignments: na };
  });
}

/** Before a page or database is read: bring School's latest in when it's been a little while. Never fails the read. */
export async function fresh() {
  if (running || Date.now() - last < EVERY || !features.on("school") || !features.on("pages") || !linked()) return;
  running = true;
  try { await sync(); } catch (e: any) { console.error(`bwos: pages: School sync didn't run (${e?.message ?? e})`); } finally { running = false; }
}

/** "Bring School into Pages": make the School page and its two databases (or find them again), sync, and answer with the page. */
export async function link() {
  if (!features.on("school")) throw fail(409, "School is switched off. Turn it on in Settings → Features first.");
  const had = pages.byExt(EXT.root);
  if (!had) {
    const trashed = pages.trashedByExt(EXT.root);
    if (trashed) {
      if (trashed.trash_root !== trashed.id) throw fail(409, "The School page is in the trash along with the page it was in. Restore that page first.");
      pages.restore(trashed.id);
    }
  }
  if (!pages.byExt(EXT.root)) {
    const ids = { root: pages.freshId(), classes: pages.freshId(), assignments: pages.freshId() };
    const body: Block[] = [
      { id: pages.freshId(), type: "callout", emoji: "🔄", text: "Your classes and assignments from School. Names, due dates, status and grades come from School and update on their own. Add your own columns, views and notes: School never changes those." },
      { id: pages.freshId(), type: "h2", text: "Assignments" },
      { id: pages.freshId(), type: "dbview", db: ids.assignments },
      { id: pages.freshId(), type: "h2", text: "Classes" },
      { id: pages.freshId(), type: "dbview", db: ids.classes },
    ] as Block[];
    pages.inTx(() => {
      pages.upsertSynced({ ext: EXT.root, id: ids.root, source: "school", kind: "page", title: "School", icon: "🎓", parent: null, body });
      pages.upsertSynced({ ext: EXT.classes, id: ids.classes, source: "school", kind: "db", title: "Classes", icon: "📚", parent: ids.root, schema: classesSchema(ids.assignments) });
      pages.upsertSynced({ ext: EXT.assignments, id: ids.assignments, source: "school", kind: "db", title: "Assignments", icon: "📝", parent: ids.root, schema: assignmentsSchema(ids.classes) });
    });
  }
  await sync();
  return pages.get(pages.byExt(EXT.root)!.id);
}
