// The AI usage phone page against a throwaway OS with a made-up crew's week (test/phone-pages/usage.ts): no collector,
// sign-in or outside service is run. See the same pages with: node scripts/phone-page.ts usage [models|days]
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, demoWith, FAKE_KEY, SPEND } from "./phone-pages/usage.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
test("a chart-capable phone gets only the usage projection and keeps the detail pages", async () => {
  const { isUsageChart } = await import("../src/lib/usage-chart.ts");
  assert.equal((await os.page("usage")).data, undefined);
  const root = await os.page("usage", { can: ["data"] });
  assert.ok(isUsageChart(root.data));
  assert.ok(root.data.limits.some((l) => l.used === 91));
  assert.doesNotMatch(JSON.stringify(root.data), /example\.test|account/i);
  assert.equal(JSON.stringify(root.data).includes(FAKE_KEY), false);
  assert.equal((await os.page("usage", { can: ["data"], path: "days" })).data, undefined);
});

const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const WHEN = String.raw`(\d+:\d\d [AP]M|tomorrow|(Mon|Tue|Wed|Thu|Fri|Sat|Sun)( [A-Z][a-z]{2} \d+)?)`;
const plain = (words: string[]) => { for (const line of words) assert.doesNotMatch(line, /\d{4}-\d\d-\d\dT|\berror\b|usedPercent|payg|openai-codex|example\.test|undefined|NaN/i, line); };

test("the OS tab row says which plan is close to its limit", async () => {
  const row = (await os.areas()).find((area) => area.id === "usage")!;
  assert.deepEqual(row, { id: "usage", name: "AI Usage", note: "ChatGPT Pro 91% used", alert: true, locked: false, open: "page", screen: null,
    group: "Crew", page: true, icon: "chart-column", fact: "ChatGPT Pro 91% used" });
});

