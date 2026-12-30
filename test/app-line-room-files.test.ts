import assert from "node:assert/strict";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Box } from "./helpers.ts";
import { phone } from "./phone-pages/demo.ts";

const invoiceDir = (box: Box) => join(box.dir, "money");
const publicFile = (box: Box) => join(box.library, "Shop proof.pdf");

test("a phone room link is checked against private roots when it is offered and opened", async () => {
  const os = await phone({
    config(cfg, box) {
      cfg.finance.invoiceDir = invoiceDir(box);
      cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }] };
    },
    seed(box) {
      const folder = join(box.dir, "data", "rooms", ".archive");
      const invoice = join(invoiceDir(box), "Private invoice.pdf");
      mkdirSync(folder, { recursive: true });
      mkdirSync(invoiceDir(box), { recursive: true });
      writeFileSync(invoice, "%PDF-1.4\n% private sample\n");
      writeFileSync(publicFile(box), "%PDF-1.4\n% public sample\n");
      const at = new Date().toISOString();
      writeFileSync(join(folder, "shop-room.json"), JSON.stringify({
        id: "shop-room", name: "Shop room", lead: "default", members: ["default"], createdAt: at, updatedAt: at,
        messages: [{ id: "sample-message", from: "default", kind: "message", at, text: `The files.\nMEDIA:${invoice}\nMEDIA:${publicFile(box)}` }],
      }));
    },
  });
  try {
    const opened = await os.call("talks.open", { talk: "room:shop-room" });
    assert.ok(opened.ok);
    const offered = opened.r.messages.flatMap((message) => message.files);
    const proof = offered.find((file) => file.name === "Shop proof.pdf")!;
    const visible = await os.open(proof);
    assert.ok(visible.ok);
    const moved = join(invoiceDir(os.box), "Moved proof.pdf");
    renameSync(publicFile(os.box), moved);
    symlinkSync(moved, publicFile(os.box));
    const refused = await os.open(proof);
    assert.deepEqual([offered.map((file) => file.name), refused.ok ? null : refused.error.kind], [["Shop proof.pdf"], "not-found"]);
  } finally { await os.stop(); }
});
