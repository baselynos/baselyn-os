// Pages, the pure half (src/lib/pages-model.ts): the inline-HTML allowlist every stored line goes through, block and
// schema cleaning, values, and the view math (filters, sorts, board columns, rollups). The server half is pages.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bodyFacts, cleanBlocks, cleanIcon, cleanInline, cleanSchema, cleanValue, cleanValues, computeRow, groupRows, isId, mentionsIn,
  newId, newSchema, passes, plainText, rowFinished, safeHref, viewRows, type Prop, type Row,
} from "../src/lib/pages-model.ts";
import { isDone, STATUS_LABEL, type Status } from "../src/lib/school.ts";

test("the allowlist keeps plain formatting, links and mentions, and nothing that can run", () => {
  assert.equal(cleanInline("<b>bold</b> <strong>also</strong> <em>it</em> <u>u</u> <del>s</del> <code>x</code>"), "<b>bold</b> <b>also</b> <i>it</i> <u>u</u> <s>s</s> <code>x</code>");
  assert.equal(cleanInline('<a href="https://bruceworks.net/x?a=1&amp;b=2">site</a>'), '<a href="https://bruceworks.net/x?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">site</a>');
  const id = newId();
  assert.equal(cleanInline(`see <span class="mention" data-ref="${id}" onclick="x()">Home</span>`), `see <span class="mention" data-ref="${id}">Home</span>`);
  assert.equal(cleanInline('<span data-color="pink">pink</span>'), '<span data-color="pink">pink</span>');
  // what must never survive
  for (const evil of [
    '<script>alert(1)</script>ok', '<img src=x onerror=alert(1)>ok', '<a href="javascript:alert(1)">ok</a>', '<a href=" jav&#x09;ascript:alert(1)">ok</a>',
    '<a href="data:text/html,<script>alert(1)</script>">ok</a>', '<svg onload=alert(1)><circle/></svg>ok', '<iframe src="https://x"></iframe>ok',
    '<b onmouseover="alert(1)">ok</b>', '<style>*{}</style>ok', '<span class="mention" data-ref="../../etc">ok</span>', '<a href="vbscript:x">ok</a>',
    '<<script>script>alert(1)<</script>/script>ok', '<math><mi xlink:href="javascript:alert(1)">ok</mi></math>',
  ]) {
    const out = cleanInline(evil);
    // every "<" left starts an allowed tag; no attribute but the allowed ones; no script-ish link anywhere
    assert.ok([...out.matchAll(/</g)].every((m) => /^<\/?(b|i|u|s|code|br|a|span)[\s>]/.test(out.slice(m.index))), `${evil} → ${out}`);
    assert.doesNotMatch(out, /\son\w+=|javascript:|vbscript:|data:|\.\.\//i, `${evil} → ${out}`);
  }
  assert.equal(cleanInline('<a href="javascript:alert(1)">ok</a>'), "ok"); // the text stays, the link goes
  assert.equal(cleanInline("1 < 2 & 3 > 2"), "1 &lt; 2 &amp; 3 &gt; 2");
});

test("cleaning is idempotent, closes what it opens, and respects the length limit", () => {
  for (const s of ["<b>open", "<i><b>cross</i></b>", "a<br>b<br>", "<div>one</div><div>two</div>", "&lt;b&gt;not a tag&lt;/b&gt;", "<a href='https://x.y'>q</a> <span class=\"mention\" data-ref=\"abcdefghijkl\">m</span>"]) {
    const once = cleanInline(s);
    assert.equal(cleanInline(once), once, s);
    const opens = (once.match(/<(b|i|u|s|code|a|span)[\s>]/g) ?? []).length, closes = (once.match(/<\/(b|i|u|s|code|a|span)>/g) ?? []).length;
    assert.equal(opens, closes, `${s} → ${once}`);
  }
  assert.equal(cleanInline("<div>one</div><div>two</div>"), "one<br>two");
  const long = cleanInline("<b>" + "x".repeat(50) + "</b>", 20);
  assert.ok(long.length <= 40 && long.endsWith("</b>"), long);
});

test("links: http(s) and mailto only", () => {
  assert.equal(safeHref("https://a.b/c"), "https://a.b/c");
  assert.equal(safeHref("mailto:me@x.com"), "mailto:me@x.com");
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "/os/api/pages", "ftp://x", "  java\nscript:x", "file:///etc/passwd", "https:/x"]) assert.equal(safeHref(bad), null, bad);
});

