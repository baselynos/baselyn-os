// Every file the phone's search may find by name: the Library, each project's folder and each Files workspace, walked
// in the background and kept for a minute. What is in it is decided by the phone line's fence (fence.ts), the same
// one that decides whether a file may be opened; a file is offered to a phone through `catalogReference`, which asks
// the fence again.
import { opendir } from "../share-fs.ts";
import { basename, dirname, join, relative, sep } from "node:path";
import { config } from "../config.ts";
import { typeOf } from "../library.ts";
import * as features from "../features.ts";
import { fenceOf, rootOf, type Home } from "./fence.ts";
import type { CatalogSource } from "./files.ts";
import { reading } from "./pages/slow.ts";

type Row = { src: CatalogSource; title: string; at: string };
type Root = { path: string; label: string; area: Home };
const MAX_FILES = 15_000, MAX_DIRS = 600, CACHE_MS = 60_000;

export function fileCatalog() {
  let cache: { key: string; at: number; rows: Row[] } | undefined;
  let loading: Promise<Row[]> | undefined;

  const build = (library: boolean, projects: boolean) => reading(null, undefined, async (work) => {
    const roots: Root[] = config.workspaces.map(({ path, name }) => ({ path, label: name, area: "files" }));
    if (library) roots.unshift({ path: config.library.root, label: "Library", area: "library" });
    if (projects) for (const root of config.projects.roots) {
      const dir = await opendir(root.path).catch(() => null); // (an offline project root leaves the other folders available)
      if (!dir) continue;
      try {
        for (;;) {
          const entry = await dir.read().catch(() => null);
          if (!entry || roots.length >= MAX_DIRS || !(await work.step())) break;
          const path = join(root.path, entry.name);
          if (entry.isDirectory() && rootOf(join(path, "x"), "projects") === path) roots.push({ path, label: entry.name, area: "projects" });
        }
      } finally { await dir.close().catch(() => {}); }
    }

    const rows: Row[] = [];
    let folders = 0;
    for (const root of roots) {
      const fence = await fenceOf(root.path, root.area);
      if (!fence || work.cut || rows.length >= MAX_FILES) continue;
      const queue = [{ at: fence.real, depth: 0 }];
      for (const here of queue) {
        if (++folders > MAX_DIRS || rows.length >= MAX_FILES) break;
        const dir = await opendir(here.at).catch(() => null); // (a workspace can disappear during a walk)
        if (!dir) continue;
        try {
          for (;;) {
            const entry = await dir.read().catch(() => null);
            if (!entry || rows.length >= MAX_FILES || !(await work.step())) break;
            const at = join(here.at, entry.name);
            if (root.area === "library" && !entry.isDirectory() && typeOf(entry.name) === "other") continue;
            const seen = await fence.see(at);
            if (!seen) continue;
            if (seen.dir) { if (here.depth < (root.area === "library" ? 6 : 4) && queue.length < MAX_DIRS) queue.push({ at, depth: here.depth + 1 }); continue; }
            const inside = relative(fence.real, dirname(at)).split(sep).join("/");
            // (the path a reference is made from is under the folder as the config names it)
            rows.push({ title: basename(at), at: new Date(seen.changed).toISOString(),
              src: { path: join(root.path, relative(fence.real, at)), root: root.path, area: root.area, where: inside ? `${root.label} → ${inside}` : root.label } });
          }
        } finally { await dir.close().catch(() => {}); }
      }
    }
    return rows.sort((a, b) => b.at.localeCompare(a.at) || a.src.path.localeCompare(b.src.path));
  });

  return async () => {
    const library = features.on("library"), projects = features.on("projects");
    const key = `${library}/${projects}`;
    if (cache?.key === key && Date.now() - cache.at < CACHE_MS) return cache.rows;
    if (!loading) {
      loading = build(library, projects).then((rows) => {
        cache = { key, at: Date.now(), rows };
        return rows;
      }).catch(() => cache?.key === key ? cache.rows : []).finally(() => { loading = undefined; });
    }
    if (cache?.key === key) return cache.rows;
    await loading;
    return cache?.key === key ? cache.rows : [];
  };
}
