// Demo mode's Office files: made up here, in the browser, by the same code that writes real ones. Nothing is read from
// or written to the server (AGENTS.md §6k): the list is lib/demo-office.ts, and opening one builds its bytes on the spot.
import { demoOfficeRecent, DEMO_DECK, DEMO_OFFICE_FOLDER, DEMO_REWRITES } from "../lib/demo-office";
import { STOCK } from "../lib/instance";
import type { Slide } from "../lib/slides";
import { extOf, officeKind, type Loc, type OfficeMeta } from "../lib/office";
import { pageBreakParagraph, type DocModel, type PNode } from "./doc/model";

const t = (text: string, ...marks: any[]): PNode => ({ type: "text", text, ...(marks.length ? { marks } : {}) });
const p = (content: PNode[] | string, attrs?: Record<string, unknown>): PNode => ({ type: "paragraph", ...(attrs ? { attrs } : {}), content: typeof content === "string" ? [t(content)] : content });

async function essay(): Promise<Uint8Array> {
  const [{ exportDocx }, { newModel }] = await Promise.all([import("./doc/docx-export"), import("./doc/model")]);
  const m: DocModel = newModel({ lineHeight: 2, spaceAfter: 0, indentFirst: 36, pageNumber: "header-right", pageNumberPrefix: "Rivera " });
  const flat = { indentFirst: 0 };
  m.doc = { type: "doc", content: [
    p("Sam Rivera", flat), p("Professor Okafor", flat), p("ENG 101", flat), p("30 September 2026", flat),
    p("Why Checklists Work", { ...flat, textAlign: "center" }),
    p([t("Checklists seem too simple to matter, which is exactly why they are skipped. A mechanic with twenty years in the shop does not want to be told to torque the lug nuts, and a pilot with ten thousand hours does not want to be told to check the fuel. Yet the evidence from both fields says the same thing: the steps people skip are the boring ones, and the boring ones are where the failures hide. One surgeon calls this "), t("the problem of extreme complexity", { type: "italic" }), t(" (34).")]),
    p("A checklist does not replace skill. It protects skill from memory. When a task has more steps than a person can hold in mind while being interrupted, the list holds them instead, and the expert is free to think about the part that actually needs judgment."),
    p("The best lists are short. They name the five or six steps that are both easy to miss and costly to miss, they fit on one page, and they are read aloud by the person doing the work. A list that tries to cover everything gets skipped just like the steps it was written to protect."),
    pageBreakParagraph(),
    p("Works Cited", { ...flat, textAlign: "center" }),
    p([t("Gawande, Atul. "), t("The Checklist Manifesto: How to Get Things Right", { type: "italic" }), t(". Metropolitan Books, 2009.")], { indentLeft: 36, indentFirst: -36 }),
  ] };
  return exportDocx(m, "Why Checklists Work");
}

// a made-up proposal for a made-up county: mostly plain, with the two lines a buzzword generator writes (DEMO_REWRITES),
// for AI check and the helper's Rework in demo mode
async function proposal(): Promise<Uint8Array> {
  const [{ exportDocx }, { newModel }] = await Promise.all([import("./doc/docx-export"), import("./doc/model")]);
  const m: DocModel = newModel({ spaceAfter: 8 });
  const [buzz1, buzz2] = Object.keys(DEMO_REWRITES);
  m.doc = { type: "doc", content: [
    { type: "heading", attrs: { level: 1 }, content: [t("Technical Approach")] },
    p("RFP 26-014 · Sample County Public Works · records cleanup"),
    p("We will finish the records cleanup in three phases over twelve weeks. We start with a visit to each of the four field offices and talk to the people who use the system every day."),
    p(`${buzz1} ${buzz2}`),
    p("Phase two is the build. Each change goes to one test office first, and the county signs off before it goes any wider."),
    p("Phase three is training: two half-day sessions per office, recorded, with a one-page guide left at every desk."),
    { type: "heading", attrs: { level: 2 }, content: [t("Past Performance")] },
    p("We moved a regional staffing company off paper intake in six weeks. Their staff now book shifts from a phone, and missed shifts dropped by a third in the first quarter."),
  ] };
  return exportDocx(m, "Proposal - Technical Approach");
}

