// The Market's own words about what each kind of thing can and can't do, and how it's kept safe: one place, so the
// screen (src/views/settings-catalog.tsx) and the phone's page (server/app-line/pages/market.ts) say the same.
export type Piece = { kind: "skin" | "layout" | "addon" | "feature"; name: string };
export const SKIN = {
  can: ["Changes colors, corners and lettering"],
  cant: ["read your files or messages", "run anything", "load anything from the internet"],
  shelved: ["Every file has to match the one on the shelf, or it isn't installed", "Read before it's saved: nothing in it can call out or run", "Goes back to your old look in one press"],
  yours: ["Made on this OS, and it stays here"],
};
export const ADDON = { checked: ["Runs on your computer, so only official add-ons can be installed", "Tried in a separate copy of your OS first", "Put back on its own if your OS doesn't start cleanly with it"] };
export const SETUP = {
  cant: ["bring anybody's files, messages or keys with it"],
  checked: ["You see every piece before anything is installed", "Each piece is checked on its own", "All of it goes in, or none of it does"],
};
/** A setup's pieces worth naming: not the layout every OS has, which nobody would pick. */
export const worthNaming = <T extends Piece>(pieces: readonly T[]) => pieces.filter((x) => x.name !== "Standard layout");
export const pieceDoes = (x: Piece) => (x.kind === "skin" ? `Puts on ${x.name}` : x.kind === "feature" ? `Switches on ${x.name}` : `Adds ${x.name}`);
/** Who made it, and whether a person sent it in. */
export const madeBy = (x: { author: string; official: boolean; inCatalog?: boolean }) =>
  x.author ? (x.official || x.inCatalog === false ? `By ${x.author}` : `Sent in by ${x.author}`) : x.official ? "Official" : "Yours";
/** An add-on that only has its id ("comment-desk") reads as a name ("Comment Desk"). */
export const addonName = (a: { id: string; name: string }) => (a.name === a.id ? a.id.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") : a.name);
