// The OS on an iPad. Layouts
// switched on the window's width, but the icon rail and the side panel take about 312 points of it, so an upright
// iPad (1032 or 820 points) counted as a desktop while the page had about 650 or 440: tables ran off the edge and the
// whole page slid sideways (Transactions' Amount off screen), two sections stayed side by side and crushed each other,
// and three boxes in a row dropped to two plus one alone beside an empty slot. The width rule (AGENTS.md, beside "A
// window made smaller"): a page lays itself out by the room it has. This holds it, page by page, at each iPad size,
// and a desktop guard holds the wide layout as it was.
// The built UI on a throwaway OS (made-up Finance numbers; the other pages in demo mode), in Chrome as a touch iPad.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't.
// To add a page: one entry in PAGES (how to open it, what says it has loaded, its checks); a check is one entry in CHECK.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const FAKE_CLI = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
// BWOS_TEST_DIST=<a folder vite built from this checkout>: use it instead of building again (an agent's rerun on a
// busy Mac). Unset (npm test, the deploy's gate), the test builds the UI itself.
const KEEP_DIST = process.env.BWOS_TEST_DIST ?? "";

// a Music list of two made-up songs, waiting to download (nothing to retag, so an edit is saved as it is)
const MU_AT = "2026-11-07T00:00:00.000Z";
const muTrack = (id: string, x: Record<string, unknown>) => ({
  id, url: null, query: null, found: null, videoId: null, videoTitle: null, title: "", artist: "", album: "", albumArtist: "", track: null, disc: null, year: "", genre: "",
  isrc: null, spotifyId: null, state: "waiting", stage: null, progress: null, error: null, file: null, duration: null, check: null, tried: [], replacing: null,
  addedBy: "owner", createdAt: MU_AT, updatedAt: MU_AT, doneAt: null, ...x,
});
const MUSIC_LIST = { id: "mlist00001", name: "Road trip", folder: "Music", running: false, checking: false, by: "owner", createdAt: MU_AT, updatedAt: MU_AT, tracks: [
  muTrack("t000000001", { title: "Harbor Lights", artist: "Coral Avenue", album: "First Light", year: "2026", genre: "Indie" }),
  muTrack("t000000002", { title: "Slow Tide", artist: "Marisol Vega", album: "Low Water", year: "2025", genre: "Folk" }),
  // a long title: unfolded (13-inch sideways, a desktop), it widened the table and Status slid off the edge
  muTrack("t000000003", { title: "A Very Long Song Title That Keeps Going Past Where a Column Would Usually End", artist: "Coral Avenue", album: "First Light", year: "2026", genre: "Indie" }),
  // songs as an older list file has them, with no number, artist or album at all: their cells said "undefined", cut to "un…"
  { id: "t000000004", url: null, query: "coral avenue - seawall (live)", title: "", state: "waiting", file: null, duration: null, addedBy: "owner", createdAt: MU_AT, updatedAt: MU_AT },
  { id: "t000000005", url: null, query: "breakwater blues", title: "Breakwater Blues", state: "failed", error: "That video is no longer available.", file: null, duration: null, addedBy: "owner", createdAt: MU_AT, updatedAt: MU_AT },
] };

// Settings → Updates: this OS is a clone of a made-up release repo, two releases behind (the stand-in updater does
// nothing), so the page shows its badge, Changelog, Check for updates and Update now, as an OS with updates waiting does
function updateRepo(dir: string): NodeJS.ProcessEnv {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "Sample", GIT_AUTHOR_EMAIL: "sample@example.com", GIT_COMMITTER_NAME: "Sample", GIT_COMMITTER_EMAIL: "sample@example.com" } });
  const bare = join(dir, "release.git"), author = join(dir, "author"), install = join(dir, "install"), status = join(dir, "status"), script = join(dir, "update.sh");
  for (const d of [bare, author, status]) mkdirSync(d, { recursive: true });
  git(bare, "init", "-q", "--bare", "-b", "main");
  git(author, "init", "-q", "-b", "main");
  writeFileSync(join(author, "README.md"), "v1\n");
  git(author, "add", "-A"); git(author, "commit", "-qm", "First release"); git(author, "remote", "add", "origin", bare); git(author, "push", "-q", "-u", "origin", "main");
  git(dir, "clone", "-q", bare, install);
  for (const v of ["v2", "v3"]) { writeFileSync(join(author, "README.md"), v + "\n"); git(author, "commit", "-qam", `Release ${v}`); git(author, "push", "-q", "origin", "main"); }
  writeFileSync(script, "#!/usr/bin/env bash\nexit 0\n"); chmodSync(script, 0o755);
  return { BWOS_UPDATES_DIR: install, BWOS_UPDATES_SCRIPT: script, BWOS_UPDATES_BRANCH: "main", BWOS_UPDATES_REMOTE: "origin", BWOS_UPDATES_UNIT: "sample-os", BWOS_STATUS_DIR: status, BWOS_UPDATES_NO_SYSTEMD: "1" };
}

// Crew chats: a stand-in Hermes (Mira and Jade: one profile alone makes a one-agent OS, which lays out Command and the
// roster differently) with a chat whose title runs long, and a Garden Shed project with a chat of its
// own (the project chip and picker in the header too)
const HOURS = 3600;
function fakeHermes() {
  const at = Date.now() / 1000;
  const sessions: Record<string, { title: string; source: string }> = { "shed-chat": { title: "Shed numbers, the door, and the lumber yard's delivery window", source: "api_server" } };
  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    res.writeHead(200, { "content-type": "application/json" });
    if (url.pathname === "/api/sessions" && req.method === "POST") { const id = "shed_project_chat"; sessions[id] = { title: "Garden Shed: the door", source: "api_server" }; return res.end(JSON.stringify({ session: { id } })); }
    if (url.pathname === "/api/sessions") return res.end(JSON.stringify({ data: Object.entries(sessions).map(([id, x]) => ({ id, title: x.title, source: x.source, started_at: at - 2 * HOURS, last_activity_at: at - 1200 })) }));
    if (/^\/api\/sessions\/[^/]+\/messages$/.test(url.pathname)) return res.end(JSON.stringify({ data: [
      { id: 1, role: "user", content: "Which side should the door hinge on?", timestamp: at - 1300 },
      { id: 2, role: "assistant", content: "Left, so it swings against the wall. The rough opening is 38 by 82 inches.", timestamp: at - 1200 },
    ] }));
    res.end("{}");
  });
}

// ---- the made-up numbers (the same made-up names as the picture rig; nobody real) ----
// The bills are dated from today: "Bills · next 30 days" went empty once their fixed December dates had passed.
const inDays = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA");
const csv = (head: string, rows: string[]) => [head, ...rows].join("\n") + "\n";
async function seed(box: Box) {
  const api = client(box);
  const ok = async (what: string, r: Promise<{ status: number; data: unknown }>) => { const x = await r; assert.equal(x.status, 200, `seeding ${what}: ${JSON.stringify(x.data).slice(0, 200)}`); };
  await ok("accounts, transactions and bills", api.post("/os/api/finance/import?commit=1", { files: [
    { name: "accounts.csv", text: csv("institution,account_name,account_type,last_four,current_balance,available_balance,credit_limit,currency,data_last_updated", [
      "Harbor Federal Credit Union,Everyday Checking,Checking,4410,3482.17,3482.17,,USD,2026-11-29",
      "Harbor Federal Credit Union,Rainy Day Savings,Savings,4411,12650.00,12650.00,,USD,2026-11-29",
      "Summit Card Services,Cash Rewards Visa Signature,Credit,9920,2318.44,7681.56,10000,USD,2026-11-28",
      "Northline Auto Finance,Vehicle Loan,Loan,3307,18742.90,,,USD,2026-11-20",
      "Meridian Business Bank,Business Operating Account,Checking,7755,6904.33,6904.33,,USD,2026-11-29",
      "Meridian Business Bank,Business Tax Reserve,Savings,7756,4200.00,4200.00,,USD,2026-11-29",
      "Harbor Federal Credit Union,Holiday Club Savings,Savings,4412,300.00,300.00,,USD,", // no date: its line says so in words, never a dash
    ]) },
    { name: "transactions.csv", text: csv("date,institution,account_name,merchant_description,amount,category,pending", Array.from({ length: 44 }, (_, i) => {
      const m = [["Corner Market Grocery #2231", -84.12, "Groceries"], ["City Water & Power Autopay", -143.5, "Utilities"], ["Client payment - Lakeside Dental website", 1500, "Income"], ["Fuel stop 0882 pay at pump", -52.4, "Auto"], ["Little Sprouts Early Learning Center tuition", -1270, "Childcare"], ["Streamline TV monthly", -17.99, "Entertainment"], ["Payroll direct deposit", 2140.55, "Income"], ["Hardware & Supply Co.", -38.76, "Home"], ["Pharmacy 4410", -23.18, "Health"], ["Coffee cart", -6.5, "Dining"], ["Monthly software subscription - design tools annual plan", -54.99, "Business"]][i % 11];
      return `2026-11-${String(28 - (i % 27)).padStart(2, "0")},${i % 3 === 2 ? "Summit Card Services,Cash Rewards Visa Signature" : i % 5 === 4 ? "Meridian Business Bank,Business Operating Account" : "Harbor Federal Credit Union,Everyday Checking"},${m[0]},${m[1]},${m[2]},${i < 3 ? "true" : "false"}`;
    // (an imported category this long, kept on one line in the folded line, pushed Amount off an 11-inch upright)
    }).concat("2026-11-29,Harbor Federal Credit Union,Everyday Checking,Equipment rental deposit,-212.40,Business and Professional Services / Client Project Supplies and Equipment Rentals / Reimbursable Expenses,false")) },
    { name: "recurring-bills.csv", text: csv("merchant,expected_amount,frequency,next_estimated_date,account,confidence,last_amount,average_amount", [
      `City Water & Power,143.50,monthly,${inDays(6)},Everyday Checking,high,143.50,139.20`, `Coastline Internet,79.99,monthly,${inDays(10)},Everyday Checking,high,79.99,79.99`,
      `Northline Auto Finance,412.00,monthly,${inDays(13)},Everyday Checking,high,412.00,412.00`, `Streamline TV,17.99,monthly,${inDays(1)},Cash Rewards Visa Signature,medium,17.99,16.49`,
      `Evergreen Mobile family plan,128.40,monthly,${inDays(17)},Everyday Checking,high,128.40,126.10`, `Shield Renters Insurance,24.00,monthly,${inDays(3)},Everyday Checking,medium,24.00,24.00`,
      `Design tools annual plan,659.88,yearly,${inDays(102)},Business Operating Account,medium,659.88,659.88`,
      `Neighborhood Pool Pass,45.00,monthly,${inDays(18)},,,45.00,45.00`, // no account or confidence: the folded line is the frequency alone
    ]) },
  ] }));
  for (const i of [
    { kind: "income", name: "Day job paycheck", amount: 2140, times: 2, due_day: 1, who: "Bruce" }, { kind: "income", name: "Partner paycheck", amount: 1620, times: 2, due_day: 5, who: "Kira" },
    { kind: "need", name: "Rent", amount: 2450, due_day: 1 }, { kind: "need", name: "Daycare tuition", amount: 1270, due_day: 3 }, { kind: "need", name: "Groceries and household", amount: 820, due_day: 7 },
    { kind: "debt", name: "Vehicle loan", amount: 412, due_day: 15 }, { kind: "want", name: "Family dinner out", amount: 160, due_day: 12 },
    { kind: "tool", name: "Design tools subscription", amount: 54.99, due_day: 14 }, { kind: "tool", name: "AI model plans", amount: 240, due_day: 9 },
  ]) await ok(`plan item ${i.name}`, api.post("/os/api/finance/plan/items", i));
  for (const g of [
    { kind: "save", name: "Emergency fund (three months)", target: 18000, stretch: 24000, saved: 12650, by_date: "2027-06-30", note: "Rainy Day Savings" },
    { kind: "save", name: "Baby fund", target: 4000, saved: 1350, by_date: "2027-04-01" },
    { kind: "earn", name: "Bruce Works monthly revenue", target: 5000, stretch: 8000, saved: 1800, by_date: "2027-03-31" },
  ]) await ok(`goal ${g.name}`, api.post("/os/api/finance/plan/goals", g));
  for (const [client_name, amount, status, issued_date, due_date] of [["Lakeside Dental", "1500.00", "paid", "2026-10-02", "2026-10-16"], ["Harborview Bakery and Cafe", "697.00", "sent", "2026-11-12", "2026-11-26"], ["Northgate Plumbing & Drain Co.", "2450.00", "sent", "2026-11-24", "2026-12-08"]]) {
    const r = await api.post("/os/api/finance/invoices", { client_name });
    assert.equal(r.status, 200, `reserving an invoice: ${JSON.stringify(r.data).slice(0, 200)}`);
    await ok(`invoice for ${client_name}`, api.put(`/os/api/finance/invoices/${r.data.id}`, { amount, status, issued_date, due_date, ...(status === "paid" ? { paid_date: due_date } : {}) }));
  }
}

// ---- the checks, run in the page. Each returns a list of problems (empty: fine). ----
// (touch: the check holds only with a finger)
type Check = { touch?: boolean } & (
  | { kind: "onScreen"; sel: string; what: string } // every one of these is wholly inside the window, left to right (and there are some)
  | { kind: "rowsShow"; sel: string; cell?: string; anyOf: string[]; what: string } // in every row, this cell's own words (not its folded line) are one of these; no cell: the row's words include one (Music's, not yet reviewed)
  | { kind: "folds"; sel: string; cols: number[]; what: string } // every row's value in these columns shows: in its column, or else in the row's folded line (blank ones skipped)
  | { kind: "foldedClean"; sel: string; what: string } // these folded lines never show a blank ("—") or an empty piece, nor break a number or a date
  | { kind: "sorts"; sel: string; labels: string[]; what: string } // in these tables' headings, a sort for each of these is shown, wholly on screen, and so is the arrow of the current sort
  | { kind: "picked"; sel: string; what: string } // each of these (selected) rows is a ground of its own from its first cell shown to its last: not another row's
  | { kind: "pair"; a: string; b: string; min: number } // the sections under these two headings: one above the other, or side by side only with min px each
  | { kind: "sideBySide"; labels: string[] } // the sections under these headings sit in one row (the desktop guard)
  | { kind: "sideTwin"; label: string } // this section repeats the side panel's list: on the page only while the panel is closed
  | { kind: "evenRows"; sel: string; min: number; what: string } // every row of these boxes is filled edge to edge (no box beside an empty slot), each min px wide
  | { kind: "perRow"; sel: string; n: number; what: string } // these boxes sit n to a row, the last row what's left (the desktop guard)
  | { kind: "oneLine"; sel: string; what: string } // each of these keeps its words on one line
  | { kind: "columns"; sel: string; n: number; what: string } // each of these tables shows n header cells, all in one line
  | { kind: "noOverlap"; sel: string; what: string } // inside each of these rows, no two pieces of text sit on top of each other
  | { kind: "minWidth"; sel: string; min: number; what: string } // each of these is at least min px wide (a search box with room to type)
  | { kind: "oneRow"; sel: string; what: string } // each of these keeps all its children in one row (the desktop guard)
  | { kind: "selectFits"; sel: string; what: string } // each of these dropdowns shows its picked words whole: not cut at the side or the bottom
  | { kind: "wideOrBar"; sel: string; min: number; needText?: boolean; what: string } // each of these shows its words at least min px wide, or no words at all (a bar); needText: some show words
  | { kind: "besideIfRoom"; sel: string; a: string; b: string; must: string[]; what: string } // in each of these, b sits beside a wherever a's words and b fit side by side in it, else under a; the ones whose words include one of must have a b shown
  | { kind: "threeTwoOrStacked"; labels: string[] } // three sections in one grid, as its own width calls for: three in one row at 1040px or more, two in a row with the third under them across both at 740 to 1039, else one above the other
  | { kind: "titleChars"; sel: string; min: number; what: string } // each of these one-line titles shows its words whole, or at least min characters before its dots
  | { kind: "rows"; sel: string; items: string; max: number; what: string } // inside each of these, the controls (items) take at most max rows
  | { kind: "ownRow"; sel: string; items: string; others: string; what: string } // inside each of these, the items sit in a row of their own under every other control, the last one at the right edge
  | { kind: "sharesRow"; sel: string; items: string; others: string; what: string } // inside each of these, the items share their row with one of the others (the wide layout)
  | { kind: "fillsParent"; sel: string; what: string } // each of these reaches across its parent's whole inner width (no empty column beside it)
  | { kind: "notCut"; sel: string; what: string } // each of these shows its words whole (not cut to dots)
  | { kind: "noWords"; sel: string; words: string[]; what: string } // none of these shows any of these words
  | { kind: "textApart"; a: string; b: string; what: string } // no words under a sit on top of any words under b
  | { kind: "tapTargets"; sel: string; min: number; what: string } // each of these is at least min px tall, and no two of them overlap
  | { kind: "colsRoom"; sel: string; min: number; what: string } // these columns sit side by side only while each is min px wide, else one above the other
  | { kind: "rowShare"; sel: string; a: string; b: string; what: string } // in each of these rows, cell a is at least as wide as cell b
  | { kind: "wholeOrHidden"; sel: string; what: string } // each of these (there must be one) shows its words whole, or isn't shown at all
  | { kind: "atRight"; sel: string; of: string; before?: string; what: string } // each of these ends at the right of its nearest `of` (within its padding); `before`: only this mark, when it's shown, comes after it (a row's chevron)
  | { kind: "clearCorner"; sel: string; field: string; what: string } // each of these (there must be one) sits clear of the text of its parent's field: the field's text ends left of it
  | { kind: "fingerSize" } // every control on the page a finger uses (a button, a picker, a field, a link, a tab) is at least 36px tall: FINGER below
  | { kind: "sameHeight"; sel: string; what: string } // these are all one height
  | { kind: "noLeadingDot"; sel: string; what: string } // in these lines of "a · b · c" (any shown), no line starts with a dot
  | { kind: "reachable"; sel: string; n: number; what: string } // there are n of these, each wholly on screen or inside a strip on screen that slides sideways
  | { kind: "inRows"; sel: string; rows: string[][]; what: string } // inside this, each row's items side by side (left to right), each row under the one before, every row starting at one left edge
  | { kind: "tabsWhole"; sel: string; what: string } // these tab strips cut no tab's words: every tab wholly in the strip, or the strip fades where it's cut
  | { kind: "setStrip" } // Settings' tab strip: hidden while the side panel beside the page shows the same menu, else shown with no tab cut
  | { kind: "sameTop"; sel: string; what: string } // these all start on one line
  | { kind: "evenLines"; sel: string; what: string } // the words in each of these (not their buttons) run in evenly spaced lines
  | { kind: "tickBeside"; sel: string; what: string } // in each of these labels, the tick box sits beside its words' first line
  | { kind: "stickyWhole"; sel: string; what: string }); // scrolled from top to bottom, this bar is never part way out of its scroller's top while it shows, and it's opaque

