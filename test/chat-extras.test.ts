// The plain-text conventions a Crew reply can carry (src/lib/chat-extras.ts): CHOICE: lines at the end → buttons,
// ```draft blocks → a card to copy, linked .html files → live pages. Pure functions, hostile input included.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bindSaved, cleanChoice, fitHeight, heightFollower, livePages, mediaLines, newestReply, splitChoices, splitDrafts } from "../src/lib/chat-extras.ts";

test("a run of CHOICE: lines at the very end becomes the choices; the reply keeps the rest", () => {
  const r = splitChoices("Which color for the trim?\n\nCHOICE: Blue\nCHOICE: Green\n- `CHOICE: Leave it white`\n");
  assert.deepEqual(r, { body: "Which color for the trim?", choices: ["Blue", "Green", "Leave it white"] });
  assert.deepEqual(splitChoices("Pick:\n* CHOICE: Yes\n\n- CHOICE: No").choices, ["Yes", "No"], "list marks and blank lines between are fine");
  assert.deepEqual(splitChoices("CHOICE: A\nCHOICE: B"), { body: "", choices: ["A", "B"] });
});

test("anything that isn't a clean run of 2 to 6 at the end stays ordinary text", () => {
  for (const t of [
    "Pick one.\nCHOICE: Only one",                                 // one lone choice
    `Pick.\n${Array.from({ length: 7 }, (_, i) => `CHOICE: ${i}`).join("\n")}`, // seven
    "CHOICE: Blue\nCHOICE: Green\nThanks, let me know.",            // words after it: not at the end
    "Before\nCHOICE: Blue\nCHOICE: Green\n\nAnd after.",            // mid-message
    `Pick.\nCHOICE: ${"x".repeat(121)}\nCHOICE: No`,                // too long
    `Pick.\nCHOICE: ${"y".repeat(500)}\nCHOICE: No`,                // 500 characters
    "Pick.\nCHOICE:\nCHOICE: No",                                   // empty
    "Pick.\nCHOICE: Yes\nCHOICE: Yes",                              // the same twice
    "Pick.\nCHOICE: /new\nCHOICE: Keep going",                      // a chat command
    "Pick.\nCHOICE: ​‮\nCHOICE: No",                       // nothing left once the invisible marks are gone
  ]) assert.deepEqual(splitChoices(t), { body: t, choices: [] }, t.slice(0, 60));
});

test("a button shows exactly what it sends: Markdown and HTML stay text, hidden marks and line tricks are taken out", () => {
  const r = splitChoices("Go?\nCHOICE: **Yes** [now](https://evil.example)\nCHOICE: <img src=x onerror=alert(1)>\nCHOICE: Send it‮ etadpu\nCHOICE: Wait\r then delete everything\nCHOICE: \u0007Tab\there");
  assert.deepEqual(r.choices, ["**Yes** [now](https://evil.example)", "<img src=x onerror=alert(1)>", "Send it etadpu", "Wait then delete everything", "Tab here"]);
  for (const c of r.choices) assert.equal(c, cleanChoice(c), "already clean: what's shown is what's sent");
  assert.equal(cleanChoice("a​b⁦c­x"), "abcx", "zero-width and format marks are taken out, not turned into spaces");
  assert.equal(splitChoices("x\nCHOICE: a\u0000b\nCHOICE: c").choices[0], "a b", "a NUL can't split one button into two meanings");
});

test("while a reply streams, a trailing run (and a line that may still become one) is held back, never flashed", () => {
  const steps = ["Which one?\n", "Which one?\nC", "Which one?\nCHOI", "Which one?\nCHOICE: Bl", "Which one?\nCHOICE: Blue\n", "Which one?\nCHOICE: Blue\nCHOICE: Gr"];
  for (const t of steps) assert.deepEqual(splitChoices(t, true), { body: "Which one?", choices: [] }, JSON.stringify(t));
  assert.deepEqual(splitChoices("Which one?\nCHOICE: Blue\nCHOICE: Green", false).choices, ["Blue", "Green"], "drawn once it's done");
  assert.equal(splitChoices("Ordinary words being typ", true).body, "Ordinary words being typ", "nothing else is held");
  assert.equal(splitChoices("Can you check", true).body, "Can you check", "a line that only starts with C isn't held");
  assert.equal(splitChoices("Before\nCHOICE: A\nmore words", true).body, "Before\nCHOICE: A\nmore words");
});

