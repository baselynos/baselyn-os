// Help's answers (src/lib/help-topics.ts) as data, checked so they can't go stale quietly: every answer is 3 to 6 short
// steps in plain words; "Take me there" is a link the OS really follows, into an area the answer only shows with; every
// [button] it names is words the OS really shows (its own source); each OS and each person sees only answers for what
// they have (Kira's OS, Robin's, a viewer on a team space). Plus the how-to video reader (server/help.ts): only real
// lessons, only the files they list, nothing outside the lessons folder. test/help-browser.test.ts clicks through every
// answer on screen.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { HELP_TOPICS, LESSON_AREAS } from "../src/lib/help-topics.ts";
import {
  AREAS, buttons, hostOf, isOpen, isSide, lessonShown, lessonTopic, norm, parse, search, shown, stepsFor, tapWords, videoFor,
  type HelpAction, type HelpCtx, type HelpFormat, type HelpHost, type HelpLesson, type HelpRole, type HelpTopic,
} from "../src/lib/help.ts";
import { FEATURE_KEYS, present, resolveFeatures, type FeatureKey } from "../src/lib/instance-defs.ts";
import { SPACE_IDS, setSpaceViews, viewInSpace } from "../src/lib/spaces.ts";
import { ADDON_CLIENTS } from "../addons/client.ts";
import type { AddonClient } from "../src/lib/addon.ts";

const REPO = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(REPO, p), "utf8");
const STORE = read("src/lib/store.tsx");
// the views and their names in the bar, the link keys the OS follows, and which switch each view and Crew page needs:
// read from lib/store.tsx itself, so a view renamed or a link dropped there shows up here
const LABEL = Object.fromEntries([...STORE.matchAll(/\{ id: "(\w+)", label: "([^"]+)"/g)].map((m) => [m[1], m[2]])) as Record<string, string>;
const LINK_KEYS = JSON.parse(STORE.match(/const LINK_KEYS = (\[[^\]]+\])/)![1]) as string[];
const pairs = (name: string) => Object.fromEntries([...STORE.match(new RegExp(`const ${name}[^=]*= \\{([^}]+)\\}`))![1].matchAll(/(\w+): "(\w+)"/g)].map((m) => [m[1], m[2]])) as Record<string, FeatureKey>;
const VIEW_FEATURE = pairs("VIEW_FEATURE"), CREW_FEATURE = pairs("CREW_FEATURE");
// an add-on's views (addons/client.ts) aren't in lib/store.tsx's text: their names and switches come from the add-on itself
for (const c of ADDON_CLIENTS as readonly AddonClient[]) for (const v of c.views ?? []) { LABEL[v.id] = v.label; if (v.feature) VIEW_FEATURE[v.id] = v.feature as FeatureKey; }
// and the links an add-on's views answer to ("/?leads=desk"): the view, and the switch it needs
const ADDON_LINKS = (ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => c.links ?? []);
LINK_KEYS.push(...ADDON_LINKS.map((l) => l.key));
const SETTINGS_PAGES = [...read("src/views/settings.tsx").match(/type PageId = ([^;]+);/)![1].matchAll(/"(\w+)"/g)].map((m) => m[1]);

const NAMES = { agent: "Mira", owner: "Bruce", brand: "Bruce Works", agentProfile: "default" };
const NAMES_OF_KIRA = { agent: "Alix", owner: "Kira", brand: "Kira", agentProfile: "default" };
const ALL_ON = Object.fromEntries(FEATURE_KEYS.map((k) => [k, true])) as Record<FeatureKey, boolean>;
const ctx = (format: HelpFormat, o: Partial<HelpCtx> = {}): HelpCtx => ({
  format, names: NAMES, role: "owner", has: (k) => ALL_ON[k], label: (v) => LABEL[v] ?? v, place: () => ({ at: "bar" }), ...o,
});

/** Where a "Take me there" link lands, the way lib/store.tsx's followLink reads it (the browser test checks the real one). */
function linkView(go: string): { view: string; needs: FeatureKey[] } | null {
  if (go === "palette" || go === "spaces") return null;
  const q = new URLSearchParams(go.replace(/^\?/, ""));
  for (const k of q.keys()) assert.ok(LINK_KEYS.includes(k), `“${k}” in ${go} is a link the OS follows (store.tsx LINK_KEYS)`);
  const crew = q.get("crew"), view = q.get("view");
  if (q.has("jot")) return { view: "jot", needs: ["jot"] };
  for (const l of ADDON_LINKS) if (q.has(l.key)) return { view: l.view, needs: [l.feature as FeatureKey] }; // an add-on's link
  if (crew !== null) return { view: "agents", needs: ["crew", ...(CREW_FEATURE[crew] ? [CREW_FEATURE[crew]] : [])] };
  if (q.has("studio")) return { view: "studio", needs: ["studio"] };
  for (const k of ["school", "family"] as const) if (q.has(k)) return { view: k, needs: [k] };
  if (q.has("help")) return { view: "help", needs: [] };
  if (view) {
    assert.ok(LABEL[view], `?view=${view} is a view`);
    if (view === "settings" && q.get("section")) assert.ok(SETTINGS_PAGES.includes(q.get("section")!), `a Settings page: ${q.get("section")}`);
    return { view, needs: VIEW_FEATURE[view] ? [VIEW_FEATURE[view]] : [] };
  }
  return null;
}

test("every answer: an id, a question, an area, 3 to 6 steps on a computer and on a phone", () => {
  const ids = HELP_TOPICS.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, "ids are unique");
  assert.ok(HELP_TOPICS.length >= 20, `about 20 questions to start (${HELP_TOPICS.length})`);
  for (const t of HELP_TOPICS) {
    assert.match(t.id, /^[a-z0-9]+(-[a-z0-9]+)*$/, t.id);
    assert.match(t.q, /^[A-Z].*\?$/, `${t.id}: a question`);
    assert.ok(AREAS.some((a) => a.id === t.area), `${t.id}: a known area`);
    assert.ok((t.needs ?? []).every((k) => FEATURE_KEYS.includes(k)), `${t.id}: needs only real switches`);
    assert.ok(!t.for || t.for.every((r) => ["owner", "caller", "viewer"].includes(r)), `${t.id}: real roles`);
    for (const f of ["wide", "phone"] as HelpFormat[]) {
      const n = stepsFor(t, ctx(f)).length;
      assert.ok(n >= 3 && n <= 6, `${t.id} on a ${f === "wide" ? "computer" : "phone"}: ${n} steps (3 to 6)`);
    }
  }
});

