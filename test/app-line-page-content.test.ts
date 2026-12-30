// The Content phone page against a throwaway OS with a made-up bakery's content (test/phone-pages/content.ts).
// See the same pages with: node scripts/phone-page.ts content [ideas | x | instagram | video/<id> …]
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, FAKE_KEY, made, shipWords } from "./phone-pages/content.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const tabs = (page: { tabs?: { label: string; on?: boolean; count?: number }[] }) => page.tabs!.map((tab) => [tab.label, !!tab.on, tab.count]);

test("the videos: what is in the works first, in the screen's own groups, and the OS tab's row", async () => {
  const area = (await os.areas()).find((item) => item.id === "content")!;
  assert.deepEqual([area.group, area.page, area.fact, area.count], ["Content", true, "2 posts to review", undefined]);
  const page = await os.page("content");
  assert.deepEqual([page.title, page.sub, page.search], ["Content Studio", "2 videos in the works", { hint: "Find a video" }]);
  assert.deepEqual(tabs(page), [["Videos", true, 2], ["Watch Later", false, undefined], ["Ideas", false, 44], ["X", false, 2], ["Instagram", false, 1]]);
  assert.deepEqual(blocksOf(page, "section").map((block) => [block.label, block.count]), [["In the Works", "2"], ["Published", "1"]]);
  assert.deepEqual(blocksOf(page, "card"), [
    { kind: "card", title: "Three new plates in the front-window light", label: "Script", open: { path: "video/" + made.script },
      body: "Next: Record the honey loaf take\nWaiting on Nadia, for the new plates\n2 things still needed\n1 script draft to look at" },
    { kind: "card", title: "The counter at opening", label: "Ready to record", tone: "alert", open: { path: "video/" + made.blocked }, body: "Blocked: The new sign is not up yet" },
    { kind: "card", title: "Why the oven stays on overnight", label: "Published", open: { path: "video/" + made.out } },
  ]);
  assert.deepEqual(blocksOf(await os.page("content", { q: "COUNTER" }), "card").map((card) => card.title), ["The counter at opening"]);
  const none = await os.page("content", { q: "no such video" });
  assert.deepEqual([none.blocks.length, none.empty], [0, "No video matches that."]);
});

test("one video: where it stands, its script as a file, what it still needs, its files", async () => {
  const page = await os.page("content", { path: "video/" + made.script });
  assert.deepEqual([page.title, page.sub], ["Three new plates in the front-window light", "Script"]);
  assert.deepEqual(blocksOf(page, "fields")[0].items, [{ label: "Stage", value: "Script" }, { label: "Next step", value: "Record the honey loaf take" },
    { label: "Waiting on", value: "Nadia, for the new plates" }, { label: "Ships", value: shipWords() }]);
  assert.deepEqual(blocksOf(page, "section").map((block) => [block.label, block.count]),
    [["The Idea", undefined], ["Script", undefined], ["Still Needed", "2 of 3"], ["Script Drafts to Look At", "1"], ["Files", undefined]]);
  assert.deepEqual(blocksOf(page, "row").map((row) => [row.title, row.sub, row.lead, row.tone, row.id]), [
    ["Close-up of the honey loaf, 5 seconds", "B-roll · Alex", { check: false, act: "need" }, undefined, made.needs[0]],
    ["Thumbnail with the front window", "Thumbnail · Editor · suggested by Tomas", { check: false, act: "need" }, undefined, made.needs[1]],
    ["A calm track for the open", "Music / licensing · Alex", { check: true, act: "need" }, "quiet", made.needs[2]],
  ]);
  const [script, draft] = blocksOf(page, "file");
  assert.deepEqual([script.file.fileName, script.file.kind, script.sub], ["script.md", "note", "The working script"]);
  const read = await os.open(script.file);
  assert.ok(read.ok && read.r.view.as === "markdown" && read.r.view.text === "# Three new plates\n\nOpen on the window. The upload key is [redacted].\n");
  assert.deepEqual([draft.file.name, draft.sub], ["Script draft from Tomas", "Tighter hook · just now"]);
  const words = await os.open(draft.file);
  assert.ok(words.ok && words.r.view.as === "markdown" && words.r.view.text.startsWith("# Three new plates, tighter"));
  const [picture] = blocksOf(page, "pictures")[0].items;
  assert.deepEqual([picture.file.kind, picture.thumb?.mime], ["picture", "image/webp"]);
  const small = await os.open(picture.thumb!);
  assert.ok(small.ok && small.r.view.as === "media");
  assert.ok(!JSON.stringify(page).includes(FAKE_KEY));

  const blocked = await os.page("content", { path: "video/" + made.blocked });
  assert.deepEqual(blocked.blocks[0], { kind: "card", title: "Blocked", tone: "alert", body: "The new sign is not up yet" });
  const out = await os.page("content", { path: "video/" + made.out });
  assert.deepEqual(blocksOf(out, "row"), [{ kind: "row", title: "Watch it where it was published", open: { url: "https://video.example/watch/oven" } }]);
  await refused(os.page("content", { path: "video/nosuchvideo" }), "not-found", /no longer in Content/);
  await refused(os.page("content", { path: "video/" + made.script + "/more" }), "not-found");
  await refused(os.page("content", { path: "storage" }), "not-found");
});

