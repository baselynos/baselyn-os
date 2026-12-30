// A reply as it's read aloud (src/lib/device/spoken.ts): the point of it, and all of it, with nothing said that only makes
// sense on a screen. The app carries the same file and its own test of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileName, MORE, readAmount, spokenReply } from "../src/lib/device/spoken.ts";

const all = (md: string) => spokenReply(md, "all");
const LONG = "This part goes on for a while so the reply is too long to be read whole, and it is only here for that. ".repeat(4).trim();

test("a page, code or a table is named, never read out", () => {
  const page = "Here's the page:\n\n<!doctype html>\n<html>\n<head><style>\nbody { color: red }\n</style></head>\n<body class=\"x\"\n  id=\"y\"><h1>Menu</h1></body>\n</html>\n\nWant it live?";
  assert.equal(all(page), "Here's the page:\nThere's a page on your screen.\nWant it live?");
  assert.equal(all("Run this:\n```bash\nrm -rf /tmp/x\n```\nThen tell me."), "Run this:\nThere's code on your screen.\nThen tell me.");
  assert.equal(all("```html\n<!doctype html><html><body>Hi</body></html>\n```"), "There's a page on your screen.");
  assert.equal(all("```draft Email to Joel\nHi Joel\n```\nSend it?"), "There's a draft on your screen.\nSend it?");
  assert.equal(all("Still writing:\n```\nnpm run build"), "Still writing:\nThere's code on your screen.");
  assert.equal(all("<style>\n.a { margin: 0 }\n</style>\nAll set."), "There's a page on your screen.\nAll set.");
  assert.equal(all("| Name | Score |\n|---|---|\n| Robin | 9 |\n| Joel | 7 |"), "There's a table on your screen: Name and Score.");
});

test("files, links and ids are said the way a person would", () => {
  assert.equal(all("Saved to `/srv/share/20 - Work/2026-12-24_left-bar__studio.html`."), "Saved to left bar.");
  assert.equal(all("Open [Read Me.md](</srv/my folder/Read Me.md>) or [the plan](https://example.com/a_(b))."), "Open Read Me or the plan.");
  assert.equal(all("It's in [[Notes/Handoffs/2026-12-19 Kitchen list|x]] and [[Kitchen]]."), "It's in x and Kitchen.");
  assert.equal(all("See https://foo.example/baz and obsidian://open?vault=a."), "See a link and a link.");
  assert.equal(all("The fix is in speech-text.ts:565 now."), "The fix is in speech text now.");
  assert.equal(all("Shipped (`e73c798d`, 07bccae3) for TASK-20261015-01."), "Shipped for.");
  assert.equal(all("TASK-20261015-01 → blocked (sam)."), "blocked (sam).");
  assert.equal(all("Built with Three.js and it works."), "Built with Three J S and it works.");
  assert.equal(all("Kept: the 1990s, 2026, 12/24, 555-0123, $1,500 and room 1234567."), "Kept: the 1990s, 2026, 12/24, 555-0123, $1,500 and room 1234567.");
  assert.equal(fileName("/a/b/My_file-v2.final.pdf"), "My file v2.final");
});

test("marks, emoji and arrows go; an emoji that ended a sentence still ends it", () => {
  assert.equal(all("**Done** 🎉 Phone upright, _one_ take. ✅ Next → rest ~~old~~ 👏🏾"), "Done. Phone upright, one take. Next to rest old.");
  assert.equal(all("> a quoted line\n\n## Heads up:\n- First\n- Second!"), "a quoted line.\nHeads up.\nFirst.\nSecond!");
  assert.equal(all("snake_case_name and 5 * 3 * 2 stay words."), "snake case name and 5 * 3 * 2 stay words.");
  assert.equal(all("It took ~3 min."), "It took about 3 min.");
  assert.equal(all(""), "");
  assert.equal(all("🎉"), "");
});

