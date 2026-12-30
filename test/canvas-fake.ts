// A FAKE Canvas on loopback: the REST API School uses, its file storage on a second port (as Canvas's own inst-fs is a
// second host), and a third "somewhere else" server that must never be contacted. Every request any of them gets is
// recorded (which server, the path, whether the access token came along), so a test can say "the token only ever went to
// Canvas" and "nothing went anywhere else". Nothing here reaches a real Canvas.
// Also runs by itself for a sandbox:  node test/canvas-fake.ts 4142   (the file storage takes the next port, 4143)
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { partsIn, zoned } from "../src/lib/when.ts";

export const FAKE_TOKEN = "fake~canvas-token-" + "T".repeat(40);
const TZ = "America/Los_Angeles";
type Row = Record<string, any>;
export type Hit = { server: "canvas" | "files" | "elsewhere"; method: string; path: string; auth: boolean };

const listen = (s: Server, port = 0) => new Promise<number>((res) => s.listen(port, "127.0.0.1", () => res((s.address() as any).port)));
const read = async (req: IncomingMessage) => { const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer); return Buffer.concat(chunks); };
const z2 = (n: number) => String(n).padStart(2, "0");

/** multipart/form-data → its fields, in order, and the file (enough of a parser for a test). */
function multipart(body: Buffer, type: string) {
  const boundary = Buffer.from(`--${type.match(/boundary=(?:"([^"]+)"|([^;]+))/)?.slice(1).find(Boolean) ?? ""}`);
  const fields: [string, string][] = [];
  let file: { field: string; name: string; type: string; body: Buffer; last: boolean } | null = null;
  let at = body.indexOf(boundary);
  while (at >= 0) {
    const next = body.indexOf(boundary, at + boundary.length);
    if (next < 0) break;
    const part = body.subarray(at + boundary.length + 2, next - 2), cut = part.indexOf("\r\n\r\n");
    const head = part.subarray(0, cut).toString("utf8"), data = part.subarray(cut + 4);
    const name = head.match(/name="([^"]*)"/)?.[1] ?? "", fname = head.match(/filename="([^"]*)"/)?.[1];
    if (fname !== undefined) file = { field: name, name: fname, type: head.match(/content-type:\s*([^\r\n]+)/i)?.[1] ?? "", body: Buffer.from(data), last: true };
    else { fields.push([name, data.toString("utf8")]); if (file) file.last = false; }
    at = next;
  }
  return { fields, file };
}