// A finger's size (the iPad pass, 2026-12-06): every control inside a page is at least 36px tall with a finger. The
// one exception is the shell's compact rows, the same on every page: the title bar, the open tabs and the status bar
// (their own controls: a pop-up opened from one, a dialog or a menu, is measured like a page).
const FINGER_SHELL = ".titlebar, .statusbar";
// What may cover a control's middle or the edge of its 36px without failing it: things over the page on purpose, each
// named with why (fingerSize, below).
const FINGER_OVERLAYS = [
  ".ob-backdrop", // the first-run walkthrough: a modal over the whole app, so what's behind it isn't a finger's while it's open (its own controls are measured)
].join(", ");
// A panel over the page on purpose: a control outside it that it covers isn't a finger's while it's open, and is
// skipped; the panel's own controls are measured in full (another of its controls at a control's edge still fails it).
const FINGER_PANELS = [
  ".pg-peek", ".side-panel-backdrop", // Pages: a tap beside the row closes it, the panel itself stays measurable
  ".popover", // a small option box beside its button: a tap beside it closes it, and what is in it is still measured
].join(", ");
// Drawn 1px and clipped away with a finger, there for a screen reader and a keyboard only: a finger has another way to
// the same things, and each is named here with it (that way has its own test below). Skipped only while it's clipped away
// whole: shown, it's measured like the rest.
const FINGER_ELSEWHERE = [
  ".crew-acts", // the row under a Crew reply (Copy, Send to agent, More): a hold on the reply opens the same list
].join(", ");
const MEASURE = `((checks) => {
  const vw = innerWidth, center = document.querySelector(".center");
  // a sideways scroller of its own by design: a table's box, Settings' tab strip (it slides inside itself; the pages are in the side panel too),
  // and on a phone (700 and under) a page's table, which slides inside itself there
  // (and on a phone Studio's modes, a strip that slides when seven don't fit); and a Pages database's table and board, which slide inside their own box as Notion's do (a column per property, a column per status), never the page
  const OWN_SCROLLERS = ".table-scroll, .ptabs, .pg-table-wrap, .pg-board" + (vw <= 700 ? ", .editor .table, .stu-top .studio-mode" : "");
  const shown = (el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
  const name = (el) => { if (!el) return "nothing"; let s = el.tagName.toLowerCase(); const c = typeof el.className === "string" ? el.className.trim() : ""; if (c) s += "." + c.split(/\\s+/).slice(0, 2).join("."); const t = (el.innerText || "").trim().replace(/\\s+/g, " ").slice(0, 40); return t ? s + ' "' + t + '"' : s; };
  // (a folded line, .folded, is a second line on purpose: a folded table's heading carries the folded columns' sorts there)
  const lines = (el) => { const tops = new Set(); const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3 && c.textContent.trim()) { const r = document.createRange(); r.selectNodeContents(c); for (const b of r.getClientRects()) if (b.width > 0) tops.add(Math.round(b.top / 4)); } else if (c.nodeType === 1 && shown(c) && !c.classList.contains("folded")) walk(c); } }; walk(el); return tops.size; };
  const px0 = (el) => parseFloat(getComputedStyle(el).fontSize) || 0;
  const section = (label) => { const sec = [...document.querySelectorAll(".page .sec")].find((s) => s.innerText.toLowerCase().includes(label.toLowerCase())); return sec?.parentElement ?? null; };
  const problems = [];
  for (const title of center.querySelectorAll(".tool-title")) {
    const expected = title.closest(".lib-top, .stu-top") ? "0px" : "4px"; // (theirs sits where a page's name does)
    if (getComputedStyle(title).marginTop !== expected) problems.push(name(title) + ": expected " + expected + " above the title");
  }
  // the page never slides sideways: nothing in the page area scrolls sideways but a table's own box (.table-scroll)
  if (document.documentElement.scrollWidth > vw + 1) problems.push("the window scrolls sideways (" + document.documentElement.scrollWidth + " > " + vw + ")");
  for (const el of center.querySelectorAll("*")) {
    const cs = getComputedStyle(el);
    if ((cs.overflowX === "auto" || cs.overflowX === "scroll") && el.scrollWidth > el.clientWidth + 1 && !el.closest(OWN_SCROLLERS)) problems.push("slides sideways by " + (el.scrollWidth - el.clientWidth) + "px: " + name(el));
  }
  if (center.scrollWidth > center.clientWidth + 1) problems.push("the page area slides sideways by " + (center.scrollWidth - center.clientWidth) + "px");
  // nothing shown ends past the window's right edge, unless it sits in a table's own sideways scroller or something clips it
  const off = new Map();
  for (const el of center.querySelectorAll("*")) {
    if (!shown(el) || el.closest(OWN_SCROLLERS)) continue;
    const r = el.getBoundingClientRect(); if (r.right <= vw + 1) continue;
    let clipped = false;
    for (let p = el.parentElement; p && p !== center; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o !== "visible" && p.getBoundingClientRect().right <= vw + 1) { clipped = true; break; } }
    if (!clipped && !off.has(el.parentElement)) off.set(el, name(el) + " ends " + Math.round(r.right - vw) + "px past the edge");
  }
  problems.push(...[...off.values()].slice(0, 6));
  for (const c of checks) {
    const all = c.sel ? [...document.querySelectorAll(c.sel)].filter(shown) : [];
    if (c.kind === "onScreen") {
      if (!all.length) problems.push(c.what + ": none on the page");
      const bad = all.filter((el) => { const r = el.getBoundingClientRect(); return r.left < -1 || r.right > vw + 1; });
      if (bad.length) problems.push(c.what + ": " + bad.length + " of " + all.length + " not wholly on screen, e.g. " + name(bad[0]) + " ends at " + Math.round(bad[0].getBoundingClientRect().right) + " of " + vw);
    }
    if (c.kind === "rowsShow") {
      // the cell's own words: its text without the folded line under it
      const own = (cell) => { const x = cell.cloneNode(true); x.querySelectorAll(".folded").forEach((f) => f.remove()); return x.textContent.replace(/\\s+/g, " ").trim(); };
      const bad = all.filter((row) => {
        if (!c.cell) return !c.anyOf.some((t) => row.innerText.includes(t));
        const cell = row.querySelector(c.cell); return !cell || !shown(cell) || !c.anyOf.includes(own(cell));
      });
      if (!all.length) problems.push(c.what + ": no rows");
      if (bad.length) problems.push(c.what + ": " + bad.length + " of " + all.length + " rows don't show it, e.g. " + name(bad[0]));
    }
    if (c.kind === "folds") {
      if (!all.length) problems.push(c.what + ": no rows");
      const seen = new Map(c.cols.map((n) => [n, 0]));
      const lost = [];
      for (const row of all) {
        const folded = [...row.querySelectorAll(".folded")].filter(shown).map((f) => f.innerText.replace(/\\s+/g, " ").trim()).join(" · ");
        const padded = " · " + folded + " · ";
        for (const n of c.cols) {
          const td = row.querySelector(":scope > td:nth-child(" + n + ")");
          const v = (td?.textContent ?? "").replace(/\\s+/g, " ").trim();
          if (!v || v === "—") continue;
          seen.set(n, seen.get(n) + 1);
          if (shown(td)) continue;
          // the whole value as one piece of the folded line ("· value ·"), or a labelled one ("issued value ·")
          if (!padded.includes(" · " + v + " · ") && !padded.includes(" " + v + " · ")) lost.push("column " + n + " '" + v + "' in " + name(row));
        }
      }
      for (const [n, k] of seen) if (!k && all.length) problems.push(c.what + ": column " + n + " has nothing to check");
      if (lost.length) problems.push(c.what + ": " + lost.length + " values neither in their column nor in the folded line, e.g. " + lost[0]);
    }
    if (c.kind === "foldedClean") {
      const bad = all.filter((el) => { const t = el.innerText.replace(/\\s+/g, " ").trim(); return !t || t.split(" · ").some((p) => !p.trim() || p.trim() === "—"); });
      if (bad.length) problems.push(c.what + ": " + bad.length + " folded lines show a blank, e.g. " + name(bad[0]));
      // a short coded piece (a number, a date, a frequency: the .mono ones) is never broken across two lines ("2026-11-" / "24");
      // words in the mono look (.words, a category) wrap like words
      const split = all.flatMap((el) => [...el.querySelectorAll(".mono:not(.words)")]).filter((m) => shown(m) && lines(m) > 1);
      if (split.length) problems.push(c.what + ": " + split.length + " pieces broken across two lines, e.g. " + name(split[0]));
    }
    if (c.kind === "sorts") {
      if (!all.length) problems.push(c.what + ": no table");
      // a sort control: something in the headings that reads as the column's name and takes a click (a pointer cursor)
      const direct = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").replace(/\\s+/g, " ").trim();
      const onScreen = (el) => { const r = el.getBoundingClientRect(); return r.left >= -1 && r.right <= vw + 1; };
      for (const t of all) {
        const head = [...t.querySelectorAll("thead *")].filter(shown);
        for (const label of c.labels) {
          const ctl = head.filter((el) => getComputedStyle(el).cursor === "pointer" && direct(el).toLowerCase().startsWith(label.toLowerCase()));
          if (!ctl.length) problems.push(c.what + ": no sort by " + label + " shown");
          else if (!ctl.some(onScreen)) problems.push(c.what + ": the sort by " + label + " runs off the screen");
        }
        if (!head.some((el) => /[↑↓]/.test(direct(el)) && onScreen(el))) problems.push(c.what + ": the current sort's arrow isn't shown");
      }
    }
    if (c.kind === "picked") {
      if (!all.length) problems.push(c.what + ": no selected row");
      const ground = (cell) => getComputedStyle(cell).backgroundColor, clear = (g) => g === "transparent" || /, 0\\)$/.test(g);
      for (const row of all) {
        const cells = [...row.children].filter(shown), other = [...row.parentElement.children].find((r) => r !== row && !all.includes(r) && shown(r));
        if (!cells.length || !other) { problems.push(c.what + ": no cell shown, or no other row to tell it from"); continue; }
        const g = ground(cells[0]), odd = cells.find((x) => ground(x) !== g), rest = ground([...other.children].find(shown));
        if (clear(g) || g === rest) problems.push(c.what + ": the first cell shown (" + name(cells[0]) + ") looks like any other row's (" + g + ")");
        if (odd) problems.push(c.what + ": " + name(odd) + " isn't on the picked row's ground (" + ground(odd) + ", the first cell " + g + ")");
      }
    }
    if (c.kind === "sideTwin") {
      const s = [...document.querySelectorAll(".page .sec")].find((x) => x.textContent.toLowerCase().includes(c.label.toLowerCase())), panel = !document.querySelector(".main").classList.contains("side-hidden");
      if (!s) problems.push(c.label + ": not in the page");
      else if (shown(s) === panel) problems.push(c.label + ": " + (panel ? "on the page too while the side panel lists it" : "not on the page while the side panel is closed"));
    }
    if (c.kind === "pair" || c.kind === "sideBySide") {
      const labels = c.kind === "pair" ? [c.a, c.b] : c.labels;
      const secs = labels.map(section);
      if (secs.some((s) => !s)) { problems.push("sections " + labels.join(" / ") + ": not all on the page"); continue; }
      const r = secs.map((s) => s.getBoundingClientRect());
      const sameRow = (i, j) => Math.abs(r[i].top - r[j].top) < 2 && r[j].left >= r[i].right - 1;
      const stacked = r.every((b, i) => i === 0 || b.top >= r[i - 1].bottom - 1);
      if (c.kind === "pair" && !stacked && !(sameRow(0, 1) && r.every((b) => b.width >= c.min))) problems.push(labels.join(" beside ") + ": side by side at " + r.map((b) => Math.round(b.width)).join(" and ") + "px (stack them below " + c.min + "px each)");
      if (c.kind === "sideBySide" && !r.every((b, i) => i === 0 || sameRow(i - 1, i))) problems.push(labels.join(" / ") + ": not side by side (" + r.map((b) => Math.round(b.left) + "," + Math.round(b.top)).join(" ") + ")");
    }
    if (c.kind === "evenRows" || c.kind === "perRow") {
      if (!all.length) problems.push(c.what + ": none on the page");
      for (const grid of all) {
        const g = grid.getBoundingClientRect(), kids = [...grid.children].filter(shown).map((k) => k.getBoundingClientRect());
        const rows = new Map(); for (const k of kids) { const t = Math.round(k.top); rows.set(t, [...(rows.get(t) ?? []), k]); }
        let placed = 0;
        for (const row of [...rows.entries()].sort((x, y) => x[0] - y[0]).map((e) => e[1])) {
          const left = Math.min(...row.map((k) => k.left)), right = Math.max(...row.map((k) => k.right));
          if (c.kind === "evenRows" && (left > g.left + 1 || right < g.right - 1)) problems.push(c.what + ": a row of " + row.length + " leaves " + Math.round(g.right - right) + "px empty beside it (" + [...rows.values()].map((x) => x.length).join("+") + ")");
          if (c.kind === "perRow" && row.length !== Math.min(c.n, kids.length - placed)) problems.push(c.what + ": " + [...rows.values()].map((x) => x.length).join("+") + " to a row, not " + c.n);
          placed += row.length;
        }
        if (c.kind === "evenRows") { const thin = kids.filter((k) => k.width < c.min - 0.5); if (thin.length) problems.push(c.what + ": " + thin.length + " boxes " + Math.round(thin[0].width) + "px wide (under " + c.min + ")"); }
      }
    }
    if (c.kind === "oneLine") {
      if (!all.length) problems.push(c.what + ": none on the page");
      const bad = all.filter((el) => lines(el) > 1);
      if (bad.length) problems.push(c.what + ": " + bad.length + " wrap onto a second line, e.g. " + name(bad[0]));
    }
    if (c.kind === "columns") {
      if (!all.length) problems.push(c.what + ": no table");
      for (const t of all) {
        const th = [...t.querySelectorAll("thead th")].filter(shown);
        if (th.length !== c.n) problems.push(c.what + ": " + th.length + " columns shown, not " + c.n);
        const bad = th.filter((h) => lines(h) > 1);
        if (bad.length) problems.push(c.what + ": a heading wraps, " + name(bad[0]));
      }
    }
    if (c.kind === "noOverlap") {
      if (!all.length) problems.push(c.what + ": no rows");
      for (const row of all) {
        // (the words' own box, not the element's: a heading squeezed narrower than its words spills them over its neighbour)
        const box = (el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
        const leaves = [...row.querySelectorAll("*")].filter((el) => shown(el) && !el.children.length && el.innerText?.trim()).map((el) => [el, box(el)]);
        let hit = "";
        for (let i = 0; i < leaves.length && !hit; i++) for (let j = i + 1; j < leaves.length && !hit; j++) {
          const a = leaves[i][1], b = leaves[j][1], ox = Math.min(a.right, b.right) - Math.max(a.left, b.left), oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ox > 1 && oy > 1) hit = name(leaves[i][0]) + " overlaps " + name(leaves[j][0]);
        }
        if (hit) { problems.push(c.what + ": " + hit); break; }
      }
    }
    if (c.kind === "rowShare") {
      if (!all.length) problems.push(c.what + ": none on the page");
      const bad = all.find((row) => { const a = row.querySelector(c.a), b = row.querySelector(c.b); return a && b && a.getBoundingClientRect().width < b.getBoundingClientRect().width - 0.5; });
      if (bad) problems.push(c.what + ": " + Math.round(bad.querySelector(c.a).getBoundingClientRect().width) + "px beside " + Math.round(bad.querySelector(c.b).getBoundingClientRect().width) + "px");
    }
    if (c.kind === "wholeOrHidden") { // (the words' own box against the element's: wholly inside it, or wholly outside, hidden by it)
      if (!all.length) problems.push(c.what + ": none on the page"); // (the box is there even when its words are hidden: none means a wrong selector or a missing thing)
      const bad = all.filter((el) => { const r = document.createRange(); r.selectNodeContents(el); const t = r.getBoundingClientRect(), e = el.getBoundingClientRect();
        const inside = t.left >= e.left - 1 && t.right <= e.right + 1 && t.top >= e.top - 1 && t.bottom <= e.bottom + 1;
        const outside = t.top >= e.bottom - 1 || t.bottom <= e.top + 1 || t.left >= e.right - 1 || t.right <= e.left + 1;
        return t.width > 0 && !inside && !outside; });
      if (bad.length) problems.push(c.what + ": cut short, " + name(bad[0]));
    }
    if (c.kind === "atRight") {
      if (!all.length) problems.push(c.what + ": none on the page");
      for (const el of all) { const box = el.parentElement.closest(c.of); if (!box) continue; const b = box.getBoundingClientRect(), pad = parseFloat(getComputedStyle(box).paddingRight) || 0, r = el.getBoundingClientRect().right;
        const mark = c.before && el.nextElementSibling?.matches(c.before) && shown(el.nextElementSibling) ? el.nextElementSibling.getBoundingClientRect() : null;
        const end = mark ? mark.left - (parseFloat(getComputedStyle(box).columnGap) || 0) : b.right - pad;
        if (mark && mark.right < b.right - pad - 2) problems.push(c.what + ": the mark after it ends " + Math.round(b.right - pad - mark.right) + "px short of the right");
        if (r < end - 2) problems.push(c.what + ": ends " + Math.round(end - r) + "px short of the right"); }
    }
    if (c.kind === "colsRoom") {
      const beside = all.some((a, i) => all.some((b, j) => j > i && Math.abs(a.getBoundingClientRect().top - b.getBoundingClientRect().top) < 2));
      const thin = all.filter((el) => el.getBoundingClientRect().width < c.min - 0.5);
      if (beside && thin.length) problems.push(c.what + ": side by side at " + all.map((el) => Math.round(el.getBoundingClientRect().width)).join(" and ") + "px (under " + c.min + " each)");
    }
    if (c.kind === "minWidth") {
      if (!all.length) problems.push(c.what + ": none on the page");
      const bad = all.filter((el) => el.getBoundingClientRect().width < c.min - 0.5);
      if (bad.length) problems.push(c.what + ": " + Math.round(bad[0].getBoundingClientRect().width) + "px wide (under " + c.min + ")");
    }
    if (c.kind === "oneRow") {
      if (!all.length) problems.push(c.what + ": none on the page");
      for (const el of all) {
        const kids = [...el.children].filter(shown).map((k) => k.getBoundingClientRect());
        if (kids.length && Math.max(...kids.map((k) => k.top)) >= Math.min(...kids.map((k) => k.bottom))) problems.push(c.what + ": not one row (" + kids.length + " pieces from " + Math.round(Math.min(...kids.map((k) => k.top))) + " to " + Math.round(Math.max(...kids.map((k) => k.bottom))) + ")");
      }
    }
    if (c.kind === "selectFits") {
      if (!all.length) problems.push(c.what + ": none on the page");
      const ctx = document.createElement("canvas").getContext("2d");
      for (const el of all) {
        const cs = getComputedStyle(el), px = (v) => parseFloat(v) || 0, text = el.selectedOptions?.[0]?.text ?? "";
        ctx.font = cs.font;
        // the bottom: the words' line (ascenders to descenders, the font's own box), not just their size: "All songs" in
        // 14px of room for 13px words lost the bottom of its g's on a desktop
        const tall = el.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom), m = ctx.measureText("Ag"), line = (m.fontBoundingBoxAscent ?? 0) + (m.fontBoundingBoxDescent ?? 0) || px(cs.fontSize);
        // the side: the same picker sized to its picked words alone (its padding and the browser's arrow included), set
        // beside it so the same rules dress it; the picker must be at least that wide ("Default effort (Mediu…" passed a
        // words-only sum while the arrow covered its last letters)
        const probe = el.cloneNode(false), opt = document.createElement("option");
        opt.text = text; probe.appendChild(opt);
        for (const [k, v] of [["position", "absolute"], ["visibility", "hidden"], ["width", "auto"], ["min-width", "0"], ["max-width", "none"], ["flex", "none"]]) probe.style.setProperty(k, v, "important");
        el.parentNode.insertBefore(probe, el.nextSibling);
        const need = probe.getBoundingClientRect().width; probe.remove();
        const have = el.getBoundingClientRect().width;
        if (tall + 1 < line) problems.push(c.what + ": '" + text + "' is cut at the bottom (" + Math.round(tall) + "px of room for a " + Math.round(line) + "px line)");
        else if (have + 0.5 < need) problems.push(c.what + ": '" + text + "' is cut at the side (" + Math.round(have) + "px wide, its words need " + Math.round(need) + ")");
      }
    }
    if (c.kind === "wideOrBar") {
      const words = all.filter((el) => px0(el) > 0 && el.innerText.trim());
      if (!all.length) problems.push(c.what + ": none on the page");
      if (c.needText && !words.length) problems.push(c.what + ": none show their words");
      const thin = words.filter((el) => el.getBoundingClientRect().width < c.min - 0.5);
      if (thin.length) problems.push(c.what + ": " + thin.length + " of " + words.length + " squeezed under " + c.min + "px, e.g. " + name(thin[0]) + " at " + Math.round(thin[0].getBoundingClientRect().width) + "px");
    }
    if (c.kind === "besideIfRoom") {
      if (!all.length) problems.push(c.what + ": none on the page");
      for (const m of c.must) if (!all.some((el) => el.innerText.includes(m) && el.querySelector(c.b) && shown(el.querySelector(c.b)))) problems.push(c.what + ": " + m + "'s card shows none");
      for (const el of all) {
        const a = el.querySelector(c.a), b = el.querySelector(c.b);
        if (!a || !b || !shown(b)) continue;
        // the room: the card's inner width, against a's pieces at their own widths plus b and the gap between them
        const cs = getComputedStyle(el), as = getComputedStyle(a), inner = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        // (each at its own one-line width, measured on a hidden copy beside it: a squeezed heading wraps and reads narrower)
        const natural = (k) => { const p = k.cloneNode(true); for (const [x, v] of [["position", "absolute"], ["visibility", "hidden"], ["width", "max-content"], ["white-space", "nowrap"], ["flex", "none"]]) p.style.setProperty(x, v, "important"); k.parentNode.appendChild(p); const w = p.getBoundingClientRect().width; p.remove(); return w; };
        const kids = [...a.children].filter(shown), need = kids.reduce((w, k) => w + natural(k), 0) + (parseFloat(as.columnGap) || 0) * (kids.length - 1) + (parseFloat(cs.columnGap) || 0) + natural(b);
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(), beside = rb.top < ra.bottom - 1 && rb.left >= ra.right - 1;
        if (need <= inner - 1 && !beside) problems.push(c.what + ": under the heading with room beside it (" + Math.round(need) + " of " + Math.round(inner) + "px), " + name(el));
        if (need > inner + 1 && beside) problems.push(c.what + ": beside a heading it doesn't fit beside, " + name(el));
      }
    }
    if (c.kind === "threeTwoOrStacked") {
      const secs = c.labels.map(section);
      if (secs.some((s) => !s)) { problems.push("sections " + c.labels.join(" / ") + ": not all on the page"); continue; }
      const r = secs.map((s) => s.getBoundingClientRect()), near = (a, b) => Math.abs(a - b) < 2;
      const three = near(r[0].top, r[1].top) && near(r[1].top, r[2].top) && r[1].left >= r[0].right - 1 && r[2].left >= r[1].right - 1;
      const twoOne = near(r[0].top, r[1].top) && r[1].left >= r[0].right - 1 && r[2].top >= Math.max(r[0].bottom, r[1].bottom) - 1 && near(r[2].left, r[0].left) && near(r[2].right, r[1].right);
      const stacked = r.every((b, i) => i === 0 || b.top >= r[i - 1].bottom - 1) && r.every((b) => near(b.left, r[0].left));
      const grid = secs[0].parentElement, gs = getComputedStyle(grid), gw = grid.clientWidth - parseFloat(gs.paddingLeft) - parseFloat(gs.paddingRight);
      const want = gw >= 1040 ? "three across" : gw >= 740 ? "two and the third across under them" : "stacked";
      const ok = want === "three across" ? three : want === "stacked" ? stacked : twoOne;
      if (!ok) problems.push(c.labels.join(" / ") + ": not " + want + " in a " + Math.round(gw) + "px grid (" + r.map((b) => Math.round(b.left) + "," + Math.round(b.top) + " " + Math.round(b.width) + "w").join("; ") + ")");
    }
    if (c.kind === "titleChars") {
      if (!all.length) problems.push(c.what + ": none on the page");
      const ctx = document.createElement("canvas").getContext("2d");
      for (const el of all) {
        if (el.scrollWidth <= el.clientWidth + 1) continue; // whole
        const edge = el.getBoundingClientRect().right;
        let n = 0, ell = 0;
        const walk = (node) => { for (const k of node.childNodes) { if (k.nodeType === 1) walk(k); else if (k.nodeType === 3) {
          ctx.font = getComputedStyle(k.parentElement).font; ell = ctx.measureText("…").width;
          for (let i = 0; i < k.textContent.length; i++) { const rg = document.createRange(); rg.setStart(k, i); rg.setEnd(k, i + 1); const b = rg.getBoundingClientRect(); if (b.width && b.right <= edge - ell + 0.5) n++; }
        } } };
        walk(el);
        if (n < c.min) problems.push(c.what + ": '" + el.textContent.trim() + "' shows only " + n + " characters before its dots (under " + c.min + ")");
      }
    }
    if (c.kind === "rows" || c.kind === "ownRow" || c.kind === "sharesRow") {
      if (!all.length) problems.push(c.what + ": none on the page");
      for (const box of all) {
        const items = [...box.querySelectorAll(c.items)].filter(shown);
        const rect = (el) => el.getBoundingClientRect();
        if (c.kind === "rows") {
          const rows = [];
          for (const el of items.sort((a, b) => rect(a).top - rect(b).top)) {
            const b = rect(el), mid = (b.top + b.bottom) / 2, row = rows.find((x) => mid > x.top && mid < x.bottom);
            if (row) { row.els.push(el); row.top = Math.min(row.top, b.top); row.bottom = Math.max(row.bottom, b.bottom); } else rows.push({ top: b.top, bottom: b.bottom, els: [el] });
          }
          if (rows.length > c.max) problems.push(c.what + ": " + rows.length + " rows (at most " + c.max + "): " + rows.map((x) => x.els.map((e) => (e.selectedOptions?.[0]?.text || e.innerText || e.title || e.tagName).trim().replace(/\\s+/g, " ").slice(0, 18)).join(" + ")).join(" / "));
          continue;
        }
        const others = [...box.querySelectorAll(c.others)].filter((el) => shown(el) && !items.includes(el) && !items.some((i) => i.contains(el) || el.contains(i)));
        if (!items.length) { problems.push(c.what + ": not on the page"); continue; }
        const overlapY = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
        const shared = items.filter((i) => others.some((o) => overlapY(rect(i), rect(o))));
        if (c.kind === "sharesRow" && !shared.length) problems.push(c.what + ": in a row of their own, not beside the other controls");
        if (c.kind === "ownRow") {
          if (shared.length) problems.push(c.what + ": share a row with " + name(others.find((o) => overlapY(rect(shared[0]), rect(o)))));
          const lowest = Math.max(...others.map((o) => rect(o).bottom)), top = Math.min(...items.map((i) => rect(i).top));
          if (!shared.length && top < lowest - 1) problems.push(c.what + ": above some of the other controls");
          const cs = getComputedStyle(box), inner = rect(box).right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight), right = Math.max(...items.map((i) => rect(i).right));
          if (Math.abs(inner - right) > 2) problems.push(c.what + ": not at the right edge (" + Math.round(inner - right) + "px short)");
        }
      }
    }
    if (c.kind === "fillsParent") {
      if (!all.length) problems.push(c.what + ": none on the page");
      for (const el of all) {
        const p = el.parentElement, cs = getComputedStyle(p), pr = p.getBoundingClientRect(), r = el.getBoundingClientRect();
        const l = pr.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft), rt = pr.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
        if (r.left > l + 2 || r.right < rt - 2) { problems.push(c.what + ": " + Math.round(r.width) + "px of the " + Math.round(rt - l) + " there is, e.g. " + name(el)); break; }
      }
    }
    if (c.kind === "notCut") {
      if (!all.length) problems.push(c.what + ": none on the page");
      const bad = all.filter((el) => el.scrollWidth > el.clientWidth + 1);
      if (bad.length) problems.push(c.what + ": " + bad.length + " cut short, e.g. " + name(bad[0]) + " (" + bad[0].clientWidth + " of " + bad[0].scrollWidth + "px)");
    }
    if (c.kind === "textApart") {
      // (the words' own box, cut to the element's where it hides what overflows: a title ending in dots shows only that much)
      const box = (el) => { const r = document.createRange(); r.selectNodeContents(el); const t = r.getBoundingClientRect(); if (getComputedStyle(el).overflowX === "visible") return t;
        const e = el.getBoundingClientRect(); return { left: Math.max(t.left, e.left), right: Math.min(t.right, e.right), top: Math.max(t.top, e.top), bottom: Math.min(t.bottom, e.bottom) }; };
      const leaves = (sel) => [...document.querySelectorAll(sel)].flatMap((root) => [root, ...root.querySelectorAll("*")]).filter((el) => shown(el) && !el.children.length && el.innerText?.trim()).map((el) => [el, box(el)]);
      const A = leaves(c.a), B = leaves(c.b);
      if (!A.length || !B.length) problems.push(c.what + ": not both on the page");
      let hit = "";
      for (const [ea, a] of A) for (const [eb, b] of B) if (!hit && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) hit = name(ea) + " overlaps " + name(eb);
      if (hit) problems.push(c.what + ": " + hit);
    }
    if (c.kind === "noWords") {
      if (!all.length) problems.push(c.what + ": none on the page");
      const bad = all.filter((el) => c.words.some((w) => el.innerText.includes(w)));
      if (bad.length) problems.push(c.what + ": " + bad.length + " show " + c.words.join(" or ") + ", e.g. " + name(bad[0]));
    }
    if (c.kind === "tapTargets") {
      if (!all.length) problems.push(c.what + ": none on the page");
      const small = all.filter((el) => el.getBoundingClientRect().height < c.min - 0.5);
      if (small.length) problems.push(c.what + ": " + small.length + " of " + all.length + " under " + c.min + "px tall, e.g. " + name(small[0]) + " at " + Math.round(small[0].getBoundingClientRect().height) + "px");
      let hit = "";
      for (let i = 0; i < all.length && !hit; i++) for (let j = i + 1; j < all.length && !hit; j++) {
        const a = all[i].getBoundingClientRect(), b = all[j].getBoundingClientRect();
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) hit = name(all[i]) + " overlaps " + name(all[j]);
      }
      if (hit) problems.push(c.what + ": " + hit);
    }
    if (c.kind === "clearCorner") {
      if (!all.length) problems.push(c.what + ": none on the page");
      for (const el of all) {
        const f = el.parentElement.querySelector(c.field);
        if (!f) { problems.push(c.what + ": no " + c.field + " beside it"); continue; }
        const cs = getComputedStyle(f), text = f.getBoundingClientRect().right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight), r = el.getBoundingClientRect();
        if (r.left < text - 0.5) problems.push(c.what + ": over the field's text (it starts " + Math.round(r.left) + ", the text runs to " + Math.round(text) + ")");
      }
    }
    if (c.kind === "fingerSize") {
      // (the shell's compact rows are the exception: the title bar, the open tabs and the status bar; FINGER_SHELL)
      const ctl = "button, select, textarea, input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]):not([type=range]), a[href], summary, [role=button], [role=tab]";
      // (a thin control that keeps its look has a 36-tall tap area drawn by nothing: its ::before or ::after, placed
      // absolutely and centred on it). What counts is the real tap, not the box's claim: each control is scrolled to the
      // middle of the screen, and what the browser hits 2px inside the top and the bottom of its 36px (at its middle
      // across) must be the control or something inside it. Another control there (chips wrapping in rows closer than
      // 36: a lower row's tap area over the row above) fails; so does a borrowed tap area that a box around it cuts off.
      // A page with none to measure fails (the check would pass for nothing). A control whose middle something else
      // covers fails, unless what covers it is one of FINGER_OVERLAYS (each named there with why); so does one whose 36px
      // is cut at an edge, a full 36 tall one too.
      const overlay = (at, el) => !!at?.closest(${JSON.stringify(FINGER_OVERLAYS)}) || (!!at?.closest(${JSON.stringify(FINGER_PANELS)}) && !el.closest(${JSON.stringify(FINGER_PANELS)}));
      const claim = (el) => Math.max(el.getBoundingClientRect().height, ...["::before", "::after"].map((ps) => { const cs = getComputedStyle(el, ps); return cs.content !== "none" && cs.position === "absolute" ? parseFloat(cs.height) || 0 : 0; }));
      const clippedAway = (box) => { if (!box) return false; const r = box.getBoundingClientRect(), cs = getComputedStyle(box); return r.width <= 1 && r.height <= 1 && cs.overflow === "hidden" && cs.clipPath === "inset(50%)"; };
      const all = [...document.querySelectorAll(ctl)].filter((el) => shown(el) && !clippedAway(el.closest(${JSON.stringify(FINGER_ELSEWHERE)})) && !(el.closest(${JSON.stringify(FINGER_SHELL)}) && !el.closest("[role=dialog], [role=menu]")) && !el.closest("[aria-hidden=true], [inert]"));
      const seen = new Set();
      const say = (el, why) => { const k = name(el).replace(/ ".*/, "") + " " + why.replace(/[0-9]+/g, ""); if (seen.has(k)) return; seen.add(k); problems.push(why + ": " + name(el) + (el.title || el.ariaLabel ? " (" + (el.title || el.ariaLabel) + ")" : "") + " in " + name(el.parentElement).replace(/ ".*/, "")); };
      const scrollers = [document.scrollingElement, ...document.querySelectorAll("*")].filter((x) => x && (x.scrollHeight > x.clientHeight || x.scrollWidth > x.clientWidth)).map((x) => [x, x.scrollTop, x.scrollLeft]);
      const mine = (el, at) => !!at && (at === el || el.contains(at));
      if (!all.length) problems.push("a finger's size: no controls on the page to measure");
      for (const el of all) {
        const h = claim(el), own = el.getBoundingClientRect().height;
        if (h < 35.5) { say(el, "under 36px tall for a finger at " + Math.round(h) + "px"); continue; }
        el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        const r = el.getBoundingClientRect(), mid = (r.top + r.bottom) / 2, x = Math.min(Math.max((r.left + r.right) / 2, 1), vw - 1);
        const atMid = document.elementFromPoint(x, mid);
        if (!mine(el, atMid)) { if (!overlay(atMid, el)) say(el, "its middle is covered by " + name(atMid)); continue; }
        for (const [edge, y] of [["top", mid - Math.min(h, 36) / 2 + 2], ["bottom", mid + Math.min(h, 36) / 2 - 2]]) {
          const at = document.elementFromPoint(x, y);
          if (mine(el, at) || overlay(at, el)) continue;
          const other = at?.closest(ctl);
          if (other) say(el, "its 36px tap area's " + edge + " goes to another control, " + name(other) + ", at " + Math.round(h) + "px");
          else say(el, "its 36px tap area's " + edge + " is cut off (" + name(at) + " there) at " + Math.round(own) + "px");
        }
      }
      for (const [x, t, l] of scrollers) { x.scrollTop = t; x.scrollLeft = l; }
    }
    if (c.kind === "sameHeight") {
      if (all.length < 2) problems.push(c.what + ": not all on the page");
      const h = all.map((el) => el.getBoundingClientRect().height);
      if (Math.max(...h) - Math.min(...h) > 1) problems.push(c.what + ": not one height (" + all.map((el, i) => name(el).split(" ")[0] + " " + Math.round(h[i])).join(", ") + ")");
    }
    if (c.kind === "noLeadingDot") { // (none folded at this width: nothing to check)
      let bad = null;
      for (const el of all) {
        let prev = null;
        const walk = (node) => { for (const k of node.childNodes) { if (bad) return; if (k.nodeType === 1) { if (shown(k)) walk(k); } else if (k.nodeType === 3) for (let i = 0; i < k.textContent.length; i++) {
          const ch = k.textContent[i]; if (!ch.trim()) continue;
          const rg = document.createRange(); rg.setStart(k, i); rg.setEnd(k, i + 1); const b = rg.getBoundingClientRect();
          if (!b.width) continue;
          if (ch === "·" && prev && b.top > prev.top + 2) { bad = el; return; }
          prev = b;
        } } };
        walk(el);
        if (bad) break;
      }
      if (bad) problems.push(c.what + ": a line starts with a dot, e.g. " + name(bad));
    }
    if (c.kind === "reachable") {
      if (all.length !== c.n) problems.push(c.what + ": " + all.length + " shown, not " + c.n);
      const inside = (r) => r.left >= -1 && r.right <= vw + 1;
      const strip = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === "auto" || o === "scroll") return p; } return null; };
      const bad = all.filter((el) => { if (inside(el.getBoundingClientRect())) return false; const s = strip(el); return !s || !inside(s.getBoundingClientRect()); });
      if (bad.length) problems.push(c.what + ": " + bad.length + " out of reach, e.g. " + name(bad[0]) + " at " + Math.round(bad[0].getBoundingClientRect().left) + " to " + Math.round(bad[0].getBoundingClientRect().right) + " of " + vw);
    }
    if (c.kind === "inRows") {
      if (!all.length) problems.push(c.what + ": none on the page");
      for (const box of all) {
        const rs = c.rows.map((row) => row.map((q) => { const el = [...box.querySelectorAll(q)].find(shown); return el ? el.getBoundingClientRect() : null; }));
        if (rs.flat().some((r) => !r)) { problems.push(c.what + ": not all on the page (" + c.rows.map((row, i) => row.filter((_, j) => !rs[i][j]).join(", ")).filter(Boolean).join(", ") + ")"); continue; }
        const at = rs.map((row) => row.map((r) => Math.round(r.left) + "," + Math.round(r.top)).join(" ")).join(" / ");
        for (const [i, row] of rs.entries()) {
          if (Math.abs(row[0].left - rs[0][0].left) > 1) problems.push(c.what + ": row " + (i + 1) + " starts elsewhere (" + at + ")");
          if (i && row.some((r) => r.top < Math.max(...rs[i - 1].map((x) => x.bottom)) - 1)) problems.push(c.what + ": row " + (i + 1) + " isn't under row " + i + " (" + at + ")");
          for (let j = 1; j < row.length; j++) if (row[j].left < row[j - 1].right - 1 || Math.min(row[j].bottom, row[j - 1].bottom) - Math.max(row[j].top, row[j - 1].top) < 2) problems.push(c.what + ": row " + (i + 1) + " isn't side by side (" + at + ")");
        }
      }
    }
    if (c.kind === "tabsWhole" || c.kind === "setStrip") {
      let strips = all;
      if (c.kind === "setStrip") {
        strips = [...document.querySelectorAll(".set-tabs")].filter(shown);
        const side = [...document.querySelectorAll(".side")].find(shown), menu = side && vw > 700 && !document.querySelector(".main").classList.contains("side-hidden");
        if (menu && strips.length) { problems.push("Settings' tab strip: shown beside the side panel's same menu"); continue; }
        if (!menu && !strips.length) { problems.push("Settings' tab strip: not shown with the side panel closed"); continue; }
      } else if (!all.length) problems.push(c.what + ": none on the page");
      for (const strip of strips) {
        const sr = strip.getBoundingClientRect(), cs = getComputedStyle(strip), mask = (cs.maskImage && cs.maskImage !== "none") || (cs.webkitMaskImage && cs.webkitMaskImage !== "none");
        const tabs = [...strip.children].filter(shown);
        const cut = tabs.filter((b) => { const r = b.getBoundingClientRect(); return r.right > sr.left + 1 && r.left < sr.right - 1 && (r.left < sr.left - 1 || r.right > sr.right + 1); });
        const own = tabs.filter((b) => b.scrollWidth > b.clientWidth + 1);
        if ((cut.length || strip.scrollWidth > strip.clientWidth + 1) && !mask) problems.push((c.what ?? "Settings' tab strip") + ": cut with no fade, e.g. " + name(cut[0] ?? tabs.at(-1)) + " (" + strip.clientWidth + " of " + strip.scrollWidth + "px)");
        if (own.length) problems.push((c.what ?? "Settings' tab strip") + ": a tab's own words cut, " + name(own[0]));
      }
    }
    if (c.kind === "sameTop") {
      if (all.length < 2) problems.push(c.what + ": not all on the page");
      const tops = all.map((el) => el.getBoundingClientRect().top);
      if (Math.max(...tops) - Math.min(...tops) > 1) problems.push(c.what + ": not on one line (" + tops.map(Math.round).join(", ") + ")");
    }
    if (c.kind === "evenLines") {
      if (!all.length) problems.push(c.what + ": none on the page");
      for (const el of all) {
        const tops = new Set(), walk = (n) => { for (const k of n.childNodes) { if (k.nodeType === 3 && k.textContent.trim()) { const rg = document.createRange(); rg.selectNodeContents(k); for (const b of rg.getClientRects()) if (b.width > 0) tops.add(Math.round(b.top)); } else if (k.nodeType === 1 && shown(k) && !k.matches("button, .btn")) walk(k); } };
        walk(el);
        const t = [...tops].sort((a, b) => a - b), px = px0(el), gaps = t.slice(1).map((v, i) => v - t[i]).filter((g) => g > 2);
        if (gaps.some((g) => g > px * 1.8)) problems.push(c.what + ": a line " + Math.max(...gaps) + "px under the one before (words " + Math.round(px) + "px), " + name(el));
      }
    }
    if (c.kind === "tickBeside") {
      if (!all.length) problems.push(c.what + ": none on the page");
      for (const label of all) {
        const box = label.querySelector("input[type=checkbox]")?.getBoundingClientRect();
        const text = [...label.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
        if (!box || !text) { problems.push(c.what + ": no tick box or no words, " + name(label)); continue; }
        const rg = document.createRange(); rg.selectNodeContents(text); const first = [...rg.getClientRects()].find((b) => b.width > 0);
        if (!first || Math.min(box.bottom, first.bottom) - Math.max(box.top, first.top) < 2 || box.right > first.left + 1) problems.push(c.what + ": the tick box isn't beside its words, " + name(label));
      }
    }
    if (c.kind === "stickyWhole") {
      const bar = all[0];
      if (!bar) { problems.push(c.what + ": not on the page"); continue; }
      let sc = bar.parentElement; while (sc && !(/auto|scroll/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight)) sc = sc.parentElement;
      const bg = getComputedStyle(bar).backgroundColor, alpha = /rgba?\(([^)]+)\)/.exec(bg)?.[1].split(",")[3];
      if (alpha !== undefined && parseFloat(alpha) < 1) problems.push(c.what + ": see-through (" + bg + ")");
      if (!sc) continue; // nothing scrolls: nothing to slide under
      const was = sc.scrollTop, top = sc.getBoundingClientRect().top + sc.clientTop;
      for (let y = 0; y <= sc.scrollHeight - sc.clientHeight + 40; y += 24) {
        sc.scrollTop = y;
        const r = bar.getBoundingClientRect();
        if (r.bottom > top + 1 && r.top < top - 1) { problems.push(c.what + ": part way out of the top (" + Math.round(top - r.top) + " of " + Math.round(r.height) + "px cut) at " + sc.scrollTop + "px down"); break; }
      }
      sc.scrollTop = was;
    }
  }
  return problems;
})`;