test("plain text and mentions are read out of a line", () => {
  assert.equal(plainText("a <b>b</b><br>c &amp; d&nbsp;e"), "a b\nc & d e");
  const a = newId(), b = newId();
  assert.deepEqual(mentionsIn(`<span class="mention" data-ref="${a}">x</span> <span class="mention" data-ref="${b}">y</span> <span class="mention" data-ref="${a}">x</span>`), [a, b]);
});

test("blocks: unknown types become text, ids repaired, nesting capped, bad links dropped", () => {
  const page = newId(), db = newId();
  const blocks = cleanBlocks([
    { id: "dup", type: "h1", text: "<script>x</script>Title" }, { id: "dup", type: "weird", text: "hi" },
    { type: "todo", text: "t", checked: "yes" }, { type: "pagelink", page: "nope" }, { type: "pagelink", page },
    { type: "dbview", db, view: "bad", filter: [{ prop: newId(), op: "is", value: "x" }, { prop: "x", op: "drop" }] },
    { type: "code", text: "<b>kept as typed</b>", lang: "ts;rm -rf" },
    { type: "toggle", text: "t", children: [{ type: "bullet", text: "1", children: [{ type: "bullet", text: "2", children: [{ type: "bullet", text: "3", children: [{ type: "bullet", text: "4" }] }] }] }] },
    { type: "callout", emoji: "<img src=x>", text: "c" },
  ]);
  assert.ok(blocks.every((b) => isId(b.id)));
  assert.equal(new Set(blocks.map((b) => b.id)).size, blocks.length);
  assert.equal(blocks[0].text, "Title");
  assert.equal(blocks[1].type, "text");
  assert.equal(blocks[2].checked, false);
  assert.equal(blocks.filter((b) => b.type === "pagelink").length, 1);
  const dbv = blocks.find((b) => b.type === "dbview")!;
  assert.equal(dbv.view, undefined); assert.equal(dbv.filter?.length, 1);
  const code = blocks.find((b) => b.type === "code")!;
  assert.equal(code.text, "<b>kept as typed</b>"); assert.equal(code.lang, "tsrm-rf");
  let depth = 0, t: any = blocks.find((b) => b.type === "toggle");
  while (t?.children) { depth++; t = t.children[0]; }
  assert.equal(depth, 3); // LIMITS.depth
  assert.equal(blocks.find((b) => b.type === "callout")!.emoji, "img");
  assert.equal(cleanIcon("😀 extra long"), "😀 ex");
  const facts = bodyFacts(cleanBlocks([{ type: "text", text: `hi <span class="mention" data-ref="${page}">P</span>` }, { type: "pagelink", page: db }]));
  assert.deepEqual(facts.links.sort(), [page, db].sort());
  assert.match(facts.text, /hi P/);
});

test("schemas: one title first, relations need a target, views point at real properties", () => {
  const to = newId();
  const s = cleanSchema({
    props: [{ type: "text", name: "Notes" }, { type: "title", name: "Task" }, { type: "title", name: "Second title" }, { type: "relation", name: "Bad" },
      { type: "relation", name: "Class", to }, { type: "status", name: "Status" }, { type: "select", name: "Pri", options: [{ name: "High", color: "red" }, { name: "high" }, { name: "" }] }],
    views: [{ type: "board", name: "Board", group: "nope" }, { type: "nonsense" }],
  });
  assert.equal(s.props[0].type, "title"); assert.equal(s.props[0].name, "Task");
  assert.equal(s.props.filter((p) => p.type === "title").length, 1);
  assert.ok(!s.props.some((p) => p.name === "Bad"));
  assert.equal(s.props.find((p) => p.type === "status")!.options!.length, 3);
  assert.deepEqual(s.props.find((p) => p.name === "Pri")!.options!.map((o) => o.name), ["High"]);
  assert.equal(s.views[0].group, undefined); assert.equal(s.views[1].type, "table");
  assert.equal(cleanSchema({}).views.length, 1);
  assert.equal(newSchema().props[0].type, "title");
});

