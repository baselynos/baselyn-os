// Demo mode on anyone else's OS: the samples were written for the owner's own channel and look (Field Manual, hazard
// stripes, Operation: Y.O.U.), which mean nothing to a new owner. One list of the plain words that stand in for them,
// used where the samples leave (lib/demo-api.ts) and where file names are made (lib/demo-library.ts), so a file keeps
// one name everywhere. The owner's own OS (STOCK) reads word for word as before.
import { STOCK } from "./stock.ts";

const WORDS: [RegExp, string][] = [
  [/field-manual-poster/g, "flat-poster"], [/field-manual-slides/g, "brand-slides"], [/field-manual-palette/g, "brand-palette"],
  [/Flat Field Manual poster/g, "Flat poster"], [/Field Manual poster/g, "Flat poster"], [/a Field Manual deck/g, "a deck in your brand"], [/Field Manual motifs/g, "brand motifs"], [/Field Manual/g, "brand"],
  [/hazard stripe wipe/g, "clean wipe"], [/hazard stripe/g, "stripe"], [/signal-yellow/g, "bright yellow"], [/signal yellow/g, "bright yellow"],
  [/Night ground/g, "Dark background"], [/night ground/g, "dark background"],
  [/OPERATION: ==Y\.O\.U\.==/g, "THE ==SHOP== SHOW"], [/OPERATION: Y\.O\.U\./g, "THE SHOP SHOW"], [/Operation: Y\.O\.U\./g, "The Shop Show"], [/@operation-you/g, "@the-shop-show"],
];
export const plain = (text: string) => (STOCK ? text : WORDS.reduce((t, [from, to]) => t.replace(from, to), text));
/** The same for a whole answer (plain JSON). */
export const plainJson = <T,>(v: T): T => (STOCK || v === undefined ? v : JSON.parse(plain(JSON.stringify(v))));
