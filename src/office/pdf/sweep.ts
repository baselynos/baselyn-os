// The last net before a redacted copy is saved (verify.ts): every word searched for and every word taken out from under
// a box must be nowhere in the file, in any form a reader or a tool could find it in. Every object is read for what it
// is:
//  - strings (literal and hex, decoded), names (#xx decoded) and dictionary keys, anywhere;
//  - content streams (pages', forms', patterns', appearances', glyph procedures') through their tokens: the names and
//    strings that aren't the text they draw, comments, inline pictures' dictionaries;
//  - PostScript calculator functions, CMaps (comments, names, strings, the text a code maps to) and XMP (text and
//    attribute values) as text;
//  - a font program through its structure: an sfnt's 'name' records and 'post' glyph names, a CFF's Name INDEX and
//    String INDEX, a Type 1 font's cleartext and its decrypted private part (names, strings, comments, words), then the
//    rest of its bytes byte for byte;
//  - a colour profile's text (desc, text, mluc, dict elements), then the rest of its bytes byte for byte;
//  - a picture (an image XObject, an inline image) this code wrote (images.ts: its samples and nothing else, listed by
//    fingerprint in `ours`) isn't searched: its bytes are colours. Every other picture, and everything else, is: there
//    is no other exemption for bytes this code didn't write (round 14);
//  - any other stream as text and byte for byte.
// Words match under the canonical fold, as whole words in anything read as text (terms.ts); byte for byte, words of four
// characters or more are matched as their bytes (Latin-1, UTF-8, UTF-16 either way round; as typed, upper and lower
// case). The names a format itself defines (the specification's keys and values, glyph names, a CMap's, a Type 1
// font's and PostScript's vocabulary, table tags and type signatures, the predefined CMaps by their exact names) and
// this copy's neutral names are never words. No string is let through by its key (round 15): the only strings not read
// for words are ones this code wrote, each recognised by its value and where it is: the trailer /Info's producer and
// dates (rebuild.ts), a CIDSystemInfo's Registry and Ordering from fontnames.ts's table (allow.ts tableValue), and a
// /DA in the form rebuild.ts writes (its font's name still read).
// Each find names the object it's in; verify.ts refuses the save, or (redact.ts) draws the pages that draw with it as
// pictures. Built from ISO 32000-1 (§7.3 objects, §7.8 content streams, §7.10.5 Type 4 functions, §9.7.5 / §9.10.3
// CMaps, §9.9 embedded font programs, §8.6.5.5 ICCBased, §14.3.2 metadata), the OpenType tables 'name' and 'post'
// (ISO/IEC 14496-22), Adobe TN #5176 (CFF) and the Type 1 font format (eexec), ICC.1 (the profile format), ISO/IEC
// 10918-1 (JPEG markers) and ISO/IEC 15444-1 (JP2 boxes). No DOM.
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { aglExact, daFont, daNormal, fromLatin1, isDict, isName, isStr, parseContent, streamBytes, type Val } from "./content.ts";
import { ALLOW, DEFAULT_SPACES, INLINE_KEYS, INTENTS, NEUTRAL, OWN_INFO, RESERVED_SPACES, tableValue } from "./allow.ts";
import { NEUTRAL_FONT } from "./fontnames.ts";
import { holds, type Matcher } from "./terms.ts";
import { fingerprint } from "./fontscrub.ts";

