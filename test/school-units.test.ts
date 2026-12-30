// School, the pure parts: week numbers (term start, Monday–Sunday, DST, no term), folder names, what's due when,
// Canvas HTML made safe, a realistic Canvas calendar feed parsed, and which addresses School will and won't talk to.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bucketOf, courseFolderName, safeName, seasonOf, termDay, timeLeft, weekOf, ymdKey } from "../src/lib/school.ts";
import { cleanHtml, fileLinks, htmlDoc, textToHtml, toMarkdown } from "../server/school-html.ts";
import { fromCanvasFeed, parseIcs } from "../server/school-ics.ts";

const LA = "America/Los_Angeles";

test("weeks: Monday–Sunday, counted from the week the term starts in, on the instance's calendar", () => {
  const term = "2026-08-31T07:00:00Z"; // Mon Aug 31, midnight in Los Angeles
  const w = (due: string, start: string | null = term, tz = LA) => weekOf(due, start, tz)!.label;
  assert.equal(w("2026-08-31T15:00:00Z"), "Week 01 (Aug 31 – Sep 6)");
  assert.equal(w("2026-10-02T06:59:00Z"), "Week 05 (Sep 28 – Oct 4)", "Thu Oct 1, 11:59 PM in LA");
  assert.equal(w("2026-10-05T06:59:00Z"), "Week 05 (Sep 28 – Oct 4)", "Sunday 11:59 PM is still that week");
  assert.equal(w("2026-10-05T07:00:00Z"), "Week 06 (Oct 5 – Oct 11)", "Monday 12:00 AM is the next");
  // the same instant is another day somewhere else: the instance's zone decides
  assert.equal(w("2026-10-05T03:00:00Z", term, "America/New_York"), "Week 05 (Sep 28 – Oct 4)");
  assert.equal(w("2026-10-05T05:00:00Z", term, "America/New_York"), "Week 06 (Oct 5 – Oct 11)");
  // a term that starts mid-week: week 1 is the Monday–Sunday week it starts in
  assert.equal(w("2026-08-25T19:00:00Z", "2026-08-26"), "Week 01 (Aug 24 – Aug 30)");
  assert.equal(w("2026-08-31T19:00:00Z", "2026-08-26"), "Week 02 (Aug 31 – Sep 6)");
  assert.equal(w("2026-08-20T19:00:00Z", "2026-08-26"), "Before week 1 (Aug 17 – Aug 23)");
  // no term start anywhere: a week with no number
  assert.equal(w("2026-10-02T06:59:00Z", null), "Week of Sep 28 – Oct 4");
  assert.equal(weekOf("not a date", term, LA), null);
  // across the new year
  assert.equal(w("2027-01-02T20:00:00Z", "2026-08-31"), "Week 18 (Dec 28 – Jan 3)");
});

test("weeks across a DST change: counted in calendar days, never in hours", () => {
  const term = "2026-08-31";
  // clocks go back on Sun Nov 1, 2026: that Sunday is 25 hours long
  assert.equal(weekOf("2026-11-02T07:59:00Z", term, LA)!.label, "Week 09 (Oct 26 – Nov 1)", "Sun Nov 1, 11:59 PM PST");
  assert.equal(weekOf("2026-11-02T08:00:00Z", term, LA)!.label, "Week 10 (Nov 2 – Nov 8)", "Mon Nov 2, 12:00 AM PST");
  assert.equal(weekOf("2026-11-01T08:30:00Z", term, LA)!.label, "Week 09 (Oct 26 – Nov 1)", "1:30 AM, the hour that happens twice");
  assert.equal(weekOf("2026-11-09T07:59:00Z", term, LA)!.n, 10);
  // clocks go forward on Sun Mar 8, 2026: a spring term
  assert.equal(weekOf("2026-03-09T06:59:00Z", "2026-01-12", LA)!.label, "Week 08 (Mar 2 – Mar 8)", "Sun Mar 8, 11:59 PM PDT");
  assert.equal(weekOf("2026-03-09T07:00:00Z", "2026-01-12", LA)!.label, "Week 09 (Mar 9 – Mar 15)");
  assert.equal(weekOf("2026-03-08T09:59:00Z", "2026-01-12", LA)!.n, 8, "1:59 AM, just before the hour that's skipped");
  // every week between is numbered once, in order
  let prev = 0;
  for (let d = 0; d < 120; d++) { const n = weekOf(Date.parse("2026-08-31T19:00:00Z") + d * 86_400_000, term, LA)!.n!; assert.ok(n === prev || n === prev + 1, `day ${d}`); prev = n; }
  assert.equal(prev, 18);
});

