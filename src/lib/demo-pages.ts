// Pages in demo mode: a made-up workspace. A start page that shows off the blocks, the pretend season of Operation:
// Y.O.U. (OP-00…OP-07, the same as Content's samples) as a content calendar, a reading list, a term with linked Classes
// and Assignments (the same made-up classes as School's samples), and a page Mira filed. Dates sit around today.
// Edits stay on screen (src/views/pages/data.ts keeps them local while demo mode is on); nothing is anyone's real page.
// On anyone else's OS there's no Operation: Y.O.U. calendar, and the page an agent filed is from that OS's own agent.
// Pure: no DOM, no React, so test/demo-guard.test.ts can scan every answer.
import { INSTANCE, STOCK } from "./instance.ts";
import { bodyFacts, cleanBlocks, cleanSchema, localDay, plainText, type Block, type Linked, type Page, type PageNode, type Prop, type Row, type Schema, type Values, type View } from "./pages-model.ts";

type Def = { id: string; title: string; icon: string; parent?: string | null; db?: string; kind?: "page" | "db"; fav?: boolean; agents?: boolean; madeBy?: string; source?: string; cover?: string;
  body?: Block[]; schema?: Schema; values?: Values; sort: number; ago: number; by?: string };

const H = 3_600_000, DAY = 24 * H;
const day = (now: number, n: number) => localDay(new Date(now + n * DAY));
const opt = (id: string, name: string, color: string) => ({ id, name, color }) as NonNullable<Prop["options"]>[number];
const b = (type: Block["type"], text = "", more: Partial<Block> = {}): Block => ({ id: "", type, text, ...more });
const mention = (id: string, title: string) => `<span class="mention" data-ref="${id}">${title}</span>`;

// ids: 12 characters, a–z 0–9, like every page id
const START = "dmstart00001", CAL = "dmcontent001", READ = "dmreading001", TERM = "dmfallterm01", CLASSES = "dmclasses001", ASSIGN = "dmassign0001";
const INBOX = "dmfrommira01", THUMBS = "dmthumbs0001", IDEAS = "dmideas00001";
const P = {
  cal: { status: "dmcalstatus1", publish: "dmcalpub0001", platform: "dmcalplat001", owner: "dmcalowner01", link: "dmcallink001", done: "dmcaldone001" },
  read: { author: "dmrdauthor01", type: "dmrdtype0001", status: "dmrdstatus01", rating: "dmrdrating01", link: "dmrdlink0001" },
  cls: { code: "dmclcode0001", grade: "dmclgrade001", assignments: "dmclassign01", done: "dmcldone0001" },
  hw: { cls: "dmhwclass001", due: "dmhwdue00001", status: "dmhwstatus01", points: "dmhwpoints01" },
};

