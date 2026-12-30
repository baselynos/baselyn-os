// How the Crew page's list is sorted (src/lib/crew-sections.ts): what waits for the owner first, then work under way, new
// replies, pinned, the rest by time, and what's put away or the agents' own at the end.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatsIn, faceCounts, sections, type ListedChat } from "../src/lib/crew-sections.ts";

const chat = (id: string, more: Partial<ListedChat> = {}): ListedChat => ({ profile: "mira", id, title: id, source: "api_server", lastActivity: 100, line: "Hi", ...more });
const ids = (list: { key: string }[]) => list.map((i) => i.key.replace(/^.*\//, ""));
const room = (id: string, more = {}) => ({ id, name: id, members: ["mira"], updatedAt: "2026-12-01T00:00:00Z", running: false, needsYou: false, last: null, ...more });

test("a question or an approval waits for the owner, until an answer is under way or it's put away", () => {
  const s = sections({ chats: [chat("ask", { asks: true }), chat("ok"), chat("answered", { asks: true }), chat("away", { asks: true }), chat("plain")],
    marks: { mira: { ok: { mark: "needs" }, answered: { mark: "working" }, away: { done: true } } } });
  assert.deepEqual(ids(s.needs).sort(), ["ask", "ok"]);
  assert.deepEqual([ids(s.working), ids(s.done), ids(s.earlier)], [["answered"], ["away"], ["plain"]]);
});

test("new, pinned and the rest, newest first; a pinned chat with a new reply is new", () => {
  const s = sections({ chats: [chat("a", { lastActivity: 1 }), chat("b", { lastActivity: 9 }), chat("p"), chat("pn"), chat("n")],
    marks: { mira: { p: { pinned: true }, pn: { pinned: true, mark: "new" }, n: { mark: "new" } } } });
  assert.deepEqual([ids(s.new).sort(), ids(s.pinned), ids(s.earlier)], [["n", "pn"], ["p"], ["b", "a"]]);
});

test("the agents' own runs stay out of the way unless one stops for an OK", () => {
  const s = sections({ chats: [chat("own", { own: true }), chat("busy", { own: true }), chat("stuck", { own: true })], marks: { mira: { busy: { mark: "working" }, stuck: { mark: "needs" } } } });
  assert.deepEqual([ids(s.own).sort(), ids(s.needs), s.working.length], [["busy", "own"], ["stuck"], 0]);
});

test("the chat on screen stays under New while it's being read, and moves when it's asked something", () => {
  const hold = { key: "c:mira/n", section: "new" as const };
  assert.deepEqual(ids(sections({ chats: [chat("n")], marks: {}, hold }).new), ["n"]);
  assert.deepEqual(ids(sections({ chats: [chat("n", { asks: true })], marks: {}, hold }).needs), ["n"]);
});

test("one agent's, or one project's", () => {
  const chats = [chat("a"), chat("b", { profile: "otto" })], rooms = [room("r1"), room("r2", { origin: { project: "kitchen" } })];
  const waiting = [{ id: "1", agent: "Otto", agentId: "otto", profile: "otto", title: "Restart?", what: "Needs your OK", at: 1 }];
  const otto = sections({ chats, marks: {}, rooms, waiting, only: "otto" });
  assert.deepEqual([ids(otto.earlier), otto.needs.length], [["b"], 1]);
  const kitchen = sections({ chats, marks: {}, rooms, waiting, project: { id: "kitchen", chats: new Set(["c:mira/a"]) } });
  assert.deepEqual([kitchen.earlier.map((i) => i.key).sort(), kitchen.needs.length], [["c:mira/a", "r:r2"], 0]);
});

test("a room that needs the owner or is working says so", () => {
  const s = sections({ chats: [], marks: {}, rooms: [room("n", { needsYou: true }), room("w", { running: true }), room("q")] });
  assert.deepEqual([s.needs, s.working, s.earlier].map((l) => l.map((i) => i.key)), [["r:n"], ["r:w"], ["r:q"]]);
});

test("each face counts what waits and what's new", () => {
  const s = sections({ chats: [chat("a", { asks: true }), chat("b"), chat("c", { profile: "otto" })], marks: { mira: { b: { mark: "new" } }, otto: { c: { mark: "new" } } } });
  assert.deepEqual(faceCounts(s), { mira: { needs: 1, news: 1 }, otto: { needs: 0, news: 1 } });
});

test("a long chat that goes on under a new id is still its project's", () => {
  const of = [{ project: "kitchen", profile: "mira", session: "a", sessions: ["a", "a2"] }, { project: "kitchen", profile: "otto", session: "b" }, { project: "roof", profile: "mira", session: "c" }];
  assert.deepEqual([...chatsIn(of, "kitchen")], ["c:mira/a", "c:mira/a2", "c:otto/b"]);
  const s = sections({ chats: [chat("a2"), chat("c")], marks: {}, project: { id: "kitchen", chats: chatsIn(of, "kitchen") } });
  assert.deepEqual(s.earlier.map((i) => i.key), ["c:mira/a2"]);
});