test("a term's first day is the one whose midnight is nearest (the school may be a time zone away)", () => {
  assert.equal(ymdKey(termDay("2026-08-31T07:00:00Z", LA)!), "2026-08-31", "midnight in Los Angeles");
  assert.equal(ymdKey(termDay("2026-08-31T04:00:00Z", LA)!), "2026-08-31", "midnight in New York is 9 PM the evening before in LA");
  assert.equal(ymdKey(termDay("2026-08-31T10:00:00Z", LA)!), "2026-08-31", "midnight in Honolulu");
  assert.equal(ymdKey(termDay("2026-08-31", LA)!), "2026-08-31");
  assert.equal(termDay("", LA), null);
  assert.equal(weekOf("2026-09-01T19:00:00Z", "2026-08-31T04:00:00Z", LA)!.label, "Week 01 (Aug 31 – Sep 6)");
  assert.equal(seasonOf("2026-08-31T07:00:00Z", LA), "Fall 2026");
  assert.equal(seasonOf("2027-01-11", LA), "Spring 2027");
  assert.equal(seasonOf("2027-06-01", LA), "Summer 2027");
});

test("folder names: nothing a disk refuses, nothing that climbs out", () => {
  assert.equal(safeName("Lab 3: Enzyme Activity"), "Lab 3 Enzyme Activity");
  assert.equal(safeName('Quiz 1/2 Review: "limits" <draft>?'), "Quiz 1 2 Review limits draft");
  assert.equal(safeName("../../etc/passwd"), "etc passwd");
  assert.equal(safeName(".."), "Untitled");
  assert.equal(safeName("  .hidden.  "), "hidden");
  assert.equal(safeName("a\u0000b\nc\u202ed"), "a b c d");
  assert.equal(safeName("CON"), "CON_");
  assert.equal(safeName("x".repeat(300)).length, 80);
  assert.equal(safeName("", 80, "Assignment"), "Assignment");
  assert.ok(!/[/\\:*?"<>|]/.test(safeName('a/b\\c:d*e?f"g<h>i|j')));
  assert.equal(courseFolderName("BIO 110", "Introduction to Biology"), "BIO 110 — Introduction to Biology");
  assert.equal(courseFolderName("ENGL 101", "ENGL 101: College Composition"), "ENGL 101 College Composition", "the name already says the code");
  assert.equal(courseFolderName("", "Calculus II"), "Calculus II");
  assert.equal(courseFolderName("MATH 221", ""), "MATH 221");
  assert.equal(courseFolderName("", ""), "Course");
});

test("what's due when: today, this week, upcoming, overdue, done", () => {
  const now = Date.parse("2026-09-30T19:00:00Z"); // Wed, noon in LA
  const b = (dueAt: string | null, status: any = "not-started") => bucketOf({ status, dueAt }, now, LA);
  assert.equal(b("2026-10-01T06:59:00Z"), "today", "11:59 PM tonight");
  assert.equal(b("2026-10-01T07:00:00Z"), "week", "midnight is tomorrow");
  assert.equal(b("2026-10-05T06:59:00Z"), "week", "Sunday night");
  assert.equal(b("2026-10-05T07:00:00Z"), "upcoming");
  assert.equal(b("2026-09-30T18:59:00Z"), "overdue");
  assert.equal(b(null), "upcoming");
  assert.equal(b("2026-09-01T00:00:00Z", "submitted"), "done");
  assert.equal(b("2026-09-01T00:00:00Z", "in-progress"), "overdue");
  assert.equal(timeLeft("2026-10-02T23:00:00Z", now), "in 2d 4h");
  assert.equal(timeLeft("2026-09-30T20:50:00Z", now), "in 1h 50m");
  assert.equal(timeLeft("2026-09-30T19:20:00Z", now), "in 20m");
  assert.equal(timeLeft("2026-09-28T19:00:00Z", now), "2d late");
});

test("Canvas HTML is rebuilt from an allowlist: nothing in it can run", () => {
  const base = "https://school.instructure.com";
  const nasty = [
    `<p>ok</p><script>alert(1)</script><p onclick="alert(2)">after</p>`,
    `<img src=x onerror=alert(1)><img src="https://cdn.example/a.png" onload="alert(1)" alt='pic"'>`,
    `<svg onload=alert(1)><circle/></svg><math><mi>x</mi></math>`,
    `<a href="javascript:alert(1)">a</a><a href="jav&#x09;ascript:alert(1)">b</a><a href=" JaVaScRiPt:alert(1)">c</a><a href="data:text/html,<script>alert(1)</script>">d</a><a href="vbscript:x">e</a>`,
    `<scr<script>ipt>alert(1)</scr</script>ipt>`,
    `<iframe src="https://evil.example"></iframe><object data="x"></object><embed src="x"><form action="https://evil.example"><input name="token"><button>go</button></form>`,
    `<style>body{background:url(https://evil.example/x)}</style><link rel="stylesheet" href="https://evil.example/x.css"><meta http-equiv="refresh" content="0;url=https://evil.example">`,
    `<p style="background:url(javascript:alert(1))" class="x" id="y" data-x="1">styled</p>`,
    `<a href="x" title='"><script>alert(1)</script>'>quote</a>`,
    `<div><b>unclosed <i>tags`, `</p></div>stray closers`, `<!-- <script>alert(1)</script> -->`, `<![CDATA[<script>alert(1)</script>]]>`,
    `<img src="http://plain.example/a.png" alt="insecure"><img src="/courses/1/files/2/preview" alt="relative">`,
    `&lt;script&gt;alert(1)&lt;/script&gt; 5 < 6 & 7 > 3`,
    `<base href="https://evil.example/"><a href="/courses/1">relative</a>`,
    `<a href=https://ok.example/a?b=1&c=2 onmouseover=alert(1)>unquoted</a>`,
    `<textarea></textarea><script>alert(1)</script>`, `<title></title><img src=x onerror=alert(1)>`, `<noscript><p title="</noscript><img src=x onerror=alert(1)>">`,
  ];
  for (const raw of [...nasty, nasty.join("")]) {
    const out = cleanHtml(raw, base);
    assert.doesNotMatch(out, /<\s*(script|style|iframe|object|embed|form|input|button|svg|math|link|meta|base|textarea|title|noscript)\b/i, raw);
    assert.doesNotMatch(out, /\son[a-z]+\s*=/i, `an event handler survived: ${raw}`);
    assert.doesNotMatch(out, /(javascript|vbscript|data)\s*:/i, `a script link survived: ${raw}`);
    assert.doesNotMatch(out, /\s(style|class|id|data-[a-z-]+)\s*=/i, raw);
    // every tag that came out is one we wrote: a name from the allowlist, attributes in double quotes
    for (const tag of out.match(/<[^>]*>/g) ?? []) assert.match(tag, /^<\/?(p|br|hr|h[1-6]|ul|ol|li|a|strong|b|em|i|u|s|del|sub|sup|blockquote|pre|code|table|thead|tbody|tfoot|tr|th|td|caption|img|span|div|dl|dt|dd|small|mark)(\s[a-z]+="[^"<>]*")*>$/, `${tag} in ${out}`);
  }
  const out = cleanHtml(`<p>Read <a href="/courses/7/files/9/download?verifier=abc&amp;wrap=1" title="Syllabus">the <b>syllabus</b></a>.</p><img src="https://cdn.example/a.png" alt="A">`, base);
  assert.equal(out, `<p>Read <a href="https://school.instructure.com/courses/7/files/9/download?verifier=abc&amp;wrap=1" target="_blank" rel="noopener noreferrer nofollow" title="Syllabus">the <b>syllabus</b></a>.</p><img src="https://cdn.example/a.png" alt="A" loading="lazy" referrerpolicy="no-referrer">`);
  assert.equal(cleanHtml("<div><b>unclosed <i>tags"), "<div><b>unclosed <i>tags</i></b></div>", "what's opened is closed");
  assert.equal(cleanHtml(`<p><a href="javascript:alert(1)">a <b>dead</b> link</a> and <a name="top">an anchor</a>, then <a href="https://ok.example/">a live one</a></p>`),
    `<p>a <b>dead</b> link and an anchor, then <a href="https://ok.example/" target="_blank" rel="noopener noreferrer nofollow">a live one</a></p>`, "a link with nowhere allowed to go is just its words");
  assert.equal(cleanHtml("5 < 6 & 7 > 3"), "5 &lt; 6 &amp; 7 &gt; 3");
  assert.equal(cleanHtml("<p>" + "<div>".repeat(5000) + "deep"), "<p>" + "<div>".repeat(199) + "deep" + "</div>".repeat(199) + "</p>", "a bomb of nesting is cut off");
  assert.equal(textToHtml("one\ntwo\n\n<b>three</b>"), "<p>one<br>two</p>\n<p>&lt;b&gt;three&lt;/b&gt;</p>");
  const doc = htmlDoc('A "title" <x>', [["Due", "Fri <b>"]], out);
  assert.match(doc, /Content-Security-Policy" content="default-src 'none'/);
  assert.match(doc, /<title>A &quot;title&quot; &lt;x&gt;<\/title>/);
  assert.match(doc, /<dd>Fri &lt;b&gt;<\/dd>/);
});

test("the Markdown copy, and the Canvas files an assignment links", () => {
  const base = "https://school.instructure.com";
  const html = `<h2>The lab</h2><p>Write up the <strong>enzyme</strong> lab &amp; hand it in.<br>Two pages.</p><ul><li>Hypothesis</li><li>Results <em>with units</em></li></ul><ol><li>First</li><li>Second</li></ol>
    <p>See <a href="/courses/101/files/501/download?verifier=v">the handout</a>.</p><blockquote>Be precise.</blockquote><pre>x = 1\ny = 2</pre><table><tr><th>Part</th><th>Points</th></tr><tr><td>Thesis</td><td>30</td></tr></table><script>alert(1)</script>`;
  assert.equal(toMarkdown(html, base), [
    "### The lab", "", "Write up the **enzyme** lab & hand it in.", "Two pages.", "", "- Hypothesis", "- Results *with units*", "", "1. First", "2. Second", "",
    "See [the handout](https://school.instructure.com/courses/101/files/501/download?verifier=v).", "", "> Be precise.", "", "```", "x = 1", "y = 2", "```", "", "| Part | Points |", "| Thesis | 30 |",
  ].join("\n"));
  assert.equal(toMarkdown(""), "");
  const links = fileLinks(`<a class="instructure_file_link" title="Lab 3 handout.pdf" href="${base}/courses/101/files/501/download?verifier=v&amp;wrap=1" data-api-endpoint="${base}/api/v1/courses/101/files/501">handout</a>
    <a href="/courses/101/files/502/download">data</a> <a href="/files/503/download">bare</a> <img src="/courses/101/files/504/preview" alt="figure">
    <a href="${base}/courses/101/files/501/download">again</a> <a href="https://evil.example/courses/101/files/666/download">elsewhere</a> <a href="https://school.instructure.com.evil.example/files/667">lookalike</a> <a href="/courses/101/pages/files/5">not a file</a>`, base);
  assert.deepEqual(links.map((l) => [l.courseId, l.fileId]), [["101", "501"], ["101", "502"], [null, "503"], ["101", "504"]], "only files on the Canvas address, each once");
  assert.equal(links[0].label, "Lab 3 handout.pdf");
});

// What Canvas → Calendar → Calendar Feed hands out (names and ids made up): folded lines, escaped commas, an assignment
// due at the end of a day as an all-day entry, timed ones in UTC, a calendar event with a place.
const FEED = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:icalendar-ruby", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
  "X-WR-CALNAME:Sam Student Calendar (Canvas)", "X-WR-CALDESC:Calendar events for the user\\, Sam Student",
  "BEGIN:VEVENT", "DTSTAMP:20260930T190000Z", "UID:event-assignment-1001", "DTSTART;VALUE=DATE;VALUE=DATE:20261001", "DTEND;VALUE=DATE;VALUE=DATE:20261001", "CLASS:PUBLIC",
  "DESCRIPTION:Write up the enzyme lab from Tuesday.\\n\\nUse the handout\\, and the data ta", " ble; two pages.", "SEQUENCE:0", "SUMMARY:Lab 3: Enzyme Activity [BIO 110]",
  "URL:https://school.instructure.com/calendar?include_contexts=course_101&mo", " nth=10&year=2026#assignment_1001",
  "X-ALT-DESC;FMTTYPE=text/html:<p>Write up the <strong>enzyme lab</strong>.</p>", "END:VEVENT",
  "BEGIN:VEVENT", "DTSTAMP:20260930T190000Z", "UID:event-assignment-1002", "DTSTART:20261003T000000Z", "DTEND:20261003T000000Z", "CLASS:PUBLIC", "SEQUENCE:0", "SUMMARY:Chapter 4 Quiz [BIO 110]",
  "URL:https://school.instructure.com/calendar?include_contexts=course_101&month=10&year=2026#assignment_1002", "END:VEVENT",
  "BEGIN:VEVENT", "DTSTAMP:20260930T190000Z", "UID:event-assignment-override-77", "DTSTART:20261008T065900Z", "DTEND:20261008T065900Z", "SUMMARY:Annotated Bibliography [ENGL 101]",
  "URL:https://school.instructure.com/calendar?include_contexts=course_102&month=10&year=2026#assignment_2004", "END:VEVENT",
  "BEGIN:VEVENT", "DTSTAMP:20260930T190000Z", "UID:event-calendar-event-7001", "DTSTART:20260930T210000Z", "DTEND:20260930T230000Z", "LOCATION:Science 204\\, east wing", "SUMMARY:BIO 110 lab section [BIO 110]",
  "BEGIN:VALARM", "ACTION:DISPLAY", "SUMMARY:not the event's summary", "TRIGGER:-PT15M", "END:VALARM",
  "URL:https://school.instructure.com/calendar?include_contexts=course_101&month=09&year=2026#calendar_event_7001", "END:VEVENT",
  "BEGIN:VEVENT", "UID:event-calendar-event-7002", "DTSTART;TZID=America/New_York:20261002T140000", "DTEND;TZID=America/New_York:20261002T143000", "SUMMARY:Advising appointment",
  "URL:https://school.instructure.com/calendar?include_contexts=user_4242&month=10&year=2026#calendar_event_7002", "END:VEVENT",
  "BEGIN:VEVENT", "UID:no-date-is-skipped", "SUMMARY:Broken", "END:VEVENT",
  "END:VCALENDAR", "",
].join("\r\n");

test("a Canvas calendar feed: classes, assignments with their due dates, and events", () => {
  const cal = parseIcs(FEED, LA);
  assert.equal(cal.name, "Sam Student Calendar (Canvas)");
  assert.equal(cal.events.length, 5, "the one with no date is skipped");
  const lab = cal.events[0];
  assert.equal(lab.description, "Write up the enzyme lab from Tuesday.\n\nUse the handout, and the data table; two pages.", "unfolded and unescaped");
  assert.equal(lab.url, "https://school.instructure.com/calendar?include_contexts=course_101&month=10&year=2026#assignment_1001");
  assert.deepEqual([lab.allDay, lab.date, lab.start], [true, "2026-10-01", null]);
  assert.equal(cal.events[3].summary, "BIO 110 lab section [BIO 110]", "an alarm inside an event isn't the event");
  assert.equal(cal.events[3].location, "Science 204, east wing");
  assert.equal(cal.events[4].start, "2026-10-02T18:00:00.000Z", "a time in a named zone");

  const feed = fromCanvasFeed(cal.events, LA);
  assert.deepEqual(feed.courses, [{ canvasId: "101", code: "BIO 110" }, { canvasId: "102", code: "ENGL 101" }]);
  assert.deepEqual(feed.assignments.map((a) => [a.canvasId, a.courseCanvasId, a.name, a.dueAt, a.allDay]), [
    ["1001", "101", "Lab 3: Enzyme Activity", "2026-10-02T06:59:00.000Z", true], // an all-day one is due at 11:59 PM on the owner's clock
    ["1002", "101", "Chapter 4 Quiz", "2026-10-03T00:00:00.000Z", false],
    ["2004", "102", "Annotated Bibliography", "2026-10-08T06:59:00.000Z", false], // an override's id isn't the assignment's: the link says which one
  ]);
  assert.deepEqual(feed.events.map((e) => [e.title, e.courseCanvasId, e.startAt, e.endAt, e.location]), [
    ["BIO 110 lab section", "101", "2026-09-30T21:00:00.000Z", "2026-09-30T23:00:00.000Z", "Science 204, east wing"],
    ["Advising appointment", null, "2026-10-02T18:00:00.000Z", "2026-10-02T18:30:00.000Z", ""],
  ]);
  assert.deepEqual(parseIcs("", LA), { name: "", events: [] });
  assert.deepEqual(parseIcs("BEGIN:VEVENT\nUID:x\nDTSTART:garbage\nEND:VEVENT", LA).events, []);
});

test("which addresses School talks to: https, the Canvas address, Canvas's own file storage, nothing on this network", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-school-unit-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4998, auth: { token: "" }, library: { root: join(dir, "library") }, school: { fileHosts: ["files.school.example", "*.cdn.school.example", "not a host!"] } }));
  Object.assign(process.env, { BWOS_CONFIG: join(dir, "config.json"), BWOS_DATA: join(dir, "data"), NODE_ENV: "test" });
  delete process.env.BWOS_SCHOOL_FAKE;
  const C = await import("../server/school-canvas.ts"); // after the env above: config.ts reads it on import
  assert.equal(C.canvasOrigin("myschool.instructure.com"), "https://myschool.instructure.com");
  assert.equal(C.canvasOrigin(" https://canvas.school.edu/login/canvas?x=1 "), "https://canvas.school.edu");
  for (const bad of ["", "http://myschool.instructure.com", "https://user:pw@myschool.instructure.com", "https://localhost", "https://127.0.0.1", "http://127.0.0.1:4142", "https://192.168.50.13", "https://10.0.0.5:8443",
    "https://nas.local", "https://canvas.lan", "https://[::1]", "https://intranet", "ftp://myschool.instructure.com", "https://"]) assert.throws(() => C.canvasOrigin(bad), C.CanvasError, bad);
  await assert.rejects(C.assertPublic("https://no-such-host.invalid"), /Couldn't find/);

  const origin = "https://myschool.instructure.com", ok = (u: string) => C.fileHostOk(new URL(u), origin);
  for (const u of ["https://myschool.instructure.com/files/1/download", "https://inst-fs-iad-prod.inscloudgate.net/files/abc/x.pdf?token=t", "https://cluster1.instructure.com/x", "https://files.school.example/a", "https://a.cdn.school.example/a"]) assert.ok(ok(u), u);
  for (const u of ["http://inst-fs-iad-prod.inscloudgate.net/files/abc", "https://evil.example/files/1", "https://inscloudgate.net.evil.example/x", "https://instructure.com.evil.example/x", "https://evilinstructure.com/x", "https://bucket.s3.amazonaws.com/x",
    "https://127.0.0.1/x", "http://127.0.0.1:4143/fs/1", "https://192.168.50.13/x", "https://inst-fs.inscloudgate.net:8443/x", "https://u:p@files.school.example/a", "https://cdn.school.example/a"]) assert.ok(!ok(u), u);

  const feed = (u: string, canvas: string | null = origin) => C.feedAddress(u, canvas).href;
  assert.equal(feed("https://myschool.instructure.com/feeds/calendars/user_AbC123.ics"), "https://myschool.instructure.com/feeds/calendars/user_AbC123.ics");
  assert.equal(feed("webcal://other.instructure.com/feeds/calendars/user_AbC123.ics", null), "https://other.instructure.com/feeds/calendars/user_AbC123.ics", "any Canvas cloud address, as https");
  assert.equal(feed("https://canvas.school.edu/feeds/calendars/user_x.ics", "https://canvas.school.edu"), "https://canvas.school.edu/feeds/calendars/user_x.ics", "a school's own Canvas address");
  for (const [u, canvas] of [["http://myschool.instructure.com/feeds/calendars/user_x.ics", origin], ["https://evil.example/feeds/calendars/user_x.ics", origin], ["https://canvas.school.edu/feeds/calendars/user_x.ics", null],
    ["https://myschool.instructure.com/feeds/calendars/user_x", origin], ["https://myschool.instructure.com.evil.example/feeds/calendars/user_x.ics", origin], ["https://192.168.50.13/x.ics", origin], ["not a link", origin]] as [string, string | null][])
    assert.throws(() => C.feedAddress(u, canvas), C.CanvasError, u);
  assert.equal(C.canvasSays('{"errors":[{"message":"Invalid access token."}]}'), "Invalid access token.");
  assert.equal(C.canvasSays('{"status":"unauthorized","errors":[{"message":"user not authorized to perform that action"}]}'), "user not authorized to perform that action");
  assert.equal(C.canvasSays("<html><body>502 Bad Gateway</body></html>"), "", "never a page of HTML");
});