// ---- the pages ----
type View = {
  name: string; view: string; tab?: string; demo?: boolean; patch?: Record<string, unknown>; ready: string; ipad: Check[]; desktop: Check[];
  path?: string; // opened by this link instead of ?view=…
  act?: string; acted?: string; // once loaded: something done on the page (an expression that clicks), and what says it's done
  hover?: string; // with a mouse: what the pointer rests on while it's measured
  mini?: boolean; // held on an iPad mini (744×1133, the side panel open) too
  slow?: string; // a request (its path) the page gets 4 s late: what "ready" must not depend on by luck
};
// (every page, with a finger: a control under 36px tall fails it, wherever it is on the page)
const FINGER: Check = { kind: "fingerSize", touch: true };
const statBoxes = (sel: string, what: string): Check => ({ kind: "evenRows", sel, min: 180, what });
const STUDIO_OPTIONS = ".studio .stu-bar button[aria-haspopup=dialog]"; // the prompt bar's Options
const allThOneLine: Check = { kind: "oneLine", sel: ".page table.table thead th", what: "column headings" };
// the three seeded invoices, each in its row with its client, its number and date kept, and every sort in reach
// (an account says when its balance was updated, that it's kept by hand, or that nobody knows how old it is: never nothing)
const ACCOUNT_DATED = ["updated ", "kept by hand", "no update date"];
const INVOICES_READY = `document.querySelectorAll(".page tbody tr").length >= 3 && /outstanding.*paid this year/.test(document.querySelector(".page .page-head")?.innerText.replace(/\\s+/g, " ") ?? "")`;
const INVOICE_ROWS: Check[] = [
  { kind: "rowsShow", sel: ".page tbody tr", cell: "td:nth-child(2)", anyOf: ["Lakeside Dental", "Harborview Bakery and Cafe", "Northgate Plumbing & Drain Co."], what: "the client" },
  { kind: "folds", sel: ".page tbody tr", cols: [1, 4], what: "the number and the date issued" },
  { kind: "foldedClean", sel: ".page tbody .folded", what: "an invoice's folded line" },
  { kind: "onScreen", sel: ".page tbody tr > td:nth-child(6)", what: "Amount" },
  { kind: "sorts", sel: ".page table.table", labels: ["Number", "Client", "Status", "Issued", "Due", "Amount"], what: "Invoices' sorts" },
];
const CHAT_HEAD = ".chat-float-host > .studio-top";
// (ready: the chat box, the chat's ⋯ menu, and the agent in: the quiet line under the title starts with their name, which
// comes with the roster. The menu alone is there from the link: see the test of a late roster below)
const CHAT_READY = `document.querySelector(".composer-bar") && document.querySelector('${CHAT_HEAD} [aria-label="More for this chat"]') && /\\S/.test(document.querySelector("${CHAT_HEAD} .tool-sub")?.innerText ?? "")`;
const CHAT_HEAD_OK: Check[] = [
  { kind: "oneLine", sel: `${CHAT_HEAD} .tool-title`, what: "the chat's title" },
  { kind: "titleChars", sel: `${CHAT_HEAD} .tool-title`, min: 16, what: "the chat's title" },
  { kind: "onScreen", sel: `${CHAT_HEAD} button`, what: "the header's buttons" },
  { kind: "noOverlap", sel: CHAT_HEAD, what: "the names against the header's buttons" },
  { kind: "tapTargets", touch: true, sel: `${CHAT_HEAD} > button, ${CHAT_HEAD} > span button`, min: 36, what: "the header's buttons" },
];
const CHAT_BOX: Check[] = [
  { kind: "atRight", sel: ".crew-composer .composer-actions", of: ".composer-bar", what: "Send" },
];
// a draft long enough for the chat box's Expand toggle (useComposerGrow, src/components/ChatFloat.tsx), typed as React
// hears it (the field's own value setter, then an input event)
const LONG_DRAFT = (field: string) => `const t = document.querySelector(${JSON.stringify(field)}); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, ${JSON.stringify(Array.from({ length: 9 }, (_, i) => `Line ${i + 1} of the shed notes: the door, the siding, the hasp and the roof screws, in that order.`).join("\n"))}); t.dispatchEvent(new Event("input", { bubbles: true }))`;
const EXPAND_CLEAR = (box: string): Check => ({ kind: "clearCorner", sel: `${box} .composer-expand-btn`, field: "textarea", what: "the chat box's Expand toggle" });
const CHAT_ONE_ROW: Check = { kind: "oneRow", sel: CHAT_HEAD, what: "the chat's header" };
// a project's page: the Garden Shed card on Projects, opened (then, with go, a tab or a task pressed once its tasks are in)
const SHED_CARD = `[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Garden Shed")`;
const SHED_LOADED = `document.querySelector(".pc-tasks .pc-task") && document.querySelector(".lo-card .lo-meta")`;
const openShed = (go = "") => `${SHED_CARD}.click(); const go = () => { if (!(${SHED_LOADED})) return setTimeout(go, 100); ${go} }; setTimeout(go, 100)`;
const SHED_TASK = `document.querySelector(".pc-task-open").click();`;
const SHED_CHECKS = `[...document.querySelectorAll(".pj-page [role=tab]")].find((t) => t.textContent.startsWith("Checks")).click();`;
// a song's title and its line get most of the row, never its state (Status once took nearly half on an iPad)
const COMMAND_READY = `[...document.querySelectorAll(".page .sec")].some((s) => /next video/i.test(s.innerText)) && document.querySelector(".page .need > .row-acts [aria-label='Put away']")`;
const MU_TITLE_ROOM: Check = { kind: "rowShare", sel: ".mu-song", a: ".list-row-main", b: ".mu-state", what: "a song's title beside its state" };
// Pages: opened from its start page by the same event a mention sends (src/views/pages/index.tsx), then, once the
// database has drawn its view tabs, something done in it (a view picked, a row opened)
const PG_HOME = `document.querySelector(".pg-home .pg-home-card")`;
const pgOpen = (id: string, then = "") => `window.dispatchEvent(new CustomEvent("pg:open", { detail: ${JSON.stringify(id)} }))` +
  (then ? `; const go = () => { if (!document.querySelector(".pg-page .pg-view-tab")) return setTimeout(go, 50); ${then} }; setTimeout(go, 50)` : "");