test("a tick on something a video still needs is kept, and only on that video's own list", async () => {
  const path = "video/" + made.script, need = made.needs[0];
  const ticked = await os.page("content", { path, act: { id: "need", row: need, on: true } });
  assert.equal(ticked.say, "Ticked off.");
  assert.deepEqual(blocksOf(ticked, "row").find((row) => row.id === need)!.lead, { check: true, act: "need" });
  assert.equal(blocksOf(ticked, "section").find((block) => block.label === "Still Needed")!.count, "1 of 3");
  // two phones ticking the same row do not undo each other: it is already what was asked, and nothing is done twice
  const again = await os.page("content", { path, act: { id: "need", row: need, on: true } });
  assert.deepEqual([again.say, blocksOf(again, "row").find((row) => row.id === need)!.lead], [undefined, { check: true, act: "need" }]);
  const back = await os.page("content", { path, act: { id: "need", row: need, on: false } });
  assert.deepEqual([back.say, blocksOf(back, "row").find((row) => row.id === need)!.lead], ["Back on the list.", { check: false, act: "need" }]);
  const onOs = await os.owner.get("/os/api/content/" + made.script);
  assert.equal(onOs.data.needs.find((item: any) => item.id === need).status, "todo");

  // a press is only taken for a row that is on that page right now, and a tick must say what the box should become
  const STALE = /That changed since you opened it\. Pull down and try again\./;
  const needs = async () => JSON.stringify((await os.owner.get("/os/api/content/" + made.script)).data.needs);
  const before = await needs();
  await refused(os.page("content", { path, act: { id: "need", row: made.needs[3], on: true } }), "failed", STALE);            // dropped on the OS
  await refused(os.page("content", { path, act: { id: "need", row: "nosuchneed", on: true } }), "failed", STALE);
  await refused(os.page("content", { path, act: { id: "need", on: true } }), "failed", STALE);
  await refused(os.page("content", { path, act: { id: "need", row: need } }), "failed", STALE);                               // no `on`: a second send must not flip it back
  await refused(os.page("content", { path: "video/" + made.blocked, act: { id: "need", row: need, on: true } }), "failed", STALE); // another video's list
  await refused(os.page("content", { act: { id: "need", row: need, on: true } }), "failed", STALE);                           // the list of videos
  await refused(os.page("content", { path: "x", act: { id: "need", row: need, on: true } }), "failed", STALE);
  await assert.rejects(os.page("content", { path: path + "/more", act: { id: "need", row: need, on: true } }), (error: any) => error.kind === "not-found");
  assert.equal(await needs(), before, "none of those changed anything");
  // an archived video has left every list: its page and its ticks go with it
  await os.owner.put("/os/api/content/" + made.script, { archived: true });
  try {
    await refused(os.page("content", { path }), "not-found", /no longer in Content/);
    await refused(os.page("content", { path, act: { id: "need", row: need, on: true } }), "not-found");
    assert.equal(await needs(), before);
  } finally { await os.owner.put("/os/api/content/" + made.script, { archived: false }); }
  for (const id of ["publish", "delete", "archive", "status", "post"]) await refused(os.page("content", { path, act: { id, row: need } }), "failed", /out of date/);
});