const N = (s: string) => PDFName.of(s);
// the names ISO 32000 defines: dictionary keys and the values its names take (types, filters, colour spaces,
// encodings, blend modes, actions, annotation and field kinds, border and icon names, layer terms…)
const SPEC = new Set([
  ...Object.values(ALLOW).flatMap((s) => [...s]),
  ..."Type Subtype Parent Kids Count Root Info Size Prev ID Encrypt Pages Page Annots Contents Resources MediaBox CropBox BleedBox TrimBox ArtBox Rotate Group Tabs UserUnit Catalog PageMode PageLayout Outlines PageLabels Nums St P S D R N A C F M T V Q H I L W Rect AP AS MK BS Border CA ca BM IC IT TU TM Ff DV Opt TI MaxLen RV RC DA DS Popup Open Name State StateModel RD Sy OC LI RT LE LL LLE LLO Cap CP CL QuadPoints InkList Vertices NM Subj CreationDate ModDate Title Author Subject Keywords Creator Producer Trapped URI Dest Dests Next First Last Fields DR NeedAppearances SigFlags OCProperties OCGs ON OFF Order BaseState Locked RBGroups Usage View ViewState Event Category Intent Print PrintState Export ExportState Zoom User Language Lang VE OCMD OCG Properties XObject ExtGState ColorSpace Pattern Shading Font ProcSet PDF Text ImageB ImageC ImageI Image Form PS Metadata XML".split(" "),
  ..."Type0 Type1 MMType1 Type3 TrueType CIDFontType0 CIDFontType2 Type1C CIDFontType0C OpenType FontDescriptor Encoding CMap ObjStm XRef Annot Action Mask Transparency Luminosity Alpha Compatible".split(" "),
  ..."ASCIIHexDecode AHx ASCII85Decode A85 LZWDecode LZW FlateDecode Fl RunLengthDecode RL CCITTFaxDecode CCF JBIG2Decode DCTDecode DCT JPXDecode Crypt".split(" "),
  ..."DeviceGray DeviceRGB DeviceCMYK CalGray CalRGB Lab ICCBased Indexed Separation DeviceN NChannel All None G RGB CMYK DefaultGray DefaultRGB DefaultCMYK".split(" "),
  ..."StandardEncoding WinAnsiEncoding MacRomanEncoding MacExpertEncoding PDFDocEncoding Identity-H Identity-V Identity".split(" "),
  ..."Normal Multiply Screen Overlay Darken Lighten ColorDodge ColorBurn HardLight SoftLight Difference Exclusion Hue Saturation Color".split(" "),
  ...[...INTENTS],
  ..."GoTo GoToR GoToE Launch Thread URI Sound Movie Hide Named SubmitForm ResetForm ImportData JavaScript SetOCGState Rendition Trans GoTo3DView NextPage PrevPage FirstPage LastPage XYZ Fit FitH FitV FitR FitB FitBH FitBV".split(" "),
  ..."UseNone UseOutlines UseThumbs FullScreen UseOC UseAttachments SinglePage OneColumn TwoColumnLeft TwoColumnRight TwoPageLeft TwoPageRight".split(" "),
  ..."Link Widget FreeText Line Square Circle Polygon PolyLine Highlight Underline Squiggly StrikeOut Stamp Caret Ink FileAttachment Popup Screen PrinterMark TrapNet Watermark 3D Redact Projection RichMedia Tx Btn Ch Sig".split(" "),
  ..."B U Comment Key Note Help NewParagraph Paragraph Insert Approved Experimental NotApproved AsIs Expired NotForPublicRelease Confidential Final Sold Departmental ForComment TopSecret Draft ForPublicRelease Off On Yes Helv ZaDb".split(" "),
  ..."Square Circle Diamond OpenArrow ClosedArrow Butt ROpenArrow RClosedArrow Slash Design AllOn AnyOn AnyOff AllOff And Or Not Unchanged".split(" "),
  ..."CIDInit ProcSet CMapName CMapType CIDSystemInfo Registry Ordering Supplement UseCMap WMode Adobe UCS UCS2 Japan1 GB1 CNS1 Korea1 KR Identity-UCS Adobe-Identity-UCS Adobe-Identity Adobe-Japan1 Adobe-GB1 Adobe-CNS1 Adobe-Korea1 Adobe-KR".split(" "),
  "RedactionBoxes",
]);
const STD_FONT = /^(Helvetica|Times|Courier|Symbol|ZapfDingbats|Arial|ArialMT|TimesNewRoman|TimesNewRomanPS|CourierNew|CourierNewPS)([-,]?(Bold|Italic|Oblique|Roman|BoldItalic|BoldOblique|MT|PSMT|BoldMT|ItalicMT|BoldItalicMT|PS))*$/;
// the predefined CMaps (§9.7.5.2 Table 118, and the ones Adobe publishes beside them): a CID font's /Encoding names one
// of these exactly, and a reader finds it by that name. A fixed list, never a pattern (round 15: "H" followed by
// anything isn't a CMap's name, it can be a word)
const CMAP_NAMES = new Set([
  ..."GB-EUC GBpc-EUC GBK-EUC GBKp-EUC GBK2K GBT-EUC GBTpc-EUC GBT GB UniGB-UCS2 UniGB-UTF8 UniGB-UTF16 UniGB-UTF32 B5pc HKscs-B5 ETen-B5 ETenms-B5 ETHK-B5 HKdla-B5 HKdlb-B5 HKgccs-B5 HKm314-B5 HKm471-B5 CNS-EUC CNS1 CNS2 B5 UniCNS-UCS2 UniCNS-UTF8 UniCNS-UTF16 UniCNS-UTF32 90ms-RKSJ 90msp-RKSJ 90pv-RKSJ 83pv-RKSJ 78-EUC 78-RKSJ 78ms-RKSJ 78 Add-RKSJ Add EUC Ext-RKSJ Ext NWP RKSJ UniJIS-UCS2 UniJIS-UCS2-HW UniJIS-UTF8 UniJIS-UTF16 UniJIS-UTF32 UniJIS2004-UTF8 UniJIS2004-UTF16 UniJIS2004-UTF32 UniJISPro-UCS2 UniJISPro-UCS2-HW UniJISPro-UTF8 UniJISX0213-UTF32 UniJISX02132004-UTF32 KSC-EUC KSCms-UHC KSCms-UHC-HW KSCpc-EUC KSC UniKS-UCS2 UniKS-UTF8 UniKS-UTF16 UniKS-UTF32 UniAKR-UTF8 UniAKR-UTF16 UniAKR-UTF32 Identity".split(" ").flatMap((b) => [`${b}-H`, `${b}-V`]),
  ..."H V Hankaku Hiragana Katakana Roman WP-Symbol Adobe-Identity-UCS Adobe-Japan1-UCS2 Adobe-GB1-UCS2 Adobe-CNS1-UCS2 Adobe-Korea1-UCS2".split(" "),
]);
// a CMap's PostScript (§9.7.5.4) and a Type 1 font's (the Type 1 font format: its dictionaries' keys and the operators
// its cleartext and private part use)
const CMAP_WORDS = new Set("begincmap endcmap begincodespacerange endcodespacerange beginbfchar endbfchar beginbfrange endbfrange begincidchar endcidchar begincidrange endcidrange beginnotdefchar endnotdefchar beginnotdefrange endnotdefrange usecmap usefont findresource defineresource begin end def dict pop currentdict CMapName CMap".split(" "));
const T1_WORDS = new Set([
  ..."FontInfo FontName Encoding PaintType FontType FontMatrix FontBBox UniqueID Metrics Metrics2 CDevProc StrokeWidth Private CharStrings version Notice FullName FamilyName Weight ItalicAngle isFixedPitch UnderlinePosition UnderlineThickness BlueValues OtherBlues FamilyBlues FamilyOtherBlues BlueScale BlueShift BlueFuzz StdHW StdVW StemSnapH StemSnapV ForceBold ForceBoldThreshold LanguageGroup password lenIV MinFeature RndStemUp Subrs OtherSubrs XUID ExpansionFactor RD ND NP WeightVector BlendDesignPositions BlendDesignMap BlendAxisTypes Blend FSType".split(" "),
  ..."dict begin end def put get dup exch pop index readonly noaccess executeonly currentdict currentfile eexec closefile definefont known array string for if ifelse not mark cleartomark systemdict userdict internaldict FontDirectory findfont StandardEncoding ISOLatin1Encoding true false bind load exec copy roll ge le eq ne and or where gt lt sub add mul div exp cvx cvn cvi cvr length getinterval putinterval forall repeat loop exit store save restore type xcheck setcachedevice setcharwidth stopped errordict maxlength abs neg round truncate ceiling floor sqrt print token anchorsearch search bitshift begin".split(" "),
]);
/** A glyph name that's never a word (content.ts aglExact). */
const glyphName = aglExact;
/** A name that's never a word of the document: the specification's own, a neutral one this copy gave, a standard font,
 *  a predefined CMap, a glyph or colorant name a font or colour space needs. */