test("every OS reads its own names: no answer names Bruce or his crew outright ({agent}, {owner} instead)", () => {
  const NAMES = /\b(Bruce|Mira|Apollo|Jade|Otto|Vulcan|Kira|Alix|Robin|Atlas)\b/;
  const texts = (t: HelpTopic) => [t.q, t.intro ?? "", t.tip ?? "", t.go, ...(t.also ?? []), ...t.steps.flatMap((s) => (typeof s === "string" ? [s] : isOpen(s) ? [s.then ?? ""] : isSide(s) ? [] : [s.say, s.phone ?? ""]))];
  for (const t of HELP_TOPICS) for (const x of texts(t)) assert.doesNotMatch(x, NAMES, `${t.id}: “${x}” names someone; use {agent} or {owner}`);
  assert.equal(search(HELP_TOPICS, "what did Alix say", ctx("wide", { names: NAMES_OF_KIRA }))[0]?.id, "find-old-chat", "Kira's search knows Alix");
});

test("plain Field Manual words: short sentences, no jargon, no hype", () => {
  const JARGON = /\b(navigate|utili[sz]e|functionality|interface|UI|UX|toggle|dashboard|API|config|endpoint|feature flag|simply|just|easily|seamless(ly)?|please|leverage|click here|module|widget)\b/i;
  for (const t of HELP_TOPICS) {
    const texts = [t.q, t.intro ?? "", t.tip ?? "", ...(["wide", "phone"] as HelpFormat[]).flatMap((f) => stepsFor(t, ctx(f)).map((s) => s.text))];
    for (const text of texts.filter(Boolean)) {
      assert.doesNotMatch(text.replace(/\[[^\]]+\]/g, ""), JARGON, // (a button's own words are the button's: [Just a note])
        `${t.id}: plain words in “${text}”`);
      assert.doesNotMatch(text, /!|[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, `${t.id}: no exclamation marks or emoji in “${text}”`);
      for (const sentence of text.split(/(?<=[.?])\s+/)) assert.ok(sentence.split(/\s+/).length <= 20, `${t.id}: a short sentence, not “${sentence}”`);
    }
  }
});

