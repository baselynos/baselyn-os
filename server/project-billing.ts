// A project's Billing card (Share Portal Phase 2, 2026-12-11): quotes and invoices from Finance the owner attaches to a
// project, shown on the share link only to a visitor signed in with the collaborator PIN, only while the owner turned
// "Show Quote / Invoice on share link" on (off on every link until then), and only in a status a client may see (never a
// draft or a void one). What's shown is read from Finance every time a page is drawn, so an invoice marked Paid shows Paid
// at once. Client-facing fields only: the number, where it stands, its days, its lines and total, and the ways to pay the
// owner's own document prints (Square's card link, and Venmo and Zelle with the Document Studio page's own QR art: never
// redrawn, AGENTS.md §5). The ledger's own notes never leave Finance.
// project-collab.ts never imports Finance (it asks through setBilling), and this module loads Finance only once it's
// needed, after the feature and access checks (ready(): the owner's Billing routes, a share page that shows quotes and
// invoices to someone signed in), so a project page never opens the Finance database by itself (review round 1).
import { BILLING_SHOWN, type BillingInfo, type BillingRef, type SharedBillingDoc } from "../src/lib/project-collab.ts";
import * as collab from "./project-collab.ts";
import * as Docs from "./documents.ts";
import * as features from "./features.ts";

type Finance = typeof import("./finance.ts");
let loaded: Finance | null = null, loading: Promise<Finance> | null = null;
const ready = async () => { loaded ??= await (loading ??= import("./finance.ts").catch((e) => { loading = null; throw e; })); };
/** Finance, once ready() has loaded it; never before (a call that comes first finds nothing). */
const finance = () => { if (!loaded) throw new Error("Finance isn't loaded yet"); return loaded; };
type BillingRow = import("./finance.ts").BillingRow;

const cents = (n: number) => Math.round(n * 100) / 100;
/** Where a document stands as a client may see it, or null when it may not be shown at all. */
function shownStatus(row: BillingRow): string | null {
  const status = row.kind === "invoice" && row.overdue ? "overdue" : row.status;
  return (BILLING_SHOWN as readonly string[]).includes(status) ? status : null;
}
const payLink = (url: unknown) => {
  if (typeof url !== "string") return null;
  const u = URL.parse(url);
  return u && u.protocol === "https:" && !u.username && !u.password && /(^|\.)(square\.link|square\.site|squareup\.com)$/.test(u.hostname) ? u.href : null;
};

function shared(row: BillingRow, status: string): SharedBillingDoc {
  const data = row.document?.data;
  const items = (data?.items ?? []).map((it) => ({ desc: it.desc.replace(/\s+/g, " ").trim().slice(0, 300), qty: it.qty, rate: it.rate, total: cents(it.qty * it.rate) }));
  // the document's own sums (documents.ts totalOf): the subtotal from the lines as entered, never the rounded line
  // amounts added up, so half-cent prices never show a tax below nothing (review round 1)
  const raw = (data?.items ?? []).reduce((n, it) => n + it.qty * it.rate, 0);
  const subtotal = data ? cents(raw) : cents(row.amount);
  const taxRate = data?.taxRate ?? 0, total = data ? Docs.totalOf(data) : cents(row.amount);
  const art = data?.showQr && row.kind === "invoice" && status !== "paid" ? Docs.paymentArt() : null;
  return {
    kind: row.kind, ref: row.id, number: row.number, status, issued: row.issued, until: row.until, items, subtotal, taxRate,
    tax: Math.max(0, cents(total - subtotal)), total,
    payUrl: row.kind === "invoice" && status !== "paid" ? payLink(data?.payUrl) : null,
    pay: art ? { venmo: art.venmo.url, zelle: art.zelle.url } : null,
  };
}

collab.setBilling({
  on: () => features.on("finance"),
  ready,
  exists: (ref: BillingRef) => !!finance().billingDoc(ref.kind, ref.id),
  info(refs: BillingRef[], locked: boolean): BillingInfo {
    if (locked) return { locked: true, attached: [], missing: 0, choices: [] };
    const attached: BillingInfo["attached"] = [];
    let missing = 0;
    for (const ref of refs) {
      const row = finance().billingDoc(ref.kind, ref.id);
      if (!row) { missing++; continue; }
      attached.push({ ...ref, number: row.number, client: row.client, status: row.overdue ? "overdue" : row.status, total: row.document ? Docs.totalOf(row.document.data) : row.amount, shown: !!shownStatus(row) });
    }
    const choices = finance().billingChoices().filter((row) => !refs.some((r) => r.kind === row.kind && r.id === row.id))
      .map((row) => ({ kind: row.kind, id: row.id, number: row.number, client: row.client, status: row.overdue ? "overdue" : row.status, total: row.document ? Docs.totalOf(row.document.data) : row.amount }));
    return { locked: false, attached, missing, choices };
  },
  shared(refs: BillingRef[]): SharedBillingDoc[] {
    const out: SharedBillingDoc[] = [];
    for (const ref of refs) {
      const row = finance().billingDoc(ref.kind, ref.id);
      const status = row && shownStatus(row);
      if (row && status) out.push(shared(row, status));
    }
    return out;
  },
  art: (which: "venmo" | "zelle") => Docs.paymentArt()?.[which].png ?? null,
});