function spec(name: string, key: string): boolean {
  if (SPEC.has(name) || NEUTRAL.test(name) || name === "R0" || DEFAULT_SPACES.has(name) || RESERVED_SPACES.has(name) || NEUTRAL_FONT.test(name) || STD_FONT.test(name) || CMAP_NAMES.has(name)) return true;
  if (/^On\d+$/.test(name)) return true; // (a check box state the copy renamed)
  if (key === "Differences" || key === "CharProcs") return glyphName(name);
  if (key === "BaseFont" || key === "FontName") return NEUTRAL_FONT.test(name.replace(/^[A-Z]{6}\+/, "")) || STD_FONT.test(name.replace(/^[A-Z]{6}\+/, ""));
  return false;
}

const TEXT_OPS = new Set(["Tj", "TJ", "'", "\""]);
const PS_OPS = new Set(["abs", "add", "atan", "ceiling", "cos", "cvi", "cvr", "div", "exp", "floor", "idiv", "ln", "log", "mod", "mul", "neg", "round", "sin", "sqrt", "sub", "truncate", "and", "bitshift", "eq", "false", "ge", "gt", "le", "lt", "ne", "not", "or", "true", "xor", "if", "ifelse", "copy", "dup", "exch", "index", "pop", "roll"]);
const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const utf16 = (b: Uint8Array) => { let t = ""; for (let i = 0; i + 1 < b.length; i += 2) t += String.fromCharCode((b[i] << 8) | b[i + 1]); return t; };

/** Where a word was found: the object (null: the trailer's document properties) and what in it. */
export type Swept = { ref: PDFRef | null; where: string };
/** A stretch of bytes not matched byte for byte (it's read for what it is instead), [from, to). */
type Span = [number, number];
/** What a structured payload holds: the text in it (each piece read as words), the names in it that are glyph names
 *  when they're anything (`glyphs`), and the stretches read that way (the rest is matched byte for byte). */
type Read = { texts: string[]; glyphs: string[]; skip: Span[] };

/** Look for the words everywhere (see the top). `typed`: the words searched for; `taken`: the words taken out from
 *  under the boxes; `binary`: the words of 4 characters or more, for byte-for-byte search.
 *
 *  Every exemption, and who wrote what it lets through (round 15 audit; nothing copied from the input is exempt):
 *  - strings: the trailer /Info's Producer, CreationDate and ModDate (rebuild.ts: this OS's name, the time of the
 *    save), a CIDSystemInfo's Registry and Ordering only with the values fontnames.ts writes from allow.ts COLLECTIONS,
 *    and a /DA only in the form rebuild.ts writes (content.ts daNormal: a /DA's own operators and numbers; its font's
 *    name is still read). Dates anywhere else are written again from their numbers (rebuild.ts pdfDate) and read here;
 *  - names: the format's own vocabulary (ISO 32000 keys and values, the predefined CMaps by their exact names, the
 *    standard 14 fonts, exactly standard glyph names) and the names this code gives (R1… resources, F1… fonts, On1…
 *    check box states, g1… glyphs): `spec`;
 *  - content streams: the strings a text operator draws (the page's own text: the cut takes what's under a box and
 *    verify.ts reads every page's text against the boxes and the searched words); everything else in content is read;
 *  - pictures, inline ones too, whose bytes this code wrote from their samples (images.ts, by fingerprint in `ours`);
 *  - the packing of the file (object streams, cross-reference streams: pdf-lib wrote them; the objects they hold are
 *    read one by one);
 *  - inside a CMap, a font program, a calculator function and a colour profile: their formats' vocabulary and
 *    structure (CMAP_WORDS, T1_WORDS, PS_OPS, table directories, headers); their text is read, the rest byte for byte. */
