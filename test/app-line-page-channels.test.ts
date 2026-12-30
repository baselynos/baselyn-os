// The Channels phone page (server/app-line/pages/channels.ts) over the phone line, against a throwaway OS with made-up
// channels (test/phone-pages/channels.ts): the OS tab's row, the list by section, one channel's posts and links, a note
// and a link dropped in, Mark read, refusals in plain words, the switches, and a look that writes nothing.
// See the same pages with: node scripts/phone-page.ts channels [<channel id>]
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import type { PageBlock, PageDoc } from "../server/app-line/protocol/messages.ts";
import { TEST_ZONE } from "./clock.ts";
import { problems } from "./phone-pages/check.ts";
import { demo, IDS } from "./phone-pages/channels.ts";
import { blocksOf, phone, wordsOf, type PageAsk, type Phone } from "./phone-pages/demo.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });

const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const book = (id: string) => readFileSync(join(os.box.dir, "data", "channels", `${id}.json`), "utf8");
const area = async () => (await os.areas()).find((found) => found.id === "channels");
/** A page, checked the way the app checks it (test/phone-pages/check.ts). */
async function page(ask: PageAsk = {}) {
  const got = await os.page("channels", ask);
  assert.deepEqual(problems(got), [], `channels/${ask.path ?? ""}`);
  return got;
}
const titles = (got: PageDoc) => blocksOf(got, "row").map((item) => item.title);
const rowOf = (got: PageDoc, title: string) => blocksOf(got, "row").find((item) => item.title === title)!;
const cards = (got: PageDoc) => blocksOf(got, "card");
/** The words a phone shows (ids, paths and link targets left out). */
const shownWords = (got: PageDoc) => wordsOf(got.blocks.map((block: PageBlock) => {
  const { id: _id, open: _open, ...rest } = block as PageBlock & { id?: string; open?: unknown };
  return rest;
})).concat(got.title, got.sub ?? "");
const owner = { feed: async (id: string) => (await os.owner.get(`/os/api/channels/${id}`)).data as any, overview: async () => (await os.owner.get("/os/api/channels")).data as any };

test("a look writes nothing: a reply the OS never heard the end of stays on disk as it was, and nothing is read", async () => {
  const before = book(IDS.general);
  assert.match(before, /"state":"working"/);
  await os.areas();
  for (const path of ["", "unread", IDS.general, IDS.inbox, IDS.links]) await page({ path });
  await page({ q: "general" });
  assert.equal(book(IDS.general), before, "a look from a phone wrote to the channel's file");
  // the page says it didn't finish (it never will: nobody is reading it)
  const general = await page({ path: IDS.general });
  assert.equal(cards(general)[0].body, "Juno's reply didn't finish. Open the chat to see where it got to.");
  assert.deepEqual([(await owner.overview()).unread, (await owner.overview()).needsYou], [4, 1], "a look marked something read");
  // the OS's own screen saves it, as it always has
  assert.equal((await os.owner.get(`/os/api/channels/${IDS.general}`)).status, 200);
  assert.match(book(IDS.general), /"state":"failed"/);
});

test("os.areas: Channels sits on the Crew shelf after Rooms, and says what needs Alex", async () => {
  const areas = await os.areas(), ids = areas.map((found) => found.id);
  assert.deepEqual(await area(), { id: "channels", name: "Channels", note: "1 needs you", alert: true, locked: false, open: "page", screen: null,
    group: "Crew", page: true, icon: "hash", fact: "1 needs you", count: 1 });
  assert.equal(ids.indexOf("channels"), ids.indexOf(ids.includes("rooms") ? "rooms" : "crew") + 1);
});

test("the list: section by section in the OS's order, each channel with what's new; archived ones stay on the OS", async () => {
  const list = await page();
  assert.deepEqual([list.title, list.sub, list.every], ["Channels", "1 needs you · 4 unread", 30]);
  assert.deepEqual(list.tabs, [{ label: "All", path: "", on: true, count: 5 }, { label: "Unread", path: "unread", on: false, count: 3 }]);
  assert.deepEqual(list.search, { hint: "Find a channel" });
  assert.deepEqual(blocksOf(list, "section"), [{ kind: "section", label: "Inbox and Capture", count: "3" }, { kind: "section", label: "Command Center", count: "2", alert: true }]);
  assert.deepEqual(titles(list), ["#inbox", "#links", "#ideas", "#general", "#recaps"]);
  assert.deepEqual(blocksOf(list, "row").map((item) => [item.value, item.lead, item.tone]), [
    ["1 new", { dot: "live" }, undefined], ["1 new", { dot: "live" }, undefined], [undefined, { dot: "quiet" }, undefined],
    ["Needs you", { dot: "alert" }, "alert"], [undefined, { dot: "quiet" }, undefined],
  ]);
  assert.match(rowOf(list, "#general").sub!, /^Day-to-day talk with your agent\. · \d+ min ago$/);
  assert.equal(rowOf(list, "#ideas").sub, "Ideas for the shop. · No posts yet");
  assert.deepEqual(blocksOf(list, "row").map((item) => item.open), Object.values({ a: IDS.inbox, b: IDS.links, c: IDS.ideas, d: IDS.general, e: IDS.recaps }).map((path) => ({ path })));
  // Mark read is offered on what has something new, and a slide only to an app that draws one
  assert.deepEqual(blocksOf(list, "row").map((item) => item.actions?.map((action) => action.label) ?? []), [["Mark read"], ["Mark read"], [], ["Mark read"], []]);
  assert.equal(blocksOf(list, "row").some((item) => "slide" in item), false);
  const sliding = await os.page("channels", { can: ["slide"] });
  assert.equal(rowOf(sliding, "#general").slide, "read");
  assert.equal(rowOf(sliding, "#recaps").slide, undefined);
  for (const gone of ["#flyers", "#millbrook"]) assert.equal(titles(list).includes(gone), false, gone);
  assert.doesNotMatch(shownWords(list).join("\n"), /ch-0|sec-0|default|tomas\b/);

  const fresh = await page({ path: "unread" });
  assert.deepEqual([titles(fresh), fresh.tabs![1].on], [["#inbox", "#links", "#general"], true]);
  assert.deepEqual(titles(await page({ q: "RECAPS" })), ["#recaps"]);
  assert.deepEqual(titles(await page({ q: "capture" })), ["#inbox", "#links", "#ideas"], "a section's name finds its channels");
  const none = await page({ q: "no such channel" });
  assert.deepEqual([none.blocks.length, none.empty], [0, "No channel matches that."]);
});

