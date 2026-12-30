// What a signed PDF's earlier signatures still allow (ISO 32000-1 §12.8.2.2 DocMDP, §12.8.2.3 FieldMDP, §12.7.4.5
// signature fields' /Lock; ISO 32000-2 Table 236 for the /P a /Lock may carry). A certifying signature says how much
// may change after it: 1 nothing, 2 filling in the form and signing, 3 that and comments. A signed signature field's
// lock names the fields that may no longer change (all of them, these, or all but these). The editor shows a locked
// field as read-only, a save of a signed file refuses a change they forbid, and signing refuses a signature they
// forbid; each says so in a sentence (the owner's routed forms: his own block filled and signed, the earlier signatures
// still holding for what they allowed). No DOM; the server's signing uses it too.
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFObject } from "@cantoo/pdf-lib";

const N = (s: string) => PDFName.of(s);
const textOf = (o: PDFObject | undefined) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : "");
const nameOf = (o: PDFObject | undefined) => (o instanceof PDFName ? o.decodeText() : "");
export type Lock = { by: string; action: "All" | "Include" | "Exclude"; fields: string[] };
/** `level`: the strictest certification (1–3), 0 when none. `locks`: one per signed field that locks fields. */
export type Perms = { level: 0 | 1 | 2 | 3; by: string; locks: Lock[]; signed: boolean; last?: string }; // last: who signed most recently
export type Change = { fields?: string[]; annots?: boolean; content?: boolean; newSignature?: boolean | string; signField?: string | null }; // newSignature: a new signature box, by the name it gets (true: name not known)