test("the week: the big numbers, each plan's limits in words, who used the most, the plans", async () => {
  const page = await os.page("usage");
  assert.deepEqual([page.v, page.title, page.sub, page.every], [1, "AI Usage", "Last 7 days · counted 6 min ago", 60]);
  assert.deepEqual(page.tabs, [{ label: "This Week", path: "", on: true }, { label: "By Model", path: "models", on: false }, { label: "By Day", path: "days", on: false }]);
  assert.deepEqual(blocksOf(page, "stats")[0].items, [{ label: "At list prices", value: "$352" }, { label: "Paid in plans", value: "$51" }, { label: "Plans covered", value: "×6.9", tone: "good" }]);
  // (Claude's limits were on file from 4 minutes ago; the OS may have read them again from the stand-in since)
  assert.deepEqual(blocksOf(page, "section").map((block) => [block.label, block.count?.replace(/^(4 min ago|just now)$/, "lately"), block.alert]), [
    ["ChatGPT Pro", undefined, true], ["Claude", "lately", undefined], ["By Agent · 7 Days", "3", undefined], ["Coding Tools · 7 Days", "2", undefined],
    ["By Model · 7 Days", "72", undefined], ["Your Plans", "4", undefined]]);
  const meters = blocksOf(page, "meter");
  assert.deepEqual(meters.map((meter) => [meter.label, meter.value, meter.max, meter.tone]), [
    ["This week", 91, 100, "alert"], ["Each 5 hours", 12, 100, undefined], ["This session", 42, 100, undefined], ["This week", 27, 100, undefined], ["Fable this week", 0, 100, undefined]]);
  for (const [at, used] of [91, 12, 42, 27].entries()) assert.match(meters[at].say, new RegExp(`^${used}% used · resets ${WHEN}$`), meters[at].say);
  assert.match(meters[4].say, new RegExp(`^0% used · resets ${WHEN}$`));
  assert.match(meters[1].say, /^12% used · resets \d+:\d\d [AP]M$/, "one that resets within hours says the hour");
  assert.match(meters[0].say, /^91% used · resets (Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/, "one that resets in days says the day");
  const rows = blocksOf(page, "row");
  assert.deepEqual(rows.slice(0, 5).map((row) => [row.title, row.sub, row.value, row.lead]), [
    ["Juno", "100 million tokens · 210 talks", "$162", { face: "default" }], ["Tomas", "51.7 million tokens · 64 talks", "$84", { face: "tomas" }],
    ["Priya", "20.7 million tokens · 1 talk", "$33", { face: "priya" }],
    ["Claude Code · Alex's laptop", "22 million tokens", "$54", undefined], ["Codex", "9.2 million tokens", "$19", undefined]]);
  assert.deepEqual(rows.find((row) => row.title === "Every model"), { kind: "row", title: "Every model", sub: "72 models this week", open: { path: "models" } });
  assert.deepEqual(rows.slice(-4).map((row) => [row.title, row.sub, row.value]), [["Assistant Pro", undefined, "$200 a month"],
    ["Coding plan", undefined, "$20 a month"], ["Model router", "Pay as you go", undefined], ["Speech credit", "Prepaid credit", "$50 prepaid"]]);
  assert.equal(blocksOf(page, "buttons").length + (page.actions?.length ?? 0), 0, "read-only: no button");
  plain(wordsOf(page));
  assert.ok(!JSON.stringify(page).includes(FAKE_KEY));
});

test("every model: the search box, a long list in parts, and no key in a model's name", async () => {
  const first = await os.page("usage", { path: "models" });
  assert.deepEqual([first.search, first.next, first.tabs![1].on], [{ hint: "Find a model" }, "60", true]);
  assert.deepEqual(first.blocks[0], { kind: "section", label: "By Model · 7 Days", count: "72" });
  assert.deepEqual(first.blocks[1], { kind: "row", title: "Lantern large", sub: "Agents · 96 million tokens", value: "$212" });
  assert.equal(blocksOf(first, "row").length, 60);
  const rest = await os.page("usage", { path: "models", cursor: first.next! });
  assert.deepEqual([rest.blocks.length, rest.next, blocksOf(rest, "section").length], [12, null, 0]);
  assert.deepEqual(rest.blocks.at(-1), { kind: "row", title: "Harbor preview [redacted]", sub: "Agents · 800 thousand tokens", value: "No price", tone: "quiet" });
  const found = await os.page("usage", { path: "models", q: "LANTERN SMALL" });
  assert.deepEqual(blocksOf(found, "row").map((row) => row.title), ["Lantern small"]);
  const laptop = await os.page("usage", { path: "models", q: "laptop" });
  assert.deepEqual(blocksOf(laptop, "row").map((row) => [row.title, row.value]), [["Lantern large", "$54"]]);
  const none = await os.page("usage", { path: "models", q: "no such model" });
  assert.deepEqual([none.blocks.length, none.empty], [0, "No model matches that."]);
  plain(wordsOf([first, rest]));
});

test("day by day: the last 30 days in words, the dearest day marked", async () => {
  const page = await os.page("usage", { path: "days" });
  assert.deepEqual([page.sub, page.tabs![2].on, page.search], ["Last 30 days · counted 6 min ago", true, undefined]);
  const rows = blocksOf(page, "row");
  assert.equal(rows.length, 30);
  assert.match(rows[0].title, /^Today · (Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Z][a-z]{2} \d+$/);
  assert.match(rows[1].title, /^Yesterday · /);
  assert.deepEqual([rows[2].sub, rows[2].value, rows[2].lead], ["17.4 million tokens", "$62", { dot: "live" }]);
  assert.deepEqual([rows[17].sub, rows[17].value, rows[17].tone, rows[17].lead], ["Nothing used", "$0.00", "quiet", { dot: "quiet" }]);
  assert.equal(rows.filter((row) => "dot" in row.lead! && row.lead.dot === "live").length, 1);
  plain(wordsOf(page));
});

test("a page that is not there, a button it never had, and the area switched off", async () => {
  await refused(os.page("usage", { path: "nowhere" }), "not-found");
  await refused(os.page("usage", { path: "models/extra" }), "not-found");
  await refused(os.page("usage", { act: { id: "refresh" } }), "failed", /out of date/);
  await os.feature("usage", false);
  try {
    await refused(os.page("usage"), "off", /AI Usage is turned off on your OS/);
    assert.equal((await os.areas()).some((area) => area.id === "usage"), false);
  } finally { await os.feature("usage", true); }
  assert.equal((await os.page("usage")).title, "AI Usage");
});

test("an OS with no agent of its own, no sign-in and no plans: one calm line on every page, and no fact", async () => {
  const bare = await phone(demoWith({ spend: null, plans: [] }));
  try {
    const row = (await bare.areas()).find((area) => area.id === "usage")!;
    assert.deepEqual([row.page, row.fact, row.alert, row.count], [true, undefined, false, undefined]);
    for (const path of ["", "models", "days"]) {
      const page = await bare.page("usage", { path });
      assert.deepEqual([page.blocks, page.empty], [[], "There is no AI use to count on this OS yet."], path);
    }
  } finally { await bare.stop(); }
});

test("plans listed but nothing counted: the plans still show, under one line that says so", async () => {
  const bare = await phone(demoWith({ spend: null }));
  try {
    const page = await bare.page("usage");
    assert.deepEqual(page.blocks[0], { kind: "text", text: "There is no AI use to count on this OS yet.", look: "quiet" });
    assert.deepEqual(blocksOf(page, "section").map((block) => block.label), ["Your Plans"]);
    assert.equal(blocksOf(page, "stats").length + blocksOf(page, "meter").length, 0);
  } finally { await bare.stop(); }
});

test("an OS that also makes pictures on a Google plan and clips on a Grok sign-in: their limits and counts", async () => {
  const full = await phone(demoWith({ engines: true }));
  try {
    const page = await full.page("usage");
    const labels = blocksOf(page, "section").map((block) => [block.label, block.alert]);
    assert.deepEqual(labels.slice(0, 3), [["ChatGPT Pro", true], ["Claude", undefined], ["Google", true]]);
    assert.deepEqual(blocksOf(page, "meter").slice(5).map((meter) => [meter.label, meter.value, meter.say.replace(/ · resets .*$/, " · resets"), meter.tone]), [
      ["Gemini Models · week", 96, "96% used · resets", "alert"], ["Gemini Models · 5 hours", 8, "8% used · resets", undefined], ["Other models · week", 0, "0% used", undefined]]);
    const rows = Object.fromEntries(blocksOf(page, "row").map((row) => [row.title, row.value ?? row.sub]));
    assert.deepEqual([rows["Made in the last 7 days"], rows["Made in the last 30 days"], rows["Clips in the last 7 days"], rows["Clips in the last 30 days"], rows["millbrook-bot"]], ["6", "9", "3", "4", "53.6M tokens"]);
    assert.ok(labels.some(([label]) => label === "Pictures on Google") && labels.some(([label]) => label === "Video on Grok") && labels.some(([label]) => label === "Other Machines"));
    assert.equal((await full.areas()).find((area) => area.id === "usage")!.fact, "Google 96% used", "the plan closest to its limit");
    plain(wordsOf(page));
  } finally { await full.stop(); }
});

test("Antigravity tokens from another machine appear in coding tools and by model on the phone", async () => {
  const agySpend = {
    ...SPEND,
    devices: [{
      ...SPEND.devices[0],
      sessions: { claudeCode: 9, antigravity: 4 },
      antigravity: {
        models: [{ model: "gemini-4-neon", tokens: { input: 5_000_000, output: 500_000, cache_read: 40_000_000, cache_write: 0 }, total: 45_500_000, cost: null }],
        tokens: 45_500_000, low: 0, high: 0, complete: false,
      },
    }],
  };
  const withAgy = await phone(demoWith({ spend: agySpend }));
  try {
    const page = await withAgy.page("usage");
    const agyTool = blocksOf(page, "row").find((row) => row.title === "Antigravity · Alex's laptop");
    assert.deepEqual(agyTool, { kind: "row", title: "Antigravity · Alex's laptop", sub: "45.5 million tokens", value: "No price", tone: "quiet" });
    const models = await withAgy.page("usage", { path: "models", q: "neon" });
    assert.deepEqual(blocksOf(models, "row"), [{ kind: "row", title: "Gemini 4 neon", sub: "Antigravity · Alex's laptop · 45.5 million tokens", value: "No price", tone: "quiet" }]);
    plain(wordsOf([page, models]));
  } finally { await withAgy.stop(); }
});

test("Claude weekly progress reaches both the usage API and phone without inventing a session", async () => {
  const current = await phone({
    ...demo,
    async seed(box) {
      await demo.seed!(box);
      writeFileSync(join(box.dir, "fake", "claude.usage"), "week-progress");
    },
    async started(_box, owner) {
      const signins = (await owner.get("/os/api/signins?fresh=1")).data.items;
      const card = signins.find((item: { id: string }) => item.id === "claude");
      assert.match(card.detail, /55% of this week's limit left/);
      assert.doesNotMatch(card.detail, /5-hour/);
      const usage = (await owner.get("/os/api/usage")).data.claude;
      assert.equal(usage.weekly.usedPercent, 45);
      assert.equal(usage.history.at(-1).usedPercent, 45);
    },
  });
  try {
    const meters = blocksOf(await current.page("usage"), "meter");
    assert.deepEqual(meters.map((m) => [m.label, m.value]), [
      ["This week", 91], ["Each 5 hours", 12], ["This week", 45], ["Fable this week", 28],
    ]);
  } finally { await current.stop(); }
});