test("one channel: what it's for and who answers, then its posts newest first, and a look marks nothing read", async () => {
  const general = await page({ path: IDS.general });
  assert.deepEqual([general.title, general.sub, general.every, general.next], ["#general", "Command Center · 1 needs you", 30, null]);
  assert.deepEqual(blocksOf(general, "fields")[0].items, [{ label: "What it's for", value: "Day-to-day talk with your agent." }, { label: "Agent", value: "Juno" }]);
  assert.deepEqual(blocksOf(general, "section"), [{ kind: "section", label: "Posts", count: "1 needs you", alert: true }]);
  assert.deepEqual(blocksOf(general, "buttons")[0].actions, [{ id: "read", label: "Mark read" }]);
  assert.deepEqual(general.actions!.map((action) => [action.id, action.label, action.look, action.ask?.long]), [["note", "Post a note", "yellow", true], ["link", "Drop a link", undefined, undefined]]);
  const [thread, needs, brief, mine] = cards(general);
  // the chat that thread went to isn't in Hermes' database: no link that would only open on "That conversation isn't available"
  assert.deepEqual([thread.title, "open" in thread], ["Juno, which day is quieter at the market?", false]);
  // The newest post is twenty minutes old, which can put it on the previous calendar day.
  const posted = new Date(JSON.parse(book(IDS.general)).activity);
  const calendar = new Intl.DateTimeFormat("en-US", { timeZone: TEST_ZONE });
  const day = calendar.format(posted) === calendar.format(Date.now()) ? "Today" : "Yesterday";
  const time = posted.toLocaleTimeString("en-US", { timeZone: TEST_ZONE, hour: "numeric", minute: "2-digit" });
  assert.equal(thread.label, `You to Juno · ${day} ${time}`);
  assert.deepEqual([needs.title, needs.body, needs.tone], ["Pick a delivery slot", "Harbor Street Bakery needs the van on Thursday or Friday. Which one?", "alert"]);
  assert.match(needs.label!, /^Needs you · Juno · /);
  // Markdown's marks are off: the heading is the title, a list's dashes are dots
  assert.deepEqual([brief.title, brief.body], ["Morning brief", "Three orders came in overnight.\n\n• Nadia: two dozen rolls\n• Priya: a sheet cake"]);
  assert.match(brief.label!, /^New · Juno · /);
  assert.deepEqual([mine.title, mine.body, mine.tone], ["Van is booked for the market on Saturday.", undefined, undefined]);
  assert.match(mine.label!, /^You · /);
  assert.equal((await area())!.fact, "1 needs you", "opening a channel marked it read");

  // a link opens on the phone only when it's https and the phone can open it; a plain http one, or one the phone can't
  // open, is shown and left to the OS; one saved before Channels was as strict is checked again and never shown, not
  // even its label (a label can be the address itself)
  const links = await page({ path: IDS.links });
  const [post] = cards(links);
  assert.deepEqual([post.title, post.body], ["Flour supplier price list", "Millbrook Mills put their prices up. Rye is the big one."]);
  assert.match(post.label!, /^New · Tomas · /);
  assert.deepEqual(blocksOf(links, "row"), [
    { kind: "row", title: "Price list", lead: { tag: "Link" }, sub: "millbrook.example/prices", open: { url: "https://millbrook.example/prices" } },
    { kind: "row", title: "lantern.example/menu", lead: { tag: "Link" }, sub: "lantern.example/menu · Not a secure link, so open it on your OS" },
    { kind: "row", title: "A link", lead: { tag: "Link" }, sub: "Not shown here: open the channel on your OS to see why" },
    { kind: "row", title: "A link", lead: { tag: "Link" }, sub: "Not shown here: open the channel on your OS to see why" },
    { kind: "row", title: "Mill camera", lead: { tag: "Link" }, sub: "[::1]:8443/menu · The phone can't open this one, so open it on your OS" },
  ]);
  assert.doesNotMatch(JSON.stringify(links), /code=|ab12|%0D|Friday|Order form/i, "a link that was refused as it was shown still came through");
  assert.deepEqual(blocksOf(links, "fields")[0].items.map((item) => item.value), ["Links worth keeping, with a line on why.", "Tomas, when you ask on the OS"]);

  // a filed Crew chat with a reply Alex hasn't read: it opens in the phone's own talks
  const inbox = await page({ path: IDS.inbox });
  const [filed, call] = cards(inbox);
  assert.deepEqual([filed.title, filed.body, filed.open], ["Flyer follow-up", "New reply in the chat", { talk: "h:default:flyer-chat" }]);
  assert.match(filed.label!, /^New reply · Filed chat · /);
  assert.equal(call.title, "Call Nadia about the Friday order");

  // nothing posted yet
  const ideas = await page({ path: IDS.ideas });
  assert.deepEqual(blocksOf(ideas, "text").map((block) => block.text), ["Nothing here yet. Drop a note or a link below."]);
  assert.deepEqual([blocksOf(ideas, "section").length, blocksOf(ideas, "buttons").length, ideas.sub], [0, 0, "Inbox and Capture · All read"]);
  for (const got of [general, links, inbox, ideas]) assert.doesNotMatch(shownWords(got).join("\n"), /ch-0|sec-0|p0000|flyer-chat|market-chat|\*\*/);
});

