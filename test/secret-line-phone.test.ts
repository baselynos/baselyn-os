// A /secret line never becomes chat on the phone line either (server/app-line/talks.ts talks.say): typed or pasted
// (an upload of the words), it's refused in fixed words before anything is looked up, kept, journaled or sent, and
// pasted words holding one are let go.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { phone, type Phone } from "./phone-pages/demo.ts";
import { SECRET_NOT_CHAT } from "../src/lib/secret-line.ts";

let ph: Phone;
before(async () => { ph = await phone({ config: (cfg) => { cfg.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] }; } }); });
after(async () => { await ph?.stop(); });

test("the phone's ordinary chat refuses a /secret line before anything is kept or sent", async () => {
  const LINE = "QHLphone8d1f-made-up-chat-value";
  const files = (dir: string, out: string[] = []): string[] => {
    for (const name of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const p = join(dir, name.name);
      if (name.isDirectory()) files(p, out); else if (name.isFile()) out.push(p);
    }
    return out;
  };
  let n = 0;
  for (const text of [`/secret MADE_UP_KEY ${LINE}`, `/queue /secret MADE_UP_KEY ${LINE}`, `hello\n  /steer /SECRET made_up ${LINE}`]) {
    const r = await ph.call("talks.say" as any, { talk: "h:default:made-up-chat-0042", key: `secret-line-${++n}`, text });
    assert.equal(r.ok, false, text);
    assert.equal((r as any).error.say, SECRET_NOT_CHAT);
    assert.equal((r as any).error.kind, "failed");
    // the same key again is refused the same way: nothing was kept to find
    const again = await ph.call("talks.say" as any, { talk: "h:default:made-up-chat-0042", key: `secret-line-${n}`, text });
    assert.equal((again as any).error.say, SECRET_NOT_CHAT);
  }
  // pasted words that come as an upload are read, refused, and the upload is let go
  const words = Buffer.from(`a long paste\n/now /secret MADE_UP_KEY ${LINE}\n`);
  const transfer = (await ph.call("upload.begin" as any, { for: "text", size: words.length, name: "pasted.txt", mime: "text/plain" }) as any).r.transfer;
  assert.equal((await ph.frame({ chunk: { transfer, seq: 0, data: words.toString("base64") } })).next, 1);
  assert.equal((await ph.frame({ finish: transfer })).done, true);
  const pasted = await ph.call("talks.say" as any, { talk: "h:default:made-up-chat-0042", key: "secret-line-pasted", text: "", textTransfer: transfer });
  assert.equal((pasted as any).error.say, SECRET_NOT_CHAT);
  for (const f of files(ph.box.dir)) assert.ok(!readFileSync(f).includes(LINE), `${f.slice(ph.box.dir.length)} never holds it`);
  assert.ok(!ph.log().includes(LINE), "the OS's output never holds it");
});
