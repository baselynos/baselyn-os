// An Office deck in memory and on disk: the .bwdeck JSON (lib/slides.ts DeckFile), what each layout's fields are, and
// the helpers the editor shares. Pure: the tests and the demo samples use it too.
import { STOCK } from "../../lib/instance.ts";
import { OFFICE_LAYOUTS, LAYOUTS, blankSlide, cleanDeck, themeOf, type DeckFile, type Ground, type LayoutId, type Slide } from "../../lib/slides.ts";

export function parseDeck(text: string): DeckFile {
  let j: unknown;
  try { j = JSON.parse(text); } catch { throw new Error("This presentation file is damaged (it isn't valid JSON)."); }
  if (!j || typeof j !== "object" || !Array.isArray((j as any).slides)) throw new Error("This isn't a presentation the OS made.");
  return cleanDeck(j);
}
export const serializeDeck = (d: DeckFile) => JSON.stringify(cleanDeck(d), null, 1) + "\n";

/** A slide in a deck's theme: plain decks start on the theme's own ground, without the Field Manual's sample words.
 *  The owner's own sample words and pictures are his: on anyone else's OS the Field Manual starts without them too. */
export function newSlide(layout: LayoutId, theme: string, n: number): Slide {
  const T = themeOf(theme), b = blankSlide(layout, n, STOCK);
  const s: Slide = STOCK || layout !== "list" ? b : { ...b, label: "WHO'S TALKING", title: "YOUR NAME", items: [{ head: "WHAT YOU DO", text: "One line about it" }, { head: "WHERE", text: "One line about it" }, { head: "WHY LISTEN", text: "One line about it" }], image: null };
  if (T.id === "field") return STOCK || layout !== "title" ? s : { ...s, sub: "YOUR NAME · THE DATE", image: null };
  const ground: Ground = T.ground;
  switch (layout) {
    case "title": return { ...s, ground, tag: "", title: "Presentation title", sub: "Your name · the date", image: null };
    case "image": return { ...s, ground, label: "", title: "A picture worth showing", sub: "" };
    default: return { ...s, ground };
  }
}
export const newDeck = (title: string, theme = "plain"): DeckFile => cleanDeck({ title, theme, slides: [{ ...newSlide("title", theme, 1), title: title || "Presentation title" }] });

// Which fields a layout uses (the inspector shows only these).
export type Uses = { tag?: boolean; label?: boolean; sub?: string; items?: "rows" | "bullets" | "columns" | "bars"; image?: "photo" | "screen"; headline?: string };
export const USES: Record<LayoutId, Uses> = {
  title: { tag: true, sub: "Line under the headline", image: "photo", headline: "Headline" },
  bullets: { label: true, sub: "Bottom line", items: "bullets", headline: "Heading" },
  columns: { label: true, sub: "Bottom line", items: "columns", headline: "Heading" },
  image: { label: true, sub: "Caption", image: "screen", headline: "Heading" },
  quote: { sub: "Who said it", headline: "The quote" },
  section: { label: true, sub: "Line under it", headline: "Section title" },
  statement: { label: true, sub: "Bottom line", headline: "The one big line" },
  cards: { label: true, sub: "Bottom line", items: "rows", headline: "Heading" },
  steps: { label: true, sub: "Bottom line", items: "rows", headline: "Heading" },
  list: { label: true, sub: "Bottom line", items: "rows", image: "photo", headline: "Heading" },
  compare: { label: true, sub: "Bottom line", items: "columns", headline: "Heading" },
  proof: { label: true, sub: "Bottom line", items: "rows", image: "screen", headline: "Heading" },
  bars: { label: true, sub: "Bottom line", items: "bars", headline: "Heading" },
  picture: { image: "screen" },
  html: {},
};
export const MORE_LAYOUTS = LAYOUTS.filter((l) => !OFFICE_LAYOUTS.some((o) => o.id === l.id));
export const layoutName = (id: LayoutId) => OFFICE_LAYOUTS.find((l) => l.id === id)?.name ?? LAYOUTS.find((l) => l.id === id)?.name ?? "Imported slide";