export function sweep(doc: PDFDocument, typed: Matcher, taken: Matcher, binary: string[], ours: Set<string> = new Set()): Swept[] {
  if (typed.empty && taken.empty) return [];
  const ctx = doc.context, deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const words = (s: string, uri = false) => !!s && (holds(typed, s, uri) || holds(taken, s, uri));
  const pats = patterns(binary), bytesHold = (b: Uint8Array, skip: Span[] = []) => !!pats.length && segments(b, skip).some((s) => pats.some((p) => find(s, p) >= 0));
  const out: Swept[] = [], seen = new Set<string>();
  let ref: PDFRef | null = null, label = "", infoNow = false; // (infoNow: the object being read is the trailer's /Info)
  const hit = (what: string) => { const k = `${label}|${what}`; if (!seen.has(k)) { seen.add(k); out.push({ ref, where: `${label} (${what})` }); } };
  // which streams are what: content (pages', forms', appearances', glyph procedures'), CMaps, font programs, pictures'
  // own data
  const content = new Set<PDFObject>(), cmaps = new Set<PDFObject>(), programs = new Map<PDFObject, string>(), pixels = new Set<PDFObject>();
  const addContent = (o: PDFObject | undefined) => { const s = deref(o); if (s instanceof PDFStream) content.add(s); };
  for (const p of doc.getPages()) { const c = deref(p.node.get(N("Contents"))); for (const r of c instanceof PDFArray ? c.asArray() : [c]) addContent(r); }
  const classify = (d: PDFDict, depth: number): void => { // (each dictionary, direct ones inside others too)
    if (depth > 8) return;
    for (const k of ["ToUnicode", "UseCMap"]) { const s = deref(d.get(N(k))); if (s instanceof PDFStream) cmaps.add(s); }
    const enc = deref(d.get(N("Encoding"))); if (enc instanceof PDFStream) cmaps.add(enc);
    const cp = deref(d.get(N("CharProcs"))); if (cp instanceof PDFDict) for (const [, v] of cp.entries()) addContent(v);
    const ap = deref(d.get(N("AP"))); if (ap instanceof PDFDict) for (const k of ["N", "R", "D"]) { const v = deref(ap.get(N(k))); if (v instanceof PDFStream) content.add(v); else if (v instanceof PDFDict) for (const [, s] of v.entries()) addContent(s); }
    for (const k of ["FontFile", "FontFile2", "FontFile3"]) { const s = deref(d.get(N(k))); if (s instanceof PDFStream) programs.set(s, k); }
    const g = deref(d.get(N("JBIG2Globals"))); if (g) pixels.add(g);
    for (const [, v] of d.entries()) { if (v instanceof PDFDict) classify(v, depth + 1); else if (v instanceof PDFArray) for (const x of v.asArray()) if (x instanceof PDFDict) classify(x, depth + 1); }
  };
  for (const [, o] of ctx.enumerateIndirectObjects()) { const d = o instanceof PDFDict ? o : o instanceof PDFStream ? o.dict : null; if (d) classify(d, 0); }
  // what isn't a stream: strings, names and keys, at any depth
  const visit = (o: PDFObject | undefined, key: string, depth: number, map: boolean): void => {
    if (o === undefined || depth > 48 || o instanceof PDFRef) return;
    if (o instanceof PDFString || o instanceof PDFHexString) {
      const t = o.decodeText();
      // the only strings let through, each by its value and where it is, and each one this code wrote (round 15):
      if (infoNow && depth === 1 && OWN_INFO.has(key)) return; // the trailer /Info's producer and dates (rebuild.ts writes them: this OS's name, the time of the save)
      if (tableValue(key, t)) return; // a CIDSystemInfo's Registry and Ordering from fontnames.ts's table
      if (key === "DA" && daNormal(t) === t) { const f = daFont(t); if (f && !spec(f.name, "") && words(f.name)) hit(`the font a default appearance names, /${f.name}`); return; } // a /DA as rebuild.ts writes it (content.ts daNormal: a /DA's own operators and numbers), its font's name read for words
      if (words(t, key === "URI")) hit(`a string under /${key || "…"}`);
      return;
    }
    if (o instanceof PDFName) { const n = o.decodeText(); if (!spec(n, key) && words(n)) hit(`the name /${n}`); return; }
    if (o instanceof PDFArray) { for (const x of o.asArray()) visit(x, key, depth + 1, false); return; }
    const d = o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : null;
    if (!d) return;
    for (const [k, v] of d.entries()) {
      const kn = k.decodeText();
      if (!spec(kn, map ? key : "") && words(kn)) hit(`the key /${kn}`);
      visit(v, kn, depth + 1, ["Font", "XObject", "ExtGState", "ColorSpace", "Pattern", "Shading", "Properties", "CharProcs", "N", "R", "D", "FD", "Colorants"].includes(kn) && !(v instanceof PDFStream));
    }
  };
  // a value inside content: its names and strings, at any depth
  const inside = (v: Val, what: string, depth: number): void => {
    if (depth > 16) return;
    if (isName(v)) { if (!spec(v.n, "") && words(v.n)) hit(what); }
    else if (isStr(v)) { if (words(fromLatin1(v.s))) hit(what); }
    else if (Array.isArray(v)) for (const x of v) inside(x, what, depth + 1);
    else if (isDict(v)) for (const [k, x] of Object.entries(v.d)) { if (!spec(k, "") && !INLINE_KEYS.has(k) && words(k)) hit(what); inside(x, what, depth + 1); }
  };
  const read = (r: Read, what: string) => { if (r.texts.some((t) => words(t)) || r.glyphs.some((g) => !glyphName(g) && !spec(g, "") && words(g))) hit(what); };
  const info = ctx.trailerInfo.Info;
  const all: [PDFRef | null, PDFObject | undefined][] = [...ctx.enumerateIndirectObjects(), ...(info instanceof PDFRef ? [] : [[null, info] as [null, PDFObject | undefined]])];
  const infoObj = info instanceof PDFRef ? ctx.lookup(info) : info;
  for (const [r, o] of all) {
    ref = r; label = r ? `object ${r.toString()}` : "the document's properties"; infoNow = o === infoObj;
    if (o instanceof PDFStream && (o.dict.get(N("Type")) === N("ObjStm") || o.dict.get(N("Type")) === N("XRef"))) continue; // (what an object stream holds is read as the objects it holds)
    visit(o, "", 0, false);
    if (!(o instanceof PDFStream)) continue;
    const d = o.dict, stored = o instanceof PDFRawStream ? o.contents : (o as unknown as { getContents(): Uint8Array }).getContents();
    const data = streamBytes(o);
    const sub = d.get(N("Subtype")), ft = d.lookup(N("FunctionType")), f = d.lookup(N("Filter")), filters = f instanceof PDFArray ? f.asArray() : f ? [f] : [];
    void filters;
    if (sub === N("Image") || pixels.has(o)) { // a picture: only one this code wrote (its samples alone) isn't searched
      if (ours.has(fingerprint(data ?? stored))) continue;
      if (bytesHold(stored) || (data && bytesHold(data))) hit("a picture's bytes");
      continue;
    }
    if (!data) { if (bytesHold(stored)) hit("its bytes, which couldn't be decoded"); continue; }
    if (content.has(o) || sub === N("Form") || (d.lookup(N("PatternType")) as PDFNumber | undefined)?.asNumber?.() === 1) { // content: what it draws is the page's own; everything else is read
      const ops = parseContent(data), text = fromLatin1(data).split(""), mine = ours.has(fingerprint(data)); // (content this code wrote: its inline pictures are samples it wrote)
      for (const op of ops) {
        for (let k = op.start; k < op.end && k < text.length; k++) text[k] = " ";
        if (TEXT_OPS.has(op.op)) continue;
        for (const a of op.args) inside(a, "content", 0);
        if (op.image) for (const [k, v] of Object.entries(op.image.dict.d)) { if (!INLINE_KEYS.has(k) && !spec(k, "") && words(k)) hit("an inline picture's dictionary"); inside(v, "an inline picture's dictionary", 0); }
        if (op.image && !mine) { const dec = inlineDecoded(ctx, op); if (bytesHold(op.image.data) || (dec && bytesHold(dec))) hit("an inline picture's bytes"); }
      }
      if (words(text.join("").replace(/\s+/g, " "))) hit("a comment in content"); // (what's left between the operators: comments)
      continue;
    }
    if (ft instanceof PDFNumber && ft.asNumber() === 4) { // a calculator function: anything but numbers, braces and its operators
      const t = fromLatin1(data), comments = (t.match(/%[^\r\n]*/g) ?? []).join(" "), rest = (t.replace(/%[^\r\n]*/g, " ").match(/[^\s{}]+/g) ?? []).filter((x) => !PS_OPS.has(x) && !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(x)).join(" ");
      if (words(comments) || words(rest)) hit("a function's program");
      continue;
    }
    if (cmaps.has(o) || d.get(N("Type")) === N("CMap")) { read(cmapRead(data), "a CMap"); continue; }
    if (d.get(N("Type")) === N("Metadata") || sub === N("XML")) { if (xmlRead(fromLatin1(data)).some((t) => words(t))) hit("XMP"); continue; }
    const kind = programs.get(o);
    if (kind) { // a font program: what it says about itself, then the rest of its bytes
      const l1 = d.lookup(N("Length1")), r2 = kind === "FontFile" ? type1Read(data, l1 instanceof PDFNumber ? l1.asNumber() : 0) : sfntRead(data) ?? cffRead(data, 0);
      if (r2) read(r2, "a font program's own names and strings");
      if (bytesHold(data, r2?.skip ?? [])) hit("a font program's bytes");
      continue;
    }
    const icc = iccRead(data);
    if (icc) { read(icc, "a colour profile's text"); if (bytesHold(data, icc.skip)) hit("a colour profile's bytes"); continue; }
    if (words(fromLatin1(data)) || bytesHold(data)) hit("a stream");
  }
  return out;
}

