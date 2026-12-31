// Invoices and quotes the OS makes itself: one form or one agent call fills the Document Studio
// page, headless Chrome prints it, the result is checked, and finance.ts files it against its ledger row.
//   • The page is config finance.documentStudio, a file on this host and never in the repo: it holds the owner's Venmo and
//     Zelle QR art, and every other person's OS gets this code. No file there = no maker on that OS.
//   • The QR codes are the page's own, untouched (the owner: never regenerate them). They're on unless someone turns them off.
//   • Chrome gets a throwaway profile and no network: everything the page needs is inside it.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { config } from "./config.ts";
import { PRODUCT } from "./instance.ts";
import { childEnv } from "./child-env.ts";
import { onPage } from "./printed-text.ts";

export type DocKind = "invoice" | "quote";
export type Item = { desc: string; qty: number; rate: number };
export type DocData = {
  client: string; clientDetail: string; date: string; items: Item[]; showQr: boolean; taxRate: number;
  due?: string; terms?: string; notes?: string; payUrl?: string; // invoice
  valid?: string; scope?: string; // quote
};

export class DocError extends Error { status = 400; }
const bad = (m: string) => new DocError(m);

const DEFAULTS_RE = /var DEFAULTS=(\{[\s\S]*?\n\s*\});(?=\s*\/\* Payment)/;
const QR_RE = /venmo:\{\s*img:'data:image\/png;base64,[\s\S]*?url:'(https:[^']+)'[\s\S]*?zelle:\{\s*img:'data:image\/png;base64,[\s\S]*?url:'(https:[^']+)'/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CHROME_MAC = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const RENDER_MS = 90_000;
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** Today where the owner is (an invoice dated in UTC is tomorrow's every evening). */
export const localToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: config.jot.timezone }).format(new Date());

const studioPath = () => config.finance.documentStudio;
const chromeBin = () => [config.browser.chrome, CHROME_MAC].find((p) => p && existsSync(p)) ?? "";

/** Whether this OS can make documents, and if not, why. */
export function makerStatus(): { on: boolean; why?: string } {
  const p = studioPath();
  if (!p) return { on: false, why: "The page that makes invoices isn't set up on this OS." /* config finance.documentStudio */ };
  if (!existsSync(p)) return { on: false, why: `the Document Studio page isn't at ${p}` };
  if (!chromeBin()) return { on: false, why: "no Chrome on this machine (browser.chrome)" };
  const src = readFileSync(p, "utf8");
  if (!DEFAULTS_RE.test(src) || !QR_RE.test(src)) return { on: false, why: "the Document Studio page isn't one the OS can fill" };
  return { on: true };
}

const text = (v: unknown) => String(v ?? "").trim();
function date(v: unknown, what: string) {
  const s = text(v);
  if (s && !DATE_RE.test(s)) throw bad(`${what} must be YYYY-MM-DD`);
  return s;
}
function number(v: unknown, what: string) {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n)) throw bad(`${what} must be a number`);
  return n;
}

/** Venmo and Zelle as the owner's own Document Studio page has them: their links and the page's own QR art (PNG bytes,
 *  exactly as the page holds them: never redrawn, AGENTS.md §5). Null when this OS has no such page. The share link's
 *  Quotes & Invoices card shows these (server/project-billing.ts). */
const ART_RE = /venmo:\{\s*img:'data:image\/png;base64,([A-Za-z0-9+/=]+)'[\s\S]*?url:'(https:[^']+)'[\s\S]*?zelle:\{\s*img:'data:image\/png;base64,([A-Za-z0-9+/=]+)'[\s\S]*?url:'(https:[^']+)'/;
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export function paymentArt(): { venmo: { url: string; png: Buffer }; zelle: { url: string; png: Buffer } } | null {
  const p = studioPath();
  if (!p || !existsSync(p)) return null;
  let m: RegExpMatchArray | null;
  try { m = readFileSync(p, "utf8").match(ART_RE); } catch { return null; }
  if (!m) return null;
  const png = (b64: string) => { const b = Buffer.from(b64, "base64"); return b.subarray(0, 8).equals(PNG_HEAD) && b.length < 2_000_000 ? b : null; };
  const venmo = png(m[1]), zelle = png(m[3]);
  if (!venmo || !zelle) return null;
  return { venmo: { url: m[2], png: venmo }, zelle: { url: m[4], png: zelle } };
}

/** What someone asked for, checked and in the page's own shape. QR codes stay on unless asked off. */
/** A Pay by card link: Square's own pages only, so a typo or a wrong paste can't land on the client's invoice. */
function payLink(v: unknown) {
  const s = text(v);
  if (!s) return "";
  let host = "";
  try { const u = new URL(s); if (u.protocol === "https:") host = u.hostname; } catch { /* refused below */ }
  if (!/(^|\.)(square\.link|square\.site|squareup\.com)$/.test(host)) throw bad("That doesn't look like a Square payment link. It should start with https://square.link/");
  return s;
}

export function normalize(kind: DocKind, input: any): DocData {
  const client = text(input?.client ?? input?.client_name);
  if (!client) throw bad("client required");
  if (!Array.isArray(input?.items) || !input.items.length) throw bad("items required: at least one {desc, qty, rate}");
  const items = input.items.map((it: any, i: number) => {
    const desc = text(it?.desc);
    if (!desc) throw bad(`item ${i + 1} has no description`);
    const qty = number(it?.qty ?? 1, `item ${i + 1} qty`);
    if (qty <= 0) throw bad(`item ${i + 1} qty must be more than 0`);
    return { desc, qty, rate: number(it?.rate, `item ${i + 1} rate`) };
  });
  const taxRate = input?.taxRate === undefined || input.taxRate === "" ? 0 : number(input.taxRate, "taxRate");
  if (taxRate < 0 || taxRate > 25) throw bad("taxRate is a percent from 0 to 25");
  const base = {
    client, clientDetail: text(input?.clientDetail), date: date(input?.date, "date") || localToday(), items,
    showQr: input?.qr !== false && input?.showQr !== false, taxRate,
  };
  return kind === "invoice"
    ? { ...base, due: date(input?.due, "due"), terms: text(input?.terms), notes: text(input?.notes), ...(payLink(input?.payUrl) ? { payUrl: payLink(input?.payUrl) } : {}) }
    : { ...base, valid: date(input?.valid, "valid"), scope: text(input?.scope) };
}

export function totalOf(d: Pick<DocData, "items" | "taxRate">) {
  const sub = d.items.reduce((n, it) => n + it.qty * it.rate, 0);
  return Math.round((sub + (sub * d.taxRate) / 100) * 100) / 100;
}

const inline = (v: unknown) => JSON.stringify(v, null, 2).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
export const slug = (s: string) => s.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36) || "client";

/** The page filled in: this document in its own tab, the other tab blank, its own browser-storage key, editable afterwards. */
export function buildHtml(kind: DocKind, num: string, d: DocData, revision = 1) {
  const src = readFileSync(studioPath(), "utf8");
  const m = src.match(DEFAULTS_RE);
  if (!m) throw bad("the Document Studio page isn't one the OS can fill");
  const page = JSON.parse(m[1]);
  const blankItems = [{ desc: "", qty: 1, rate: 0 }];
  const invoice = kind === "invoice"
    ? { client: d.client, clientDetail: d.clientDetail, num, date: d.date, due: d.due ?? "", items: d.items, taxRate: d.taxRate, terms: d.terms ?? "", notes: d.notes ?? "", showQr: d.showQr }
    : { client: "", clientDetail: "", num: "", date: d.date, due: "", items: blankItems, taxRate: 0, terms: "", notes: "", showQr: true };
  const quote = kind === "quote"
    ? { client: d.client, clientDetail: d.clientDetail, num, date: d.date, valid: d.valid ?? "", items: d.items, taxRate: d.taxRate, scope: d.scope ?? "", showQr: d.showQr }
    : { client: "", clientDetail: "", num: "", date: d.date, valid: "", items: blankItems, taxRate: 0, scope: "", showQr: true };
  const defaults = { business: page.business, invoice, quote, letter: { ...page.letter, date: d.date, to: "", ref: "", subject: "", body: "" } };
  const other = kind === "invoice" ? "quote" : "invoice";
  const Word = kind === "invoice" ? "Invoice" : "Quote";
  // The card link sits with the QR codes, added after the page draws itself so the page and its QR art stay as they are
  const card = kind === "invoice" && d.payUrl ? `<a class="pay-item" style="text-align:left;max-width:210px" href="${escHtml(d.payUrl)}"><div style="font:700 15px/1.2 Barlow,Arial,sans-serif;color:#15181C">Pay by card</div>`
    + `<div style="font:500 12px/1.35 Barlow,Arial,sans-serif;color:#15181C;margin-top:5px">Credit or debit, through Square</div><div style="font:500 11px/1.3 monospace;color:#15181C;margin-top:7px;word-break:break-all">${escHtml(d.payUrl.replace(/^https:\/\//, ""))}</div></a>` : "";
  const cardScript = card ? `<script>(function(){var c=${inline(card)};var r=document.querySelector('#paper .pay-row');if(r){r.insertAdjacentHTML('beforeend',c);return;}document.querySelector('#paper').insertAdjacentHTML('beforeend','<div class="pay"><div class="pay-row">'+c+'</div></div>');})();</script>` : "";
  return src
    .replace(/<\/body>(?![\s\S]*<\/body>)/, () => `${cardScript}</body>`) // the last one: the page's own script has this text in it too
    .replace(DEFAULTS_RE, () => `var DEFAULTS=${inline(defaults)};`)
    .replace(/var KEY='[^']*';/, () => `var KEY='bw-${kind}-${slug(num).toLowerCase()}-r${revision}';`)
    .replace(/var active='\w+';/, `var active='${kind}';`)
    .replace(/\$\('#pane-\w+'\)\.classList\.add\('active'\);/, `$('#pane-${kind}').classList.add('active');`)
    .replace(new RegExp(`id="tab-${kind}" aria-selected="\\w+"`), `id="tab-${kind}" aria-selected="true"`)
    .replace(new RegExp(`id="tab-${other}" aria-selected="\\w+"`), `id="tab-${other}" aria-selected="false"`)
    .replace(/Live Preview \/\/ \w+/, `Live Preview // ${Word}`)
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escHtml(`${Word} ${num} | ${d.client}`)}</title>`);
}

function printToPdf(html: string): Promise<Buffer> {
  const tmp = mkdtempSync(join(tmpdir(), "bwos-doc-"));
  const page = join(tmp, "doc.html"), out = join(tmp, "doc.pdf");
  writeFileSync(page, html);
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(chromeBin(), [
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      "--host-resolver-rules=MAP * ~NOTFOUND", "--no-pdf-header-footer", "--virtual-time-budget=10000",
      `--user-data-dir=${join(tmp, "profile")}`, `--print-to-pdf=${out}`, `file://${page}`,
    ], { stdio: ["ignore", "ignore", "pipe"], env: childEnv({ bare: true, extra: { LANG: "en_US.UTF-8" } }) });
    let err = "";
    child.stderr!.on("data", (b) => { err = (err + b).slice(-1500); });
    const limit = setTimeout(() => child.kill("SIGKILL"), RENDER_MS);
    child.on("error", reject);
    child.on("close", () => {
      clearTimeout(limit);
      if (existsSync(out)) resolve(readFileSync(out));
      else reject(new Error(`Chrome didn't print the document: ${err.split("\n").filter(Boolean).pop() ?? "no reason given"}`));
    });
  }).finally(() => rmSync(tmp, { recursive: true, force: true }));
}