const pgTab = (name: string) => `[...document.querySelectorAll(".pg-page .pg-view-tab")].find((t) => t.innerText.includes(${JSON.stringify(name)})).click()`;
const PG_VIEWS: Check = { kind: "tabsWhole", sel: ".pg-page .pg-views", what: "a database's view tabs" };
const PG_BAR: Check = { kind: "oneRow", sel: ".pg-page .pg-db-bar", what: "the view tabs beside the search, the filters and New" };
const PAGES: View[] = [
  { name: "Finance → Transactions", view: "finance", tab: "transactions", ready: `document.querySelectorAll(".page tbody tr").length >= 40`,
    ipad: [
      { kind: "onScreen", sel: ".page tbody tr > td:last-child", what: "Amount" },
      { kind: "oneLine", sel: ".page tbody tr > td:last-child", what: "an amount" }, // ("−" alone above "$1,500.00" beside a long category)
      { kind: "onScreen", sel: ".page tbody tr > td:first-child", what: "Date" },
      { kind: "folds", sel: ".page tbody tr", cols: [3, 4], what: "the category and the account" },
      { kind: "foldedClean", sel: ".page tbody .folded", what: "a transaction's folded line" },
    ],
    desktop: [{ kind: "columns", sel: ".page table.table", n: 5, what: "Transactions" }] },
  // Bills and Accounts are rows, not tables: the name, one line under it (when, how often, which account, how sure), the amount
  { name: "Finance → Bills", view: "finance", tab: "bills", ready: `document.querySelectorAll(".page .list-row").length >= 7`,
    ipad: [
      { kind: "onScreen", sel: ".page .list-row > .fin-num", what: "the amount expected" },
      { kind: "onScreen", sel: ".page .list-row .list-row-title", what: "who it's to" },
      { kind: "foldedClean", sel: ".page .list-row .list-row-meta", what: "a bill's line" },
    ],
    desktop: [{ kind: "onScreen", sel: ".page .list-row > .fin-num", what: "the amount expected" }] },
  { name: "Finance → Accounts", view: "finance", tab: "accounts", ready: `document.querySelectorAll(".page .list-row").length >= 6`,
    ipad: [
      { kind: "onScreen", sel: ".page .list-row > .fin-num", what: "Balance" },
      { kind: "onScreen", sel: ".page .list-row .row-acts .btn", what: "Hide" },
      { kind: "rowsShow", sel: ".page .list-row", anyOf: ACCOUNT_DATED, what: "when it was updated" },
      { kind: "foldedClean", sel: ".page .list-row .list-row-meta", what: "an account's line" },
    ],
    desktop: [{ kind: "rowsShow", sel: ".page .list-row", anyOf: ACCOUNT_DATED, what: "when it was updated" }] },
  // Manual account's form: five fields and two buttons, all on screen wherever it's opened (an 11-inch upright had 436px
  // of page for 440px of fixed columns); on a desktop the one row it always was
  { name: "Finance → Accounts, the Manual account form open", view: "finance", tab: "accounts", ready: `document.querySelectorAll(".page .list-row").length >= 6`,
    act: `[...document.querySelectorAll(".page .btn")].find((b) => /manual account/i.test(b.innerText)).click()`, acted: `document.querySelector(".page .panel-body label.field input")`,
    ipad: [
      { kind: "onScreen", sel: ".page .panel-body label.field", what: "a field" },
      { kind: "onScreen", sel: ".page .panel-body label.field .input, .page .panel-body label.field .select", what: "a field's box" },
      { kind: "onScreen", sel: ".page .panel-body .btn", what: "Save and Cancel" },
    ],
    desktop: [{ kind: "oneRow", sel: ".page .panel-body:has(> label.field)", what: "the form" }] },
  // (the history is rows: when, what came in, how many transactions; the file names wait behind the row)
  { name: "Finance → Import CSVs", view: "finance", tab: "import", ready: `document.querySelectorAll(".page .list-row").length >= 1`,
    ipad: [{ kind: "rowsShow", sel: ".page .list-row", anyOf: [" bills", " bill"], what: "the bills that came in" }, { kind: "rowsShow", sel: ".page .list-row", anyOf: ["new transaction"], what: "the new transactions" }],
    desktop: [{ kind: "rowsShow", sel: ".page .list-row", anyOf: ["new transaction"], what: "the new transactions" }] },
  // (its three numbers are one line under the title)
  { name: "Finance → Invoices", view: "finance", tab: "invoices", ready: INVOICES_READY,
    ipad: [{ kind: "onScreen", sel: ".page .page-head .page-sub:not(.help)", what: "Invoices' three numbers" }, allThOneLine, ...INVOICE_ROWS],
    desktop: [{ kind: "oneLine", sel: ".page .page-head .page-sub:not(.help)", what: "Invoices' three numbers" }, { kind: "columns", sel: ".page table.table", n: 6, what: "Invoices" }] },
  // a row picked: on a window over 1100 the preview takes 396px beside the table, so it folds on a desktop too
  { name: "Finance → Invoices, a row picked", view: "finance", tab: "invoices", ready: INVOICES_READY,
    act: `[...document.querySelectorAll(".page tbody tr")].find((r) => r.innerText.includes("Northgate")).click()`, acted: `document.querySelector(".page tbody tr.sel") && document.querySelector(".page .split")`,
    ipad: [...INVOICE_ROWS, { kind: "picked", sel: ".page tbody tr.sel", what: "the picked invoice" }],
    desktop: [] },
  { name: "Finance → Overview", view: "finance", tab: "overview", ready: `document.querySelectorAll(".page .stat").length >= 6 && document.querySelector(".page .fin-pair .list-row")`,
    ipad: [statBoxes(".page .grid.cols-3", "the six numbers"), { kind: "pair", a: "Bills · next 30 days", b: "Spending by category", min: 430 }],
    desktop: [{ kind: "perRow", sel: ".page .grid.cols-3", n: 3, what: "the six numbers" }, { kind: "sideBySide", labels: ["Bills · next 30 days", "Spending by category"] }] },
  { name: "Finance → Plan", view: "finance", tab: "plan", ready: `document.querySelectorAll(".page .plan-tile").length >= 4 && document.querySelectorAll(".page .plan-tiles > .stat:not(.plan-tile)").length >= 3`,
    ipad: [
      // (200 each: four in ~650 left 152, and every note wrapped; a long note may still wrap in a 2×2 on the 11-inch)
      { kind: "evenRows", sel: ".page .plan-tiles:has(> .plan-tile)", min: 200, what: "the four totals" },
      { kind: "evenRows", sel: ".page .plan-tiles:not(:has(> .plan-tile))", min: 240, what: "the goals" },
    ],
    desktop: [{ kind: "perRow", sel: ".page .plan-tiles:has(> .plan-tile)", n: 4, what: "the four totals" }, { kind: "perRow", sel: ".page .plan-tiles:not(:has(> .plan-tile))", n: 3, what: "the goals" }] },
  // (Overnight review: FIX, the message and Ask apollo, X and the arrow in one row squeezed the message into an 88px column
  // nine lines tall on a mini)
  { name: "Command", view: "command", demo: true, mini: true, ready: COMMAND_READY,
    // (Fleet is the side panel's list, on the page only while the panel is closed: its place there is measured below)
    ipad: [{ kind: "sideTwin", label: "Fleet" },
      { kind: "minWidth", sel: ".page .need:has(> .row-acts) .need-words", min: 280, what: "an Overnight Review message" },
      { kind: "atRight", sel: ".page .need > .row-acts:has([aria-label='Put away'])", of: ".need", before: ".need-go", what: "a review's Ask and Put away" }],
    desktop: [] },
  { name: "Content → Today", view: "content", demo: true, ready: `document.querySelectorAll(".page .moving-row").length >= 3`,
    // What Changed is this page's feed. Short clickable rows need a full 36px on iPad (FINGER below).
    // one column at every width: what needs you, then what changed, from one edge, and every title long enough to read
    // (three columns once cut them to "The Co…"). In Production is the side panel's list, on the page only without it.
    ipad: [
      { kind: "inRows", sel: ".content-today", rows: [[".page-head"], [".needs"], [".feed-list"]], what: "Today's parts" },
      { kind: "titleChars", sel: ".content-today .list-row-title", min: 24, what: "a title on Today" },
    ],
    desktop: [{ kind: "inRows", sel: ".content-today", rows: [[".page-head"], [".needs"], [".feed-list"]], what: "Today's parts" }] },
  // ---- the second pass: the other pages Neon's iPad review flagged ----
  { name: "Library", view: "library", demo: true, ready: `document.querySelectorAll(".studio-grid .tile").length >= 4`,
    ipad: [
      { kind: "noOverlap", sel: ".studio-top", what: "Library's top row" },
      { kind: "onScreen", sel: ".studio-top label.btn", what: "Add files" },
      { kind: "minWidth", sel: ".studio-top input.input", min: 180, what: "the search box" },
    ],
    desktop: [{ kind: "oneRow", sel: ".studio-top", what: "Library's top row" }] },
  { name: "Music", view: "music", demo: true, mini: true, ready: `document.querySelectorAll(".mu-song").length >= 8`,
    ipad: [
      { kind: "selectFits", sel: ".mu-bar select", what: "the All songs picker" },
      { kind: "onScreen", sel: ".mu-song .list-row-title", what: "Title" },
      { kind: "onScreen", sel: ".mu-song .mu-state", what: "a song's state" },
      { kind: "onScreen", sel: ".mu-song .row-acts button", what: "a song's menu" },
      { kind: "noLeadingDot", sel: ".mu-song .list-row-meta", what: "a song's line" },
      { kind: "tapTargets", touch: true, sel: ".mu-song .mu-state, .mu-song .row-acts button", min: 36, what: "a song's state and menu" },
      { kind: "sameHeight", sel: ".mu-bar select, .mu-bar .mu-search .input", what: "All songs and Find a song" },
      MU_TITLE_ROOM,
    ],
    desktop: [{ kind: "onScreen", sel: ".mu-song .list-row-title", what: "Title" }, { kind: "oneRow", sel: ".mu-bar", what: "Find a song beside All songs" }, MU_TITLE_ROOM] },
  // a real list (not demo mode's): a long title, and a waiting and a failed song written without a number or an artist
  { name: "Music, a long title and songs with tags missing", view: "music", mini: true, ready: `document.querySelectorAll(".mu-song").length >= 5`,
    ipad: [
      { kind: "onScreen", sel: ".mu-song .mu-state", what: "a song's state" },
      { kind: "onScreen", sel: ".mu-song .row-acts button", what: "a song's menu" },
      { kind: "noWords", sel: ".mu-song", words: ["undefined"], what: "a song's row" },
      MU_TITLE_ROOM,
    ],
    desktop: [{ kind: "noWords", sel: ".mu-song", words: ["undefined"], what: "a song's row" }, MU_TITLE_ROOM] },
  // the Market (the catalog, 2026-12-06): the sample catalog's cards, each card's buttons on screen
  { name: "Market", view: "market", demo: true, mini: true, ready: `document.querySelectorAll(".cat-grid .cat-name").length >= 2`,
    ipad: [{ kind: "onScreen", sel: ".cat-grid .cat-name", what: "a card's name" }, { kind: "onScreen", sel: ".cat-card-foot > :is(.btn, .icon-btn)", what: "a card's buttons" }, { kind: "onScreen", sel: ".cat-head .seg", what: "the page's filter" }, { kind: "onScreen", sel: ".cat-head .cat-search", what: "the page's search" }, { kind: "onScreen", sel: ".cat-head .page-actions button", what: "the page's buttons" }],
    desktop: [{ kind: "oneRow", sel: ".cat-head .page-head-row", what: "the Market's name, tabs, search and buttons" }] },
  { name: "Settings → Sidebar", view: "settings", demo: true, patch: { settingsPage: "sidebar" }, ready: `document.querySelectorAll(".set-nav-cols .set-nav-row").length >= 6`,
    ipad: [{ kind: "onScreen", sel: ".set-nav-cols .set-nav-row", what: "a sidebar row" }, { kind: "onScreen", sel: ".set-nav-cols .set-nav-row .row-acts button", what: "a row's buttons" }],
    desktop: [{ kind: "oneRow", sel: ".set-nav-cols", what: "Top group beside Bottom group" }] },
  { name: "Settings → Sign-ins", view: "settings", demo: true, patch: { settingsPage: "signins" }, ready: `document.querySelectorAll(".signins .set-row").length >= 6`,
    ipad: [
      // one list: each account a row, its menu (or Connect a computer's button) at the right, its words beside it
      { kind: "onScreen", sel: ".signins .set-row", what: "an account's row" },
      { kind: "onScreen", sel: ".signins .set-row .set-ctl button", what: "an account's buttons" },
      { kind: "notCut", sel: ".signins .set-row-text", what: "an account's words" },
    ],
    desktop: [] },
  // three buttons beside the version's words (flex: none, in a row that never wrapped) ran off an 11-inch upright and a
  // mini and slid the whole page sideways, with "Bruce Works OS" three lines tall beside them
  { name: "Settings → Updates, two updates ready", view: "settings", patch: { settingsPage: "updates" }, mini: true,
    ready: `[...document.querySelectorAll(".set-panel .btn")].some((b) => /update now/i.test(b.innerText))`,
    ipad: [
      { kind: "onScreen", sel: ".set-panel .set-ctl .btn, .set-panel .set-ctl .seg button", what: "Changelog, Check for updates, Update now and the track" },
      { kind: "oneLine", sel: ".set-panel > .set-row:first-child .set-label > span:first-child", what: "the OS's name" },
    ],
    desktop: [{ kind: "oneRow", sel: ".set-panel > .set-row:first-child", what: "the version's words beside its buttons" }] },
  // a Crew chat's header: tools beside the title once squeezed it into a column one word wide on an 11-inch upright
  // ("S…") and ran off a mini's edge. It's the names, one call button and one ⋯ menu now
  { name: "Crew chat, a long title", view: "agents", path: "/?crew=chat&profile=default&session=shed-chat", mini: true, ready: CHAT_READY, ipad: [...CHAT_HEAD_OK, ...CHAT_BOX],
    desktop: [CHAT_ONE_ROW] },
  // a long draft: the chat box's corner Expand toggle shows (from main's composer work, shared by Crew chat and Rooms).
  // It was 26px with a finger (23.4 real points with the fit on); it's a finger's size, and clear of the text
  { name: "Crew chat, a long draft", view: "agents", path: "/?crew=chat&profile=default&session=shed-chat", mini: true, ready: CHAT_READY,
    act: LONG_DRAFT(".crew-composer textarea"), acted: `document.querySelector(".crew-composer .composer-expand-btn")`,
    ipad: [EXPAND_CLEAR(".crew-composer")], desktop: [] },
  { name: "Crew chat, a project's chat", view: "agents", path: "/?crew=chat&profile=default&session=shed_project_chat", mini: true, ready: `${CHAT_READY} && document.querySelector("${CHAT_HEAD} .lo-open")`, ipad: CHAT_HEAD_OK, desktop: [CHAT_ONE_ROW] },
  { name: "Studio → Images", view: "studio", demo: true, patch: { studioMode: "generate" }, ready: `document.querySelector(".studio-top .studio-mode") && document.querySelectorAll(".composer-bar .btn").length >= 4`,
    ipad: [
      { kind: "noOverlap", sel: ".studio-top", what: "Studio's top row" },
      { kind: "onScreen", sel: ".studio-top button", what: "a button in Studio's top row" },
      // (the modes are the side panel's list, and a strip in the top row when that panel is closed)
      { kind: "oneLine", sel: ".studio-top .studio-mode button, .main > .side .row .ellipsis", what: "a mode's name" },
      { kind: "onScreen", sel: ".composer-bar button", what: "the prompt bar's controls" },
      { kind: "atRight", sel: ".studio .composer-actions", of: ".composer-bar", what: "Enhance and Make it" },
    ],
    desktop: [{ kind: "oneRow", sel: ".studio-top", what: "Studio's top row" }] },
  // the prompt bar's one Options box: every choice inside it, whole
  { name: "Studio → Images, its options open", view: "studio", demo: true, patch: { studioMode: "generate" }, ready: `document.querySelector("${STUDIO_OPTIONS}")`,
    act: `document.querySelector("${STUDIO_OPTIONS}").click()`, acted: `document.querySelectorAll(".pop-form select").length >= 4`,
    ipad: [
      { kind: "onScreen", sel: ".pop-form select, .pop-form .seg button", what: "a choice in Options" },
      { kind: "selectFits", sel: ".pop-form select", what: "a picker in Options" },
    ],
    desktop: [{ kind: "onScreen", sel: ".pop-form select, .pop-form .seg button", what: "a choice in Options" }] },
  // Voice's and Image Tools' boxes: every control a finger's size (FINGER measures the real tap)
  { name: "Studio → Voice", view: "studio", demo: true, patch: { studioMode: "voice" }, ready: `document.querySelector(".maker textarea") && document.querySelectorAll(".maker .composer-bar .btn").length >= 2`,
    ipad: [{ kind: "onScreen", sel: ".maker .composer-bar button", what: "the voice, how to say it, and Speak it" }], desktop: [] },
  { name: "Studio → Image Tools", view: "studio", demo: true, patch: { studioMode: "tools" }, ready: `document.querySelectorAll(".tools-settings input").length >= 2`,
    ipad: [{ kind: "onScreen", sel: ".tools-settings button, .tools-settings input", what: "a tool's settings" }], desktop: [] },
  { name: "Crew → Agents", view: "agents", demo: true, patch: { crewMode: "agents" }, ready: `document.querySelectorAll(".page .ag-card .ag-last").length >= 5 && document.querySelectorAll(".ag-kind").length >= 4`,
    ipad: [{ kind: "minWidth", sel: ".page .ag-card", min: 260, what: "an agent's card" }, { kind: "oneLine", sel: ".page .ag-name", what: "an agent's name" }],
    desktop: [{ kind: "perRow", sel: ".page .ag-cards", n: 3, what: "the agents' cards" }] },
  // Crew's other tabs, laid out by the room the page has (src/views/crew/crew.css)
  { name: "Crew → Saved", view: "agents", demo: true, patch: { crewMode: "saved" }, ready: `document.querySelector(".sv-paste input") && document.querySelectorAll(".sv-item").length >= 3`,
    ipad: [{ kind: "onScreen", sel: ".sv-paste button, .sv-paste input", what: "where a link goes" }], desktop: [{ kind: "oneRow", sel: ".sv-paste", what: "the link and Save" }] },
  { name: "Crew → Updates", view: "agents", demo: true, patch: { crewMode: "updates" }, ready: `document.querySelectorAll(".up-title").length >= 3`, ipad: [], desktop: [] },
  { name: "Crew → Schedules", view: "agents", demo: true, patch: { crewMode: "schedules" }, ready: `document.querySelectorAll(".sc-day-row").length >= 3`, ipad: [], desktop: [] },
  { name: "Family → Month", view: "family", demo: true, ready: `document.querySelectorAll(".fam-month .fam-ev").length >= 5`,
    // (a day with something short on it is the one picked: its name is a button, 18px tall until 2026-12-31, and it was
    // only ever measured when the machine's day and the made-up family's weren't the same)
    act: `[...document.querySelectorAll(".fam-month .fam-cell")].find((c) => c.textContent.includes("Swim lesson")).click()`, acted: `!!document.querySelector(".fam-panel .fam-open")`,
    // (80: an event in a ~60px day was "4 PM S…"; too narrow for words, a day shows coloured bars and the day's list says what)
    ipad: [{ kind: "wideOrBar", sel: ".fam-month .fam-ev", min: 80, what: "an event in the month" }, { kind: "onScreen", sel: ".fam-panel", what: "the picked day's list" }],
    desktop: [{ kind: "wideOrBar", sel: ".fam-month .fam-ev", min: 80, needText: true, what: "an event in the month" }] },
  // a project's page: the tabs on one row, what waits, the tasks and where it was left off one under the other, all from
  // one edge (the tabs cut "FILES" mid-word once, the Updated line started with a dot, and the missing folders' notice
  // came apart into pieces with a wide gap between the lines)
  { name: "Project page, Garden Shed's Overview", view: "projects", ready: `!!${SHED_CARD}`, act: openShed(), acted: SHED_LOADED,
    ipad: [
      { kind: "inRows", sel: ".pj-page", rows: [[".page-head"], [".ptabs"], [".needs"], [".pc-tasks .panel"], [".lo-card .panel"]], what: "the page's parts" },
      { kind: "onScreen", sel: ".pc-task-form, .pc-task", what: "the tasks" },
      { kind: "tabsWhole", sel: ".pj-page > .ptabs", what: "the project's tabs" },
      { kind: "noLeadingDot", sel: ".lo-card .lo-meta", what: "Where we left off's Updated line" },
      { kind: "evenLines", sel: ".pj-page .needs .meta", what: "the missing folders' line" },
    ],
    desktop: [{ kind: "oneRow", sel: ".pj-page > .ptabs", what: "the project's tabs" }] },
  // a task opened: its note, who added it and its buttons under it
  { name: "Project page, a Garden Shed task opened", view: "projects", ready: `!!${SHED_CARD}`, act: openShed(SHED_TASK), acted: `${SHED_LOADED} && document.querySelector(".pc-tasks .pc-task-more")`,
    ipad: [{ kind: "onScreen", sel: ".pc-task-more .btn", what: "the task's buttons" }], desktop: [] },
  // Build Checks' filter bar sticks over its list and stays whole while it does
  { name: "Project page, Garden Shed's Checks", view: "projects", ready: `!!${SHED_CARD}`, act: openShed(SHED_CHECKS), acted: `document.querySelector(".checks-tools")`,
    ipad: [{ kind: "stickyWhole", sel: ".checks-tools", what: "Build Checks' filter bar" }], desktop: [] },
  // Settings' tab strip repeats the side panel's menu and was cut mid-word ("SIGN-", "TRAINI"); Phones' "If home can't
  // listen, use xAI" tick box sat on a line of its own above its words
  { name: "Settings → Appearance", view: "settings", patch: { settingsPage: "appearance" }, mini: true, ready: `document.querySelector(".set-panel")`,
    ipad: [{ kind: "setStrip" }], desktop: [] },
  { name: "Settings → Phones", view: "settings", patch: { settingsPage: "phones" }, ready: `document.querySelectorAll(".phones-settings .switch").length >= 3`,
    ipad: [{ kind: "setStrip" }], desktop: [] },
  { name: "Web → Sites", view: "browser", demo: true, patch: { webMode: "sites" }, ready: `/checked/i.test(document.querySelector(".page-head")?.innerText ?? "") && document.querySelector(".site-row")`,
    ipad: [{ kind: "oneLine", sel: ".page-head .page-sub:not(.help)", what: "Checked … ago" }, { kind: "onScreen", sel: ".page-head .page-actions .btn", what: "Check now" }, { kind: "onScreen", sel: ".site-row .row-acts button", what: "a site's menu" }],
    desktop: [{ kind: "oneLine", sel: ".page-head .page-sub:not(.help)", what: "Checked … ago" }] },
  // ---- Pages (demo mode's made-up workspace, src/lib/demo-pages.ts; the iPad pass, 2026-12-07) ----
  // a page of blocks: a block's grip (its menu: turn into, duplicate, move, delete) only showed on hover, so a finger
  // never saw it; on a mini (744, the phone's rules from 760 down) it wasn't there at all. With a finger each block's
  // grip is 36 tall, so the blocks are 36 apart (they were 31: a grip's lower edge took the tap meant for the next one)
  { name: "Pages → a page of blocks", view: "pages", demo: true, mini: true, ready: PG_HOME, act: pgOpen("dmstart00001"), acted: `document.querySelector(".pg-page .pg-blocks .t-callout")`,
    ipad: [{ kind: "onScreen", sel: ".pg-page .pg-blk > .pg-handle .pg-grip", what: "a block's grip (its menu)" }],
    desktop: [{ kind: "oneRow", sel: ".pg-page .pg-blk > .pg-handle", what: "a block's + and grip" }] },
  // a database's view tabs shared a row with the search, the filters and New, and gave way to them: on a 13-inch upright
  // the open tab (By status) was cut to its icon, on a mini (Calendar) gone. The tabs keep their row and the tools go
  // under them when both don't fit; the table and the board slide inside their own box
  { name: "Pages → a database as a table", view: "pages", demo: true, mini: true, ready: PG_HOME, act: pgOpen("dmassign0001"), acted: `document.querySelectorAll(".pg-page .pg-table tbody tr").length >= 8`,
    ipad: [PG_VIEWS, { kind: "onScreen", sel: ".pg-page .pg-db-tools > .btn:last-child", what: "New" }], desktop: [PG_BAR] },
  { name: "Pages → a database as a board", view: "pages", demo: true, mini: true, ready: PG_HOME, act: pgOpen("dmassign0001", pgTab("By status")), acted: `document.querySelector(".pg-page .pg-board .pg-card")`,
    ipad: [PG_VIEWS], desktop: [PG_BAR] },
  { name: "Pages → a database as a calendar", view: "pages", demo: true, mini: true, ready: PG_HOME, act: pgOpen("dmassign0001", pgTab("Calendar")), acted: `document.querySelector(".pg-page .pg-cal .pg-day .pg-ev")`,
    ipad: [PG_VIEWS, { kind: "onScreen", sel: ".pg-page .pg-cal", what: "the month" }], desktop: [PG_BAR] },
  { name: "Pages → a database as a gallery", view: "pages", demo: true, ready: PG_HOME, act: pgOpen("dmreading001"), acted: `document.querySelector(".pg-page .pg-gallery .pg-gcard")`,
    ipad: [PG_VIEWS], desktop: [PG_BAR] },
  { name: "Pages → a database as a list", view: "pages", demo: true, ready: PG_HOME, act: pgOpen("dmreading001", pgTab("List")), acted: `document.querySelector(".pg-page .pg-listv .pg-li")`,
    ipad: [PG_VIEWS], desktop: [PG_BAR] },
  { name: "Pages → a page with databases in it", view: "pages", demo: true, mini: true, ready: PG_HOME, act: pgOpen("dmfallterm01"), acted: `document.querySelectorAll(".pg-page .pg-db.inline .pg-table tbody tr").length >= 8`,
    ipad: [PG_VIEWS], desktop: [] },
  // a row opened beside its database (the peek): wholly in the window, its properties a finger's size (measured once
  // it has slid in)
  { name: "Pages → a row opened beside its database", view: "pages", demo: true, mini: true, ready: PG_HOME, act: pgOpen("dmassign0001", `document.querySelector(".pg-page .pg-open").click()`), acted: `document.querySelector(".pg-peek .pg-props .pg-prop") && !document.querySelector(".pg-peek").getAnimations().length`,
    ipad: [{ kind: "onScreen", sel: ".pg-peek", what: "the row beside its database" }], desktop: [] },
  // the start page, and the page tree in the side panel with a page opened in it (its arrows were 18 tall)
  { name: "Pages → the start page and the page tree", view: "pages", demo: true, mini: true, ready: PG_HOME,
    act: `const r = [...document.querySelectorAll(".pg-tree-row")].find((x) => x.innerText.includes("Fall term")); if (!r.querySelector(".pg-tw.open")) r.querySelector(".pg-tw").click()`,
    acted: `[...document.querySelectorAll(".pg-tree-row")].some((x) => x.innerText.includes("Assignments"))`, ipad: [], desktop: [] },
  // ---- the pages a finger's size (FINGER) also walks: demo mode's kitchen, a room, Phones, the first-run walkthrough ----
  // the clean-out's things with a fullness meter and three answers crushed their words into a 67px strip on an 11-inch
  // sideways; on a 13-inch upright the page split in two ~350px columns, the weeks ending early beside a long empty
  // stretch while the list and the house were squeezed in the other
  { name: "Family → Kitchen", view: "family", path: "/?family=kitchen", demo: true, ready: `document.querySelector(".kit .kit-clean .kit-clean-line") && document.querySelector(".kit .kit-staple")`,
    ipad: [
      { kind: "minWidth", sel: ".kit-clean-line > .list-row-main", min: 180, what: "a clean-out thing's words" },
      { kind: "colsRoom", sel: ".kit-cols > .kit-col", min: 440, what: "Kitchen's two columns" },
    ],
    desktop: [{ kind: "oneRow", sel: ".kit-cols", what: "the weeks beside the list and the house" },
      // a clean-out thing's answers beside its words with a mouse (how full it is waits in its ⋯ menu)
      { kind: "inRows", sel: ".kit-clean-line", rows: [[".list-row-main", ":scope > .btn", ":scope > .icon-btn"]], what: "a clean-out thing's answers beside its words" }] },
  // a room's chat box: Send once wrapped alone to the left of a second line on an 11-inch upright
  { name: "Crew room", view: "agents", patch: { crewMode: "room", crewRoom: "shelf-room" }, mini: true, ready: `document.querySelector(".room-top") && document.querySelector('.composer-bar [aria-label="Mention someone"]')`,
    ipad: [{ kind: "atRight", sel: ".room-composer .composer-bar > .btn.primary", of: ".composer-bar", what: "Send" }],
    desktop: [{ kind: "oneRow", sel: ".room-top", what: "the room's header" }] },
  { name: "Crew room, a long draft", view: "agents", patch: { crewMode: "room", crewRoom: "shelf-room" }, mini: true, ready: `document.querySelector(".room-top") && document.querySelector('.composer-bar [aria-label="Mention someone"]')`,
    act: LONG_DRAFT(".room-composer textarea"), acted: `document.querySelector(".room-composer .composer-expand-btn")`,
    ipad: [EXPAND_CLEAR(".room-composer")], desktop: [] },
  // who's in the room, behind its faces: Make lead, Remove and Add (an agent who isn't in it: Otto), a finger's size and
  // clear of each other, and how much one message can set off, whole, beside Send
  { name: "Crew room, who's in it", view: "agents", patch: { crewMode: "room", crewRoom: "shelf-room" }, mini: true, ready: `document.querySelector(".room-top") && document.querySelector('.composer-bar [aria-label="Mention someone"]')`,
    act: `document.querySelector(".room-faces").click()`, acted: `document.querySelector(".room-people .room-add")`,
    ipad: [
      { kind: "tapTargets", sel: ".room-people .btn, .room-people .icon-btn, .room-people .room-add", min: 36, what: "the members' buttons", touch: true },
      { kind: "notCut", sel: ".room-limits", what: "the room's limits line" },
    ],
    desktop: [{ kind: "notCut", sel: ".room-limits", what: "the room's limits line" }] },
  // everyone in the room (no Add): eight members, each with its lead and Remove buttons
  { name: "Crew room, all eight in it", view: "agents", patch: { crewMode: "room", crewRoom: "all-room" }, mini: true, ready: `document.querySelector(".room-top") && document.querySelector('.composer-bar [aria-label="Mention someone"]')`,
    act: `document.querySelector(".room-faces").click()`, acted: `document.querySelectorAll(".room-people .room-person").length === 8 && !document.querySelector(".room-people .room-add")`,
    ipad: [{ kind: "tapTargets", sel: ".room-people .btn, .room-people .icon-btn", min: 36, what: "the members' buttons", touch: true }], desktop: [] },
  // A row of PDF links as a reply shows them with Office off (MediaGallery, OfficeCards in src/views/comms.tsx: a
  // .doc-cards row of a.chip, each with a borrowed 36px tap area), made up by the test and put under the room's log
  // (Office is on here, so a real reply shows cards instead): they wrap into rows that were 28 apart.
  { name: "Crew room, a row of PDF links", view: "agents", patch: { crewMode: "room", crewRoom: "all-room" }, mini: true,
    ready: `document.querySelector(".room-top") && document.querySelector(".room-log")`,
    act: `const row = Object.assign(document.createElement("div"), { className: "doc-cards", id: "made-up-pdf-links" }); for (const n of ["Shed materials list", "Door rough opening sheet", "Siding order, 18 bundles", "Hinge side sketch", "Lumber yard delivery window", "Electrician quote, one outlet", "Roof screw count", "Back wall paint chips"]) row.appendChild(Object.assign(document.createElement("a"), { className: "chip", href: "#" + n.replace(/\\W+/g, "-"), textContent: n + ".pdf" })); document.querySelector(".room-log").appendChild(row)`,
    acted: `document.querySelectorAll("#made-up-pdf-links > a.chip").length === 8`,
    ipad: [], desktop: [] },
  { name: "Settings → Phones", view: "settings", patch: { settingsPage: "phones" }, ready: `document.querySelector(".phones-settings .seg")`,
    ipad: [], desktop: [] },
  { name: "First-run walkthrough", view: "command", path: "/?view=command&setup=1", ready: `document.querySelectorAll(".ob-step-bar").length >= 3 && document.querySelector(".ob-skip")`,
    ipad: [], desktop: [] },
];