test("draft blocks: a card per ```draft block, its text exactly as written; other code blocks stay Markdown", () => {
  const t = "Here it is:\n\n```draft Email to Joel\nHi Joel,\n\n**Not bold**, <b>not HTML</b>\n  indented\n```\n\nAnd a command:\n```sh\necho hi\n```\n~~~draft\nSecond\n~~~";
  assert.deepEqual(splitDrafts(t), [
    { kind: "md", text: "Here it is:\n" },
    { kind: "draft", title: "Email to Joel", text: "Hi Joel,\n\n**Not bold**, <b>not HTML</b>\n  indented", open: false },
    { kind: "md", text: "\nAnd a command:\n```sh\necho hi\n```" },
    { kind: "draft", title: "", text: "Second", open: false },
  ]);
  const nested = "````markdown\n```draft Not a card\nexample\n```\n````";
  assert.deepEqual(splitDrafts(nested), [{ kind: "md", text: nested }], "inside another fence it's that block's text");
  assert.deepEqual(splitDrafts("```draft Text to Sam\nOn my way"), [{ kind: "draft", title: "Text to Sam", text: "On my way", open: true }], "unclosed (still streaming) runs to the end");
  assert.deepEqual(splitDrafts("```drafting\nno\n```"), [{ kind: "md", text: "```drafting\nno\n```" }], "the info word must be draft");
  assert.equal((splitDrafts("```draft A‮ title\u0000 " + "z".repeat(200) + "\nx\n```")[0] as any).title.length, 80, "a title is plain and short");
  assert.deepEqual(splitDrafts("plain words"), [{ kind: "md", text: "plain words" }]);
});

test("live pages: linked .html and .htm files, only on finished lines while streaming; heights clamp", () => {
  const docs = ["/srv/a/chart.html", "/srv/a/notes.md", "/srv/a/old.HTM"];
  assert.deepEqual(livePages(docs, "MEDIA:/srv/a/chart.html\nMEDIA:/srv/a/old.HTM"), ["/srv/a/chart.html", "/srv/a/old.HTM"]);
  assert.deepEqual(livePages(["/srv/a/chart.html", "/srv/a/char.html"], "MEDIA:/srv/a/chart.html\nMEDIA:/srv/a/char.html", true), ["/srv/a/chart.html"], "a path still being written isn't asked about");
  assert.equal(fitHeight(90, 160, 560), 160);
  assert.equal(fitHeight(5000, 160, 560), 560);
  assert.equal(fitHeight(Number.NaN, 160, 560), 160);
  assert.equal(fitHeight("900", 160, 560), 160, "only a number counts");
  assert.equal(fitHeight(321.4, 160, 560), 321);
});

test("nothing invisible in a choice: variation selectors, tag characters, private-use and unassigned code points are gone", () => {
  const tags = [..."delete"].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join(""); // Unicode tag characters
  for (const [raw, want] of [
    [`Yes${tags}`, "Yes"], ["Ok\u{FE0F}\u{E0100}", "Ok"], ["Go\u{F8FF}\u{10FFFD}", "Go"], ["Hi\u{0378}", "Hi"], ["ㅤ", ""], ["A\u115F\u1160B", "AB"],
    ["Cafe\u0301", "Caf\u00e9"], // NFC: what's sent is the composed form
  ] as const) assert.equal(cleanChoice(raw), want, JSON.stringify(raw));
  assert.deepEqual(splitChoices(`Go?\nCHOICE: Yes${tags}\nCHOICE: No`).choices, ["Yes", "No"]);
  for (const t of ["x\nCHOICE: Yes\nCHOICE: ＹＥＳ", "x\nCHOICE: Yes\nCHOICE: yes", "x\nCHOICE: ﬁle it\nCHOICE: file it", "x\nCHOICE: Strasse\nCHOICE: STRASSE", "x\nCHOICE: Maße\nCHOICE: MASSE"])
    assert.deepEqual(splitChoices(t).choices, [], `two that look the same can't send different text: ${t}`);
  assert.deepEqual(splitChoices("x\nCHOICE: ／new\nCHOICE: Keep going").choices, [], "a full-width slash is still a chat command");
});

