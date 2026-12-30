// A link an agent put in a chat ("?project=&ref=&file=", src/lib/project-shelf.ts) names one file in a project. The phone asks
// for that file by the project's lasting name, and gets it only from inside the project.

import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { blocksOf, phone } from "./phone-pages/demo.ts";

test("a link's file opens by the project's lasting name, and nothing outside the project does", async () => {
  const os = await phone({
    config(cfg, box) { cfg.projects = { roots: [{ path: join(box.dir, "work"), kind: "mine" }] }; },
    seed(box) {
      const dir = join(box.dir, "work", "Harbor");
      mkdirSync(join(dir, "Drafts", "Window Card"), { recursive: true });
      mkdirSync(join(dir, ".keys"));
      writeFileSync(join(dir, "Where we left off.md"), "Now: the window card.\n");
      writeFileSync(join(dir, "Drafts", "Window Card", "Preview.html"), "<p>Harbor</p>");
      writeFileSync(join(dir, ".keys", "notes.txt"), "Hidden");
      writeFileSync(join(box.dir, "work", "outside.txt"), "Outside the project");
      symlinkSync(join(box.dir, "work", "outside.txt"), join(dir, "Drafts", "Escaped.txt"));
    },
  });
  try {
    const list = JSON.stringify(await os.page("projects", { can: ["upload"] }));
    const ref = /(p_[0-9a-f]{16})/.exec(list)?.[1];
    assert.ok(ref, "the project has a lasting name");
    const open = (q: string, name = ref) => os.page("projects", { path: `p/${name}/file`, q });
    const row = blocksOf(await open("Drafts/Window Card/Preview.html"), "row")[0];
    assert.ok(row?.open && "file" in row.open, "the row opens the file");
    assert.match(row.title, /^Preview/);
    const got = await os.open({ ref: row.open.file } as Parameters<typeof os.open>[0]);
    assert.ok(got.ok, "and it can be opened");
    const gone = { kind: "not-found", message: "That file isn't in the project any more." };
    for (const q of ["", "Drafts/Gone.html", "../outside.txt", "Drafts/../../outside.txt", "/etc/hosts", ".keys/notes.txt", "Drafts/Escaped.txt", "Drafts"]) {
      await assert.rejects(open(q), gone, q || "no file");
    }
    // A short name can come to mean another folder, so a link by it opens nothing.
    await assert.rejects(open("Drafts/Window Card/Preview.html", "harbor"), gone);
    await assert.rejects(open("Drafts/Window Card/Preview.html", "p_0123456789abcdef"), { kind: "not-found" });
  } finally {
    await os.stop();
  }
});
