// One answer on the line may be 500,000 bytes of JSON: the line service refuses a larger one, and the phone only sees
// that something went wrong. So Today, Jot's list (as the build on phones now asks for it) and an opened text file
// are each kept under it however much there is, and the OS weighs every answer in one place before it leaves.
// Where the line service's own check is at hand (the bw-app checkout beside this one), each answer is put through it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { homes } from "./helpers.ts";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";

const LINE_MAX = 500_000;
const shapes = resolve(import.meta.dirname, "..", "..", "bw-app", "home", "src", "os-shapes.ts");
const lineCheck: ((method: string, value: unknown) => boolean) | null = existsSync(shapes) ? (await import(shapes)).resultIs : null;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
/** The answer as the line service would take it: under the line's size and, when its own check is here, passing it. */
function fits(method: string, r: unknown) {
  assert.ok(bytes(r) <= LINE_MAX, `${method}: ${bytes(r)} bytes is more than one answer may be`);
  if (lineCheck) assert.equal(lineCheck(method, r), true, `${method}: the line service's own check refused this answer`);
}

// 70 steps wait for a go (made-up). Today sends 60 needs at most. The first is far too long for a phone.
const GOES = 70, askId = (n: number) => "ASK-" + (0xA00 + n).toString(16).toUpperCase().padStart(8, "0");
const SKILLS = 2500;

let os: Phone;
before(async () => {
  os = await phone({
    config(cfg, box) {
      cfg.workspaces = [{ name: "Shop", path: join(box.dir, "shop") }];
      cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }] };
    },
    seed(box) {
      mkdirSync(join(box.dir, "shop"), { recursive: true });
      // text that weighs twice as much once it is written as JSON (every character is escaped)
      writeFileSync(join(box.dir, "shop", "Quotes.txt"), '"\n'.repeat(240_000));
      writeFileSync(join(box.dir, "shop", "Short.txt"), "A short note.\n");
      // the crew's asks, in the table the OS itself keeps them in
      mkdirSync(join(box.dir, "data"), { recursive: true });
      const asks = new DatabaseSync(join(box.dir, "data", "asks.sqlite"));
      asks.exec(`create table asks (id text primary key, agent text not null, profile text, kind text not null, title text not null, detail text not null default '',
        task text, choices text not null default '[]', discord text, created_at text not null, status text not null default 'waiting', answer text, answered_at text, note text, closed_at text)`);
      for (let n = 0; n < GOES; n++) asks.prepare("insert into asks (id, agent, profile, kind, title, detail, created_at) values (?,?,?,?,?,?,?)")
        .run(askId(n), "juno", "default", "go", `Print the Friday labels, batch ${n + 1}`, n === 0 ? "Each label is checked against its order. ".repeat(3000) : "Forty labels on the small printer.", new Date(Date.now() - (GOES - n) * 60_000).toISOString());
      asks.close();
      // far more skills than one answer holds, each with a long line about itself
      const skills = join(homes(box).BWOS_HERMES_HOME, "skills", "samples");
      for (let n = 0; n < SKILLS; n++) {
        mkdirSync(join(skills, `sample-skill-${n}`), { recursive: true });
        writeFileSync(join(skills, `sample-skill-${n}`, "SKILL.md"), `---\nname: sample-skill-${n}\ndescription: ${"Lays out the order sheet for the week and checks every line of it ".repeat(4).trim()}.\n---\n\nThe steps are kept on the OS.\n`);
      }
    },
  });
}, { timeout: 120_000 });
after(async () => { await os?.stop(); });

test("the line service's own check is at hand", (t) => { if (!lineCheck) t.skip("no bw-app checkout beside this one: sizes are checked, shapes are not"); });