// the iPads (points, a finger), with the side panel open (the default) and closed
const IPADS = [
  { name: "13-inch upright", width: 1032, height: 1376, side: true },
  { name: "13-inch upright, side panel closed", width: 1032, height: 1376, side: false },
  { name: "11-inch upright", width: 820, height: 1180, side: true },
  { name: "11-inch sideways", width: 1180, height: 820, side: true },
  { name: "13-inch sideways", width: 1376, height: 1032, side: true },
];
// the smallest iPad, for the pages that broke there (a page marks itself mini)
const MINI = { name: "mini upright", width: 744, height: 1133, side: true };

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, hermes: Server | null = null;
before(async () => {
  if (SKIP) return;
  if (KEEP_DIST) dist = KEEP_DIST; // (a build made earlier, run again on a busy machine: kept, never removed)
  else {
    dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
    const { build } = await import("vite");
    await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  }
  box = await sandbox();
  // Music, Family and Pages start off (Family needs a calendar named); their pages here are demo mode's samples
  configure(box, (c) => { c.terminals = true; c.features = { ...c.features, music: true, family: true, kitchen: true, rooms: true, appLine: true, jot: true, pages: true }; c.family = { ...c.family, calendar: "family@example.com", kitchen: true }; c.appLine = { recordingTranscript: "home" }; });
  // Claude Code and Codex are the sign-in stand-in, answering "signed in" (nothing in its empty folder says otherwise), so
  // no "… is signed out" notice pops over the page. (A path that doesn't exist raised exactly that notice: the OS ran it,
  // read the failure as "not logged in" and marked Codex down.)
  const fakeDir = join(box.dir, "fake-signin");
  mkdirSync(fakeDir);
  // a real Music list (not demo mode's, which saves nothing), for the folded line's editors
  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(join(box.dir, "data", "music.json"), JSON.stringify([MUSIC_LIST]));
  // a Crew room with two of the crew in it (the room's own top row, its members' chips and the chat box's @ names)
  mkdirSync(join(box.dir, "data", "rooms"), { recursive: true });
  const roomAt = (i: number) => new Date(Date.now() - (20 - i) * 60_000).toISOString();
  writeFileSync(join(box.dir, "data", "rooms", "shelf-room.json"), JSON.stringify({ id: "shelf-room", name: "Shed build crew", members: ["default", "jade"], lead: null, createdAt: roomAt(0), updatedAt: roomAt(3),
    messages: ["Shelves on the back wall: what can they hold?", "Roughly 40 pounds a running foot on the middle shelf, with two-by-four ledgers in every stud.", "Three-quarter plywood is in stock at the made-up lumber yard."]
      .map((text, i) => ({ id: `m${i}`, at: roomAt(i), from: ["bruce", "default", "jade"][i], kind: "message", text })),
    sessions: {}, seen: {}, needsYou: false, running: false, speaking: null, speakingSince: null, queue: [] }));
  // and a room with everyone in it (the six agents, and Claude and Codex, which are installed here: eight, the most a
  // room holds, so no Add): its members' chips wrap into rows, the two helpers' with their model badges
  writeFileSync(join(box.dir, "data", "rooms", "all-room.json"), JSON.stringify({ id: "all-room", name: "Whole crew", members: ["default", "jade", "otto", "apollo", "nova", "juno", "claude", "codex"], lead: null, createdAt: roomAt(0), updatedAt: roomAt(1),
    messages: [{ id: "a0", at: roomAt(0), from: "bruce", kind: "message", text: "Everyone: the shed's door lands Tuesday." }], sessions: {}, seen: {}, needsYou: false, running: false, speaking: null, speakingSince: null, queue: [] }));
  hermes = fakeHermes();
  await new Promise<void>((r) => hermes!.listen(0, "127.0.0.1", () => r()));
  const home = join(box.dir, "home"), projects = join(box.dir, "projects"), shed = join(projects, "Garden Shed");
  mkdirSync(join(home, ".hermes"), { recursive: true });
  for (const d of ["Chats", "Docs", "Shared"]) mkdirSync(join(shed, d), { recursive: true });
  writeFileSync(join(shed, "project.json"), JSON.stringify({ name: "Garden Shed", kind: "mine", color: "#3fa37a", status: "active" }));
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes!.address() as { port: number }).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "jade", name: "Jade" }, { id: "otto", name: "Otto" }, { id: "apollo", name: "Apollo" }, { id: "nova", name: "Nova" }, { id: "juno", name: "Juno" }] }; /* (Otto and the rest: agents who aren't in the shed room, so its Add button shows; all six are in the whole-crew room) */ c.projects = { roots: [{ path: projects, kind: "mine" }] }; });
  // Settings → Phones with recordings at home and the xAI fallback switch (the xAI sign-in's stand-in paths go nowhere)
  configure(box, (c) => { c.features = { ...c.features, appLine: true }; c.studio = { ...c.studio, video: { xai: { python: "/nonexistent/python", hermes: "/nonexistent/hermes" } } }; c.appLine = { recordingTranscript: "home" }; });
  writeFileSync(join(shed, "Where we left off.md"), "# Where we left off: Garden Shed\nUpdated Dec 6, 2026, 1:40 PM by Mira\n\n## Now\nWalls and roof are framed. The pre-hung door lands Tuesday.\n\n## Next\n- Order the siding once the door is in\n");
  srv = await start(box, { ...updateRepo(join(box.dir, "updates")), HERMES_HOME: join(box.dir, "home", ".hermes"), BWOS_HERMES_HOME: join(box.dir, "home", ".hermes"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_OTTO: "hermes-otto-" + "o".repeat(24), BWOS_DIST: dist, BWOS_CLAUDE_BIN: FAKE_CLI, BWOS_CODEX_BIN: FAKE_CLI, FAKE_SIGNIN_DIR: fakeDir, CODEX_HOME: join(box.dir, "no-codex-home") });
  await seed(box);
  const pc = await client(box).post("/os/api/projects/garden-shed/chats", { profile: "default" });
  // Garden Shed's tasks (more than the page shows at first) and one build checklist
  for (const [i, title] of ["Pick the hinge side for the door", "Order 18 bundles of cedar siding once the door is in", "Buy a keyed hasp and a padlock", "Book the electrician for one outlet and a light",
    "Check the door rough opening against the pre-hung door's sheet", "Paint the back wall before the shed goes up against the fence", "Call the made-up lumber yard about the delivery window", "Pick up the roof screws"].entries())
    assert.equal((await client(box).post("/os/api/projects/garden-shed/tasks", { title, priority: i < 2 ? "high" : "normal" })).status, 200, `the task ${title}`);
  const run = await fetch(`${box.base}/os/api/agent/checks`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ project: "garden-shed", title: "Materials list", build: "Build 3", items: [{ id: "a", title: "Every part has a quantity" }, { id: "b", title: "Totals match" }, { id: "c", title: "The door is on the list" }] }) });
  assert.equal(run.status, 200, "the build checklist");
  assert.equal(pc.data?.id, "shed_project_chat", `the Garden Shed chat: ${JSON.stringify(pc.data).slice(0, 200)}`);
  chrome = await launch((found as { bin: string }).bin);
});
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  await step(() => chrome?.close());
  await step(() => new Promise<void>((r) => { hermes?.closeAllConnections?.(); if (hermes) hermes.close(() => r()); else r(); }));
  await step(async () => { if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv); });
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && !KEEP_DIST && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});

