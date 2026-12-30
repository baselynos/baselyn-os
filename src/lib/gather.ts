// A piece's files, fetched before the browser is asked to run it (the build calls this ahead of every import() of a
// piece: scripts/build-pieces.ts steadyLoads). They're fetched as plain files first, and only once they're all here is
// the piece imported, out of the browser's own cache. A browser asked for a module it can't get remembers that until the
// page is reloaded (every Chrome to 151; and for a <link rel=preload> or modulepreload, 160 too: 2026-12-26), so one
// dropped connection while the rest came quietly would have shut every screen it touched, and Try again could never have
// worked. A plain fetch leaves nothing behind. Nor does a stylesheet that failed: it's taken out and asked for afresh.
type Early = Record<string, Promise<Response> | undefined>;
const had = new Map<string, Promise<void>>();

// What comes quietly, ahead of anybody asking, keeps to SPARE files at a time and says it can wait: a browser asks one
// address for six things at once at most, and a screen of eight files made a press wait behind them all (2026-12-26, a
// chat on a slow line). When somebody does want one that's on its way like that, the rest of it comes at full speed.
const SPARE = 2;
let sparing = false;
const waiting = new Set<() => void>();
/** Whatever `load` starts fetching can wait for everything else. */
export function spare<T>(load: () => T): T { const was = sparing; sparing = true; try { return load(); } finally { sparing = was; } }
/** Somebody is waiting now, for something that may be coming quietly. */
export const hurry = () => { if (!sparing) for (const go of waiting) go(); };

async function program(file: string, href: string, priority: RequestPriority) {
  const early = (window as { bwosEarly?: Early }).bwosEarly ?? {}, first = early[file]; // the first screen's, asked for by the page itself (firstScreen)
  delete early[file];
  const r = await (first ?? fetch(href, { priority }));
  if (!r.ok) throw new Error(`${file} didn't load`);
  await r.arrayBuffer(); // (all of it here, and so in the cache)
}
const styles = (file: string, href: string, priority: RequestPriority) => new Promise<void>((ok, no) => {
  if ([...document.styleSheets].some((s) => s.href === href)) return ok(); // it came with the page
  const link = document.createElement("link");
  link.rel = "stylesheet"; link.crossOrigin = ""; link.fetchPriority = priority; link.href = href;
  link.onload = () => ok();
  link.onerror = () => { link.remove(); no(new Error(`${file} didn't load`)); };
  document.head.append(link);
});
function one(file: string, priority: RequestPriority = "auto"): Promise<void> {
  const href = new URL("/" + file, location.href).href, going = had.get(href);
  if (going) return going;
  const came = [...document.querySelectorAll<HTMLElement>("script[src], link[rel=modulepreload]")].some((el) => ((el as HTMLScriptElement).src || (el as HTMLLinkElement).href) === href); // the shell's own
  const got = came ? Promise.resolve() : (file.endsWith(".css") ? styles : program)(file, href, priority);
  had.set(href, got);
  got.catch(() => { had.delete(href); });
  return got;
}
async function few(files: readonly string[]) {
  const todo = [...files], got: Promise<void>[] = [];
  const lane = async () => { for (let f = todo.shift(); f; f = todo.shift()) { const it = one(f, "low"); got.push(it); await it; } };
  const all = () => { while (todo.length) got.push(one(todo.shift()!)); };
  waiting.add(all);
  try { await Promise.all(Array.from({ length: SPARE }, lane)); await Promise.all(got); } finally { waiting.delete(all); }
}
/** All of these files here, or an error that leaves nothing behind. (A worker has no page: it imports as it always did.) */
export const gather = (files: readonly string[] = []): Promise<unknown> => (typeof document === "undefined" ? Promise.resolve() : sparing ? few(files) : Promise.all(files.map((f) => one(f))));
