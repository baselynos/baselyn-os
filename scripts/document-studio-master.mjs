#!/usr/bin/env node
// Builds the page the OS fills for invoices and quotes (config finance.documentStudio, server/documents.ts) from any
// Document Studio page: white paper, the logo in the header, no caution strip, every client's words
// taken out. The Venmo and Zelle QR art and links are carried across untouched: this stops if they'd change.
//   node scripts/document-studio-master.mjs <studio page.html> <logo.svg> <out.html>
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const [src, logo, out] = process.argv.slice(2);
if (!src || !logo || !out) { console.error("usage: document-studio-master.mjs <studio page.html> <logo.svg> <out.html>"); process.exit(2); }
let html = readFileSync(src, "utf8");
const qrBlock = (s) => s.split("var QR={")[1]?.split("var SERVICES")[0] ?? "";
const before = qrBlock(html);
if (!before.includes("venmo:{") || !before.includes("zelle:{")) throw new Error("no Venmo and Zelle QR codes in that page");

const must = (from, to) => {
  if (typeof from === "string" ? !html.includes(from) : !from.test(html)) throw new Error(`not found in the page: ${from}`);
  html = html.replace(from, () => to);
};

// 1. No client's words left anywhere
const DEFAULTS_RE = /var DEFAULTS=(\{[\s\S]*?\n\s*\});(?=\s*\/\* Payment)/;
const page = JSON.parse(html.match(DEFAULTS_RE)?.[1] ?? "null");
if (!page) throw new Error("the page's defaults aren't plain JSON: start from a page the OS or its build script wrote");
const blank = [{ desc: "", qty: 1, rate: 0 }];
must(DEFAULTS_RE, `var DEFAULTS=${JSON.stringify({
  business: page.business,
  invoice: { client: "", clientDetail: "", num: "", date: "", due: "", items: blank, taxRate: 0, terms: "", notes: "", showQr: true },
  quote: { client: "", clientDetail: "", num: "", date: "", valid: "", items: blank, scope: "", showQr: true },
  letter: { ...page.letter, to: "", date: "", ref: "", subject: "", body: "" },
}, null, 2)};`);
must(/var KEY='[^']*';/, "var KEY='bw-document-studio';");
must(/<title>[^<]*<\/title>/, `<title>${String(page.business?.name || "Baselyn").replace(/[<>&]/g, "")} Document Studio</title>`);

// 2. The logo in the header
const logoUri = `data:image/svg+xml;base64,${readFileSync(logo).toString("base64")}`;
must(`'<div class="from"><div class="co">'+esc(b.name||'Your Business')+'</div>'+`,
  `'<div class="from"><img class="logo" src="${logoUri}" alt=""><div><div class="co">'+esc(b.name||'Your Business')+'</div>'+`);
must(`'<div class="meta">'+esc(meta)+'</div></div>'+`, `'<div class="meta">'+esc(meta)+'</div></div></div>'+`);

// 3. Plain words: no // and no numbered sections on the paper, no caution strip
must(`<span class="op">//</span> '+kindWord`, `'+kindWord`);
must(`'<div class="hazard"></div></div>'`, `'</div>'`);
for (const [from, to] of [
  ["01 // Bill To", "Bill to"], ["02 // Invoice Data", "Invoice details"], ["03 // Terms &amp; Notes", "Terms and notes"],
  ["01 // Prepared For", "Prepared for"], ["02 // Quote Data", "Quote details"], ["03 // Scope \\u2014 What\\'s Included", "What\\'s included"],
  ["01 // To", "To"], ["Re //", "Re"],
]) must(from, to);
must("02 // Date", "Date");
must(`'+sectNum+' // Payment \\u2014 Scan or Tap`, `Pay by phone: scan or tap`);
html = html.replaceAll(`<span style="color:#C7392B">//</span> `, "");
must("so the yellow band and hazard strip survive", "so the total band survives");

// 4. White paper. Print lets a long document run on to the next page: the old page cut off at one sheet with no warning.
const css = `<style id="bw-white">
  :root{ --paper:#FFFFFF; --ink:#16181B; --ink-soft:#5C6168; --line:#E2E3E5; }
  .paper{ background:#FFFFFF; }
  .paper .from{ display:flex; align-items:flex-start; gap:16px; }
  .paper .from .logo{ width:74px; height:auto; display:block; flex:none; }
  .paper .from .co{ font-size:26px; }
  .paper .doc-id .kind{ font-size:34px; }
  .paper .rule, .paper .rule.signal{ height:2px; background:var(--ink); margin-top:22px; }
  .paper .doc-grid{ border-bottom:1px solid var(--line); }
  .paper .blk .lbl, .paper .notes .lbl, .paper .pay .lbl{ color:var(--ink-soft); letter-spacing:.1em; }
  .paper table.items th{ border-bottom:1.5px solid var(--ink); }
  .paper table.items td{ border-bottom:1px solid var(--line); }
  .paper .total-band{ background:var(--yellow); color:var(--ink); border:0; padding:11px 14px; }
  .paper .pay-item img{ background:#FFFFFF; }
  .paper .doc-foot{ margin:32px 0 0; border-top:1px solid var(--line); padding-top:12px; }
  .paper .foot-line{ padding:0 0 26px; }
  @media print{
    html, body{ width:auto; height:auto; background:#FFFFFF; }
    .studio, .preview{ width:auto; min-height:0; background:#FFFFFF; }
    .paper{ width:8.5in; height:auto; min-height:10.99in; overflow:visible; padding:0.5in 0.6in 0; }
    .paper .doc-foot{ margin:24px 0 0; }
    .paper .foot-line{ padding:0 0 0.3in; }
    .paper table.items tr, .paper .total-band{ break-inside:avoid; }
  }
</style>`;
must("</head>", `${css}\n</head>`);

if (qrBlock(html) !== before) throw new Error("the QR codes would have changed: stopped");
writeFileSync(out, html);
console.log(`wrote ${out} (${html.length} bytes), QR block sha256 ${createHash("sha256").update(before).digest("hex").slice(0, 16)} unchanged`);
