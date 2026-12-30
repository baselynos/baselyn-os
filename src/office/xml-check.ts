// A strict check that a piece of XML is well-formed (XML 1.0, fifth edition: an XML declaration, if there is one, by
// its grammar, §2.8; one root element, every start tag ended in order, names as §2.3's Name production has them,
// attributes quoted and not repeated, only the five named entities and references to characters XML allows, no stray
// "<" or "&", comments without "--", a processing instruction's target followed by white space or its end, no
// characters XML forbids, no half of an emoji) and namespace-well-formed (Namespaces in XML 1.0, third edition: element
// and attribute names QNames of NCNames, every prefix declared in scope, the xml and xmlns prefixes and namespace names
// as §3 reserves them, a namespace name that could be a URI reference, no attribute twice by its expanded name), every
// attribute value read as §3.3.3 normalises it (references decoded, white space as spaces) before any of that. The
// values that name names are held to their productions too: Markup Compatibility's prefix lists (Ignorable,
// MustUnderstand, mc:Choice's Requires) as NCNames, its QName lists (ProcessContent, PreserveElements,
// PreserveAttributes) as QNames or prefix:*, and an xsi:type as exactly one QName, each prefix declared. White space is
// XML's own everywhere (§2.3 S: space, tab, carriage return, line feed), never JavaScript's white space class or trim.
//
// The bar it's held to: (a) it never refuses a part Word, Excel or PowerPoint writes or opens; (b) it catches anything
// our writers could get wrong. Conformance beyond that is out of scope (a namespace name is refused only for what can't
// be in a URI reference at all, white space and control characters; it isn't parsed as RFC 3986). Every writer checks
// every part with it before a save is let through, so a broken part is refused, never saved. Written for this; no DOM:
// runs in Node too.

// XML 1.0 §2.3 NameStartChar and NameChar; an NCName is a Name with no colon (Namespaces §3)
const START = "A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}";
const MORE = `${START}\\-.0-9\u00B7\u0300-\u036F\u203F-\u2040`;
const NAME = new RegExp(`[:${START}][:${MORE}]*`, "uy"), NCNAME = new RegExp(`^[${START}][${MORE}]*$`, "u");
const isNCName = (s: string) => NCNAME.test(s);
/** The Name at `at` in `text` (XML 1.0 §2.3), or undefined. */
const nameAt = (text: string, at: number) => { NAME.lastIndex = at; return NAME.exec(text)?.[0]; };
/** A QName's prefix ("" for none), or null when it isn't one (Namespaces §4: NCName, or NCName ":" NCName). */
const qname = (n: string): string | null => { const k = n.indexOf(":"); return k < 0 ? (isNCName(n) ? "" : null) : isNCName(n.slice(0, k)) && isNCName(n.slice(k + 1)) ? n.slice(0, k) : null; };
const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006", XSI = "http://www.w3.org/2001/XMLSchema-instance";
const XML_NS = "http://www.w3.org/XML/1998/namespace", XMLNS_NS = "http://www.w3.org/2000/xmlns/";
const BAD_CHAR = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const ENTITY = /&(?:amp|lt|gt|quot|apos|#([0-9]+)|#x([0-9a-fA-F]+));/y;
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** A code point XML 1.0 allows (§2.2 Char): tab, line feed, carriage return, and the rest above U+001F, less the
 *  surrogates and U+FFFE / U+FFFF. */
const legal = (c: number) => c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff);
/** An attribute's value as XML 1.0 §3.3.3 reads it, with no DTD to say otherwise (every attribute CDATA): line ends
 *  normalised (§2.11), each literal white space character a space, references replaced by what they stand for (a
 *  referenced line feed stays one). The references are known good by then. */