test("a short reply is read whole; a long one is its opening, then says there's more", () => {
  assert.equal(spokenReply("Yes. It's live, and nothing broke."), "Yes. It's live, and nothing broke.");
  const said = spokenReply(`Yes, it's live.\n\n${LONG}\n\n${LONG}`);
  assert.ok(said.startsWith("Yes, it's live.") && said.endsWith(MORE) && said.length < 400, said);
  assert.ok(!spokenReply(`Yes, it's live.\n\n${LONG}\n\n${LONG}`, "all").includes(MORE));
});

test("a report's title is left out, and a line of numbers isn't its whole opening", () => {
  assert.equal(spokenReply(`# Friday report\n2 chats, 44 messages\n\n## Done\n- **Sam:** Sent the brief.\n- **Joel:** Checked it.\n\n## Next\n${LONG}`),
    `2 chats, 44 messages.\nDone.\nSam: Sent the brief.\nJoel: Checked it.\n${MORE}`);
  assert.ok(spokenReply(`# Title\n\n${"## A heading with nothing under it\n\n".repeat(60)}`), "a reply of nothing but headings still says something");
});

test("a short list is told by its first words; a long one, a page or a table is named", () => {
  const item = (n: string) => `- **${n}.** ${LONG}`;
  assert.equal(spokenReply(`Three things left:\n\n${["Teach it names", "Turn it up", "Clean up symbols"].map(item).join("\n")}`),
    `Three things left:\nTeach it names.\nTurn it up.\nClean up symbols.\n${MORE}`);
  assert.equal(spokenReply(`Here's all of it:\n${Array.from({ length: 9 }, (_, n) => item(`Thing ${n}`)).join("\n")}`), "Here's all of it:\nThere are 9 items on your screen.");
  assert.equal(spokenReply(`The page is done.\n\n\`\`\`html\n<html><body>Hi</body></html>\n\`\`\`\n\n${LONG}\n\nWant it live?`), "The page is done.\nThere's a page and more on your screen.\nWant it live?");
  assert.equal(spokenReply(`Two dates:\n- Starts: Tonight\n- Ends: January 22\n\n${LONG}`), `Two dates:\nStarts: Tonight.\nEnds: January 22.\n${MORE}`);
});

test("what it asks at the end is never left out, nor the answers it offers", () => {
  const said = spokenReply(`It's ready.\n\n${LONG}\n\n${LONG} Did it work? ${LONG}\n\nWant me to send it? Is now a good time?`);
  assert.ok(said.endsWith(`${MORE}\nWant me to send it?\nIs now a good time?`), said);
  assert.ok(!said.includes("Did it work?"));
  const list = spokenReply(`It's ready.\n\n${LONG}\n\nTell me:\n1. Red or blue?\n2. Which day?`);
  assert.ok(list.endsWith(`${MORE}\nRed or blue?\nWhich day?`), list);
  const picks = spokenReply(`It's ready.\n\n${LONG}\n\nWant it live?\n\nCHOICE: Yes, send it\nCHOICE: Not yet\n`);
  assert.ok(picks.endsWith(`${MORE}\nWant it live?\nYou can pick Yes, send it or Not yet.`), picks);
  assert.equal(all("Which one?\nCHOICE: Red\nCHOICE: Blue\nCHOICE: Green"), "Which one?\nYou can pick Red, Blue or Green.");
});

test("a warning in the opening is never cut in half", () => {
  const long = `The site is up, but ${"the form still needs your key and ".repeat(9)}nothing was sent.`;
  assert.ok(spokenReply(`${long}\n\n${LONG}`).startsWith(long));
});

test("only the two choices are kept; anything else is the main point", () => {
  assert.deepEqual([readAmount("all"), readAmount("main"), readAmount(undefined), readAmount("ALL")], ["all", "main", "main", "main"]);
});

test("a very long or odd reply is quick", () => {
  const t = performance.now();
  for (const x of ["*".repeat(50_000), "[".repeat(50_000), "<a ".repeat(20_000), "a_".repeat(30_000), "`".repeat(50_001), "/a".repeat(30_000), "(".repeat(50_000), `${"- x ".repeat(5000)}\n`.repeat(4), "0a".repeat(30_000)]) spokenReply(x);
  assert.ok(performance.now() - t < 3000, `${Math.round(performance.now() - t)} ms`);
});
