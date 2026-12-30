// A PowerPoint file as an OPC package (ECMA-376 Part 2): its parts, their relationships, and the content types. Saving
// patches the original: a part nobody changed goes back byte for byte, so masters, themes, media, charts, SmartArt,
// video, animations, comments and anything we don't understand survive untouched. Edits never change a tree in place:
// they swap a new tree into `over`, so every older state (undo) stays as it was. No DOM: runs in Node too.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { clone, el, every, first, parse, write, type X } from "./xml.ts";

/** `base`: the file as it was opened (never changed). `over`: parts changed since (a tree, new bytes, or null = gone). */
export type Pkg = { base: Readonly<Record<string, Uint8Array>>; over: Readonly<Record<string, X | Uint8Array | null>> };
export type Rel = { id: string; type: string; target: string; external: boolean; part: string };

export const NS = {
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  rels: "http://schemas.openxmlformats.org/package/2006/relationships",
  ct: "http://schemas.openxmlformats.org/package/2006/content-types",
};
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
export const RT = {
  slide: REL + "slide", layout: REL + "slideLayout", master: REL + "slideMaster", theme: REL + "theme", notes: REL + "notesSlide",
  notesMaster: REL + "notesMaster", image: REL + "image", office: REL + "officeDocument", tableStyles: REL + "tableStyles",
};
export const CT = {
  slide: "application/vnd.openxmlformats-officedocument.presentationml.slide+xml",
  notes: "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml",
  notesMaster: "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml",
  theme: "application/vnd.openxmlformats-officedocument.theme+xml",
  rels: "application/vnd.openxmlformats-package.relationships+xml",
};
export const IMAGE_CT: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", jpg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", svg: "image/svg+xml", tif: "image/tiff", tiff: "image/tiff", emf: "image/x-emf", wmf: "image/x-wmf", webp: "image/webp" };

export function openPkg(bytes: Uint8Array): Pkg {
  let base: Record<string, Uint8Array>;
  try { base = unzipSync(bytes); } catch { throw new Error("This doesn't look like a PowerPoint file (.pptx). Old .ppt files need to be saved as .pptx first."); }
  if (!base["[Content_Types].xml"]) throw new Error("This doesn't look like a PowerPoint file (.pptx): it has no content types.");
  return { base, over: {} };
}

// ── Every name read by its namespace, never by the prefix a file happens to use ──
// The editor's code names elements and attributes with the prefixes PowerPoint writes (p:sp, a:off, r:id…). A file may
// bind any prefix to those namespaces (rel:id, d:off, a default namespace for PresentationML), so every part is read
// with each name under the one prefix its namespace has in this program, the names in Markup Compatibility's lists
// and an xsi:type's too (xml.ts parse: PowerPoint's table first, a namespace it doesn't know its file's own prefix
// while that's free, else ns-<prefix>…). A prefix means one namespace everywhere, so a name means what it says
// wherever its element goes: nothing is carried by hand when a subtree moves between places or parts, and the writer
// declares on each part's root every prefix it uses. A part nobody edits is saved as its own bytes.

// parsed base parts, per opened file: base never changes, so a part is parsed once
const parsed = new WeakMap<object, Map<string, X>>();
const norm = (name: string) => name.replace(/^\/+/, "");
export function has(p: Pkg, name: string) { name = norm(name); return name in p.over ? p.over[name] !== null : name in p.base; }
export function bytesOf(p: Pkg, name: string): Uint8Array | undefined {
  name = norm(name);
  const o = p.over[name];
  if (o === null) return undefined;
  if (o instanceof Uint8Array) return o;
  if (o) return strToU8(write(o));
  return p.base[name];
}
/** A part's tree. Treat it as read-only: to change it, `edit` it. */
export function xmlOf(p: Pkg, name: string): X | undefined {
  name = norm(name);
  const o = p.over[name];
  if (o === null) return undefined;
  if (o && !(o instanceof Uint8Array)) return o;
  const bytes = o ?? p.base[name];
  if (!bytes) return undefined;
  if (!o) { let m = parsed.get(p.base); if (!m) parsed.set(p.base, (m = new Map())); let x = m.get(name); if (!x) m.set(name, (x = parse(strFromU8(bytes)))); return x; }
  return parse(strFromU8(bytes));
}
export const names = (p: Pkg) => [...new Set([...Object.keys(p.base), ...Object.keys(p.over)])].filter((n) => has(p, n));

