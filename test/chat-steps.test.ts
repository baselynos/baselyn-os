// The steps of a Crew reply in plain words (src/lib/chat-steps.ts): each step's sentence, what it was about, the one
// line for a long run, the head line over a reply, what shows when, and the owner's message split from the files block
// the OS writes. Pure functions, look-alikes included.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  backText, cardChoices, finishing, folds, startedStep, turnPictures, sentFilesBook, stepInput, ownerMessage, resultText, headLine, minutes, ranFor, runKind, runNow, runSummary, scrub, shownStep, splitOwnerMessage, stepAbout, stepItems, stepKind, stepNow, stepsShown, stepTime, stepTitle,
} from "../src/lib/chat-steps.ts";
import { credentialName, redact } from "../server/redact.ts";
import { livePictures } from "../src/lib/step-pictures.ts";

const t = (name: string, state: "running" | "done" | "failed" = "done", args?: unknown) => ({ name, state, args });

test("each step says what it did in plain words: done, under way, didn't work; an unknown tool is 'Worked on the request'", () => {
  assert.equal(stepTitle(t("terminal")), "Ran a command");
  assert.equal(stepTitle(t("terminal", "running")), "Running a command");
  assert.equal(stepTitle(t("terminal", "failed")), "Couldn't run a command");
  assert.equal(stepTitle(t("vision_analyze")), "Looked at an image");
  assert.equal(stepTitle(t("read_file")), "Read a file");
  assert.equal(stepTitle(t("delegate_task", "running")), "Working with another agent");
  assert.equal(stepTitle(t("browser_hover")), "Used the browser", "a browser tool the table doesn't name");
  assert.equal(stepTitle(t("honcho_whatever", "failed")), "Couldn't check memory");
  assert.equal(stepTitle(t("council_task")), "Worked on the request");
  assert.equal(stepTitle(t("mystery", "failed")), "Couldn't finish a step");
  assert.equal(stepTitle(t("constructor")), "Worked on the request", "no inherited object keys");
  assert.equal(stepTitle(t("__proto__")), "Worked on the request");
  for (const name of ["terminal", "vision_analyze", "council_task", "browser_x"]) {
    for (const state of ["running", "done", "failed"] as const) assert.doesNotMatch(stepTitle(t(name, state)), /_|\{|terminal|vision/, "never a tool's own name");
  }
});

test("what a step was about: the command (its first real line), the search words, the file's name, the page's address", () => {
  assert.equal(stepAbout(t("terminal", "done", { command: "set -euo pipefail\nnpm test -- --grep steps\necho done" })), "npm test -- --grep steps");
  assert.equal(stepAbout(t("web_search", "done", { query: "cedar 2x6 price" })), "cedar 2x6 price");
  assert.equal(stepAbout(t("read_file", "done", { path: "/srv/robin/notes/plan.md", offset: 3 })), "plan.md");
  assert.equal(stepAbout(t("patch", "done", { path: "src/a.ts", old_string: "SECRET", new_string: "x" })), "a.ts", "a patch shows the file, never what it took out or put in");
  assert.equal(stepAbout(t("skill_view", "done", { name: "invoices", file_path: "refs/rates.md" })), "invoices · rates.md");
  assert.equal(stepAbout(t("web_extract", "done", { urls: ["https://example.com/a/b?sig=abc", "https://x.org"] })), "example.com/a/b (and 1 more)", "no query on an address");
  assert.equal(stepAbout(t("browser_navigate", "done", { url: "https://example.com/" })), "example.com");
  assert.equal(stepAbout(t("delegate_task", "done", { tasks: [{ goal: "Draft the email" }, { goal: "Check it" }] })), "Draft the email (and 1 more)");
  assert.equal(stepAbout(t("vision_analyze", "done", { image_url: "/x.png", question: "What does the screenshot show?" })), "What does the screenshot show?");
  assert.equal(stepAbout(t("terminal", "done", null)), "");
  assert.equal(stepAbout(t("terminal", "done", "ls")), "", "arguments that aren't an object say nothing");
  assert.equal(stepAbout(t("terminal", "done", { command: "a\n\n   b   c" })), "a");
  assert.ok(stepAbout(t("terminal", "done", { command: "x".repeat(900) })).length <= 240, "capped");
});

test("secret-shaped words never show on a step's line", () => {
  assert.equal(scrub("curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345' https://api.x"), "curl -H 'Authorization: Bearer [redacted]' https://api.x");
  assert.equal(scrub("STRIPE_KEY=sk_live_abc123 node run.js"), "STRIPE_KEY=[redacted] node run.js");
  assert.equal(scrub("mysql --password hunter2 -u root"), "mysql --password [redacted] -u root");
  assert.equal(scrub("git clone https://robin:pa55@example.com/r.git"), "git clone [redacted address]", "the app's own redaction: a sign-in in an address");
  assert.equal(scrub("echo sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV"), "echo [redacted]");
  assert.equal(stepAbout(t("terminal", "done", { command: "TOKEN=abc123 ./deploy.sh" })), "TOKEN=[redacted] ./deploy.sh");
});

test("a run of steps in one line: the biggest kinds named, the rest 'other steps', one that didn't work said quietly", () => {
  const run = [...Array(15)].map(() => t("terminal")).concat([t("read_file")]);
  assert.equal(runSummary(run), "Ran 15 commands and read 1 file");
  assert.equal(runSummary([t("terminal"), t("terminal"), t("read_file"), t("web_search"), t("web_search"), t("web_search")]), "Searched the web 3 times, ran 2 commands and read 1 file");
  assert.equal(runSummary([t("terminal"), t("terminal"), t("terminal"), t("read_file"), t("read_file"), t("web_search"), t("vision_analyze"), t("council_task")]),
    "Ran 3 commands, read 2 files and 3 other steps", "more than three kinds: the two biggest, then the rest");
  assert.equal(runSummary([t("terminal"), t("terminal"), t("terminal"), t("council_task")]), "Ran 3 commands and 1 other step");
  assert.equal(runSummary([t("a1"), t("a2"), t("a3"), t("a4")]), "4 steps", "nothing it can name");
  assert.equal(runSummary([t("terminal"), t("terminal", "failed"), t("patch"), t("patch")]), "Ran 2 commands and edited 2 files · 1 didn't work");
  assert.equal(runSummary([t("delegate_task"), t("send_message"), t("send_message"), t("memory")]), "Sent 2 messages, handed work to another agent and checked memory");
  assert.equal(runKind(run), "command");
  assert.equal(stepKind("vision_analyze"), "image");
  assert.equal(stepKind("camofox_click"), "browser");
});

test("notes and runs in the order they happened; up to three steps are rows, four or more one line", () => {
  const items = stepItems({ notes: ["First I'll look.", "Now the logs."], tools: [t("terminal"), t("read_file"), t("terminal")], order: ["n", "t", "t", "n", "t"] });
  assert.deepEqual(items.map((x) => (x.type === "note" ? `n:${x.text}` : `t:${x.from}+${x.tools.length}`)), ["n:First I'll look.", "t:0+2", "n:Now the logs.", "t:2+1"]);
  // a chat saved before the order was kept: notes, then tools; an order that's short is filled in
  assert.deepEqual(stepItems({ notes: ["a"], tools: [t("x"), t("y")] }).map((x) => x.type), ["note", "run"]);
  assert.deepEqual(stepItems({ notes: ["a", "b"], tools: [t("x")], order: ["t"] }).map((x) => x.type), ["run", "note", "note"]);
  assert.deepEqual(stepItems({}), []);
  assert.equal(folds({ tools: [1, 2, 3] }), false);
  assert.equal(folds({ tools: [1, 2, 3, 4] }), true);
});

test("a reply being written: the run it's in now stays the one through the pauses, until the agent says something or answers", () => {
  const items = (order: ("n" | "t")[], tools: ReturnType<typeof t>[], notes: string[] = []) => stepItems({ notes, tools, order });
  const one = runNow(items(["t"], [t("terminal", "running")]), false);
  assert.ok(one, "a step under way");
  assert.equal(runNow(items(["t"], [t("terminal")]), false), one, "done, the next not started: still its run");
  assert.equal(runNow(items(["t", "t"], [t("terminal"), t("read_file", "running")]), false), one, "the next one joins it: the same line");
  assert.equal(runNow(items(["t", "n"], [t("terminal")], ["Found it."]), false), null, "the agent spoke: that run is over");
  assert.notEqual(runNow(items(["t", "n", "t"], [t("terminal"), t("terminal", "running")], ["Found it."]), false), one, "and the next is a line of its own");
  assert.equal(runNow(items(["t"], [t("terminal")]), true), null, "the answer has started");
  assert.equal(runNow([], false), null);
  // its line is about the newest step under way, else the last one there was
  assert.equal(stepNow([t("terminal"), t("web_search", "running"), t("read_file", "running")]).name, "read_file");
  assert.equal(stepNow([t("web_search", "running"), t("read_file")]).name, "web_search");
  assert.equal(stepNow([t("terminal"), t("read_file")]).name, "read_file");
});

test("the head line: running time while it's written, the total once done; a part that isn't known is left out", () => {
  assert.equal(headLine(true, 3, 106), "Working for 1 min 46 s · 3 steps");
  assert.equal(headLine(true, 1, 4.6), "Working for 4 s · 1 step");
  assert.equal(headLine(true, 2, null), "Working · 2 steps");
  assert.equal(headLine(false, 2, 20.68), "Worked for 21 s · 2 steps", "the real turn: 1796784550.75 → 1796784571.43");
  assert.equal(headLine(false, 21, 50), "Worked for 50 s · 21 steps");
  assert.equal(headLine(false, 5, 130), "Worked for 2 min · 5 steps");
  assert.equal(headLine(false, 2, undefined), "2 steps", "an old chat with no times");
  assert.equal(headLine(false, 2, -4), "2 steps", "a time that isn't sane");
  assert.equal(headLine(false, 2, Number.NaN), "2 steps");
  assert.equal(minutes(0.2), "1 s");
  assert.equal(minutes(59.4), "59 s");
  assert.equal(minutes(90), "2 min");
  assert.equal(ranFor(3725), "1 h 2 min");
  assert.equal(stepTime({ state: "done", seconds: 10.3 }), "10 s");
  assert.equal(stepTime({ state: "done" }), "");
  assert.equal(stepTime({ state: "running", at: 1_000 }, 8_400), "7 s", "a step under way counts on");
  assert.equal(stepTime({ state: "running" }, 8_400), "");
});

test("what shows: a finished reply's steps hidden until clicked; a live one follows the owner's choice, shown at first", () => {
  assert.equal(stepsShown(false, undefined, undefined), false);
  assert.equal(stepsShown(false, "shown", undefined), false, "the live choice never opens a finished reply");
  assert.equal(stepsShown(false, "hidden", true), true, "a click opens that reply");
  assert.equal(stepsShown(true, undefined, undefined), true);
  assert.equal(stepsShown(true, "hidden", true), false, "on a live reply the choice decides");
  assert.equal(stepsShown(true, "shown", false), true);
});

const BLOCK = "[Files from Robin — saved on this machine]";
test("the owner's message: his words, and the files from exactly the block the OS writes, with Hermes' picture lines after it", () => {
  const real = `oop good to know [image.png]\n\n${BLOCK}\n- /srv/nas/Robin/Library/Inbox/Kira/From Robin/image.png (image, 267 KB)\n\n[Image attached at: /home/robin/.hermes/cache/documents/native-inputs/e73c/api_e73c.jpg]\n[screenshot]`;
  assert.deepEqual(splitOwnerMessage(real, "Robin"), {
    words: "oop good to know [image.png]",
    files: [{ path: "/srv/nas/Robin/Library/Inbox/Kira/From Robin/image.png", name: "image.png", type: "image", size: "267 KB" }],
  });
  const two = `Here are the files.\n\n${BLOCK}\n- /srv/a/shot.png (image, 1.2 MB)\n- /srv/a/Quote 12 (final).pdf (file, 88 KB)`;
  assert.deepEqual(splitOwnerMessage(two, "Robin"), {
    words: "Here are the files.",
    files: [
      { path: "/srv/a/shot.png", name: "shot.png", type: "image", size: "1.2 MB" },
      { path: "/srv/a/Quote 12 (final).pdf", name: "Quote 12 (final).pdf", type: "file", size: "88 KB" },
    ],
  });
  // a just-sent message, before Hermes added anything; two pictures with their lines; a trailing newline
  assert.equal(splitOwnerMessage(`look\n\n${BLOCK}\n- /a/b.png (image, 3 KB)\n`, "Robin").files.length, 1);
  const pics = `look\n\n${BLOCK}\n- /a/b.png (image, 3 KB)\n- /a/c.png (image, 4 KB)\n\n[Image attached at: /c/1.jpg]\n[screenshot]\n[Image attached at: /c/2.jpg]`;
  assert.equal(splitOwnerMessage(pics, "Robin").files.length, 2);
  assert.equal(splitOwnerMessage(pics, "Robin").words, "look");
});

test("anything that isn't exactly that shape stays his words, untouched", () => {
  const stays = [
    "just words",
    `typed it myself\n\n${BLOCK}\n- not a path (image, 3 KB)`,                                   // not an absolute path
    `wrong owner\n\n[Files from Someone — saved on this machine]\n- /a/b.png (image, 3 KB)`,        // another owner's header
    `words after\n\n${BLOCK}\n- /a/b.png (image, 3 KB)\nand then I kept typing`,                  // more of his words after it
    `bad size\n\n${BLOCK}\n- /a/b.png (image, lots)`,                                             // not the OS's size
    `bad type\n\n${BLOCK}\n- /a/b.png (a photo, 3 KB)`,                                           // not a plain word for a kind
    `no files\n\n${BLOCK}\n`,                                                                    // a header and nothing
    `\n\n${BLOCK}\n- /a/b.png (image, 3 KB)`,                                                    // no words in front of it
    `one blank\n${BLOCK}\n- /a/b.png (image, 3 KB)`,                                             // not after a blank line
    `hermes, wrong\n\n${BLOCK}\n- /a/b.png (image, 3 KB)\n\n[Image attached at: relative.jpg]`,    // not Hermes' line
    `hermes, long note\n\n${BLOCK}\n- /a/b.png (image, 3 KB)\n\n[Image attached at: /c/1.jpg]\n[${"x".repeat(60)}]`,
    `hermes, then words\n\n${BLOCK}\n- /a/b.png (image, 3 KB)\n\n[Image attached at: /c/1.jpg]\nthanks`,
    `only an image line\n\n[Image attached at: /c/1.jpg]`,                                          // Hermes' line with no block before it
  ];
  for (const text of stays) assert.deepEqual(splitOwnerMessage(text, "Robin"), { words: text, files: [] }, JSON.stringify(text));
  // the block quoted mid-message, then the real one at the end: only the real one comes off
  const quoted = `last time you got:\n\n${BLOCK}\n- /old.png (image, 1 KB)\n\nnow:\n\n${BLOCK}\n- /new.png (image, 2 KB)`;
  const r = splitOwnerMessage(quoted, "Robin");
  assert.equal(r.words, `last time you got:\n\n${BLOCK}\n- /old.png (image, 1 KB)\n\nnow:`);
  assert.deepEqual(r.files.map((f) => f.path), ["/new.png"]);
});

test("what came back, tidied: a command's output, then its exit code and error; other JSON laid out; plain text as it was", () => {
  assert.equal(backText('{"output":"bad flag --low\\n","exit_code":2,"error":null}'), "bad flag --low\n\nExit code 2");
  assert.equal(backText('{"output":"ok","exit_code":0}'), "ok");
  assert.equal(backText('{"output":"","exit_code":1,"error":"no such file"}'), "Exit code 1\n\nno such file");
  assert.equal(backText('{"success":true,"path":"/srv/a.txt"}'), '{\n  "success": true,\n  "path": "/srv/a.txt"\n}');
  assert.equal(backText("plain words back"), "plain words back");
  assert.equal(backText('{"output":"cut off mid'), '{"output":"cut off mid');
  assert.equal(backText(null), "");
  assert.equal(backText(""), "");
});

test("credentials never reach a step's line: the app's redaction goes over each argument before it's cut", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
  assert.equal(stepAbout(t("terminal", "done", { command: `curl -H 'X-Auth: ${jwt}' https://api.example.com/v1/items` })), "curl -H 'X-Auth: [redacted]' https://api.example.com/v1/items");
  assert.equal(stepAbout(t("web_extract", "done", { url: "https://discord.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd" })), "discord.com/api/webhooks/123456789012345678/[redacted]");
  assert.equal(stepAbout(t("terminal", "done", { command: "curl -d hi https://hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX" })), "curl -d hi https://hooks.slack.com/services/[redacted]");
  assert.equal(stepAbout(t("read_file", "done", { path: `/srv/notes/${jwt}.txt` })), "[redacted].txt");
});