/** Reads the finished PDF back: its page count, its words and the links on it. */
async function readBack(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0, useSystemFonts: false });
  try {
    const doc = await task.promise;
    const words: string[] = [], links: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      words.push(((await page.getTextContent()).items as any[]).map((t) => t.str ?? "").join(" "));
      for (const a of (await page.getAnnotations()) as any[]) if (a.url) links.push(a.url);
    }
    return { pages: doc.numPages, words: words.join(" ").replace(/\s+/g, " "), links };
  } finally { await task.destroy(); }
}

/** Fills the page, prints it and checks what came out. A document that lost its QR codes or its total is never filed. */
export async function render(kind: DocKind, num: string, d: DocData, revision = 1) {
  const status = makerStatus();
  if (!status.on) throw bad(`this OS can't make documents: ${status.why}`);
  const html = buildHtml(kind, num, d, revision);
  const printed = await printToPdf(html);
  const pdf = await PDFDocument.load(printed, { updateMetadata: false });
  const Word = kind === "invoice" ? "Invoice" : "Quote";
  const master = readFileSync(studioPath(), "utf8");
  const business = JSON.parse(master.match(DEFAULTS_RE)![1]).business?.name ?? PRODUCT;
  pdf.setTitle(`${Word} ${num} | ${d.client}`);
  pdf.setAuthor(business);
  pdf.setSubject(`${d.client} | ${money.format(totalOf(d))}`);
  pdf.setCreator("Document Studio");
  pdf.setProducer(PRODUCT);
  const bytes = await pdf.save();

  const back = await readBack(bytes);
  const low = back.words.toLowerCase();
  // found even when a printed "fi" or "ff" came back as a piece of its own; never by adding separate pieces together
  const miss = [num, d.client, money.format(totalOf(d)), kind === "invoice" ? "total due" : "quoted total"].filter((w) => !onPage(back.words, w));
  if (miss.length) throw new Error(`the printed ${kind} is missing: ${miss.join(", ")}`);
  if (d.showQr) {
    const [, venmo, zelle] = master.match(QR_RE)!;
    const links = back.links.map((u) => u.replace(/&amp;/g, "&"));
    if (!links.includes(venmo) || !links.includes(zelle) || !low.includes("venmo") || !low.includes("zelle")) {
      throw new Error(`the printed ${kind} lost its Venmo or Zelle QR code`);
    }
  }
  if (d.payUrl && !back.links.includes(d.payUrl)) throw new Error(`the printed ${kind} lost its Pay by card link`);
  const warnings: string[] = [];
  if (back.pages > 1) warnings.push(`It runs to ${back.pages} pages: shorten the notes or the line items if it should fit on one.`);
  const said = [d.notes, d.terms, d.scope, ...d.items.map((i) => i.desc)].join(" ");
  if (/\b(mira|hermes|claude|fable|generated by ai|placeholder|undefined|tbd)\b/i.test(said)) warnings.push("The wording mentions an agent or a placeholder. Check it before it goes to the client.");
  return { html, pdf: Buffer.from(bytes), pages: back.pages, warnings };
}