/** Every field of the form, its full name with its dictionary (push buttons and signature fields too). */
export function fieldsOf(doc: PDFDocument): { name: string; dict: PDFDict; ft: string }[] {
  const ctx = doc.context, out: { name: string; dict: PDFDict; ft: string }[] = [], seen = new Set<PDFDict>();
  const walk = (o: PDFObject, parent: string, ft: string, depth: number) => {
    const d = o instanceof PDFRef ? ctx.lookup(o) : o;
    if (!(d instanceof PDFDict) || seen.has(d) || depth > 60) return;
    seen.add(d);
    const t = textOf(d.lookup(N("T"))), full = t ? (parent ? `${parent}.${t}` : t) : parent, type = nameOf(d.lookup(N("FT"))) || ft;
    const kids = d.lookupMaybe(N("Kids"), PDFArray)?.asArray() ?? [];
    const named = kids.filter((k) => { const x = k instanceof PDFRef ? ctx.lookup(k) : k; return x instanceof PDFDict && x.has(N("T")); });
    if (t && !named.length) out.push({ name: full, dict: d, ft: type });
    for (const k of named) walk(k, full, type, depth + 1);
  };
  doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.lookupMaybe(N("Fields"), PDFArray)?.asArray().forEach((f) => walk(f, "", "", 0));
  return out;
}
/** The transform parameters of a signature dictionary's references (§12.8.1 Table 253) by method. */
function refs(sig: PDFDict, method: string): PDFDict[] {
  const r = sig.lookupMaybe(N("Reference"), PDFArray), out: PDFDict[] = [];
  for (let i = 0; r && i < r.size(); i++) { const x = r.lookupMaybe(i, PDFDict); if (x && x.get(N("TransformMethod")) === N(method)) { const p = x.lookupMaybe(N("TransformParams"), PDFDict); if (p) out.push(p); } }
  return out;
}
const lockOf = (d: PDFDict, by: string): Lock | null => {
  const a = nameOf(d.lookup(N("Action")));
  if (a !== "All" && a !== "Include" && a !== "Exclude") return null;
  const f = d.lookupMaybe(N("Fields"), PDFArray);
  return { by, action: a, fields: (f?.asArray() ?? []).map((x) => textOf(x instanceof PDFRef ? d.context.lookup(x) : x)).filter(Boolean) };
};
/** What the file's signatures allow from here on. */
export function permits(doc: PDFDocument): Perms {
  let level = 4, by = "";
  const locks: Lock[] = [];
  let signed = false, last = "";
  const certify = (p: number | undefined, who: string) => { const v = p === 1 || p === 2 || p === 3 ? p : 2; if (v < level) { level = v; by = who; } };
  const dm = doc.catalog.lookupMaybe(N("Perms"), PDFDict)?.lookupMaybe(N("DocMDP"), PDFDict);
  if (dm) for (const p of refs(dm, "DocMDP")) certify(p.lookupMaybe(N("P"), PDFNumber)?.asNumber(), textOf(dm.lookup(N("Name"))) || "the certifying signature");
  for (const f of fieldsOf(doc)) {
    if (f.ft !== "Sig") continue;
    const v = f.dict.lookupMaybe(N("V"), PDFDict);
    if (!v) continue; // (an empty box: its lock applies once it's signed)
    signed = true;
    const who = textOf(v.lookup(N("Name"))) || f.name;
    last = who;
    for (const p of refs(v, "DocMDP")) certify(p.lookupMaybe(N("P"), PDFNumber)?.asNumber(), who);
    for (const p of refs(v, "FieldMDP")) { const l = lockOf(p, who); if (l) locks.push(l); }
    const lk = f.dict.lookupMaybe(N("Lock"), PDFDict);
    if (lk) {
      const l = lockOf(lk, who);
      if (l && !locks.some((x) => x.by === l.by && x.action === l.action && x.fields.join("\n") === l.fields.join("\n"))) locks.push(l);
      const p = lk.lookupMaybe(N("P"), PDFNumber)?.asNumber(); // (ISO 32000-2: what may change once this field is signed)
      if (p === 1 || p === 2 || p === 3) certify(p, who);
    }
  }
  return { level: (level === 4 ? 0 : level) as Perms["level"], by, locks, signed, last };
}
const under = (name: string, f: string) => name === f || name.startsWith(f + ".");
/** Whether a lock of `action` naming `fields` covers field `name` (a name covers the fields under it). */
export const covers = (action: Lock["action"], fields: string[], name: string) => (action === "All" ? true : action === "Include" ? fields.some((f) => under(name, f)) : !fields.some((f) => under(name, f)));
/** A field's flags (§12.7.3.1 /Ff), its own or the nearest parent's it inherits. */
export function inheritedFf(d: PDFDict): number {
  for (let x: PDFDict | undefined = d, k = 0; x && k < 60; x = x.lookupMaybe(N("Parent"), PDFDict), k++) { const f = x.lookup(N("Ff")); if (f instanceof PDFNumber) return f.asNumber(); }
  return 0;
}
/** The lock that covers field `name`, if any. */
export function lockedBy(p: Perms, name: string): Lock | null {
  return p.locks.find((l) => covers(l.action, l.fields, name)) ?? null;
}
/** Why `c` can't be done to a file with these permissions, as a sentence; null when it can. Adobe's rules (Acrobat's
 *  documentation of what a signature allows after it, and ISO 32000-2 §12.8.2.2): after any signature, approval or
 *  certifying, the pages' content never changes (that's a change to what was signed); a certification allows only what
 *  its level does, 1 nothing, 2 filling in and signing in the form's own empty signature boxes, 3 that and comments;
 *  no new field is added to a certified file, a new signature box included (countersigning review). */