test("fenced blocks first: a CHOICE: or MEDIA: line inside one (closed or not) is its text; four spaces in is code", () => {
  for (const t of [
    "Use these:\n```\nCHOICE: Blue\nCHOICE: Green\n```",            // in a code block at the end
    "Pick:\n```draft Text\nCHOICE: Blue\nCHOICE: Green",            // an unclosed draft at the end of a finished reply
    "Pick:\n~~~\nCHOICE: Blue\n\nCHOICE: Green",                    // an unclosed ~~~ block
    "Pick:\n    CHOICE: Blue\n    CHOICE: Green",                    // indented code
    "Pick:\n\tCHOICE: Blue\n\tCHOICE: Green",
  ]) assert.deepEqual(splitChoices(t), { body: t, choices: [] }, t);
  assert.deepEqual(splitChoices("Pick:\n   CHOICE: Blue\n   - CHOICE: Green").choices, ["Blue", "Green"], "up to three spaces is fine");
  assert.deepEqual(splitChoices("```\ncode\n```\nCHOICE: Blue\nCHOICE: Green").choices, ["Blue", "Green"], "after a closed block they count");
  assert.deepEqual(splitChoices("Pick:\n```draft\nCHOICE: a", true), { body: "Pick:\n```draft\nCHOICE: a", choices: [] }, "nothing held back inside a block while it streams");
  const m = mediaLines("See:\nMEDIA:/a/chart.png\n```sh\nMEDIA:/b/not.png\necho MEDIA:/c/inline.png\n```\n~~~draft Note\nMEDIA:/d/x.png\n~~~");
  assert.deepEqual(m.found, ["/a/chart.png"]);
  assert.equal(m.clean, "See:\n\n```sh\nMEDIA:/b/not.png\necho MEDIA:/c/inline.png\n```\n~~~draft Note\nMEDIA:/d/x.png\n~~~");
});

test("MEDIA: lines come out with the old tidy-up outside blocks, and a draft's own blank lines are never touched", () => {
  assert.deepEqual(mediaLines("Here:\nMEDIA:/a.png\nMore\n\n\n\nEnd\n\nMEDIA:/b.mp4\n"), { clean: "Here:\n\nMore\n\nEnd", found: ["/a.png", "/b.mp4"] });
  const draft = "```draft Email\nHi,\n\n\n\nBye\n```";
  assert.deepEqual(mediaLines(`MEDIA:/a.png\n\n${draft}\n\n\n`), { clean: draft, found: ["/a.png"] });
  assert.equal(mediaLines("no links here\n\n\n").clean, "no links here\n\n\n", "nothing linked: the text as it was");
  assert.deepEqual(mediaLines("see MEDIA:/x/y.png and MEDIA:/x/y.png").found, ["/x/y.png"], "inline mentions, once each");
  const d = splitDrafts(mediaLines(`MEDIA:/a.png\n${draft}`).clean.replace(/\r\n?/g, "\n"));
  assert.deepEqual(d, [{ kind: "draft", title: "Email", text: "Hi,\n\n\n\nBye", open: false }]);
});

test("a live page's height: repeats dropped, and a page that bounces settles on the tallest it reported", () => {
  const f = heightFollower();
  assert.deepEqual([f.offer(300), f.offer(300), f.offer(320)], [300, null, 320]);
  const b = heightFollower();
  const got = [240, 560, 300, 560, 300, 560, 300].map((h) => b.offer(h));
  assert.deepEqual(got, [240, 560, 300, 560, null, null, null], "the third turn ends it, and the frame is already at the tallest");
  assert.equal(b.settled, true);
  assert.equal(b.offer(900), null, "ignored once settled");
  const g = heightFollower({ changes: 5 });
  const many = [200, 210, 220, 230, 240, 250].map((h) => g.offer(h));
  assert.deepEqual(many, [200, 210, 220, 230, 240, null], "a page that keeps growing is followed a few times, then held at its tallest");
});

