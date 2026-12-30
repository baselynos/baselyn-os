// The phone line's fence (server/app-line/fence.ts) and the file store that reads through it (files.ts): what is
// never listed and never opened, and that a file is read from the very descriptor that was checked. Made-up files in
// a throwaway workspace; the OS's modules are loaded into this process, no OS is started.
import assert from "node:assert/strict";
import { appendFileSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox(), dir = box.dir, shop = join(dir, "shop"), clients = join(dir, "clients");
const put = (path: string, words: string | Buffer = "sample\n") => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, words); return path; };
configure(box, (cfg) => {
  cfg.instance = { product: "Sample OS", owner: "Alex" };
  cfg.features = { appLine: true };
  cfg.workspaces = [{ name: "Shop", path: shop }, { name: "Inside a vault", path: join(dir, "notes", "inside") }, { name: "Through a link", path: join(dir, "shop-link") }];
  cfg.projects = { roots: [{ path: clients, kind: "client", exclude: ["Old ventures"] }] };
  // Finance keeps its documents inside the workspace, and so does a scheduled job's digest
  cfg.finance = { ...cfg.finance, invoiceDir: join(shop, "Money", "Invoices"), quoteDir: join(shop, "Money", "Quotes"), invoiceScanDirs: [join(shop, "Old invoices")] };
});
useSandbox(box);
// this OS's own config, data and Hermes home all sit inside the workspace: the worst case for the fence
renameSync(join(dir, "config.json"), put(join(shop, "Service", "placeholder")).replace("placeholder", "config.json"));
Object.assign(process.env, { BWOS_CONFIG: join(shop, "Service", "config.json"), BWOS_DATA: join(shop, "Service", "data"), BWOS_HERMES_HOME: join(shop, "Agent home") });
after(() => rmSync(dir, { recursive: true, force: true }));

const LONG = Buffer.alloc(5000, "abcdefghij");
put(join(shop, "Read me.md"), "# Read me\n");
put(join(shop, "Orders", "Friday.md"), "Friday's orders\n");
put(join(shop, "Orders", "Long list.txt"), LONG);
put(join(shop, "Orders", "Other.md"), "another file\n");
// what is never shown, each beside something that is
put(join(shop, ".env"), "KEY=made-up\n");
put(join(shop, ".hidden", "plan.md"));
put(join(shop, "Keys", "server.pem"), "-----BEGIN CERTIFICATE-----\n");
put(join(shop, "Keys", "credentials.json"), "{}\n");
put(join(shop, "Keys", "auth.json"), "{}\n");
put(join(shop, "Keys", "token.json"), "{}\n");
put(join(shop, "Keys", "orders.sqlite"), "SQLite format 3\0");
put(join(shop, "Keys", "Plain.md"));
put(join(shop, "Service", "env"), "BWOS_TOKEN=made-up\n");
put(join(shop, "Service", "data", "jot.sqlite"), "x");
put(join(shop, "Service", "data", "notes.md"), "the OS's own data\n");
put(join(shop, "Service", "Beside.md"));
put(join(shop, "Notebook", ".obsidian", "app.json"), "{}\n");
put(join(shop, "Notebook", "Journal.md"), "a notes vault\n");
put(join(shop, "Notebook", "Deeper", "Entry.md"), "inside the vault\n");
put(join(shop, "Money", "Invoices", "2026", "INV-2026-001.pdf"), "%PDF-1.4\n");
put(join(shop, "Money", "Quotes", "Q-2026-001.pdf"), "%PDF-1.4\n");
put(join(shop, "Money", "Plan.md"));
put(join(shop, "Old invoices", "INV-2025-009.pdf"), "%PDF-1.4\n");
put(join(shop, "Agent home", "cron", "output", "job1", "2026-11-27_05-30-00.md"), "# Run\nwhat the agent answered\n");
put(join(shop, "Agent home", "cron", "jobs.json"), "{}\n");
put(join(shop, "Agent home", "profiles", "tomas", "cron", "output", "job2", "run.md"), "# Run\n");
put(join(shop, "Agent home", "Notes for Alex.md"));
put(join(dir, "outside", "Outside.md"), "outside the workspace\n");
put(join(dir, "outside", "More", "Also outside.md"));
symlinkSync(join(dir, "outside", "More"), join(shop, "Alias folder"));
symlinkSync(join(shop, ".env"), join(shop, "Visible alias.txt"));
symlinkSync(join(shop, "Read me.md"), join(shop, "Alias of read me.md"));
symlinkSync(join(dir, "outside", "Outside.md"), join(shop, "Alias out.md"));
linkSync(join(dir, "outside", "Outside.md"), join(shop, "Second name.md"));
put(join(dir, "notes", ".obsidian", "app.json"), "{}\n");
put(join(dir, "notes", "inside", "Looks plain.md"));
symlinkSync(shop, join(dir, "shop-link"));
put(join(clients, "Harbor Street Bakery", "Docs", "Menu.md"), "# Menu\n");
put(join(clients, "Old ventures", "Docs", "Old.md"));
put(join(clients, ".archive", "Docs", "Gone.md"));
put(join(box.library, "Plate.md"), "in the Library\n");