function defs(now: number): Def[] {
  const out: Def[] = [];
  const agent = STOCK ? "Mira" : INSTANCE.profiles[0]?.name ?? "Your agent", agentKey = agent.toLowerCase();
  // ── Start here ──
  out.push({
    id: START, title: "Start here", icon: "👋", sort: 1, ago: 2 * H, fav: true, cover: "dusk",
    body: [
      b("callout", "Type <b>/</b> on any line for headings, lists, to-dos, toggles, code and databases. Type <b>@</b> to link a page.", { emoji: "💡" }),
      b("h2", "This week"),
      ...(STOCK ? [b("todo", `Script ${mention(`dmop00000002`, "OP-02 — Five Agents, One Small Business")}`, { checked: true }), b("todo", "Record the A-roll for OP-05 on Saturday")]
        : [b("todo", `Outline ${mention("dmhw00000004", "Essay 1: Rhetorical Analysis")}`, { checked: true }), b("todo", "Book a study room for Thursday")]),
      b("todo", "Read chapter 4 before the quiz", { checked: false }),
      b("h2", "How this workspace is laid out"),
      ...(STOCK ? [b("bullet", `${mention(CAL, "Content calendar")}: every episode, on a board by status and a calendar by publish date`, { children: [b("bullet", "Drag a card between columns to change its status")] })] : []),
      b("bullet", `${mention(TERM, "Fall term")}: classes and assignments, linked, with how much is done`, STOCK ? {} : { children: [b("bullet", "Drag a card between columns on the board to change its status")] }),
      b("bullet", `${mention(READ, "Reading list")}: books and articles as a gallery`),
      b("toggle", "What makes a page a database?", { open: false, children: [b("text", "A database is a page whose rows are pages too. Each row has properties (dates, tags, links to other rows) and its own page for notes. Views show the same rows as a table, a board, a calendar, a gallery or a list.")] }),
      b("quote", "Small steps every day."),
      b("divider"),
      b("code", "Ctrl/⌘ B  bold     Ctrl/⌘ I  italic\nCtrl/⌘ E  code     Ctrl/⌘ K  link\nTab       indent   Shift-Tab outdent", { lang: "text" }),
      b("pagelink", "", { page: IDEAS }),
    ],
  });
  out.push({ id: IDEAS, title: "Ideas parking lot", icon: "🅿️", parent: START, sort: 1, ago: 3 * DAY, body: [
    b("bullet", "A live build of the backup drill, start to finish"), b("bullet", "Viewer questions episode: the top five from the comments"), b("bullet", "Shorts: one tip per tool"),
  ] });

  // ── Content calendar ──
  if (STOCK) {
    const status = [opt("dmstidea0001", "Idea", "grey"), opt("dmstresear01", "Research", "brown"), opt("dmstscript01", "Scripting", "yellow"), opt("dmstfilm0001", "Filming", "orange"),
      opt("dmstedit0001", "Editing", "blue"), opt("dmstreview01", "Review", "purple"), opt("dmstpub00001", "Published", "green")];
    const platform = [opt("dmplyt000001", "YouTube", "red"), opt("dmplshort001", "Shorts", "pink"), opt("dmplig000001", "Instagram", "purple"), opt("dmplx0000001", "X", "default")];
    const owners = ["Mira", "Apollo", "Jade", "Otto", "Vulcan"].map((n, i) => opt(`dmow${n.toLowerCase().padEnd(7, "0")}${i}`, n, ["purple", "blue", "green", "orange", "red"][i]));
    const calSchema: Schema = {
      props: [
        { id: "dmcaltitle01", name: "Episode", type: "title" },
        { id: P.cal.status, name: "Status", type: "status", options: status },
        { id: P.cal.publish, name: "Publish", type: "date" },
        { id: P.cal.platform, name: "Where", type: "multi", options: platform },
        { id: P.cal.owner, name: "Helping", type: "select", options: owners },
        { id: P.cal.done, name: "Thumbnail ready", type: "checkbox" },
        { id: P.cal.link, name: "Link", type: "url" },
      ],
      views: [
        { id: "dmcalvboard1", name: "Board", type: "board", group: P.cal.status, show: [P.cal.publish, P.cal.owner] },
        { id: "dmcalvcal001", name: "Calendar", type: "calendar", date: P.cal.publish, show: [P.cal.status] },
        { id: "dmcalvtable1", name: "All episodes", type: "table", sort: [{ prop: P.cal.publish, dir: "asc" }], widths: { dmcaltitle01: 300 } },
      ] as View[],
    };
    out.push({ id: CAL, title: "Content calendar", icon: "🎬", kind: "db", sort: 2, ago: 5 * H, agents: true, schema: calSchema, body: [] });
    const eps: [string, number, number | null, string[], number, boolean][] = [
      ["Channel Trailer", 6, -30, ["dmplyt000001", "dmplshort001"], 0, true],
      ["The Command Center Tour", 5, 2, ["dmplyt000001"], 1, false],
      ["Five Agents, One Small Business", 2, 9, ["dmplyt000001", "dmplx0000001"], 0, false],
      ["Self-Hosting Without the Headache", 4, 14, ["dmplyt000001"], 4, false],
      ["Invoices on Autopilot", 5, 5, ["dmplyt000001", "dmplig000001"], 2, true],
      ["The $0 Thumbnail Studio", 3, 23, ["dmplyt000001", "dmplshort001"], 1, false],
      ["What My AI Crew Got Wrong", 1, null, ["dmplyt000001"], 3, false],
      ["Backups You'll Actually Test", 0, null, ["dmplshort001"], 3, false],
    ];
    eps.forEach(([title, st, pub, where, who, thumb], i) => out.push({
      id: `dmop${String(i).padStart(8, "0")}`, db: CAL, title: `OP-${String(i).padStart(2, "0")} — ${title}`, icon: "🎞️", sort: i + 1, ago: (i + 1) * 7 * H,
      values: { [P.cal.status]: status[st].id, ...(pub !== null ? { [P.cal.publish]: day(now, pub) } : {}), [P.cal.platform]: where, [P.cal.owner]: owners[who].id, [P.cal.done]: thumb,
        ...(st === 6 ? { [P.cal.link]: `https://youtube.example/watch?v=op0${i}` } : {}) },
      body: i === 2 ? [b("h2", "Cold open"), b("text", "Five AI agents start work before I do. Here's who checks whom."), b("todo", "Tighten the first 20 seconds"), b("todo", "Mira's note on the handoff slide", { checked: true })] : [],
    }));
  }

  // ── Reading list ──
  const rStatus = [opt("dmrsnext0001", "Up next", "grey"), opt("dmrsreading1", "Reading", "yellow"), opt("dmrsdone0001", "Finished", "green")];
  const rType = [opt("dmrtbook0001", "Book", "brown"), opt("dmrtartic001", "Article", "blue"), opt("dmrtcourse01", "Course", "purple")];
  out.push({ id: READ, title: "Reading list", icon: "📚", kind: "db", sort: 3, ago: 2 * DAY, schema: {
    props: [
      { id: "dmrdtitle001", name: "Title", type: "title" },
      { id: P.read.author, name: "By", type: "text" },
      { id: P.read.type, name: "Type", type: "select", options: rType },
      { id: P.read.status, name: "Status", type: "status", options: rStatus },
      { id: P.read.rating, name: "Stars", type: "number" },
      { id: P.read.link, name: "Link", type: "url" },
    ],
    views: [
      { id: "dmrdvgal0001", name: "Shelf", type: "gallery", show: [P.read.author, P.read.status] },
      { id: "dmrdvlist001", name: "List", type: "list", show: [P.read.type, P.read.status] },
      { id: "dmrdvtable01", name: "Table", type: "table" },
    ] as View[],
  }, body: [] });
  const books: [string, string, number, number, number | null, string][] = [
    ["The Small Business Playbook", "A. Writer", 0, 1, null, "https://books.example/playbook"],
    ["Notes on Running a Home Lab", "Sample Author", 1, 2, 4, "https://blog.example/home-lab"],
    ["Habits for Busy Weeks", "J. Example", 0, 2, 5, "https://books.example/habits"],
    ["Intro to Video Editing", "Learn Example", 2, 0, null, "https://learn.example/editing"],
    ["Writing for the Ear", "R. Sample", 1, 1, null, "https://blog.example/ear"],
  ];
  books.forEach(([title, by, type, st, stars, link], i) => out.push({ id: `dmbook${String(i + 1).padStart(6, "0")}`, db: READ, title, icon: ["📘", "📙", "📗", "📕", "📒"][i], sort: i + 1, ago: (i + 2) * DAY,
    values: { [P.read.author]: by, [P.read.type]: rType[type].id, [P.read.status]: rStatus[st].id, ...(stars ? { [P.read.rating]: stars } : {}), [P.read.link]: link }, body: [] }));

  // ── Fall term: Classes ⇄ Assignments ──
  const hwStatus = [opt("dmhsnot00001", "Not started", "grey"), opt("dmhsprog0001", "In progress", "yellow"), opt("dmhsdone0001", "Done", "green")];
  out.push({ id: TERM, title: "Fall term", icon: "🎓", sort: 4, ago: 9 * H, body: [
    b("callout", "Due this week is at the top. Each class shows how much of its work is done.", { emoji: "🗓️" }),
    b("h2", "Assignments"), b("dbview", "", { db: ASSIGN }),
    b("h2", "Classes"), b("dbview", "", { db: CLASSES }),
  ] });
  out.push({ id: CLASSES, title: "Classes", icon: "🏫", kind: "db", parent: TERM, sort: 1, ago: 6 * DAY, schema: {
    props: [
      { id: "dmcltitle001", name: "Class", type: "title" },
      { id: P.cls.code, name: "Code", type: "text" },
      { id: P.cls.grade, name: "Grade", type: "text" },
      { id: P.cls.assignments, name: "Assignments", type: "backrel", from: ASSIGN, via: P.hw.cls },
      { id: P.cls.done, name: "Done", type: "rollup", rel: P.cls.assignments, fn: "percent-where", of: P.hw.status, where: "Done" },
    ],
    views: [{ id: "dmclvtable01", name: "Classes", type: "table", widths: { dmcltitle001: 260 } }] as View[],
  }, body: [] });
  const classes: [string, string, string][] = [["Introduction to Biology", "BIO 110", "A-"], ["College Composition", "ENGL 101", "B+"], ["World History to 1500", "HIST 140", ""]];
  classes.forEach(([title, code, grade], i) => out.push({ id: `dmclass0000${i + 1}`, db: CLASSES, title, icon: ["🧬", "✍️", "🏺"][i], sort: i + 1, ago: (6 - i) * DAY,
    values: { [P.cls.code]: code, ...(grade ? { [P.cls.grade]: grade } : {}) }, body: i === 0 ? [b("h2", "Office hours"), b("text", "Tuesdays 2–3 PM, Science Hall 204.")] : [] }));
  out.push({ id: ASSIGN, title: "Assignments", icon: "📝", kind: "db", parent: TERM, sort: 2, ago: 9 * H, schema: {
    props: [
      { id: "dmhwtitle001", name: "Assignment", type: "title" },
      { id: P.hw.cls, name: "Class", type: "relation", to: CLASSES },
      { id: P.hw.due, name: "Due", type: "date" },
      { id: P.hw.status, name: "Status", type: "status", options: hwStatus },
      { id: P.hw.points, name: "Points", type: "number" },
    ],
    views: [
      { id: "dmhwvtable01", name: "Due next", type: "table", sort: [{ prop: P.hw.due, dir: "asc" }], widths: { dmhwtitle001: 260 } },
      { id: "dmhwvboard01", name: "By status", type: "board", group: P.hw.status, show: [P.hw.cls, P.hw.due] },
      { id: "dmhwvcal0001", name: "Calendar", type: "calendar", date: P.hw.due, show: [P.hw.cls] },
    ] as View[],
  }, body: [] });
  const hw: [string, number, number, string, number, number][] = [
    ["Lab 3: Enzyme Activity", 0, 2, "T23:59", 1, 20], ["Chapter 4 Quiz", 0, 3, "T17:00", 0, 15], ["Lab 2: Microscopy", 0, -5, "T23:59", 2, 20],
    ["Essay 1: Rhetorical Analysis", 1, 5, "T23:59", 1, 100], ["Reading Response 3", 1, 0, "T09:00", 0, 10], ["Annotated Bibliography", 1, 8, "", 0, 40],
    ["Map Quiz: River Valleys", 2, 1, "T12:00", 0, 10], ["Reading Notes, Week 4", 2, -6, "", 2, 5],
  ];
  hw.forEach(([title, cls, due, time, st, pts], i) => out.push({ id: `dmhw${String(i + 1).padStart(8, "0")}`, db: ASSIGN, title, icon: "📄", sort: i + 1, ago: (i + 1) * 5 * H,
    values: { [P.hw.cls]: [`dmclass0000${cls + 1}`], [P.hw.due]: day(now, due) + time, [P.hw.status]: hwStatus[st].id, [P.hw.points]: pts },
    body: i === 3 ? [b("h2", "Outline"), b("bullet", "Hook: an ad everyone has seen"), b("bullet", "Ethos, pathos, logos: one paragraph each"), b("bullet", "So what?")] : [] }));

  // ── what Mira filed ──
  out.push({ id: INBOX, title: `From ${agent}`, icon: "📥", sort: 5, ago: 4 * H, madeBy: agentKey, source: "agent-inbox", body: [b("text", `Pages ${agent} made without being told where to put them land here.`)] });
  out.push(STOCK ? { id: THUMBS, title: "Thumbnail ideas for OP-04", icon: "🖼️", parent: INBOX, sort: 1, ago: 4 * H, madeBy: agentKey, by: agentKey, body: [
    b("text", `Three directions for ${mention("dmop00000004", "OP-04 — Invoices on Autopilot")}:`),
    b("number", "A stack of paper invoices with a big red <b>0</b>"), b("number", "Split screen: before (inbox chaos) and after (one dashboard)"), b("number", "A clock on autopilot, hands spinning"),
    b("todo", "Pick one by Friday"),
  ] } : { id: THUMBS, title: "Study plan for the Chapter 4 quiz", icon: "🗒️", parent: INBOX, sort: 1, ago: 4 * H, madeBy: agentKey, by: agentKey, body: [
    b("text", `For ${mention("dmhw00000002", "Chapter 4 Quiz")}, three short sessions:`),
    b("number", "Tonight: reread 4.1–4.3 and make flash cards"), b("number", "Tomorrow: the practice questions at the end of the chapter"), b("number", "Before class: flash cards once more, 15 minutes"),
    b("todo", "Ask about question 7 in office hours"),
  ] });
  return out;
}

