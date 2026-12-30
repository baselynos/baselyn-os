// Pages → Import from Notion against the real server (server/pages-import.ts, src/lib/notion-md.ts): a made-up export in
// Notion's own layout (pages with ids in their names, a page's children in a folder of its name, databases as CSV with
// "_all" twins, rows' pages in the database's folder, relative links), zipped inside a zip like Notion's larger exports.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { strToU8, zipSync } from "fflate";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { inferColumn, inline, markdownBlocks, parseCsv, parseDate, relationIds } from "../src/lib/notion-md.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => { box = await sandbox(); configure(box, (c) => { c.features = { pages: true }; }); srv = await start(box); api = client(box); });
after(async () => { await stop(srv); });

const id = (n: string) => n.repeat(32).slice(0, 32);
const H = id("1"), S = id("2"), C = id("3"), A = id("4"), PSY = id("5"), BIO = id("6"), ESS = id("7");
const E = "Export-abc";
const files: Record<string, string> = {
  [`${E}/Kira's Home ${H}.md`]: `# Kira's Home\n\nHi! See [School](Kira's%20Home%20${H}/School%20${S}.md) and **bold** with *style* and \`code\`.\n\n- [ ] Laundry\n- [x] Email Prof. Chen\n\n<aside>\n💡 Office hours on Tuesdays\n</aside>\n\n> Small steps every day\n\n\`\`\`js\nconst x = 1;\n\`\`\`\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n![pic](pic.png)\n\n---\n\n[A site](https://example.com/path)\n`,
  [`${E}/Kira's Home ${H}/School ${S}.md`]: `# School\n\nFall term.\n\n[Classes](School%20${S}/Classes%20${C}.csv)\n\n[Assignments](School%20${S}/Assignments%20${A}.csv)\n`,
  [`${E}/Kira's Home ${H}/School ${S}/Classes ${C}.csv`]: `Name,Code,Teacher\nPsychology,PSY 101,Dr. Alvarez\nBiology,BIO 110,Dr. Patel\n`,
  [`${E}/Kira's Home ${H}/School ${S}/Classes ${C}_all.csv`]: `Name,Code,Teacher,Meets\nPsychology,PSY 101,Dr. Alvarez,Mon Wed 10:00\nBiology,BIO 110,Dr. Patel,Fri 8:00\n`,
  [`${E}/Kira's Home ${H}/School ${S}/Classes ${C}/Psychology ${PSY}.md`]: `# Psychology\n\nCode: PSY 101\nTeacher: Dr. Alvarez\n\nNotes about psych.\n`,
  [`${E}/Kira's Home ${H}/School ${S}/Classes ${C}/Biology ${BIO}.md`]: `# Biology\n\nCode: BIO 110\n`,
  [`${E}/Kira's Home ${H}/School ${S}/Assignments ${A}.csv`]:
    `Name,Class,Due,Status,Points,Done,Tags,Link\n` +
    `Memory essay,Psychology (../Classes%20${C}/Psychology%20${PSY}.md),"October 4, 2026",In progress,50,No,"essay, writing",https://canvas.example.edu/x\n` +
    `Chapter 5 quiz,Psychology (../Classes%20${C}/Psychology%20${PSY}.md),2026/10/01,Not started,20,No,quiz,\n` +
    `Lab report,"Biology (../Classes%20${C}/Biology%20${BIO}.md), Psychology (../Classes%20${C}/Psychology%20${PSY}.md)","October 2, 2026 3:00 PM",Done,40,Yes,"lab, writing",\n`,
  [`${E}/Kira's Home ${H}/School ${S}/Assignments ${A}/Memory essay ${ESS}.md`]: `# Memory essay\n\nClass: Psychology\nDue: October 4, 2026\n\n## Outline\n\n- Hook\n    - The all-nighter myth\n- Two studies\n`,
};
const inner = zipSync({ ...Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), [`${E}/pic.png`]: new Uint8Array([137, 80, 78, 71]) });
const outer = zipSync({ "Export-abc-Part-1.zip": inner });

test("the pure half: inline Markdown, dates, CSV, relations, column types", () => {
  assert.equal(inline("**b** *i* ~~s~~ `x<y` [t](https://a.b)"), '<b>b</b> <i>i</i> <s>s</s> <code>x&lt;y</code> <a href="https://a.b" target="_blank" rel="noopener noreferrer">t</a>');
  assert.equal(inline("[evil](javascript:alert(1)) <script>x</script>"), "evil &lt;script&gt;x&lt;/script&gt;");
  assert.equal(parseDate("October 4, 2026"), "2026-10-04");
  assert.equal(parseDate("October 2, 2026 3:00 PM"), "2026-10-02T15:00");
  assert.equal(parseDate("2026/10/01"), "2026-10-01");
  assert.equal(parseDate("October 4, 2026 → October 6, 2026"), "2026-10-04");
  assert.equal(parseDate("someday"), null);
  assert.deepEqual(parseCsv('a,b\n"x, y","he said ""hi"""\n'), [["a", "b"], ["x, y", 'he said "hi"']]);
  assert.deepEqual(relationIds(`Psych (../C%20${C}/Psychology%20${PSY}.md), Bio (Bio%20${BIO}.md)`), [PSY, BIO]);
  assert.equal(inferColumn("Code", ["PSY 101", "BIO 110"], false).type, "text");
  assert.equal(inferColumn("Status", ["Done", "In progress", "Done"], false).type, "status");
  assert.equal(inferColumn("Tags", ["essay, writing", "quiz", "lab, writing"], false).type, "multi");
  assert.equal(inferColumn("Points", ["50", "$20", "40"], false).format, "dollar");
  const md = markdownBlocks("# T\n\nKey: v\nOther: w\n\nBody text\n- a\n    - b\n", () => null, { skipProps: true });
  assert.equal(md.title, "T");
  assert.deepEqual(md.blocks.map((b) => b.type), ["text", "bullet"]);
  assert.equal(md.blocks[1].children?.[0].text, "b");
});

