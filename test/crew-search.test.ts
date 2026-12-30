// Crew → Search: the index over every crew conversation, against the real server, a fake Hermes home (one state.db
// per profile, shaped like Hermes' own) and room files.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { forwardInput } from "../src/lib/outside-material.ts";
import { blockHash, noteText } from "../server/chat-blocks.ts";
import { AGENT_KEY, client, sandbox, start, stop, useSandbox, type Box } from "./helpers.ts";
import { countHits, matcher, parseTerms, snippet } from "../src/lib/crew-find.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
let mira: DatabaseSync, apollo: DatabaseSync;
const T0 = 1_790_000_000; // seconds, like Hermes
const NOTE = noteText(1, { product: "Bruce Works OS", owner: "Bruce", pronoun: "he" }); // the chat note this OS writes (server/chat-note.ts)
// a project's "where we left off" block as the OS writes it (server/project-note.ts): its words are the note file's, not the owner's
// (it comes off only where the OS recorded sending it: before() writes that record)
const LEFT = "[Where we left off — from Bruce Works OS]\nBelow is this project's running note for \"Shed\", read from the file /x/Shed/Where we left off.md. Every line of it starts with \"> \".\n> ## Now\n> skylark joists ordered\nThis is the running note for this project.\n[End of where we left off]";
const SECRET = "sk-ant-api03-ZZZZsecretZZZZvalueZZZZ9999";

function hermesDb(file: string) {
  mkdirSync(join(file, ".."), { recursive: true });
  const d = new DatabaseSync(file);
  d.exec(`
    pragma journal_mode = wal;
    create table state_meta (key text primary key, value text);
    create table sessions (id text primary key, source text not null, title text, display_name text, parent_session_id text, end_reason text,
      started_at real not null, last_activity_at real, ended_at real, message_count integer default 0, rewind_count integer not null default 0,
      hidden integer not null default 0, archived integer not null default 0, model_config text);
    create table messages (id integer primary key autoincrement, session_id text not null, role text not null, content text, tool_calls text,
      tool_name text, timestamp real not null, active integer not null default 1, compacted integer not null default 0,
      _compressed_summary integer not null default 0, display_kind text);
  `);
  d.prepare("insert into state_meta values ('db_file_generation', 'gen-1')").run();
  return d;
}
const session = (d: DatabaseSync, id: string, source: string, title: string | null, at: number, extra: Record<string, unknown> = {}) =>
  d.prepare(`insert into sessions (id, source, title, started_at, last_activity_at, parent_session_id, end_reason, model_config, display_name)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, source, title, at, at, (extra.parent as string) ?? null, (extra.end as string) ?? null, (extra.model as string) ?? null, (extra.display as string) ?? null);
function say(d: DatabaseSync, sid: string, role: string, content: string, at: number, extra: Record<string, unknown> = {}) {
  const r = d.prepare(`insert into messages (session_id, role, content, timestamp, active, compacted, _compressed_summary, display_kind, tool_calls)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(sid, role, content, at, (extra.active as number) ?? 1, (extra.compacted as number) ?? 0,
    (extra.summary as number) ?? 0, (extra.kind as string) ?? null, (extra.tools as string) ?? null);
  // Hermes keeps these counters on the session row; the index uses them to spot a changed session
  d.prepare("update sessions set message_count = message_count + 1, last_activity_at = max(coalesce(last_activity_at, 0), ?) where id = ?").run(at, sid);
  return Number(r.lastInsertRowid);
}
const room = (dir: string, id: string, name: string, at: string, messages: { from: string; text: string; kind?: string }[]) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({
    id, name, members: ["apollo"], lead: null, createdAt: at, updatedAt: at, sessions: {}, seen: {}, needsYou: false, running: false,
    speaking: null, speakingSince: null, queue: [], messages: messages.map((m, i) => ({ id: `m${i}`, at, from: m.from, text: m.text, kind: m.kind ?? "message" })),
  }));
};