async function deck(): Promise<Uint8Array> {
  const { serializeDeck } = await import("./deck/model");
  // The owner's sample is about his own crew, in his Field Manual; anyone else's is a made-up workshop in the plain theme
  const slides: Slide[] = STOCK ? [
    { id: "d1", layout: "title", ground: "night", tag: "OP-02 // FIVE AGENTS, ONE SHOP", title: "FIVE AGENTS.\n==ONE RULE.==", sub: "OPERATION: Y.O.U. · SAMPLE DECK", image: { src: "/bots/mira.png", x: 50, y: 20 }, notes: "Open on the rule, not the agents." },
    { id: "d2", layout: "bullets", ground: "night", label: "BLK 1 · THE SETUP", title: "WHAT EACH ONE DOES", items: [{ head: "Mira", text: "runs the day" }, { head: "Apollo", text: "makes the pictures" }, { head: "Jade", text: "reads the news" }, { head: "Otto", text: "keeps the books" }, { head: "Vulcan", text: "builds the tools" }], notes: "One line each. Don't explain the stack." },
    { id: "d3", layout: "columns", ground: "bone", label: "BLK 2 · THE RULE", title: "BEFORE AND AFTER", items: [{ head: "Before", text: "Every agent asks me\nI answer all day\nNothing ships" }, { head: "After", text: "They ask each other first\nI approve the risky part\nWork ships overnight" }] },
    { id: "d4", layout: "quote", ground: "night", title: "An agent that can't say ==no== isn't helping.", sub: "the one rule", notes: "Pause here." },
  ] : [
    { id: "d1", layout: "title", ground: "bone", title: "Spring Workshop", sub: "Sam Rivera · a sample deck", notes: "Say hello, then the plan for the hour." },
    { id: "d2", layout: "bullets", ground: "bone", title: "What we'll cover", items: [{ head: "", text: "Why checklists work" }, { head: "", text: "Writing one that gets used" }, { head: "", text: "Trying it on a real task" }] },
    { id: "d3", layout: "columns", ground: "bone", title: "Before and after", items: [{ head: "Before", text: "Steps kept in your head\nOne gets skipped\nThe job is done twice" }, { head: "After", text: "Six lines on one page\nRead aloud\nDone once" }] },
    { id: "d4", layout: "quote", ground: "night", title: "A list protects ==skill== from memory.", sub: "the one idea to keep", notes: "Pause here." },
  ];
  return new TextEncoder().encode(serializeDeck({ app: "bwos-deck", version: 1, title: DEMO_DECK, theme: STOCK ? "field" : "plain", slides }));
}

const budget = async () => { const [{ writeXlsx }, { demoBook }] = await Promise.all([import("./sheet/io"), import("./sheet/demo")]); return writeXlsx(demoBook()); };
const BUILD: Record<string, () => Promise<Uint8Array | null>> = { docx: essay, bwdeck: deck, xlsx: budget, pdf: async () => (await import("./pdf/demo")).demoPdf() };

export async function demoFile(loc: Loc): Promise<{ meta: OfficeMeta; bytes: Uint8Array } | null> {
  const row = demoOfficeRecent().find((r) => r.loc === loc);
  const ext = extOf(loc), kind = officeKind(loc);
  if (!row || !kind || !BUILD[ext]) return null;
  const bytes = await (row.name.startsWith("Proposal") ? proposal() : BUILD[ext]());
  if (!bytes) return null;
  return { bytes, meta: { loc, name: row.name, ext, kind, size: bytes.length, rev: "demo", mtime: row.at, writable: true, why: null, where: DEMO_OFFICE_FOLDER.label, folder: DEMO_OFFICE_FOLDER.loc, canCreate: false, hasOriginal: false } };
}