test("values: each type takes only what fits it", () => {
  const sel: Prop = { id: newId(), name: "S", type: "select", options: [{ id: newId(), name: "A", color: "red" }] };
  assert.equal(cleanValue(sel, sel.options![0].id), sel.options![0].id);
  assert.equal(cleanValue(sel, "nope"), undefined);
  assert.equal(cleanValue({ id: newId(), name: "N", type: "number" }, "4.5"), 4.5);
  assert.equal(cleanValue({ id: newId(), name: "D", type: "date" }, "2026-10-01"), "2026-10-01");
  assert.equal(cleanValue({ id: newId(), name: "D", type: "date" }, "Oct 1"), undefined);
  assert.equal(cleanValue({ id: newId(), name: "U", type: "url" }, "bruceworks.net"), "https://bruceworks.net");
  assert.equal(cleanValue({ id: newId(), name: "U", type: "url" }, "javascript:alert(1)"), undefined);
  assert.equal(cleanValue({ id: newId(), name: "T", type: "text" }, "<img onerror=x>hi"), "hi");
  const r: Prop = { id: newId(), name: "R", type: "relation", to: newId() };
  const ok = newId();
  assert.deepEqual(cleanValue(r, [ok, ok, "bad"]), [ok]);
  const props = [r, sel];
  assert.deepEqual(Object.keys(cleanValues(props, { [r.id]: [ok], [sel.id]: "nope", [newId()]: 1 })), [r.id]);
});

test("a table, list or gallery groups by a property with choices, and by nothing else", () => {
  const cat: Prop = { id: newId(), name: "Category", type: "select", options: [{ id: "home", name: "Home", color: "pink" }] };
  const note: Prop = { id: newId(), name: "Note", type: "text" };
  const props: Prop[] = [{ id: newId(), name: "Name", type: "title" }, cat, note];
  const views = (sections: unknown) => cleanSchema({ props, views: [{ id: newId(), name: "By category", type: "table", sections }] }).views[0];
  assert.equal(views(cat.id).sections, cat.id);
  assert.equal(views(note.id).sections, undefined, "text has no fixed choices to group by");
  assert.equal(views(newId()).sections, undefined, "a property that isn't there");
  assert.equal(views("../x").sections, undefined);
});

test("a filter on a property with choices takes several: any of them, none named filters nothing", () => {
  const p: Prop = { id: newId(), name: "Heard", type: "select", options: [{ id: "a", name: "A", color: "pink" }, { id: "b", name: "B", color: "blue" }, { id: "c", name: "C", color: "green" }] };
  const tags: Prop = { ...p, id: newId(), type: "multi" };
  assert.ok(passes({ prop: p.id, op: "is", values: ["a", "b"] }, p, "b"));
  assert.ok(!passes({ prop: p.id, op: "is", values: ["a", "b"] }, p, "c"));
  assert.ok(!passes({ prop: p.id, op: "is", values: ["a"] }, p, undefined), "nothing picked isn't one of them");
  assert.ok(passes({ prop: p.id, op: "is-not", values: ["a", "b"] }, p, undefined), "and so it is not one of them");
  assert.ok(!passes({ prop: p.id, op: "is-not", values: ["a", "b"] }, p, "a"));
  assert.ok(passes({ prop: p.id, op: "is" }, p, "c") && passes({ prop: p.id, op: "is-not" }, p, "c"), "none named: every row");
  assert.ok(passes({ prop: p.id, op: "is", value: "c" }, p, "c") && !passes({ prop: p.id, op: "is", value: "c" }, p, "a"), "an older filter's one value still works");
  assert.ok(passes({ prop: tags.id, op: "is", values: ["a", "b"] }, tags, ["b", "c"]) && !passes({ prop: tags.id, op: "is-not", values: ["a", "b"] }, tags, ["b", "c"]));
  const kept = cleanSchema({ props: [{ id: newId(), name: "Name", type: "title" }, p], views: [{ id: newId(), name: "V", type: "table", filter: [
    { prop: p.id, op: "is", values: ["a", "a", 7, "", "b"], value: "c" }, { prop: p.id, op: "contains", values: ["a"], value: "x" }] }] }).views[0].filter!;
  assert.deepEqual(kept, [{ prop: p.id, op: "is", values: ["a", "b"] }, { prop: p.id, op: "contains", value: "x" }]);
});