/** A copy of the package with these parts replaced (a tree, bytes, or null to remove the part). */
export const withParts = (p: Pkg, parts: Record<string, X | Uint8Array | null>): Pkg => ({ base: p.base, over: { ...p.over, ...Object.fromEntries(Object.entries(parts).map(([k, v]) => [norm(k), v])) } });

/** Change a part: `fn` gets a private copy of its tree to change in place. */
export function edit(p: Pkg, name: string, fn: (x: X) => void): Pkg {
  const cur = xmlOf(p, name);
  if (!cur) throw new Error(`The part ${name} is missing.`);
  const x = clone(cur);
  fn(x);
  return withParts(p, { [name]: x });
}

/** The file to save: every untouched part exactly as it was, the changed ones written out. */
export function savePkg(p: Pkg): Uint8Array {
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 | 6 }]> = {};
  // [Content_Types].xml first, as every producer writes it (some readers look for it at the front)
  for (const n of ["[Content_Types].xml", ...names(p).filter((x) => x !== "[Content_Types].xml")]) {
    const b = bytesOf(p, n);
    if (!b) continue;
    files[n] = /\.(png|jpe?g|gif|mp4|m4a|mp3|wav|mov|wmv|avi|zip|jar)$/i.test(n) ? [b, { level: 0 }] : b; // already compressed: stored
  }
  return zipSync(files, { level: 6 });
}