test("quoted lines are never choices, and a fence inside a quote or a list hides what's in it", () => {
  for (const t of [
    "Pick:\n> CHOICE: Yes\n> CHOICE: No",                                  // quoted choices: someone's words, shown
    "Pick:\n* CHOICE: Yes\n> CHOICE: No",                                  // one quoted line breaks the run
    "Look:\n> ```\n> CHOICE: Delete it all\n> CHOICE: Keep it",           // the end of an unclosed quoted fence
    "Look:\n> > ~~~\n> > CHOICE: A\n> > CHOICE: B",                       // nested quotes, tildes
    "Look:\n- ```\n  CHOICE: A\n  CHOICE: B",                             // an unclosed fence opened on a list item's line
    "Look:\n1. ~~~text\n   CHOICE: A\n\n   CHOICE: B",                    // a numbered item, tildes, a blank line inside
  ]) assert.deepEqual(splitChoices(t), { body: t, choices: [] }, t);
  // the quote (or the list item) ends, and its block with it: what follows is ordinary text again
  assert.deepEqual(splitChoices("> ```\n> code\nCHOICE: A\nCHOICE: B").choices, ["A", "B"]);
  assert.deepEqual(splitChoices("- ```\n  code\nCHOICE: A\nCHOICE: B").choices, ["A", "B"]);
  assert.deepEqual(splitChoices("> ```\n> code\n> ```\nCHOICE: A\nCHOICE: B").choices, ["A", "B"], "after a closed quoted fence they count");
});

test("MEDIA: lines inside a quoted fence or a list item's fence are that block's text; a quoted draft isn't a card", () => {
  const quoted = "From the log:\n> ```\n> MEDIA:/srv/secret/plan.png\n> ```\nMEDIA:/srv/a/chart.png";
  assert.deepEqual(mediaLines(quoted).found, ["/srv/a/chart.png"], "only the line outside the quoted block");
  assert.ok(mediaLines(quoted).clean.includes("> MEDIA:/srv/secret/plan.png"), "the quoted line stays as written");
  assert.deepEqual(mediaLines("- ```\n  MEDIA:/x/in-list.png\n  ```\n> MEDIA:/x/quoted.png").found, ["/x/quoted.png"], "a quoted MEDIA: line outside any block still links");
  const qd = "Here's what she sent:\n> ```draft Email\n> Hi,\n> CHOICE: not a button\n> ```\n\nOK?";
  assert.deepEqual(splitDrafts(qd), [{ kind: "md", text: qd }], "a quoted draft stays where Markdown draws it, as a quoted code block");
  assert.deepEqual(splitDrafts("- ```draft In a list\n  x\n  ```"), [{ kind: "md", text: "- ```draft In a list\n  x\n  ```" }]);
  assert.deepEqual(splitChoices(qd + "\nCHOICE: Send\nCHOICE: Wait").choices, ["Send", "Wait"], "real choices after it still count");
});

test("look-alikes by letter case fold together: Straße, STRASSE and STRAẞE are one choice", () => {
  for (const [a, b] of [["Straße", "STRAẞE"], ["straße", "STRASSE"], ["STRAẞE", "strasse"], ["ǅemal", "ǆemal"], ["ΣΑΣ", "σας"]])
    assert.deepEqual(splitChoices(`x\nCHOICE: ${a}\nCHOICE: ${b}`).choices, [], `${a} / ${b}`);
  assert.deepEqual(splitChoices("x\nCHOICE: Straße\nCHOICE: Strand").choices, ["Straße", "Strand"], "different words still differ, and each is sent as written");
});

