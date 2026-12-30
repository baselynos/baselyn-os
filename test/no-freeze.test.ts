// The server has one thread: what holds it holds every window, phone and page. The two that did (2026-12-26: the whole
// OS stopped for 0.4 to 2 s, fifty times an hour) were the project folders on the NAS and Hermes' databases, asked on
// the page's own timers. This polls as an open window does, against a slow share and a big database, and watches how
// long the smallest page (/os/login) is kept waiting.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChildProcess } from "node:child_process";
import { client, homes, sandbox, start, stop, TOKEN, useSandbox, type Box } from "./helpers.ts";
import { bigHermes } from "./big-hermes.ts";

const PROJECTS = 20, EACH = 150, SLOW = 0.3;
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, hermes: ReturnType<typeof bigHermes>, biz: string;
const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[xs.length >> 1];

before(async () => {
  box = await sandbox();
  biz = join(box.dir, "nas", "20 - Business");
  for (let p = 0; p < PROJECTS; p++) {
    for (const [dir, ext] of [["Docs", "md"], ["Web", "html"], ["Assets/Images", "png"]]) {
      mkdirSync(join(biz, `Venture ${p}`, dir), { recursive: true });
      for (let i = 0; i < Math.round(EACH / 3); i++) writeFileSync(join(biz, `Venture ${p}`, dir, `file-${i}.${ext}`), "x");
    }
    writeFileSync(join(biz, `Venture ${p}`, "project.json"), JSON.stringify({ name: `Venture ${p}`, kind: "mine" }));
  }
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.projects = { roots: [{ path: biz, kind: "mine" }] };
  cfg.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Juno" }] };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  hermes = bigHermes(join(homes(box).BWOS_HERMES_HOME, "state.db"), { sessions: 8000, messages: 160_000 });
  srv = await start(box, { HERMES_KEY_DEFAULT: "k".repeat(30), NODE_OPTIONS: `--import ${join(import.meta.dirname, "slow-disk.mjs")}`, SLOW_UNDER: join(box.dir, "nas"), SLOW_MS: String(SLOW) });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); hermes?.close(); if (box) rmSync(box.dir, { recursive: true, force: true }); });

/** The longest /os/login was kept waiting while `work` went on. */
async function held(work: () => Promise<unknown>) {
  let on = true, worst = 0;
  const watch = (async () => { while (on) { const t = performance.now(); await (await fetch(`${box.base}/os/login`)).text(); worst = Math.max(worst, performance.now() - t); await new Promise((r) => setTimeout(r, 3)); } })();
  await work();
  on = false;
  await watch;
  return worst;
}
const names = Array.from({ length: PROJECTS }, (_, i) => `venture-${i}`).join(",");
// what an open window asks on its timers, and what Projects asks as it opens
const POLL = ["projects", "project-chats", "comms/marks", "fleet", "library/tree", "config", "features", "studio", "content", "asks", "approvals", "jot/summary",
  `library/list?folder=~&recursive=1&type=image&limit=400&projects=${names}`, "projects/venture-3", "projects/venture-3/latest", "projects/venture-3/area/docs"];