test("sign-ins in any case and shape stay off the step's line and out of what went in; ordinary flags stay", () => {
  // dummy values only
  const cases: [string, string][] = [
    ['curl -H "authorization: bearer abcdefghijklmnop1234" https://api.example.com/v1', 'curl -H "authorization: bearer [redacted]" https://api.example.com/v1'],
    ['curl -H "Authorization: Bearer abcdefghijklmnop1234" https://api.example.com/v1', 'curl -H "Authorization: Bearer [redacted]" https://api.example.com/v1'],
    ["curl --oauth2-bearer abcdefghijklmnop1234 https://api.example.com", "curl --oauth2-bearer [redacted] https://api.example.com"],
    ["wget --header='BEARER abcdefghijklmnop1234' https://api.example.com", "wget --header='BEARER [redacted]' https://api.example.com"],
    ['curl -H "Authorization: Basic dXNlcjpwYXNzd29yZA==" https://api.example.com', 'curl -H "Authorization: Basic [redacted]" https://api.example.com'],
    ["http -a robin:hunter22 GET https://api.example.com basic Zm9vOmJhcg==", "http -a robin:[redacted] GET https://api.example.com basic [redacted]"],
    ["curl -u robin:hunter22 https://api.example.com", "curl -u robin:[redacted] https://api.example.com"],
    ["curl -u 'robin:hunter 22' https://api.example.com", "curl -u 'robin:[redacted]' https://api.example.com"],
    ["curl --user robin:hunter22 https://api.example.com", "curl --user robin:[redacted] https://api.example.com"],
    ["curl --user=robin:hunter22 https://api.example.com", "curl --user=robin:[redacted] https://api.example.com"],
    ["git clone https://robin:hunter22@git.example.com/r.git", "git clone [redacted address]"],
    ["git clone https://robin:pa/ss#22@git.example.com/r.git", "git clone [redacted address]"],
    ["psql postgres://app:s3cret@db.example.com:5432/shop", "psql [redacted address]"],
    ["deploy --api-key=abc --client-secret xyz --password-stdin", "deploy --api-key=[redacted] --client-secret [redacted] --password-stdin"],
    ["GITHUB_TOKEN=abc apiKey=def SECRET_KEY_BASE=ghi ./run", "GITHUB_TOKEN=[redacted] apiKey=[redacted] SECRET_KEY_BASE=[redacted] ./run"],
    ["llm --max-tokens 512 --keyboard us --monkey-patch on", "llm --max-tokens 512 --keyboard us --monkey-patch on"],
    ["llm --max-tokens=512 --keyboard=us MAX_TOKENS=4096 KEYBOARD_LAYOUT=us1234567", "llm --max-tokens=512 --keyboard=us MAX_TOKENS=4096 KEYBOARD_LAYOUT=us1234567"],
  ];
  for (const [cmd, line] of cases) {
    assert.equal(stepAbout(t("terminal", "done", { command: cmd })), line, cmd);
    assert.equal(stepInput(t("terminal", "done", { command: cmd })), `$ ${line}`, `what went in: ${cmd}`);
  }
  // the shared redaction (search, schedules, notices) takes the same sign-ins, and leaves ordinary names' values
  assert.equal(redact("authorization: bearer abcdefghijklmnop1234 / curl -u robin:hunter22 x / Basic dXNlcjpwYXNzd29yZA=="), "authorization: bearer [redacted] / curl -u robin:[redacted] x / Basic [redacted]");
  assert.equal(redact("MAX_TOKENS=40960000 KEYBOARD_LAYOUT=us1234567 apiKey=abc12345678"), "MAX_TOKENS=40960000 KEYBOARD_LAYOUT=us1234567 apiKey=[redacted]");
  // anything else that went in is laid out as JSON, each value redacted the same way
  const went = stepInput(t("web_extract", "done", { url: "https://robin:hunter22@site.example.com/page", headers: { Authorization: "bearer abcdefghijklmnop1234" } }));
  assert.ok(!/hunter22|abcdefghijklmnop1234/.test(went), went);
  assert.match(went, /"url": "\[redacted address\]"/);
});

