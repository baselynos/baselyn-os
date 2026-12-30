// The phone's list of talks (server/app-line/talks.ts): a title Hermes made from one of the OS's blocks (its first
// message opened with the project brief, "where we left off" or the chat note) never shows; the next real title does,
// or none. Before 2026-12-04 the titles read straight from Hermes' database replaced the filtered ones. In-process, on a
// throwaway config and data folder.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "bwos-talk-titles-"));
mkdirSync(join(dir, "hermes"));
writeFileSync(join(dir, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4198, library: { root: join(dir, "lib") }, hermes: { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] } }));
process.env.BWOS_CONFIG = join(dir, "config.json");
process.env.BWOS_DATA = join(dir, "data");
process.env.BWOS_HERMES_HOME = join(dir, "hermes");
const { chainTitle } = await import("../server/app-line/talks.ts");
after(() => rmSync(dir, { recursive: true, force: true }));

test("a title made from one of the OS's blocks never shows on the phone", () => {
  for (const block of ["[Where we left off — from Kira OS] Below is this project's", "[Project brief — from Kira OS] This chat", "About this chat — from Kira OS"]) {
    assert.equal(chainTitle({ title: block }, [{ title: block }]), "", block);
    assert.equal(chainTitle({ title: block, display_name: "Shed door" }, [{ title: block }]), "Shed door", "the next real one");
    assert.equal(chainTitle({ title: block }, [{ title: "Shed door, later" }]), "Shed door, later");
  }
  assert.equal(chainTitle({ title: "Where we left off with the shed" }, []), "Where we left off with the shed", "an ordinary title stays");
});
