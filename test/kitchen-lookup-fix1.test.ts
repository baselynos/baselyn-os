// Family → Kitchen's outside barcode lookup (server/kitchen-lookup.ts), in this process, against a fake "Open Food Facts"
// on this machine (never the network), for the fix pass: only a real "not known" is kept as one; an odd answer is a
// failure (a quiet spell, nothing kept); the journal gets a fixed word for what went wrong, never the answer's text; a
// name too long to be one is let go before it's cleaned; and a third of the hour's calls stay the owner's. Made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";

let fake: Server;
let answer: (url: string) => { status: number; body: string } = () => ({ status: 404, body: "" });
let calls = 0;
let lookup: typeof import("../server/kitchen-lookup.ts");
const logs: string[] = [];
const realError = console.error;

before(async () => {
  fake = createServer((req, res) => { calls++; const a = answer(req.url ?? ""); res.writeHead(a.status, { "content-type": "application/json" }); res.end(a.body); });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  process.env.NODE_ENV = "test";
  process.env.BWOS_KITCHEN_LOOKUP_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  lookup = await import("../server/kitchen-lookup.ts");
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
});
after(() => { console.error = realError; fake?.close(); });

// made-up barcodes with right check digits
const right = (stem: string) => { for (let d = 0; d < 10; d++) { const c = stem + d, x = [...c].map(Number), k = x.pop()!; const sum = x.reverse().reduce((n, v, i) => n + v * (i % 2 ? 1 : 3), 0); if ((10 - (sum % 10)) % 10 === k) return c; } throw new Error("none"); };

test("an odd 200 answer is a failure: nothing kept, a quiet spell; the journal gets a fixed word, never the answer's text", async () => {
  answer = () => ({ status: 200, body: JSON.stringify({ oops: "upstream error 4006381333931 ‮" }) });
  const before = calls;
  assert.equal(await lookup.lookupName(right("400638133393")), null);
  assert.equal(calls, before + 1);
  assert.ok(logs.some((l) => /an odd answer/.test(l)), logs.join("\n"));
  assert.ok(!logs.some((l) => /upstream|4006381333931|oops/.test(l)), "never the answer's words or the barcode");
  // the quiet spell: the next code asks nobody
  assert.equal(await lookup.lookupName(right("004119691075")), null);
  assert.equal(calls, before + 1);
  lookup.resetForTests();
  // a well-formed "not known" is kept as one (no second call for it), a broken one isn't
  answer = () => ({ status: 200, body: JSON.stringify({ status: 0, status_verbose: "product not found" }) });
  const nope = right("200000000001");
  assert.equal(await lookup.lookupName(nope), null);
  assert.equal(await lookup.lookupName(nope), null);
  assert.equal(calls, before + 2);
  answer = () => ({ status: 200, body: "not json {{" });
  assert.equal(await lookup.lookupName(right("200000000002")), null);
  assert.ok(logs.some((l) => /not JSON/.test(l)));
  assert.ok(!logs.some((l) => /Unexpected token|\{\{/.test(l)));
  lookup.resetForTests();
});

test("a name far too long to be one is let go before it's cleaned", () => {
  const t0 = performance.now();
  assert.equal(lookup.plainName("<".repeat(60_000) + "Oats"), null);
  assert.ok(performance.now() - t0 < 50);
  assert.equal(lookup.plainName("Rolled <b>oats</b>"), "Rolled oats");
});

test("ten of the hour's thirty calls stay the owner's: the family's misses stop at twenty", async () => {
  lookup.resetForTests();
  answer = (url) => ({ status: 200, body: JSON.stringify({ status: 1, product: { product_name: `Thing ${url.slice(-12, -5)}` } }) });
  const before = calls;
  let got = 0;
  for (let i = 0; i < 25; i++) if (await lookup.lookupName(right(`3000000000${String(i).padStart(2, "0")}`), "family")) got++;
  assert.equal(got, 20);
  assert.equal(calls - before, 20);
  for (let i = 0; i < 12; i++) await lookup.lookupName(right(`4000000000${String(i).padStart(2, "0")}`), "owner");
  assert.equal(calls - before, 30, "the owner's ten, and then nobody's");
});