test("what came back is only the result: a call's start preview is what went in", () => {
  assert.equal(resultText({ output: null, preview: "ls /srv" } as any), "");
  assert.equal(resultText({ output: '{"output":"a\\nb","exit_code":1,"error":null}' }), "a\nb\n\nExit code 1");
});

test("a live finish goes to its own call: by id when the stream gives one, else the oldest of that name still running", () => {
  const two = [{ name: "terminal", state: "running" as const }, { name: "read_file", state: "running" as const }, { name: "terminal", state: "running" as const }];
  assert.equal(finishing(two, "terminal"), 0, "the first started finishes first");
  assert.equal(finishing([{ ...two[0], state: "done" as const }, two[1], two[2]], "terminal"), 2);
  assert.equal(finishing([{ ...two[0], id: "a" }, two[1], { ...two[2], id: "b" }], "terminal", "b"), 2, "by its id");
  assert.equal(finishing(two, "web_search"), -1);
});

test("a streamed step through Hermes' tool bridge is the call inside it from its start, and finishes under either name", () => {
  // as the run stream sends them: tool.started with the bridge's name and its calls, tool.completed with the bridge's name
  const started = startedStep({ tool_name: "tool_call", tool_call_id: "s1", args: { calls: [{ name: "image_generate", arguments: JSON.stringify({ prompt: "a sign" }) }] } }, 1000, 3);
  assert.deepEqual(started, { name: "image_generate", state: "running", args: { prompt: "a sign" }, preview: null, at: 1000, id: "s1", via: "tool_call", seq: 3 });
  assert.equal(stepTitle({ ...started, state: "done" }), "Made an image");
  assert.equal(finishing([started], "tool_call"), 0, "finished under the bridge's name, no id");
  assert.equal(finishing([started], "image_generate"), 0);
  assert.equal(finishing([started], "tool_call", "s1"), 0);
  // a plain call is itself
  assert.deepEqual(startedStep({ tool_name: "vision_analyze", args: { image_url: "/srv/a.png" } }, 5, 0), { name: "vision_analyze", state: "running", args: { image_url: "/srv/a.png" }, preview: null, at: 5, seq: 0 });
  assert.doesNotThrow(() => startedStep({} as any, 0, 0));
  // a call id only by the server's own grammar (letters, digits, _ . : -, 1 to 128)
  for (const bad of ["../x", "a/b", "a b", "a".repeat(129), "x?y=1", 7])
    assert.equal(startedStep({ tool_name: "terminal", tool_call_id: bad }, 1, 0).id, undefined, String(bad));
  assert.equal(startedStep({ tool_name: "terminal", tool_call_id: "call_ab:12.x-y" }, 1, 0).id, "call_ab:12.x-y");
});

