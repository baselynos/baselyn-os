// A private file is remembered by what it is (server/blocked.ts fileIdentity), so a second name for it (a hard link) is
// refused wherever a file route looks. The inode number alone isn't the file: once a private file is replaced and its
// old copy deleted, ext4 hands that number to the next new file. On 2026-12-09 a project's note written a moment before
// (test/project-authors.test.ts) and a file a chat linked (test/bring-in.test.ts) were refused as private, only in the
// full run, where the machine is busy enough for the number to come round again. A new file given an old number has
// another birth time: it opens. The same file under a second name keeps its birth time: it never does.
import assert from "node:assert/strict";
import { linkSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, type BigIntStats } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { sandbox, useSandbox, type Box } from "./helpers.ts";

let box: Box, data: string;
let files: typeof import("../server/files.ts"), connectors: typeof import("../server/connectors.ts");

before(async () => {
  box = await sandbox();
  useSandbox(box);
  data = join(box.dir, "data");
  // a key store that's there when the OS starts: remembered by what it is (the boot set)
  writeFileSync(join(data, "project-collab.json"), "{}");
  files = await import("../server/files.ts");
  connectors = await import("../server/connectors.ts");
});
after(() => rmSync(box.dir, { recursive: true, force: true }));

const stat = (path: string) => statSync(path, { bigint: true });
/** Another file that was given this one's inode number after it was deleted: the same device and number, made later. */
const reused = (st: BigIntStats) => ({ dev: st.dev, ino: st.ino, nlink: 1n, birthtimeNs: st.birthtimeNs + 1_000_000n }) as BigIntStats;
const refused = (st: BigIntStats) => { try { files.assertPublicIdentity(st); return false; } catch (e: any) { return e?.code === 403; } };

test("this filesystem gives each file a birth time (else the inode number is all there is, as before)", () => {
  assert.ok(stat(join(data, "project-collab.json")).birthtimeNs > 0n);
});

test("a key store from the start is refused under a second name, even once it's replaced; a new file given its old number opens", () => {
  const store = join(data, "project-collab.json"), copy = join(box.dir, "a-copy.json");
  linkSync(store, copy);
  const old = stat(copy);
  // the store is written whole and renamed over: the copy made before still holds the old keys
  writeFileSync(store + ".tmp", "{}");
  renameSync(store + ".tmp", store);
  assert.ok(refused(stat(copy)), "the old copy under another name");
  assert.ok(refused(stat(store)), "the store as it is now");
  unlinkSync(copy);
  assert.ok(!refused(reused(old)), "a project's note that was given the old copy's inode number");
});

test("Connect an AI's store: every copy since the start is refused under a second name; a new file given an old number opens", () => {
  const store = join(data, "connectors.json"), copy = join(box.dir, "notes-copy.txt");
  writeFileSync(store, "{}");
  connectors.storeIdentities(); // (each save remembers the file it wrote)
  linkSync(store, copy);
  const old = stat(copy);
  writeFileSync(store + ".tmp", "{}");
  renameSync(store + ".tmp", store);
  connectors.storeIdentities();
  assert.ok(refused(stat(copy)), "an older copy under another name");
  unlinkSync(copy);
  assert.ok(!refused(reused(old)), "a file a chat linked that was given the old copy's inode number");
});
