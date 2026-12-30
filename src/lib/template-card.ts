// A catalog template's card in Settings → Add-ons & Skins (src/views/settings-catalog.tsx): what its button says and
// whether it opens the setup's review. A setup is looked over whenever it has a plan and something in it isn't on this
// OS yet, even when none of its pieces can be put in here (the review says why each is skipped, and its Install stays
// off until a piece applies). Only a setup whose every piece is already on says "Already set up". A card with no plan
// (the catalog shows them to anyone but the owner's own sign-in on an OS with sign-in on) can't be looked over.

export type TemplatePieceStatus = "install" | "update" | "activate" | "enable" | "already_installed" | "already_on" | "unavailable";

export type TemplateCardInput = {
  plan?: { canInstall: boolean; pieces: { status: TemplatePieceStatus }[] } | null;
  whyNoPlan?: string | null;
};

export type TemplateCardAction = { label: string; opens: boolean; note: string | null };

export const NOTHING_APPLIES = "Nothing in it can be put in on this OS right now. Look it over to see why.";
const NO_PLAN = "This setup can't be looked over here.";

export function templateCardAction(t: TemplateCardInput): TemplateCardAction {
  const plan = t.plan;
  if (!plan) return { label: "Look over & install", opens: false, note: t.whyNoPlan || NO_PLAN };
  if (plan.canInstall) return { label: "Look over & install", opens: true, note: null };
  const allOn = plan.pieces.length > 0 && plan.pieces.every((p) => p.status === "already_installed" || p.status === "already_on");
  if (allOn) return { label: "Already set up", opens: false, note: null };
  return { label: "Look over", opens: true, note: NOTHING_APPLIES };
}

/** The elements Tab moves between inside `root`, in order. */
export function focusables(root: HTMLElement): HTMLElement[] {
  const sel = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
  return [...root.querySelectorAll<HTMLElement>(sel)].filter((el) => !el.hasAttribute("inert") && el.getClientRects().length > 0);
}

/** Keep Tab and Shift+Tab inside `root` (a modal): from its last element Tab goes to its first, from its first (or from
 *  outside it) Shift+Tab goes to its last. Returns whether it moved focus itself. */
export function trapTab(root: HTMLElement, e: KeyboardEvent): boolean {
  if (e.key !== "Tab") return false;
  const all = focusables(root);
  const active = root.ownerDocument.activeElement;
  if (!all.length) { e.preventDefault(); root.focus(); return true; }
  const first = all[0], last = all[all.length - 1];
  const inside = !!active && root.contains(active);
  if (e.shiftKey && (!inside || active === first || active === root)) { e.preventDefault(); last.focus(); return true; }
  if (!e.shiftKey && (!inside || active === last)) { e.preventDefault(); first.focus(); return true; }
  return false;
}