test("a long channel comes in parts, the older posts after the newer", async () => {
  const first = await page({ path: IDS.recaps });
  assert.deepEqual(cards(first).map((item) => item.title), Array.from({ length: 20 }, (_, i) => `End of day recap ${25 - i}`));
  assert.equal(first.next, "6");
  const rest = await page({ path: IDS.recaps, cursor: first.next! });
  assert.deepEqual([cards(rest).map((item) => item.title), rest.next, rest.actions, blocksOf(rest, "fields").length],
    [["End of day recap 5", "End of day recap 4", "End of day recap 3", "End of day recap 2", "End of day recap 1"], null, undefined, 0]);
  await refused(os.page("channels", { path: IDS.recaps, cursor: "the start" }), "failed", /out of date/);
});

test("an archived channel can be read, and takes no posts from the phone", async () => {
  const flyers = await page({ path: IDS.flyers });
  assert.deepEqual(blocksOf(flyers, "text").map((block) => block.text), ["This channel is archived. Bring it back from Channels on your OS to post in it."]);
  assert.equal(flyers.actions, undefined);
  assert.equal(cards(flyers)[0].title, "Spring sale flyer, second draft.");
  await refused(os.page("channels", { path: IDS.flyers, act: { id: "note", text: "One more draft" } }), "failed", /changed since you opened it/);
  assert.equal((await owner.feed(IDS.flyers)).posts.length, 1);
});

test("a note: it lands at the top as Alex's own, once, and goes to nobody", async () => {
  const got = await os.page("channels", { path: IDS.ideas, act: { id: "note", text: "Ask Priya about the cake board\r\nShe wants it by Friday." } });
  assert.equal(got.say, "Posted.");
  const [top] = cards(got);
  assert.deepEqual([top.title, top.body], ["Ask Priya about the cake board", "She wants it by Friday."]);
  assert.match(top.label!, /^You · Today /);
  // the same press again (its answer lost on the way) posts nothing more
  await os.page("channels", { path: IDS.ideas, act: { id: "note", text: "Ask Priya about the cake board\r\nShe wants it by Friday." } });
  const posts = (await owner.feed(IDS.ideas)).posts;
  assert.equal(posts.length, 1);
  assert.deepEqual([posts[0].kind, posts[0].by, posts[0].body, posts[0].to, posts[0].threadRef, posts[0].answer, posts[0].links], ["post", "owner", "Ask Priya about the cake board\nShe wants it by Friday.", undefined, undefined, undefined, []]);
  await refused(os.page("channels", { path: IDS.ideas, act: { id: "note", text: "   " } }), "failed", /^Write something first\.$/);
  await refused(os.page("channels", { path: IDS.ideas, act: { id: "note" } }), "failed", /^Write something first\.$/);
  await refused(os.page("channels", { path: IDS.ideas, act: { id: "note", text: "x".repeat(8001) } }), "failed", /up to 8,000 letters/);
  assert.equal((await owner.feed(IDS.ideas)).posts.length, 1);
});