test("an open window's polls never keep anyone else waiting for the project folders or the chats' database", async () => {
  const quiet = await held(() => new Promise((r) => setTimeout(r, 1500)));
  const all = () => Promise.all(POLL.map((p) => api.get(`/os/api/${p}`).then((r) => assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.data).slice(0, 200)}`))));
  const first = await held(all); // just after the start: nothing is known yet
  hermes.scheduled(); // the database moved, and the list is a few seconds old
  await new Promise((r) => setTimeout(r, 3200));
  const later = await held(all);
  const fresh = await held(() => api.get("/os/api/projects?fresh=1"));
  // reading the folders once takes at least this long, whoever does it: held for a quarter of that is a request reading them itself
  const folders = PROJECTS * EACH * SLOW, most = Math.max(folders / 4, quiet * 6);
  for (const [when, ms] of Object.entries({ first, later, fresh })) assert.ok(ms < most, `${when}: /os/login waited ${Math.round(ms)} ms (at most ${Math.round(most)}; ${Math.round(quiet)} with nothing asked)`);
});

test("the projects list tells the truth: the first ask, the owner's own changes, and a change made on the NAS", async () => {
  const list = async (q = "") => (await api.get(`/os/api/projects${q}`)).data.projects as { id: string; name: string; status: string; counts: { docs: number; counting?: boolean } }[];
  const of = async (id: string, q = "") => (await list(q)).find((p) => p.id === id);
  assert.equal((await of("venture-4", "?fresh=1"))?.counts.docs, Math.round(EACH / 3));
  assert.equal((await api.post("/os/api/projects", { name: "Made Now", kind: "mine" })).status, 200);
  assert.equal((await of("made-now"))?.name, "Made Now", "made: there on the next ask");
  assert.equal((await api.patch("/os/api/projects/made-now", { name: "Renamed Now", status: "paused" })).status, 200);
  assert.deepEqual([(await of("made-now"))?.name, (await of("made-now"))?.status], ["Renamed Now", "paused"], "renamed and paused: said on the next ask");
  writeFileSync(join(biz, "Venture 4", "Docs", "one-more.md"), "x");
  assert.equal((await of("venture-4", "?fresh=1"))?.counts.docs, Math.round(EACH / 3) + 1, "a fresh ask counts again");
  mkdirSync(join(biz, "Made On The Share"));
  assert.ok((await list()).some((p) => p.id === "made-on-the-share"), "a folder that came: there on the very next ask");
  await new Promise((r) => setTimeout(r, 3200)); // (the list isn't fresh any more: it's read again behind an ask, unless a folder came or went)
  renameSync(join(biz, "Made On The Share"), join(biz, "Moved On The Share"));
  const now = (await list()).map((p) => p.id);
  assert.ok(now.includes("moved-on-the-share") && !now.includes("made-on-the-share"));
  // several fresh asks at once each get a count that began after they asked
  writeFileSync(join(biz, "Venture 5", "Docs", "one-more.md"), "x");
  assert.deepEqual((await Promise.all([1, 2, 3].map(() => of("venture-5", "?fresh=1")))).map((p) => p?.counts.docs), [1, 2, 3].map(() => Math.round(EACH / 3) + 1));
});

test("a scheduled run coming and going never makes the Crew list read every session and every answer again", async () => {
  const own = await sandbox();
  try {
    const cfg = JSON.parse(readFileSync(join(own.dir, "config.json"), "utf8"));
    cfg.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Juno" }] };
    writeFileSync(join(own.dir, "config.json"), JSON.stringify(cfg));
    useSandbox(own);
    const file = join(homes(own).BWOS_HERMES_HOME, "state.db"), big = bigHermes(file, { sessions: 6000, messages: 120_000 });
    const marks = await import("../server/chat-marks.ts"), filing = await import("../server/chat-filing.ts"), roster = await import("../server/fleet-roster.ts");
    filing.start("default", () => 10); // an OS that has been on since the first of them
    const db = new DatabaseSync(file, { readOnly: true });
    const took = (fn: () => unknown) => { const t = performance.now(); fn(); return performance.now() - t; };
    // what every look used to cost at least: each session's row, and each answer since the start
    const whole = () => took(() => {
      db.prepare("select count(*) || total(coalesce(ended_at, 0)) || total(coalesce(hidden, 0)) as k from sessions").get();
      db.prepare("select count(*) as n from messages m join sessions s on s.id = m.session_id where m.id > 10 and m.role = 'assistant' and coalesce(m.content, '') <> '' and coalesce(m.tool_calls, '') = ''").get();
    });
    const before = marks.marks();
    const looks: number[] = [], reads: number[] = [], fleet: number[] = [];
    for (let i = 0; i < 7; i++) {
      big.scheduled();
      looks.push(took(() => marks.marks()));
      fleet.push(took(() => roster.activity(file)));
      reads.push(whole());
    }
    assert.ok(median(looks) * 3 < median(reads), `the marks took ${median(looks).toFixed(1)} ms; reading it all takes ${median(reads).toFixed(1)}`);
    assert.ok(median(fleet) * 2 < median(reads), `the roster took ${median(fleet).toFixed(1)} ms; reading it all takes ${median(reads).toFixed(1)}`);
    // and it still tells the truth: a new answer in an old chat, a chat rewound, one hidden, one continued
    const unread = () => marks.stateOf("default", "s000004").unread;
    const was = unread();
    big.say("s000004", "assistant", "One more thing.");
    assert.equal(unread(), was + 1);
    assert.equal(marks.marks().chats.default.s000004?.mark, "new");
    assert.equal(marks.marks().agents.default.unread >= before.agents.default.unread, true);
    big.db.exec("update messages set active = 0 where id = (select max(id) from messages); update sessions set rewind_count = rewind_count + 1 where id = 's000004'");
    assert.equal(unread(), was, "a rewound answer isn't new");
    big.db.exec("insert into sessions (id, source, parent_session_id, started_at, last_activity_at) values ('goes-on', 'api_server', 's005998', strftime('%s','now'), strftime('%s','now')); update sessions set end_reason = 'compression' where id = 's005998'");
    assert.equal(marks.rootOf("default", "goes-on"), "s005998", "a chat Hermes went on with is the same chat at once");
    db.close(); big.close();
  } finally { rmSync(own.dir, { recursive: true, force: true }); }
});