/** The sample term: four weeks in, three classes, a dozen assignments around "now". */
export function seed(base: string, now = new Date()) {
  const p = partsIn(now, TZ), back = (p.wd + 6) % 7; // this week's Monday, on the Los Angeles calendar
  const at = (day: number, h: number, mi: number) => zoned(p.y, p.m, p.d - back + day, h, mi, TZ).toISOString();
  const file = (id: number, course: number, name: string, size: number, folder: number, fill = "x") => ({ id, course_id: course, folder_id: folder, display_name: name, filename: name.replace(/ /g, "+"), size, "content-type": "application/octet-stream", updated_at: at(-10, 9, 0), body: Buffer.alloc(size > 1_000_000 ? 0 : size, fill) });
  const sub = (o: Row = {}) => ({ workflow_state: "unsubmitted", submitted_at: null, attempt: null, score: null, grade: null, graded_at: null, late: false, missing: false, excused: false, ...o });
  const a = (id: number, course: number, name: string, due: string | null, types: string[], o: Row = {}) => ({
    id, course_id: course, name, description: "", due_at: due, unlock_at: null, lock_at: null, points_possible: 10, submission_types: types, allowed_extensions: [], allowed_attempts: -1,
    html_url: `${base}/courses/${course}/assignments/${id}`, published: true, locked_for_user: false, submission: sub(), ...o,
  });
  const term = { id: 7, name: "Fall 2026", start_at: at(-28, 0, 0), end_at: at(80, 0, 0) };
  return {
    user: { id: 4242, name: "Sam Student", short_name: "Sam" },
    colors: { course_101: "#3fa37a", course_102: "#c97fb0" } as Record<string, string>,
    courses: [
      { id: 101, name: "Introduction to Biology", course_code: "BIO 110", start_at: null, end_at: null, term, workflow_state: "available", enrollments: [{ type: "student", computed_current_score: 91.5, computed_current_grade: "A-" }] },
      { id: 102, name: "ENGL 101: College Composition", course_code: "ENGL 101", start_at: null, end_at: null, term, workflow_state: "available", enrollments: [{ type: "student", computed_current_score: 88, computed_current_grade: "B+" }] },
      { id: 103, name: "Calculus II", course_code: "MATH 221", start_at: at(-28, 0, 0), end_at: null, term: { id: 1, name: "Default Term", start_at: null, end_at: null }, workflow_state: "available", enrollments: [{ type: "student" }] },
      { id: 104, access_restricted_by_date: true },
    ] as Row[],
    assignments: {
      101: [
        a(1001, 101, "Lab 3: Enzyme Activity", at(3, 23, 59), ["online_upload"], {
          points_possible: 20, allowed_extensions: ["pdf", "docx"],
          description: `<p>Write up the <strong>enzyme lab</strong> from Tuesday.</p><script>alert("never")</script><p onclick="alert(1)">Use the <a class="instructure_file_link" title="Lab 3 handout.pdf" href="${base}/courses/101/files/501/download?verifier=v501&amp;wrap=1" data-api-endpoint="${base}/api/v1/courses/101/files/501" data-api-returntype="File">Lab 3 handout.pdf</a> and the <a href="/courses/101/files/502/download?verifier=v502">data table</a>.</p><ul><li>Hypothesis</li><li>Method &amp; results</li></ul><p><a href="javascript:alert(2)">bad link</a> <img src="https://cdn.example/figure.png" alt="Figure 1" onerror="alert(3)"></p><iframe src="https://evil.example/x"></iframe>`,
          rubric: [{ id: "r1", description: "Hypothesis", long_description: "States a testable hypothesis.", points: 5, ratings: [{ description: "Clear and testable", points: 5 }, { description: "Missing", points: 0 }] }, { id: "r2", description: "Analysis", points: 15, ratings: [{ description: "Thorough", points: 15 }, { description: "Partial", points: 8 }] }],
        }),
        a(1002, 101, "Chapter 4 Quiz", at(4, 17, 0), ["online_quiz"], { points_possible: 15 }),
        a(1003, 101, "Lab 2: Microscopy", at(-4, 23, 59), ["online_upload"], { points_possible: 20, submission: sub({ workflow_state: "graded", submitted_at: at(-5, 20, 0), attempt: 1, score: 18, grade: "18", graded_at: at(-2, 9, 0) }) }),
        a(1004, 101, "Field Journal", null, ["online_text_entry", "online_upload"], { points_possible: 30, description: "<p>Keep a weekly journal of your observations.</p>" }),
      ],
      102: [
        a(2001, 102, "Essay 1: Rhetorical Analysis", at(6, 23, 59), ["online_upload"], {
          points_possible: 100, allowed_extensions: ["docx", "pdf"], allowed_attempts: 2,
          description: `<h3>The assignment</h3><p>Analyse one advertisement. 1,200 words.</p><p>Start from <a href="${base}/courses/102/files/503/download?verifier=v503">the prompt</a>. The <a href="${base}/courses/102/files/504/download">lecture recording</a> is optional.</p><table><tr><th>Part</th><th>Points</th></tr><tr><td>Thesis</td><td>30</td></tr></table>`,
        }),
        a(2002, 102, "Discussion: Ethos in Ads", at(2, 23, 59), ["discussion_topic"], { points_possible: 10 }),
        a(2003, 102, "Reading Response 3", at(1, 9, 0), ["online_text_entry"], { points_possible: 10, submission: sub({ missing: true }), description: "<p>Respond to the week's reading in 300 words.</p>" }),
        a(2004, 102, "Annotated Bibliography", at(9, 23, 59), ["online_url", "online_upload"], { points_possible: 40 }),
      ],
      103: [
        a(3001, 103, "Problem Set 5", at(3, 10, 0), ["on_paper"], { points_possible: 25 }),
        a(3002, 103, "Problem Set 4", at(-5, 10, 0), ["online_upload"], { points_possible: 25, submission: sub({ workflow_state: "submitted", submitted_at: at(-5, 8, 30), attempt: 1 }) }),
        a(3003, 103, "Midterm 1 Corrections", at(7, 8, 0), ["online_upload"], { points_possible: 12 }),
        a(3004, 103, "Problem Set 5", at(4, 10, 0), ["online_upload"], { points_possible: 5, description: "<p>The bonus problems (same name as the set on purpose).</p>" }),
        a(3005, 103, 'Quiz 1/2 Review: "limits" <draft>?', at(5, 12, 0), ["none"], { points_possible: 0 }),
        a(3006, 103, "Unpublished draft", at(5, 12, 0), ["online_upload"], { published: false }),
      ],
    } as Record<number, Row[]>,
    files: {
      501: file(501, 101, "Lab 3 handout.pdf", 12_345, 9101, "h"), 502: file(502, 101, "Data table.xlsx", 3_210, 9101, "d"),
      503: file(503, 102, "Essay 1 prompt.docx", 8_000, 9201, "p"), 504: file(504, 102, "Lecture recording.mp4", 80 * 1024 * 1024, 9201),
      601: file(601, 101, "Syllabus.pdf", 20_000, 9100, "s"), 602: file(602, 101, "Week 1 slides.pdf", 40_000, 9102, "w"),
    } as Record<number, Row>,
    folders: {
      101: [{ id: 9100, name: "course files", full_name: "course files", parent_folder_id: null }, { id: 9101, name: "Labs", full_name: "course files/Labs", parent_folder_id: 9100 }, { id: 9102, name: "Slides: Unit 1", full_name: "course files/Slides: Unit 1", parent_folder_id: 9100 }],
      102: [{ id: 9200, name: "course files", full_name: "course files", parent_folder_id: null }, { id: 9201, name: "Essays", full_name: "course files/Essays", parent_folder_id: 9200 }],
    } as Record<number, Row[]>,
    events: [
      { id: 7001, title: "BIO 110 lab section", start_at: at(2, 14, 0), end_at: at(2, 16, 0), all_day: false, location_name: "Science 204", context_code: "course_101", html_url: `${base}/calendar?event_id=7001`, workflow_state: "active" },
      { id: 7002, title: "Advising appointment", start_at: at(4, 11, 0), end_at: at(4, 11, 30), all_day: false, location_name: "", context_code: "user_4242", html_url: `${base}/calendar?event_id=7002`, workflow_state: "active" },
    ] as Row[],
    planner: [
      { plannable_type: "planner_note", plannable_id: 8001, plannable_date: at(4, 9, 0), course_id: null, plannable: { id: 8001, title: "Buy a lab notebook" }, html_url: "/api/v1/planner_notes/8001" },
      { plannable_type: "quiz", plannable_id: 8002, plannable_date: at(3, 12, 0), course_id: 103, plannable: { id: 8002, title: "Practice quiz: series" }, html_url: "/courses/103/quizzes/8002" },
      { plannable_type: "assignment", plannable_id: 1001, plannable_date: at(3, 23, 59), course_id: 101, plannable: { id: 1001, title: "Lab 3: Enzyme Activity" }, html_url: "/courses/101/assignments/1001" },
    ] as Row[],
  };
}

