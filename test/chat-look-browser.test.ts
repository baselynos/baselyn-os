// Visual polish and layout check for Crew chat replies (desktop 1280, ultrawide 2560, upright iPad 1024 touch,
// phone 390 mobile+touch). Scripts a realistic hardware-store weekly review conversation covering prose, headings,
// lists, inline code, links, block quotes, a 4x5 table, a 15-line fenced code block, a draft card, a live HTML page,
// quiet/picked choices, and active choices; and the steps of a reply (src/views/chat-steps.tsx): folded to its line with
// the agent's two notes showing, opened with the steps in place between them, a run of seven as one line that opens, a
// step opened to what went in and came back, a step that didn't work, a reply still being written, and the owner's own
// message with a picture and a file as tiles instead of their paths.
// `npm test` runs it when Chrome is there and skips it when it isn't. BWOS_SHOTS=<folder> saves PNGs + metrics.json.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import sharp from "sharp";
import { bytes } from "../src/lib/format.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { noteText } from "../server/chat-blocks.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

let dist = "", chrome: Browser | null = null, hermes: Server, box: Box, srv: ChildProcess, lib = "";
const history: Record<string, any[]> = {};
const t0 = Date.now() / 1000 - 3600;
const call = (id: string, name: string, args: unknown) => ({ id, function: { name, arguments: JSON.stringify(args) } });

