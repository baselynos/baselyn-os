// Studio (images) on the phone: the pictures made from a prompt, newest first. Read-only.
//   ""             a grid; a tap opens the picture      prompts          the same pictures as rows, with their prompts
//   image/<path>   one picture with its prompt and facts (the path is one the Library's own list holds)
// It reads what is filed in the Library. Nothing here makes a picture or reaches an engine.
import { cut, definePage, doc, fail, fields, lookup, pathTo, row, say, section, size, slice, text, to, count, type PageBlock, type PageCtx } from "./kit.ts";
import { everything, madeFact, madeMatch, maker, projectOf, refOf, whereWords, type Made } from "./media.ts";
import { LOADING } from "./slow.ts";

// a picture made from a prompt; a motion film's poster frame is Motion's, not a picture of its own
const isPicture = (asset: Made) => asset.type === "image" && !asset.meta?.engine;
const SHAPES: Record<string, string> = { "1:1": "Square", "16:9": "Wide", "9:16": "Tall", "4:5": "Portrait", "3:2": "Landscape" };
const tabs = (at: string) => [{ label: "Pictures", path: "", on: at === "" }, { label: "With Prompts", path: "prompts", on: at === "prompts" }];

async function list(asRows: boolean, ctx: PageCtx) {
  const found = await everything();
  if (!found) return doc("Studio", [], { tabs: tabs(asRows ? "prompts" : ""), empty: LOADING, every: 5 });
  const all = found.made.filter(isPicture), matching = all.filter((asset) => madeMatch(asset, ctx.q));
  const { rows, next } = slice(matching, ctx.cursor);
  const shown = (await Promise.all(rows.map(async (asset) => { const ref = await refOf(ctx, asset); return ref && { asset, ref, little: ctx.ref.small(ref) }; }))).filter((item) => item !== null);
  const drawn = shown.filter(({ ref }) => ref.kind === "picture" && ref.mime !== "image/svg+xml");
  const blocks: (PageBlock | null)[] = asRows
    ? shown.map(({ asset, ref, little }) => row(cut(asset.meta?.prompt ?? "", 110), { lead: little ? { picture: little } : { tag: "PIC" },
        sub: [maker(asset.agent), projectOf(asset)].filter(Boolean).join(" · "), value: say.dayOfInstant(asset.mtime), open: to.path(pathTo("image", asset.path)) }))
    : [drawn.length ? { kind: "pictures", items: drawn.map(({ ref, little }) => ({ file: ref, ...(little ? { thumb: little } : {}) })) } : null];
  return doc("Studio", [
    !ctx.cursor && !ctx.on("files") ? text("Files is turned off on your OS, so nothing here can be opened from the phone.", "quiet") : null,
    !ctx.cursor && shown.length ? section(ctx.q ? "Found" : "Newest First", matching.length) : null, ...blocks,
  ], { sub: count(all.length, "picture"), tabs: tabs(asRows ? "prompts" : ""), search: { hint: "Find a picture by its prompt" },
    empty: ctx.q ? "No picture matches that." : "No pictures yet. Make one in Studio on your OS.", next });
}

async function one(path: string, ctx: PageCtx) {
  const asset = lookup((await everything())?.made.find((item) => isPicture(item) && item.path === path), "That picture is no longer in your Library.");
  const ref = lookup(await refOf(ctx, asset), "That picture cannot be opened from the phone."), little = ctx.ref.small(ref), about = asset.meta ?? {};
  return doc("A Picture", [
    { kind: "pictures", items: [{ file: ref, ...(little ? { thumb: little } : {}) }] },
    section("Prompt"), text(about.prompt ?? ""),
    fields({ label: "Made", value: say.when(about.createdAt ?? asset.mtime) }, { label: "Asked for by", value: maker(asset.agent) },
      { label: "Shape", value: SHAPES[about.aspect ?? ""] ?? "" }, { label: "Made with", value: about.tool?.startsWith("google") ? "Google" : "" },
      { label: "Size", value: size(asset.size) }, { label: "Kept in", value: whereWords(asset.path) }, { label: "Tags", value: (about.tags ?? []).join(", ") }),
  ], { sub: say.when(about.createdAt ?? asset.mtime), tabs: tabs("prompts") });
}

export default definePage({
  area: "studio",
  fact: () => madeFact(isPicture, "picture"),
  page(ctx) {
    const [kind, path, more] = ctx.parts;
    if (more === undefined && !path && (!kind || kind === "prompts")) return list(kind === "prompts", ctx);
    if (more === undefined && kind === "image" && path) return one(path, ctx);
    return fail("not-found", "That page is no longer there. Go back and open it again.");
  },
});
