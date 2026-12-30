// What a flattened redacted copy keeps of each object a page draws with: for every kind of resource, only the keys
// ISO 32000-1 says a reader needs to draw it, and what each key's value is in turn. The rebuild copies by these lists
// (rebuild.ts, flattened copy) and the check refuses anything outside them (verify.ts). Everything else (a /Name, an
// image's /ID, /Metadata, /OPI, /PieceInfo, /StructParent, /Alternates, a font descriptor's /CharSet, vendor keys…) is
// left behind. Built from §8.9.5 Table 89 (images), §8.10.1 Table 95 (forms), §11.6.6 Table 147 (groups), §9.6–9.8
// Tables 111, 112, 117, 119, 121–124 (fonts, descriptors, CIDSystemInfo, encodings, CMaps), §8.4.5 Table 58 (graphics
// states), §11.6.5 Table 144 (soft masks), §8.7.3 Tables 75–84 (patterns, shadings), §7.10 Tables 38–41 (functions),
// §8.6.5–8.6.6 (colour spaces), §7.4 Tables 8, 11, 12, 13, 16 (filter parameters).
import { PDFArray, PDFName, PDFNumber, PDFStream, type PDFDict, type PDFObject } from "@cantoo/pdf-lib";

const N = (s: string) => PDFName.of(s);
/** What a value is, for copying it and for checking it. "plain": numbers, names, strings, booleans and arrays of them
 *  only (a matrix, /Widths, /Differences, a dash…). "content": a content stream (a form's, a pattern's, a glyph
 *  procedure's), written again from its tokens. A key whose value is a map of names (Font, XObject…) is "map:<kind>". */
export type Hint =
  | "plain" | "font" | "xobject" | "extgstate" | "colorspace" | "pattern" | "shading" | "function" | "functions" | "smask" | "group"
  | "descriptor" | "encoding" | "cmap" | "cidsysteminfo" | "fontfile" | "stream" | "decodeparms" | "fd" | "style" | "attrs" | "process" | "colorants"
  | "mask" | "fonts" | "csdict" | "resources" | "charprocs" | "transfer" | "image" | "icc" | "content";
/** The kind a dictionary or stream with this hint is, from its own entries (null: nothing a flattened copy keeps). */
export function kindOf(hint: Hint, o: PDFDict | PDFStream): string | null {
  const d = o instanceof PDFStream ? o.dict : o, sub = d.get(N("Subtype")), t = (k: string) => { const v = d.get(N(k)); return v instanceof PDFNumber ? v.asNumber() : undefined; };
  switch (hint) {
    case "font": return sub === N("Type0") ? "font0" : sub === N("Type3") ? "font3" : sub === N("CIDFontType0") || sub === N("CIDFontType2") ? "cidfont" : "font1";
    case "xobject": return sub === N("Image") ? "image" : sub === N("Form") ? "form" : null; // (a PostScript XObject draws nothing)
    case "image": case "mask": return o instanceof PDFStream ? "image" : null;
    case "pattern": return t("PatternType") === 1 ? "pattern1" : t("PatternType") === 2 ? "pattern2" : null;
    case "smask": return d.has(N("G")) ? "smask" : null;
    case "function": case "functions": case "transfer": return o instanceof PDFStream || d.has(N("FunctionType")) ? "function" : null;
    case "colorspace": return null; // (a colour space is a name or an array: see childOf)
    default: return hint;
  }
}
const STREAM = ["Length", "Filter", "DecodeParms"];
/** The keys each kind keeps. */
export const ALLOW: Record<string, Set<string>> = Object.fromEntries(Object.entries({
  image: [...STREAM, "Type", "Subtype", "Width", "Height", "ColorSpace", "BitsPerComponent", "Intent", "ImageMask", "Mask", "Decode", "Interpolate", "SMask", "SMaskInData", "Matte"],
  form: [...STREAM, "Type", "Subtype", "FormType", "BBox", "Matrix", "Resources", "Group"],
  group: ["Type", "S", "CS", "I", "K"],
  font1: ["Type", "Subtype", "BaseFont", "FirstChar", "LastChar", "Widths", "FontDescriptor", "Encoding", "ToUnicode"],
  font3: ["Type", "Subtype", "FontBBox", "FontMatrix", "CharProcs", "Encoding", "FirstChar", "LastChar", "Widths", "FontDescriptor", "Resources", "ToUnicode"],
  font0: ["Type", "Subtype", "BaseFont", "Encoding", "DescendantFonts", "ToUnicode"],
  cidfont: ["Type", "Subtype", "BaseFont", "CIDSystemInfo", "FontDescriptor", "DW", "W", "DW2", "W2", "CIDToGIDMap"],
  descriptor: ["Type", "FontName", "FontFamily", "FontStretch", "FontWeight", "Flags", "FontBBox", "ItalicAngle", "Ascent", "Descent", "Leading", "CapHeight", "XHeight", "StemV", "StemH", "AvgWidth", "MaxWidth", "MissingWidth", "FontFile", "FontFile2", "FontFile3", "Style", "FD"],
  style: ["Panose"],
  encoding: ["Type", "BaseEncoding", "Differences"],
  cmap: [...STREAM, "Type", "CMapName", "CIDSystemInfo", "WMode", "UseCMap"],
  cidsysteminfo: ["Registry", "Ordering", "Supplement"],
  fontfile: [...STREAM, "Length1", "Length2", "Length3", "Subtype"],
  stream: STREAM,
  content: STREAM,
  extgstate: ["Type", "LW", "LC", "LJ", "ML", "D", "RI", "OP", "op", "OPM", "Font", "BG", "BG2", "UCR", "UCR2", "TR", "TR2", "FL", "SM", "SA", "BM", "SMask", "CA", "ca", "AIS", "TK", "UseBlackPtComp"],
  smask: ["Type", "S", "G", "BC", "TR"],
  pattern1: [...STREAM, "Type", "PatternType", "PaintType", "TilingType", "BBox", "XStep", "YStep", "Resources", "Matrix"],
  pattern2: ["Type", "PatternType", "Shading", "Matrix", "ExtGState"],
  shading: [...STREAM, "ShadingType", "ColorSpace", "Background", "BBox", "AntiAlias", "Domain", "Coords", "Matrix", "Function", "Extend", "BitsPerCoordinate", "BitsPerComponent", "BitsPerFlag", "Decode", "VerticesPerRow"],
  function: [...STREAM, "FunctionType", "Domain", "Range", "Size", "BitsPerSample", "Order", "Encode", "Decode", "C0", "C1", "N", "Functions", "Bounds"],
  decodeparms: ["Predictor", "Colors", "BitsPerComponent", "Columns", "EarlyChange", "K", "EndOfLine", "EncodedByteAlign", "Rows", "EndOfBlock", "BlackIs1", "DamagedRowsBeforeError", "JBIG2Globals", "ColorTransform"],
  icc: [...STREAM, "N", "Alternate", "Range"],
  csdict: ["WhitePoint", "BlackPoint", "Gamma", "Matrix", "Range"],
  attrs: ["Subtype", "Colorants", "Process"],
  process: ["ColorSpace", "Components"],
}).map(([k, v]) => [k, new Set(v)]));
/** The resource kinds a resources dictionary keeps, and what each entry is (Properties never: a flattened copy has no
 *  marked content left to name one; ProcSet is obsolete). */