// ── Relationships ────────────────────────────────────────
export const relsName = (part: string) => { part = norm(part); const i = part.lastIndexOf("/"); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
/** Resolve a relationship target against the part it belongs to. */
export function resolve(from: string, target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = norm(from).split("/").slice(0, -1);
  for (const seg of decodeURI(target).split("/")) { if (seg === "..") parts.pop(); else if (seg && seg !== ".") parts.push(seg); }
  return parts.join("/");
}
/** The relative target that gets from `from` to `to` (both package names). */
export function relative(from: string, to: string) {
  const a = norm(from).split("/").slice(0, -1), b = norm(to).split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}
// a part's relationships, worked out once per relationships tree (a tree is never changed in place: edit copies it)
const relsMemo = new WeakMap<X, Map<string, readonly Rel[]>>();
export function relsOf(p: Pkg, part: string): readonly Rel[] {
  const x = xmlOf(p, relsName(part));
  if (!x) return [];
  let m = relsMemo.get(x);
  if (!m) relsMemo.set(x, (m = new Map()));
  let out = m.get(part);
  if (!out) m.set(part, (out = Object.freeze(every(x, "Relationship").map((r) => {
    const external = r.attrs.TargetMode === "External", target = r.attrs.Target ?? "";
    return Object.freeze({ id: r.attrs.Id ?? "", type: r.attrs.Type ?? "", target, external, part: external ? "" : resolve(part, target) });
  }))));
  return out;
}
export const relById = (p: Pkg, part: string, id: string | undefined) => (id ? relsOf(p, part).find((r) => r.id === id) : undefined);
/** Same relationship type, in the usual (Transitional) form or the Strict one (purl.oclc.org): the name after the last "/". */
export const sameType = (a: string, b: string) => a === b || a.slice(a.lastIndexOf("/")) === b.slice(b.lastIndexOf("/"));
export const relOfType = (p: Pkg, part: string, type: string) => relsOf(p, part).find((r) => sameType(r.type, type));
/** Add a relationship from `part` to `to` (a package name, or an external URL with `external`); returns its id. */
export function addRel(p: Pkg, part: string, type: string, to: string, external = false): [Pkg, string] {
  const rn = relsName(part);
  const cur = xmlOf(p, rn) ?? el("Relationships", { xmlns: NS.rels });
  const taken = new Set(every(cur, "Relationship").map((r) => r.attrs.Id));
  let n = taken.size + 1;
  while (taken.has(`rId${n}`)) n++;
  const id = `rId${n}`;
  const x = clone(cur);
  x.kids.push(el("Relationship", { Id: id, Type: type, Target: external ? to : relative(part, to), ...(external ? { TargetMode: "External" } : {}) }));
  return [withParts(p, { [rn]: x }), id];
}
export const dropRel = (p: Pkg, part: string, id: string): Pkg => (xmlOf(p, relsName(part)) ? edit(p, relsName(part), (x) => { x.kids = x.kids.filter((k) => typeof k === "string" || k.attrs.Id !== id); }) : p);

// ── Content types ────────────────────────────────────────
const CTN = "[Content_Types].xml";
// the overrides and defaults, as maps, once per content types tree
const ctMemo = new WeakMap<X, { over: Map<string, string>; def: Map<string, string> }>();
export function contentType(p: Pkg, name: string): string | undefined {
  const x = xmlOf(p, CTN);
  if (!x) return undefined;
  let t = ctMemo.get(x);
  if (!t) {
    t = { over: new Map(), def: new Map() };
    for (const e of every(x, "Override")) { const k = e.attrs.PartName?.toLowerCase(); if (k !== undefined && !t.over.has(k)) t.over.set(k, e.attrs.ContentType); }
    for (const e of every(x, "Default")) { const k = e.attrs.Extension?.toLowerCase(); if (k !== undefined && !t.def.has(k)) t.def.set(k, e.attrs.ContentType); }
    ctMemo.set(x, t);
  }
  const n = ("/" + norm(name)).toLowerCase();
  return t.over.get(n) ?? t.def.get(n.split(".").pop() ?? "");
}
export const setOverride = (p: Pkg, name: string, type: string): Pkg => edit(p, CTN, (x) => {
  const n = "/" + norm(name);
  x.kids = x.kids.filter((k) => typeof k === "string" || k.tag !== "Override" || k.attrs.PartName !== n);
  x.kids.push(el("Override", { PartName: n, ContentType: type }));
});
export const dropOverride = (p: Pkg, name: string): Pkg => edit(p, CTN, (x) => { const n = "/" + norm(name); x.kids = x.kids.filter((k) => typeof k === "string" || k.tag !== "Override" || k.attrs.PartName !== n); });
/** Make sure files with this extension have a content type (pictures go in as Defaults, the way PowerPoint writes them). */
export function ensureDefault(p: Pkg, ext: string, type: string): Pkg {
  const x = xmlOf(p, CTN);
  if (every(x, "Default").some((e) => e.attrs.Extension?.toLowerCase() === ext.toLowerCase())) return p;
  return edit(p, CTN, (t) => { const i = t.kids.findIndex((k) => typeof k !== "string" && k.tag === "Override"); t.kids.splice(i < 0 ? t.kids.length : i, 0, el("Default", { Extension: ext, ContentType: type })); });
}
/** The first free "<dir>/<stem><n>.<ext>" (slide7.xml, image12.png…). */
export function freeName(p: Pkg, dir: string, stem: string, ext: string) {
  const all = new Set(names(p).map((n) => n.toLowerCase()));
  let n = 1;
  while (all.has(`${dir}/${stem}${n}.${ext}`.toLowerCase())) n++;
  return `${dir}/${stem}${n}.${ext}`;
}

// ── The presentation part ────────────────────────────────
export function mainPart(p: Pkg) {
  const r = every(xmlOf(p, "_rels/.rels"), "Relationship").find((x) => (x.attrs.Type ?? "").endsWith("/officeDocument"));
  return norm(r?.attrs.Target ?? "ppt/presentation.xml");
}
export type SlideRef = { id: string; rid: string; part: string };
export function slideRefs(p: Pkg): SlideRef[] {
  const main = mainPart(p), pres = xmlOf(p, main), rels = relsOf(p, main);
  return every(first(pres, "p:sldIdLst"), "p:sldId").map((s) => ({ id: s.attrs.id, rid: s.attrs["r:id"], part: rels.find((r) => r.id === s.attrs["r:id"])?.part ?? "" })).filter((s) => s.part && has(p, s.part));
}