test("ideas: cards with who saved each, in parts, searched, and one opened whole", async () => {
  const page = await os.page("content", { path: "ideas" });
  assert.deepEqual([page.sub, page.next, page.search], ["44 ideas", "40", { hint: "Find an idea" }]);
  assert.deepEqual(tabs(page)[2], ["Ideas", true, 44]);
  const cards = blocksOf(page, "card");
  assert.equal(cards.length, 40);
  assert.deepEqual({ ...cards[0], body: "" }, { kind: "card", title: "A week of bread, one loaf a day", label: "From Tomas · just now", body: "", open: { path: "idea/" + made.idea } });
  assert.ok(cards[0].body!.length <= 260 && cards[0].body!.endsWith("…"), "a long idea is cut on the list");
  assert.equal(cards[1].label, "Yours · just now");
  const rest = await os.page("content", { path: "ideas", cursor: "40" });
  assert.deepEqual([rest.next, rest.blocks.map((block) => block.kind)], [null, Array(4).fill("card")]);
  assert.deepEqual(blocksOf(await os.page("content", { path: "ideas", q: "proof" }), "card").map((card) => card.title), ["How long a loaf should proof"]);
  assert.equal((await os.page("content", { path: "ideas", q: "no such idea" })).empty, "No idea matches that.");

  const whole = await os.page("content", { path: "idea/" + made.idea });
  assert.match(blocksOf(whole, "text")[0].text, /^Seven short clips[\s\S]+standing at the counter\. $/);
  assert.deepEqual(blocksOf(whole, "fields")[0].items.map((item) => [item.label, item.value]).filter(([label]) => label !== "Saved"),
    [["Saved by", "Tomas"], ["What it is", "A note"], ["Tags", "series, bread"]]);
  const link = await os.page("content", { path: "idea/" + made.link });
  assert.deepEqual(blocksOf(link, "row"), [{ kind: "row", title: "Open the link in your browser", open: { url: "https://video.example/watch/proofing" } }]);
  await refused(os.page("content", { path: "idea/nosuchidea" }), "not-found", /no longer in Content/);
});