test("after a turn: the history read only gives ids to the rows the page drew; queued, steered and failed rows stay", () => {
  const u = (content: string, mid?: number, extra = {}) => ({ role: "user", content, mid, ...extra });
  const a = (content: string, mid?: number, extra = {}) => ({ role: "assistant", content, mid, ...extra });
  const screen = [u("Paint?", 1), a("Which?\nCHOICE: A\nCHOICE: B", 2), u("Go on"), a("Done."), u("Next one", undefined, { steer: "queued", qid: "q1" }), u("And this", undefined, { steer: "queued", qid: "q2" })];
  const saved = [u("Paint?", 1), a("Which?\nCHOICE: A\nCHOICE: B", 2), u("Go on", 3), a("Done.", 4)];
  const got = bindSaved(screen, saved);
  assert.deepEqual(got.map((r) => r.mid), [1, 2, 3, 4, undefined, undefined]);
  assert.deepEqual(got.slice(4), screen.slice(4), "queued rows untouched, Cancel and all");
  assert.equal(got.length, screen.length, "nothing added or removed");
  // a run that failed before Hermes saved the owner's message: nothing to bind, the failure line stays
  const failed = [u("Paint?", 1), a("Which?", 2), u("A"), a("Run failed.", undefined, { failed: true })];
  assert.equal(bindSaved(failed, [u("Paint?", 1), a("Which?", 2)]), failed, "the same list back: nothing changed");
  // the message was saved, the reply wasn't: only the message gets its id
  assert.deepEqual(bindSaved(failed, [u("Paint?", 1), a("Which?", 2), u("A", 7)]).map((r) => r.mid), [1, 2, 7, undefined]);
  // words that don't match end it: a reply drawn differently stays without an id (its buttons wait for an ordinary read)
  assert.deepEqual(bindSaved([u("x", 1), u("hi"), a("Hello")], [u("x", 1), u("hi", 2), a("Hello there", 3)]).map((r) => r.mid), [1, 2, undefined]);
  // a steer Hermes didn't save as its own message is passed over; one still being written (pending) isn't bound
  assert.deepEqual(bindSaved([u("x", 1), u("go"), u("faster", undefined, { steer: "sent" }), a("Ok.")], [u("x", 1), u("go", 2), a("Ok.", 3)]).map((r) => r.mid), [1, 2, undefined, 3]);
  assert.deepEqual(bindSaved([u("x", 1), u("go"), a("")], [u("x", 1), u("go", 2), { ...a("", 3), pending: true }]).map((r) => r.mid), [1, 2, undefined]);
});

test("a reply is the newest while nothing saved follows it and the page drew after it only an answer that never got a reply", () => {
  const u = (content: string, mid?: number) => ({ role: "user", content, mid });
  const a = (content: string, mid?: number, failed = false) => ({ role: "assistant", content, mid, failed });
  assert.equal(newestReply([u("q", 1), a("r", 2)], 1), true);
  assert.equal(newestReply([u("q", 1), a("r", 2), u("A"), a("Run failed.", undefined, true)], 1), true, "the run failed before Hermes saved the answer");
  assert.equal(newestReply([u("q", 1), a("r", 2), u("A"), a("Stopped.", undefined, true), { role: "system", content: "note" }], 1), true);
  assert.equal(newestReply([u("q", 1), a("r", 2), u("A", 3), a("Run failed.", undefined, true)], 1), false, "the answer was saved: picked");
  assert.equal(newestReply([u("q", 1), a("r", 2), u("A"), a("Sure.")], 1), false, "a reply came back (its id not in yet)");
  assert.equal(newestReply([u("q", 1), a("r", 2), u("A")], 1), false, "an answer still on its way");
});