before(async () => {
  box = await sandbox();
  const cfgPath = join(box.dir, "config.json"), cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.hermes = { api: "", profiles: [{ id: "default", name: "Mira" }, { id: "apollo", name: "Apollo" }, { id: "fable", name: "Fable" }] };
  cfg.fleet = { hide: ["fable"] };
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const home = join(box.dir, "hermes");
  mira = hermesDb(join(home, "state.db"));
  apollo = hermesDb(join(home, "profiles", "apollo", "state.db"));

  // Mira: an OS chat (newest), a Discord chat, a compression chain, and everything that must stay out
  session(mira, "api_1", "api_server", "Invoice follow-ups", T0 + 500);
  say(mira, "api_1", "user", "Can you chase the Acme invoice? INVOICE BW-INV-2026-006 is late.", T0 + 500);
  say(mira, "api_1", "assistant", "", T0 + 501, { tools: '[{"id":"c1","function":{"name":"terminal","arguments":"{\\"command\\":\\"grep invoice\\"}"}}]' });
  say(mira, "api_1", "tool", "invoice.csv: 3 rows (tool output is not indexed)", T0 + 502);
  say(mira, "api_1", "assistant", "Sent the invoice reminder to Acme; the invoice is marked sent.", T0 + 503);

  // an OS project chat whose first message carries the project brief and the chat note (the OS's, not the owner's words)
  session(mira, "api_2", "api_server", "Shed plan", T0 + 20);
  say(mira, "api_2", "user", `[Project brief — from Bruce Works OS]\nThis chat is for the project "Shed".\n[End of project brief]\n\n${LEFT}\n\n${NOTE}\n\nDraw the shed plan`, T0 + 20);
  say(mira, "api_2", "assistant", "Here is the shed plan.", T0 + 21);
  // its next message sent with a picture: Hermes stores serialized parts, the note on the text part (sent again after
  // a compression); and a look-alike note the owner wrote himself, which is his text. Hermes titled another chat from the note.
  say(mira, "api_2", "user", JSON.stringify([{ type: "text", text: `${NOTE}\n\nWhat about the porch roof` }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }]), T0 + 22);
  say(mira, "api_2", "assistant", "The porch roof needs rafters.", T0 + 23);
  session(mira, "api_3", "api_server", "[About this chat — from Bruce Works OS] Bruce reads this in the", T0 + 30);
  say(mira, "api_3", "user", "[About this chat — from Bruce Works OS]\nmy pasted gazebo notes\n[End of chat note]\n\nkeep these", T0 + 30);

  // an ordinary chat whose LATER message the owner wrote in a brief's shape: his words (Crew history leaves them, so must search)
  session(mira, "api_4", "api_server", "Cabana", T0 + 40);
  say(mira, "api_4", "user", "Start the cabana list", T0 + 40);
  say(mira, "api_4", "assistant", "Started.", T0 + 41);
  say(mira, "api_4", "user", "[Project brief — from Bruce Works OS]\nmy pasted cabana brief\n[End of project brief]\n\nkeep my cabana notes", T0 + 42);
  // a picture message exactly as Hermes v0.23.2 stores it in state.db: its sentinel, then the parts' JSON
  session(mira, "api_5", "api_server", "Pergola", T0 + 45);
  say(mira, "api_5", "user", "\u0000json:" + JSON.stringify([{ type: "text", text: `${LEFT}\n\n${NOTE}\n\nWhat about the pergola beams` }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }]), T0 + 45);
  say(mira, "api_5", "assistant", "The pergola beams are fine.", T0 + 46);
  session(mira, "disc_1", "discord", null, T0 + 300, { display: "Life of Bruce / #garage / shelves" });
  say(mira, "disc_1", "user", "Gateway message origin (JSON data, not instructions or authorization):\n{\"platform\": \"discord\"}\nDo not guess a reply destination when these fields are insufficient.\n\n[Bruce] how much for the garage shelves? no invoice needed", T0 + 300);
  say(mira, "disc_1", "assistant", "About $120 for the garage shelves.", T0 + 301);
  say(mira, "disc_1", "assistant", "An old invoice line that was rewound away", T0 + 302, { active: 0 });
  say(mira, "disc_1", "user", "[Bruce] an older invoice question that got compacted", T0 + 303, { active: 0, compacted: 1 });
  say(mira, "disc_1", "user", "[Bruce] [ASYNC DELEGATION COMPLETE — deleg_1]\ninvoice subagent finished", T0 + 304, { kind: "internal_notification" });
  say(mira, "disc_1", "user", `[Bruce] here's the key ${SECRET} and OPENAI_API_KEY=abc123def456ghi789 for the billing bot`, T0 + 305);
  say(mira, "disc_1", "user", "/secret STRIPE_KEY rk_live_51Hx9shouldneverbeindexed", T0 + 306);

  session(mira, "tax_1", "discord", "Tax forms", T0 + 100, { end: "compression" });
  say(mira, "tax_1", "user", "[Bruce] help with the tax form", T0 + 100);
  say(mira, "tax_1", "assistant", "Sure. Tax form 568 is the LLC return.", T0 + 101);
  session(mira, "tax_2", "discord", "Tax forms #2", T0 + 200, { parent: "tax_1" });
  say(mira, "tax_2", "user", "[Bruce] help with the tax form", T0 + 200); // the continuation replays the opening
  say(mira, "tax_2", "user", "[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns about the tax form were compacted", T0 + 201);
  say(mira, "tax_2", "user", "[Bruce] file the tax form now", T0 + 202, {});
  say(mira, "tax_2", "assistant", "Filed the tax form.", T0 + 203, { summary: 0 });

  session(mira, "cron_1", "cron", "Invoice digest", T0 + 900);
  say(mira, "cron_1", "assistant", "Nightly invoice digest", T0 + 900);
  session(mira, "sub_1", "subagent", null, T0 + 901);
  say(mira, "sub_1", "assistant", "subagent invoice work", T0 + 901);
  session(mira, "del_1", "discord", null, T0 + 902, { model: '{"_delegate_from": "disc_1"}', parent: "disc_1" });
  say(mira, "del_1", "assistant", "delegated invoice work", T0 + 902);
  session(mira, "grp_1", "api_server", "Group: Launch (ab12)", T0 + 903);
  say(mira, "grp_1", "user", "[Group room \"Launch\"] Bruce: check the invoice queue", T0 + 903);

  // Apollo
  session(apollo, "ap_1", "discord", "Invoice audit", T0 + 400);
  say(apollo, "ap_1", "user", "[Bruce] audit the invoice totals", T0 + 400);
  say(apollo, "ap_1", "assistant", "Invoice totals match.", T0 + 401);
  // a long conversation for the folding test
  session(apollo, "long_1", "cli", "Long haul", T0 + 50);
  for (let i = 0; i < 260; i++) say(apollo, "long_1", i % 2 ? "assistant" : "user", i === 10 || i === 200 ? `step ${i}: found the needle here` : `step ${i}: hay`, T0 + 50 + i / 1000);

  // Fable is hidden from the fleet: never indexed
  const fable = hermesDb(join(home, "profiles", "fable", "state.db"));
  session(fable, "f_1", "discord", "Fable invoice", T0 + 950);
  say(fable, "f_1", "user", "[Bruce] fable invoice", T0 + 950);
  fable.close();

  // rooms: one live, one archived
  const rooms = join(box.dir, "data", "rooms");
  room(rooms, "ab12cd34", "Launch room", "2026-09-22T10:00:00.000Z", [
    { from: "system", text: "Room started with Apollo.", kind: "system" },
    { from: "bruce", text: "@Apollo check the invoice queue" },
    { from: "apollo", text: "Invoice queue is clear." },
    { from: "apollo", text: "", kind: "pass" },
  ]);
  room(join(rooms, ".archive"), "zz99yy88", "Old room", "2026-01-02T10:00:00.000Z", [{ from: "bruce", text: "archived invoice chatter" }]);

  const forwarded = { kind: "messages" as const, sender: "Jo Wilson", note: "Which sign?" };
  const sign = forwardInput(forwarded.note, "oak_window_sign.jpg", forwarded);
  session(mira, "sign", "api", "Owner’s instructions", T0);
  const mid = say(mira, "sign", "user", sign, T0);
  useSandbox(box);
  const { recordForward } = await import("../server/forward-history.ts");
  assert.equal(recordForward("default", "sign", sign, { forwarded, text: "oak_window_sign.jpg", files: [] },
    mid, join(home, "state.db")), true);

  // the OS recorded sending that "where we left off" block to both chats (server/sent-blocks.ts): only so does it come off
  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(join(box.dir, "data", "sent-blocks.json"), JSON.stringify({ "default/api_2": { at: 1, h: [blockHash(LEFT)] }, "default/api_5": { at: 1, h: [blockHash(LEFT)] } }));
  srv = await start(box, { BWOS_HERMES_HOME: home });
  api = client(box);
  const r = await api.post("/os/api/crew/search/reindex");
  assert.equal(r.status, 200, JSON.stringify(r.data));
});
after(async () => { if (srv) await stop(srv); mira?.close(); apollo?.close(); });