const features = await import("../server/features.ts");
const { fenceOf, rootOf } = await import("../server/app-line/fence.ts");
const { makeFiles } = await import("../server/app-line/files.ts");
let officeOn = true;
const files = makeFiles(() => { throw new Error("no talk attachments here"); }, (area) => area !== "office" || officeOn);
const rejects = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)), say?.source);

/** What a listing of one folder shows: the names the fence lets through. */
async function listed(root: string, ...parts: string[]) {
  const fence = await fenceOf(root, "files"), at = fence && await fence.folder(parts);
  if (!fence || !at) return null;
  const shown: string[] = [];
  for (const name of readdirSync(at).sort()) if (await fence.see(join(at, name))) shown.push(name);
  return shown;
}
const offer = (path: string, area: "files" | "projects" | "library" = "files", via?: string, device = "phone-1") =>
  files.catalogReference({ path, root: rootOf(path, area) ?? shop, area, where: "Shop", ...(via ? { via } : {}) }, device);
const transferOf = (opened: Awaited<ReturnType<typeof files.open>>) => (opened.view as { transfer: string }).transfer;
async function pull(transfer: string, size = 1000, device = "phone-1") {
  const parts: Buffer[] = [];
  for (let seq = 0; ; seq++) { const part = await files.chunk(device, transfer, seq, size); parts.push(part.bytes); if (part.last) return Buffer.concat(parts); }
}

test("an ordinary file is listed, offered, opened and pulled whole, from the descriptor that was checked", async () => {
  assert.deepEqual(await listed(shop, "Orders"), ["Friday.md", "Long list.txt", "Other.md"]);
  const note = (await offer(join(shop, "Orders", "Friday.md")))!;
  assert.deepEqual([note.name, note.fileName, note.kind, note.size], ["Friday", "Friday.md", "note", 16]);
  assert.deepEqual((await files.open(note.ref, "phone-1")).view, { as: "markdown", text: "Friday's orders\n" });
  const long = (await offer(join(shop, "Orders", "Long list.txt")))!;
  // (a text file this small is sent inline; pulled in parts it is the same bytes)
  writeFileSync(join(shop, "Orders", "Long list.bin"), LONG);
  const opened = await files.open((await offer(join(shop, "Orders", "Long list.bin")))!.ref, "phone-1");
  assert.equal(opened.view.as, "download");
  assert.ok((await pull(transferOf(opened))).equals(LONG));
  assert.equal((await files.open(long.ref, "phone-1")).view.as, "markdown");
  await rejects(files.open(note.ref, "phone-2"), "not-found");
  await rejects(files.chunk("phone-2", transferOf(opened), 0), "not-found");
});