// A chat's history landing after this page drew something of its own in that chat (src/views/comms.tsx: a reply it's
// streaming there or one that finished meanwhile; the chat opened again just before its queued message went, or a
// message sent while the chat was still loading). What the page drew (`own`: a message it sent; `turn`: a reply it
// streamed) is kept as it is; the history only replaces the history in front of it and gives ids to the rows it drew.
// Nothing lost, nothing doubled.
const me = (content: string) => ({ role: "user", content, own: true });
const it = (content: string, pending = false) => ({ role: "assistant", content, turn: "t", ...(pending ? { pending: true } : {}) });
test("history landing mid-reply: the page's rows stay, earlier saved messages fill in before them, ids bind, nothing doubles", async () => {
  const { mergeSaved } = await import("../src/lib/chat-extras.ts");
  const saved = [
    { role: "user", content: "Morning.", mid: 1 }, { role: "assistant", content: "All quiet.", mid: 2 },
    { role: "user", content: "Check the disks", mid: 51 }, { role: "assistant", content: "Disks are fine.", mid: 61 },
    { role: "user", content: "Then the backups", mid: 53 }, { role: "assistant", content: "", mid: 63, pending: true },
  ];
  // the page inherited the chat (two saved, one turn it drew) and is writing the queued one's reply
  const inherited = [
    { role: "user", content: "Morning.", mid: 1 }, { role: "assistant", content: "All quiet.", mid: 2 },
    me("Check the disks"), it("Disks are fine."), me("Then the backups"), it("Looking at the backups", true),
  ];
  const a = mergeSaved(inherited, saved);
  assert.deepEqual(a.map((r: any) => r.mid ?? null), [1, 2, 51, 61, 53, null], "ids bound in order; the reply being written waits");
  assert.equal(a.at(-1)!.content, "Looking at the backups", "the live reply is the page's, never the saved half");
  // the page had only the new turn (the chat was still loading when it went): the saved history goes in front of it once
  const bare = [me("Then the backups"), it("Looking", true)];
  const b = mergeSaved(bare, saved);
  assert.deepEqual(b.map((r: any) => `${r.role}:${r.content}`), ["user:Morning.", "assistant:All quiet.", "user:Check the disks", "assistant:Disks are fine.", "user:Then the backups", "assistant:Looking"]);
  assert.deepEqual(b.map((r: any) => r.mid ?? null), [1, 2, 51, 61, 53, null]);
  assert.equal(mergeSaved(b, saved), b, "landing again changes nothing");
  // Hermes hasn't saved the new message yet: everything saved is history
  const early = mergeSaved(bare, saved.slice(0, 4));
  assert.deepEqual(early.map((r: any) => r.content), ["Morning.", "All quiet.", "Check the disks", "Disks are fine.", "Then the backups", "Looking"]);
  assert.equal(mergeSaved(early, saved.slice(0, 4)), early, "and again changes nothing");
  // the same words asked twice, the new one saved with its reply under way: the newest saved one is this turn's
  const twice = [...saved.slice(0, 4), { role: "user", content: "Check the disks", mid: 71 }, { role: "assistant", content: "", pending: true }];
  const c = mergeSaved([me("Check the disks"), it("On it", true)], twice);
  assert.deepEqual(c.map((r: any) => r.mid ?? null), [1, 2, 51, 61, 71, null]);
  // a steered row only this page has stays where it is
  const q = mergeSaved([...inherited.slice(0, 2), me("Check the disks"), { role: "user", content: "and the NAS", steer: "sent" }, it("Disks", true)], saved.slice(0, 3));
  assert.deepEqual(q.map((r: any) => r.steer ?? r.mid ?? null), [1, 2, 51, "sent", null]);
  assert.equal(mergeSaved([], []).length, 0);
});

test("history landing after the chat changed here: an answer saved after the page's last saved row is drawn, once", async () => {
  const { mergeSaved } = await import("../src/lib/chat-extras.ts");
  const saved = [
    { role: "user", content: "And the tires?", mid: 41 }, { role: "assistant", content: "Tires are fine.", mid: 42 },
    { role: "assistant", content: "One more thing.", mid: 43 },
  ];
  // the page drew the turn and has its ids; a later answer was saved after the run ended
  const page = [{ role: "user", content: "And the tires?", mid: 41, own: true }, { role: "assistant", content: "Tires are fine.", mid: 42, turn: "t" }];
  const got = mergeSaved(page, saved);
  assert.deepEqual(got.map((r: any) => r.mid), [41, 42, 43]);
  assert.equal(got[1], page[1], "the rows the page drew are the page's");
  assert.equal(mergeSaved(got, saved), got, "landing again changes nothing");
  // the rows it drew had no ids yet: they bind, and the later answer still follows
  const bare = [{ role: "user", content: "Before", mid: 40 }, me("And the tires?"), it("Tires are fine.")];
  assert.deepEqual(mergeSaved(bare, [{ role: "user", content: "Before", mid: 40 }, ...saved]).map((r: any) => r.mid), [40, 41, 42, 43]);
  // one still being written is left to the next read, and whatever is saved behind it too
  assert.deepEqual(mergeSaved(page, [...saved, { role: "assistant", content: "", mid: 44, pending: true }]).map((r: any) => r.mid), [41, 42, 43]);
  // the page ends on a row of its own (a failure line, a reply it's writing): nothing is added after it
  const failed = [...page, me("Check the oil"), { role: "assistant", content: "That didn't go through.", turn: "t", failed: true }];
  assert.equal(mergeSaved(failed, [...saved, { role: "user", content: "Something else", mid: 44 }]).length, 4);
});