// A realistic agent-generated HTML summary page with no explicit body background (shows how an unstyled page sits in dark chat)
const REPORT_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;padding:18px 20px;font:14px/1.45 system-ui,-apple-system,sans-serif;color:#1b1f24}
h2{margin:0 0 4px;font-size:16px}
.sub{margin:0 0 14px;font-size:12px;color:#57606a}
.row{display:grid;grid-template-columns:110px 1fr 72px;align-items:center;gap:10px;margin:8px 0;font-size:13px}
.track{height:12px;background:#eaeef2;border-radius:2px;overflow:hidden}
.fill{height:100%;background:#d99200}
.val{text-align:right;font-variant-numeric:tabular-nums;font-weight:600}
.foot{margin-top:12px;padding-top:10px;border-top:1px solid #d8dee4;display:flex;justify-content:space-between;font-size:12px;color:#57606a}
</style></head><body>
<h2>Oakridge Hardware — Week 48 Revenue by Department</h2>
<p class="sub">Nov 23 – Nov 29 · Total $41,860 (+6.4% vs prior week)</p>
<div class="row"><span>Lumber</span><div class="track"><div class="fill" style="width:100%"></div></div><span class="val">$14,220</span></div>
<div class="row"><span>Paint &amp; Stain</span><div class="track"><div class="fill" style="width:68%"></div></div><span class="val">$9,680</span></div>
<div class="row"><span>Fasteners</span><div class="track"><div class="fill" style="width:52%"></div></div><span class="val">$7,410</span></div>
<div class="row"><span>Electrical</span><div class="track"><div class="fill" style="width:41%"></div></div><span class="val">$5,890</span></div>
<div class="row"><span>Hand Tools</span><div class="track"><div class="fill" style="width:33%"></div></div><span class="val">$4,660</span></div>
<div class="foot"><span>Gross margin: 38.2%</span><span>Returns: 1.4% (down 0.5 pts)</span></div>
</body></html>`;

function buildConversation(pagePath: string, files: { pic: string; sheet: string; typed: string; quote: string }) {
  const size = (p: string) => bytes(statSync(p).size); // as the composer prints it (src/views/comms.tsx withFiles)
  const longReply = [
    "Oakridge Hardware finished Week 48 at **$41,860 in gross sales** (+6.4% week over week) with a blended margin of **38.2%**, driven by cedar deck stock and interior paint gallons.",
    "",
    "## Department Breakdown",
    "",
    "Lumber carried a third of total revenue, though cedar board cost crept up by `$0.18/ft` on Tuesday's invoice. Paint & Stain beat forecast after Sam moved the primer end-cap beside the counter; full receipts are logged in the [weekly ledger](https://example.com/oakridge/week-48).",
    "",
    "Key signals worth watching before Monday's truck arrives:",
    "",
    "- **Cedar 2x6 boards** moved 19% faster than the four-week average, leaving `42` sticks on the rack.",
    "- **Exterior deck screws** hit the reorder floor on Friday afternoon (`SKU-4418` and `SKU-4422`).",
    "- **Copper Romex rolls** held margin at 41.0% after trimming contractor walk-in discounts.",
    "",
    "> \"If cedar holds this pace through the first week of December, order a half-bunk early so we don't pay the short-load freight fee on Wednesday.\"",
    "",
    "| Department | Sales | Margin | vs Last Week |",
    "| :--- | ---: | ---: | ---: |",
    "| Lumber | $14,220 | 31.4% | +9.2% |",
    "| Paint & Stain | $9,680 | 44.8% | +11.5% |",
    "| Fasteners | $7,410 | 46.1% | +3.8% |",
    "| Electrical | $5,890 | 39.0% | -1.4% |",
    "| Hand Tools | $4,660 | 34.5% | +4.1% |",
    "",
    "### Action Items for Monday",
    "",
    "Here is the order I would work through before the 8:00 AM supplier cutoff so the floor stays stocked without tying up extra cash:",
    "",
    "1. Confirm the **half-bunk cedar add-on** with Valley Mill before `07:30` to lock the base freight rate.",
    "2. Reprice the three galvanized fastener bins using the `marginCheck()` helper below so small-box sales stay above 44%.",
    "3. Have Sam audit the electrical returns shelf and tag damaged boxes for vendor credit.",
    "",
    "```ts",
    "type DeptRow = { name: string; sales: number; cost: number; targetMargin: number };",
    "",
    "export function checkDepartmentMargins(rows: DeptRow[]) {",
    "  return rows.map((row) => {",
    "    const profit = row.sales - row.cost;",
    "    const marginPct = row.sales > 0 ? (profit / row.sales) * 100 : 0;",
    "    const gapPts = Number((marginPct - row.targetMargin).toFixed(1));",
    "    const status = gapPts < -1.5 ? \"REPRICE\" : gapPts < 0 ? \"WATCH\" : \"ON_TARGET\";",
    "    return {",
    "      department: row.name,",
    "      marginPct: Number(marginPct.toFixed(1)),",
    "      gapPts,",
    "      status,",
    "    };",
    "  });",
    "}",
    "```",
  ].join("\n");

  const draftReply = [
    "Here is a short note ready for Sam before Monday morning:",
    "",
    "```draft Note to Sam — Week 48",
    "Hi Sam,",
    "",
    "Strong week on the Paint & Stain end-cap (+11.5%). Before Monday's 8:00 AM truck cutoff, can you:",
    "1. Count the remaining 2x6 cedar boards in Bay 2",
    "2. Pull the two damaged Romex rolls for vendor credit",
    "",
    "We'll hold off on changing cedar pricing until we see Tuesday's mill sheet.",
    "```",
    "",
    "Want me to adjust anything in the note before you send it?",
  ].join("\n");

  const pageReply = [
    "Here is the Week 48 revenue chart alongside the margin decision we talked through earlier:",
    "",
    `MEDIA:${pagePath}`,
    "",
    "How do you want to handle cedar pricing on Tuesday's sheet?",
    "",
    "CHOICE: Keep cedar margin flat",
    "CHOICE: Raise cedar by 4%",
  ].join("\n");

  const choicesReply = [
    "Got it — I'll bump cedar 2x6 and 2x4 boards by 4% when Tuesday's invoice lands and keep contractor quotes valid for 7 days.",
    "",
    "What should we line up next?",
    "",
    "CHOICE: Send the note to Sam now",
    "CHOICE: Hold until Monday morning",
    "CHOICE: Review the fastener reorder quantities first",
  ].join("\n");

  const seven = [
    call("tc-4", "terminal", { command: "inventory --below 50 --dept lumber" }),
    call("tc-5", "terminal", { command: "inventory --below 50 --dept fasteners" }),
    call("tc-6", "read_file", { path: "/srv/oakridge/supplier/valley-mill-cedar.csv" }),
    call("tc-7", "terminal", { command: "inventory --below 50 --dept electrical" }),
    call("tc-8", "web_search", { query: "Valley Mill cedar 2x6 price December" }),
    call("tc-9", "read_file", { path: "/srv/oakridge/receipts/week-48-returns.md" }),
    call("tc-10", "terminal", { command: "pos-report --store oakridge --week 48 --margins" }),
  ];
  // when each of the seven was called and answered (seconds after t0), and what came back
  const SEVEN: [number, number, string][] = [
    [12, 15, JSON.stringify({ output: "Cedar 2x6 (42), Cedar 2x4 (61)", exit_code: 0 })],
    [15, 17, JSON.stringify({ output: "SKU-4418 (14 boxes), SKU-4422 (9 boxes)", exit_code: 0 })],
    [17, 18, "sku,price\nCED-26,14.82 (+0.18)"],
    [18, 22, JSON.stringify({ output: "", exit_code: 1, error: "electrical: department locked for the stocktake" })],
    [22, 27, "Valley Mill: cedar 2x6 $14.82/board, half-bunk minimum 120."],
    [27, 28, "Returns: 2 Romex rolls damaged in transit."],
    // exit code 1 with output: grep found nothing, say; the tool worked, so no failure mark (the code stays in the detail)
    [28, 33, JSON.stringify({ output: "Lumber 31.4% | Paint 44.8% | Fasteners 46.1% | Electrical 39.0% | Hand tools 34.5%", exit_code: 1 })],
  ];
  return [
    {
      id: 1,
      role: "user",
      // the chat note exactly as the OS sends it (server/chat-note.ts, its current wording): it comes off, and the head says so
      content: `${noteText(2, { product: "Bruce Works OS", owner: "Bruce", pronoun: "he" })}\n\nHow did Oakridge Hardware do this week?`,
      timestamp: t0,
    },
    {
      id: 2,
      role: "assistant",
      content: "Pulling Week 48 POS totals and checking the supplier sheet for cedar.",
      tool_calls: [
        call("tc-1", "terminal", { command: "pos-report --store oakridge --week 48" }),
        call("tc-2", "read_file", { path: "/srv/oakridge/supplier/cedar-sheet.csv" }),
        call("tc-3", "terminal", { command: "inventory --low --threshold 50" }),
      ],
      timestamp: t0 + 2,
    },
    { id: 3, role: "tool", tool_call_id: "tc-1", content: JSON.stringify({ output: "Total sales: $41,860 | Blended margin: 38.2% | 5 departments loaded.", exit_code: 0, error: null }), timestamp: t0 + 5 },
    { id: 4, role: "tool", tool_call_id: "tc-2", content: "sku,desc,price\nCED-26,Cedar 2x6x8,14.82\nCED-24,Cedar 2x4x8,9.40", timestamp: t0 + 6 },
    // the tool itself reported an error (an error and no output): a step that didn't work
    { id: 41, role: "tool", tool_call_id: "tc-3", content: JSON.stringify({ output: "", exit_code: 2, error: "inventory: unknown flag --low (did you mean --below?)" }), timestamp: t0 + 9 },
    // then one call at a time (each its own assistant row, so each step has its own time), the first under her note
    ...seven.flatMap((c, k) => [
      { id: 42 + 2 * k, role: "assistant", content: k ? "" : "Totals are in. The low-stock check wants the newer flag, so I'm pulling the counts department by department and checking the mill's price.", tool_calls: [c], timestamp: t0 + SEVEN[k][0] },
      { id: 43 + 2 * k, role: "tool", tool_call_id: c.id, content: SEVEN[k][2], timestamp: t0 + SEVEN[k][1] },
    ]),
    { id: 5, role: "assistant", content: longReply, timestamp: t0 + 38 },
    {
      id: 6,
      role: "user",
      content: "Good summary. Draft a quick note to Sam about Monday's count and the electrical returns.\nKeep it plain and short so he can read it on his phone before opening.\nDon't mention the fastener reprice yet.",
      timestamp: t0 + 60,
    },
    { id: 7, role: "assistant", content: draftReply, timestamp: t0 + 70 },
    // a files block typed (pasted) by hand, naming a picture the OS's chat upload never took in: his words, as they are
    { id: 71, role: "user", content: `Pasted from the other chat:\n\n[Files from Bruce — saved on this machine]\n- ${files.typed} (image, ${size(files.typed)})`, timestamp: t0 + 90 },
    { id: 72, role: "assistant", content: "That's from another chat; I only have what you send here.", timestamp: t0 + 95 },
    {
      id: 8,
      role: "user",
      // as the OS sends it with a picture and a file (src/views/comms.tsx withFiles), and the lines Hermes adds for the picture
      content: `Show me the department revenue chart too. Here's the shelf and the mill's sheet.\n\n[Files from Bruce — saved on this machine]\n- ${files.pic} (image, ${size(files.pic)})\n- ${files.sheet} (file, ${size(files.sheet)})\n\n[Image attached at: /tmp/hermes-cache/documents/native-inputs/e73c/api_e73c.jpg]\n[screenshot]`,
      timestamp: t0 + 120,
    },
    { id: 9, role: "assistant", content: pageReply, timestamp: t0 + 130 },
    // one file and nothing else: the card on its own, compact
    { id: 91, role: "user", content: `And the mill's December quote.\n\n[Files from Bruce — saved on this machine]\n- ${files.quote} (doc, ${size(files.quote)})`, timestamp: t0 + 150 },
    { id: 92, role: "assistant", content: "Got it: the half-bunk price matches the sheet.", timestamp: t0 + 160 },
    { id: 10, role: "user", content: "Raise cedar by 4%", timestamp: t0 + 180 },
    { id: 11, role: "assistant", content: choicesReply, timestamp: t0 + 190 },
  ];
}

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-look-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  lib = join(box.library, "Pages");
  mkdirSync(lib, { recursive: true });
  const pagePath = join(lib, "oakridge-week48.html");
  writeFileSync(pagePath, REPORT_HTML);
  const inbox = join(box.library, "Inbox", "Mira", "From Bruce");
  mkdirSync(inbox, { recursive: true });
  const files = { pic: join(inbox, "shelf.png"), sheet: join(inbox, "valley-mill-cedar.csv"), typed: join(lib, "receipt-typed.png"), quote: join(inbox, "valley-mill-quote-december.txt") };
  writeFileSync(files.pic, await sharp({ create: { width: 480, height: 360, channels: 3, background: "#7a5a3a" } })
    .composite([{ input: Buffer.from('<svg width="480" height="360"><rect x="40" y="60" width="400" height="24" fill="#d9b48a"/><rect x="40" y="160" width="400" height="24" fill="#d9b48a"/><rect x="40" y="260" width="400" height="24" fill="#d9b48a"/></svg>'), top: 0, left: 0 }]).png().toBuffer());
  writeFileSync(files.sheet, "sku,price\nCED-26,14.82\n".padEnd(1100, "\n"));
  writeFileSync(files.quote, "Valley Mill, December: cedar 2x6 $14.82/board, half-bunk minimum 120.\n".padEnd(1100, "\n"));
  writeFileSync(files.typed, await sharp({ create: { width: 40, height: 30, channels: 3, background: "#333333" } }).png().toBuffer()); // (the media route would serve it)
  for (const p of [files.pic, files.sheet, files.quote]) utimesSync(p, t0 - 60, t0 - 60); // uploaded before the messages that name them
  history["hardware-week48"] = buildConversation(pagePath, files);
  // a reply still being written (its newest saved step is a call with no result yet): followed from the history
  const now = Date.now() / 1000;
  history["hardware-live"] = [
    { id: 101, role: "user", content: "Check the fastener bins against the reorder floor too.", timestamp: now - 48 },
    { id: 102, role: "assistant", content: "Looking at the fastener counts first.", tool_calls: [call("lv-1", "terminal", { command: "inventory --below 50 --dept fasteners" })], timestamp: now - 44 },
    { id: 103, role: "tool", tool_call_id: "lv-1", content: JSON.stringify({ output: "SKU-4418 (14 boxes)", exit_code: 0 }), timestamp: now - 41 },
    { id: 104, role: "assistant", content: "", tool_calls: [call("lv-2", "read_file", { path: "/srv/oakridge/reorder-floors.md" })], timestamp: now - 30 },
  ];

  hermes = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    res.writeHead(200, { "content-type": "application/json" });
    const msgs = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (msgs) return res.end(JSON.stringify({ data: history[decodeURIComponent(msgs[1])] ?? [] }));
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      return res.end(JSON.stringify({
        data: [{ id: "hardware-week48", title: "Oakridge Hardware — Week 48", source: "api_server", started_at: t0, last_activity_at: t0 + 190 },
          { id: "hardware-live", title: "Fastener bins", source: "api_server", started_at: t0 + 200, last_activity_at: Date.now() / 1000 - 30 }],
      }));
    }
    res.end("{}");
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  const home = join(box.dir, "home");
  mkdirSync(join(home, ".hermes"), { recursive: true });
  configure(box, (c) => {
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] };
  });
  srv = await start(box, {
    BWOS_DIST: dist,
    HOME: home,
    HERMES_HOME: join(home, ".hermes"),
    BWOS_HERMES_HOME: join(home, ".hermes"),
    HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24),
  });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  hermes?.closeAllConnections?.();
  hermes?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