export const RES_HINT: Record<string, Hint> = { Font: "font", XObject: "xobject", ExtGState: "extgstate", ColorSpace: "colorspace", Pattern: "pattern", Shading: "shading" };
/** What a key's value is, inside an object of this kind. Undefined: "plain". */
const CHILD: Record<string, Record<string, Hint>> = {
  image: { ColorSpace: "colorspace", Mask: "mask", SMask: "image", DecodeParms: "decodeparms" },
  form: { Resources: "resources", Group: "group", DecodeParms: "decodeparms" },
  group: { CS: "colorspace" },
  font1: { FontDescriptor: "descriptor", Encoding: "encoding", ToUnicode: "cmap" },
  font3: { CharProcs: "charprocs", Encoding: "encoding", FontDescriptor: "descriptor", Resources: "resources", ToUnicode: "cmap" },
  font0: { Encoding: "cmap", DescendantFonts: "font", ToUnicode: "cmap" },
  cidfont: { CIDSystemInfo: "cidsysteminfo", FontDescriptor: "descriptor", CIDToGIDMap: "stream" },
  descriptor: { FontFile: "fontfile", FontFile2: "fontfile", FontFile3: "fontfile", Style: "style", FD: "fd" },
  cmap: { CIDSystemInfo: "cidsysteminfo", UseCMap: "cmap", DecodeParms: "decodeparms" },
  fontfile: { DecodeParms: "decodeparms" }, stream: { DecodeParms: "decodeparms" }, content: { DecodeParms: "decodeparms" },
  extgstate: { Font: "fonts", SMask: "smask", TR: "transfer", TR2: "transfer", BG: "function", BG2: "transfer", UCR: "function", UCR2: "transfer" },
  smask: { G: "xobject", TR: "transfer" },
  pattern1: { Resources: "resources", DecodeParms: "decodeparms" },
  pattern2: { Shading: "shading", ExtGState: "extgstate" },
  shading: { ColorSpace: "colorspace", Function: "functions", DecodeParms: "decodeparms" },
  function: { Functions: "functions", DecodeParms: "decodeparms" },
  decodeparms: { JBIG2Globals: "stream" },
  icc: { Alternate: "colorspace", DecodeParms: "decodeparms" },
  attrs: { Colorants: "colorants", Process: "process" },
  process: { ColorSpace: "colorspace" },
};
/** The hint for `key`'s value in an object of `kind`. */
export const childOf = (kind: string, key: string): Hint => CHILD[kind]?.[key] ?? "plain";
/** The hints for the elements of an array with this hint (by position). A colour space array is read by its family;
 *  null: an element nothing keeps. */
