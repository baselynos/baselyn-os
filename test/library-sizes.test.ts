// Image sizes in a Library listing (server/library.ts withSizes), which Studio's gallery uses to place each tile before any
// image loads (src/components/Masonry.tsx), against the real server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { client, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  box = await sandbox();
  const dir = join(box.library, "Inbox", "Apollo");
  mkdirSync(dir, { recursive: true });
  const blank = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: "#333" } });
  await blank(90, 160).png().toFile(join(dir, "tall.png"));
  // a phone photo stored sideways with an EXIF turn: it shows (and thumbnails) 30 wide by 40 tall
  await blank(40, 30).jpeg().withMetadata({ orientation: 6 }).toFile(join(dir, "phone.jpg"));
  writeFileSync(join(dir, "broken.png"), "not an image");
  srv = await start(box); api = client(box);
});
after(async () => { await stop(srv); });

test("a listing asked for sizes gives each image's shown size (EXIF turn applied); without asking, none", async () => {
  const by = (list: any[]) => Object.fromEntries(list.map((a) => [a.name, a]));
  const sized = by((await api.get("/os/api/library/list?folder=Inbox/Apollo&sizes=1")).data);
  assert.deepEqual([sized["tall.png"].w, sized["tall.png"].h], [90, 160]);
  assert.deepEqual([sized["phone.jpg"].w, sized["phone.jpg"].h], [30, 40]);
  assert.equal(sized["broken.png"].w, undefined, "a file sharp can't read just has no size");
  const plain = by((await api.get("/os/api/library/list?folder=Inbox/Apollo")).data);
  assert.equal(plain["tall.png"].w, undefined);
});
