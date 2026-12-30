// Demo mode's Office list: made-up files only (what each one contains is built in the browser — src/office/demo.ts).
import type { OfficeFolder, OfficeRecent } from "./office.ts";
import { stock } from "./instance.ts";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
export const DEMO_OFFICE_FOLDER: OfficeFolder = { loc: "l/demo", label: "Library → Documents (sample)" };
/** The sample deck: the owner's is about his own crew (src/office/demo.ts); anyone else's is a made-up workshop. */
export const DEMO_DECK = stock("OP-02 Walkthrough", "Spring Workshop");
export const demoOfficeRecent = (): OfficeRecent[] => [
  { loc: "l/demo/Essay - Why Checklists Work.docx", name: "Essay - Why Checklists Work.docx", kind: "doc", where: "Library → Documents (sample)", at: ago(12), size: 18_400 },
  { loc: "l/demo/Proposal - Technical Approach.docx", name: "Proposal - Technical Approach.docx", kind: "doc", where: "Library → Documents (sample)", at: ago(40), size: 21_300 },
  { loc: "l/demo/Shop Budget.xlsx", name: "Shop Budget.xlsx", kind: "sheet", where: "Library → Documents (sample)", at: ago(95), size: 9_800 },
  { loc: `l/demo/${DEMO_DECK}.bwdeck`, name: `${DEMO_DECK}.bwdeck`, kind: "deck", where: "Library → Documents (sample)", at: ago(60 * 26), size: 6_200 },
  { loc: "l/demo/Parts Order Form.pdf", name: "Parts Order Form.pdf", kind: "pdf", where: "Library → Documents (sample)", at: ago(60 * 50), size: 41_000 },
];
/** The sample proposal's two lines written the way a buzzword generator would, and what the helper's Plainer (or
 *  Shorter) makes of each in demo mode (src/office/doc/helper.tsx canned), so AI check → Rework shows a real change. */
export const DEMO_REWRITES: Record<string, string> = {
  "In today's rapidly evolving landscape, it is important to note that our team will leverage cutting-edge tools to deliver a seamless, holistic experience.":
    "We use tools the county's staff already know, so nothing new gets in their way.",
  "Furthermore, our robust methodology ensures pivotal outcomes across every stakeholder group.":
    "Every office gets the same steps, and each one signs off before we move on.",
};
export const demoOfficeFolders = () => ({ default: DEMO_OFFICE_FOLDER, folders: [DEMO_OFFICE_FOLDER] });