test("a whole export: the tree, databases with guessed types, relations, rows' pages, links as mentions", async () => {
  const r = await api.raw("POST", "/os/api/pages/import", outer, { "content-type": "application/zip" });
  assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 500));
  const res = r.data;
  assert.deepEqual([res.pages, res.databases, res.rows], [2, 2, 5]);
  assert.deepEqual(res.skipped, { images: 1, other: 0 });
  const root = res.page;
  assert.equal(root.title, "Imported from Notion");
  assert.match(root.body[0].text, /2 pages, 2 databases and 5 rows.*1 picture/);
  const tree = (await api.get("/os/api/pages")).data.pages;
  const byTitle = (t: string) => tree.find((p: any) => p.title === t);
  const home = byTitle("Kira's Home"), school = byTitle("School"), classes = byTitle("Classes"), assign = byTitle("Assignments");
  assert.equal(home.parent, root.id); assert.equal(school.parent, home.id); assert.equal(classes.parent, school.id); assert.equal(classes.kind, "db");
  // the home page's blocks
  const h = (await api.get(`/os/api/pages/${home.id}`)).data;
  const types = h.body.map((b: any) => b.type);
  assert.deepEqual(types, ["text", "todo", "todo", "callout", "quote", "code", "code", "text", "divider", "text"]);
  assert.match(h.body[0].text, new RegExp(`<span class="mention" data-ref="${school.id}">School</span>`));
  assert.match(h.body[0].text, /<b>bold<\/b> with <i>style<\/i> and <code>code<\/code>/);
  assert.deepEqual([h.body[1].checked, h.body[2].checked], [false, true]);
  assert.equal(h.body[3].emoji, "💡"); assert.equal(h.body[3].text, "Office hours on Tuesdays");
  assert.equal(h.body[5].lang, "js"); assert.equal(h.body[5].text, "const x = 1;");
  assert.equal(h.body[6].text, "| a | b |\n| 1 | 2 |");
  // the school page shows both databases
  const s = (await api.get(`/os/api/pages/${school.id}`)).data;
  assert.deepEqual(s.body.filter((b: any) => b.type === "dbview").map((b: any) => b.db).sort(), [classes.id, assign.id].sort());
  // Classes came from the _all CSV (Meets is there), with its rows' pages
  const c = (await api.get(`/os/api/pages/${classes.id}`)).data;
  assert.deepEqual(c.schema.props.map((p: any) => [p.name, p.type]), [["Name", "title"], ["Code", "text"], ["Teacher", "text"], ["Meets", "text"]]);
  const psy = c.rows.find((x: any) => x.title === "Psychology");
  const psyPage = (await api.get(`/os/api/pages/${psy.id}`)).data;
  assert.deepEqual(psyPage.body.map((b: any) => b.text), ["Notes about psych."], "the Key: Value lines under the title are the CSV's, not the body");
  // Assignments: every type guessed, the relation pointing at Classes' rows
  const a = (await api.get(`/os/api/pages/${assign.id}`)).data;
  const prop = (n: string) => a.schema.props.find((p: any) => p.name === n);
  assert.deepEqual(["Class", "Due", "Status", "Points", "Done", "Tags", "Link"].map((n) => prop(n).type), ["relation", "date", "status", "number", "checkbox", "multi", "url"]);
  assert.equal(prop("Class").to, classes.id);
  const essay = a.rows.find((x: any) => x.title === "Memory essay"), lab = a.rows.find((x: any) => x.title === "Lab report");
  assert.deepEqual(essay.values[prop("Class").id], [psy.id]);
  assert.equal(lab.values[prop("Class").id].length, 2);
  assert.equal(essay.values[prop("Due").id], "2026-10-04");
  assert.equal(lab.values[prop("Due").id], "2026-10-02T15:00");
  assert.equal(prop("Status").options.find((o: any) => o.id === lab.values[prop("Status").id]).name, "Done");
  assert.equal(lab.values[prop("Done").id], true);
  assert.equal(essay.values[prop("Points").id], 50);
  assert.deepEqual(essay.values[prop("Tags").id].map((t: string) => prop("Tags").options.find((o: any) => o.id === t).name), ["essay", "writing"]);
  assert.deepEqual(a.schema.views.map((v: any) => v.type), ["table", "board", "calendar"]);
  // the essay's own page: its outline, nested
  const e = (await api.get(`/os/api/pages/${essay.id}`)).data;
  assert.deepEqual(e.body.map((b: any) => b.type), ["h2", "bullet", "bullet"]);
  assert.equal(e.body[1].children[0].text, "The all-nighter myth");
  // the psych class shows the assignments that link to it
  assert.ok(psyPage.backlinks.some((b: any) => b.id === essay.id));
});

test("not a Notion export: a clear answer, nothing stored", async () => {
  const before = (await api.get("/os/api/pages")).data.pages.length;
  for (const body of [new Uint8Array([1, 2, 3]), zipSync({ "photo.jpg": new Uint8Array([1]) }), new Uint8Array()]) {
    const r = await api.raw("POST", "/os/api/pages/import", body, { "content-type": "application/zip" });
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.ok(r.data.error.length > 10);
  }
  assert.equal((await api.get("/os/api/pages")).data.pages.length, before);
});