test("X: the crew's suggestions wait for a yes or a no, and a yes only plans the post", async () => {
  const page = await os.page("content", { path: "x" });
  assert.equal(page.sub, "Approving a post plans it. You still post it yourself.");
  assert.deepEqual(blocksOf(page, "section").map((block) => [block.label, block.count]), [["Waiting for Your Yes", "2"], ["Your Drafts", "1"], ["Approved", "1"], ["Posted", "1"]]);
  // the list never offers Approve: a post is approved only where its whole text is on screen
  const cards = blocksOf(page, "card"), first = cards.find((card) => card.id === made.suggested)!;
  assert.deepEqual(first, { kind: "card", id: made.suggested, title: "Three new plates in the window this week. Come see the honey loaf before 10.", label: "From Tomas · A post",
    body: "Why: The new plates are the news this week.", open: { path: "x/" + made.suggested },
    actions: [{ id: "aside", label: "Not this one", confirm: "Set this post aside?" }] });
  assert.deepEqual(cards.map((card) => (card.actions ?? []).map((action) => action.id)), [["aside"], ["aside"], [], [], []]);
  assert.equal(cards.some((card) => card.title.includes("yeast")), false, "a post that was set aside is not listed");

  const one = await os.page("content", { path: "x/" + made.suggested });
  assert.deepEqual([one.title, one.sub, blocksOf(one, "text")[0].text], ["A post", "From Tomas · Waiting for your yes", first.title]);
  // the yes button carries a stamp of the words it is for
  const approve = blocksOf(one, "buttons")[0].actions[0].id;
  assert.match(approve, /^approve~[0-9a-f]{16}$/);
  assert.deepEqual(blocksOf(one, "buttons")[0].actions, [
    { id: approve, label: "Approve", look: "yellow", confirm: "Approve this post? That plans it for a day. You still post it yourself." },
    { id: "aside", label: "Not this one", confirm: "Set this post aside?" }]);
  const STALE = /That changed since you opened it\. Pull down and try again\./;
  const stateOf = async (id: string) => ((await os.owner.get("/os/api/content/x?dismissed=1")).data.drafts as { id: string; state: string }[]).find((item) => item.id === id)!.state;

  // a yes from the list is refused, whatever row it names: only the post's own page shows that button
  await refused(os.page("content", { path: "x", act: { id: approve, row: made.suggested } }), "failed", STALE);
  await refused(os.page("content", { path: "x", act: { id: approve } }), "failed", STALE);
  await refused(os.page("content", { path: "x/" + made.second, act: { id: approve, row: made.suggested } }), "failed", STALE);
  // a yes without the stamp, with another post's stamp, or pressed on a page that never had it
  await refused(os.page("content", { path: "x/" + made.suggested, act: { id: "approve" } }), "failed", STALE);
  await refused(os.page("content", { path: "x/" + made.suggested, act: { id: "approve~0000000000000000" } }), "failed", STALE);
  await refused(os.page("content", { path: "x/" + made.second, act: { id: approve } }), "failed", STALE);
  await refused(os.page("content", { path: "ideas", act: { id: "aside", row: made.suggested } }), "failed", STALE);
  await refused(os.page("content", { path: "video/" + made.script, act: { id: "aside", row: made.suggested } }), "failed", STALE);
  assert.equal(await stateOf(made.suggested), "suggested");
  // the draft is rewritten on the OS after the phone drew it: the yes was for other words, so it is refused
  const words = first.title;
  await os.owner.patch("/os/api/content/x/" + made.suggested, { body: "Rewritten since: the honey loaf is back on Friday." });
  await refused(os.page("content", { path: "x/" + made.suggested, act: { id: approve } }), "failed", STALE);
  assert.equal(await stateOf(made.suggested), "suggested", "a yes for words that are no longer the draft approves nothing");
  for (const hidden of ["🥐", "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000"]) {
    await os.owner.patch("/os/api/content/x/" + made.suggested, { body: "Fresh bread. " + hidden });
    const covered = await os.page("content", { path: "x/" + made.suggested });
    assert.ok(!JSON.stringify(covered).includes(hidden));
    assert.deepEqual(blocksOf(covered, "buttons").flatMap((block) => block.actions.map((action) => action.label)), ["Not this one"]);
    assert.match(blocksOf(covered, "text").at(-1)!.text, /approve the full post/);
    assert.equal(await stateOf(made.suggested), "suggested");
  }
  await os.owner.patch("/os/api/content/x/" + made.suggested, { body: words });
  const yes = await os.page("content", { path: "x/" + made.suggested, act: { id: approve } });
  assert.match(yes.say!, /^Approved for \S.*\. Post it yourself when the day comes\.$/);
  assert.deepEqual([yes.sub, blocksOf(yes, "buttons").length], ["From Tomas · Approved", 0]);
  const list = await os.page("content", { path: "x" });
  assert.deepEqual(blocksOf(list, "section").map((block) => [block.label, block.count]), [["Waiting for Your Yes", "1"], ["Your Drafts", "1"], ["Approved", "2"], ["Posted", "1"]]);
  await refused(os.page("content", { path: "x/" + made.suggested, act: { id: approve } }), "failed", STALE);
  await refused(os.page("content", { path: "x", act: { id: "aside", row: made.suggested } }), "failed", STALE);
  const no = await os.page("content", { path: "x", act: { id: "aside", row: made.second } });
  assert.deepEqual([no.say, blocksOf(no, "card").some((card) => card.id === made.second)], ["Set aside.", false]);
  await refused(os.page("content", { path: "x/" + made.second, act: { id: approve } }), "failed", STALE);
  await refused(os.page("content", { path: "x/nosuchpost", act: { id: approve } }), "not-found");
  const mine = blocksOf(await os.page("content", { path: "x/" + made.draft }), "buttons")[0].actions[0].id;
  const own = await os.page("content", { path: "x/" + made.draft, act: { id: mine } });
  assert.deepEqual([own.sub, blocksOf(own, "buttons").length], ["Yours · Approved", 0]);
  const aside = await os.page("content", { path: "x/" + made.second });
  assert.deepEqual([aside.sub, blocksOf(aside, "buttons").length], ["From Juno · Set aside", 0]);

  // on the OS: approved and set aside, and nothing marked posted
  const onOs = (await os.owner.get("/os/api/content/x?dismissed=1")).data.drafts as { id: string; state: string; postedAt: string | null }[];
  const state = (id: string) => onOs.find((item) => item.id === id)!;
  assert.deepEqual([state(made.suggested).state, state(made.second).state, state(made.draft).state], ["approved", "dismissed", "approved"]);
  assert.deepEqual([state(made.suggested).postedAt, state(made.draft).postedAt], [null, null]);
  await refused(os.page("content", { path: "x/nosuchpost" }), "not-found", /no longer in Content/);
});

