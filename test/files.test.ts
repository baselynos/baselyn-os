import assert from "node:assert/strict";
import { linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { TOKEN, client, configure, sandbox, start, stop } from "./helpers.ts";

const fileRoute = (route: string, path: string) => `/os/api/files/${route}?ws=0&path=${encodeURIComponent(path)}`;

test("Files reads, raw downloads and preview ranges use the file already open during an atomic replacement", async (t) => {
  const box = await sandbox();
  const ws = join(box.dir, "workspace");
  mkdirSync(ws);
  const original = "original file";
  const replacement = "updated! file";
  const paths = ["note.txt", "download.txt", "style.css"];
  writeFileSync(join(ws, "index.html"), '<link rel="stylesheet" href="style.css">');
  for (const path of paths) {
    writeFileSync(join(ws, path), original);
    writeFileSync(join(ws, path + ".next"), replacement);
  }
  configure(box, (c) => { c.workspaces = [{ name: "Workspace", path: ws }]; });

  // Simulate a normal atomic save just before the response consumes the file. All data stays in this fixture.
  const preload = join(box.dir, "replace-before-read.mjs");
  writeFileSync(preload, `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const paths = ${JSON.stringify(paths.map((p) => join(ws, p)))}.map((path) => ({ path, stat: fs.statSync(path, { bigint: true }) }));
    function beforeRead(input) {
      const stat = typeof input === "number" ? fs.fstatSync(input, { bigint: true }) : null;
      const index = paths.findIndex((entry) => entry.path === input || (stat && entry.stat.dev === stat.dev && entry.stat.ino === stat.ino));
      if (index === -1) return;
      const [{ path }] = paths.splice(index, 1);
      fs.renameSync(path + ".next", path);
    }
    const stream = fs.createReadStream, any = await fs.promises.open(${JSON.stringify(preload)}), handles = Object.getPrototypeOf(any), read = handles.read;
    await any.close();
    handles.read = function (...a) { beforeRead(this.fd); return read.apply(this, a); };
    fs.createReadStream = (input, options) => { beforeRead(options?.fd?.fd ?? options?.fd ?? input); return stream(input, options); };
    syncBuiltinESMExports();
  `);
  const srv = await start(box, { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` });
  t.after(() => stop(srv));
  const api = client(box);

  const read = await api.get(fileRoute("read", "note.txt"));
  assert.equal(read.status, 200);
  assert.equal(read.data.content, original);
  const download = await api.get(fileRoute("raw", "download.txt"));
  assert.equal(download.status, 200);
  assert.equal(download.data, original);

  const preview = await api.post("/os/api/preview/html", { ws: 0, path: "index.html" });
  assert.equal(preview.status, 200);
  const url = box.base + preview.data.page.replace("index.html", "style.css");
  const range = await fetch(url, { headers: { range: "bytes=0-7" } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get("content-range"), `bytes 0-7/${original.length}`);
  assert.equal(await range.text(), "original");
  for (const path of paths) assert.equal(readFileSync(join(ws, path), "utf8"), replacement, path);
  assert.equal(await (await fetch(url)).text(), replacement);
});

test("Files and previews refuse service-file hard links and protect the configured unit and its drop-ins", async (t) => {
  const box = await sandbox();
  const home = join(box.dir, "home");
  const unitDir = join(home, ".config/systemd/user");
  mkdirSync(home);
  const locations = [
    join(box.dir, "config.json"), join(box.dir, "env"), join(box.dir, "desktop-keys.json"),
    join(unitDir, "custom-os.service"), join(unitDir, "custom-os.service.d", "override.conf"),
    join(unitDir, "bwos.service"), join(unitDir, "bruce-works-os.service"),
  ];
  configure(box, (c) => {
    c.workspaces = [{ name: "Home", path: home }];
    c.desktopLine = { keysFile: locations[2] };
  });
  for (const [i, path] of locations.entries()) {
    mkdirSync(dirname(path), { recursive: true });
    if (i > 0) writeFileSync(path, "private fixture");
    linkSync(path, join(home, `alias-${i}.json`));
  }
  writeFileSync(join(home, "index.html"), "<p>Preview</p>");
  writeFileSync(join(home, "public.txt"), "ordinary file");
  linkSync(join(home, "public.txt"), join(home, "public-hard-link.txt"));
  symlinkSync("public.txt", join(home, "public-symlink.txt"));
  const srv = await start(box, { HOME: home, BWOS_UNIT: "custom-os" });
  t.after(() => stop(srv));
  const api = client(box);

  // Check both names of a drop-in added after startup.
  const dropIn = join(unitDir, "custom-os.service.d", "late.conf");
  writeFileSync(dropIn, "private fixture");
  linkSync(dropIn, join(home, "late-alias.json"));
  const paths = [
    ...locations.map((_, i) => `alias-${i}.json`), "late-alias.json",
    ...[...locations.slice(3), dropIn].map((path) => path.slice(home.length + 1)),
  ];
  const preview = await api.post("/os/api/preview/html", { ws: 0, path: "index.html" });
  assert.equal(preview.status, 200);
  for (const path of paths) {
    assert.equal((await api.get(fileRoute("read", path))).status, 403, path);
    assert.equal((await api.get(fileRoute("raw", path))).status, 403, path);
    if (!path.includes("/")) {
      const asset = await fetch(box.base + preview.data.page.replace("index.html", path));
      assert.equal(asset.status, 404, path);
      await asset.text();
    }
  }
  for (const path of ["public-hard-link.txt", "public-symlink.txt"]) {
    const result = await api.get(fileRoute("read", path));
    assert.equal(result.status, 200);
    assert.equal(result.data.content, "ordinary file");
  }
  const info = await fetch(box.base + "/os/api/preview/info?ws=0&path=alias-0.json", { headers: { cookie: `bwos=${TOKEN}` } });
  assert.equal(info.status, 403);
});

test("a workspace over the OS's data folder can't read the key stores: connected-projects.json, project-collab.json, project-gives.json, their temp files, or a hard link to them", async (t) => {
  const box = await sandbox();
  const data = join(box.dir, "data"), other = join(box.dir, "other");
  mkdirSync(data, { recursive: true });
  mkdirSync(other);
  const stores = ["connected-projects.json", "connected-projects.json.0123abcd.tmp", "project-collab.json", "project-collab.json.89ef.tmp", "project-gives.json", "project-gives.json.4567.tmp"];
  for (const name of stores) writeFileSync(join(data, name), JSON.stringify({ connections: [{ key: "bwp_" + "0".repeat(32) }] }));
  writeFileSync(join(data, "notes.txt"), "an ordinary file in the data folder");
  writeFileSync(join(data, "connected-projects.json.bak"), "a name that is not the store");
  configure(box, (c) => { c.workspaces = [{ name: "Data", path: data }, { name: "Other", path: other }]; });
  const srv = await start(box);
  t.after(() => stop(srv));
  // (a hard link to the store, made after the start, in another workspace)
  linkSync(join(data, "connected-projects.json"), join(other, "alias.json"));
  const api = client(box);
  for (const name of stores) {
    assert.equal((await api.get(fileRoute("read", name))).status, 403, name);
    assert.equal((await api.get(fileRoute("raw", name))).status, 403, name);
  }
  const alias = await api.get(`/os/api/files/read?ws=1&path=alias.json`);
  assert.equal(alias.status, 403);
  for (const name of ["notes.txt", "connected-projects.json.bak"]) assert.equal((await api.get(fileRoute("read", name))).status, 200, name);
});