test("a step's pictures come from the OS's own event, read as plain data: its step by start order, the pictures checked for shape", () => {
  const pics = { files: ["/srv/a.png", "/srv/b.png"], links: ["https://cdn.example.com/a.png"], made: ["/srv/a.png"] };
  assert.deepEqual(livePictures({ step: 2, pics, chat: "20261209_160500_eeee6666c" }), { step: 2, pics, chat: "20261209_160500_eeee6666c" });
  assert.deepEqual(livePictures({ step: 0, pics: { files: [], links: [] } }), { step: 0, pics: { files: [], links: [] } });
  for (const bad of [null, 7, {}, { step: -1, pics }, { step: 1.5, pics }, { step: 0, pics: { files: ["rel.png"], links: [] } }, { step: 0, pics: { files: ["/a/../b.png"], links: [] } },
    { step: 0, pics: { files: [], links: ["javascript:alert(1)"] } }, { step: 0, pics: { files: [], links: [], made: ["/srv/not-a-file.png"] } }, { step: 0, pics, chat: "../x" }, { step: 0, pics: { files: "x", links: [] } }])
    assert.equal(livePictures(bad), null, JSON.stringify(bad));
});

test("a reply's pictures, once each: a made picture wins over an earlier look at the same path and leads; the rest in step order", () => {
  const ts = [
    { name: "vision_analyze", state: "done" as const, pics: { files: ["/srv/sign.png"], links: [] } },
    { name: "vision_analyze", state: "done" as const, pics: { files: ["/srv/leaf.png"], links: [] } },
    { name: "image_generate", state: "done" as const, pics: { files: ["/srv/sign.png", "/srv/ref.png"], links: [], made: ["/srv/sign.png"] } },
    { name: "browser_vision", state: "done" as const, pics: { files: ["/srv/shot.png"], links: [], shots: ["/srv/shot.png"] }, chat: "c2" },
  ];
  assert.deepEqual(turnPictures(ts), [
    { path: "/srv/sign.png", kind: "made" }, { path: "/srv/leaf.png", kind: "look" }, { path: "/srv/ref.png", kind: "look" }, { path: "/srv/shot.png", kind: "shot", chat: "c2" },
  ]);
  // no pictures of its own from the server: none (what the stream said never names one)
  assert.deepEqual(turnPictures([{ name: "vision_analyze", state: "done", args: { image_url: "/srv/a.png" } }]), []);
});

