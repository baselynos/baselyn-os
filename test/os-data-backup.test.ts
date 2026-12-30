// The data backup (deploy/snapshots/os-data-backup.sh) takes Messages' folder as one moment: never a thread's index from
// after a save beside its pages from before it. While a save is under way, or when the folder changed during the copy,
// it copies again; still changing after its tries, Messages is left out of that backup and the script says so. Unopened
// locked notes, a half-done save and temporary files are never copied. A made-up data folder; nothing real is read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dirname, "..", "deploy", "snapshots", "os-data-backup.sh");

function made() {
  const root = mkdtempSync(join(tmpdir(), "bwos-backup-")), data = join(root, "data"), m = join(data, "messages");
  mkdirSync(m, { recursive: true });
  writeFileSync(join(data, "notes.json"), "{}");
  writeFileSync(join(m, "links.json"), '{"v":1}');
  writeFileSync(join(m, "thread-AAAAAAAAAAAAAAAA.json"), '{"v":1,"page":1}');
  writeFileSync(join(m, "thread-AAAAAAAAAAAAAAAA.index.json"), '{"v":1,"pages":[1]}');
  writeFileSync(join(m, "thread-AAAAAAAAAAAAAAAA.older-1.json"), '{"v":1}');
  writeFileSync(join(m, "locked-AAAAAAAAAAAAAAAA.json"), '{"made-up":"value"}');
  return { root, data, m };
}
function backup(data: string, env: NodeJS.ProcessEnv = {}) {
  const out = join(data, "..", "backup.tar.gz");
  const r = spawnSync("bash", [SCRIPT, "--data", data, "--config", join(data, "no-config.json")], { env: { ...process.env, ...env }, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(out, r.stdout);
  const list = execFileSync("tar", ["-tzf", out], { encoding: "utf8" }).split("\n").map((l) => l.replace(/^\.\//, "")).filter(Boolean);
  return { list, said: r.stderr.toString("utf8"), status: r.status };
}
const ofMessages = (list: string[]) => list.filter((p) => p.startsWith("data/messages/") && !p.endsWith("/")).sort();

test("a steady Messages folder is copied whole, without its unopened locked notes", () => {
  const { root, data } = made();
  try {
    const b = backup(data);
    assert.equal(b.status, 0, b.said);
    assert.deepEqual(ofMessages(b.list), ["data/messages/links.json", "data/messages/thread-AAAAAAAAAAAAAAAA.index.json", "data/messages/thread-AAAAAAAAAAAAAAAA.json", "data/messages/thread-AAAAAAAAAAAAAAAA.older-1.json"]);
    assert.ok(b.list.includes("data/notes.json"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a save under way the whole time: Messages is left out of that backup, and the script says so", () => {
  const { root, data, m } = made();
  try {
    writeFileSync(join(m, "journal.json"), '{"v":1,"writes":[]}');
    const b = backup(data, { OS_BACKUP_TRIES: "3" });
    assert.equal(b.status, 0, b.said);
    assert.deepEqual(ofMessages(b.list), [], "nothing of Messages");
    assert.ok(b.list.includes("data/notes.json"), "the rest is there");
    assert.match(b.said, /Messages was saving the whole time, so it was left out of this backup/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a save that lands while Messages is copied: it's copied again, as one moment", () => {
  const { root, data, m } = made();
  try {
    // (the test's stand-in for a save landing mid-copy: the first time round, a new page and the index that names it)
    const hook = join(root, "hook.sh"), once = join(root, "once");
    writeFileSync(hook, `[ -e "${once}" ] && exit 0; touch "${once}"; printf '{"v":1}' > "${m}/thread-AAAAAAAAAAAAAAAA.older-2.json"; printf '{"v":1,"pages":[1,2]}' > "${m}/thread-AAAAAAAAAAAAAAAA.index.json"\n`);
    const b = backup(data, { OS_BACKUP_TEST_HOOK: hook });
    assert.equal(b.status, 0, b.said);
    assert.deepEqual(ofMessages(b.list), ["data/messages/links.json", "data/messages/thread-AAAAAAAAAAAAAAAA.index.json", "data/messages/thread-AAAAAAAAAAAAAAAA.json", "data/messages/thread-AAAAAAAAAAAAAAAA.older-1.json", "data/messages/thread-AAAAAAAAAAAAAAAA.older-2.json"], "the page the index names is there");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// A file renamed or removed while tar reads its folder: GNU tar's own checkpoint action removes it after the first record
// it writes, so tar has listed it and finds it gone ("File removed before we read it", exit 1). Only GNU tar has that.
const GNU = /GNU tar/.test(spawnSync("tar", ["--version"], { encoding: "utf8" }).stdout ?? "");
/** A `tar` first on PATH that, making an archive of `what` (the data folder ".", or "messages"), takes `gone` away once it
 *  has written its first record: once, or (`always`) every time, writing it again first, like an app saving it over and
 *  over. */
function vanishing(root: string, what: "." | "messages", gone: string, always = false) {
  const bin = join(root, "bin"), real = execFileSync("bash", ["-c", "command -v tar"], { encoding: "utf8" }).trim();
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "tar"), `#!/bin/bash
case " $* " in *" -cf "*" ${what} ")
  ${always ? `echo '{}' > "${gone}"` : ""}
  if [ -e "${gone}" ]; then exec "${real}" --sort=name --checkpoint=1 --checkpoint-action="exec=rm -f -- ${gone}" "$@"; fi ;;
esac
exec "${real}" "$@"
`);
  chmodSync(join(bin, "tar"), 0o755);
  return { PATH: `${bin}:${process.env.PATH}` };
}

test("fix pass 3 A4: a file that goes away while the data folder is copied: copied again; still going, left out with a line saying so", { skip: GNU ? false : "needs GNU tar" }, () => {
  const { root, data } = made();
  try {
    writeFileSync(join(data, "a-big.bin"), Buffer.alloc(200_000, 7));
    writeFileSync(join(data, "z-gone.json"), "{}");
    // once: the second copy has the folder as it is now, and there's nothing to say
    const once = backup(data, vanishing(root, ".", join(data, "z-gone.json")));
    assert.equal(once.status, 0, once.said);
    assert.ok(once.list.includes("data/notes.json") && once.list.includes("data/a-big.bin"), "the rest is there");
    assert.ok(!once.list.includes("data/z-gone.json"), "(it went before it was read)");
    assert.equal(once.said, "", "nothing to say");
    // going away every time: after three copies, it's left out with a line naming it, and the backup goes on
    const always = backup(data, vanishing(root, ".", join(data, "z-gone.json"), true));
    assert.equal(always.status, 0, always.said);
    assert.ok(always.list.includes("data/notes.json") && always.list.includes("data/a-big.bin"), "the rest is there");
    assert.match(always.said, /^os-data-backup: z-gone\.json changed or went away while it was copied, so this backup may not have it as it is now\.\n$/);
    assert.ok(ofMessages(always.list).includes("data/messages/links.json"), "and Messages is copied as before");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("fix pass 3 A4: a file that goes away while Messages is copied: Messages is copied again, as one moment", { skip: GNU ? false : "needs GNU tar" }, () => {
  const { root, data, m } = made();
  try {
    writeFileSync(join(m, "a-big.bin"), Buffer.alloc(200_000, 7));
    writeFileSync(join(m, "thread-AAAAAAAAAAAAAAAA.older-9.json"), "{}");
    const b = backup(data, vanishing(root, "messages", join(m, "thread-AAAAAAAAAAAAAAAA.older-9.json")));
    assert.equal(b.status, 0, b.said);
    assert.deepEqual(ofMessages(b.list), ["data/messages/a-big.bin", "data/messages/links.json", "data/messages/thread-AAAAAAAAAAAAAAAA.index.json", "data/messages/thread-AAAAAAAAAAAAAAAA.json", "data/messages/thread-AAAAAAAAAAAAAAAA.older-1.json"]);
    assert.doesNotMatch(b.said, /left out of this backup/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("S5 removal markers share the Messages snapshot and exclude incomplete writes", () => {
  const {root,data,m} = made();
  try {
    const undo = join(data,"messages-undo");
    mkdirSync(undo);
    writeFileSync(join(undo,"undo-test.json"),"{}");
    writeFileSync(join(undo,".tmp-123456789abcdef0"),"partial");
    assert.deepEqual(backup(data).list.filter(n=>n.startsWith("data/messages-undo/") && !n.endsWith("/")),["data/messages-undo/undo-test.json"]);
    const hook = join(root,"hook.sh");
    writeFileSync(hook, 'echo x >> "' + join(undo,"undo-test.json") + '"');
    const busy = backup(data,{OS_BACKUP_TRIES:"1",OS_BACKUP_TEST_HOOK:hook});
    assert.ok(!busy.list.some(n=>n.startsWith("data/messages")));
    writeFileSync(join(m,"journal.json"),"{}");
    assert.ok(!backup(data,{OS_BACKUP_TRIES:"1"}).list.some(n=>n.startsWith("data/messages")));
  } finally { rmSync(root,{recursive:true,force:true}); }
});
