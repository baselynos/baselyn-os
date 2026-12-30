// A secret handed over from a phone talk (server/app-line/index.ts giveSecret; fix pass 2, G2): the OS's note to the
// agent arrives in that talk's own chat, the one the phone named ("h:<agent>:<chat>" is that agent's chat), as a message
// of the OS's own; a talk that isn't the agent's own chat gets its note in a new chat with the agent instead. A stand-in
// Hermes writes down what the OS sent; the hook is a stand-in too. Made-up values only.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { phone, type Phone } from "./phone-pages/demo.ts";
import { fakeHermes } from "./fake-hermes-state.ts";

const REPO = resolve(import.meta.dirname, "..");
const VALUE = "ZQXphone-note-made-up-value";
let ph: Phone, hermes: Server, filerDir = "", mh: ReturnType<typeof fakeHermes> | undefined;
const posted: { sid: string; input: string }[] = [];
let made = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function noteFor(id: string) {
  for (let i = 0; i < 800; i++) {
    const p = posted.find((x) => x.input.includes(`(Request ${id},`));
    if (p) { mh!.send("run.completed", {}, true); return p; }
    await sleep(50);
  }
  throw new Error(`no note for ${id}; posted to: ${JSON.stringify(posted.map((p) => p.sid))}`);
}
const boot = () => ph.call("boot", { protocol: 0, platform: "ios", app: "test", features: ["secret-card"] });

before(async () => {
  mkdirSync(join(REPO, ".artifacts"), { recursive: true });
  filerDir = mkdtempSync(join(REPO, ".artifacts", "line-note-"));
  const filer = join(filerDir, "filer.mjs");
  writeFileSync(filer, `#!${process.execPath}\nprocess.stdin.resume().on("end", () => process.exit(0));\n`, { mode: 0o700 });
  // Mira's Hermes: its database (made in the OS's sandbox) and its API, every message written down
  hermes = createServer((req, res) => {
    const url = req.url ?? "";
    const stream = req.method === "POST" ? /^\/api\/sessions\/([^/]+)\/chat\/stream$/.exec(url) : null;
    if (stream) {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const sid = decodeURIComponent(stream[1]), input = String(JSON.parse(raw || "{}").input ?? "");
        posted.push({ sid, input });
        mh!.say(sid, "user", input);
      });
    }
    if (req.method === "POST" && url === "/api/sessions") {
      req.resume();
      const id = `made-${++made}`;
      mh!.session(id);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id }));
    }
    mh!.handle(req, res, url);
  });
  const hermesUrl = await new Promise<string>((r) => hermes.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(hermes.address() as any).port}`)));
  ph = await phone({
    config: (cfg, box) => {
      mh = fakeHermes(join(box.dir, "home", ".hermes"));
      mh.session("mira-talk-chat", "api_server", "Mira on the phone");
      cfg.hermes = { api: hermesUrl, profiles: [{ id: "default", name: "Mira" }] };
      cfg.secrets = { filer };
    },
    seed: (box) => writeFileSync(join(box.dir, "env"), "BWOS_CONFIG=/made/up/config.json\n", { mode: 0o600 }),
    env: () => ({ HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) }),
  });
});
after(async () => {
  await ph?.stop();
  for (const s of mh?.streams ?? []) s.destroy();
  hermes?.closeAllConnections?.();
  hermes?.close();
  mh?.close();
  if (filerDir) rmSync(filerDir, { recursive: true, force: true });
});

test("a secret given in a phone talk: the OS's note to the agent arrives in that talk's own chat", async () => {
  assert.ok((await boot()).ok);
  const r = await ph.call("secrets.give" as any, { token: "made-up-phone-note-01", name: "MADE_UP_PHONE_KEY for Mira", place: "agent", env: "MADE_UP_PHONE_KEY",
    agent: "default", talk: "h:default:mira-talk-chat", value: VALUE });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((r as any).r.state, "saved");
  const id = String((r as any).r.id).replace(/^secret:/, "");
  const note = await noteFor(id);
  assert.equal(note.sid, "mira-talk-chat", "the talk the phone named");
  assert.match(note.input, /The value never entered this chat/);
  assert.ok(!note.input.includes(VALUE), "never the value");
  assert.equal(made, 0, "no new chat");
});

test("a talk that isn't the agent's own chat: the note goes to a new chat with the agent", async () => {
  assert.ok((await boot()).ok);
  const r = await ph.call("secrets.give" as any, { token: "made-up-phone-note-02", name: "MADE_UP_ROOM_KEY for Mira", place: "agent", env: "MADE_UP_ROOM_KEY",
    agent: "default", talk: "room:made-up-room", value: VALUE });
  assert.equal((r as any).r.state, "saved", JSON.stringify(r));
  const note = await noteFor(String((r as any).r.id).replace(/^secret:/, ""));
  assert.match(note.sid, /^made-\d+$/, "a chat the OS made");
});