test("the owner's files are tiles only when the OS says it took exactly those in; otherwise his whole text", () => {
  const text = `the sheet\n\n${BLOCK}\n- /srv/inbox/a.png (image, 2 KB)`;
  assert.deepEqual(ownerMessage(text, "Robin", [{ path: "/srv/inbox/a.png" }]).files.map((f) => f.path), ["/srv/inbox/a.png"]);
  assert.deepEqual(ownerMessage(text, "Robin", undefined), { words: text, files: [] }, "a typed look-alike stays text");
  assert.deepEqual(ownerMessage(text, "Robin", [{ path: "/srv/other.png" }]), { words: text, files: [] });
  assert.deepEqual(ownerMessage(text, "Robin", []), { words: text, files: [] });
});

test("every kind the composer writes reads as a file (only a picture as a picture); a new kind doesn't turn the batch to text", () => {
  const text = `the batch\n\n${BLOCK}\n- /srv/inbox/a.png (image, 2 KB)\n- /srv/inbox/q.pdf (doc, 1 KB)\n- /srv/inbox/w.mp4 (video, 3.1 MB)\n- /srv/inbox/v.m4a (audio, 400 KB)\n- /srv/inbox/z.bin (somethingnew, 1 KB)`;
  assert.deepEqual(splitOwnerMessage(text, "Robin").files.map((f) => [f.name, f.type]),
    [["a.png", "image"], ["q.pdf", "file"], ["w.mp4", "file"], ["v.m4a", "file"], ["z.bin", "file"]]);
  assert.deepEqual(splitOwnerMessage(`x\n\n${BLOCK}\n- /srv/inbox/a.png (Image Two, 2 KB)`, "Robin").files, [], "not a plain word: his text");
});