/** An inline picture's data with its filters undone (those this code reads), or null. */
function inlineDecoded(ctx: PDFDocument["context"], op: { image?: { dict: { d: Record<string, Val> }; data: Uint8Array } }): Uint8Array | null {
  const d = op.image?.dict.d, f = d?.F ?? d?.Filter;
  if (!op.image || f === undefined) return null;
  const names = (Array.isArray(f) ? f : [f]).map((x) => (isName(x) ? ({ AHx: "ASCIIHexDecode", A85: "ASCII85Decode", LZW: "LZWDecode", Fl: "FlateDecode", RL: "RunLengthDecode" } as Record<string, string>)[x.n] ?? x.n : ""));
  try { return streamBytes(PDFRawStream.of(ctx.obj({ Filter: names.map((n) => PDFName.of(n)) }) as PDFDict, op.image.data)); } catch { return null; }
}
/** The byte forms of the words: Latin-1 (when every character fits), UTF-8 (when one doesn't), UTF-16 big- and
 *  little-endian; each as typed, upper case and lower case. */
function patterns(list: string[]): Uint8Array[] {
  const out = new Map<string, Uint8Array>(), add = (b: Uint8Array) => { if (b.length >= 4) out.set(Array.from(b).join(","), b); };
  for (const w of list) for (const v of new Set([w, w.toUpperCase(), w.toLowerCase()])) {
    const cps = Array.from(v, (ch) => ch.codePointAt(0)!);
    if (cps.every((c) => c < 256)) add(Uint8Array.from(cps));
    if (cps.some((c) => c >= 128)) add(new TextEncoder().encode(v));
    const be: number[] = [], le: number[] = [];
    for (let k = 0; k < v.length; k++) { const c = v.charCodeAt(k); be.push(c >> 8, c & 255); le.push(c & 255, c >> 8); }
    add(Uint8Array.from(be)); add(Uint8Array.from(le));
  }
  return [...out.values()];
}
/** `b` without the spans `skip`: the stretches between them. */
function segments(b: Uint8Array, skip: Span[]): Uint8Array[] {
  const s = skip.map(([a, z]) => [Math.max(0, a), Math.min(b.length, z)] as Span).filter(([a, z]) => z > a).sort((x, y) => x[0] - y[0]), out: Uint8Array[] = [];
  let at = 0;
  for (const [a, z] of s) { if (a > at) out.push(b.subarray(at, a)); at = Math.max(at, z); }
  if (at < b.length) out.push(b.subarray(at));
  return out;
}
/** Where `needle` first appears in `hay`, or -1. */
function find(hay: Uint8Array, needle: Uint8Array): number {
  if (!needle.length || needle.length > hay.length) return -1;
  const first = needle[0];
  for (let i = hay.indexOf(first); i >= 0 && i <= hay.length - needle.length; i = hay.indexOf(first, i + 1)) { let k = 1; while (k < needle.length && hay[i + k] === needle[k]) k++; if (k === needle.length) return i; }
  return -1;
}