/** One page at one size: opened fresh (its own layout: demo or not, Finance's tab, the side panel), loaded, measured. */
/** `fit`: the small-iPad fit on (Settings → Appearance, src/lib/ipad-fit.ts); every other check is at the natural size. */
async function problemsOn(p: View, size: { width: number; height: number; side: boolean | null }, touch: boolean, checks: Check[], fit = false) {
  const page: Page = await chrome!.newPage({ width: size.width, height: size.height }, { mobile: touch });
  try {
    if (touch) await page.touchOnly(); // a finger: pointer coarse, the bigger buttons
    await page.smallIpadFit(fit);
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    const patch: Record<string, unknown> = { demo: !!p.demo, ...(p.tab ? { financeTab: p.tab } : {}), ...p.patch };
    await page.init(`try { const k = "bwos.layout.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; Object.assign(v, ${JSON.stringify(patch)}); v.tabs = []; delete v.active; localStorage.setItem(k, JSON.stringify(v)); } catch {}`);
    if (p.slow) await page.init(`{ const real = window.fetch; window.fetch = (...a) => String(a[0]?.url ?? a[0]).includes(${JSON.stringify(p.slow)}) ? new Promise((r) => setTimeout(r, 4000)).then(() => real(...a)) : real(...a); }`);
    await page.goto(`${box.base}${p.path ?? `/?view=${p.view}`}${p.demo ? "&demo" : ""}`);
    await page.waitFor(`document.querySelector(".titlebar") && document.querySelector(".center .page, .center .studio, .center .pg-home, .center .pg-page") && (${p.ready})`, `${p.name} loaded (${size.width}×${size.height})`, 30_000);
    if (size.side !== null && p.view !== "market") { // (a phone has no side panel beside the page, and the Market has none anywhere)
      // (Crew's is its own chat list, there on its Chats tab only; the title bar's button is for both)
      const button = `document.querySelector('.titlebar button[title*="side panel"]')`, crew = p.view === "agents";
      const shows = crew ? `(document.querySelector(".crew-split") ? !!document.querySelector(".crew-list") : ${button}.getAttribute("aria-pressed") === "true")` : `!document.querySelector(".main").classList.contains("side-hidden")`;
      if (await page.eval<boolean>(shows) !== size.side) await page.eval(`${button}.click()`);
      await page.waitFor(`${shows} === ${size.side}`, `the side panel ${size.side ? "open" : "closed"}`);
    }
    // the throwaway OS's own notices slide in over the top: not the page's. Hidden by a style rule (React owns those nodes:
    // one removed here could make React throw when it removes it later)
    await page.eval(`document.head.appendChild(Object.assign(document.createElement("style"), { textContent: ".nb-banners { display: none !important; }" })) && true`);
    if (p.act) { await page.eval(`(() => { ${p.act}; return true; })()`); await page.waitFor(p.acted ?? "true", `${p.name}: done`); }
    if (p.hover && !touch) await page.hover(p.hover);
    await page.eval(`document.fonts.ready.then(() => true)`); // the words in their own font before anything is measured
    await page.settle();
    // the fit on: laid out a ninth wider than the window (820 → 911), or it isn't the size this claims to check
    const laidOut = await page.eval<number>("document.documentElement.clientWidth"), want = fit ? Math.round(size.width / 0.9) : size.width;
    if (touch && laidOut !== want) return [`laid out ${laidOut} wide, not ${want}`];
    // (a check marked touch holds only with a finger: a mouse keeps its smaller targets)
    return await page.eval<string[]>(`${MEASURE}(${JSON.stringify(checks.filter((c) => touch || !c.touch))})`);
  } finally { await page.close(); }
}

// the small iPads with the fit on (Settings → Appearance → Fit more on a small iPad, on unless turned off): each page laid
// out a ninth wider than the window and scaled to fit, held to the same checks (test/ipad-fit-browser.test.ts holds the fit)
const SHRUNK = [
  { name: "11-inch upright, fit on", width: 820, height: 1180, side: true },
  { name: "mini upright, fit on", width: 744, height: 1133, side: true },
];

