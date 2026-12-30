// The Library on the phone: every picture, video, audio file and document in one place, newest first. Read-only.
//   ""                everything, with the folders       <kind>   one kind: image, video, audio or doc
//   <kind>/<folder>   one folder ("all" = every kind in it); the folder is one the Library's own tree lists
// A tap opens the file in the app's viewer. Watched folders (another program's own, read in place) are not shown:
// the phone line has no folder to offer them from.
import { existsSync } from "node:fs";
import { config } from "../../config.ts";
import type * as library from "../../library.ts";
import { count, cut, definePage, doc, fail, finder, lookup, pathTo, row, say, section, size, slice, text, to, type FileRef, type PageBlock, type PageCtx } from "./kit.ts";
import { plainName } from "../phone-words.ts";
import { everything, lastSeen, newThisWeek, TAGS, type Folder } from "./media.ts";
import { LOADING, pacer } from "./slow.ts";

const KINDS = [["all", "All"], ["image", "Pictures"], ["video", "Video"], ["audio", "Audio"], ["doc", "Documents"]] as const;
type Kind = typeof KINDS[number][0];
const isKind = (word: string): word is Kind => KINDS.some(([id]) => id === word);
const MOST = 1500;

/** Where a file sits, in words: "Library · Inbox · Studio", "Harbor Street Bakery · Images". */
function whereOf(asset: library.Asset, known: Map<string, Folder>) {
  const at = asset.path.lastIndexOf("/"), folder = at < 0 ? "" : asset.path.slice(0, at);
  for (let path = folder; ; path = path.slice(0, Math.max(0, path.lastIndexOf("/")))) {
    const found = known.get(path);
    if (found) return [found.where, ...folder.slice(path.length).split("/").filter(Boolean)].join(" · ");
    if (!path) return "Library";
  }
}
const matches = (asset: library.Asset, where: string, has: ReturnType<typeof finder>) => has(plainName(asset.name), where, (asset.meta?.tags ?? []).join(" "), asset.meta?.prompt);

type Shown = { asset: library.Asset; where: string; ref: FileRef; little: FileRef | null };
const fileRow = ({ asset, where, ref, little }: Shown): PageBlock => row(cut(plainName(asset.name), 90), {
  lead: little ? { picture: little } : { tag: TAGS[ref.kind] }, sub: `${where} · ${size(asset.size)}`, value: say.dayOfInstant(asset.mtime), open: to.file(ref),
});

async function list(kind: Kind, folderPath: string, ctx: PageCtx) {
  // the Library as last walked, in the background (media.ts): its files without what a phone is never shown, and
  // the folders its own screen lists. Nothing is captured or made for a phone to look.
  const known = await everything();
  if (!known) return doc("Library", [], { empty: LOADING, every: 5 });
  const folder = lookup(known.folders.get(folderPath), "That folder is no longer in your Library.");
  const breathe = pacer(), inFolder: library.Asset[] = [];
  for (const asset of known.files) {
    if (inFolder.length >= MOST) break;
    await breathe();
    if (!folderPath || asset.path.startsWith(folderPath + "/")) inFolder.push(asset);
  }
  const total = folderPath ? known.holds.get(folderPath) ?? 0 : known.files.length;
  const holds = (inside: Folder) => known.holds.get(inside.path) ?? 0;
  const has = finder(ctx.q), every = inFolder.map((asset) => ({ asset, where: whereOf(asset, known.folders) })).filter(({ asset, where }) => matches(asset, where, has));
  const ofKind = every.filter(({ asset }) => kind === "all" || asset.type === kind);
  const { rows, next } = slice(ofKind, ctx.cursor);
  // a file that may not be opened from a phone (a key, a file outside its folder) is left out, name and all
  const shown = (await Promise.all(rows.map(async ({ asset, where }): Promise<Shown | null> => {
    const ref = await ctx.ref.file(asset.abs, asset.path.startsWith("~") ? "projects" : "library", where);
    return ref && { asset, where, ref, little: ctx.ref.small(ref) };
  }))).filter((item) => item !== null);

  const first = !ctx.cursor, grid = shown.filter((item) => kind === "image" && item.ref.kind === "picture" && item.ref.mime !== "image/svg+xml"), lines = shown.filter((item) => !grid.includes(item));
  const label = KINDS.find(([id]) => id === kind)![1];
  const blocks: (PageBlock | null)[] = [
    first && !existsSync(config.library.root) ? text("Your Library's folder cannot be reached right now.", "quiet") : null,
    first && !ctx.on("files") ? text("Files is turned off on your OS, so nothing here can be opened from the phone.", "quiet") : null,
    ...(first && !ctx.q && kind === "all" && folder.inside.length ? [section("Folders", folder.inside.length),
      ...folder.inside.map((inside) => row(cut(inside.name, 60), { value: count(holds(inside), "file"), ...(holds(inside) ? {} : { tone: "quiet" as const }), open: to.path(pathTo("all", inside.path)) }))] : []),
    first && shown.length ? section(ctx.q ? "Found" : kind === "all" ? "Newest First" : label, ofKind.length) : null,
    grid.length ? { kind: "pictures", items: grid.map(({ ref, little }) => ({ file: ref, ...(little ? { thumb: little } : {}) })) } : null,
    ...lines.map(fileRow),
    !next && total > MOST ? text(`These are the newest ${MOST.toLocaleString("en-US")}. The rest are on your OS.`, "quiet") : null,
    !next && known.cut && total <= MOST ? text("Your Library holds more than the phone reads at once. The rest is on your OS.", "quiet") : null,
  ];
  const fresh = newThisWeek(every.map(({ asset }) => asset));
  return doc(folderPath ? cut(folder.name, 60) : "Library", blocks, {
    sub: [folderPath ? folder.where : "", count(every.length, "file"), fresh && !ctx.q ? `${fresh} new this week` : ""].filter(Boolean).join(" · "),
    tabs: KINDS.map(([id, name]) => ({ label: name, path: folderPath ? pathTo(id, folderPath) : id === "all" ? "" : id, on: id === kind,
      count: every.filter(({ asset }) => id === "all" || asset.type === id).length })),
    search: { hint: folderPath ? "Find a file in this folder" : "Find a file" },
    empty: ctx.q ? "No file matches that." : folderPath ? "Nothing in this folder yet." : "Nothing in your Library yet.",
    next,
  });
}

export default definePage({
  area: "library",
  // never walks the Library for the row alone: it tells what the last walk found
  fact() {
    const files = lastSeen()?.files.slice(0, MOST);
    if (!files) return { fact: "Recent files" };
    const fresh = newThisWeek(files);
    return { fact: fresh ? count(fresh, "new file") : count(files.length, "file") };
  },
  page(ctx) {
    const [kind = "all", folder = "", more] = ctx.parts;
    if (more !== undefined || !isKind(kind)) return fail("not-found", "That page is no longer there. Go back and open it again.");
    return list(kind, folder, ctx);
  },
});