/** A CFF INDEX at `at`: each item's [start, end) and where the INDEX ends; null when it doesn't read. */
function cffIndex(b: Uint8Array, at: number): { items: Span[]; end: number } | null {
  if (at + 2 > b.length) return null;
  const count = u16(b, at);
  if (!count) return { items: [], end: at + 2 };
  const size = b[at + 2], base = at + 3 + (count + 1) * size - 1, off = (k: number) => { let v = 0; for (let j = 0; j < size; j++) v = v * 256 + b[at + 3 + k * size + j]; return v; };
  if (size < 1 || size > 4 || at + 3 + (count + 1) * size > b.length) return null;
  const items: Span[] = [];
  for (let k = 0; k < count; k++) items.push([base + off(k), base + off(k + 1)]);
  const end = base + off(count);
  return end <= b.length ? { items, end } : null;
}
/** A CFF (at `base` in `b`): its Name INDEX and String INDEX (glyph names and anything else). */
function cffRead(b: Uint8Array, base: number): Read | null {
  if (base + 4 > b.length || b[base] !== 1) return null;
  const names = cffIndex(b, base + b[base + 2]), top = names && cffIndex(b, names.end), strings = top && cffIndex(b, top.end);
  if (!names || !top || !strings) return null;
  return { texts: names.items.map(([a, z]) => fromLatin1(b.subarray(a, z))), glyphs: strings.items.map(([a, z]) => fromLatin1(b.subarray(a, z))), skip: [[base + b[base + 2], names.end], [top.end, strings.end]] };
}
/** An sfnt: its 'name' records, its 'post' glyph names, its CFF's names and strings; its table directory is tags. */
function sfntRead(b: Uint8Array): Read | null {
  if (b.length < 12) return null;
  const flavor = u32(b, 0);
  if (flavor !== 0x00010000 && flavor !== 0x74727565 && flavor !== 0x4f54544f) return null;
  const n = u16(b, 4), r: Read = { texts: [], glyphs: [], skip: [[0, 12 + 16 * n]] };
  for (let i = 0; i < n && 12 + 16 * i + 16 <= b.length; i++) {
    const o = 12 + 16 * i, tag = fromLatin1(b.subarray(o, o + 4)), off = u32(b, o + 8), len = u32(b, o + 12);
    if (off + len > b.length) return null;
    const t = b.subarray(off, off + len);
    if (tag === "name" && len >= 6) {
      r.skip.push([off, off + len]);
      const count = u16(t, 2), store = u16(t, 4);
      for (let k = 0; k < count && 6 + 12 * k + 12 <= len; k++) { const q = 6 + 12 * k, plat = u16(t, q), l = u16(t, q + 8), so = u16(t, q + 10), s = t.subarray(store + so, store + so + l); r.texts.push(plat === 0 || plat === 3 ? utf16(s) : fromLatin1(s)); }
    } else if (tag === "post" && len >= 32) {
      r.skip.push([off, off + len]);
      if (u32(t, 0) === 0x00020000 && len >= 34) { const ng = u16(t, 32); for (let p = 34 + 2 * ng; p < len;) { const l = t[p]; r.glyphs.push(fromLatin1(t.subarray(p + 1, p + 1 + l))); p += 1 + l; } }
    } else if (tag === "CFF ") { const c = cffRead(b, off); if (c) { r.texts.push(...c.texts); r.glyphs.push(...c.glyphs); r.skip.push(...c.skip); } }
  }
  return r;
}
/** A Type 1 program: its cleartext's comments, strings, names and words, and the same in its private part (decrypted;
 *  the charstrings in it are skipped); the cleartext is read that way, the encrypted part matched byte for byte as
 *  stored. */