test("Today sends the needs that fit, and a yes is only taken for one that went out whole in that answer", { timeout: 60_000 }, async () => {
  const got = await os.call("today.get", { v: 2 });
  assert.equal(got.ok, true, JSON.stringify(got));
  if (!got.ok) return;
  fits("today.get", got.r);
  assert.equal(got.r.needs.length, 60, "60 needs at most in one answer");
  const need = (n: number) => got.r.needs.find((item) => item.id === "ask:" + askId(n)) as Extract<typeof got.r.needs[number], { kind: "approval" }> | undefined;
  // one too long for a phone goes as a card that says where to read it, with none of its words beyond the one line
  const heavy = need(0)!;
  assert.deepEqual([heavy.here, heavy.yes, heavy.detail, heavy.where], [false, "Review in your OS", "", "This one is too long for the phone. Open your OS to look at it."]);
  assert.ok(bytes(heavy) < 2000);
  assert.deepEqual([need(1)!.here, need(1)!.yes], [true, "Go"]);
  assert.equal(need(GOES - 1), undefined, "the last ones wait for the next look");
  const state = async (n: number) => (await os.owner.get("/os/api/asks")).data.waiting.some((ask: any) => ask.id === askId(n));
  // a yes for the too-long one, and for one that was cut from the answer: refused, and each still waits
  for (const n of [0, GOES - 1]) {
    const yes = await os.call("needs.answer", { id: "ask:" + askId(n), answer: "yes" });
    assert.deepEqual([yes.ok, !yes.ok && yes.error.kind], [false, "failed"], `ask ${n}`);
    assert.match(yes.ok ? "" : yes.error.say, /Review this request in your OS/);
    assert.equal(await state(n), true, `ask ${n} still waits`);
  }
  // "not now" needs no look first, and answers exactly {}
  const no = await os.call("needs.answer", { id: "ask:" + askId(GOES - 1), answer: "no" });
  assert.deepEqual(no.ok && no.r, {});
});

test("an agent's card with far more skills than one answer holds still answers, with as many as fit", { timeout: 60_000 }, async () => {
  const got = await os.call("agents.card", { agent: "default" });
  assert.equal(got.ok, true, JSON.stringify(got));
  if (!got.ok) return;
  fits("agents.card", got.r);
  assert.ok(got.r.card.skills.length > 300 && got.r.card.skills.length < SKILLS, `${got.r.card.skills.length} skills of ${SKILLS}`);
  assert.equal(got.r.card.skills[0].name.startsWith("Sample Skill"), true);
});

test("Today with far more reminders than one answer holds still answers, inside the line's size", { timeout: 180_000 }, async () => {
  const when = new Date(Date.now() + 3 * 3_600_000).toISOString();
  for (let i = 0; i < 520; i++) assert.equal((await os.owner.post("/os/api/jot", { kind: "remind", text: `Reminder ${i} ` + "about the Friday order ".repeat(60), dueAt: when })).status, 200);
  // Keep the fixture reminders in the OS's current day even when this test runs late at night.
  const jots = new DatabaseSync(join(os.box.dir, "data", "jot.sqlite"));
  try {
    jots.exec("pragma busy_timeout = 3000");
    jots.prepare("update items set due_at = ? where kind = 'remind'").run(new Date().toISOString());
  } finally { jots.close(); }
  for (const p of [{}, { v: 2 }]) {
    const got = await os.call("today.get", p);
    assert.equal(got.ok, true, JSON.stringify(got));
    if (!got.ok) return;
    fits("today.get", got.r);
    assert.ok(got.r.reminders.length > 100 && got.r.reminders.length < 520, `${got.r.reminders.length} reminders: as many as fit, from the top`);
  }
});

test("Jot's list as the build on phones now asks for it (no `v`): one answer, as many jots as fit, never a failure", { timeout: 60_000 }, async () => {
  const got = await os.call("jot.list", {});
  assert.equal(got.ok, true, JSON.stringify(got));
  if (!got.ok) return;
  fits("jot.list", got.r);
  assert.ok(got.r.items.length > 200 && !("next" in got.r), `${got.r.items.length} jots in the one answer, more than a part's 200`);
  const parts = await os.call("jot.list", { v: 2 });
  assert.ok(parts.ok && parts.r.items.length <= 200 && typeof parts.r.next === "string");
  if (parts.ok) fits("jot.list", parts.r);
});

test("a text file that would outgrow one answer goes as a download; a small one is still sent in the answer", { timeout: 60_000 }, async () => {
  const rows = blocksOf(await os.page("files"), "row"), refOf = (title: string) => (rows.find((row) => row.title === title)!.open as { file: string }).file;
  const big = await os.call("files.open", { ref: refOf("Quotes") });
  assert.equal(big.ok, true, JSON.stringify(big));
  if (!big.ok) return;
  fits("files.open", big.r);
  assert.deepEqual([big.r.file.name, big.r.file.fileName], ["Quotes", "Quotes.txt"]);
  assert.equal(big.r.view.as, "download");
  assert.equal((await os.pull((big.r.view as { transfer: string }).transfer)).length, 480_000);
  const small = await os.call("files.open", { ref: refOf("Short") });
  assert.deepEqual(small.ok && small.r.view, { as: "markdown", text: "A short note.\n" });
});

test("os.areas and a page's own answer pass the line's check too", async () => {
  const areas = await os.call("os.areas", {});
  assert.ok(areas.ok);
  if (areas.ok) fits("os.areas", areas.r);
  const page = await os.call("os.page", { area: "files" });
  assert.ok(page.ok);
  if (page.ok) fits("os.page", page.r);
});