const fold = (line: string) => { const out: string[] = []; let s = line; while (Buffer.byteLength(s) > 75) { let n = 75; while (Buffer.byteLength(s.slice(0, n)) > 75) n--; out.push(s.slice(0, n)); s = " " + s.slice(n); } out.push(s); return out.join("\r\n"); };
const icsText = (v: string) => v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
const icsUtc = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
/** The calendar feed Canvas would write for that data: a due date at 11:59 PM is an all-day entry, the rest are timed. */
export function feedOf(data: ReturnType<typeof seed>, base: string) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:icalendar-ruby", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${data.user.name} Calendar (Canvas)`, `X-WR-CALDESC:Calendar events for the user\\, ${data.user.name}`];
  const month = (iso: string) => `month=${iso.slice(5, 7)}&year=${iso.slice(0, 4)}`;
  for (const c of data.courses) for (const a of data.assignments[c.id] ?? []) {
    if (!a.due_at || a.published === false) continue;
    const p = partsIn(new Date(a.due_at), TZ), end = p.h === 23 && p.mi === 59, day = `${p.y}${z2(p.m)}${z2(p.d)}`;
    lines.push("BEGIN:VEVENT", `DTSTAMP:${icsUtc(new Date().toISOString())}`, `UID:event-assignment-${a.id}`,
      ...(end ? [`DTSTART;VALUE=DATE;VALUE=DATE:${day}`, `DTEND;VALUE=DATE;VALUE=DATE:${day}`] : [`DTSTART:${icsUtc(a.due_at)}`, `DTEND:${icsUtc(a.due_at)}`]),
      "CLASS:PUBLIC", `DESCRIPTION:${icsText(String(a.description ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())}`, "SEQUENCE:0",
      `SUMMARY:${icsText(`${a.name} [${c.course_code}]`)}`, `URL:${base}/calendar?include_contexts=course_${c.id}&${month(a.due_at)}#assignment_${a.id}`, "END:VEVENT");
  }
  for (const e of data.events) lines.push("BEGIN:VEVENT", `DTSTAMP:${icsUtc(new Date().toISOString())}`, `UID:event-calendar-event-${e.id}`, `DTSTART:${icsUtc(e.start_at)}`, `DTEND:${icsUtc(e.end_at)}`, "CLASS:PUBLIC",
    ...(e.location_name ? [`LOCATION:${icsText(e.location_name)}`] : []), "SEQUENCE:0", `SUMMARY:${icsText(e.title + (e.context_code.startsWith("course_") ? ` [${data.courses.find((c) => `course_${c.id}` === e.context_code)?.course_code}]` : ""))}`,
    `URL:${base}/calendar?include_contexts=${e.context_code}&${month(e.start_at)}#calendar_event_${e.id}`, "END:VEVENT");
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