function type1Read(b: Uint8Array, len1: number): Read | null {
  if (len1 <= 0 || len1 > b.length) return null;
  const r: Read = { texts: [], glyphs: [], skip: [[0, len1]] };
  const clear = fromLatin1(b.subarray(0, len1)), first = /^%!(PS-AdobeFont|FontType1)-[\d.]+:\s*(\S+)/.exec(clear);
  if (first) r.glyphs.push(first[2]); // (the header line: its kind is the format's, its name is checked as a name)
  tokens(first ? clear.slice(first[0].length) : clear, r);
  let enc = b.subarray(len1);
  if (enc.length >= 4 && [0, 1, 2, 3].every((k) => /[0-9A-Fa-f]/.test(String.fromCharCode(enc[k])))) { const h = fromLatin1(enc).replace(/[^0-9A-Fa-f]/g, ""); enc = Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16)); }
  let key = 55665;
  const plain = new Uint8Array(enc.length);
  for (let k = 0; k < enc.length; k++) { plain[k] = enc[k] ^ (key >> 8); key = ((enc[k] + key) * 52845 + 22719) & 0xffff; }
  tokens(fromLatin1(plain.subarray(4)), r);
  return r;
}
/** A PostScript literal string at `i` (its opening parenthesis), decoded: \n \r \t \b \f, \( \) \\, octal \ddd,
 *  a backslash before a line break dropped, balanced parentheses kept. Returns it and where it ends. */
function psString(s: string, i: number): [string, number] {
  let depth = 0, j = i, t = "";
  for (; j < s.length; j++) {
    const c = s[j];
    if (c === "\\") {
      const e = s[++j] ?? "";
      if (/[0-7]/.test(e)) { let v = e; while (v.length < 3 && /[0-7]/.test(s[j + 1] ?? "")) v += s[++j]; t += String.fromCharCode(parseInt(v, 8) & 255); }
      else if (e === "\r") { if (s[j + 1] === "\n") j++; }
      else if (e !== "\n") t += ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" } as Record<string, string>)[e] ?? e;
      continue;
    }
    if (c === "(") { if (depth++) t += c; continue; }
    if (c === ")") { if (--depth === 0) break; t += c; continue; }
    t += c;
  }
  return [t, j + 1];
}
/** PostScript tokens: comments, strings (decoded, hex ones too) and words to `texts`, names to `glyphs` (checked as
 *  names); a number before RD or -| is the length of binary data, skipped. */
function tokens(s: string, r: Read): void {
  let prev = "";
  for (let i = 0; i < s.length;) {
    const ch = s[i];
    if (/\s/.test(ch) || ch === "[" || ch === "]" || ch === "{" || ch === "}") { i++; continue; }
    if (ch === "%") { const e = s.slice(i).search(/[\r\n]/); const c = e < 0 ? s.slice(i) : s.slice(i, i + e); r.texts.push(c.slice(1)); i += c.length; continue; }
    if (ch === "(") { const [t, end] = psString(s, i); r.texts.push(t); i = end; continue; }
    if (ch === "<") { const e = s.indexOf(">", i), h = s.slice(i + 1, e < 0 ? s.length : e).replace(/\s/g, ""); if (/^[0-9A-Fa-f]*$/.test(h)) r.texts.push(fromLatin1(Uint8Array.from((h.length % 2 ? `${h}0` : h).match(/../g) ?? [], (x) => parseInt(x, 16)))); i = e < 0 ? s.length : e + 1; continue; } // (a hex string, decoded)
    const m = /^\/?[^\s/[\]()<>{}%]*/.exec(s.slice(i, i + 256))![0] || ch;
    i += m.length;
    if (m.startsWith("/")) { const nm = m.slice(1); if (nm && !T1_WORDS.has(nm)) r.glyphs.push(nm); prev = m; continue; }
    if ((m === "RD" || m === "-|") && /^\d+$/.test(prev)) { i += 1 + Number(prev); prev = ""; continue; }
    if (/^[A-Za-z]/.test(m) && !T1_WORDS.has(m)) r.texts.push(m);
    prev = m;
  }
}
/** A CMap: its comments, its names (but its own vocabulary and predefined CMaps' names), its strings, its words, and
 *  the text each code maps to when that's more than one character. */