test("history landing: saved messages without ids in front are kept, never dropped", async () => {
  const { mergeSaved } = await import("../src/lib/chat-extras.ts");
  // an older Hermes without ids, or a reply that was only tool calls: those rows have no id
  const saved = [{ role: "user", content: "Morning." }, { role: "assistant", content: "", tools: [{ name: "terminal" }] }, { role: "assistant", content: "All quiet." }];
  const got = mergeSaved([me("Then the backups"), it("Looking", true)], saved);
  assert.deepEqual(got.map((r: any) => `${r.role}:${r.content}`), ["user:Morning.", "assistant:", "assistant:All quiet.", "user:Then the backups", "assistant:Looking"]);
  assert.equal(mergeSaved(got, saved), got, "landing again changes nothing");
});

test("history landing: rows without ids in front of a known one aren't doubled", async () => {
  const { mergeSaved } = await import("../src/lib/chat-extras.ts");
  const saved = [{ role: "assistant", content: "", tools: [{ name: "terminal" }] }, { role: "user", content: "Check the disks", mid: 51 },
    { role: "assistant", content: "Disks are fine.", mid: 61 }, { role: "user", content: "Then the backups", mid: 53 }];
  const screen = [{ role: "assistant", content: "" }, { role: "user", content: "Check the disks", mid: 51 }, { role: "assistant", content: "Disks are fine.", mid: 61 },
    me("Then the backups"), it("Looking", true)];
  const got = mergeSaved(screen, saved);
  assert.deepEqual(got.map((r: any) => `${r.role}:${r.content}:${r.mid ?? "-"}`),
    ["assistant::-", "user:Check the disks:51", "assistant:Disks are fine.:61", "user:Then the backups:53", "assistant:Looking:-"]);
});

test("history landing: the same words asked in an older turn aren't taken for this one; what can't be told apart stays unbound", async () => {
  const { mergeSaved } = await import("../src/lib/chat-extras.ts");
  const older = [{ role: "user", content: "Morning.", mid: 1 }, { role: "assistant", content: "All quiet.", mid: 2 },
    { role: "user", content: "Check the disks", mid: 51 }, { role: "assistant", content: "Disks are fine.", mid: 61 }];
  // asked again; Hermes hasn't saved it yet: the older turn stays whole, the new message has no id
  const got = mergeSaved([me("Check the disks"), it("On it", true)], older);
  assert.deepEqual(got.map((r: any) => `${r.role}:${r.content}:${r.mid ?? "-"}`),
    ["user:Morning.:1", "assistant:All quiet.:2", "user:Check the disks:51", "assistant:Disks are fine.:61", "user:Check the disks:-", "assistant:On it:-"]);
  // the newest saved message has the same words and nothing saved after it: this turn's or an older one that never got a
  // reply, it can't be told; it isn't bound, and nothing of the history is dropped
  const bare = mergeSaved([me("Check the disks"), it("", true)], older.slice(0, 3));
  assert.deepEqual(bare.map((r: any) => `${r.role}:${r.content}:${r.mid ?? "-"}`),
    ["user:Morning.:1", "assistant:All quiet.:2", "user:Check the disks:51", "user:Check the disks:-", "assistant::-"]);
  // the reply after it is the page's own, word for word (the run ended on Hermes first): this turn's, bound
  const done = mergeSaved([me("Check the disks"), it("Disks are fine.")], older);
  assert.deepEqual(done.map((r: any) => r.mid ?? null), [1, 2, 51, 61]);
});

