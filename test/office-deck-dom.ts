// A stand-in document for building the slide's editable copy (editor-dom.ts) and reading it back (read-editor.ts) in
// Node: elements with data attributes, text nodes, siblings, closest() for a data attribute. Importing it puts it in
// as the document.
export class FText {
  nodeType = 3; nodeName = "#text"; parentNode: FEl | null = null; data: string; childNodes: never[] = [];
  constructor(data: string) { this.data = data; }
  get parentElement() { return this.parentNode; } get textContent() { return this.data; } set textContent(v: string) { this.data = v; }
  get previousSibling() { const s = this.parentNode?.childNodes; return s ? s[s.indexOf(this) - 1] ?? null : null; }
  get nextSibling() { const s = this.parentNode?.childNodes; return s ? s[s.indexOf(this) + 1] ?? null : null; }
  get firstChild() { return null; } get lastChild() { return null; }
  insertData(at: number, s: string) { this.data = this.data.slice(0, at) + s + this.data.slice(at); }
  deleteData(at: number, n: number) { this.data = this.data.slice(0, at) + this.data.slice(at + n); }
}
export class FEl {
  nodeType = 1; parentNode: FEl | null = null; childNodes: (FEl | FText)[] = []; dataset: Record<string, string> = {}; tagName: string; contentEditable = "inherit";
  style: Record<string, string> & { setProperty: (k: string, v: string) => void } = Object.assign(Object.create(null), { setProperty(this: Record<string, string>, k: string, v: string) { this[k] = v; } });
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get nodeName() { return this.tagName; } get parentElement() { return this.parentNode; }
  get children() { return this.childNodes.filter((c): c is FEl => c.nodeType === 1); }
  get firstChild() { return this.childNodes[0] ?? null; } get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get previousSibling() { const s = this.parentNode?.childNodes; return s ? s[s.indexOf(this) - 1] ?? null : null; }
  get nextSibling() { const s = this.parentNode?.childNodes; return s ? s[s.indexOf(this) + 1] ?? null : null; }
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v: string) { this.childNodes = []; if (v) this.appendChild(new FText(v)); }
  appendChild<T extends FEl | FText>(c: T) { c.parentNode = this; this.childNodes.push(c); return c; }
  insertBefore<T extends FEl | FText>(c: T, ref: FEl | FText | null) { c.parentNode = this; const i = ref ? this.childNodes.indexOf(ref) : -1; if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c); return c; }
  closest(sel: string) { const a = /^\[data-(\w+)\]$/.exec(sel)?.[1]; let e: FEl | null = this; while (e && !(a && e.dataset[a] !== undefined)) e = e.parentNode; return e; }
}
(globalThis as any).document = { createElement: (t: string) => new FEl(t), createTextNode: (t: string) => new FText(t) };