test("Instagram: each post as a card, and one opened with its caption and pictures", async () => {
  const page = await os.page("content", { path: "instagram" });
  assert.deepEqual(blocksOf(page, "card"), [{ kind: "card", title: "The honey loaf, three ways", label: "Harbor Street Bakery · Idea",
    body: "Three plates, one loaf. In the window all week. #bread #bakery", open: { path: "ig/" + made.gram } }]);
  const one = await os.page("content", { path: "ig/" + made.gram });
  assert.deepEqual([one.title, one.sub], ["The honey loaf, three ways", "Harbor Street Bakery · Idea"]);
  assert.deepEqual(blocksOf(one, "fields")[0].items, [{ label: "Account", value: "Harbor Street Bakery" }, { label: "What it is", value: "A carousel" },
    { label: "Where it stands", value: "Idea" }, { label: "Made by", value: "Tomas" }]);
  assert.equal(blocksOf(one, "text")[0].text, "Three plates, one loaf. In the window all week.\n\n#bread #bakery");
  const grid = blocksOf(one, "pictures")[0].items;
  assert.deepEqual(grid.map((item) => [item.file.name, item.file.fileName, item.thumb?.name, item.thumb?.mime]), [["Plate one", "plate-one.png", "Plate one", "image/webp"], ["Plate two", "plate-two.png", "Plate two", "image/webp"]]);
  const opened = await os.open(grid[0].file);
  assert.ok(opened.ok && opened.r.view.as === "media");
  assert.equal(blocksOf(one, "buttons").length, 0, "nothing on the phone posts or changes a post");
  await refused(os.page("content", { path: "ig/nosuchpost" }), "not-found", /no longer in Content/);
  assert.equal((await os.page("content", { path: "instagram", q: "no such post" })).empty, "No post matches that.");
});