test("a link: http or https only, checked by Channels the way an agent's link is, with a few words as its title", async () => {
  const got = await os.page("channels", { path: IDS.ideas, act: { id: "link", text: "  https://harbor-street.example/order-form   Friday order form " } });
  assert.equal(got.say, "Link posted.");
  const top = cards(got)[0];
  assert.deepEqual([top.title, top.body], ["Friday order form", undefined]);
  assert.deepEqual(blocksOf(got, "row")[0], { kind: "row", title: "harbor-street.example/order-form", lead: { tag: "Link" }, sub: "harbor-street.example/order-form", open: { url: "https://harbor-street.example/order-form" } });
  let saved = (await owner.feed(IDS.ideas)).posts.at(-1);
  assert.deepEqual([saved.title, saved.body, saved.links, saved.by], ["Friday order form", "", [{ label: "", url: "https://harbor-street.example/order-form" }], "owner"]);

  // an address typed without https:// gets it; a link alone shows as its own row under who posted it
  const bare = await os.page("channels", { path: IDS.ideas, act: { id: "link", text: "lantern.example/menu" } });
  const posts = bare.blocks.slice(bare.blocks.findIndex((block) => block.kind === "section") + 1);
  assert.equal(posts[0].kind, "text");
  assert.match((posts[0] as { text: string }).text, /^You · Today /);
  assert.deepEqual(blocksOf(bare, "row")[0].open, { url: "https://lantern.example/menu" });
  saved = (await owner.feed(IDS.ideas)).posts.at(-1);
  assert.deepEqual([saved.title, saved.body, saved.links], [undefined, "", [{ label: "", url: "https://lantern.example/menu" }]]);
  // a plain http address is taken, and shown without a tap
  await os.page("channels", { path: IDS.ideas, act: { id: "link", text: "http://millbrook.example/notes Mill notes" } });
  assert.deepEqual((await owner.feed(IDS.ideas)).posts.at(-1).links, [{ label: "", url: "http://millbrook.example/notes" }]);
  // more words than a title holds are the post's words
  const long = "Notes from the mill visit about rye, spelt and the new delivery days. ".repeat(3).trim();
  await os.page("channels", { path: IDS.ideas, act: { id: "link", text: `https://millbrook.example/visit ${long}` } });
  saved = (await owner.feed(IDS.ideas)).posts.at(-1);
  assert.deepEqual([saved.title, saved.body], [undefined, long]);

  // a host and a port typed without https:// is a web address, never taken for a scheme like javascript:
  const port = await os.page("channels", { path: IDS.ideas, act: { id: "link", text: "lantern.example:8443/menu Market menu" } });
  assert.equal(port.say, "Link posted.");
  saved = (await owner.feed(IDS.ideas)).posts.at(-1);
  assert.deepEqual([saved.title, saved.links], ["Market menu", [{ label: "", url: "https://lantern.example:8443/menu" }]]);
  assert.deepEqual(blocksOf(port, "row")[0].open, { url: "https://lantern.example:8443/menu" });
  // an https address the phone can't open itself is saved, and shown as words with where to open it
  await os.page("channels", { path: IDS.ideas, act: { id: "link", text: "https://[::1]:8443/menu Mill camera" } });
  assert.deepEqual((await owner.feed(IDS.ideas)).posts.at(-1).links, [{ label: "", url: "https://[::1]:8443/menu" }]);
  const camera = cards(await page({ path: IDS.ideas }))[0];
  assert.equal(camera.title, "Mill camera");
  assert.deepEqual(blocksOf(await page({ path: IDS.ideas }), "row")[0], { kind: "row", title: "[::1]:8443/menu", lead: { tag: "Link" }, sub: "[::1]:8443/menu · The phone can't open this one, so open it on your OS" });

  const count = (await owner.feed(IDS.ideas)).posts.length;
  const CARRIES = /^That link carries a key, a token or a sign-in/, HIDDEN = /line break or another hidden character/;
  for (const [typed, say] of [
    // a sign-in by its name, whatever its length: an OAuth code, a short key, token or sig, after the # too
    ["https://harbor-street.example/callback?code=4f2a&state=xy", CARRIES], ["https://harbor-street.example/?key=k1", CARRIES], ["https://harbor-street.example/?token=abc", CARRIES],
    ["https://harbor-street.example/x?sig=ab", CARRIES], ["https://harbor-street.example/app#/done?code=x1", CARRIES], ["https://harbor-street.example/#access_token=a1&token_type=bearer", CARRIES],
    ["https://harbor-street.example/?Refresh-Token=r", CARRIES], ["harbor-street.example/login?password=pw", CARRIES],
    // a line break or another control character, as typed (before the words are taken apart) or percent-written
    ["https://lantern.example/menu\r\nSet-Cookie: a=b", HIDDEN], ["https://lantern.example/menu\nFriday menu", HIDDEN], ["https://lantern.example/menu\tMarket", HIDDEN],
    ["https://lantern.example/menu%0D%0ASet-Cookie:%20a=b", HIDDEN], ["https://lantern.example/menu%250d%250a", HIDDEN], ["https://lantern.example/%00menu", HIDDEN], ["https://lantern.example/a%7Fb", HIDDEN],
    // a line or a paragraph separator (U+2028, U+2029: the words would split there), as typed or percent-written
    ["https://lantern.example/menu\u2028Friday menu", HIDDEN], ["https://lantern.example/menu\u2029Friday menu", HIDDEN], ["https://lantern.example/menu%E2%80%A8", HIDDEN],
    // a sign-in inside a callback address inside the address
    ["https://harbor-street.example/login?next=https%3A%2F%2Flantern.example%2Fcb%3Fcode%3Dab Login", CARRIES],
    ["javascript:alert(1)", /starting with https:\/\/ or http:\/\//], ["JavaScript:alert(document.cookie) look", /starting with https:\/\/ or http:\/\//],
    ["data:text/html,<b>hi</b>", /starting with https:\/\/ or http:\/\//], ["vbscript:msgbox(1)", /starting with https:\/\/ or http:\/\//],
    ["file:///private/notes.txt", /starting with https:\/\/ or http:\/\//], ["mailto:nadia@example.com", /starting with https:\/\/ or http:\/\//],
    ["not a web address", /isn't a web address/], ["https://nadia:secret@harbor-street.example/", /user name or password/],
    ["https://hooks.example/send?token=MADEUP1234abcdEFGH", /^That link carries a key, a token or a sign-in/], ["https://", /isn't a web address/], [" ", /^Paste a web address first\.$/],
  ] as const) await refused(os.page("channels", { path: IDS.ideas, act: { id: "link", text: typed } }), "failed", say);
  assert.equal((await owner.feed(IDS.ideas)).posts.length, count, "a refused link was posted");
});

test("Channels itself checks a note's title and links, and only a note takes them", async () => {
  const post = (body: unknown) => os.owner.post(`/os/api/channels/${IDS.ideas}/posts`, body);
  for (const url of ["javascript:alert(1)", "data:text/html,hi", "ftp://mill.example/a"]) {
    const r = await post({ text: "", note: true, links: [{ url }] });
    assert.equal(r.status, 400, url);
    assert.match(JSON.stringify(r.data), /http or https/i);
  }
  assert.equal((await post({ text: "", note: true, links: [{ url: "https://x.example/?api_key=MADEUP1234abcdEFGH" }] })).status, 400);
  // the same checks as the phone's, for the OS's own screen and for an agent: a sign-in by its name however short, and a
  // control character however it's written
  for (const [url, say] of [["https://mill.example/cb?code=ab", /carries a key/], ["https://mill.example/?key=k", /carries a key/], ["https://mill.example/#/cb?id_token=x", /carries a key/],
    ["https://mill.example/?sig=1", /carries a key/], ["https://mill.example/a%0d%0ab", /hidden character/], ["https://mill.example/a\r\nb", /hidden character/],
    ["https://mill.example/a%2500", /hidden character/], ["https://mill.example/a\u0085b", /hidden character/], ["https://mill.example/a%C2%85b", /hidden character/],
    // a sign-in inside an address inside the address (a callback, percent-written once or twice, after a ? or a #)
    ["https://harbor-street.example/login?next=https%3A%2F%2Flantern.example%2Fcb%3Fcode%3Dab", /carries a key/],
    ["https://harbor-street.example/login?next=https%253A%252F%252Flantern.example%252Fcb%253Fsig%253D1", /carries a key/],
    ["https://harbor-street.example/#/done?next=%2Fcb%3Fkey%3Dk", /carries a key/], ["https://harbor-street.example/go?to=%2Fcb%3Bid_token%3Dx", /carries a key/],
    // a line or paragraph separator, as it is or percent-written, and an address still percent-written after every look
    ["https://mill.example/a\u2028b", /hidden character/], ["https://mill.example/a\u2029b", /hidden character/],
    ["https://mill.example/a%E2%80%A8b", /hidden character/], ["https://mill.example/a%25E2%2580%25A9b", /hidden character/],
    ["https://mill.example/a%25252525252541", /too deep to check/], ["https://mill.example/?next=%252525252525253Fcode%25252525252525253Dab", /too deep to check/]] as const) {
    const r = await post({ text: "", note: true, links: [{ url }] });
    assert.equal(r.status, 400, url);
    assert.match(JSON.stringify(r.data), say, url);
  }
  // ...while an ordinary address with its own words in it stays, and so does one carrying another plain address
  for (const url of ["https://mill.example/list?zip_code=92101&sort_key=name&keyword=rye", "https://mill.example/caf%C3%A9?price=%E2%82%AC5", "https://mill.example/guide#how-tokens-work",
    "https://harbor-street.example/login?next=https%3A%2F%2Flantern.example%2Fmenu%3Fday%3Dfriday"]) {
    const r = await post({ text: "", note: true, links: [{ url }] });
    assert.equal(r.status, 200, url);
  }
  assert.match(JSON.stringify((await post({ text: "For Juno", links: [{ url: "https://mill.example/" }] })).data), /Only a note takes a title or links/);
  assert.match(JSON.stringify((await post({ text: "For Juno", title: "Mill", note: false })).data), /Only a note takes a title or links/);
  assert.match(JSON.stringify((await post({ text: "", title: "Only a title", note: true })).data), /Write something first/);
  assert.match(JSON.stringify((await post({ text: "x", title: "<b>Mill</b>", note: true })).data), /plain words/);
  const ok = await post({ text: "Order day moved.", title: "Spring order", links: [{ label: "Order form", url: "https://harbor-street.example/spring" }], note: true });
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.data.post.title, ok.data.post.links, ok.data.sent], ["Spring order", [{ label: "Order form", url: "https://harbor-street.example/spring" }], null]);
  // the web's own note is as it always was
  const plain = await post({ text: "Just words", note: true });
  assert.deepEqual([plain.status, plain.data.post.title, plain.data.post.links], [200, undefined, []]);
});

test("Mark read: from the list and from a channel; Needs you clears; a chat's reply is left for Crew, and said so", async () => {
  const fromList = await os.page("channels", { act: { id: "read", row: IDS.general } });
  assert.equal(fromList.say, "Marked read.");
  const general = rowOf(fromList, "#general");
  assert.deepEqual([general.value, general.tone, general.lead, general.actions], [undefined, undefined, { dot: "quiet" }, undefined]);
  assert.deepEqual(blocksOf(fromList, "section")[1], { kind: "section", label: "Command Center", count: "2" });
  assert.deepEqual(await area(), { id: "channels", name: "Channels", note: "2 unread", alert: false, locked: false, open: "page", screen: null, group: "Crew", page: true, icon: "hash", fact: "2 unread" });
  const read = await page({ path: IDS.general });
  assert.deepEqual([read.sub, blocksOf(read, "buttons").length, blocksOf(read, "section")[0].count], ["Command Center · All read", 0, undefined]);
  const needs = cards(read).find((item) => item.title === "Pick a delivery slot")!;
  assert.deepEqual([needs.tone, /^Juno · /.test(needs.label!)], [undefined, true]);
  const web = (await owner.overview()).channels.find((c: any) => c.id === IDS.general);
  assert.deepEqual([web.unread, web.needsYou], [0, 0], "the OS's own Channels screen agrees");
  // a second press on a row that has nothing new: that button is no longer there
  await refused(os.page("channels", { act: { id: "read", row: IDS.general } }), "failed", /changed since you opened it/);

  // from the channel's own page
  const links = await os.page("channels", { path: IDS.links, act: { id: "read" } });
  assert.deepEqual([links.say, links.sub], ["Marked read.", "Inbox and Capture · All read"]);
  assert.equal((await area())!.fact, "1 unread");

  // #inbox's new post is read; the filed chat's reply is read in Crew, up to what was on screen there
  const inbox = await os.page("channels", { path: IDS.inbox, act: { id: "read" } });
  assert.equal(inbox.say, "Marked read. New replies in the chats with Juno are still to read in Crew.");
  assert.equal((await area())!.fact, "1 unread");
  // the OS's own Mark read, with what its Crew list showed, reads it
  const marks = (await os.owner.get("/os/api/comms/marks")).data as { tops: Record<string, number> };
  assert.equal((await os.owner.post(`/os/api/channels/${IDS.inbox}/read`, { upTo: marks.tops })).status, 200);
  assert.equal((await area())!.fact, "All caught up");
  const list = await page();
  assert.equal(list.sub, "All caught up");
  const fresh = await page({ path: "unread" });
  assert.deepEqual([fresh.blocks.length, fresh.empty], [0, "All caught up."]);
});

test("a channel or a page that isn't there, and a button that isn't one", async () => {
  await refused(os.page("channels", { path: "ch-99999999" }), "not-found", /^That channel is no longer on your OS\.$/);
  for (const path of ["nowhere", `${IDS.general}/extra`, "unread/more", "..%2Fchannels", "%E0%A4%A"]) await refused(os.page("channels", { path }), "not-found");
  await refused(os.page("channels", { path: IDS.general, act: { id: "archive" } }), "failed", /out of date/);
  await refused(os.page("channels", { path: "ch-99999999", act: { id: "note", text: "Hello" } }), "not-found", /no longer on your OS/);
  await refused(os.page("channels", { act: { id: "read", row: "ch-99999999" } }), "failed", /changed since you opened it/);
  await refused(os.page("channels", { act: { id: "note", row: IDS.ideas, text: "Hello" } }), "failed", /changed since you opened it/);
  await refused(os.page("channels", { act: { id: "read" } }), "failed", /changed since you opened it/);
});

test("switched off: Channels, or Crew under it, takes Channels off the phone", async () => {
  const res = await os.call("os.page", { area: "channels" });
  assert.ok(res.ok && "transfer" in res.r);
  await os.feature("channels", false);
  try {
    assert.equal((await os.areas()).some((found) => found.id === "channels"), false);
    await refused(os.page("channels"), "off", /^Channels is turned off on your OS\.$/);
    await refused(os.page("channels", { path: IDS.ideas, act: { id: "note", text: "While off" } }), "off");
    await refused(os.pull((res.r as { transfer: string }).transfer), "off");
  } finally { await os.feature("channels", true); }
  await os.feature("crew", false);
  try {
    assert.equal((await os.areas()).some((found) => found.id === "channels"), false);
    await refused(os.page("channels"), "off");
  } finally { await os.feature("crew", true); }
  assert.equal((await page()).title, "Channels");
  assert.equal((await owner.feed(IDS.ideas)).posts.some((p: any) => p.body === "While off"), false);
});

test("an OS with no channels yet: the phone says so and starts none; the OS's own screen does", async () => {
  const empty = await phone({ config: demo.config });
  try {
    const index = join(empty.box.dir, "data", "channels", "channels.json");
    const row = (await empty.areas()).find((found) => found.id === "channels");
    assert.deepEqual([row?.fact, row?.alert], ["No channels yet", false]);
    const none = await empty.page("channels");
    assert.deepEqual([none.blocks.length, none.empty, none.sub], [0, "No channels yet. Open Channels in Crew on your OS to start them.", undefined]);
    assert.equal(existsSync(index), false, "a look from a phone made the starting set");
    assert.equal((await empty.owner.get("/os/api/channels")).status, 200);
    assert.equal(existsSync(index), true);
    const started = await empty.page("channels");
    assert.ok(blocksOf(started, "row").length > 0);
    assert.equal(started.sub, "All caught up");
  } finally { await empty.stop(); }
});

test("a post of nothing but emoji is still a post, and a run of them never leaves a part empty", async () => {
  const post = async (text: string) => assert.equal((await os.owner.post(`/os/api/channels/${IDS.recaps}/posts`, { text, note: true })).status, 200, text);
  const EMOJI = "An emoji (see it in Channels on your OS)";
  await post("🍰");
  const [cake] = cards(await page({ path: IDS.recaps }));
  assert.deepEqual([cake.title, cake.body], [EMOJI, undefined]);
  assert.match(cake.label!, /^You · Today /);
  // twenty more: the newest part is all of them, and every part after it has posts in it until the last
  for (const e of ["🎂", "👍🏽", "🇺🇸", "🧁🍞", "❤️", "🎉", "🥖", "☕", "🍩", "🔥", "✅", "👏", "🙏", "📦", "🚚", "🧾", "⭐", "🍪", "🥐", "🎈"]) await post(e);
  let got = await page({ path: IDS.recaps });
  const all = [...cards(got)];
  assert.deepEqual([cards(got).length, cards(got).every((item) => item.title === EMOJI), got.next !== null], [20, true, true]);
  while (got.next) {
    got = await page({ path: IDS.recaps, cursor: got.next });
    assert.ok(cards(got).length > 0, "a part came back empty with more after it");
    all.push(...cards(got));
  }
  assert.deepEqual(all.map((item) => item.title), [...Array.from({ length: 21 }, () => EMOJI), ...Array.from({ length: 25 }, (_, i) => `End of day recap ${25 - i}`)]);
});

/** Bytes the files in a folder take, together. */
const sizeOf = (dir: string) => readdirSync(dir).reduce((n, name) => n + statSync(join(dir, name)).size, 0);

test("Channels stops at its size for Alex's own posts too, from the phone and from the OS's own screen", async () => {
  // (just past what the made-up channels take: no post fits)
  const full = await phone({ ...demo, env: (box) => ({ ...demo.env!(box), BWOS_CHANNELS_QUOTA_BYTES: String(sizeOf(join(box.dir, "data", "channels")) + 64) }) });
  try {
    const FULL = /^Channels are full on this OS, so that wasn't posted\. Take some old posts out of Channels on your OS, then post again\.$/;
    await refused(full.page("channels", { path: IDS.ideas, act: { id: "note", text: "Ask Priya about the cake board" } }), "failed", FULL);
    await refused(full.page("channels", { path: IDS.ideas, act: { id: "link", text: "https://harbor-street.example/order-form Order form" } }), "failed", FULL);
    const web = await full.owner.post(`/os/api/channels/${IDS.ideas}/posts`, { text: "Order day moved.", note: true });
    assert.equal(web.status, 507);
    assert.match(JSON.stringify(web.data), /Channels are full/);
    assert.equal(existsSync(join(full.box.dir, "data", "channels", `${IDS.ideas}.json`)), false, "a post went in past the size");
    assert.deepEqual((await full.owner.get(`/os/api/channels/${IDS.ideas}`)).data.posts, []);
  } finally { await full.stop(); }
});

/** A room the OS stopped in the middle of a round (loading it saves it as stopped): data/rooms/market-plan.json. */
function stoppedRoom(dir: string) {
  mkdirSync(join(dir, "data", "rooms"), { recursive: true });
  writeFileSync(join(dir, "data", "rooms", "market-plan.json"), JSON.stringify({ id: "market-plan", title: "Market plan", members: ["default"], running: true,
    speaking: "default", speakingSince: new Date().toISOString(), queue: ["default"], messages: [], sessions: { default: "room-chat" } }), { mode: 0o600 });
}

test("a look reads Crew's records and the rooms as they are, and the OS tab's count never opens a channel that's put away", async () => {
  const room = (dir: string) => join(dir, "data", "rooms", "market-plan.json"), filing = (dir: string) => join(dir, "data", "chat-filing.json");
  const away = (dir: string) => [IDS.flyers, IDS.millbrook].map((id) => join(dir, "data", "channels", `${id}.json`));
  const quiet = await phone({ ...demo, seed(box) {
    demo.seed!(box);
    // Crew's records from before a restore of Juno's database: her chat was read further than the database goes now
    writeFileSync(filing(box.dir), JSON.stringify({ "~start": { default: 1 }, "h:default:flyer-chat": { seen: 500 } }));
    stoppedRoom(box.dir);
    // the files of the archived channel and of the archived section's channel can't even be read as channels
    for (const file of away(box.dir)) writeFileSync(file, "not a channel", { mode: 0o600 });
  } });
  try {
    const files = () => [filing(quiet.box.dir), room(quiet.box.dir), ...away(quiet.box.dir)].map((file) => readFileSync(file, "utf8"));
    const was = files();
    // the restored chat isn't counted (its records wait for a read that may set them right), the rest is
    const list = await quiet.page("channels");
    assert.deepEqual(problems(list), []);
    assert.equal(list.sub, "1 needs you · 3 unread");
    for (const path of [IDS.inbox, IDS.general, IDS.links, "unread"]) assert.deepEqual(problems(await quiet.page("channels", { path })), [], path);
    assert.deepEqual(files(), was, "a look wrote to Crew's records, a room or a channel put away");
    // the OS tab's line (every area's is asked: Rooms' own loads its rooms, so only Channels' files are held to it here)
    const row = (await quiet.areas()).find((found) => found.id === "channels");
    assert.deepEqual([row?.fact, row?.count, row?.alert], ["1 needs you", 1, true]);
    assert.deepEqual(files().slice(2), was.slice(2), "the badge opened a channel that's put away");
  } finally { await quiet.stop(); }
});

test("a refused link is held back whole: the OS's own screen gets neither its address nor its label, only that one was there", async () => {
  // (what the OS's own Channels screen draws from: src/views/channels.tsx shows a withheld link as words, with no address)
  const feed = await owner.feed(IDS.links), [post] = feed.posts;
  assert.deepEqual(post.links, [
    { label: "Price list", url: "https://millbrook.example/prices" }, { label: "", url: "http://lantern.example/menu" },
    { label: "", url: "", withheld: true }, { label: "", url: "", withheld: true }, { label: "Mill camera", url: "https://[::1]:8443/menu" },
  ]);
  assert.doesNotMatch(JSON.stringify(feed), /code=|ab12|%0D|Order form|Friday/i);
  // ...and only on the way out: the channel's file keeps what was saved
  assert.match(book(IDS.links), /Order form/);
});

test("a note of nothing that shows (a zero-width space, a word joiner) is still a post, and one with words keeps them as they are", async () => {
  const post = async (body: Record<string, unknown>) => {
    const r = await os.owner.post(`/os/api/channels/${IDS.ideas}/posts`, { note: true, ...body });
    assert.equal(r.status, 200, JSON.stringify(body));
    return cards(await page({ path: IDS.ideas }))[0];
  };
  const NO_WORDS = "A post with no words to show (see it in Channels on your OS)";
  for (const text of ["\u200b", "\u2060", "\u200b\u2060\ufeff", "\u200b\n\u2060\n\u00ad"]) {
    const top = await post({ text });
    assert.deepEqual([top.title, top.body], [NO_WORDS, undefined], JSON.stringify(text));
  }
  const titled = await post({ text: "\u2060", title: "\u200b" });
  assert.deepEqual([titled.title, titled.body], [NO_WORDS, undefined]);
  // a first line of nothing that shows gives way to the next one; words around a zero-width space keep it
  const second = await post({ text: "\u200b\nBake the rye on Friday\n\u2060" });
  assert.deepEqual([second.title, second.body], ["Bake the rye on Friday", undefined]);
  const kept = await post({ text: "Ask\u200bPriya\nAbout the\u2060cake" });
  assert.deepEqual([kept.title, kept.body], ["Ask\u200bPriya", "About the\u2060cake"]);
});

/** An OS whose Juno has these sessions too (the shapes her talks list leaves out), each linked from a filed card in #ideas. */
async function crewOs(add: (db: DatabaseSync) => void, cards: [string, string][]) {
  return phone({ ...demo, seed(box) {
    demo.seed!(box);
    const db = new DatabaseSync(join(box.dir, "hermes", "state.db"));
    try { add(db); } finally { db.close(); }
    const at = new Date(Date.now() - 60_000).toISOString();
    const posts = cards.map(([session, title], i) => ({ id: `p${(0xa00 + i).toString(16).padStart(12, "0")}`, at, kind: "filed", seq: i + 1, by: "owner", byName: "Alex",
      title, body: "", links: [], threadRef: { profile: "default", session } }));
    writeFileSync(join(box.dir, "data", "channels", `${IDS.ideas}.json`), JSON.stringify({ v: 2, next: posts.length + 1, read: posts.length, readAt: at, activity: at, archives: [],
      links: cards.map(([session], i) => ({ profile: "default", session, n: 1, filed: i + 1 })), posts }), { mode: 0o600 });
  } });
}

test("a chat's card opens the phone's own talk only when its talks list has that chat: never a hidden, handed-off or group chat", async () => {
  const sessions = (db: DatabaseSync) => {
    db.exec("alter table sessions add column hidden integer default 0; alter table sessions add column model_config text");
    const add = db.prepare("insert into sessions (id, source, title, started_at, last_activity_at, hidden, model_config, parent_session_id, end_reason) values (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const t = Date.now() / 1000 - 600;
    add.run("tucked-away", "api_server", "Tucked away", t, t, 1, null, null, null);
    add.run("handed-off", "api_server", "Handed off", t, t, 0, JSON.stringify({ _delegate_from: "tomas" }), null, null);
    add.run("group-talk", "api_server", "Group: Market crew", t, t, 0, null, null, null);
    add.run("helper-run", "subagent", "A helper's run", t, t, 0, null, null, null);
    // a chat Hermes compressed and carried on: one chat, its first session's
    add.run("long-chat", "api_server", "Long chat", t - 300, t - 120, 0, null, null, "compression");
    add.run("long-chat-2", "api_server", null, t - 120, t, 0, null, "long-chat", null);
    // a hidden first session carried on in one that isn't: the chat is listed
    add.run("quiet-start", "api_server", "Quiet start", t - 300, t - 120, 1, null, null, "compression");
    add.run("quiet-start-2", "api_server", null, t - 120, t, 0, null, "quiet-start", null);
  };
  const crew = await crewOs(sessions, [["tucked-away", "Tucked away"], ["handed-off", "Handed off"], ["group-talk", "Market crew"], ["helper-run", "Helper"],
    ["long-chat-2", "Long chat"], ["quiet-start-2", "Quiet start"], ["flyer-chat", "Flyer follow-up"]]);
  try {
    const got = await crew.page("channels", { path: IDS.ideas });
    assert.deepEqual(problems(got), []);
    const opens = Object.fromEntries(cards(got).map((item) => [item.title, item.open ?? null]));
    assert.deepEqual(opens, { "Tucked away": null, "Handed off": null, "Market crew": null, "Helper": null,
      "Long chat": { talk: "h:default:long-chat" }, "Quiet start": { talk: "h:default:quiet-start" }, "Flyer follow-up": { talk: "h:default:flyer-chat" } });
    // and every one it offers opens there
    for (const open of Object.values(opens)) if (open) {
      const r = await crew.call("talks.open", { talk: (open as { talk: string }).talk });
      assert.ok(r.ok, `${JSON.stringify(open)}: ${JSON.stringify(r)}`);
    }
  } finally { await crew.stop(); }
});

test("a busy Hermes database never holds a channel's page: past the page's short wait its chats get no link this time", async () => {
  const busy = await phone(demo);
  let lock: DatabaseSync | null = null;
  try {
    const open = async (path: string) => { const t = performance.now(); const got = await busy.page("channels", { path }); return { got, ms: performance.now() - t }; };
    assert.deepEqual(cards((await open(IDS.inbox)).got)[0].open, { talk: "h:default:flyer-chat" }, "(the chat opens while Hermes isn't busy)");
    // another program holds the whole database while it writes
    lock = new DatabaseSync(join(busy.box.dir, "hermes", "state.db"));
    lock.exec("pragma busy_timeout = 10000; pragma locking_mode = exclusive; begin exclusive; insert into sessions (id, source, started_at) values ('busy-now', 'api_server', 0);");
    for (const path of [IDS.inbox, IDS.general, IDS.inbox]) {
      const { got, ms } = await open(path);
      assert.deepEqual(problems(got), [], path);
      assert.ok(ms < 250, `opening ${path} took ${Math.round(ms)} ms while Hermes was busy`);
      assert.equal(cards(got).some((item) => "open" in item && (item.open as { talk?: string }).talk), false, `${path}: a chat link nobody could check`);
    }
    assert.equal(cards((await open(IDS.inbox)).got)[0].title, "Flyer follow-up", "the card is still there");
    lock.exec("commit");
    lock.close();
    lock = null;
    assert.deepEqual(cards((await open(IDS.inbox)).got)[0].open, { talk: "h:default:flyer-chat" }, "and its link is back once Hermes is done");
  } finally { lock?.close(); await busy.stop(); }
});

test("the Crew list's own read right after a phone's look still loads the rooms, so a room the OS stopped in is saved as stopped", async () => {
  const fresh = await phone({ ...demo, seed(box) { demo.seed!(box); stoppedRoom(box.dir); } });
  try {
    const running = () => JSON.parse(readFileSync(join(fresh.box.dir, "data", "rooms", "market-plan.json"), "utf8")).running;
    for (const path of [IDS.inbox, IDS.general]) assert.deepEqual(problems(await fresh.page("channels", { path })), [], path);
    assert.equal(running(), true, "a look loaded the rooms");
    // (straight after: the look's reading of the rooms is its own, never the one the Crew list goes by)
    assert.equal((await fresh.owner.get("/os/api/comms/marks")).status, 200);
    assert.equal(running(), false, "the Crew list went by the phone's look of the rooms, and the stopped room stayed as if running");
  } finally { await fresh.stop(); }
});