function cmapRead(b: Uint8Array): Read {
  const t = fromLatin1(b), r: Read = { texts: [], glyphs: [], skip: [] };
  for (const m of t.matchAll(/%([^\r\n]*)/g)) r.texts.push(m[1]);
  const body = t.replace(/%[^\r\n]*/g, " ");
  for (const m of body.matchAll(/\(((?:\\.|[^\\)])*)\)/g)) if (!SPEC.has(m[1])) r.texts.push(m[1]);
  for (const m of body.matchAll(/<([0-9A-Fa-f\s]*)>/g)) { const h = m[1].replace(/\s/g, ""); if (h.length >= 8 && h.length % 4 === 0) r.texts.push(utf16(Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16)))); }
  const bare = body.replace(/\(((?:\\.|[^\\)])*)\)|<[^>]*>/g, " ");
  for (const m of bare.matchAll(/\/([^\s/[\]()<>{}%]+)/g)) if (!spec(m[1], "") && !CMAP_WORDS.has(m[1])) r.texts.push(m[1]);
  for (const m of bare.replace(/\/[^\s/[\]()<>{}%]+/g, " ").matchAll(/[A-Za-z][^\s/[\]()<>{}%]*/g)) if (!CMAP_WORDS.has(m[0]) && !SPEC.has(m[0])) r.texts.push(m[0]);
  return r;
}
/** XML (XMP): its text, its attribute values (but namespace names) and its comments; element and attribute names are
 *  the schema's. */
function xmlRead(t: string): string[] {
  const out: string[] = [];
  for (const m of t.matchAll(/<!--([\s\S]*?)-->/g)) out.push(m[1]);
  const s = t.replace(/<!--[\s\S]*?-->/g, " ").replace(/<\?[\s\S]*?\?>/g, " ");
  for (const m of s.matchAll(/<[^>]*>/g)) for (const a of m[0].matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) if (!/^xmlns(:|$)/.test(a[1])) out.push(a[3] ?? a[4] ?? "");
  out.push(s.replace(/<[^>]*>/g, " "));
  return out.map((x) => x.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d))).replace(/&amp;/g, "&"));
}
/** An ICC profile (ICC.1: 'acsp' at byte 36): the text of its desc, text, mluc and dict elements; its header, tag
 *  table and each element's type signature are the format's. Null when it isn't one. */
export function iccRead(b: Uint8Array): Read | null {
  if (b.length < 132 || fromLatin1(b.subarray(36, 40)) !== "acsp") return null;
  const n = u32(b, 128);
  if (132 + 12 * n > b.length) return null;
  const r: Read = { texts: [], glyphs: [], skip: [[0, 132 + 12 * n]] };
  for (let k = 0; k < n; k++) {
    const o = 132 + 12 * k, off = u32(b, o + 4), len = u32(b, o + 8);
    if (off + len > b.length || len < 8) continue;
    const e = b.subarray(off, off + len), type = fromLatin1(e.subarray(0, 4));
    r.skip.push([off, off + 8]);
    try {
      if (type === "desc") { r.skip.push([off, off + len]); const c = u32(e, 8); r.texts.push(fromLatin1(e.subarray(12, 12 + c))); const p = 12 + c, uc = p + 8 <= len ? u32(e, p + 4) : 0; r.texts.push(utf16(e.subarray(p + 8, p + 8 + 2 * uc))); const q = p + 8 + 2 * uc; if (q + 3 <= len) r.texts.push(fromLatin1(e.subarray(q + 3, q + 3 + e[q + 2]))); }
      else if (type === "text") { r.skip.push([off, off + len]); r.texts.push(fromLatin1(e.subarray(8))); }
      else if (type === "mluc") { r.skip.push([off, off + len]); const m = u32(e, 8), size = u32(e, 12); for (let j = 0; j < m; j++) { const q = 16 + j * size, l = u32(e, q + 4), so = u32(e, q + 8); r.texts.push(utf16(e.subarray(so, so + l))); } }
      else if (type === "dict") { r.skip.push([off, off + len]); r.texts.push(utf16(e.subarray(16)), fromLatin1(e.subarray(16))); }
      else if (type === "sig ") r.skip.push([off, off + 12]);
    } catch { r.skip.push([off, off + len]); r.texts.push(fromLatin1(e)); }
  }
  return r;
}