export function refusal(p: Perms, c: Change): string | null {
  const any = !!(c.fields?.length || c.annots || c.content || c.newSignature || c.signField);
  if (p.level === 1 && any) return `This PDF was certified by ${p.by} with no further changes allowed, so it can't be filled in, commented on or signed again.`;
  if (p.level === 2 && (c.annots || c.content)) return `This PDF was certified by ${p.by} for filling in and signing only. ${c.annots ? "Comments" : "Changes to the pages"} would break that, so nothing was saved: fill in the fields and sign, or save a new copy without the signatures.`;
  if (p.level === 3 && c.content) return `This PDF was certified by ${p.by} for filling in, signing and comments only. Changes to the pages would break that, so nothing was saved: save a new copy without the signatures instead.`;
  if (p.signed && c.content) return contentRefusal(p);
  for (const f of c.fields ?? []) { const l = lockedBy(p, f); if (l) return `“${f}” was locked when ${l.by} signed, so it can't change. Nothing was saved.`; }
  if (c.signField) { const l = lockedBy(p, c.signField); if (l) return `That signature box was locked when ${l.by} signed, so it can't be signed here.`; }
  if (c.newSignature) {
    if (p.level === 2 || p.level === 3) return `This PDF was certified by ${p.by}, so no new signature box can be added to it: a signature has to go in one of its own empty signature boxes. Place yours over an empty one.`;
    // (gate review) a new box is a new field like any other: every earlier signature's lock (All, Include, Exclude) is
    // held to its name; one whose name isn't known yet is taken as covered by any lock that isn't a list of names
    const l = typeof c.newSignature === "string" ? lockedBy(p, c.newSignature) : p.locks.find((x) => x.action !== "Include") ?? null;
    if (l) return l.action === "All" ? `${l.by}'s signature locked every field of this form, so another signature can't be added without breaking it.` : `${l.by}'s signature locked ${typeof c.newSignature === "string" ? `a new field called “${c.newSignature}”` : "new fields"} (it locks every field but the ones it names), so another signature box can't be added without breaking it. Sign in one of the boxes it leaves open.`;
  }
  return null;
}
const contentRefusal = (p: Perms) => `This PDF is signed${p.last ? ` (by ${p.last})` : ""}, so its pages can't change after the signature: that would change what was signed. Nothing was saved. Fill in the fields, comment or sign; to change the pages, make an unsigned copy.`;