for (const p of PAGES) {
  test(`${p.name} fits every iPad: nothing slides sideways or runs off the edge, and its own point holds`, { skip: SKIP }, async () => {
    const all: string[] = [];
    for (const size of p.mini ? [...IPADS, MINI] : IPADS) for (const x of await problemsOn(p, size, true, [...p.ipad, FINGER])) all.push(`${size.name}: ${x}`);
    assert.deepEqual(all, []);
  });
  test(`${p.name} fits a small iPad with the fit on (11-inch and mini upright): the same checks at the smaller size`, { skip: SKIP }, async () => {
    const all: string[] = [];
    for (const size of SHRUNK) for (const x of await problemsOn(p, size, true, [...p.ipad, FINGER], true)) all.push(`${size.name}: ${x}`);
    assert.deepEqual(all, []);
  });
  test(`${p.name} on a desktop (1440×900, a mouse, the side panel open): the wide layout as it was`, { skip: SKIP }, async () => {
    assert.deepEqual(await problemsOn(p, { width: 1440, height: 900, side: true }, false, [...p.desktop, ...p.ipad]), []);
  });
}

test("Pages on iPad: a tap beside a row saves it and leaves the database alone", { skip: SKIP }, async () => {
  const api = client(box);
  const db = (await api.post("/os/api/pages", { kind: "db", title: "Reading" })).data;
  const row = (await api.post(`/os/api/pages/${db.id}/rows`, { title: "Original" })).data;
  const page = await chrome!.newPage({ width: 1376, height: 1032 }, { mobile: true });
  try {
    await page.touchOnly();
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await page.init(`localStorage.setItem("bwos.layout.v1", JSON.stringify({demo:false,tabs:[]}))`);
    await page.goto(`${box.base}/?view=pages`);
    await page.waitFor('document.querySelector(".pg-home")', "Pages");
    await page.eval(pgOpen(db.id));
    const open = 'document.querySelector(".pg-page .pg-open")';
    await page.waitFor(open, "the row");
    await page.tap(open);
    await page.waitFor('document.querySelector(".pg-peek .pg-title")?.textContent === "Original" && !document.querySelector(".pg-peek").getAnimations().length', "the row editor");
    assert.equal(await page.eval('getComputedStyle(document.querySelector(".side-panel-backdrop")).backgroundColor'), "rgba(0, 0, 0, 0.28)", "the database dims behind the row");
    const [x, y] = await page.eval<[number, number]>(`(() => {
      const r = document.querySelector(".pg-view-tab.on").getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    })()`);
    assert.ok(await page.eval(`document.elementFromPoint(${x}, ${y}).matches(".side-panel-backdrop")`), "the backdrop covers the view menu");
    await page.eval(`(() => { const t = document.querySelector(".pg-peek .pg-title"); t.focus(); getSelection().selectAllChildren(t); })()`);
    await page.type("Revised");
    await page.tapAt(x, y);
    await page.waitFor('!document.querySelector(".pg-peek, .side-panel-backdrop")', "the tap closed the row");
    assert.equal(await page.eval('!!document.querySelector(".pg-pop")'), false, "the view menu stayed shut");
    await page.waitFor('document.querySelector(".pg-row-name")?.textContent.includes("Revised")', "the saved row title");
    assert.equal((await api.get(`/os/api/pages/${row.id}`)).data.title, "Revised");
  } finally { await page.close(); }
});

// ---- beyond each page at each size ----

// The Finance setup once shared a class with project review notes. Their grid squeezed
// the second field down to a sliver instead of moving it below the first when the sidebar grew.
test("Finance PIN setup keeps both fields usable on a small iPad and stays in one row on desktop", { skip: SKIP }, async () => {
  const setup: View = { name: "Finance PIN setup", view: "finance", tab: "overview",
    // (a window that opens from "No PIN set" in the side panel)
    ready: `[...document.querySelectorAll(".side .row")].some((r) => /No PIN set/.test(r.innerText))`,
    act: `[...document.querySelectorAll(".side .row")].find((r) => /No PIN set/.test(r.innerText)).click()`, acted: `document.querySelectorAll(".pin-setup .pin-input").length === 2`,
    ipad: [{ kind: "minWidth", sel: ".pin-setup .pin-input", min: 130, what: "room for six digits" }],
    desktop: [{ kind: "oneRow", sel: ".pin-setup > div:has(.pin-input)", what: "both fields" }] };
  assert.deepEqual(await problemsOn(setup, MINI, true, setup.ipad), []);
  const wide = { ...setup, patch: { sideW: 520 } };
  // The browser shares its saved sidebar width across pages. Put it back for the desktop and later tests.
  const issues = await problemsOn(wide, SHRUNK[0], true, setup.ipad, true);
  assert.deepEqual(await problemsOn({ ...setup, patch: { sideW: 264 } }, { width: 1440, height: 900, side: true }, false, setup.desktop), []);
  assert.deepEqual(issues, []);
});

// A tab strip's fade follows its tabs (src/components/strip-fade.ts): a tab added or taken away (Settings → Features
// turning an area on or off) changes what's past the edge without the strip or its first tabs changing size, and the
// fade went stale. On a phone a project's tab strip slides: scrolled to its end it fades at the start only; a tab added
// past the end makes it fade at both ends; taken away, at the start only again.
test("a tab strip's fade follows a tab added and taken away (a project's tabs on a phone)", { skip: SKIP }, async () => {
  const page: Page = await chrome!.newPage({ width: 390, height: 844 }, { mobile: true });
  try {
    await page.touchOnly();
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await page.init(`try { const k = "bwos.layout.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; v.demo = false; v.tabs = []; delete v.active; localStorage.setItem(k, JSON.stringify(v)); } catch {}`);
    await page.goto(`${box.base}/?view=projects`);
    await page.waitFor(`document.querySelector(".titlebar") && ${SHED_CARD}`, "Projects", 30_000);
    await page.eval(`(() => { ${openShed()}; return true; })()`);
    await page.waitFor(`${SHED_LOADED} && document.querySelector(".pj-page .ptabs")`, "Garden Shed");
    const strip = `document.querySelector(".pj-page .ptabs")`;
    await page.eval(`(() => { const s = ${strip}; s.scrollLeft = s.scrollWidth; return true; })()`);
    await page.waitFor(`${strip}.dataset.fade === "start"`, "scrolled to its end: a fade at the start only");
    // (a made-up tab, put in and taken out again by the test before anything is drawn anew)
    await page.eval(`(() => { const b = document.createElement("button"); b.textContent = "A new area's tab"; b.id = "made-up-tab"; ${strip}.appendChild(b); return true; })()`);
    await page.waitFor(`${strip}.dataset.fade === "both"`, "a tab added past the end: a fade at both ends");
    await page.eval(`(() => { document.getElementById("made-up-tab").remove(); const s = ${strip}; s.scrollLeft = s.scrollWidth; return true; })()`);
    await page.waitFor(`${strip}.dataset.fade === "start"`, "the tab taken away: a fade at the start only again");
  } finally { await page.close(); }
});

// Fleet and Next Video share a row while each has 430, else one above the other; with the side panel closed, where both show
test("Command with the side panel closed: Fleet beside Next Video where both fit, on every iPad and a desktop", { skip: SKIP }, async () => {
  const p: View = { ...PAGES.find((x) => x.name === "Command")!, ready: `${COMMAND_READY} && document.querySelectorAll(".page .fleet-row").length >= 3` };
  const all: string[] = [];
  for (const size of [...IPADS, MINI].filter((z, i, l) => l.findIndex((o) => o.width === z.width) === i)) {
    for (const x of await problemsOn(p, { ...size, side: false }, true, [...p.ipad, { kind: "pair", a: "Fleet", b: "Next Video", min: 430 }, { kind: "noOverlap", sel: ".page .fleet-row", what: "a Fleet row" }, FINGER])) all.push(`${size.width} wide: ${x}`);
  }
  for (const x of await problemsOn(p, { width: 1440, height: 900, side: false }, false, [...p.ipad, { kind: "sideBySide", labels: ["Fleet", "Next Video"] }])) all.push(`desktop: ${x}`);
  assert.deepEqual(all, []);
});

for (const [width, touch, tall] of [[390, true, 44], [640, false, 40]] as const) test(`Market at ${width}px with a ${touch ? "finger" : "mouse"}: card buttons are ${tall} tall`, { skip: SKIP }, async () => {
  const page: Page = await chrome!.newPage({ width, height: 844 }, { mobile: touch });
  try {
    if (touch) await page.touchOnly();
    else assert.ok(await page.eval('innerWidth === 640 && matchMedia("(pointer: fine)").matches'), "a narrow mouse window");
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await page.init(`try { const k = "bwos.layout.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; v.demo = true; v.tabs = []; delete v.active; localStorage.setItem(k, JSON.stringify(v)); } catch {}`);
    await page.goto(`${box.base}/?view=market&demo`);
    await page.waitFor(`document.querySelectorAll(".cat-grid .cat-name").length >= 2 && document.querySelector(".cat-card-foot > .btn")`, "the Market", 30_000);
    await page.settle();
    const heights = await page.eval<number[]>(`[...document.querySelectorAll(".cat-card-foot > :is(.btn, .icon-btn)")].filter((b) => b.getClientRects().length).map((b) => Math.round(b.getBoundingClientRect().height))`);
    assert.ok(heights.length > 0, "a card's buttons are on the page");
    assert.deepEqual([...new Set(heights)], [tall], `the card buttons' heights: ${heights.join(", ")}`);
  } finally { await page.close(); }
});

// How much one message to a room can set off, on a phone: said whole, above Send (it was cut, then hidden, on phones).
test("Crew room on a phone (390×844, a finger): the room's limits line shows, whole", { skip: SKIP }, async () => {
  const room = PAGES.find((p) => p.name === "Crew room, who's in it")!;
  assert.deepEqual(await problemsOn(room, { width: 390, height: 844, side: null }, true, [{ kind: "notCut", sel: ".room-limits", what: "the room's limits line" }]), []);
});

// A project's tasks stay as they were when an iPad turns, the side panel opens or closes, and another tab is looked at:
// a half-typed task, an open note and Show all were wiped once, each time the page was drawn anew (2026-12-06 review).
const shedTasks = async (page: Page) => {
  await page.touchOnly();
  await page.smallIpadFit(false);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(`try { const k = "bwos.layout.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; v.demo = false; v.tabs = []; delete v.active; localStorage.setItem(k, JSON.stringify(v)); } catch {}`);
  await page.goto(`${box.base}/?view=projects`);
  await page.waitFor(`document.querySelector(".titlebar") && ${SHED_CARD}`, "Projects", 30_000);
  const side = async (open: boolean) => {
    await page.eval(`(() => { if (document.querySelector(".main").classList.contains("side-hidden") === ${open}) document.querySelector('.titlebar button[title*="side panel"]').click(); return true; })()`);
    await page.waitFor(`document.querySelector(".main").classList.contains("side-hidden") === ${!open}`, open ? "the side panel open" : "the side panel closed");
    await page.settle();
  };
  const tab = async (name: string) => {
    await page.eval(`[...document.querySelectorAll(".pj-page > .ptabs > button")].find((b) => b.textContent.startsWith(${JSON.stringify(name)})).click(); true`);
    await page.waitFor(`[...document.querySelectorAll(".pj-page > .ptabs > button")].find((b) => b.textContent.startsWith(${JSON.stringify(name)})).getAttribute("aria-selected") === "true"`, `the ${name} tab`);
  };
  return { side, tab };
};
const SHOW_ALL = `[...document.querySelectorAll(".pc-tasks button")].find((b) => /^Show all/.test(b.textContent.trim()))`;
test("a project's tasks keep a half-typed task, an open note and Show all when the page narrows, widens and another tab is opened (13-inch upright, the side panel toggled)", { skip: SKIP }, async () => {
  const page: Page = await chrome!.newPage({ width: 1032, height: 1376 }, { mobile: true });
  try {
    const { side, tab } = await shedTasks(page);
    await page.eval(`(() => { ${openShed()}; return true; })()`);
    await page.waitFor(SHED_LOADED, "Garden Shed's tasks");
    await side(true);
    await page.click(SHOW_ALL, "Show all");
    await page.waitFor(`!${SHOW_ALL}`, "every task shown");
    const count = await page.eval<number>(`document.querySelectorAll(".pc-tasks .pc-task").length`);
    assert.ok(count > 6, `all the tasks (${count})`);
    await page.fill(`document.querySelector('.pc-tasks input[aria-label="New task"]')`, "Half-typed: sand the door edge");
    await page.click(`document.querySelector(".pc-tasks .pc-task-open")`, "a task");
    await page.click(`document.querySelector(".pc-tasks .pc-edit-task")`, "its note");
    await page.fill(`document.querySelector(".pc-tasks .pc-task-edit textarea")`, "Half-written note about the hinge");
    await page.eval(`window.__tasks = document.querySelector(".pc-tasks"); true`);
    const kept = async (what: string) => {
      const k = await page.eval<{ same: boolean; draft: string; note: string | null; count: number }>(`({ same: window.__tasks === document.querySelector(".pc-tasks"),
        draft: document.querySelector('.pc-tasks input[aria-label="New task"]').value, note: document.querySelector(".pc-tasks .pc-task-edit textarea")?.value ?? null, count: document.querySelectorAll(".pc-tasks .pc-task").length })`);
      assert.deepEqual(k, { same: true, draft: "Half-typed: sand the door edge", note: "Half-written note about the hinge", count }, what);
    };
    await side(false);
    await kept("the side panel closed: more room");
    await side(true);
    await kept("the side panel open again");
    // looked at another tab and came back; the tasks aren't on that tab
    await tab("Docs");
    assert.equal(await page.eval<number>(`document.querySelector(".pc-tasks").getClientRects().length`), 0, "the tasks are the Overview's, not the Docs tab's");
    await tab("Overview");
    await kept("back from the Docs tab");
    // the row folded and opened again: the edit goes on where it was
    await page.click(`document.querySelector(".pc-tasks .pc-task-open")`, "fold the task");
    assert.equal(await page.eval<boolean>(`document.querySelector(".pc-task-more").hidden && !document.querySelector(".pc-task-more").getClientRects().length`), true, "its edit is hidden with the row folded");
    await page.click(`document.querySelector(".pc-tasks .pc-task-open")`, "open it again");
    await kept("the task folded and opened again");
    assert.equal(await page.eval<number>(`document.querySelectorAll(".pc-task-edit textarea")[0].getClientRects().length`), 1, "and it shows");
    // by keyboard: Tab from the tabs goes into the open tab
    await page.eval(`[...document.querySelectorAll(".pj-page > .ptabs > button")].at(-1).focus(); true`);
    await page.press("Tab");
    const next = await page.eval<{ after: boolean; what: string }>(`(() => { const a = document.activeElement, strip = document.querySelector(".pj-page > .ptabs"); return { after: !!a?.closest(".pj-page") && !!(strip.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING), what: (a?.className || a?.tagName || "") + " " + (a?.textContent || "").trim().slice(0, 30) }; })()`);
    assert.ok(next.after, `Tab from the last tab lands in the open tab (it went to ${next.what})`);
  } finally { await page.close(); }
});

// The other way to what's under a Crew reply (FINGER_ELSEWHERE): with a finger there's no row to press, so a hold on the
// reply has to bring up the same things, each a finger's size and on the screen.
test("Crew chat, a finger held on a reply on iPad opens what a mouse finds under it: Copy, Send to agent and the rest, each a finger's size", { skip: SKIP }, async () => {
  const chat = PAGES.find((p) => p.name === "Crew chat, a long title")!;
  for (const size of [IPADS[2], SHRUNK[1]]) {
    const page: Page = await chrome!.newPage({ width: size.width, height: size.height }, { mobile: true });
    try {
      await page.touchOnly();
      await page.smallIpadFit(size === SHRUNK[1]);
      await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
      await page.init(`localStorage.setItem("bwos.layout.v1", JSON.stringify({ demo: false, tabs: [] }))`);
      await page.goto(box.base + chat.path);
      await page.waitFor(chat.ready, "the chat", 30_000);
      const reply = `document.querySelector(".crew-turn-assistant .crew-reply")`;
      await page.waitFor(`${reply} && [...document.querySelectorAll(".crew-acts button")].some((b) => b.textContent === "Send to agent")`, "the reply, with another agent to send it to");
      assert.deepEqual(await page.eval(`(() => { const r = document.querySelector(".crew-acts").getBoundingClientRect(); return [r.width, r.height]; })()`), [1, 1], `${size.name}: no row under the reply with a finger`);
      await page.longPress(`${reply}.querySelector("p")`, 700, "the reply");
      await page.waitFor(`document.querySelector("[role=menu]")`, "the reply's list");
      await page.settle();
      const items = await page.eval<{ label: string; h: number; on: boolean }[]>(`[...document.querySelectorAll("[role=menu] [role=menuitem]")].map((el) => { const r = el.getBoundingClientRect(), at = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); return { label: el.innerText.trim(), h: Math.round(r.height), on: el === at || el.contains(at) }; })`);
      const labels = items.map((x) => x.label);
      for (const want of ["Copy", "Send to agent…", "Reply", "Select text", "Ask about this"]) assert.ok(labels.includes(want), `${size.name}: ${want} is in the list (${labels.join(", ")})`);
      assert.deepEqual(items.filter((x) => x.h < 36 || !x.on), [], `${size.name}: each is a finger's size and can be pressed`);
      // and Send to agent goes on to who to send it to
      await page.tap(`[...document.querySelectorAll("[role=menu] [role=menuitem]")].find((x) => x.innerText.trim() === "Send to agent…")`);
      await page.waitFor(`[...document.querySelectorAll('[role=menu][aria-label="Send to agent"] [role=menuitem]')].some((x) => x.innerText.trim() === "Otto")`, "the other agent to send it to");
    } finally { await page.close(); }
  }
});