export function attrValue(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === "\r") { if (raw[i + 1] === "\n") i++; out += " "; }
    else if (c === "\n" || c === "\t") out += " ";
    else if (c === "&") {
      const e = raw.indexOf(";", i), ref = raw.slice(i + 1, e);
      out += ref[0] === "#" ? String.fromCodePoint(ref[1] === "x" ? parseInt(ref.slice(2), 16) : Number(ref.slice(1))) : NAMED[ref];
      i = e;
    } else out += c;
  }
  return out;
}
/** XML's white space (§2.3 S). */
const isS = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";
const S = /[ \t\r\n]+/, NOT_S = /[^ \t\r\n]/;
/** A value's tokens: split on XML white space, none empty (XML Schema's collapse, then the list's items). */
const tokensOf = (v: string) => v.split(S).filter(Boolean);
// the XML declaration's grammar (§2.8 XMLDecl: VersionInfo, EncodingDecl?, SDDecl?, S?, in that order)
const DECL = /<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(?:"1\.[0-9]+"|'1\.[0-9]+')(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\r\n]*\?>/y;
// what no URI reference can hold, as a namespace name: white space and control characters (RFC 3986 §2, §7.2)
const NOT_URI = /[\x00-\x20\x7F-\x9F]/;

/** What's wrong with `text` as XML, or null. `names` gets the expanded name ({namespace}local) of every name a value
 *  names (an xsi:type's, Markup Compatibility's lists'), and `meaning`, when given, every expanded name in the part in
 *  document order: each element's (<{…}local), each attribute's (@{…}local, declarations aside) and each name a value
 *  names (={…}local; a prefix list's ={…}). */
