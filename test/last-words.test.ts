// A chat's newest words as one line for its row in the Crew list, and whether they wait on the owner (src/lib/last-words.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { lastWords, noCodes } from "../src/lib/last-words.ts";

const says = (text: string, line: string | null, asks = false) => assert.deepEqual(lastWords(text), { line, asks }, JSON.stringify(text).slice(0, 80));

test("a reply's row shows how it starts, in plain words", () => {
  says("The **server** is fine at `70 degrees`.\n\nNothing else is down.", "The server is fine at 70 degrees. Nothing else is down.");
  says("## Morning report\n\n- Backups ran\n- [Two services](https://x.test/a?b=1) need a fix", "Morning report Backups ran Two services need a fix");
  says("Here is the plan for the kitchen, with prices.\n\n| a | b |\n|---|---|\n| 1 | 2 |", "Here is the plan for the kitchen, with prices.");
  says("```sh\nrm -rf /tmp/x\n```\nRan it. Everything passed and it's live now.", "Ran it. Everything passed and it's live now.");
});
test("a question at the end waits on the owner, and the row shows the question", () => {
  says("I watched both recordings.\n\nYour phone has the build. Did you tap Update and see “App installed” before that?", "Did you tap Update and see “App installed” before that?", true);
  says("Two tests failed, so I stopped. Want me to try again?", "Want me to try again?", true);
  says("Which one goes live?\n\nCHOICE: The blue one\nCHOICE: The green one", "Which one goes live?", true);
  says("Pick a time and I'll book it.\n\nCHOICE: 9 AM\nCHOICE: 2 PM", "Pick a time and I'll book it.", true);
});
test("a question further up, in a link or as a goodbye waits on nobody", () => {
  says("Why did it fail? The disk was full.\n\nI cleared it and it runs again now.", "Why did it fail? The disk was full. I cleared it and it runs again now.");
  says("It's here: https://x.test/find?q=1 and it works on the phone too.", "It's here: https://x.test/find?q=1 and it works on the phone too.");
  says("All four are done and tested on the phone. Anything else?", "All four are done and tested on the phone. Anything else?");
});
test("pictures, nothing, and a very long line", () => {
  says("MEDIA:/tmp/a.png", "Sent a file");
  says("MEDIA:/tmp/a.png\nMEDIA:/tmp/b.png", "Sent 2 files");
  says("  \n", null);
  assert.ok(lastWords("word ".repeat(200)).line!.length <= 221);
});

test("an ask's number isn't read out: the words around it still make sense", () => {
  says("Open Build 57 and tell me what happens in ASK-B5F901AA.", "Open Build 57 and tell me what happens in the ask.");
  says("Did you see ask ASK-B5F901AA (ASK-00AA11BB)?", "Did you see ask?", true);
  assert.equal(noCodes("Bruce's answer to ASK-B5F901AA"), "Bruce's answer to the ask");
  assert.equal(noCodes("ASK-B5F901AA is still open"), "The ask is still open");
  assert.equal(noCodes("Task ASK-12 and ASK-B5F901AAF stay"), "Task ASK-12 and ASK-B5F901AAF stay");
});
