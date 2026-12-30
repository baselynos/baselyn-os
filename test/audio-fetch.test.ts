import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, openAsBlob, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fetchAudio, formBody } from "../server/audio-fetch.ts";

const dir = mkdtempSync(join(tmpdir(), "bwos-audio-fetch-")), clip = join(dir, "clip.aac");
const audio = Buffer.alloc(3_000_000, 7);
writeFileSync(clip, audio);
after(() => rmSync(dir, { recursive: true, force: true }));
const sample = async () => {
  const form = new FormData();
  form.append("owner", "Sam \"S\"\nline two");
  form.append("files", await openAsBlob(clip), 'a "quoted" café.aac');
  form.append("files", new Blob(["second"], { type: "audio/aac" }), "b.aac");
  return form;
};
const read = async (form: FormData) => Promise.all([...form].map(async ([name, value]) =>
  typeof value === "string" ? [name, value] : [name, value.name, value.type, Buffer.from(await value.arrayBuffer()).toString("base64").length]));

test("the audio arrives as the same form fetch would send, its size known up front", async () => {
  let got: { headers: import("node:http").IncomingHttpHeaders; form: FormData } | undefined;
  const server = createServer(async (req, res) => {
    const bytes = Buffer.concat(await Array.fromAsync(req));
    got = { headers: req.headers, form: await new Response(new Uint8Array(bytes), { headers: { "content-type": req.headers["content-type"]! } }).formData() };
    assert.equal(Number(req.headers["content-length"]), bytes.length);
    res.end("{}");
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const { port } = server.address() as { port: number };
    const r = await fetchAudio(`http://127.0.0.1:${port}/`, { method: "POST", headers: { "X-Local-Transcript": "1" }, body: await sample(), signal: AbortSignal.timeout(10_000) });
    assert.equal(r.status, 200);
    assert.equal(got!.headers["x-local-transcript"], "1");
    // what fetch itself makes of the same form
    const own = new Response(await sample());
    assert.deepEqual(await read(got!.form), await read(await own.formData()));
  } finally { server.closeAllConnections(); server.close(); }
});

test("an upload dropped part-way leaves no late error behind", async () => {
  const late: unknown[] = [], note = (e: unknown) => { late.push(e); };
  process.on("unhandledRejection", note);
  try {
    for (let i = 0; i < 5; i++) {
      const { body, type } = formBody(await sample());
      const reader = new Request("http://127.0.0.1/", { method: "POST", body, headers: { "content-type": type } }).body!.getReader();
      await reader.read();
      await reader.cancel();
    }
    await new Promise((done) => setTimeout(done, 200));
    assert.deepEqual(late, []);
  } finally { process.off("unhandledRejection", note); }
});