/** The Document Studio page for New invoice / New quote, in a frame in Finance: blank, showing the next number, its own
 *  export buttons and Letter tab hidden so every document goes through the OS's Make button and gets numbered and logged.
 *  The frame and the OS talk by message: "get" hands back what's on the paper, "fill" puts a client in. */
export function studioHtml(kind: DocKind, num: string) {
  const ready = makerStatus();
  if (!ready.on) throw bad(ready.why ?? "no Document Studio on this OS");
  const blank: DocData = { client: "", clientDetail: "", date: localToday(), items: [{ desc: "", qty: 1, rate: 0 }], showQr: true, taxRate: 0, ...(kind === "invoice" ? { due: "", terms: "", notes: "" } : { valid: "", scope: "" }) };
  const css = `<style>#btn-doc,#btn-pdf,#btn-reset,#tab-letter,#tab-invoice,#tab-quote,.app-foot{display:none!important}#inv-num,#q-num{opacity:.6;pointer-events:none}`
    // the number gets its own row and the dates share one, since a date box won't shrink below its own idea of a width (iPad worst of all)
    + `.row3{grid-template-columns:1fr 1fr}.row3>.field:first-child{grid-column:1/-1}.row3 .field,.row3 input{min-width:0}`
    + `.field input[type=date]{-webkit-appearance:none;appearance:none;display:block;width:100%;max-width:100%;min-height:39px;text-align:left}.field input[type=date]::-webkit-date-and-time-value{text-align:left}`
    // The sheet exactly as it prints: the page's own print sizes (its @media print rules) on a real 8.5 x 11, then shrunk whole
    // like a picture. A transform, not zoom: iPad Safari's zoom scales the images and leaves the text big.
    + `html{-webkit-text-size-adjust:none;text-size-adjust:none}.preview{overflow-x:hidden}.preview-label{max-width:none}`
    + `#pv-sheet{margin:0 auto;overflow:hidden}.paper{width:8.5in;max-width:none;height:auto;min-height:10.99in;margin:0;padding:.5in .6in 0;box-sizing:border-box;overflow:visible;transform-origin:0 0}`
    + `.paper .doc-foot{margin:24px 0 0}.paper .foot-line{padding:0 0 .3in}`
    + `.pv-zoom{display:inline-flex;gap:2px;margin-left:12px}.pv-zoom button{min-width:34px;height:30px;background:transparent;border:1px solid var(--olive);color:var(--bone);font:inherit;cursor:pointer;touch-action:manipulation}</style>`;
  const bridge = `(function(){var pane=$('.preview'),sheet=$('#paper'),label=$('.preview-label');if(!pane||!sheet)return;
    var picked=null,pct=document.createElement('button'),holder=document.createElement('div');holder.id='pv-sheet';sheet.parentNode.insertBefore(holder,sheet);holder.appendChild(sheet);
    var fits=function(){var c=getComputedStyle(pane);return Math.min(1,(pane.clientWidth-parseFloat(c.paddingLeft)-parseFloat(c.paddingRight))/sheet.offsetWidth);};
    var fit=function(){var f=fits(),z=picked||f;sheet.style.transform='scale('+z+')';holder.style.width=(sheet.offsetWidth*z)+'px';holder.style.height=(sheet.offsetHeight*z)+'px';pane.style.overflowX=z>f+.001?'auto':'hidden';pct.textContent=picked?Math.round(z*100)+'%':'Fit';};
    var step=function(by){var from=picked||fits();picked=Math.max(.4,Math.min(2.5,Math.round((from+by)*10)/10));fit();};
    if(label){var box=document.createElement('span');box.className='pv-zoom';var mk=function(t,name,go){var b=document.createElement('button');b.type='button';b.textContent=t;b.setAttribute('aria-label',name);b.addEventListener('click',go);return b;};
      pct.type='button';pct.setAttribute('aria-label','Fit the page');pct.addEventListener('click',function(){picked=null;fit();});
      box.appendChild(mk('\\u2212','Zoom out',function(){step(-.1);}));box.appendChild(pct);box.appendChild(mk('+','Zoom in',function(){step(.1);}));label.appendChild(box);}
    fit();if(window.ResizeObserver){var ro=new ResizeObserver(fit);ro.observe(pane);ro.observe(sheet);}window.addEventListener('resize',fit);})();
  ['#inv-due','#q-valid'].forEach(function(id){var el=$(id);if(el)el.type='date';});
  var pvLabel=$('#pv-label');if(pvLabel)pvLabel.textContent='Live Preview // ${kind === "invoice" ? "Invoice" : "Quote"}';
  window.addEventListener('message',function(e){
    if(e.origin!==location.origin||!e.data)return;var m=e.data;
    if(m.type==='get')e.source.postMessage({type:'studio-state',doc:state[active]},e.origin);
    if(m.type==='fill'){Object.keys(m.patch||{}).forEach(function(k){state[active][k]=m.patch[k];});
      $$('[data-bind]').forEach(function(el){var v=getPath(state,el.getAttribute('data-bind'));el.value=v==null?'':v;});renderItems(active);renderPreview();save();}
  });
  /* ---------- boot ---------- */`;
  return buildHtml(kind, num, blank)
    .replace(/var KEY='[^']*';/, () => `var KEY='bw-os-new-${kind}';`)
    .replace("</head>", () => `${css}</head>`)
    .replace("/* ---------- boot ---------- */", () => bridge);
}