test("the page's own record of the files it sent is its chat's alone: the same words elsewhere don't borrow them", () => {
  const book = sentFilesBook(), f = [{ path: "/srv/inbox/a.png", name: "a.png", type: "image" as const, size: "2 KB" }];
  book.add("mira", "chat-1", "the shelf", f);
  assert.deepEqual(book.get("mira", "chat-1", "the shelf"), f);
  assert.equal(book.get("mira", "chat-2", "the shelf"), undefined, "another chat, the same words");
  assert.equal(book.get("otto", "chat-1", "the shelf"), undefined, "another agent");
  // a new chat: no session until its first message makes one
  book.add("mira", null, "first", f);
  assert.equal(book.get("mira", null, "first"), undefined);
  book.made("mira", "chat-3", "first");
  assert.deepEqual(book.get("mira", "chat-3", "first"), f);
  assert.equal(book.get("mira", "chat-4", "first"), undefined);
});

test("the shared redaction still hides every credential name the old rule did, plurals too; only counts and settings show", () => {
  // dummy values only
  for (const name of ["BWOS_AGENT_KEYS", "BWOS_FAMILY_KEYS", "BWOS_TEAM_KEYS", "API_TOKENS", "DB_PASSWORDS", "CLIENT_SECRETS", "OPENAI_API_KEY",
    "apiKeys", "MYKEY", "SECRETKEY", "TOKENIZER_SECRET", "HERMES_KEY_DEFAULT", "DB_PWD", "accessToken", "nDISCORD_BOT_TOKEN" /* an escaped \n in front */]) {
    assert.equal(credentialName(name), true, name);
    assert.equal(redact(`${name}=abcd1234efgh5678`), `${name}=[redacted]`, name);
  }
  for (const name of ["max_tokens", "--max-tokens", "maxTokens", "num_tokens", "input_tokens", "output_tokens", "prompt_tokens", "completion_tokens",
    "cached_tokens", "reasoning_tokens", "total_tokens", "max_completion_tokens", "cache_read_input_tokens", "total_token_usage", "keyword", "keyboard", "--keyboard", "KEYBOARD_LAYOUT"])
    assert.equal(credentialName(name), false, name);
  for (const cmd of ["llm --max-tokens 4096", "llm --max-tokens=4096", "setxkbmap --keyboard us", "llm --keyboard=us"]) assert.equal(scrub(cmd), cmd);
});