export function itemsOf(hint: Hint, a: PDFArray, deref: (o: PDFObject | undefined) => PDFObject | undefined): (Hint | null)[] {
  const n = a.size();
  if (hint === "colorspace") {
    const fam = deref(a.get(0)), f = fam instanceof PDFName ? fam.decodeText() : "";
    if (f === "ICCBased") return ["plain", "icc" as Hint];
    if (f === "Indexed" || f === "I") return ["plain", "colorspace", "plain", deref(a.get(3)) instanceof PDFStream ? "stream" : "plain"];
    if (f === "Separation") return ["plain", "plain", "colorspace", "function"];
    if (f === "DeviceN") return ["plain", "plain", "colorspace", "function", "attrs"].slice(0, n) as Hint[];
    if (f === "CalGray" || f === "CalRGB" || f === "Lab") return ["plain", "csdict"];
    if (f === "Pattern") return ["plain", "colorspace"];
    return Array.from({ length: n }, () => "plain");
  }
  if (hint === "functions" || hint === "transfer") return Array.from({ length: n }, () => "function");
  if (hint === "fonts") return ["font", "plain"];
  if (hint === "font") return Array.from({ length: n }, () => "font"); // (DescendantFonts)
  if (hint === "decodeparms") return Array.from({ length: n }, () => "decodeparms");
  if (hint === "mask") return Array.from({ length: n }, () => "plain");
  return Array.from({ length: n }, () => "plain");
}
/** The kinds whose values are maps of names to objects, and what each entry is. */
export const MAP_ITEM: Partial<Record<Hint, Hint>> = { charprocs: "content", fd: "descriptor", colorants: "colorspace" };
/** A colour space family or a name a reader knows without resources (operands of cs / CS, an inline picture's /CS). */
export const RESERVED_SPACES = new Set(["DeviceGray", "DeviceRGB", "DeviceCMYK", "Pattern", "G", "RGB", "CMYK", "I", "Indexed"]);
/** The default colour spaces (§8.6.5.6): a reader finds them by these names, so they keep them. */
export const DEFAULT_SPACES = new Set(["DefaultGray", "DefaultRGB", "DefaultCMYK"]);
/** The names a resource is given in a flattened copy: R1, R2… in each resources dictionary. */
export const NEUTRAL = /^R\d+$/;
/** The rendering intents (§8.6.5.8): any other name in content goes. */
export const INTENTS = new Set(["AbsoluteColorimetric", "RelativeColorimetric", "Saturation", "Perceptual"]);
/** The keys an inline picture keeps (§8.9.7 Table 93), with what each value is. */
export const INLINE_KEYS = new Set(["BPC", "BitsPerComponent", "CS", "ColorSpace", "D", "Decode", "DP", "DecodeParms", "F", "Filter", "H", "Height", "IM", "ImageMask", "Intent", "I", "Interpolate", "W", "Width", "L", "Length"]);

// ── Strings a copy holds that this code wrote itself (round 15: nothing copied is let through by its key) ──
/** The character collections (Adobe's public ones, §9.7.3) a CID font's /CIDSystemInfo may name in a redacted copy.
 *  fontnames.ts writes every CIDSystemInfo again from this table (Registry "Adobe", one of these, a number): a value
 *  outside it is never copied. */
export const COLLECTIONS = new Set(["Identity", "Japan1", "GB1", "CNS1", "Korea1", "UCS"]);
/** A string the sweep and the check let through by its value (never by its key alone): a CIDSystemInfo's Registry and
 *  Ordering exactly as fontnames.ts writes them from COLLECTIONS. A value from the table carries nothing of the
 *  document: it's the format's vocabulary. */
export const tableValue = (key: string, value: string) => (key === "Registry" && value === "Adobe") || (key === "Ordering" && COLLECTIONS.has(value));
/** The document properties a redacted copy's trailer /Info gets from rebuild.ts itself: this OS's name as the producer
 *  and the time of the save. Let through only there; the same keys anywhere else (an annotation's dates) are read like
 *  any string. */
export const OWN_INFO = new Set(["Producer", "CreationDate", "ModDate"]);
/** The operators a default appearance string (/DA, §12.7.3.3) is made of: text state and colour. A /DA is written
 *  again with only these, each with its numbers (and Tf's font name): content.ts daNormal. */
export const DA_OPS = new Set(["Tf", "Tc", "Tw", "Tz", "TL", "Ts", "Tr", "g", "G", "rg", "RG", "k", "K"]);