// every refusal, each for the listing and for the download
const REFUSED: [why: string, folder: string[], hidden: string[], shown: string[]][] = [
  ["a dot name, a link (to a dot file, to a file inside, to a file outside, to a folder outside) and a second name of a file elsewhere", [],
    [".env", ".hidden", "Visible alias.txt", "Alias of read me.md", "Alias out.md", "Alias folder", "Second name.md", "Notebook"], ["Read me.md", "Orders", "Keys", "Money", "Service", "Agent home"]],
  ["key, sign-in, token and database files", ["Keys"], ["server.pem", "credentials.json", "auth.json", "token.json", "orders.sqlite"], ["Plain.md"]],
  ["the OS's own settings and data", ["Service"], ["config.json", "env", "data"], ["Beside.md"]],
  ["Finance's invoices and quotes, wherever they are kept", ["Money"], ["Invoices", "Quotes"], ["Plan.md"]],
  ["schedule run files: a Hermes home's cron folders", ["Agent home"], ["cron"], ["Notes for Alex.md", "profiles"]],
  ["another agent's cron folder", ["Agent home", "profiles", "tomas"], ["cron"], []],
];
for (const [why, folder, hidden, shown] of REFUSED) test(`never listed and never opened: ${why}`, async () => {
  const names = (await listed(shop, ...folder))!;
  for (const name of hidden) assert.ok(!names.includes(name), `${name} is listed`);
  for (const name of shown) assert.ok(names.includes(name), `${name} is missing`);
  for (const name of hidden) assert.equal(await offer(join(shop, ...folder, name)), null, `${name} is offered`);
});

test("never listed and never opened: what lies inside a refused folder, however it is asked for", async () => {
  for (const parts of [[".hidden"], ["Notebook"], ["Notebook", "Deeper"], ["Money", "Invoices"], ["Money", "Invoices", "2026"], ["Old invoices"], ["Service", "data"], ["Agent home", "cron"],
    ["Agent home", "cron", "output", "job1"], ["Agent home", "profiles", "tomas", "cron", "output"], ["Alias folder"], ["Orders", ".."], ["..", "outside"]])
    assert.equal(await listed(shop, ...parts), null, parts.join("/"));
  for (const path of [join(shop, ".hidden", "plan.md"), join(shop, "Notebook", "Journal.md"), join(shop, "Notebook", "Deeper", "Entry.md"), join(shop, "Money", "Invoices", "2026", "INV-2026-001.pdf"),
    join(shop, "Money", "Quotes", "Q-2026-001.pdf"), join(shop, "Old invoices", "INV-2025-009.pdf"), join(shop, "Service", "data", "notes.md"), join(shop, "Agent home", "cron", "jobs.json"),
    join(shop, "Agent home", "cron", "output", "job1", "2026-11-27_05-30-00.md"), join(shop, "Agent home", "profiles", "tomas", "cron", "output", "job2", "run.md"),
    join(shop, "Alias folder", "Also outside.md"), join(shop, "Orders", "..", "..", "outside", "Outside.md"), join(dir, "outside", "Outside.md")])
    assert.equal(await offer(path), null, path);
});

test("never listed and never opened: a workspace inside a vault, one named through a link's far side, and a folder the OS does not list for that area", async () => {
  assert.equal(await fenceOf(join(dir, "notes", "inside"), "files"), null, "a marker above the workspace makes all of it a vault");
  assert.equal(await offer(join(dir, "notes", "inside", "Looks plain.md")), null);
  assert.equal(await fenceOf(join(dir, "outside"), "files"), null, "not a workspace");
  assert.equal(await fenceOf(shop, "library"), null, "a workspace is not the Library");
  assert.equal(await fenceOf(clients, "projects"), null, "the folder projects sit in is not a project");
  assert.equal(await fenceOf(join(clients, "Old ventures"), "projects"), null, "a folder the config leaves out");
  assert.equal(await fenceOf(join(clients, ".archive"), "projects"), null);
  assert.equal(await offer(join(clients, "Old ventures", "Docs", "Old.md"), "projects"), null);
  assert.equal((await offer(join(clients, "Harbor Street Bakery", "Docs", "Menu.md"), "projects"))!.name, "Menu");
  assert.equal(await files.catalogReference({ path: join(box.library, "Plate.md"), root: shop, area: "files", where: "Shop" }, "phone-1"), null, "a file from another folder than its root");
  // a workspace the config names through a link is read where it really is, and still shows no link inside it
  assert.deepEqual((await listed(join(dir, "shop-link"), "Orders")), ["Friday.md", "Long list.bin", "Long list.txt", "Other.md"]);
  assert.ok(!(await listed(join(dir, "shop-link")))!.includes("Alias of read me.md"));
});