test("views: filters, sorts, board columns and rollups", () => {
  const status: Prop = { id: newId(), name: "Status", type: "status", options: [{ id: newId(), name: "To do", color: "grey" }, { id: newId(), name: "Done", color: "green" }] };
  const due: Prop = { id: newId(), name: "Due", type: "date" };
  const pts: Prop = { id: newId(), name: "Points", type: "number" };
  const title: Prop = { id: newId(), name: "Name", type: "title" };
  const [todo, done] = status.options!;
  const row = (title: string, values: any, sort: number): Row => ({ id: newId(), title, icon: "", values, sort, createdAt: "", updatedAt: "", by: "owner" });
  const rows = [row("b essay", { [status.id]: todo.id, [due.id]: "2026-10-04", [pts.id]: 50 }, 2), row("a quiz", { [status.id]: done.id, [due.id]: "2026-10-01", [pts.id]: 20 }, 1), row("c none", {}, 3)];
  const props = [title, status, due, pts];
  const v = (filter: any[] = [], sort: any[] = []) => viewRows(rows, props, { id: newId(), name: "T", type: "table", filter, sort }).map((r) => r.title);
  assert.deepEqual(v(), ["a quiz", "b essay", "c none"]);
  assert.deepEqual(v([{ prop: status.id, op: "is", value: done.id }]), ["a quiz"]);
  assert.deepEqual(v([{ prop: title.id, op: "contains", value: "ESS" }]), ["b essay"]);
  assert.deepEqual(v([], [{ prop: pts.id, dir: "desc" }]), ["b essay", "a quiz", "c none"]); // empties last
  assert.deepEqual(v([{ prop: due.id, op: "on-or-before", value: "2026-10-02" }]), ["a quiz"]);
  assert.ok(passes({ prop: due.id, op: "empty" }, due, undefined));
  const cols = groupRows(rows, status);
  assert.deepEqual(cols.map((c) => [c.name, c.rows.length]), [["To do", 1], ["Done", 1], ["No Status", 1]]);
  // a class with assignments linked to it: count, percent done, sum of points
  const classes = newId(), assignments = newId();
  const cls = row("Psych", {}, 1);
  const link: Prop = { id: newId(), name: "Class", type: "relation", to: classes };
  for (const r of rows.slice(0, 2)) r.values[link.id] = [cls.id];
  const aProps = [title, status, due, pts, link];
  const back: Prop = { id: newId(), name: "Assignments", type: "backrel", from: assignments, via: link.id };
  const cProps: Prop[] = [{ id: newId(), name: "Name", type: "title" }, back,
    { id: newId(), name: "N", type: "rollup", rel: back.id, fn: "count" }, { id: newId(), name: "Done", type: "rollup", rel: back.id, fn: "percent-where", of: status.id, where: "done" },
    { id: newId(), name: "Pts", type: "rollup", rel: back.id, fn: "sum", of: pts.id }];
  const c = computeRow(cls, cProps, { rowsOf: (d) => (d === assignments ? rows : [cls]), propsOf: (d) => (d === assignments ? aProps : cProps) });
  assert.deepEqual((c[back.id] as string[]).length, 2);
  assert.deepEqual([c[cProps[2].id], c[cProps[3].id], c[cProps[4].id]], [2, 50, 70]);
});

test("a finished row's dates aren't late: every status it has says so, and one that can't be told counts as open", () => {
  const status = (names: string[], more: Partial<Prop> = {}): Prop => ({ id: newId(), name: "Status", type: "status", options: names.map((name) => ({ id: newId(), name, color: "grey" as const })), ...more });
  const is = (p: Prop, name: string) => ({ [p.id]: p.options!.find((o) => o.name === name)!.id });
  const mine = status(["Not started", "Done", "Completed", "Submitted", "Published"]), second = status(["Not started", "Done"]);
  assert.deepEqual(mine.options!.map((o) => rowFinished([mine], is(mine, o.name))), [false, true, true, false, false], "a name of her own can't be told");
  assert.equal(rowFinished([mine], {}), false, "no status yet");
  assert.equal(rowFinished([{ id: newId(), name: "Done", type: "checkbox" }], {}), false, "no status property");
  assert.equal(rowFinished([mine, second], { ...is(mine, "Done"), ...is(second, "Not started") }), false, "one of two is still open");
  assert.equal(rowFinished([mine, second], { ...is(mine, "Done"), ...is(second, "Done") }), true);
  // School's own status (locked) means what School means by it (lib/school.ts isDone)
  const all = Object.keys(STATUS_LABEL) as Status[], school = status(all.map((s) => STATUS_LABEL[s]), { locked: true });
  assert.deepEqual(all.map((s) => rowFinished([school], is(school, STATUS_LABEL[s]))), all.map(isDone));
});
