// What a reload would lose (src/lib/unsent.ts), and when nothing is fetched on a guess (src/lib/warm.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { noteTyping, unsent } from "../src/lib/unsent.ts";
import { onWarm, thrifty, warm } from "../src/lib/warm.ts";
import { twice } from "../src/lib/twice.ts";

const box = (value: string, o: Record<string, unknown> = {}) => ({ dataset: {}, isConnected: true, isContentEditable: false, value, type: "textarea", closest: () => null, getAttribute: () => null, ...o }) as unknown as HTMLElement;
const store = (o: Record<string, string>) => ({ length: Object.keys(o).length, key: (i: number) => Object.keys(o)[i], getItem: (k: string) => o[k] ?? null }) as unknown as Storage;

const draft = (value: string, key = "", o: Record<string, unknown> = {}) => box(value, { dataset: { draft: key }, ...o });
const type = (...all: HTMLElement[]) => { for (const el of all) noteTyping({ target: el }); return () => { for (const el of all) (el as unknown as { isConnected: boolean }).isConnected = false; }; };

test("only a box known to hold plain words is read out; the rest is said to be left behind, and never read", () => {
  const sealed = (o: Record<string, unknown> = {}) => { const el = box("", o); Object.defineProperty(el, "value", { get: () => "hunter2 is the wifi" }); return el; };
  for (const [what, el] of Object.entries({
    password: sealed({ type: "password" }), shown: sealed({ type: "text" }), "locked note": sealed(), marked: sealed({ dataset: { draft: "" }, closest: () => ({}) }),
    "a code": sealed({ dataset: { draft: "" }, getAttribute: () => "one-time-code" }), "a key pasted in a chat's box": draft("use sk-ant-api03-" + "aB3dE5fG7h".repeat(9)), "a /secret line": draft("/secret WIFI hunter2"),
  })) {
    const off = type(el, draft("a reply half written"));
    assert.deepEqual(unsent([]), { words: ["a reply half written"], more: true }, what);
    off();
  }
  const off = type(box("find me", { type: "search" }), draft("   "), draft("closed", "", { isConnected: false }));
  assert.deepEqual(unsent([]), { words: [], more: false });
  off();
});

test("a draft counts as saved by its own saved words only, not by the same words anywhere else", () => {
  const stores = [store({ "bwos.prefs": JSON.stringify({ space: "work" }), "bwos.draft.v1:a": JSON.stringify("do the work"), "bwos.draft.v1:b": JSON.stringify("work"), "bwos.draft.v1:c": JSON.stringify({ text: "kept as\na draft" }), "bwos.draft.v1:d": "{broken" })];
  const el = draft("work", "bwos.draft.v1:a"), off = type(el, draft("kept as\na draft", "bwos.draft.v1:c"), draft("half", "bwos.draft.v1:d"));
  assert.deepEqual(unsent(stores), { words: ["work", "half"], more: false }); // (a Space called work, and a longer draft with it in)
  (el as unknown as { value: string }).value = "do the work";
  assert.deepEqual(unsent(stores), { words: ["half"], more: false });
  (el as unknown as { value: string }).value = ""; // sent
  assert.deepEqual(unsent(stores), { words: ["half"], more: false });
  off();
});

test("no box of a locked note, a secret card or a password form is marked as plain words", () => {
  const src = (f: string) => readFileSync(new URL(`../src/views/${f}`, import.meta.url), "utf8");
  const messages = src("messages.tsx"), at = messages.indexOf('aria-label="Locked note"');
  assert.ok(at > 0);
  assert.equal(messages.slice(at, messages.indexOf("/** Ask for a key or password", at)).includes("data-draft"), false);
  for (const f of ["secret-card.tsx", "vault.tsx", "finance-lock.tsx", "settings.tsx", "connected-projects.tsx"]) for (const line of src(f).split("\n")) if (line.includes("data-draft")) assert.match(line, /aria-label="Comment"/, f);
});

test("nothing is fetched on a guess where data costs or crawls", () => {
  assert.equal(thrifty({ saveData: true }), true);
  assert.equal(thrifty({ type: "cellular", effectiveType: "4g" }), true);
  assert.equal(thrifty({ effectiveType: "slow-2g" }), true);
  assert.equal(thrifty({ effectiveType: "4g", type: "wifi" }), false);
});

test("a place is got ready by its kind, and told when it isn't wanted any more", () => {
  const log: string[] = [];
  const off = onWarm("chat", (what) => { log.push(`on ${what}`); return () => { log.push(`off ${what}`); }; });
  const stop = warm("chat:default/s:1");
  stop();
  warm("nobody:x")(); warm("")();
  off();
  warm("chat:again")();
  assert.deepEqual(log, ["on default/s:1", "off default/s:1"]);
});

test("a load that fails is tried once more, and only once", async () => {
  let n = 0;
  assert.equal(await twice(async () => { if (++n === 1) throw new Error("dropped"); return n; }, 1), 2);
  n = 0;
  await assert.rejects(twice(async () => { n++; throw new Error("gone"); }, 1), /gone/);
  assert.equal(n, 2);
});
