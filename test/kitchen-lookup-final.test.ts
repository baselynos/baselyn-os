// Family → Kitchen's outside barcode lookup (server/kitchen-lookup.ts), for round two's final fix pass, against a fake
// "Open Food Facts" on this machine (never the network): a success status whose product is an empty list, an empty
// product or one with no usable name is an odd answer (a quiet spell, nothing kept), never a day-long "not known".
// Seen failing on the code before its fix. Made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";

let fake: Server;
let answer = () => ({ status: 404, body: "" });
let calls = 0;
let lookup: typeof import("../server/kitchen-lookup.ts");
const realError = console.error;

before(async () => {
  fake = createServer((req, res) => { calls++; const a = answer(); res.writeHead(a.status, { "content-type": "application/json" }); res.end(a.body); });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  process.env.NODE_ENV = "test";
  process.env.BWOS_KITCHEN_LOOKUP_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  lookup = await import("../server/kitchen-lookup.ts");
  console.error = () => {};
});
after(() => { console.error = realError; fake?.close(); });

const right = (stem: string) => { for (let d = 0; d < 10; d++) { const c = stem + d, x = [...c].map(Number), k = x.pop()!; const sum = x.reverse().reduce((n, v, i) => n + v * (i % 2 ? 1 : 3), 0); if ((10 - (sum % 10)) % 10 === k) return c; } throw new Error("none"); };

test("a 200 with a success status but no product to name (a list, an empty one, no usable name) is an odd answer: a quiet spell, nothing kept", async () => {
  for (const [n, body] of [{ status: 1, product: [] }, { status: 1, product: {} }, { status: 1, product: { product_name: "  ", product_name_en: 42 } }].entries()) {
    lookup.resetForTests();
    answer = () => ({ status: 200, body: JSON.stringify(body) });
    const code = right(`30000000000${n}`), before = calls;
    assert.equal(await lookup.lookupName(code), null);
    assert.equal(calls, before + 1);
    // the quiet spell: the next barcode asks nobody
    assert.equal(await lookup.lookupName(right(`31000000000${n}`)), null);
    assert.equal(calls, before + 1, `a quiet spell after ${JSON.stringify(body)} (a failure keeps nothing)`);
  }
  lookup.resetForTests();
});