async function openChat(size: { width: number; height: number }, opts: { mobile?: boolean; touch?: boolean } = {}) {
  const page = await chrome!.newPage(size, { mobile: opts.mobile });
  if (opts.touch) await page.touchOnly();
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?crew=chat&profile=default&session=hardware-week48`);
  await page.waitFor(`document.querySelector(".composer-bar")`, "the chat box", 20_000);
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 3`, "the active choices", 20_000);
  await page.waitFor(`document.querySelector(".chat-draft")`, "the draft card", 15_000);
  // Bring live page into view so IntersectionObserver mounts its iframe and it settles to content height
  await page.eval(`document.querySelector(".chat-page")?.scrollIntoView({ block: "center" })`);
  await page.waitFor(`document.querySelector(".chat-page iframe")?.getAttribute("src")`, "live page frame", 20_000);
  await page.waitFor(`(() => { const f = document.querySelector(".chat-page iframe"); return f && f.getBoundingClientRect().height > 180; })()`, "live page height settled", 15_000);
  // Dismiss any startup sign-in notification banners so they don't cover the chat in screenshots
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
  await page.settle();
  return page;
}

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};

// ── The steps of the first reply (src/views/chat-steps.tsx) ──
const STEPS = `document.querySelector(".crew-turn-assistant .chat-steps")`;
const toSteps = (page: Page) => page.eval(`(() => { const sc = document.querySelector(".studio-grid"), el = ${STEPS}; sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - 60; })()`);
async function stepsTour(page: Page, name: string, opts: { minTap: number; detail?: boolean } = { minTap: 0 }) {
  // folded: the line and her two notes, no steps
  await toSteps(page);
  const folded = await page.eval<any>(`(() => { const el = ${STEPS}; return {
    head: el.querySelector(".cs-head").textContent.trim(), expanded: el.querySelector(".cs-head").getAttribute("aria-expanded"),
    notes: el.querySelectorAll(".cs-note").length, rows: el.querySelectorAll(".cs-row").length,
    caps: getComputedStyle(el.querySelector(".cs-head")).textTransform, font: getComputedStyle(el.querySelector(".cs-head")).fontFamily,
    line: parseFloat(getComputedStyle(el.querySelector(".cs-list")).borderBottomWidth) > 0,
    chatNote: el.closest(".crew-turn").previousElementSibling?.title.includes("what this chat can show") ?? false,
    noteText: [...document.querySelectorAll(".crew-bubble")].some((b) => b.textContent.includes("About this chat")) }; })()`);
  assert.deepEqual(folded, { head: "Worked for 38 s · 10 steps", expanded: "false", notes: 2, rows: 0, caps: "none", font: folded.font, line: true, chatNote: true, noteText: false },
    "a finished reply: its line and her notes with a hairline under them, steps hidden; the chat note off his message, said when it's pointed at");
  assert.doesNotMatch(folded.font, /Plex Mono/, "the line is in the reading face, not mono");
  await shot(page, `${name}-steps-1-folded`);
  // opened: the steps in place between her notes
  await page.eval(`${STEPS}.querySelector(".cs-head").click()`);
  await page.waitFor(`${STEPS}.querySelector(".cs-head").getAttribute("aria-expanded") === "true"`, "the steps open");
  const open = await page.eval<any>(`(() => { const el = ${STEPS}; return {
    order: [...el.querySelector(".cs-list").children].map((c) => c.className.split(" ")[0]),
    titles: [...el.querySelectorAll(".cs-list > .cs-step .cs-title")].map((t) => t.textContent),
    abouts: [...el.querySelectorAll(".cs-list > .cs-step .cs-about")].map((t) => t.textContent),
    failed: [...el.querySelectorAll(".cs-list > .cs-step")].map((r) => !!r.querySelector(".cs-bad")),
    runMark: !!el.querySelector(".cs-runline .cs-bad"),
    marksRight: [...el.querySelectorAll(".cs-list > .cs-step .cs-bad, .cs-runline .cs-bad")].map((b) => Math.round(b.getBoundingClientRect().right)),
    timesRight: [...el.querySelectorAll(".cs-list > .cs-step .cs-time")].map((t) => Math.round(t.getBoundingClientRect().right)),
    markGap: [...el.querySelectorAll(".cs-list > .cs-step .cs-bad, .cs-runline .cs-bad")].map((b) => Math.round(b.nextElementSibling.getBoundingClientRect().left - b.getBoundingClientRect().right)),
    sum: el.querySelector(".cs-runline .cs-title").textContent, words: el.querySelector(".cs-list").innerText }; })()`);
  assert.deepEqual(open.order, ["crew-note", "cs-step", "cs-step", "cs-step", "crew-note", "cs-run"], "her words, three steps, her words, the run of seven as one line");
  assert.deepEqual(open.titles, ["Ran a command", "Read a file", "Couldn't run a command"]);
  assert.deepEqual(open.abouts, ["pos-report --store oakridge --week 48", "cedar-sheet.csv", "inventory --low --threshold 50"]);
  assert.deepEqual(open.failed, [false, false, true], "the step that didn't work has its mark");
  assert.equal(open.sum, "Ran 4 commands, read 2 files and searched the web · 1 didn't work");
  assert.equal(open.runMark, true, "a folded run holding a failure has the red mark too");
  assert.deepEqual(open.timesRight, [], "no row here has a time of its own (a batch, and a folded run's line), so no slot is kept for one");
  assert.ok(open.markGap.every((g) => g <= 10), `so a mark sits right beside its chevron: ${open.markGap}`);
  assert.equal(open.marksRight.length, 2);
  assert.equal(new Set(open.marksRight).size, 1, `the failure marks line up, the folded run's too: ${open.marksRight}`);
  assert.doesNotMatch(open.words, /read_file|web_search|terminal|exit_code|\{/, "no tool names, JSON or raw errors above a step's details");
  await shot(page, `${name}-steps-2-open`);
  // the run of seven opened
  await page.eval(`${STEPS}.querySelector(".cs-runline").click()`);
  await page.waitFor(`${STEPS}.querySelectorAll(".cs-sub .cs-step").length === 7`, "the run's seven steps");
  const sub = await page.eval<{ right: number[]; text: string[] }>(`(() => { const t = [...${STEPS}.querySelectorAll(".cs-sub .cs-time")]; return { right: t.map((x) => Math.round(x.getBoundingClientRect().right)), text: t.map((x) => x.textContent) }; })()`);
  assert.deepEqual(sub.text, ["3 s", "2 s", "1 s", "4 s", "5 s", "1 s", "5 s"], "each step called on its own has its own time");
  assert.equal(new Set(sub.right).size, 1, `the run's times line up: ${sub.right}`);
  // the summary row near the top, so its seven rows show above the message box
  await page.eval(`(() => { const sc = document.querySelector(".studio-grid"), el = ${STEPS}.querySelector(".cs-runline"); sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - 24; })()`);
  await shot(page, `${name}-steps-3-run-open`);
  if (opts.detail !== false) {
    // a step opened: what went in and what came back, the tool's own name small
    await page.eval(`[...${STEPS}.querySelectorAll(".cs-list > .cs-step")][2].querySelector("button.cs-row").click()`);
    await page.waitFor(`${STEPS}.querySelector(".cs-detail")`, "the step's details");
    const d = await page.eval<any>(`(() => { const x = ${STEPS}.querySelector(".cs-detail"); return { name: x.querySelector(".cs-detail-name").textContent,
      onHead: !!x.querySelector(".cs-block-head .cs-detail-name"), back: x.querySelectorAll(".cs-pre")[1].textContent,
      labels: [...x.querySelectorAll(".cs-block-label")].map((s) => s.textContent), went: x.querySelector(".cs-pre").textContent, copies: x.querySelectorAll(".cs-copy").length }; })()`);
    assert.deepEqual(d, { name: "terminal", onHead: true, back: "Exit code 2\n\ninventory: unknown flag --low (did you mean --below?)", labels: ["What Went In", "What Came Back"], went: "$ inventory --low --threshold 50", copies: 2 },
      "what went in and came back, tidied; the tool's name on the first section's line");
    await page.eval(`${STEPS}.querySelector(".cs-detail").scrollIntoView({ block: "center" })`);
    await shot(page, `${name}-steps-4-detail`);
  }
  if (opts.minTap) await fingerTaps(page, opts.minTap, ".chat-steps .cs-head, .chat-steps button.cs-row, .chat-steps .cs-copy");
}
// A finger's tap on each control (AGENTS.md, a finger's size): what the browser hits 2px inside the top and the bottom of
// a minTap-tall band through its middle is that control, so its tap is whole and takes none of a neighbour's.
async function fingerTaps(page: Page, minTap: number, sel: string) {
  const n = await page.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
  assert.ok(n >= 3, `controls to measure: ${n}`);
  const bad: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await page.eval<any>(`(() => { const el = document.querySelectorAll(${JSON.stringify(sel)})[${i}]; const sc = document.querySelector(".studio-grid");
      const box = el.getBoundingClientRect(); sc.scrollTop += box.top - sc.getBoundingClientRect().top - 120;
      const b = el.getBoundingClientRect(), cx = b.left + Math.min(b.width / 2, 12), cy = b.top + b.height / 2, half = ${minTap} / 2 - 2;
      const mine = (y) => { const h = document.elementFromPoint(cx, y); return !!h && (h === el || el.contains(h) || h.closest(${JSON.stringify(sel)}) === el); };
      return { cls: el.className.baseVal ?? el.className, h: Math.round(b.height), top: mine(cy - half), bottom: mine(cy + half) }; })()`);
    if (!r.top || !r.bottom) bad.push(JSON.stringify(r));
  }
  assert.deepEqual(bad, [], `every steps control takes a ${minTap}px tap, and only its own`);
}
// The owner's message with a picture and a file: tiles, never their paths
async function ownerFiles(page: Page, name: string) {
  const bubble = `[...document.querySelectorAll(".crew-bubble")].find((b) => b.textContent.startsWith("Show me the department"))`;
  // the tiles' bottom line clear of the message box
  const clear = (sel: string) => page.eval(`(() => { const sc = document.querySelector(".studio-grid"), el = ${sel}; el.scrollIntoView({ block: "center" });
    const over = el.getBoundingClientRect().bottom + 16 - document.querySelector(".crew-composer").getBoundingClientRect().top; if (over > 0) sc.scrollTop += over; })()`);
  await clear(`${bubble}.nextElementSibling`);
  await page.waitFor(`(() => { const i = document.querySelector(".cs-files .cs-pic img"); return i && i.complete && i.naturalWidth > 0; })()`, "the picture's thumbnail", 15_000);
  const o = await page.eval<any>(`(() => { const b = ${bubble}, files = b.nextElementSibling; return { words: b.textContent, pics: files.querySelectorAll(".cs-pic").length,
    card: files.querySelector(".cs-card").innerText.replace(/\\s+/g, " ").trim(), title: files.querySelector(".cs-card").title,
    nameFindable: !files.querySelector(".cs-card-name").closest("button, [data-nofind]"), picFrom: /[?&]from=/.test(files.querySelector(".cs-pic img").src),
    cardH: Math.round(files.querySelector(".cs-card").getBoundingClientRect().height), picH: Math.round(files.querySelector(".cs-pic").getBoundingClientRect().height),
    cardW: Math.round(files.querySelector(".cs-card").getBoundingClientRect().width), oneRow: files.querySelector(".cs-card").getBoundingClientRect().top === files.querySelector(".cs-pic").getBoundingClientRect().top,
    nameWhole: (() => { const n = files.querySelector(".cs-card-name"); return n.scrollWidth <= n.clientWidth; })() }; })()`);
  assert.equal(o.words, "Show me the department revenue chart too. Here's the shelf and the mill's sheet.", "his words only: no file block, no picture lines");
  assert.equal(o.pics, 1);
  assert.equal(o.card, "valley-mill-cedar.csv 1 KB");
  assert.match(o.title, /\/Inbox\/Mira\/From Bruce\/valley-mill-cedar\.csv$/, "the full path only in the title");
  assert.equal(o.nameFindable, true, "the card's name is text Find in a conversation reads (not inside its button)");
  assert.equal(o.picFrom, false, "the thumbnail comes through the media route alone, not 'any file this chat linked'");
  assert.equal(o.cardH, o.picH, "the file's tile is the picture's height");
  assert.deepEqual({ w: o.cardW, oneRow: o.oneRow, nameWhole: o.nameWhole }, { w: 168, oneRow: true, nameWhole: true }, "the card is its full width beside the picture, its name whole");
  // a block typed by hand: his words, whole, and nothing fetched for the path it names
  const typed = await page.eval<any>(`(() => { const b = [...document.querySelectorAll(".crew-bubble")].find((x) => x.textContent.startsWith("Pasted from the other chat")); return {
    words: b.textContent, tiles: !!b.nextElementSibling?.classList.contains("cs-files"),
    fetched: performance.getEntriesByType("resource").filter((e) => e.name.includes("receipt-typed")).map((e) => e.name) }; })()`);
  assert.match(typed.words, /\[Files from Bruce — saved on this machine\]\n- \/.*receipt-typed\.png \(image, [^)]+\)$/, "the typed block stays his text");
  assert.equal(typed.tiles, false, "no tiles for it");
  assert.deepEqual(typed.fetched, [], "and no request for the picture it names");
  await shot(page, `${name}-owner-files`);
  // a file on its own: the compact card, its name whole
  const alone = `[...document.querySelectorAll(".crew-bubble")].find((b) => b.textContent.startsWith("And the mill's December quote"))`;
  await clear(`${alone}.nextElementSibling`);
  const a = await page.eval<any>(`(() => { const b = ${alone}, f = b.nextElementSibling; return { words: b.textContent, compact: f.classList.contains("compact"), tiles: f.querySelectorAll(".cs-tile").length,
    card: f.querySelector(".cs-card").innerText.replace(/\\s+/g, " ").trim(), h: Math.round(f.querySelector(".cs-card").getBoundingClientRect().height),
    nameWhole: (() => { const n = f.querySelector(".cs-card-name"); return n.scrollWidth <= n.clientWidth; })() }; })()`);
  assert.deepEqual(a, { words: "And the mill's December quote.", compact: true, tiles: 1, card: "valley-mill-quote-december.txt 1 KB", h: a.h, nameWhole: true });
  assert.ok(a.h >= 44 && a.h < 60, `the lone card is compact, a finger's height: ${a.h}`);
  await shot(page, `${name}-owner-file-alone`);
}
// A reply still being written, followed from the history: its line counts on, the step under way breathes
async function liveReply(size: { width: number; height: number }, opts: { mobile?: boolean; touch?: boolean }, name: string) {
  const page = await chrome!.newPage(size, { mobile: opts.mobile });
  if (opts.touch) await page.touchOnly();
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?crew=chat&profile=default&session=hardware-live`);
  await page.waitFor(`/^Working for (\\d+ min )?\\d+ s · 2 steps$/.test(document.querySelector(".cs-head")?.textContent ?? "")`, "the live line", 20_000);
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
  const live = await page.eval<any>(`({ expanded: document.querySelector(".cs-head").getAttribute("aria-expanded"), going: document.querySelectorAll(".chat-steps .cs-going").length,
    titles: [...document.querySelectorAll(".chat-steps .cs-row .cs-title")].map((t) => t.textContent), note: document.querySelector(".chat-steps .cs-note").textContent.trim() })`);
  assert.deepEqual(live, { expanded: "true", going: 1, titles: ["Reading a file"], note: "Looking at the fastener counts first." }, "open and live: one line for her steps, the one under way, breathing");
  await shot(page, `${name}-live-reply`);
  assert.deepEqual(page.errors, []);
  await page.close();
}

async function measure(page: Page) {
  return page.eval<any>(`(() => {
    const scroller = document.querySelector(".studio-grid");
    const thread = scroller?.firstElementChild;
    const md = document.querySelector(".studio-grid .md:has(table)") ?? document.querySelector(".studio-grid .md");
    const p = md?.querySelector("p");
    const h2 = md?.querySelector("h2");
    const h3 = md?.querySelector("h3");
    const table = md?.querySelector("table");
    const pre = md?.querySelector("pre");
    const codeCopy = pre?.querySelector(".md-copy");
    const bq = md?.querySelector("blockquote");
    const bubbles = [...document.querySelectorAll(".crew-bubble")];
    const choices = [...document.querySelectorAll(".chat-choice")];
    const draft = document.querySelector(".chat-draft");
    const draftCopy = document.querySelector(".chat-draft-copy");
    const livePage = document.querySelector(".chat-page");
    const liveFrame = document.querySelector(".chat-page iframe");
    const pageBtns = [...document.querySelectorAll(".chat-page-bar .btn")];
    const steps = [...document.querySelectorAll(".chat-steps .cs-head, .chat-steps button.cs-row, .cs-files .cs-tile")];
    const labels = [...document.querySelectorAll(".studio-grid .label")];
    const cs = (el) => el ? getComputedStyle(el) : null;
    const rect = (el) => el ? (() => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), t: Math.round(r.top), b: Math.round(r.bottom), l: Math.round(r.left), r: Math.round(r.right) }; })() : null;
    // Measure average character width in the body paragraph to estimate characters per line
    let approxCharsPerLine = null;
    if (p) {
      const span = document.createElement("span");
      span.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;font:" + getComputedStyle(p).font;
      span.textContent = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789  ";
      document.body.appendChild(span);
      const avgChar = span.getBoundingClientRect().width / span.textContent.length;
      span.remove();
      approxCharsPerLine = Math.round(p.getBoundingClientRect().width / avgChar);
    }
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
      scrollerOverflowX: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
      scroller: rect(scroller),
      thread: rect(thread),
      threadGap: cs(thread)?.gap,
      md: rect(md),
      p: { rect: rect(p), fontSize: cs(p)?.fontSize, lineHeight: cs(p)?.lineHeight, color: cs(p)?.color, approxCharsPerLine },
      h2: { fontSize: cs(h2)?.fontSize, lineHeight: cs(h2)?.lineHeight, marginTop: cs(h2)?.marginTop, marginBottom: cs(h2)?.marginBottom },
      h3: { fontSize: cs(h3)?.fontSize, lineHeight: cs(h3)?.lineHeight, marginTop: cs(h3)?.marginTop, marginBottom: cs(h3)?.marginBottom },
      table: table ? { rect: rect(table), scrollW: table.scrollWidth, clientW: table.clientWidth, overflowX: table.scrollWidth - table.clientWidth } : null,
      pre: pre ? { rect: rect(pre), codeRect: rect(pre.querySelector("code")), padding: cs(pre)?.padding, fontSize: cs(pre.querySelector("code"))?.fontSize, lineHeight: cs(pre.querySelector("code"))?.lineHeight, scrollW: pre.scrollWidth, clientW: pre.clientWidth } : null,
      codeCopy: codeCopy ? { rect: rect(codeCopy), opacity: cs(codeCopy)?.opacity } : null,
      bq: bq ? { rect: rect(bq), paddingLeft: cs(bq)?.paddingLeft, margin: cs(bq)?.margin } : null,
      bubbles: bubbles.map((b) => ({ rect: rect(b), fontSize: cs(b)?.fontSize, lineHeight: cs(b)?.lineHeight, padding: cs(b)?.padding })),
      choices: choices.map((c) => rect(c)),
      draft: draft ? { rect: rect(draft), copy: rect(draftCopy) } : null,
      livePage: livePage ? { rect: rect(livePage), frame: rect(liveFrame), btns: pageBtns.map((b) => rect(b)) } : null,
      steps: steps.map((c) => rect(c)),
      labelFontSize: cs(labels[0])?.fontSize,
    };
  })()`);
}

const allMetrics: Record<string, any> = {};

test("capture and verify Crew chat look across desktop, ultrawide, iPad touch, and phone", { skip: SKIP, timeout: 300_000 }, async () => {
  // 1. Desktop 1280x860
  {
    const page = await openChat({ width: 1280, height: 860 });
    await stepsTour(page, "desktop-1280");
    await ownerFiles(page, "desktop-1280");
    await page.eval(`document.querySelector(".studio-grid").scrollTo({ top: 0 })`);
    await shot(page, "desktop-1280-1-prose");
    await page.eval(`document.querySelector(".studio-grid .md table").scrollIntoView({ block: "start" })`);
    await shot(page, "desktop-1280-2-table-code");
    await page.eval(`document.querySelectorAll(".crew-bubble")[1].scrollIntoView({ block: "start" })`);
    await shot(page, "desktop-1280-3-draft-page");
    await page.eval(`document.querySelector(".studio-grid").scrollTo({ top: 1e9 })`);
    await shot(page, "desktop-1280-4-choices");
    allMetrics.desktop1280 = await measure(page);
    assert.deepEqual(page.errors, []);
    await page.close();
    await liveReply({ width: 1280, height: 860 }, {}, "desktop-1280");
  }

  // 2. Ultrawide 2560x1100
  {
    const page = await openChat({ width: 2560, height: 1100 });
    await stepsTour(page, "ultrawide-2560", { minTap: 0, detail: true });
    await ownerFiles(page, "ultrawide-2560");
    await page.eval(`document.querySelector(".studio-grid").scrollTo({ top: 0 })`);
    await shot(page, "ultrawide-2560-1-prose");
    await page.eval(`document.querySelectorAll(".crew-bubble")[1].scrollIntoView({ block: "start" })`);
    await shot(page, "ultrawide-2560-2-draft-page");
    await page.eval(`document.querySelector(".studio-grid").scrollTo({ top: 1e9 })`);
    await shot(page, "ultrawide-2560-3-bottom");
    allMetrics.ultrawide2560 = await measure(page);
    assert.deepEqual(page.errors, []);
    await page.close();
  }

  // 3. iPad upright 1024x1366 touch
  {
    const page = await openChat({ width: 1024, height: 1366 }, { touch: true });
    await stepsTour(page, "ipad-1024", { minTap: 36 });
    await ownerFiles(page, "ipad-1024");
    await page.eval(`document.querySelector(".studio-grid").scrollTo({ top: 0 })`);
    await shot(page, "ipad-1024-1-prose");
    await page.eval(`document.querySelector(".studio-grid").scrollTo({ top: 1e9 })`);
    await shot(page, "ipad-1024-2-bottom");
    allMetrics.ipad1024 = await measure(page);
    assert.deepEqual(page.errors, []);
    await page.close();
    await liveReply({ width: 1024, height: 1366 }, { touch: true }, "ipad-1024");
  }

  // 4. Phone 390x844 mobile + touch
  {
    const page = await openChat({ width: 390, height: 844 }, { mobile: true, touch: true });
    await stepsTour(page, "phone-390", { minTap: 44 });
    await ownerFiles(page, "phone-390");
    await page.eval(`document.querySelector(".studio-grid").scrollTo({ top: 0 })`);
    await shot(page, "phone-390-1-prose");
    await page.eval(`document.querySelector(".studio-grid .md table").scrollIntoView({ block: "start" })`);
    await shot(page, "phone-390-2-table-code");
    await page.eval(`document.querySelector(".studio-grid .md pre").scrollIntoView({ block: "start" })`);
    await shot(page, "phone-390-3-code");
    await page.eval(`document.querySelector(".chat-draft").scrollIntoView({ block: "start" })`);
    await shot(page, "phone-390-4-draft");
    await page.eval(`document.querySelector(".chat-page").scrollIntoView({ block: "start" })`);
    await shot(page, "phone-390-5-page");
    await page.eval(`document.querySelector(".studio-grid").scrollTo({ top: 1e9 })`);
    await shot(page, "phone-390-6-choices");
    allMetrics.phone390 = await measure(page);
    assert.deepEqual(page.errors, []);
    await page.close();
    await liveReply({ width: 390, height: 844 }, { mobile: true, touch: true }, "phone-390");
  }

  if (SHOTS) writeFileSync(join(SHOTS, "metrics.json"), JSON.stringify(allMetrics, null, 2));

  // Layout invariants that must hold across all sizes
  for (const [label, m] of Object.entries(allMetrics)) {
    assert.ok(m.docOverflowX <= 0, `${label}: document should not overflow horizontally (got +${m.docOverflowX}px)`);
    assert.ok(m.scrollerOverflowX <= 0, `${label}: chat scroller should not overflow horizontally (got +${m.scrollerOverflowX}px)`);
    assert.ok(m.codeCopy.rect.b <= m.pre.codeRect.t, `${label}: code Copy button must sit above code lines (copy bottom ${m.codeCopy.rect.b} vs code top ${m.pre.codeRect.t})`);
  }
  assert.ok(allMetrics.phone390.choices.every((c: { h: number }) => c.h >= 44), `phone choices >= 44px: ${JSON.stringify(allMetrics.phone390.choices)}`);
  assert.ok(allMetrics.phone390.draft.copy.h >= 44, `phone draft copy >= 44px: ${JSON.stringify(allMetrics.phone390.draft.copy)}`);
  assert.ok(allMetrics.phone390.codeCopy.rect.h >= 44, `phone code copy >= 44px: ${JSON.stringify(allMetrics.phone390.codeCopy.rect)}`);
  assert.ok(allMetrics.phone390.livePage.btns.every((b: { h: number }) => b.h >= 44), `phone live page buttons >= 44px: ${JSON.stringify(allMetrics.phone390.livePage.btns)}`);
  assert.ok(allMetrics.phone390.steps.length >= 12 && allMetrics.phone390.steps.every((c: { h: number }) => c.h >= 44), `phone steps controls >= 44px: ${JSON.stringify(allMetrics.phone390.steps)}`);
  assert.ok(allMetrics.ipad1024.steps.length >= 12 && allMetrics.ipad1024.steps.every((c: { h: number }) => c.h >= 36), `iPad steps controls >= 36px: ${JSON.stringify(allMetrics.ipad1024.steps)}`);
});