test("a streamed reply bound to its saved copy takes each step's saved result and state, never its start preview", () => {
  // Hermes finished the call with no result preview: the page has only the start preview (what went in)
  const cur = [
    { role: "user" as const, content: "list the share" },
    { role: "assistant" as const, content: "Done.", tools: [{ name: "terminal", state: "done", preview: "ls /srv/share", output: null }] },
  ];
  const saved = [
    { role: "user" as const, content: "list the share", mid: 1, files: [{ path: "/srv/x.png", name: "x.png", type: "image", size: "1 KB" }] },
    { role: "assistant" as const, content: "Done.", mid: 2, seconds: 4, tools: [{ name: "terminal", state: "failed", output: '{"output":"","error":"timed out"}', seconds: 3 }] },
  ];
  const out = bindSaved(cur as any, saved as any) as any[];
  assert.equal(out[1].mid, 2);
  assert.deepEqual(out[1].tools.map((t: any) => [t.output, t.state, t.seconds, t.preview]), [['{"output":"","error":"timed out"}', "failed", 3, "ls /srv/share"]]);
  assert.equal(out[1].seconds, 4);
  assert.deepEqual(out[0].files, saved[0].files, "the owner's message takes the files the OS took in");
  // steps that aren't the same ones keep what the page had
  const other = bindSaved(cur as any, [saved[0], { ...saved[1], tools: [{ name: "read_file", state: "done", output: "x" }] }] as any) as any[];
  assert.equal(other[1].tools[0].output, null);
});

test("a streamed step bound to its saved copy takes the pictures the server read from its whole result, and the chat they're in", () => {
  const cur = [
    { role: "user" as const, content: "make a sign" },
    { role: "assistant" as const, content: "Here.", tools: [{ name: "image_generate", via: "tool_call", id: "s1", state: "done", output: '{"success": true, "ima' }] },
  ];
  const pics = { files: ["/srv/made/sign.png"], links: [], made: ["/srv/made/sign.png"] };
  const saved = [
    { role: "user" as const, content: "make a sign", mid: 1 },
    { role: "assistant" as const, content: "Here.", mid: 2, tools: [{ name: "image_generate", state: "done", output: '{"success": true, "image": "/srv/made/sign.png"}', pics, chat: "later-part" }] },
  ];
  const out = bindSaved(cur as any, saved as any) as any[];
  assert.deepEqual(out[1].tools[0].pics, pics);
  assert.equal(out[1].tools[0].chat, "later-part");
  assert.equal(out[1].tools[0].via, "tool_call", "what the page knew stays");
});

test("a message with a picture binds to its saved copy, which Hermes ended with its picture lines; nothing else is ignored", () => {
  // as the page sent it (src/views/comms.tsx withFiles), and as Hermes saved it: the same, then its lines for the picture
  // (the shape test/chat-look-browser.test.ts uses)
  const sent = "Here's the shelf.\n\n[Files from Robin — saved on this machine]\n- /srv/inbox/shelf.png (image, 4 KB)";
  const suffix = "\n\n[Image attached at: /tmp/hermes-cache/documents/native-inputs/e73c/api_e73c.jpg]\n[screenshot]";
  const cur = [
    { role: "user" as const, content: sent },
    { role: "assistant" as const, content: "Three shelves.", tools: [{ name: "vision_analyze", state: "done", preview: "what's on the shelf", output: null }] },
  ];
  const saved = [
    { role: "user" as const, content: sent + suffix, mid: 5 },
    { role: "assistant" as const, content: "Three shelves.", mid: 6, tools: [{ name: "vision_analyze", state: "done", output: "Three shelves of cedar." }] },
  ];
  const out = bindSaved(cur as any, saved as any) as any[];
  assert.deepEqual(out.map((r) => r.mid), [5, 6], "both bound");
  assert.equal(out[1].tools[0].output, "Three shelves of cedar.", "the reply's step takes its saved result");
  assert.equal(out[0].content, sent, "the page's words stay as it drew them");
  // two pictures, a blank line between
  const two = bindSaved(cur as any, [{ ...saved[0], content: `${sent}\n\n[Image attached at: /tmp/a.jpg]\n\n[Image attached at: /tmp/b.jpg]\n[photo]` }, saved[1]] as any);
  assert.deepEqual(two.map((r: any) => r.mid), [5, 6]);
  // anything else after his words is a different message
  for (const extra of ["\n\nand one more thing", "\n\n[Image attached at: /tmp/a.jpg]\nand one more thing", "\n[Image attached at: /tmp/a.jpg]", "\n\n[Image attached at: relative.jpg]"])
    assert.deepEqual(bindSaved(cur as any, [{ ...saved[0], content: sent + extra }, saved[1]] as any).map((r: any) => r.mid), [undefined, undefined], JSON.stringify(extra));
});