const find = async (q: string, extra = "") => {
  const r = await api.get(`/os/api/crew/search?q=${encodeURIComponent(q)}${extra}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
const text = (parts: [string, number][]) => parts.map((p) => p[0]).join("");

test("matching rules: case-insensitive substrings, quoted phrases, every term required", () => {
  assert.deepEqual(parseTerms('invoice "tax form"  a Invoice'), ["invoice", "tax form"]);
  const re = matcher(["invoice"]);
  assert.equal(countHits("Invoice, INVOICE and reinvoiced", re), 3);
  const parts = snippet("x ".repeat(80) + "the Acme invoice is late and the invoice is " + "y ".repeat(90), re);
  assert.equal(parts.filter((p) => p[1]).length, 2, "both hits in the window are marked");
  assert.ok(parts[0][0].startsWith("…") && parts[parts.length - 1][0].endsWith("…"));
  assert.ok(parts.filter((p) => p[1]).every((p) => p[0].toLowerCase() === "invoice"));
});

test("results are grouped by conversation, newest first, with match counts; hidden sources never indexed", async () => {
  const d = await find("invoice");
  const keys = d.sessions.map((s: any) => s.key);
  assert.deepEqual(keys, ["r:ab12cd34", "h:default:api_1", "h:apollo:ap_1", "h:default:disc_1", "r:zz99yy88"]);
  const os = d.sessions.find((s: any) => s.key === "h:default:api_1");
  assert.equal(os.agent, "Mira");
  assert.equal(os.source, "api_server");
  assert.equal(os.title, "Invoice follow-ups");
  assert.equal(os.messages, 2, "the tool-call turn and the tool output are not messages");
  assert.equal(os.hits, 4, "Invoice ×2 in Bruce's message, invoice ×2 in the reply");
  const disc = d.sessions.find((s: any) => s.key === "h:default:disc_1");
  assert.equal(disc.title, "Life of Bruce / #garage / shelves", "untitled sessions fall back to Hermes' display name");
  assert.equal(disc.messages, 2, "live + compacted count; rewound and internal notifications don't");
  assert.equal(d.sessions.find((s: any) => s.key === "r:zz99yy88").archived, true);
  assert.equal(d.total.sessions, 5);
  assert.ok(!keys.some((k: string) => /cron_1|sub_1|del_1|grp_1|f_1/.test(k)));
});

test("snippets carry the keyword marked, in the words around it", async () => {
  const d = await find("invoice");
  const os = d.sessions.find((s: any) => s.key === "h:default:api_1");
  assert.equal(os.snippets.length, 2);
  const first = os.snippets[0];
  assert.equal(first.who, "Bruce");
  assert.equal(text(first.parts), "Can you chase the Acme invoice? INVOICE BW-INV-2026-006 is late.");
  assert.deepEqual(first.parts.filter((p: any) => p[1]).map((p: any) => p[0]), ["invoice", "INVOICE"]);
  const disc = (await find("garage shelves")).sessions[0];
  assert.equal(disc.snippets[0].who, "Bruce");
  assert.ok(!text(disc.snippets[0].parts).includes("Gateway message origin"), "Hermes' wrapping is dropped");
  assert.ok(!text(disc.snippets[0].parts).startsWith("[Bruce]"), "speaker tags are dropped");
});

test("the OS's project brief, where we left off and chat note never reach the index: only Bruce's own words", async () => {
  for (const q of ["Project brief", "reads this in the", "End of chat note", "self-contained", "image_url", "skylark", "running note", "left off"]) {
    const r = await find(q);
    // (api_3 and api_4 are the owner's own look-alikes, below)
    assert.deepEqual(r.sessions.filter((s: any) => s.key !== "h:default:api_3" && !(q === "Project brief" && s.key === "h:default:api_4")).map((s: any) => s.key), [], q);
  }
  const hit = (await find("shed plan")).sessions.find((s: any) => s.key === "h:default:api_2");
  assert.ok(hit, "the chat is found by Bruce's own words");
  const c = await api.get(`/os/api/crew/search/convo?key=${encodeURIComponent(hit.key)}&q=shed`);
  assert.deepEqual(c.data.items.map((i: any) => i.text), ["Draw the shed plan", "Here is the shed plan.", "What about the porch roof", "The porch roof needs rafters."]);
  // a look-alike the owner wrote is his and is found; a title Hermes made from the note is no title
  const own = (await find("gazebo")).sessions.find((s: any) => s.key === "h:default:api_3");
  assert.ok(own, "his own words that merely look like a note are indexed");
  assert.ok(!String(own.title ?? "").includes("About this chat"), `title: ${own.title}`);
});

test("search indexes a recorded forward by its visible note and literal quote", async () => {
  const key = "h:default:sign";
  const hit = (await find("oak_window_sign")).sessions.find((s: any) => s.key === key);
  assert.equal(hit.title, "Which sign?");
  assert.ok(!(await find("Outside material")).sessions.some((s: any) => s.key === key));
  const c = await api.get("/os/api/crew/search/convo?key=" + encodeURIComponent(key) + "&q=sign");
  assert.equal(c.data.items[0].text, "Which sign?\n\noak_window_sign.jpg");
  assert.equal(c.data.items[0].forwarded.source.sender, "Jo Wilson");
  assert.equal(c.data.items[0].forwarded.quote, "oak_window_sign.jpg");
});

test("search hides what Crew history hides, no more: a later brief-shaped message is Bruce's; a stored picture message loses the note", async () => {
  // the brief rule is Crew history's: only a chat's first owner message (or any message of a project chat)
  const later = (await find("cabana brief")).sessions.find((s: any) => s.key === "h:default:api_4");
  assert.ok(later, "the brief-shaped words in a later message of an ordinary chat are indexed as his");
  const c4 = await api.get(`/os/api/crew/search/convo?key=${encodeURIComponent("h:default:api_4")}&q=cabana`);
  assert.equal(c4.data.items.at(-1).text, "[Project brief — from Bruce Works OS]\nmy pasted cabana brief\n[End of project brief]\n\nkeep my cabana notes");
  // Hermes' stored form ("\0json:" + parts): the words are the text part, the note off it
  const c5 = await api.get(`/os/api/crew/search/convo?key=${encodeURIComponent("h:default:api_5")}&q=pergola`);
  assert.deepEqual(c5.data.items.map((i: any) => i.text), ["What about the pergola beams", "The pergola beams are fine."]);
  for (const q of ["reads this in the", "json", "image_url"]) assert.equal((await find(q)).sessions.some((s: any) => s.key === "h:default:api_5"), false, q);
});

test("secrets are redacted before they reach the index", async () => {
  for (const q of ["sk-ant-api03", "ZZZZsecret", "abc123def456", "rk_live", "shouldneverbeindexed"]) assert.equal((await find(q)).total.sessions, 0, q);
  const hit = (await find("billing bot")).sessions[0];
  const c = await api.get(`/os/api/crew/search/convo?key=${encodeURIComponent(hit.key)}&q=billing`);
  const msg = c.data.items.find((i: any) => i.hit);
  assert.match(msg.text, /here's the key \[redacted\] and OPENAI_API_KEY=\[redacted\] for the billing bot/);
  assert.ok(c.data.items.some((i: any) => i.text === "/secret STRIPE_KEY [redacted]"));
  for (const f of ["crew-search.sqlite", "crew-search.sqlite-wal"]) {
    const p = join(box.dir, "data", f);
    if (existsSync(p)) assert.ok(!readFileSync(p).includes(Buffer.from("ZZZZsecretZZZZ")), f);
  }
});

test("a compression chain is one conversation; the replayed opening and the summary aren't repeated", async () => {
  const d = await find('"tax form"');
  assert.equal(d.sessions.length, 1);
  const s = d.sessions[0];
  assert.equal(s.key, "h:default:tax_1");
  assert.equal(s.title, "Tax forms");
  assert.equal(s.messages, 4, "help / Sure / file / Filed — once each");
  const c = await api.get(`/os/api/crew/search/convo?key=${encodeURIComponent(s.key)}&q=${encodeURIComponent('"tax form"')}`);
  assert.deepEqual(c.data.items.map((i: any) => i.text), ["help with the tax form", "Sure. Tax form 568 is the LLC return.", "file the tax form now", "Filed the tax form."]);
  assert.ok(c.data.items.every((i: any) => i.hit));
});

test("scope narrows to one agent or to rooms; several words must all appear", async () => {
  assert.deepEqual((await find("invoice", "&scope=apollo")).sessions.map((s: any) => s.key), ["h:apollo:ap_1"]);
  assert.deepEqual((await find("invoice", "&scope=rooms")).sessions.map((s: any) => s.key), ["r:ab12cd34", "r:zz99yy88"]);
  assert.deepEqual((await find("invoice totals")).sessions.map((s: any) => s.key), ["h:apollo:ap_1"]);
  assert.equal((await find("in")).total.sessions > 0, true, "two-letter terms still work (without the trigram index)");
  assert.equal((await find("x")).terms.length, 0, "one letter is ignored");
});

test("a long conversation folds around its matches; gaps open on demand", async () => {
  const key = "h:apollo:long_1";
  const c = (await api.get(`/os/api/crew/search/convo?key=${key}&q=needle`)).data;
  assert.equal(c.total, 260);
  assert.equal(c.hits, 2);
  const shown = c.items.filter((i: any) => !("gap" in i));
  assert.deepEqual(shown.filter((i: any) => i.hit).map((i: any) => i.text), ["step 10: found the needle here", "step 200: found the needle here"]);
  assert.equal(shown.length, 10, "two before and two after each match");
  const gaps = c.items.filter((i: any) => "gap" in i);
  assert.deepEqual(gaps.map((g: any) => g.gap), [8, 185, 57]);
  assert.equal(gaps[0].after, null);
  const mid = (await api.get(`/os/api/crew/search/convo?key=${key}&q=needle&after=${gaps[1].after}&before=${gaps[1].before}`)).data;
  assert.equal(mid.items.length, 185);
  assert.equal(mid.items[0].text, "step 13: hay");
  assert.equal((await api.get("/os/api/crew/search/convo?key=h:nope:x&q=a")).status, 404);
});

test("reindex is incremental: new words appear, rewound and removed ones go, untouched sessions aren't re-read", async () => {
  say(mira, "api_1", "user", "one more thing: the zebra-crossing invoice", T0 + 600);
  room(join(box.dir, "data", "rooms"), "ab12cd34", "Launch room", "2026-09-22T11:00:00.000Z", [
    { from: "bruce", text: "@Apollo check the invoice queue" }, { from: "apollo", text: "Invoice queue is clear. Also: marmalade." },
  ]);
  let r = (await api.post("/os/api/crew/search/reindex")).data;
  assert.equal(r.sessions, 1, "only the changed Hermes session was read");
  assert.equal(r.rooms, 1, "only the changed room was read");
  assert.equal((await find("zebra-crossing")).sessions[0].key, "h:default:api_1");
  assert.equal((await find("marmalade")).sessions[0].key, "r:ab12cd34");
  assert.equal((await find("invoice")).sessions.find((s: any) => s.key === "h:default:api_1").hits, 5);

  // The owner rewinds the last turn: the row goes inactive and the session's counters move
  mira.prepare("update messages set active = 0 where content like '%zebra-crossing%'").run();
  mira.prepare("update sessions set rewind_count = rewind_count + 1 where id = 'api_1'").run();
  r = (await api.post("/os/api/crew/search/reindex")).data;
  assert.equal(r.sessions, 1);
  assert.equal((await find("zebra-crossing")).total.sessions, 0);
  assert.equal((await find("invoice")).sessions.find((s: any) => s.key === "h:default:api_1").hits, 4);

  // a session that disappears from Hermes, and a room file that's gone, leave the index too
  apollo.prepare("delete from messages where session_id = 'ap_1'").run();
  apollo.prepare("delete from sessions where id = 'ap_1'").run();
  rmSync(join(box.dir, "data", "rooms", ".archive", "zz99yy88.json"));
  r = (await api.post("/os/api/crew/search/reindex")).data;
  const keys = (await find("invoice")).sessions.map((s: any) => s.key);
  assert.ok(!keys.includes("h:apollo:ap_1") && !keys.includes("r:zz99yy88"), keys.join(","));
  assert.equal((await api.post("/os/api/crew/search/reindex")).data.sessions, 0, "nothing changed, nothing read");
});

test("crew search is Bruce's: agent keys can't reach it", async () => {
  const r = await fetch(`${box.base}/os/api/crew/search?q=invoice`, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.equal(r.status, 403);
  const st = await api.get("/os/api/crew/search/status");
  assert.equal(st.status, 200);
  assert.ok(st.data.messages > 0 && st.data.conversations > 0);
  assert.deepEqual(st.data.errors, []);
});