test("after a file was offered: swapped for a link, for a second name, for another file, or put in a vault, it no longer opens", async () => {
  const path = join(shop, "Orders", "Swap me.md"), kept = path + ".kept";
  put(path, "the real one\n");
  const ref = (await offer(path))!.ref;
  assert.equal((await files.open(ref, "phone-1")).view.as, "markdown");
  const swapped = async (how: string, swap: () => void, undo: () => void) => {
    renameSync(path, kept);
    swap();
    try { await rejects(files.open(ref, "phone-1"), "not-found"); assert.equal(await offer(path), null, how); }
    finally { undo(); renameSync(kept, path); }
    assert.equal((await files.open(ref, "phone-1")).view.as, "markdown", `back as it was after: ${how}`);
  };
  await swapped("a link to a file outside", () => symlinkSync(join(dir, "outside", "Outside.md"), path), () => unlinkSync(path));
  await swapped("a link to the OS's own config", () => symlinkSync(join(shop, "Service", "config.json"), path), () => unlinkSync(path));
  await swapped("a link to a file inside the workspace", () => symlinkSync(join(shop, "Read me.md"), path), () => unlinkSync(path));
  await swapped("a second name of a file outside", () => linkSync(join(dir, "outside", "Outside.md"), path), () => unlinkSync(path));
  await swapped("a second name of the OS's own config", () => linkSync(join(shop, "Service", "config.json"), path), () => unlinkSync(path));
  // another plain file under the same name is not the file that was offered: the page is read again for it
  renameSync(path, kept);
  put(path, "another file\n");
  await rejects(files.open(ref, "phone-1"), "not-found", /changed since you opened/);
  const again = (await offer(path))!;
  assert.notEqual(again.ref, ref, "the replacement gets its own reference");
  await rejects(files.open(ref, "phone-1"), "not-found");
  assert.deepEqual((await files.open(again.ref, "phone-1")).view, { as: "markdown", text: "another file\n" });
  // its folder becomes a vault
  put(join(shop, "Orders", ".obsidian", "app.json"), "{}\n");
  try { await rejects(files.open(again.ref, "phone-1"), "not-found"); assert.equal(await listed(shop, "Orders"), null); }
  finally { rmSync(join(shop, "Orders", ".obsidian"), { recursive: true }); }
  // a folder on the way is swapped for a link
  renameSync(join(shop, "Orders"), join(shop, "Orders kept"));
  symlinkSync(join(shop, "Orders kept"), join(shop, "Orders"));
  try { await rejects(files.open(again.ref, "phone-1"), "not-found"); }
  finally { unlinkSync(join(shop, "Orders")); renameSync(join(shop, "Orders kept"), join(shop, "Orders")); }
  assert.equal((await files.open(again.ref, "phone-1")).view.as, "markdown");
});

test("between two pulls: a file that was replaced, written to, or swapped for a link ends the transfer", async () => {
  const path = join(shop, "Orders", "Being sent.bin");
  const begin = async () => { put(path, LONG); return transferOf(await files.open((await offer(path))!.ref, "phone-1")); };
  const ends = async (transfer: string) => {
    await rejects(files.chunk("phone-1", transfer, 1, 1000), "not-found");
    await rejects(files.chunk("phone-1", transfer, 0, 1000), "not-found", /Open this file again/); // it is gone for good, not only for that part
  };
  let transfer = await begin();
  assert.equal((await files.chunk("phone-1", transfer, 0, 1000)).bytes.length, 1000);
  // replaced by another file of the same size under the same name
  renameSync(path, path + ".old");
  writeFileSync(path, Buffer.alloc(5000, "PRIVATE!!!"));
  await ends(transfer);
  unlinkSync(path + ".old");
  // written to in place (the same file, no longer the same bytes)
  transfer = await begin();
  assert.equal((await files.chunk("phone-1", transfer, 0, 1000)).bytes.length, 1000);
  appendFileSync(path, "more");
  await ends(transfer);
  // swapped for a link to a file of the same size
  transfer = await begin();
  await files.chunk("phone-1", transfer, 0, 1000);
  unlinkSync(path);
  symlinkSync(put(join(dir, "outside", "Same size.bin"), Buffer.alloc(5000, "x")), path);
  await rejects(files.chunk("phone-1", transfer, 1, 1000), "not-found");
  unlinkSync(path);
  // a transfer nobody touched reads to its end
  transfer = await begin();
  assert.ok((await pull(transfer)).equals(LONG));
});