// ── What an update really changed (countersigning review: the permission model checked against the bytes) ──
// Every object of the new revision is read against the revision before it, and each one that's new or different is
// put in a class by what it belongs to in the document: a field's value or its appearance (filling in), a signature
// (a new /Sig value, in an empty box or a new one, and what draws it), a field's ReadOnly flag set as a signature locks
// it, an annotation, the pages' content, or anything else. The classes are then held to what every earlier signature
// allows (`judge`, the strictest winning), so the check doesn't depend on which code made the change.
export type Changed = { kind: "fill" | "sign" | "newsig" | "lock" | "annot" | "content" | "dss" | "other"; field?: string; page?: number; what: string };
type Role = { r: "catalog" | "info" | "pagetree" | "page" | "content" | "annot" | "field" | "ap" | "sigv" | "dr" | "xfa" | "acroform" | "dss" | "doc"; field?: string; sig?: boolean; page?: number; key?: string };
const SKIP = new Set(["Parent", "P", "IRT"]);
/** What each object of the document belongs to (the first thing that reaches it). */
function rolesOf(doc: PDFDocument): Map<PDFRef, Role> {
  const ctx = doc.context, out = new Map<PDFRef, Role>();
  const pageish = (d: PDFObject | undefined) => d instanceof PDFDict && (d.get(N("Type")) === N("Page") || d.get(N("Type")) === N("Pages"));
  const inside = (o: PDFObject | undefined, role: Role, depth: number) => {
    const d = o instanceof PDFStream ? o.dict : o;
    if (d instanceof PDFDict) { if (pageish(d)) return; for (const [k, v] of d.entries()) if (!SKIP.has(k.decodeText())) claim(v, role, depth + 1); }
    else if (d instanceof PDFArray) for (const v of d.asArray()) claim(v, role, depth + 1);
  };
  const claim = (o: PDFObject | undefined, role: Role, depth = 0) => {
    if (o === undefined || depth > 400) return;
    if (o instanceof PDFRef) { if (out.has(o)) return; const t = ctx.lookup(o); if (pageish(t)) return; out.set(o, role); inside(t, role, depth); return; }
    inside(o, role, depth);
  };
  const root = ctx.trailerInfo.Root, info = ctx.trailerInfo.Info;
  if (root instanceof PDFRef) out.set(root, { r: "catalog" });
  if (info instanceof PDFRef) { out.set(info, { r: "info" }); inside(ctx.lookup(info), { r: "info" }, 0); }
  // the page tree and the pages themselves (their own dictionaries; what's in them comes after the form's)
  const tree = (o: PDFObject | undefined, depth: number) => { if (!(o instanceof PDFRef) || out.has(o) || depth > 60) return; const d = ctx.lookup(o); if (!(d instanceof PDFDict) || d.get(N("Type")) !== N("Pages")) return; out.set(o, { r: "pagetree" }); for (const k of d.lookupMaybe(N("Kids"), PDFArray)?.asArray() ?? []) tree(k, depth + 1); };
  tree(doc.catalog.get(N("Pages")), 0);
  const pages = doc.getPages();
  pages.forEach((p, i) => { out.set(p.ref, { r: "page", page: i }); const a = p.node.get(N("Annots")); if (a instanceof PDFRef) out.set(a, { r: "page", page: i }); });
  // the form: its dictionary, each field and widget, what each one draws with (its appearance), a signature's value
  const form = doc.catalog.get(N("AcroForm")), fd = form instanceof PDFRef ? ctx.lookup(form) : form;
  if (form instanceof PDFRef) out.set(form, { r: "acroform" });
  if (fd instanceof PDFDict) {
    const fields = (o: PDFObject | undefined, parent: string, sig: boolean, depth: number) => {
      if (depth > 60) return;
      const d = o instanceof PDFRef ? ctx.lookup(o) : o;
      if (!(d instanceof PDFDict)) return;
      const t = textOf(d.lookup(N("T"))), name = t ? (parent ? `${parent}.${t}` : t) : parent, isSig = sig || nameOf(d.lookup(N("FT"))) === "Sig";
      const role: Role = { r: "field", field: name, sig: isSig };
      if (o instanceof PDFRef) { if (out.has(o)) return; out.set(o, role); }
      for (const [k, v] of d.entries()) {
        const key = k.decodeText();
        if (key === "Kids") { const kids = v instanceof PDFRef ? ctx.lookup(v) : v; if (kids instanceof PDFArray) for (const kid of kids.asArray()) fields(kid, name, isSig, depth + 1); continue; }
        if (SKIP.has(key)) continue;
        claim(v, key === "AP" || key === "MK" ? { r: "ap", field: name, sig: isSig } : key === "V" && isSig ? { r: "sigv", field: name, sig: true } : role);
      }
    };
    for (const f of fd.lookupMaybe(N("Fields"), PDFArray)?.asArray() ?? []) fields(f, "", false, 0);
    for (const [k, v] of fd.entries()) { const key = k.decodeText(); if (key === "Fields" || key === "CO") continue; claim(v, key === "DR" ? { r: "dr" } : key === "XFA" ? { r: "xfa" } : { r: "acroform" }); }
  }
  // each page's annotations (comments: anything not already the form's), then its content
  pages.forEach((p, i) => { for (const a of p.node.lookupMaybe(N("Annots"), PDFArray)?.asArray() ?? []) claim(a, { r: "annot", page: i }); });
  pages.forEach((p, i) => { for (const [k, v] of p.node.entries()) { const key = k.decodeText(); if (key !== "Annots" && !SKIP.has(key) && key !== "Parent") claim(v, { r: "content", page: i }); } });
  // the rest of the document
  for (const [k, v] of doc.catalog.entries()) { const key = k.decodeText(); if (key === "Pages" || key === "AcroForm") continue; claim(v, key === "Metadata" ? { r: "info" } : key === "DSS" ? { r: "dss" } : { r: "doc", key }); }
  return out;
}
/** (countersigning round 2) A /DA changed only in its font size, from auto (0) to a size: what filling in an auto-size
 *  field may write. Read token by token (a /DA holds names, numbers and operators); anything else differing, or a
 *  size that wasn't auto, is a change of the field's settings. */