test("no ids or raw statuses in the words, the area switched off, and an OS with nothing in it", async () => {
  for (const path of ["", "watch", "watch/old", "watch/watched", "watch/picks", "ideas", "x", "instagram", "video/" + made.script, "x/" + made.suggested, "ig/" + made.gram]) {
    const page = await os.page("content", { path });
    const shown = wordsOf({ ...page, tabs: [], blocks: page.blocks.map((block) => ({ ...block, id: "", open: undefined, file: undefined, files: undefined, items: block.kind === "pictures" ? [] : (block as any).items })) });
    for (const line of shown) assert.doesNotMatch(line, /\b[0-9a-f]{12}\b|ready-to-record|\btodo\b|suggested\b(?! by)|dismissed|\bundefined\b|\bnull\b|\/tmp\//, `${path}: ${line}`);
  }
  await os.feature("content", false);
  try {
    await refused(os.page("content"), "off", /Content Studio is turned off on your OS/);
    await refused(os.page("content", { path: "x/" + made.draft, act: { id: "approve" } }), "off");
    assert.equal((await os.areas()).some((area) => area.id === "content"), false);
  } finally { await os.feature("content", true); }

  const bare = await phone({ env: () => ({ BWOS_PREVIEWS: "off" }) });
  try {
    assert.deepEqual([(await bare.page("content")).empty, (await bare.page("content", { path: "ideas" })).empty, (await bare.page("content", { path: "x" })).empty,
      (await bare.page("content", { path: "instagram" })).empty], ["No videos yet. Start one in Content on your OS.", "No ideas saved yet.", "No X posts yet.", "No Instagram posts yet."]);
    assert.deepEqual((await bare.page("content")).tabs!.map((tab) => tab.count), [undefined, undefined, undefined, undefined, undefined]);
    assert.equal((await bare.areas()).find((area) => area.id === "content")!.fact, "No videos in the works");
  } finally { await bare.stop(); }
});

test("the owner's browser can correct an approved X post and save publication details", async () => {
  const route = "/os/api/content/x";
  const edit = async (id: string, patch: object) => (await os.owner.patch(route + "/" + id, patch)).data;
  const target = "https://x.com/sample/status/12345";
  const made = await os.owner.post(route, { kind: "reply", body: "The shop opens at seven.", targetUrl: target });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const draft = made.data;
  const day = "2026-12-09";
  assert.equal((await edit(draft.id, { state: "approved", day })).state, "approved");
  const body = "The shop opens at eight.", edited = await edit(draft.id, { body });
  assert.deepEqual([edited.body, edited.state, edited.day], [body, "approved", day]);
  const otherTarget = "https://x.com/sample/status/45678";
  const retargeted = await edit(draft.id, { targetUrl: otherTarget });
  assert.deepEqual([retargeted.targetUrl, retargeted.state, retargeted.day], [otherTarget, "approved", day]);
  const postedUrl = "https://x.com/sample/status/91234", postedBody = "The shop opens at eight on Saturday.";
  const posted = await edit(draft.id, { body: postedBody, postedUrl });
  assert.deepEqual([posted.body, posted.state, posted.day, posted.postedUrl], [postedBody, "posted", day, postedUrl]);
  assert.ok(posted.postedAt);

  await edit(draft.id, { state: "approved" });
  const dismissed = await edit(draft.id, { body: "We are closed on Saturday.", state: "dismissed" });
  assert.deepEqual([dismissed.body, dismissed.state], ["We are closed on Saturday.", "dismissed"]);

  await edit(draft.id, { state: "approved" });
  const correctedUrl = "https://x.com/sample/status/91235";
  const combined = await edit(draft.id, { body: postedBody, postedUrl: correctedUrl, state: "dismissed" });
  assert.deepEqual([combined.body, combined.postedUrl, combined.state], [postedBody, correctedUrl, "dismissed"]);
});

test("the phone leaves approval on the OS if it shows only part of a draft or cannot show its reply target", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { join } = await import("node:path");
  const { data: long } = await os.owner.post("/os/api/content/x", { body: "Begin draft." });
  const db = new DatabaseSync(join(os.box.dir, "data", "content.sqlite"));
  try { db.prepare("update x_drafts set body = ? where id = ?").run("w".repeat(4000) + "The rest of the draft.", long.id); }
  finally { db.close(); }
  const preview = await os.page("content", { path: "x/" + long.id });
  assert.ok(!wordsOf(preview).join("\n").includes("The rest of the draft."));
  assert.equal(blocksOf(preview, "buttons").length, 0);
  const reply = await os.owner.post("/os/api/content/x", { kind: "reply", body: "Thanks for the order.", targetUrl: "http://x.com/sample/status/78901" });
  assert.equal(reply.status, 200, JSON.stringify(reply.data));
  assert.equal(blocksOf(await os.page("content", { path: "x/" + reply.data.id }), "buttons").length, 0);
});