export function checkXml(text: string, names?: string[], meaning?: string[]): string | null {
  const at = (i: number) => { const before = text.slice(0, i); return `line ${before.split("\n").length}, column ${i - before.lastIndexOf("\n")}`; };
  const bad = BAD_CHAR.exec(text);
  if (bad) return `a character XML doesn't allow (U+${bad[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}) at ${at(bad.index)}`;
  // character data and attribute values: every "&" starts an entity or a character reference
  const amps = (s: string, base: number): string | null => {
    for (let k = s.indexOf("&"); k >= 0; k = s.indexOf("&", k + 1)) {
      ENTITY.lastIndex = k;
      const m = ENTITY.exec(s);
      if (!m) return `a bare "&" at ${at(base + k)}`;
      const code = m[1] !== undefined ? Number(m[1]) : m[2] !== undefined ? parseInt(m[2], 16) : null;
      if (code !== null && !legal(code)) return `a reference to a character XML doesn't allow (${m[0]}) at ${at(base + k)}`;
    }
    return null;
  };
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  // an XML declaration, by its grammar (a processing instruction's target "xml" is one; xml-stylesheet isn't)
  if (text.startsWith("<?xml", i) && (isS(text[i + 5]) || text.startsWith("?>", i + 5))) {
    DECL.lastIndex = i;
    if (!DECL.exec(text)) return `an XML declaration that isn't one (version, then encoding and standalone, each as XML has them) at ${at(i)}`;
    i = DECL.lastIndex;
  }
  const stack: string[] = [], scopes: Map<string, string>[] = [new Map()];
  let roots = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    const chunk = text.slice(i, lt < 0 ? text.length : lt);
    if (chunk) {
      if (!stack.length && NOT_S.test(chunk)) return `text outside the root element at ${at(i)}`;
      if (chunk.includes("]]>")) return `"]]>" in text at ${at(i)}`;
      const e = amps(chunk, i);
      if (e) return e;
    }
    if (lt < 0) break;
    i = lt;
    if (text.startsWith("<!--", i)) {
      const e = text.indexOf("-->", i + 4);
      if (e < 0) return `a comment that doesn't end at ${at(i)}`;
      if (text.slice(i + 4, e).includes("--") || text[e - 1] === "-") return `"--" inside a comment at ${at(i)}`;
      i = e + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", i)) {
      if (!stack.length) return `CDATA outside the root element at ${at(i)}`;
      const e = text.indexOf("]]>", i + 9);
      if (e < 0) return `a CDATA section that doesn't end at ${at(i)}`;
      i = e + 3;
      continue;
    }
    if (text.startsWith("<!", i)) return `a declaration (<!…) at ${at(i)}`;
    if (text.startsWith("<?", i)) {
      const e = text.indexOf("?>", i + 2), target = nameAt(text, i + 2);
      if (e < 0 || !target) return `a processing instruction that doesn't end at ${at(i)}`;
      if (target.toLowerCase() === "xml") return `an XML declaration that isn't first at ${at(i)}`;
      if (target.includes(":")) return `a processing instruction's target with a colon (${target}) at ${at(i)}`;
      const after = i + 2 + target.length;
      if (!isS(text[after]) && !text.startsWith("?>", after)) return `a processing instruction's target (${target}) runs into what follows at ${at(i)}`;
      i = e + 2;
      continue;
    }
    if (text[i + 1] === "/") {
      const name = nameAt(text, i + 2);
      if (!name) return `an end tag without a name at ${at(i)}`;
      let j = i + 2 + name.length;
      while (isS(text[j])) j++;
      if (text[j] !== ">") return `an end tag that doesn't close at ${at(i)}`;
      const open = stack.pop();
      scopes.pop();
      if (open !== name) return open ? `</${name}> where </${open}> was due at ${at(i)}` : `</${name}> with nothing open at ${at(i)}`;
      i = j + 1;
      continue;
    }
    // a start tag: its name, then attributes, then ">" or "/>"
    const name = nameAt(text, i + 1);
    if (!name) return `a "<" that starts no tag at ${at(i)}`;
    if (!stack.length && roots++) return `a second root element <${name}> at ${at(i)}`;
    let j = i + 1 + name.length;
    const seen = new Set<string>(), attrs: [string, string, number][] = [];
    let closes = false;
    for (;;) {
      const ws = j;
      while (isS(text[j])) j++;
      if (text.startsWith("/>", j)) { j += 2; closes = true; break; }
      if (text[j] === ">") { j += 1; break; }
      if (j === ws) return `<${name}> runs into what follows at ${at(j)}`;
      const an = nameAt(text, j);
      if (!an) return `<${name}> has something that isn't an attribute at ${at(j)}`;
      if (seen.has(an)) return `<${name}> has ${an} twice at ${at(j)}`;
      seen.add(an);
      const where = j;
      j += an.length;
      while (isS(text[j])) j++;
      if (text[j] !== "=") return `${an} on <${name}> has no value at ${at(j)}`;
      j++;
      while (isS(text[j])) j++;
      const q = text[j];
      if (q !== '"' && q !== "'") return `${an} on <${name}> isn't quoted at ${at(j)}`;
      const end = text.indexOf(q, j + 1);
      if (end < 0) return `${an} on <${name}> doesn't end at ${at(j)}`;
      const value = text.slice(j + 1, end);
      if (value.includes("<")) return `"<" in ${an} on <${name}> at ${at(j)}`;
      const e = amps(value, j + 1);
      if (e) return e;
      attrs.push([an, attrValue(value), where]);
      j = end + 1;
    }
    // namespaces (Namespaces in XML 1.0): every name a QName; this element's declarations (§3: xml only ever bound to
    // its own namespace, xmlns never declared, neither namespace name bound to another prefix or made the default, no
    // prefix undeclared), then every prefix it and its attributes use declared here or above (xml always is), and no two
    // attributes with one expanded name
    const ep = qname(name);
    if (ep === null) return `<${name}> isn't a proper name at ${at(i)}`;
    if (ep === "xmlns") return `<${name}> has the prefix xmlns, which no element may have, at ${at(i)}`;
    const scope = new Map(scopes[scopes.length - 1]);
    for (const [an, value, where] of attrs) {
      const ap = qname(an);
      if (ap === null) return `${an} on <${name}> isn't a proper name at ${at(where)}`;
      if (an !== "xmlns" && ap !== "xmlns") continue;
      const p = an === "xmlns" ? "" : an.slice(6);
      if (p === "xmlns") return `xmlns:xmlns on <${name}> declares the prefix xmlns, which is never declared, at ${at(where)}`;
      if (p === "xml" ? value !== XML_NS : value === XML_NS) return p === "xml" ? `xmlns:xml on <${name}> binds the prefix xml to another namespace (${value}) at ${at(where)}` : `${an} on <${name}> binds the XML namespace, which only the prefix xml may have, at ${at(where)}`;
      if (value === XMLNS_NS) return `${an} on <${name}> binds the namespace of xmlns, which nothing may have, at ${at(where)}`;
      if (p && !value) return `${an} on <${name}> undeclares a prefix at ${at(where)}`;
      if (NOT_URI.test(value)) return `${an} on <${name}> binds a namespace name no URI could be (${JSON.stringify(value)}: white space or a control character) at ${at(where)}`;
      if (p !== "xml") scope.set(p, value);
    }
    const uriOf = (p: string) => (p === "xml" ? XML_NS : scope.get(p));
    if (ep && !uriOf(ep)) return `<${name}> uses the prefix ${ep}, never declared, at ${at(i)}`;
    meaning?.push(`<{${ep ? uriOf(ep) : scope.get("") ?? ""}}${ep ? name.slice(ep.length + 1) : name}`);
    const expanded = new Set<string>();
    for (const [an, , where] of attrs) {
      const ap = qname(an)!;
      if (an === "xmlns" || ap === "xmlns") continue;
      if (ap && !uriOf(ap)) return `${an} on <${name}> uses the prefix ${ap}, never declared, at ${at(where)}`;
      const key = `${ap ? uriOf(ap) : ""}|${ap ? an.slice(ap.length + 1) : an}`;
      if (expanded.has(key)) return `<${name}> has ${an.slice(ap.length ? ap.length + 1 : 0)} twice in one namespace at ${at(where)}`;
      expanded.add(key);
      meaning?.push(`@{${ap ? uriOf(ap) : ""}}${ap ? an.slice(ap.length + 1) : an}`);
    }
    // Markup Compatibility (ECMA-376 Part 3 §7: Ignorable, MustUnderstand, ProcessContent, PreserveElements,
    // PreserveAttributes; mc:Choice's Requires) and an xsi:type name names in their values: a prefix list is NCNames, a
    // QName list QNames (or prefix:* for every name of a namespace), an xsi:type exactly one QName once its white space
    // is collapsed (XML Schema Part 2 §3.2.18), and every prefix declared in scope. A QName there with no prefix is the
    // default namespace's, or in no namespace where none is declared (XML Schema Part 1 §3.15.3: xsi:type="Widget"
    // names a type with no namespace), which is as good as any
    for (const [an, value, where] of attrs) {
      const ap = qname(an)!;
      if (an === "xmlns" || ap === "xmlns") continue;
      const uri = ap ? uriOf(ap) : undefined, local = ap ? an.slice(ap.length + 1) : an;
      const list = (uri === MC && /^(Ignorable|MustUnderstand)$/.test(local)) || (!ap && local === "Requires" && scope.get(ep) === MC);
      const type = uri === XSI && local === "type", qnames = type || (uri === MC && /^(ProcessContent|PreserveElements|PreserveAttributes)$/.test(local));
      if (!list && !qnames) continue;
      const tokens = tokensOf(value);
      if (type && tokens.length !== 1) return `xsi:type on <${name}> isn't one name (${JSON.stringify(value)}) at ${at(where)}`;
      for (const t of tokens) {
        const p = list ? (isNCName(t) ? t : null) : t.endsWith(":*") && !type ? (isNCName(t.slice(0, -2)) ? t.slice(0, -2) : null) : qname(t);
        if (p === null) return `${an} on <${name}> names ${JSON.stringify(t)}, which isn't ${list ? "a prefix" : "a qualified name"}, at ${at(where)}`;
        if (p && !uriOf(p)) return `${an} on <${name}> names the prefix ${p}, never declared, at ${at(where)}`;
        const n = `{${uriOf(p) ?? ""}}${list ? "" : t.slice(t.indexOf(":") + 1)}`;
        names?.push(n);
        meaning?.push(`=${n}`);
      }
    }
    if (!closes) { stack.push(name); scopes.push(scope); }
    i = j;
  }
  if (stack.length) return `<${stack[stack.length - 1]}> is never closed`;
  if (!roots) return "no root element";
  return null;
}