function autoSizeOnly(b: PDFObject | undefined, a: PDFObject | undefined): boolean {
  const text = (o: PDFObject | undefined) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : null), x = text(b), y = text(a);
  if (x === null || y === null) return false;
  const tx = x.split(/[ \t\r\n\f\0]+/).filter(Boolean), ty = y.split(/[ \t\r\n\f\0]+/).filter(Boolean), i = tx.lastIndexOf("Tf");
  if (i < 1 || tx.length !== ty.length || ty[i] !== "Tf" || Number(tx[i - 1]) !== 0) return false;
  const size = Number(ty[i - 1]);
  return Number.isFinite(size) && size > 0 && tx.every((t, k) => k === i - 1 || t === ty[k]);
}
/** Two objects the same, as read (a stream by its dictionary and its bytes). */
function same(a: PDFObject, b: PDFObject): boolean {
  if (a instanceof PDFRawStream || b instanceof PDFRawStream) {
    if (!(a instanceof PDFRawStream && b instanceof PDFRawStream) || a.dict.toString() !== b.dict.toString() || a.contents.length !== b.contents.length) return false;
    for (let i = 0; i < a.contents.length; i++) if (a.contents[i] !== b.contents[i]) return false;
    return true;
  }
  return a.toString() === b.toString();
}
const at = (d: PDFDocument, o: PDFObject | undefined) => (o instanceof PDFRef ? d.context.lookup(o) : o);
const refsIn = (d: PDFDocument, o: PDFObject | undefined) => { const a = at(d, o); return a instanceof PDFArray ? a.asArray().filter((x): x is PDFRef => x instanceof PDFRef) : []; };
/** What changed between two revisions, `before` the one the update was added to, `after` the file with it. */
export function updateChanges(before: PDFDocument, after: PDFDocument): Changed[] {
  const rb = rolesOf(before), ra = rolesOf(after), out: Changed[] = [];
  let extensions = false;
  const had = new Set(fieldsOf(before).map((f) => f.name)), isNew = (f?: string) => f !== undefined && !had.has(f); // (a field the update adds: a new signature box is one change, `newsig`)
  const page = (i?: number) => (i === undefined ? "a page" : `page ${i + 1}`);
  const fieldChange = (role: Role, b: PDFDict | undefined, a: PDFDict) => {
    const f = role.field ?? "", sig = !!role.sig;
    if (!b || isNew(f)) { if (sig && isNew(f)) out.push({ kind: "newsig", field: f, what: `a new signature box “${f}”` }); else out.push({ kind: "other", field: f, what: isNew(f) ? `a new field “${f}”` : `the field “${f}”` }); return; }
    const keys = new Set([...b.keys(), ...a.keys()].map((k) => k.decodeText()));
    for (const k of keys) {
      const x = b.get(N(k)), y = a.get(N(k));
      if (x === y || (x !== undefined && y !== undefined && x.toString() === y.toString())) continue;
      if (k === "V") out.push(sig ? (x === undefined ? { kind: "sign", field: f, what: `the signature in “${f}”` } : { kind: "other", field: f, what: `the signature already in “${f}”` }) : { kind: "fill", field: f, what: `“${f}”` });
      else if (k === "AS" || k === "AP" || k === "MK") out.push({ kind: sig ? "sign" : "fill", field: f, what: `“${f}”` });
      // (countersigning round 2) what filling in may touch besides: a list's selection (/I) and first row shown (/TI),
      // and an auto-size field's size in its /DA (from 0 to the size worked out; the OS keeps 0 and draws the size
      // into the appearance only, as Acrobat does, but another filler may write it)
      else if ((k === "I" || k === "TI") && !sig) out.push({ kind: "fill", field: f, what: `“${f}”` });
      else if (k === "DA" && !sig && autoSizeOnly(at(before, x), at(after, y))) out.push({ kind: "fill", field: f, what: `“${f}”` });
      else if (k === "F" && sig) out.push({ kind: "sign", field: f, what: `the signature in “${f}”` });
      else if (k === "Ff" && inheritedFf(a) === inheritedFf(b)) continue; // (the same flags written out: /Ff 0 for none)
      else if (k === "Ff" && ((inheritedFf(a) & ~inheritedFf(b)) === 1) && (inheritedFf(b) & ~inheritedFf(a)) === 0) out.push({ kind: "lock", field: f, what: `“${f}” made read-only` }); // (as a signature's lock does: ReadOnly on, nothing else)
      else out.push({ kind: "other", field: f, what: `the field “${f}”'s settings` });
    }
  };
  const annotsChange = (i: number | undefined, b: PDFObject | undefined, a: PDFObject | undefined) => {
    const was = refsIn(before, b), now = refsIn(after, a);
    for (const r of now) if (!was.includes(r)) {
      const role = ra.get(r);
      if (role?.r === "field") out.push(role.sig && isNew(role.field) ? { kind: "newsig", field: role.field, what: `a new signature box “${role.field}”` } : { kind: "other", page: i, what: `a field put on ${page(i)}` });
      else out.push({ kind: "annot", page: i, what: `a comment on ${page(i)}` });
    }
    for (const r of was) if (!now.includes(r)) out.push(rb.get(r)?.r === "field" ? { kind: "other", page: i, what: `a field taken off ${page(i)}` } : { kind: "annot", page: i, what: `a comment taken off ${page(i)}` });
  };
  const formChange = (b: PDFDict | undefined, a: PDFDict | undefined) => {
    const keys = new Set([...(b?.keys() ?? []), ...(a?.keys() ?? [])].map((k) => k.decodeText()));
    for (const k of keys) {
      const x = b?.get(N(k)), y = a?.get(N(k));
      if (x === y || (x !== undefined && y !== undefined && x.toString() === y.toString())) continue;
      if (k === "Fields") {
        const was = refsIn(before, x), now = refsIn(after, y);
        for (const r of now) if (!was.includes(r)) { const role = ra.get(r); out.push(role?.r === "field" && role.sig && isNew(role.field) ? { kind: "newsig", field: role.field, what: `a new signature box “${role.field}”` } : { kind: "other", field: role?.field, what: `a new field “${role?.field ?? "?"}”` }); }
        if (was.some((r) => !now.includes(r))) out.push({ kind: "other", what: "a field taken out of the form" });
      } else if (k === "SigFlags") out.push({ kind: "sign", what: "the form's signature flags" });
      else if (k === "NeedAppearances" || k === "DR" || k === "XFA") out.push({ kind: "fill", what: k === "XFA" ? "the form's XFA data" : "how the form is drawn" });
      else out.push({ kind: "other", what: `the form's ${k}` });
    }
  };
  for (const [ref, o] of after.context.enumerateIndirectObjects()) {
    if (o instanceof PDFStream && (o.dict.get(N("Type")) === N("XRef") || o.dict.get(N("Type")) === N("ObjStm"))) continue;
    const b = before.context.lookup(ref);
    if (b !== undefined && same(b, o)) continue;
    const role = ra.get(ref) ?? (b !== undefined ? rb.get(ref) : undefined);
    if (!role) continue; // (reached by nothing in the document: nothing a reader shows or acts on)
    switch (role.r) {
      case "info": break;
      case "catalog": {
        const bd = b instanceof PDFDict ? b : undefined, ad = o instanceof PDFDict ? o : undefined;
        for (const k of new Set([...(bd?.keys() ?? []), ...(ad?.keys() ?? [])].map((x) => x.decodeText()))) {
          const x = bd?.get(N(k)), y = ad?.get(N(k));
          if (x === y || (x !== undefined && y !== undefined && x.toString() === y.toString())) continue;
          if (k === "AcroForm") formChange(at(before, x) as PDFDict | undefined, at(after, y) as PDFDict | undefined);
          else if (k === "Metadata") continue;
          else if (k === "DSS") out.push({ kind: "dss", what: "the signatures' validation data" });
          else if (k === "Extensions") extensions = true; // (decided below: with validation data, it's that data's)
          else out.push({ kind: "other", what: k === "Perms" ? "the document's permissions" : `the document's ${k}` });
        }
        break;
      }
      case "acroform": if (o instanceof PDFDict) formChange(b instanceof PDFDict ? b : undefined, o); else out.push({ kind: "fill", what: "how the form is drawn" }); break;
      case "field": if (o instanceof PDFDict) fieldChange(role, b instanceof PDFDict ? b : undefined, o); else out.push({ kind: role.sig ? "sign" : "fill", field: role.field, what: `“${role.field}”` }); break;
      case "ap": out.push(isNew(role.field) ? (role.sig ? { kind: "newsig", field: role.field, what: `a new signature box “${role.field}”` } : { kind: "other", field: role.field, what: `a new field “${role.field}”` }) : { kind: role.sig ? "sign" : "fill", field: role.field, what: `“${role.field}”` }); break;
      case "sigv": out.push(isNew(role.field) ? { kind: "newsig", field: role.field, what: `a new signature box “${role.field}”` } : b === undefined ? { kind: "sign", field: role.field, what: `the signature in “${role.field}”` } : { kind: "other", field: role.field, what: `the signature already in “${role.field}”` }); break;
      case "dr": case "xfa": out.push({ kind: "fill", what: role.r === "xfa" ? "the form's XFA data" : "how the form is drawn" }); break;
      case "page": {
        if (o instanceof PDFArray || b instanceof PDFArray) { annotsChange(role.page, b, o); break; }
        const bd = b instanceof PDFDict ? b : undefined, ad = o instanceof PDFDict ? o : undefined;
        for (const k of new Set([...(bd?.keys() ?? []), ...(ad?.keys() ?? [])].map((x) => x.decodeText()))) {
          const x = bd?.get(N(k)), y = ad?.get(N(k));
          if (x === y || (x !== undefined && y !== undefined && x.toString() === y.toString())) continue;
          if (k === "Annots") annotsChange(role.page, x, y); else out.push({ kind: "content", page: role.page, what: `${page(role.page)}'s ${k === "Contents" || k === "Resources" ? "content" : "settings"}` });
        }
        break;
      }
      case "content": out.push({ kind: "content", page: role.page, what: `${page(role.page)}'s content` }); break;
      case "annot": out.push({ kind: "annot", page: role.page, what: `a comment on ${page(role.page)}` }); break;
      case "pagetree": out.push({ kind: "other", what: "the list of pages" }); break;
      case "dss": out.push({ kind: "dss", what: "the signatures' validation data" }); break;
      case "doc": out.push({ kind: "other", what: `the document's ${role.key}` }); break;
    }
  }
  // (countersigning round 2) the extensions the file declares change with its validation data when Acrobat adds the
  // document security store to a PDF 1.7 file (Adobe's extension level 5); on their own they're a change like any other
  if (extensions) out.push(out.some((c) => c.kind === "dss") ? { kind: "dss", what: "the signatures' validation data" } : { kind: "other", what: "the document's Extensions" });
  return out;
}
/** Whether what changed is allowed by every earlier signature (the strictest wins): a sentence naming the first change
 *  that isn't, or null. */