// ── shaping them like the server does ──
type Built = { all: Map<string, Page>; nodes: PageNode[] };
let memo: { day: string; built: Built } | null = null;
function build(now = Date.now()): Built {
  const today = localDay(new Date(now));
  if (memo?.day === today) return memo.built;
  const list = defs(now);
  const at = (ago: number) => new Date(now - ago).toISOString();
  const schemas = new Map<string, Schema>();
  for (const d of list) if (d.kind === "db" && d.schema) schemas.set(d.id, cleanSchema(d.schema));
  const rowOf = (d: Def): Row => ({ id: d.id, title: d.title, icon: d.icon, values: d.values ?? {}, sort: d.sort, createdAt: at(d.ago + 30 * DAY), updatedAt: at(d.ago), by: d.by ?? "owner" });
  const rows = (db: string) => list.filter((d) => d.db === db).map(rowOf);
  const linkedFor = (schema: Schema, self: string, withSelf: boolean) => {
    const out: Record<string, Linked> = {};
    for (const p of schema.props) {
      const other = p.type === "relation" ? p.to : p.type === "backrel" ? p.from : undefined;
      if (!other || out[other] || (other === self && !withSelf)) continue;
      const o = list.find((x) => x.id === other);
      if (o && schemas.has(other)) out[other] = { title: o.title, icon: o.icon, schema: schemas.get(other)!, rows: rows(other) };
    }
    return out;
  };
  // who links where (mentions, page links, relations), for "Linked from"
  const links = new Map<string, Set<string>>();
  const link = (from: string, to: string) => { if (from !== to) { const s = links.get(to) ?? new Set(); s.add(from); links.set(to, s); } };
  for (const d of list) {
    for (const t of bodyFacts(cleanBlocks(d.body ?? [])).links) link(d.id, t);
    if (d.db) for (const p of schemas.get(d.db)?.props ?? []) if (p.type === "relation") for (const t of (d.values?.[p.id] as string[] | undefined) ?? []) link(d.id, t);
  }
  const all = new Map<string, Page>();
  const nodes: PageNode[] = [];
  for (const d of list) {
    const node: PageNode = { id: d.id, parent: d.db ? null : d.parent ?? null, kind: d.kind ?? "page", title: d.title, icon: d.icon, fav: !!d.fav, sort: d.sort, updatedAt: at(d.ago),
      ...(d.source ? { source: d.source } : {}), ...(d.agents ? { agents: true } : {}), ...(d.madeBy ? { madeBy: d.madeBy } : {}) };
    if (!d.db) nodes.push(node);
    const page: Page = { ...node, db: d.db ?? null, values: d.values ?? {}, body: cleanBlocks(d.body ?? []), cover: d.cover ?? null, rev: 1, by: d.by ?? "owner", createdAt: at(d.ago + 30 * DAY),
      backlinks: [...(links.get(d.id) ?? [])].map((id) => list.find((x) => x.id === id)!).map((x) => ({ id: x.id, title: x.title, icon: x.icon, db: x.db ?? null })) };
    if (page.kind === "db") {
      const s = schemas.get(d.id)!;
      page.schema = s; page.rows = rows(d.id);
      const l = linkedFor(s, d.id, false); if (Object.keys(l).length) page.linked = l;
    }
    if (d.db) {
      const t = list.find((x) => x.id === d.db)!, s = schemas.get(d.db)!;
      page.table = { id: t.id, title: t.title, icon: t.icon, schema: s };
      const l = linkedFor(s, t.id, true); if (Object.keys(l).length) page.linked = l;
    }
    all.set(d.id, page);
  }
  memo = { day: today, built: { all, nodes } };
  return memo.built;
}

export const DEMO_PAGE_IDS = [START, IDEAS, CAL, READ, TERM, CLASSES, ASSIGN, INBOX, THUMBS, "dmop00000002", "dmclass00001", "dmhw00000004"];
export const demoPageTree = () => ({ pages: build().nodes, trash: 0 });
export const demoPage = (id: string) => build().all.get(id) ?? null;
export const demoPageDatabases = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, build().all.get(id)]).filter(([, p]) => p && (p as Page).kind === "db"));
export const demoPageRecent = () => ({ recent: [...build().all.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 12).map((p) => ({ id: p.id, title: p.title, icon: p.icon, kind: p.kind, db: p.db })) });
export function demoPageSearch(q: string) {
  const term = q.trim().toLowerCase();
  const hits = [...build().all.values()].filter((p) => term && (p.title.toLowerCase().includes(term) || (term.length >= 3 && bodyFacts(p.body).text.toLowerCase().includes(term))));
  return { results: hits.slice(0, 30).map((p) => ({ id: p.id, title: p.title, icon: p.icon, kind: p.kind, db: p.db, snippet: plainText(bodyFacts(p.body).text).slice(0, 120) })) };
}
