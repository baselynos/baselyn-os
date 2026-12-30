// Year Recap on the phone (docs/RECAP.md). An app that draws it itself (`can: ["data"]`) gets the numbers and plays the
// same scenes as the OS; any other gets the same story as a page of sentences.
import * as recap from "../../recap.ts";
import { scenesFor } from "../../../src/lib/recap/scenes.ts";
import { definePage, doc, fail, section, text } from "./kit.ts";

export default definePage({
  area: "recap",
  async fact() {
    const r = (await recap.answer(null, false)).recap;
    return r ? { fact: `${r.year}: ${r.title.name}` } : null;
  },
  async page(ctx) {
    const [which, extra] = ctx.parts, year = which ? Number(which) : null;
    if (extra || (which && !/^20\d\d$/.test(which))) fail("not-found", "That page is no longer there. Go back and open it again.");
    // (a look only reads: the counting is the OS's own, once a night, except the very first time)
    const a = await recap.answer(year, !recap.counted()), r = a.recap;
    const counting = a.counting !== null && !r;
    return doc("Year Recap", r ? [section(r.title.name), text(r.title.line), ...scenesFor(r).filter((s) => s.id !== "card").map((s) => text(s.words)), a.note ? text(a.note, "quiet") : null] : [], {
      data: { v: 1, recap: r, counting: a.counting, years: a.years, ...(a.note ? { note: a.note } : {}) },
      ...(a.years.length > 1 && r ? { tabs: a.years.slice(0, 6).map((y) => ({ label: String(y), path: String(y), on: y === r.year })) } : {}),
      ...(counting ? { every: 5 } : {}),
      empty: counting ? `Counting your year: ${Math.round((a.counting ?? 0) * 100)}% done. The first time takes a few minutes.` : "Your recap starts once you've sent your agents a dozen messages.",
    });
  },
});
