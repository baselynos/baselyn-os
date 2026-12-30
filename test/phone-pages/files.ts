// Made-up workspaces for the Files phone page: a small shop's folder with notes, a PDF, pictures and a long folder,
// next to everything the page must never list (dot names, a key, a login file, a database, a notes vault, a link that
// leads outside). A second workspace is "away" (its folder is not there). Nothing here is real.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Demo } from "./demo.ts";

export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
const put = (root: string, path: string, words: string | Buffer = "sample\n") => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), words); };
// the smallest PDF and PNG that say what they are
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** `spaces`: 2 = the shop's workspace and one that is away; 1 = only the shop's; 0 = none set up. `nas`: this OS also has a NAS share. */
export const demoWith = (spaces = 2, nas = false): Demo => ({
  config(cfg, box) {
    if (nas) cfg.nas = { root: join(box.dir, "share") }; // a NAS share: the OS's own Files shows it, the phone does not yet
    cfg.workspaces = [...(spaces >= 1 ? [{ name: "Workshop", path: join(box.dir, "workshop") }] : []), ...(spaces >= 2 ? [{ name: "Away drive", path: join(box.dir, "not-here") }] : [])];
  },
  seed(box) {
    const root = join(box.dir, "workshop"), outside = join(box.dir, "outside");
    mkdirSync(join(box.dir, "hermes"), { recursive: true });
    if (nas) put(join(box.dir, "share"), "Family/Recipes.md", "on the share\n");
    if (spaces < 1) return;
    put(root, "Read me first.md", "# Read me first\n\nThe shop's files.\n");
    put(root, "Price list.csv", "item,price\nHoney loaf,8\n");
    put(root, "Harbor Street Bakery/Docs/Site walk notes.md", `# Site walk\n\nThe door code is password: ${FAKE_KEY}\n`);
    put(root, "Harbor Street Bakery/Docs/Menu draft v2.pdf", PDF);
    put(root, "Harbor Street Bakery/Photos/Plate one, honey loaf.png", PNG);
    put(root, "Harbor Street Bakery/Photos/Oven wall.png", PNG);
    put(root, "Harbor Street Bakery/Empty folder/.keep", "");
    put(root, "Lantern/Flyer notes.txt", "Half sheet, two sides.\n");
    put(root, "Lantern/Deep/Deeper/Deepest/Buried flyer note.md", "found me\n");
    for (let i = 1; i <= 70; i++) put(root, `Millbrook/Invoices/Invoice ${String(i).padStart(3, "0")}.txt`, `Invoice ${i}\n`);
    for (let i = 1; i <= 3; i++) put(root, `Millbrook/Invoices/Year ${2023 + i}/Summary.md`, "summary\n");
    // never listed, never opened
    put(root, ".env", `OPENAI_API_KEY=${FAKE_KEY}\n`);
    put(root, ".secret-plans/plan.md", "hidden\n");
    put(root, "Lantern/id_rsa", "-----BEGIN OPENSSH PRIVATE KEY-----\n");
    put(root, "Lantern/server.pem", "-----BEGIN CERTIFICATE-----\n");
    put(root, "Lantern/credentials.json", `{"token":"${FAKE_KEY}"}\n`);
    put(root, "Lantern/orders.sqlite", "SQLite format 3\0");
    put(root, "Lantern/node_modules/pkg/index.js", "x\n");
    put(root, "Notebook/.obsidian/app.json", "{}\n");
    put(root, "Notebook/Private journal.md", "a notes vault: kept on the OS\n");
    put(outside, "Outside secret.txt", "this is outside the workspace\n");
    put(outside, "More/Also outside.txt", "outside\n");
    symlinkSync(join(outside, "Outside secret.txt"), join(root, "Lantern", "Link to outside.txt"));
    symlinkSync(join(outside, "More"), join(root, "Lantern", "Linked folder"));
    symlinkSync(join(root, "Read me first.md"), join(root, "Lantern", "Link to read me.md"));
  },
  env: (box) => ({ BWOS_HERMES_HOME: join(box.dir, "hermes"), HOME: join(box.dir, "hermes"), TZ: "UTC", OPENROUTER_API_KEY: "", BWOS_SPEND_PY: "false" }),
});
export const demo = demoWith();