test("one long unbroken token, a colon-joined dump or a query string thousands of pairs long, is read in one pass", () => {
  const cases = [
    "a:".repeat(100_000),
    "k=v&".repeat(50_000),
    "a-".repeat(100_000) + "=x",
    "a.".repeat(100_000),
    `${"a:".repeat(50_000)}api_key=abcd1234efgh5678${":a".repeat(50_000)}`,
    `${"k=v&".repeat(25_000)}api_key=abcd1234efgh5678${"&k=v".repeat(25_000)}`,
  ];
  for (const text of cases) for (const fn of [redact, scrub]) {
    const at = performance.now();
    const out = fn(text);
    const took = performance.now() - at;
    assert.ok(took < 1000, `${fn.name} took ${Math.round(took)} ms on ${text.slice(0, 12)}…`);
    assert.ok(!out.includes("abcd1234efgh5678"), `${fn.name}: the buried credential is hidden`);
  }
});

test("the step on the chat's own Allow once card is covered as on every other screen", () => {
  const key = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
  const shown = shownStep(`curl -H 'Authorization: Bearer ${key}' https://files.example.test`)!;
  assert.ok(!shown.includes(key) && shown.startsWith("curl -H"));
  assert.equal(shownStep("rm -rf old-menus\necho done"), "rm -rf old-menus\necho done");
  assert.equal(shownStep(undefined), undefined);
  assert.match(readFileSync(new URL("../src/views/comms.tsx", import.meta.url), "utf8"), /command: shownStep\(p\.command\)/); // (the card takes it from here)
});

test("the card in a chat: Deny first, Allow once last, never a yes for good, and only Deny for a step nobody can read", () => {
  assert.deepEqual(cardChoices(["once", "session", "always", "deny"], false), ["deny", "session", "once"]);
  assert.deepEqual(cardChoices(["once", "deny"], false), ["deny", "once"]);
  assert.deepEqual(cardChoices(["once", "session", "always", "deny"], true), ["deny"]);
  assert.match(readFileSync(new URL("../src/views/comms.tsx", import.meta.url), "utf8"), /cardChoices\(a\.choices, blank\)\.map/); // (the card takes them from here)
});