test("a switch turned off after a file was offered closes the reference and the transfer: Files, the folder's own area, the area that offered it", async () => {
  const path = put(join(shop, "Orders", "Switches.bin"), LONG);
  // Office offered a workspace file: the reference remembers both areas
  const viaOffice = (await offer(path, "files", "office"))!, plain = (await offer(path))!;
  assert.notEqual(viaOffice.ref, plain.ref, "the same file offered by two areas is two references");
  const sending = transferOf(await files.open(viaOffice.ref, "phone-1")), plainSending = transferOf(await files.open(plain.ref, "phone-1"));
  await files.chunk("phone-1", sending, 0, 1000);
  officeOn = false;
  try {
    await rejects(files.open(viaOffice.ref, "phone-1"), "off");
    await rejects(files.chunk("phone-1", sending, 1, 1000), "off");
    assert.equal(await offer(path, "files", "office"), null, "and it is not offered again");
    assert.equal((await files.chunk("phone-1", plainSending, 0, 1000)).bytes.length, 1000, "the one Files itself offered stays open");
  } finally { officeOn = true; }
  assert.equal((await files.chunk("phone-1", sending, 1, 1000)).bytes.length, 1000);
  for (const area of ["files"] as const) {
    features.set({ [area]: false });
    try {
      await rejects(files.open(plain.ref, "phone-1"), "off");
      await rejects(files.chunk("phone-1", plainSending, 1, 1000), "off");
      await rejects(files.chunk("phone-1", sending, 2, 1000), "off");
    } finally { features.set({ [area]: true }); }
  }
  const menu = (await offer(join(clients, "Harbor Street Bakery", "Docs", "Menu.md"), "projects"))!;
  features.set({ projects: false });
  try { await rejects(files.open(menu.ref, "phone-1"), "off"); assert.equal(await offer(join(clients, "Harbor Street Bakery", "Docs", "Menu.md"), "projects"), null); }
  finally { features.set({ projects: true }); }
  assert.equal((await files.open(menu.ref, "phone-1")).view.as, "markdown");
});

test("one phone holds only so many transfers and references: its oldest make room, another phone's are untouched", async () => {
  const { DEVICE } = await import("../server/app-line/limits.ts");
  const path = put(join(shop, "Orders", "Many.bin"), LONG);
  const other = transferOf(await files.open((await offer(path, "files", undefined, "phone-2"))!.ref, "phone-2"));
  const ref = (await offer(path))!.ref, first = transferOf(await files.open(ref, "phone-1"));
  for (let i = 0; i < DEVICE.transfers; i++) await files.open(ref, "phone-1");
  await rejects(files.chunk("phone-1", first, 0, 1000), "not-found");
  assert.equal((await files.chunk("phone-2", other, 0, 1000)).bytes.length, 1000);
});

test("an in-memory note transfer keeps the switches of the area that offered it", async () => {
  const path = put(join(shop, "Orders", "Long note.txt"), Buffer.alloc(310_000, "n"));
  const ref = (await files.catalogReference({ path, root: shop, area: "files", via: "office", where: "Shop" }, "phone-1"))!;
  const transfer = transferOf(await files.open(ref.ref, "phone-1"));
  assert.equal((await files.chunk("phone-1", transfer, 0, 1000)).bytes.length, 1000);
  officeOn = false;
  try { await rejects(files.chunk("phone-1", transfer, 1, 1000), "off"); }
  finally { officeOn = true; }
});