test("Take me there: a link the OS follows, into an area the answer only shows with", () => {
  for (const t of HELP_TOPICS) {
    assert.ok(LABEL[t.view], `${t.id}: lands on a real view (${t.view})`);
    const to = linkView(t.go.replace("{agentProfile}", "default"));
    if (!to) { assert.ok(t.go === "palette" || t.go === "spaces", `${t.id}: ${t.go} is a link`); continue; }
    assert.equal(to.view, t.view, `${t.id}: ${t.go} lands on ${t.view}`);
    for (const k of to.needs) assert.ok((t.needs ?? []).includes(k) || (k === "crew" && (t.needs ?? []).some((n) => ["approvals", "crewSearch", "rooms", "missions", "usage", "schedules"].includes(n))),
      `${t.id}: goes into ${k}, so it only shows when ${k} is on (needs)`);
    for (const s of t.steps) if (isOpen(s)) {
      const k = VIEW_FEATURE[s.open];
      assert.ok(!k || (t.needs ?? []).includes(k) || (k === "crew" && (t.needs ?? []).length > 0), `${t.id}: opens ${s.open}, so it needs ${k}`);
    }
  }
});

// Every file the OS draws from (its views, shell, components and the lists they label things with), without comments,
// and without Help's own files (an answer can't vouch for itself). Demo data counts: the Library's Inbox folder is
// named there.
function uiSource() {
  const files: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.(tsx?|ts)$/.test(n)) files.push(p); } };
  walk(join(REPO, "src"));
  walk(join(REPO, "addons")); // an add-on's screens show words too
  return files.filter((f) => !/\/help[^/]*\.tsx?$|help-topics\.ts$|\/test\//.test(f) && !/addons\/[^/]+\/client\.ts$/.test(f))
    .map((f) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1"))
    .join("\n");
}

// An answer whose words tell someone to press something, with nothing pressing it here, goes out of date unseen (nine had
// by 2026-12-30). So each step that names a button is pressed by test/help-browser.test.ts, but for these, and why.
const UNPRESSED: Record<string, string> = {
  "update-os": "a newer version has to be waiting",
  "add-a-file": "demo mode takes no uploads (the step names where the file went)",
  "new-document": "demo mode makes no files",
  "give-a-task": "a sample project's tasks can't be given to an agent",
  "preview-a-site": "a sample project has no built site",
  "open-in-ai": "a sample project has no Share window",
  "security-check": "a sample project has no Security Check",
};
/** …and these buttons of a step that is walked: they're there only after something the walk doesn't do. */
const LATER: Record<string, string[]> = {
  "bring-in": ["Start the room"], // (it says Start and deliberate once Deliberate is picked, which the walk does)
  "signed-out": ["Hide the terminal"], // (only once Sign in opened one, and everything is signed in in demo mode)
  "message-someone": ["Copy"], // (after an invite is made, and demo mode makes none)
};
test("every button a step names is pressed or looked for by the browser test, on each screen, or is on a short list that says why not", () => {
  // what an action covers: the words it names; a css one stands for one button that has no words of its own to find
  const said = (a: HelpAction) => ("click" in a ? a.click : "see" in a ? a.see : "areaTab" in a ? a.areaTab : "type" in a ? a.into : "side" in a ? "Show side panel" : null);
  const loose: string[] = [], used = new Set<string>();
  const theirs = new Set((ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => c.help?.topics ?? []).map((t) => t.id)); // an add-on's answers are its own to walk
  for (const f of ["wide", "phone"] as HelpFormat[]) for (const t of HELP_TOPICS.filter((x) => !theirs.has(x.id))) stepsFor(t, ctx(f)).forEach((st, i) => {
    const have = st.actions.map(said), free = have.filter((h) => h === null).length;
    const missing = st.parts.filter((p) => p.t === "button" || p.t === "icon").map((p) => p.v).filter((b) => !have.some((h) => h && (h === b || h.startsWith(b))));
    const left = missing.filter((b) => { const ok = LATER[t.id]?.includes(b); if (ok) used.add(`${t.id}: ${b}`); return !ok; });
    if (left.length <= free) return;
    if (UNPRESSED[t.id]) { used.add(t.id); return; }
    loose.push(`${t.id} step ${i + 1} on a ${f === "wide" ? "computer" : "phone"}: [${left.join("], [")}] in “${st.text}”`);
  });
  assert.deepEqual(loose, [], "give the step the click or the look (do:, phoneDo:) for each button it names, or say above why it can't be pressed");
  assert.deepEqual([...Object.keys(UNPRESSED), ...Object.entries(LATER).flatMap(([id, l]) => l.map((b) => `${id}: ${b}`))].filter((k) => !used.has(k)), [], "pressed now: take it off the list");
});

test("an answer about the machine shows only where the machine can do it: a terminal, the Vault; a step about an area that's off stays out", () => {
  const all = (host?: HelpHost) => HELP_TOPICS.filter((t) => shown(t, { has: () => true, role: "owner", host })).map((t) => t.id);
  assert.deepEqual(hostOf({ terminals: false, platform: "darwin" }), { terminals: false, vault: false });
  assert.deepEqual(hostOf({ terminals: true, platform: "linux" }), { terminals: true, vault: true });
  assert.deepEqual(hostOf(undefined), { terminals: true, vault: true }, "nothing said yet");
  const bare = all({ terminals: false, vault: false });
  assert.deepEqual(all().filter((id) => !bare.includes(id)).sort(), ["give-a-key", "open-a-terminal"]);
  const first = HELP_TOPICS.find((t) => t.id === "first-things")!, text = (has: (k: FeatureKey) => boolean) => stepsFor(first, ctx("wide", { has })).map((s) => s.text).join(" ");
  assert.match(text(() => true), /Start a project/);
  assert.doesNotMatch(text((k) => k !== "projects"), /project/i);
});

test("every [button] an answer names is words the OS shows: renamed or gone, the answer fails here", () => {
  const src = uiSource();
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // (a count is worked out on the screen, so only the words after it are looked for: "2 notes match")
  const seen = (words: string) => new RegExp(`(["'\`>]|\\s)${words}(["'\`<…(,$]|\\s|$)`, "m").test(src);
  // (…and a name or a kind the screen fills in is looked for as the gap it's written with: "More for Sam", "Make document")
  const shows = (said: string, words = esc(said.replace(/^\d+ (?=\S)/, ""))) => seen(words) || (/ (Sam|Apollo|document)\b/.test(words) && seen(words.replace(/(?<= )(Sam|Apollo|document)\b/, "\\$?\\{[^}]+\\}")));
  const missing: string[] = [];
  for (const t of HELP_TOPICS) {
    const words = new Set<string>();
    for (const s of t.steps) {
      if (typeof s === "string") buttons(s).forEach((b) => words.add(b));
      else if (isOpen(s)) { if (s.then) buttons(s.then).forEach((b) => words.add(b)); }
      else if (!isSide(s)) {
        [s.say, s.phone ?? ""].flatMap(buttons).forEach((b) => words.add(b));
        const typed = t.steps.flatMap((x) => typeof x !== "string" && !isOpen(x) && !isSide(x) ? (x.do ?? []).flatMap((a) => "type" in a ? [a.type] : []) : []);
        for (const a of s.do ?? []) {
          if (typed.some((x) => x.startsWith("click" in a ? a.click : "see" in a ? a.see : "\0"))) continue; // words the answer itself typed
          if ("click" in a) words.add(a.click); else if ("see" in a) words.add(a.see); else if ("type" in a) words.add(a.into);
        }
      }
    }
    if (t.lands) words.add(t.lands);
    for (const w of words) if (!w.includes("{") && !shows(w)) missing.push(`${t.id}: [${w}]`);
  }
  assert.deepEqual(missing, [], `words no screen shows any more:\n${missing.join("\n")}`);
});

test("the steps a phone reads: Tap for Click, the bar at the bottom, More for what doesn't fit, the list behind its button", () => {
  assert.equal(tapWords("Click [Library], then click the file. [Click to open] stays."), "Tap [Library], then tap the file. [Click to open] stays.");
  // a view's first step with a button in what it opens on (the business add-on's Call desk answer is a real one:
  // addons/business/test/help-business.test.ts)
  const files = HELP_TOPICS.find((t) => t.id === "my-files")!, approvals = HELP_TOPICS.find((t) => t.id === "approvals")!;
  const opener: HelpTopic = { ...files, id: "t-opener", steps: [{ open: "library", then: "It opens on [Inbox]. The newest is at the top." }] };
  const opens = " It opens on Inbox. The newest is at the top.";
  assert.equal(stepsFor(opener, ctx("wide"))[0].text, `Click Library in the bar on the left.${opens}`);
  assert.equal(stepsFor(opener, ctx("phone"))[0].text, `Tap Library at the bottom.${opens}`);
  assert.equal(stepsFor(opener, ctx("phone", { place: () => ({ at: "more" }) }))[0].text, `Tap More at the bottom, then Library.${opens}`);
  assert.deepEqual(stepsFor(opener, ctx("phone", { place: () => ({ at: "more" }) }))[0].actions, [{ click: "More" }, { click: "Library" }]);
  // a computer's window too short for the whole bar: the last icons are behind More there too
  assert.equal(stepsFor(opener, ctx("wide", { place: () => ({ at: "more" }) }))[0].text, `Click More in the bar on the left, then Library.${opens}`);
  assert.deepEqual(stepsFor(opener, ctx("wide", { place: () => ({ at: "more" }) }))[0].actions, [{ click: "More" }, { click: "Library" }]);
  assert.equal(stepsFor(opener, ctx("wide", { place: () => ({ at: "hidden" }) }))[0].text, `Press ⌘K, type Library, then press Enter.${opens}`);
  assert.equal(stepsFor(opener, ctx("wide", { place: () => ({ at: "space", from: "Family", to: "Work", then: "bar" }) }))[0].text,
    `Click Family at the top, pick Work, then click Library in the bar on the left.${opens}`);
  assert.equal(stepsFor(approvals, ctx("wide")).length, 3, "a computer shows Crew's list already");
  assert.equal(stepsFor(approvals, ctx("phone"))[1].text, "Tap Show side panel at the top to open the list.");
  // an icon on screen is an icon in the step; words stay words
  assert.deepEqual(stepsFor(opener, ctx("wide"))[0].parts.filter((p) => p.t !== "text"), [{ t: "icon", v: "Library" }, { t: "button", v: "Inbox" }]);
  assert.deepEqual(stepsFor(opener, ctx("phone", { place: () => ({ at: "more" }) }))[0].parts.filter((p) => p.t !== "text").slice(0, 2), [{ t: "icon", v: "More" }, { t: "button", v: "Library" }], "behind More, Library is a word in a list");
  assert.deepEqual(stepsFor(approvals, ctx("phone"))[1].parts.filter((p) => p.t !== "text"), [{ t: "icon", v: "Show side panel" }]);
  assert.deepEqual(parse("Click <Notifications>."), [{ t: "text", v: "Click " }, { t: "icon", v: "Notifications" }, { t: "text", v: "." }]);
  assert.deepEqual(parse("Press {⌘K}, then [Search]."), [{ t: "text", v: "Press " }, { t: "key", v: "⌘K" }, { t: "text", v: ", then " }, { t: "button", v: "Search" }, { t: "text", v: "." }]);
  const chat = HELP_TOPICS.find((t) => t.id === "chat-with-agent")!;
  assert.equal(stepsFor(chat, ctx("phone", { names: { ...NAMES, agent: "Alix" } }))[1].text, "Tap Alix on the page.", "each OS's own agent");
  assert.equal(stepsFor(chat, ctx("wide"))[1].text, "Click New Chat at the top. The box is ready to type in.", "a computer's Crew opens on a new chat");
});

// ── per person ──────────────────────────────────────────
// What each install has (Mira read the live configs, 2026-10-19): Kira's OS (Alix), Robin's own OS (Atlas), and a team
// space where Robin signs in as a viewer or a caller.
const KIRA = present(resolveFeatures({ projects: false, jot: false, office: false, pages: false, school: false, studio: false, finance: false, missions: false, schedules: false, music: true }), ["leads", "gov", "spaces", "family", "approvals", "rooms", "missions", "signups", "intake", "googleImages", "video", "songs"]);
const ROBIN = present(resolveFeatures({ finance: false, pages: true, school: true, spotify: false, music: false }), ["leads", "gov", "spaces", "family", "approvals", "rooms", "missions", "signups", "intake", "googleImages", "video", "songs"]);
const ids = (has: Record<FeatureKey, boolean>, role: HelpRole = "owner") => HELP_TOPICS.filter((t) => shown(t, { has: (k) => has[k], role })).map((t) => t.id);

test("each OS shows only answers for what it has: Kira's never mention Jot or pictures; Robin's own OS has no approvals", () => {
  const kira = ids(KIRA), robin = ids(ROBIN), bruce = ids(resolveFeatures());
  // (Leads and bids, which neither has: addons/business/test/help-business.test.ts)
  for (const id of ["jot-something", "new-document", "make-a-picture", "switch-spaces", "approvals"]) assert.ok(!kira.includes(id), `Kira's OS: no ${id}`);
  for (const id of ["where-is-everything", "chat-with-agent", "my-files", "find-old-chat", "light-or-dark", "notifications"]) assert.ok(kira.includes(id), `Kira's OS: ${id}`);
  for (const id of ["approvals"]) assert.ok(!robin.includes(id), `Robin's own OS: no ${id}`);
  for (const id of ["jot-something", "new-document", "make-a-picture", "chat-with-agent"]) assert.ok(robin.includes(id), `Robin's own OS: ${id}`);
  assert.ok(bruce.length === HELP_TOPICS.filter((t) => !(t.needs ?? []).some((k) => !resolveFeatures()[k])).length && bruce.includes("approvals"), "Bruce's OS: everything his switches have");
});

test("a view-only sign-in gets no answer for something it can't do", () => {
  // (a caller, the business add-on's role: addons/business/test/help-business.test.ts)
  const viewer = ids(resolveFeatures(), "viewer");
  for (const id of ["approvals", "add-a-file", "new-document", "jot-something", "make-a-picture"]) assert.ok(!viewer.includes(id), `a viewer: no ${id}`);
  for (const id of ["where-is-everything"]) assert.ok(viewer.includes(id), `a viewer: ${id}`);
});

test("Help is in every space, whatever Settings → Spaces says", () => {
  setSpaceViews({ views: { work: ["command"], family: ["family"], school: ["school"] }, known: ["command", "family", "school", "settings"] });
  try { for (const sp of SPACE_IDS) assert.ok(viewInSpace("help", sp) && viewInSpace("settings", sp), `help in ${sp}`); }
  finally { setSpaceViews(null); }
  for (const sp of SPACE_IDS) assert.ok(viewInSpace("help", sp), `help in ${sp} by default`);
});

// ── search ──────────────────────────────────────────────
test("search: by the question, by other ways of asking it, by the steps; nothing for nonsense", () => {
  const all = HELP_TOPICS, c = ctx("wide");
  const top = (q: string) => search(all, q, c)[0]?.id;
  assert.equal(top("readme"), "agent-readme");
  assert.equal(top("Dark mode"), "light-or-dark");
  assert.equal(top("approve"), "approvals");
  assert.equal(top("where are my files"), "my-files");
  assert.equal(top("upload"), "add-a-file");
  assert.equal(top("talk to mira"), "chat-with-agent");
  assert.deepEqual(search(all, "zebra quantum", c), []);
  assert.equal(search(all, "   ", c).length, all.length, "no words: every answer");
  assert.equal(norm("Where's my agent's README?"), "where is my agent is readme");
});

// ── the how-to videos ───────────────────────────────────
const L = (o: Partial<HelpLesson>): HelpLesson => ({ id: "x", number: 1, question: "", series: "", area: "", next: "", steps: [], help: [], made: "", video: { wide: { mp4: "a.mp4", poster: null, vtt: null, seconds: 30 } }, ...o });
test("a video goes with the answer its lesson names, else the one asked the same way; one for what this build lacks waits", () => {
  const t = (q: string, o: Partial<HelpLesson> = {}) => lessonTopic(L({ question: q, ...o }), HELP_TOPICS, NAMES)?.id ?? null;
  assert.equal(t("Where is everything?"), "where-is-everything");
  assert.equal(t("Where did it save?"), "my-files", "the video's question is another way of asking it");
  assert.equal(t("How do I jot something down?"), "jot-something");
  assert.equal(t("Is there a video about nothing?"), null);
  assert.equal(t("Something else entirely?", { help: ["approvals"] }), "approvals", "a lesson can name its answer");
  assert.equal(t("How do I start a chat with Mira?"), "chat-with-agent", "with this OS's names in it");
  const has = (k: FeatureKey) => resolveFeatures()[k];
  assert.equal(lessonShown(L({ area: "Music" }), { Music: null }, has), false, "an area this build doesn't have yet waits");
  assert.equal(lessonShown(L({ area: "Music" }), LESSON_AREAS, (k) => ALL_ON[k]), true, "an OS with Music on has its videos");
  assert.equal(lessonShown(L({ area: "Music" }), LESSON_AREAS, (k) => k !== "music"), false, "an OS without Music has no Music videos");
  assert.equal(lessonShown(L({ area: "Getting around" }), LESSON_AREAS, has), true, "an area nobody listed shows");
  const both = L({ video: { wide: { mp4: "w.mp4", poster: null, vtt: null, seconds: 1 }, phone: { mp4: "p.mp4", poster: null, vtt: null, seconds: 1 } } });
  assert.equal(videoFor(both, "phone")?.mp4, "p.mp4");
  assert.equal(videoFor(both, "wide")?.mp4, "w.mp4");
  assert.equal(videoFor(L({}), "phone")?.mp4, "a.mp4", "only a wide cut: the phone plays it");
});

const tmp = mkdtempSync(join(tmpdir(), "bwos-help-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
test("server/help.ts reads only real lessons and serves only the files they list", async () => {
  const lib = join(tmp, "library"), folder = "How-to videos", base = join(lib, folder);
  mkdirSync(join(lib, "Inbox"), { recursive: true });
  writeFileSync(join(lib, "Inbox", "private.mp4"), "x");
  const put = (dir: string, m: unknown, files: string[]) => {
    mkdirSync(join(base, dir), { recursive: true });
    for (const f of files) writeFileSync(join(base, dir, f), "x");
    writeFileSync(join(base, dir, "lesson.json"), typeof m === "string" ? m : JSON.stringify(m));
  };
  const files = { "wide.mp4": { name: "a-wide.mp4" }, "wide.jpg": { name: "a-wide.jpg" }, "wide.vtt": { name: "a-wide.vtt" }, "phone.mp4": { name: "a-phone.mp4" } };
  put("How-to 02 - B", { id: "robin-02-b", number: 2, question: "How do I B?", title: "B", link: "/?leads=desk", series: "Robin", area: "Leads", seconds: { wide: 36.04, phone: 37 }, next: "C?", steps: ["One", 7, "Two"], help: ["call-list", "Bad Id"], files }, ["a-wide.mp4", "a-wide.jpg", "a-wide.vtt", "a-phone.mp4"]);
  put("How-to 01 - A", { id: "robin-01-a", number: 1, question: "Where is A?", link: "https://example.com/?view=x", series: "Robin", area: "Getting around", files: { "wide.mp4": { name: "a-wide.mp4" }, "wide.jpg": { name: "missing.jpg" } } }, ["a-wide.mp4"]);
  put("escape", { id: "esc", question: "Out?", files: { "wide.mp4": { name: "../../Inbox/private.mp4" } } }, []);
  put("no video", { id: "novid", question: "No video?", files: {} }, []);
  put("home", { id: "robin-00-home", number: 0, question: "Home?", link: "/", series: "Robin", files: { "wide.mp4": { name: "h.mp4" } } }, ["h.mp4"]);
  put("bad id", { id: "Not An Id", question: "Bad?", files: { "wide.mp4": { name: "v.mp4" } } }, ["v.mp4"]);
  put("broken", "{ not json", []);
  put("twin", { id: "robin-01-a", question: "Twin?", files: { "wide.mp4": { name: "t.mp4" } } }, ["t.mp4"]);
  put("big", { id: "big", question: "Big?", files: { "wide.mp4": { name: "b.mp4" } }, pad: "x".repeat(70_000) }, ["b.mp4"]);
  mkdirSync(join(base, ".hidden"), { recursive: true });
  const cfg = join(tmp, "config.json");
  writeFileSync(cfg, JSON.stringify({ host: "127.0.0.1", port: 1, library: { root: lib }, help: { lessons: folder } }));
  process.env.BWOS_CONFIG = cfg;
  process.env.BWOS_DATA = join(tmp, "data");
  const help = await import("../server/help.ts");
  const got = help.lessons();
  assert.equal(got.note, null);
  assert.deepEqual(got.lessons.map((l) => l.id), ["robin-00-home", "robin-01-a", "robin-02-b"], "only real lessons, in order, one per id");
  assert.equal(got.lessons[0].link, "/?view=command", "the front page is Command");
  got.lessons.shift();
  const b = got.lessons[1];
  assert.deepEqual(b.steps, ["One", "Two"]);
  assert.equal(b.title, "B");
  assert.equal(b.link, "/?leads=desk", "Training's Take me there: a link inside the OS");
  assert.equal(got.lessons[0].link, null, "a link that leaves the OS is dropped");
  assert.deepEqual(b.help, ["call-list"]);
  assert.deepEqual(b.video, {
    wide: { mp4: `${folder}/How-to 02 - B/a-wide.mp4`, poster: `${folder}/How-to 02 - B/a-wide.jpg`, vtt: `${folder}/How-to 02 - B/a-wide.vtt`, seconds: 36 },
    phone: { mp4: `${folder}/How-to 02 - B/a-phone.mp4`, poster: null, vtt: null, seconds: 37 },
  });
  assert.equal(got.lessons[0].video.wide?.poster, null, "a file that isn't there isn't listed");
  assert.equal(help.lessonFile(`${folder}/How-to 02 - B/a-wide.vtt`), join(base, "How-to 02 - B", "a-wide.vtt"));
  for (const p of ["Inbox/private.mp4", `${folder}/escape/../../Inbox/private.mp4`, `${folder}/How-to 02 - B/lesson.json`, `${folder}/bad id/v.mp4`, ""]) {
    assert.throws(() => help.lessonFile(p), (e: any) => e.code === 404, `not served: ${p}`);
  }
  assert.equal(help.lessonsFolder("../Inbox"), "How-to videos", "the folder stays inside the Library");
  assert.equal(help.lessonsFolder("~proj/x"), "How-to videos");
  assert.equal(help.lessonsFolder("Videos/How-to"), "Videos/How-to");
  assert.match(help.readLessons(lib, "Nope").note ?? "", /No how-to videos yet/, "no folder yet: said once, not an error");
  assert.equal(relative(lib, join(lib, folder)), folder);
});