export function judge(p: Perms, c: Changed): string | null {
  if (!p.signed && !p.level) return null;
  switch (c.kind) {
    case "content": return refusal(p, { content: true }) ?? contentRefusal(p);
    case "other": return `${c.what[0].toUpperCase()}${c.what.slice(1)} can't change after a signature: this PDF is signed${p.last ? ` (by ${p.last})` : ""}, and that would change what was signed. Nothing was saved.`;
    case "annot": return refusal(p, { annots: true });
    case "fill": return c.field ? refusal(p, { fields: [c.field] }) : p.level === 1 ? refusal(p, { fields: ["?"] }) : null;
    case "sign": return c.field ? refusal(p, { signField: c.field }) : p.level === 1 ? refusal(p, { signField: "?" }) : null;
    case "newsig": return refusal(p, { newSignature: c.field ?? true });
    case "lock": return p.level === 1 ? refusal(p, { fields: [c.field ?? "?"] }) : null;
    case "dss": return null; // (validation data, added or extended after signing: allowed at every level, ISO 32000-2 §12.8.4.3)
  }
}
/** The update `after` adds to `before` (bytes: `before` is the revision it was added to), held to what the
 *  signatures in `before` allow: a sentence naming the first change that isn't allowed, or null. */
export async function updateRefusal(before: Uint8Array, after: Uint8Array): Promise<string | null> {
  const opts = { updateMetadata: false, ignoreEncryption: true } as never;
  const b = await PDFDocument.load(before, opts), p = permits(b);
  if (!p.signed && !p.level) return null;
  const a = await PDFDocument.load(after, opts);
  for (const c of updateChanges(b, a)) { const why = judge(p, c); if (why) return why; }
  return null;
}
/** Where the newest signature's covered bytes end (the revision it signed), or 0 when the file has none. */
export function signedEnd(doc: PDFDocument): number {
  let end = 0;
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    const v = o instanceof PDFDict && !o.has(N("ByteRange")) ? o.lookup(N("V")) : o, d = v instanceof PDFDict ? v : undefined, br = d?.lookup(N("ByteRange"));
    if (!(br instanceof PDFArray)) continue;
    if (br.size() === 4) { const n = br.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0)); end = Math.max(end, n[2] + n[3]); }
  }
  return end;
}
/** Every field's value as the file holds it (a widget's /AS too), to tell which changed between two moments. */
export function fieldState(doc: PDFDocument): Map<string, string> {
  const ctx = doc.context, out = new Map<string, string>();
  const val = (o: PDFObject | undefined): string => {
    if (o instanceof PDFRef) { const x = ctx.lookup(o); return x instanceof PDFDict ? `ref ${o.toString()}` : val(x); }
    if (o instanceof PDFString || o instanceof PDFHexString) return `s ${o.decodeText()}`;
    if (o instanceof PDFName) return `n ${o.decodeText()}`;
    if (o instanceof PDFArray) return `[${o.asArray().map(val).join(",")}]`;
    return o === undefined ? "" : String(o);
  };
  // (countersigning review) what a widget draws counts too: its normal appearance, by its object and its bytes
  const look = (w: PDFDict) => { const n = w.lookupMaybe(N("AP"), PDFDict)?.get(N("N")); const x = n instanceof PDFRef ? ctx.lookup(n) : n; return x instanceof PDFRawStream ? `${n}:${x.contents.length}:${x.contents.reduce((h, c) => (h * 31 + c) >>> 0, 7)}` : x === undefined ? "" : String(n); };
  for (const f of fieldsOf(doc)) {
    const kids = f.dict.lookupMaybe(N("Kids"), PDFArray)?.asArray().map((k) => (k instanceof PDFRef ? ctx.lookup(k) : k)).filter((k): k is PDFDict => k instanceof PDFDict) ?? [];
    out.set(f.name, [val(f.dict.get(N("V"))), ...(kids.length ? kids : [f.dict]).map((w) => `${val(w.get(N("AS")))}~${look(w)}`)].join("|"));
  }
  return out;
}