// The finger-size check itself (fingerSize in MEASURE): it fails a page with nothing to measure, a control something
// else covers at its middle, and a full 36px control whose lower edge a box around it cuts off. Made-up controls, put
// under a room's log by the test (it passed all three before it was made stricter).
test("the finger-size check fails a page with no controls, a covered control and a 36px control cut at its edge", { skip: SKIP }, async () => {
  const room = PAGES.find((p) => p.name === "Crew room")!;
  const fixture: View = { ...room, act: `const log = document.querySelector(".room-log"), box = (css) => Object.assign(document.createElement("div"), { style: css });
    const a = box("position: relative; height: 44px"); a.append(Object.assign(document.createElement("button"), { className: "made-up-covered", textContent: "Covered", style: "height: 44px" }), Object.assign(box("position: absolute; inset: 0; background: #888"), { className: "made-up-cover" }));
    const b = box("height: 30px; overflow: hidden"); b.append(Object.assign(document.createElement("button"), { className: "made-up-cut", textContent: "Cut", style: "height: 36px; display: block" }));
    log.append(a, b)`, acted: `document.querySelector(".made-up-cut")` };
  const found = await problemsOn(fixture, IPADS[2], true, [FINGER]);
  assert.ok(found.some((x) => /its middle is covered by div\.made-up-cover: button\.made-up-covered/.test(x)), `the covered control: ${found.join(" | ")}`);
  assert.ok(found.some((x) => /tap area's bottom is cut off .* at 36px: button\.made-up-cut/.test(x)), `the cut control: ${found.join(" | ")}`);
  const none: View = { ...room, act: `document.head.appendChild(Object.assign(document.createElement("style"), { textContent: "button, select, textarea, input, a[href], summary, [role=button], [role=tab] { display: none !important; }" }))`, acted: "true" };
  assert.deepEqual(await problemsOn(none, IPADS[2], true, [FINGER]), ["a finger's size: no controls on the page to measure"]);
});

// iPad Safari presses a button without focusing it: what a press opened in the tasks stays when the focus was never there.
// Here Show all and a task are pressed with no focus change (el.click()), then the side panel opens and closes.
test("what a press opened in a project's tasks stays, with the focus left outside them (13-inch upright, the side panel toggled)", { skip: SKIP }, async () => {
  const page: Page = await chrome!.newPage({ width: 1032, height: 1376 }, { mobile: true });
  try {
    const { side } = await shedTasks(page);
    await side(false);
    await page.eval(`(() => { ${openShed()}; return true; })()`);
    await page.waitFor(SHED_LOADED, "Garden Shed's tasks");
    await page.eval(`window.__tasks = document.querySelector(".pc-tasks"); document.activeElement?.blur?.(); true`);
    await page.eval(`${SHOW_ALL}.click(); document.querySelector(".pc-task-open").click(); true`);
    await page.waitFor(`!${SHOW_ALL} && document.querySelector(".pc-task-more")`, "every task shown, the first one open");
    assert.equal(await page.eval<boolean>(`document.querySelector(".pc-tasks").contains(document.activeElement)`), false, "the focus is outside the tasks");
    const kept = async (what: string) => assert.deepEqual(await page.eval(`({ same: window.__tasks === document.querySelector(".pc-tasks"), all: !${SHOW_ALL}, open: document.querySelector(".pc-task-open").getAttribute("aria-expanded") })`), { same: true, all: true, open: "true" }, what);
    await side(true);
    await kept("the side panel open");
    await side(false);
    await kept("the side panel closed again");
    // and a press closes the task again
    await page.eval(`document.querySelector(".pc-task-open").click(); true`);
    await page.waitFor(`document.querySelector(".pc-task-open").getAttribute("aria-expanded") === "false" && !document.querySelector(".pc-task-more").getClientRects().length`, "the task closed");
  } finally { await page.close(); }
});

// The whole suite failed once on this (2026-12-07, the test laptop): "11-inch upright: the kicker and title against the
// tools: not both on the page". The chat header was called ready by what's there from the link alone; the agent's own
// words come with the roster. A roster a moment late and there was nothing to measure.
test("a Crew chat's header is measured with its tools there, however late the roster comes (an 11-inch upright)", { skip: SKIP }, async () => {
  const chat = PAGES.find((p) => p.name === "Crew chat, a long title")!;
  assert.deepEqual(await problemsOn({ ...chat, slow: "/os/api/fleet" }, IPADS[2], true, chat.ipad), []);
});

test("the sign-in check raises no notice on this throwaway OS (nothing pops over the page)", { skip: SKIP }, async () => {
  const api = client(box);
  const r = await api.get("/os/api/signins?fresh=1"); // the check the Sign-ins loop runs, now
  assert.equal(r.status, 200);
  const states = Object.fromEntries((r.data.items as { id: string; state: string }[]).map((x) => [x.id, x.state]));
  assert.equal(states.claude, "ok", JSON.stringify(r.data.items));
  assert.equal(states.codex, "ok", JSON.stringify(r.data.items));
  const n = await api.get("/os/api/notify?limit=100");
  assert.deepEqual(JSON.stringify(n.data).match(/[^"]*signed out[^"]*/gi) ?? [], []);
  const page: Page = await chrome!.newPage({ width: 1440, height: 900 });
  try {
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await page.goto(`${box.base}/?view=finance`);
    await page.waitFor(`document.querySelector(".titlebar")`, "the OS loaded");
    await api.get("/os/api/signins?fresh=1"); // again with the page open: a notice would slide in now
    await new Promise((res) => setTimeout(res, 1500));
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll(".nb-banner")].map((b) => b.innerText).filter((t) => /signed out/i.test(t))`), []);
  } finally { await page.close(); }
});

const INVOICES_PICKED = PAGES.find((p) => p.name === "Finance → Invoices, a row picked")!;
test("Finance → Invoices folded on a desktop (1280×800, a mouse, the preview open): every sort in reach, and the picked row keeps its own ground under the pointer, not another row's there", { skip: SKIP }, async () => {
  const hovered: View = { ...INVOICES_PICKED, hover: `document.querySelector(".page tbody tr.sel td:nth-child(2)")` };
  const problems = await problemsOn(hovered, { width: 1280, height: 800, side: true }, false, INVOICES_PICKED.ipad);
  assert.deepEqual(problems, []);
  // and the folded sorts sort: Number, then Number again (the other way), then Issued (newest first, the default)
  const page: Page = await chrome!.newPage({ width: 1280, height: 800 });
  try {
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await page.init(`try { const k = "bwos.layout.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; v.financeTab = "invoices"; v.tabs = []; delete v.active; localStorage.setItem(k, JSON.stringify(v)); } catch {}`);
    await page.goto(`${box.base}/?view=finance`);
    await page.waitFor(INVOICES_READY, "Invoices loaded");
    await page.eval(`(() => { ${INVOICES_PICKED.act}; return true; })()`);
    await page.waitFor(INVOICES_PICKED.acted!, "a row picked");
    // the ground of the picked row and of another, each with the pointer on it: never the same, or two rows look picked
    const ground = async (row: string) => {
      await page.hover(`document.querySelector(".page tbody ${row} td:nth-child(2)")`); await page.settle();
      return page.eval<string>(`getComputedStyle(document.querySelector(".page tbody ${row} td:nth-child(2)")).backgroundColor`);
    };
    const other = await ground("tr:not(.sel)"), away = await page.eval<string>(`getComputedStyle(document.querySelector(".page tbody tr.sel td:nth-child(2)")).backgroundColor`), picked = await ground("tr.sel");
    assert.equal(picked, away, "the pointer changes the picked row's ground");
    assert.notEqual(picked, other, "the row under the pointer looks picked");
    const order = () => page.eval<string[]>(`[...document.querySelectorAll(".page tbody tr")].map((r) => r.querySelector("td:nth-child(2)").firstChild.textContent)`);
    const sortBtn = (label: string) => `[...document.querySelectorAll(".page thead button")].find((b) => b.offsetWidth && b.textContent.startsWith("${label}"))`;
    assert.deepEqual(await order(), ["Northgate Plumbing & Drain Co.", "Harborview Bakery and Cafe", "Lakeside Dental"], "issued, newest first");
    await page.mouse(sortBtn("Number"), "Number's sort"); await page.settle();
    assert.deepEqual(await order(), ["Lakeside Dental", "Harborview Bakery and Cafe", "Northgate Plumbing & Drain Co."], "by number");
    assert.match(await page.eval<string>(`${sortBtn("Number")}.textContent`), /↑/);
    await page.mouse(sortBtn("Number"), "Number's sort"); await page.settle();
    assert.deepEqual(await order(), ["Northgate Plumbing & Drain Co.", "Harborview Bakery and Cafe", "Lakeside Dental"], "by number, the other way");
    await page.mouse(sortBtn("Issued"), "Issued's sort"); await page.settle();
    assert.match(await page.eval<string>(`${sortBtn("Issued")}.textContent`), /↓/);
    assert.equal(await page.eval<number>(`document.querySelectorAll(".page tbody tr.sel").length`), 1, "the picked row stays picked");
  } finally { await page.close(); }
});

// Number's and Issued's sorts in the folded heading: a finger's size on a touch screen (they were 26px tall)
test("Finance → Invoices folded on an 11-inch upright iPad (a finger): the sorts under Client's heading are a finger's size", { skip: SKIP }, async () => {
  const invoices = PAGES.find((p) => p.name === "Finance → Invoices")!;
  assert.deepEqual(await problemsOn(invoices, IPADS[2], true, [{ kind: "tapTargets", sel: ".page thead .folded .th-sort", min: 36, what: "Number's and Issued's sorts" }]), []);
});

test("Finance → Accounts on a phone (390×844, a finger): nothing slides sideways, the heading and its buttons on screen, and the Manual account form too", { skip: SKIP }, async () => {
  const accounts = PAGES.find((p) => p.name === "Finance → Accounts")!, form = PAGES.find((p) => p.name === "Finance → Accounts, the Manual account form open")!;
  const head = `.page .page-head-row`, phone = { width: 390, height: 844, side: null };
  assert.deepEqual(await problemsOn(accounts, phone, true, [
    { kind: "onScreen", sel: `${head} .page-title`, what: "the heading" },
    { kind: "onScreen", sel: `${head} > .page-actions > button`, what: "Manual account (and the ⋯ that shows hidden ones)" },
  ]), []);
  assert.deepEqual(await problemsOn(form, phone, true, form.ipad), []);
});

// Studio and Library on a phone (700 and under keeps its own layout). Studio's modes: on main a long name took two lines
// in its button, and on a 390 phone Songs still ran off the edge; now the strip slides sideways when they don't fit.
// Library's top: the heading with Add files beside it, then the search box with Filter beside it.
test("Studio and Library on a phone (390 and 440 wide, a finger): all seven of Studio's modes in reach, Library's heading and search each on a line", { skip: SKIP }, async () => {
  const studio = PAGES.find((p) => p.name === "Studio → Images")!, library = PAGES.find((p) => p.name === "Library")!;
  const all: string[] = [];
  for (const width of [390, 440]) {
    const phone = { width, height: 844, side: null };
    for (const x of await problemsOn(studio, phone, true, [{ kind: "reachable", sel: ".studio-top .studio-mode button", n: 7, what: "a Studio mode" }])) all.push(`${width} Studio: ${x}`);
    for (const x of await problemsOn(library, phone, true, [
      { kind: "inRows", sel: ".studio-top", rows: [[".tool-head-title", "label.btn"], [".lib-search", ".lib-find > :last-child"]], what: "Library's top" },
      { kind: "minWidth", sel: ".studio-top input.input", min: 220, what: "the search box" },
    ])) all.push(`${width} Library: ${x}`);
  }
  assert.deepEqual(all, []);
});

// Studio's prompt bar: Reference and one Options button that says what's picked, then Enhance and Make it at the right.
// Its pickers once took five rows of an upright 11-inch; now the bar is one row with room and never more than two.
const STUDIO = PAGES.find((p) => p.name === "Studio → Images")!;
const BAR = ".studio .composer-bar", CONTROLS = `${BAR} .btn`, GO = `${BAR} .composer-actions > .btn`;
test("Studio → Images' prompt bar: at most two rows on an upright iPad, one row with room, Enhance and Make it at the right", { skip: SKIP }, async () => {
  const all: string[] = [];
  for (const size of [IPADS[2], IPADS[0]]) {
    for (const x of await problemsOn(STUDIO, size, true, [
      { kind: "rows", sel: BAR, items: CONTROLS, max: 2, what: "the prompt bar's controls" },
      { kind: "atRight", sel: `${BAR} .composer-actions`, of: ".composer-bar", what: "Enhance and Make it" },
    ])) all.push(`${size.name}: ${x}`);
  }
  for (const [name, size, touch] of [["desktop", { width: 1440, height: 900, side: true }, false], ["13-inch sideways", IPADS[4], true]] as const) {
    for (const x of await problemsOn(STUDIO, size, touch, [
      { kind: "rows", sel: BAR, items: CONTROLS, max: 1, what: "the prompt bar's controls" },
      { kind: "sharesRow", sel: BAR, items: GO, others: `${BAR} > .btn`, what: "Enhance and Make it" },
    ])) all.push(`${name}: ${x}`);
  }
  assert.deepEqual(all, []);
});

// Four and six goals on a desktop sit in one row, as before the iPad work (repeat(auto-fit, minmax(150px, 1fr)) put up
// to six on one row in ~1056px); on an iPad, rows without a lone box beside an empty slot. Last: they add goals.
// Each sets its own: the seeded three plus the first n - 3 of these on, the rest off (so either runs alone).
const PLAN = PAGES.find((p) => p.name === "Finance → Plan")!;
const GOALS = `.page .plan-tiles:not(:has(> .plan-tile))`;
const EXTRA_GOALS = [
  { id: "test-goal-laptop", kind: "save", name: "New laptop", target: 2200, saved: 400 },
  { id: "test-goal-trip", kind: "save", name: "Family trip", target: 3000, saved: 900, by_date: "2027-07-01" },
  { id: "test-goal-retainer", kind: "earn", name: "Second client retainer", target: 1500, saved: 0 },
];
for (const n of [4, 6]) {
  test(`Finance → Plan with ${n} goals: one row of ${n} on a desktop (1440×900), even rows on every iPad`, { skip: SKIP }, async () => {
    for (const [i, g] of EXTRA_GOALS.entries()) assert.equal((await client(box).post("/os/api/finance/plan/goals", { ...g, active: i < n - 3 ? 1 : 0 })).status, 200);
    const ready: View = { ...PLAN, ready: `${PLAN.ready} && document.querySelectorAll("${GOALS} > .stat").length === ${n}` };
    const all: string[] = [];
    for (const x of await problemsOn(ready, { width: 1440, height: 900, side: true }, false, [{ kind: "perRow", sel: GOALS, n, what: "the goals" }])) all.push(`desktop: ${x}`);
    for (const size of IPADS) for (const x of await problemsOn(ready, size, true, PLAN.ipad)) all.push(`${size.name}: ${x}`);
    assert.deepEqual(all, []);
  });
}

// A song's tags are in its details, under the row: opened from its … menu (Edit details), each saving as it's left. They
// were columns of a table once, and folded as plain words they couldn't be changed on an iPad at all.
const MU_ROW = `[...document.querySelectorAll(".mu-song")].find((r) => r.innerText.includes("Harbor Lights"))`;
const MU_OPEN = `(() => { const n = ${MU_ROW}?.nextElementSibling; return n?.classList.contains("mu-open") ? n : null; })()`;
const MU_FIELD = (name: string) => `[...${MU_OPEN}.querySelectorAll(".mu-tags .field")].find((f) => f.innerText.trim().toLowerCase().startsWith("${name}")).querySelector("input")`;
async function musicPage(size: { width: number; height: number }, touch: boolean) {
  const page: Page = await chrome!.newPage(size, { mobile: touch });
  if (touch) await page.touchOnly();
  await page.smallIpadFit(false); // the natural size (the fit's pass is above)
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(`try { const k = "bwos.layout.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; v.demo = false; v.tabs = []; delete v.active; localStorage.setItem(k, JSON.stringify(v)); } catch {}`);
  await page.goto(`${box.base}/?view=music`);
  await page.waitFor(`document.querySelectorAll(".mu-song").length >= 2`, "the Music list", 30_000);
  await page.eval(`document.fonts.ready.then(() => true)`);
  await page.settle();
  return page;
}
async function openDetails(page: Page, touch: boolean) {
  const press = (el: string, what: string) => (touch ? page.tap(el, what) : page.click(el, what));
  await press(`${MU_ROW}.querySelector(".row-acts button")`, "the song's menu");
  await page.waitFor(`document.querySelector(".ctx-menu .ctx-item")`, "the menu");
  await press(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.innerText.trim() === "Edit details")`, "Edit details");
  await page.waitFor(MU_OPEN, "the song's details");
  await page.settle();
}
test("Music on an 11-inch upright iPad (a finger): Edit details opens every tag's box, and a change is saved and shown", { skip: SKIP }, async () => {
  const page = await musicPage(IPADS[2], true);
  try {
    await openDetails(page, true);
    const ed = await page.eval<{ k: string; h: number; right: number }[]>(`[...${MU_OPEN}.querySelectorAll(".mu-tags .field")].map((f) => { const c = f.querySelector("input").getBoundingClientRect(); return { k: f.innerText.trim().toLowerCase(), h: c.height, right: c.right }; })`);
    assert.deepEqual(ed.map((x) => x.k), ["title", "artist", "album", "track", "year", "genre"], "every tag");
    const vw = await page.eval<number>("innerWidth");
    for (const x of ed) { assert.ok(x.h >= 36, `${x.k}'s box is a finger's size (${x.h}px)`); assert.ok(x.right <= vw + 1, `${x.k}'s box is on screen`); }
    // the album, changed and saved
    await page.fill(MU_FIELD("album"), "Second Light");
    await page.press("Enter");
    const api = client(box);
    let saved = "";
    for (let i = 0; i < 80 && saved !== "Second Light"; i++) { saved = (await api.get(`/os/api/music/lists/${MUSIC_LIST.id}`)).data.tracks.find((t: { id: string }) => t.id === "t000000001").album; if (saved !== "Second Light") await new Promise((r) => setTimeout(r, 50)); }
    assert.equal(saved, "Second Light", "the change reached the server");
    // Done closes it, and the row shows the new album
    await page.tap(`${MU_OPEN}.querySelector(".mu-done")`, "Done");
    await page.waitFor(`!${MU_OPEN}`, "the details closed");
    await page.waitFor(`/Second Light/.test(${MU_ROW}.innerText)`, "the row shows the new album");
  } finally {
    await page.close();
    await client(box).patch(`/os/api/music/lists/${MUSIC_LIST.id}/tracks/t000000001`, { album: "First Light" }); // (as seeded, for a second run of the pictures)
  }
});
test("Music on a desktop (1440×900, a mouse): a row says title, artist and album; every tag is one menu away", { skip: SKIP }, async () => {
  const page = await musicPage({ width: 1440, height: 900 }, false);
  try {
    const row = await page.eval<string>(`${MU_ROW}.innerText`);
    for (const w of ["Harbor Lights", "Coral Avenue", "First Light"]) assert.ok(row.includes(w), `${w} is on the row`);
    assert.equal(await page.eval<boolean>(`!!${MU_OPEN}`), false, "no boxes until they're asked for");
    await openDetails(page, false);
    assert.deepEqual(await page.eval<string[]>(`["title", "artist", "album", "track", "year", "genre"].map((k) => [...${MU_OPEN}.querySelectorAll(".mu-tags .field")].find((f) => f.innerText.trim().toLowerCase() === k)?.querySelector("input").value ?? "(none)")`),
      ["Harbor Lights", "Coral Avenue", "First Light", "", "2026", "Indie"]);
  } finally { await page.close(); }
});
