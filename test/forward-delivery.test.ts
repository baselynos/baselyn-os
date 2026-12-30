import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { client, configure, sandbox, start, stop, TOKEN } from "./helpers.ts";
import { forwardInput } from "../src/lib/outside-material.ts";
import { SECRET_NOT_CHAT } from "../src/lib/secret-line.ts";
import { bytes } from "../src/lib/format.ts";

test("Crew reconstructs the full input from verified uploads and refreshes search when proof changes", { timeout: 120_000 }, async t => {
  const box = await sandbox(), home = join(box.dir, "hermes");
  mkdirSync(home);
  const db = new DatabaseSync(join(home, "state.db"));
  t.after(() => db.close());
  db.exec(`create table sessions (id text primary key, source text, title text, started_at real, message_count integer, last_activity_at real, parent_session_id text, end_reason text);
    insert into sessions values ('paper-chat', 'api_server', null, 100, 0, 100, null, null);
    create table messages(id integer primary key, session_id text, role text, content text, timestamp real);
    create index by_session on messages(session_id,id);
    create table session_admissions(admission_id, target_session_id, principal_id, request_id, status);
    create table state_meta(key primary key, value);`);
  const sid = "paper-chat", inputs: string[] = [];
  let receiptMode: "legacy" | "ambiguous" | "authority" | "missing-authority-row" | "explicit" = "legacy";
  let completeSend: (() => void) | undefined;
  const gateway = createServer(async (req, res) => {
    const path = new URL(req.url!, "http://sample.invalid").pathname;
    if (path.endsWith("/messages")) return res.end(JSON.stringify({
      messages: db.prepare("select * from messages where session_id=? order by id").all(sid),
    }));
    if (path.endsWith("/chat/stream")) {
      const { input } = JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString());
      assert.equal(typeof input, "string");
      inputs.push(input);
      const insert = db.prepare("insert into messages(session_id,role,content,timestamp) values (?,'user',?,?)");
      const mid = Number(insert.run(sid, input, Date.now() / 1000).lastInsertRowid);
      if (["ambiguous", "authority", "explicit"].includes(receiptMode)) insert.run(sid, input, Date.now() / 1000);
      db.prepare("update sessions set message_count=message_count+1,last_activity_at=? where id=?").run(Date.now() / 1000, sid);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const run_id = "run_" + mid.toString(16).padStart(32, "0"), session_id = sid;
      res.write(`event: run.started\ndata: ${JSON.stringify({ run_id, session_id, seq: 1, ts: 100,
        user_message: { role: "user", content: input }, runtime: {} })}\n\n`);
      // The owner row has been written before the terminal event. Hermes' SSE transcript carries only assistant/tool rows.
      completeSend = () => {
        if (receiptMode === "authority" || receiptMode === "missing-authority-row") {
          const admission = "sample-admission-" + mid;
          db.prepare("insert into session_admissions values (?, ?, 'api', ?, 'terminal')").run(admission, sid, run_id);
          if (receiptMode === "authority") db.prepare("insert into state_meta values (?, ?)").run(
            "gateway.admission.result.v1." + admission, JSON.stringify({ result: { persisted_turn: { user_row_id: mid } } }),
          );
        }
        res.end(`event: run.completed\ndata: ${JSON.stringify({ run_id, session_id, seq: 4, ts: 101, message_id: "msg_sample",
          ...(receiptMode === "explicit" && { user_message_id: mid }),
          messages: [{ role: "assistant", content: "Sample answer" }], usage: {}, runtime: {} })}\n\n`);
      };
      return;
    }
    res.end("{}");
  }).listen(0, "127.0.0.1");
  t.after(() => { gateway.closeAllConnections(); gateway.close(); });
  await once(gateway, "listening");
  const addr = gateway.address();
  assert.ok(addr && typeof addr !== "string");
  const folder = "Inbox/Helper/From Sample Owner";
  mkdirSync(join(box.library, folder), { recursive: true });
  configure(box, c => {
    c.instance = { product: "Sample OS", owner: "Sample Owner" };
    c.features = { crew: true, crewSearch: true, library: true };
    c.hermes = { api: `http://127.0.0.1:${addr.port}`, profiles: [{ id: "default", name: "Helper" }] };
  });
  const server = await start(box, { BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "synthetic-gateway-value" });
  t.after(() => stop(server));
  const owner = client(box);
  const privateSpeech = await owner.post("/os/api/speech", { text: "Sample introduction.\n> /secret DEMO_LABEL" });
  assert.equal(privateSpeech.status, 400);
  assert.equal(privateSpeech.data.error, SECRET_NOT_CHAT);
  const privateJot = await owner.post("/os/api/jot", { kind: "note", text: "Sample words.\u0085\u200b\u3000＞ + `/secret` DEMO_LABEL" });
  assert.equal(privateJot.status, 400);
  assert.equal(privateJot.data.error, SECRET_NOT_CHAT);
  const upload = async (name: string, value: string) => {
    const params = new URLSearchParams({ folder, name, chatAgent: "default" });
    const res = await fetch(box.base + "/os/api/library/upload?" + params, { method: "POST",
      headers: { cookie: `bwos=${TOKEN}` }, body: value });
    assert.equal(res.status, 200);
    return res.json();
  };
  const quoted = await upload("sample_quote.txt", "Sample outside attachment.");
  const own = await upload("owner_scan.txt", "Sample owner attachment.");
  assert.equal(typeof quoted.chatRef, "string");
  assert.equal(typeof own.chatRef, "string");
  const forwarded = { kind: "messages" as const, sender: "Nadia", note: "Check the layout. Bearer" };
  const material = "PaperSampleWithoutSpaces in the window.";
  const source = { name: "sample_quote.txt", path: quoted.abs };
  const input = forwardInput(forwarded.note, material, forwarded, [source])
    + `\n\n[Files from Sample Owner — saved on this machine]\n- ${own.abs} (${own.type}, ${bytes(own.size)})`;
  const forwardData = { forwarded, text: material, uploads: [quoted.chatRef, own.chatRef], attachment: quoted.chatRef };
  const url = `/os/api/comms/default/sessions/${sid}`;
  assert.equal((await owner.post(url + "/stream", { input: input + "\n\n[Image: unexpected]", forwardData })).status, 400);
  assert.equal((await owner.post(url + "/stream", { input, images: [own.abs], forwardData })).status, 400);
  assert.equal((await owner.post(url + "/stream", { input: input.replace("sample_quote", "another_name"), forwardData })).status, 400);
  assert.equal((await owner.post(url + "/stream", { input, forwardData: { ...forwardData, attachment: quoted.abs } })).status, 400);
  assert.deepEqual(inputs, []);

  const opened = await fetch(box.base + url + "/stream", { method: "POST",
    headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ input, forwardData }) });
  assert.equal(opened.status, 200);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].split("[End of chat note]\n\n").at(-1), input);
  const reindex = () => owner.post("/os/api/crew/search/reindex");
  const indexed = async () => (await owner.get(`/os/api/crew/search/convo?key=h:default:${sid}&q=Paper`)).data.items.find((item: any) => item.mid === "1");
  assert.equal((await reindex()).status, 200);
  assert.equal(await indexed(), undefined);
  assert.equal((await owner.get("/os/api/crew/search?q=Paper")).data.sessions.length, 0);
  completeSend!();
  await opened.text();
  assert.equal((await reindex()).status, 200);
  const got = (await owner.get(url + "/messages")).data[0];
  assert.equal(got.content, forwarded.note + "\n\n" + material + "\nsample_quote.txt");
  assert.equal(got.files[0].path, own.abs);
  assert.equal((await indexed()).forwarded.note, forwarded.note);
  assert.equal((await indexed()).forwarded.quote, material + "\nsample_quote.txt");
  const result = (await owner.get("/os/api/crew/search?q=Paper")).data.sessions[0];
  assert.equal(result.snippets[0].who, "Nadia · Messages");

  // Eviction is a provenance change even when Hermes hasn't written another message.
  const receipts = new DatabaseSync(join(box.dir, "data", "forward-history.sqlite"));
  receipts.prepare("delete from receipts where root=?").run(sid);
  receipts.close();
  assert.equal((await reindex()).status, 200);
  assert.equal(await indexed(), undefined);
  for (const mode of ["ambiguous", "missing-authority-row", "explicit", "authority"] as const) {
    receiptMode = mode;
    const another = await fetch(box.base + url + "/stream", { method: "POST",
      headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ input, forwardData }) });
    completeSend!();
    await another.text();
    const rows = (await owner.get(url + "/messages")).data;
    assert.equal(rows.filter((m: any) => m.forwarded).length, mode === "authority" ? 2 : mode === "explicit" ? 1 : 0);
    if (mode === "authority" || mode === "explicit") {
      assert.ok(rows.at(-2).forwarded);
      assert.equal(rows.at(-1).forwarded, undefined);
    }
  }
});
