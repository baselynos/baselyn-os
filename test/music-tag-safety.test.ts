// Writing a song's new tags never costs the owner the song: an MP3 that changed meanwhile is left as it is, another kind
// of sound named .mp3 isn't touched, and a restart in the middle of moving one still finds it, on either side of the move.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { hasMp3Sound } from "../server/mp3-cut.ts";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox(), songs = join(box.dir, "songs");
mkdirSync(songs, { recursive: true });
configure(box, (c) => { c.features = { music: true, files: true }; c.workspaces = [{ name: "Songs", path: songs }]; });
useSandbox(box);
after(() => rmSync(box.dir, { recursive: true, force: true }));
const sound = (name: string, title: string, codec: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", ...codec, "-metadata", `title=${title}`, "-metadata", "artist=Rory Lane", join(songs, name)]);
const MP3 = ["-c:a", "libmp3lame", "-b:a", "64k"];
sound("First Light.mp3", "First Light", MP3);
sound("Second Wind.mp3", "Second Wind", MP3);
sound("Third Rail.mp3", "Third Rail", MP3);

const music = await import("../server/music.ts"), { tooling } = await import("../server/youtube.ts"), { DATA } = await import("../server/config.ts");
const list = (await music.addFolder({ ws: 0, path: "", name: "Songs" }, "owner")).list.id;
const called = (title: string) => music.get(list).tracks.find((t) => t.title === title)!;
const halfDone = () => readdirSync(songs, { recursive: true }).filter((f) => String(f).includes(".retag-"));

test("an MP3 that changed while its tags were being written is left as it is", async () => {
  const song = called("First Light"), at = join(songs, song.file!), before = readFileSync(at);
  const writing = music.updateTrack(list, song.id, { genre: "Folk" });
  appendFileSync(at, "more"); // (something else writes to it at that moment)
  await assert.rejects(writing, /changed while its tags were being written/);
  assert.deepEqual(readFileSync(at), Buffer.concat([before, Buffer.from("more")]), "what the other one wrote is all there");
  assert.notEqual(called("First Light").genre, "Folk", "and the list doesn't say what the MP3 doesn't");
  await music.updateTrack(list, song.id, { genre: "Folk" });
  assert.ok(readFileSync(at).includes("Folk"), "trying again writes it");
  assert.deepEqual(halfDone(), []);
});

test("or while the NAS keeps the new one waiting", { skip: process.getuid?.() === 0 && "nothing is refused to root" }, async () => {
  const song = called("First Light"), at = join(songs, song.file!), before = readFileSync(at), move = tooling.settleRename;
  tooling.settleRename = async (from: string, to: string, still?: () => void) => {
    chmodSync(songs, 0o555); // (a folder that refuses for a moment, as a busy share does)
    setTimeout(() => { appendFileSync(at, "more"); chmodSync(songs, 0o755); }, 100);
    return move(from, to, still);
  };
  try { await assert.rejects(music.updateTrack(list, song.id, { genre: "Blues" }), /changed while its tags were being written/); }
  finally { tooling.settleRename = move; chmodSync(songs, 0o755); }
  assert.deepEqual(readFileSync(at), Buffer.concat([before, Buffer.from("more")]));
  assert.deepEqual(halfDone(), []);
});

test("every usual MP3 is known by its sound, and nothing else is", () => {
  const made = (name: string, codec: string[]) => { sound(name, "Try", codec); const bytes = readFileSync(join(songs, name)); rmSync(join(songs, name)); return bytes; };
  for (const [hz, kbps] of [[44100, 320], [48000, 128], [32000, 96], [22050, 64], [24000, 32], [11025, 16], [8000, 8]]) {
    const plain = made("try.mp3", ["-c:a", "libmp3lame", "-ar", `${hz}`, "-b:a", `${kbps}k`]), tag = Buffer.concat([Buffer.from("ID3\x04\0\0\0\0\x10\0", "latin1"), Buffer.alloc(2048, 7)]);
    for (const bytes of [plain, Buffer.concat([tag, plain]), Buffer.concat([Buffer.alloc(700), plain])]) assert.ok(hasMp3Sound(bytes), `${hz} Hz, ${kbps} kbps`);
  }
  assert.ok(hasMp3Sound(made("try.mp3", ["-c:a", "libmp3lame", "-q:a", "2"])), "one whose rate goes up and down");
  for (const bytes of [Buffer.alloc(0), Buffer.from("ID3"), Buffer.from("ID3\x04\0\0\x7f\x7f\x7f\x7f", "latin1"), Buffer.alloc(90_000, 0xff), Buffer.from("not a song ".repeat(900))]) assert.ok(!hasMp3Sound(bytes));
});

test("another kind of sound that's named .mp3 isn't touched", async () => {
  const song = called("Second Wind"), at = join(songs, song.file!);
  for (const [kind, codec] of [["flac", ["-c:a", "flac"]], ["ogg", ["-c:a", "flac"]], ["wav", []], ["aiff", []], ["ipod", ["-c:a", "aac"]], ["adts", ["-c:a", "aac"]], ["asf", ["-c:a", "wmav2"]], ["matroska", ["-c:a", "aac"]], ["mp2", ["-c:a", "mp2"]]] as const) {
    sound("Second Wind.mp3", "Second Wind", [...codec, "-f", kind]);
    const before = readFileSync(at);
    await assert.rejects(music.updateTrack(list, song.id, { genre: kind }), /another kind of sound/, kind);
    assert.deepEqual(readFileSync(at), before, kind);
  }
  assert.deepEqual(halfDone(), []);
});

test("a restart in the middle of moving a retagged song finds it, before the move and after", async () => {
  // the OS started again on what's saved at that moment: what its list says about the song, and whether that MP3 is there
  const startedAgain = async () => {
    const data = mkdtempSync(join(box.dir, "again-"));
    cpSync(DATA, data, { recursive: true });
    const code = `const m = await import(${JSON.stringify(new URL("../server/music.ts", import.meta.url).href)}); const t = m.get(${JSON.stringify(list)}).tracks.find((t) => t.id === ${JSON.stringify(song.id)}); console.log("SONG " + JSON.stringify([t.file, t.moveFrom ?? null])); process.exit(0);`;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, BWOS_DATA: data } });
    const [file, moving] = JSON.parse(/^SONG (.+)$/m.exec(stdout)![1]);
    assert.ok(existsSync(join(songs, file)), `${file} is where the list says`);
    assert.equal(moving, null);
    return file as string;
  };
  const song = called("Third Rail"), was = song.file!, move = tooling.settleRename, found: string[] = [];
  tooling.settleRename = async (from: string, to: string) => {
    if (from !== join(songs, was)) return move(from, to); // (the new tags going in, not the song moving)
    found.push(await startedAgain());
    await move(from, to);
    found.push(await startedAgain());
  };
  try { await music.updateTrack(list, song.id, { title: "Third Rail Home" }); } finally { tooling.settleRename = move; }
  const now = called("Third Rail Home");
  assert.notEqual(now.file, was);
  assert.deepEqual(found, [was, now.file]);
  assert.ok(existsSync(join(songs, now.file!)) && !existsSync(join(songs, was)) && !now.moveFrom);
});