export async function fakeCanvas(opts: { port?: number; now?: Date; pageSize?: number } = {}) {
  const hits: Hit[] = [];
  const st = {
    token: FAKE_TOKEN, pageSize: opts.pageSize ?? 2, rateLimit: 0, data: null as unknown as ReturnType<typeof seed>,
    // traps: send School somewhere it must refuse to go
    nextElsewhere: false, downloadElsewhere: false, uploadElsewhere: false, confirmElsewhere: false, apiRedirectElsewhere: false, feedRedirect: false,
    refuseSubmit: null as { status: number; body: unknown } | null,
    uploads: [] as { id: number; name: string; size: number; type: string; fields: [string, string][]; fileLast: boolean; body: Buffer }[],
    submissions: [] as Row[], feedKey: "user_FeedKey0123456789abcdef", nextFile: 9000,
  };
  const out = (res: ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) => { const b = typeof body === "string" ? body : JSON.stringify(body); res.writeHead(code, { "content-type": typeof body === "string" ? "text/plain" : "application/json", ...headers }); res.end(b); };

  const elsewhere = createServer((req, res) => { hits.push({ server: "elsewhere", method: req.method ?? "", path: req.url ?? "", auth: !!req.headers.authorization }); out(res, 200, []); });
  const evil = `http://127.0.0.1:${await listen(elsewhere)}`;
  let base = "", store = "";

  const files = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", store);
    hits.push({ server: "files", method: req.method ?? "", path: u.pathname, auth: !!req.headers.authorization });
    const m = u.pathname.match(/^\/fs\/(\d+)$/);
    if (req.method === "GET" && m) {
      const f = st.data.files[Number(m[1])];
      if (!f) return out(res, 404, "not found");
      // `actual`: a file that's bigger than Canvas said it was, sent with no length up front
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${f.display_name}"; filename*=UTF-8''${encodeURIComponent(f.display_name)}`, ...(f.actual ? {} : { "content-length": f.size }) });
      if (!f.actual && f.body.length === f.size) return res.end(f.body);
      let left = f.actual ?? f.size; // a big one: streamed as zeros
      const chunk = Buffer.alloc(1024 * 1024);
      const pump = () => { while (left > 0) { const n = Math.min(left, chunk.length); left -= n; if (!res.write(n === chunk.length ? chunk : chunk.subarray(0, n))) return res.once("drain", pump); } res.end(); };
      res.on("error", () => {}); req.on("close", () => { left = 0; });
      return pump();
    }
    if (req.method === "POST" && /^\/upload\/\d+$/.test(u.pathname)) {
      const { fields, file } = multipart(await read(req), String(req.headers["content-type"] ?? ""));
      if (!file) return out(res, 400, { message: "no file" });
      const id = ++st.nextFile;
      st.uploads.push({ id, name: file.name, size: file.body.length, type: file.type, fields, fileLast: file.last, body: file.body });
      const loc = `${st.confirmElsewhere ? evil : base}/api/v1/files/${id}/create_success?uuid=u${id}`;
      res.writeHead(id % 2 ? 201 : 303, { location: loc, "content-type": "application/json" });
      return res.end("{}");
    }
    out(res, 404, "not found");
  });

  const canvas = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", base), path = u.pathname, method = req.method ?? "GET";
    const authed = req.headers.authorization === `Bearer ${st.token}`;
    hits.push({ server: "canvas", method, path, auth: !!req.headers.authorization });
    const d = st.data;
    const page = (list: unknown[]) => {
      const n = Math.max(1, Number(u.searchParams.get("page")) || 1), per = st.pageSize, slice = list.slice((n - 1) * per, n * per);
      const link = (p: number, rel: string, origin = base) => { const x = new URL(u.pathname + u.search, origin); x.searchParams.set("page", String(p)); return `<${x.href}>; rel="${rel}"`; };
      const links = [link(n, "current"), link(1, "first")];
      if (n * per < list.length) links.push(link(n + 1, "next", st.nextElsewhere ? evil : base));
      out(res, 200, slice, { link: links.join(",") });
    };
    if (method === "GET" && path === `/feeds/calendars/${st.feedKey}.ics`) {
      if (st.feedRedirect) { res.writeHead(302, { location: `${evil}/feeds/calendars/x.ics` }); return res.end(); }
      return out(res, 200, feedOf(d, base), { "content-type": "text/calendar; charset=utf-8" });
    }
    let m = path.match(/^\/files\/(\d+)\/download$/) ?? path.match(/^\/courses\/\d+\/files\/(\d+)\/download$/);
    if (method === "GET" && m) { res.writeHead(302, { location: `${st.downloadElsewhere ? evil : store}/fs/${m[1]}?token=short-lived` }); return res.end(); }
    if (!path.startsWith("/api/v1/")) return out(res, 404, "<html>not the API</html>", { "content-type": "text/html" });
    if (!authed) return out(res, 401, { errors: [{ message: "Invalid access token." }] }, { "www-authenticate": 'Bearer realm="canvas-lms"' });
    if (st.rateLimit > 0) { st.rateLimit--; return out(res, 403, "403 Forbidden (Rate Limit Exceeded)\n", { "x-rate-limit-remaining": "0" }); }
    if (st.apiRedirectElsewhere && path === "/api/v1/users/self") { res.writeHead(302, { location: `${evil}/api/v1/users/self` }); return res.end(); }
    if (method === "GET" && path === "/api/v1/users/self") return out(res, 200, d.user);
    if (method === "GET" && path === "/api/v1/users/self/colors") return out(res, 200, { custom_colors: d.colors });
    if (method === "GET" && path === "/api/v1/courses") return page(d.courses);
    if (method === "GET" && path === "/api/v1/calendar_events") { const want = u.searchParams.getAll("context_codes[]"); return page(d.events.filter((e) => want.includes(e.context_code))); }
    if (method === "GET" && path === "/api/v1/planner/items") return page(d.planner);
    m = path.match(/^\/api\/v1\/files\/(\d+)\/create_success$/);
    if (method === "GET" && m) { const up = st.uploads.find((x) => x.id === Number(m![1])); return up ? out(res, 200, { id: up.id, display_name: up.name, filename: up.name, size: up.size, "content-type": up.type }) : out(res, 404, { errors: [{ message: "The specified resource does not exist." }] }); }
    m = path.match(/^\/api\/v1\/courses\/(\d+)\/(assignments|files|folders)(?:\/(\d+))?(?:\/(submissions)(\/self\/files)?)?$/);
    if (!m) return out(res, 404, { errors: [{ message: "The specified resource does not exist." }] });
    const cid = Number(m[1]), list = d.assignments[cid];
    if (!d.courses.some((c) => c.id === cid && !c.access_restricted_by_date)) return out(res, 403, { status: "unauthorized", errors: [{ message: "user not authorized to perform that action" }] });
    if (m[2] === "folders" && method === "GET") return d.folders[cid] ? page(d.folders[cid]) : out(res, 403, { status: "unauthorized", errors: [{ message: "user not authorized to perform that action" }] });
    const meta = (f: Row) => ({ id: f.id, folder_id: f.folder_id, display_name: f.display_name, filename: f.filename, size: f.size, "content-type": f["content-type"], updated_at: f.updated_at, locked_for_user: false, url: `${base}/files/${f.id}/download?download_frd=1&verifier=v${f.id}` });
    if (m[2] === "files" && method === "GET") {
      const closed = { status: "unauthorized", errors: [{ message: "user not authorized to perform that action" }] };
      if (!m[3]) return d.folders[cid] ? page(Object.values(d.files).filter((f) => f.course_id === cid).map(meta)) : out(res, 403, closed); // Files is closed to students in this class
      const f = d.files[Number(m[3])];
      if (f?.secret) return out(res, 403, closed); // a file Canvas won't describe, though its link (with a verifier) still opens
      return f && f.course_id === cid ? out(res, 200, meta(f)) : out(res, 404, { errors: [{ message: "The specified resource does not exist." }] });
    }
    if (m[2] !== "assignments") return out(res, 404, { errors: [{ message: "The specified resource does not exist." }] });
    const visible = list.filter((a) => a.published !== false);
    if (!m[3] && method === "GET") return page(visible);
    const a = visible.find((x) => x.id === Number(m![3]));
    if (!a) return out(res, 404, { errors: [{ message: "The specified resource does not exist." }] });
    if (!m[4] && method === "GET") return out(res, 200, a);
    if (m[4] && m[5] && method === "POST") { // step 1 of an upload: where to send the bytes
      const form = new URLSearchParams((await read(req)).toString("utf8")), n = st.uploads.length + 1;
      return out(res, 200, { upload_url: `${st.uploadElsewhere ? evil : store}/upload/${n}`, upload_params: { filename: form.get("name"), content_type: form.get("content_type") }, file_param: "file", progress: null });
    }
    if (m[4] && !m[5] && method === "POST") {
      const form = new URLSearchParams((await read(req)).toString("utf8")), type = form.get("submission[submission_type]") ?? "";
      if (st.refuseSubmit) return out(res, st.refuseSubmit.status, st.refuseSubmit.body);
      if (!a.submission_types.includes(type)) return out(res, 400, { status: "bad_request", message: "Invalid submission[submission_type] given" });
      const ids = form.getAll("submission[file_ids][]").map(Number), ups = ids.map((id) => st.uploads.find((x) => x.id === id));
      if (type === "online_upload" && (!ids.length || ups.some((x) => !x))) return out(res, 400, { errors: [{ message: "No valid file ids given" }] });
      const attempt = (a.submission.attempt ?? 0) + 1, late = !!a.due_at && Date.parse(a.due_at) < Date.now();
      a.submission = { ...a.submission, workflow_state: "submitted", submitted_at: new Date().toISOString(), attempt, late, submission_type: type };
      const made = { id: 550000 + st.submissions.length + 1, assignment_id: a.id, user_id: d.user.id, submission_type: type, body: form.get("submission[body]"), url: form.get("submission[url]"),
        attachments: ups.map((x) => ({ id: x!.id, display_name: x!.name, size: x!.size })), ...a.submission, preview_url: `${base}/courses/${cid}/assignments/${a.id}/submissions/${d.user.id}?preview=1&version=${attempt}` };
      st.submissions.push(made);
      return out(res, 201, made);
    }
    out(res, 404, { errors: [{ message: "The specified resource does not exist." }] });
  });

  base = `http://127.0.0.1:${await listen(canvas, opts.port)}`;
  store = `http://127.0.0.1:${await listen(files, opts.port ? opts.port + 1 : 0)}`;
  st.data = seed(base, opts.now);
  return {
    base, store, evil, state: st, hits,
    fileHost: new URL(store).host, feedUrl: () => `${base}/feeds/calendars/${st.feedKey}.ics`,
    reset: () => { hits.length = 0; },
    close: () => Promise.all([canvas, files, elsewhere].map((s) => new Promise<void>((r) => { s.closeAllConnections?.(); s.close(() => r()); }))),
  };
}
export type FakeCanvas = Awaited<ReturnType<typeof fakeCanvas>>;

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!) && process.argv[1].endsWith("canvas-fake.ts")) {
  const port = Number(process.argv[2]) || 4142;
  const f = await fakeCanvas({ port });
  console.log(`FAKE Canvas on ${f.base} (file storage ${f.store})\n  access token:  ${FAKE_TOKEN}\n  calendar feed: ${f.feedUrl()}\n  config:        "school": { "fileHosts": ["${f.fileHost}"] }   env: BWOS_SCHOOL_FAKE=1`);
}
