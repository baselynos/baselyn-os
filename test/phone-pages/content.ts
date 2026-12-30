// A made-up bakery's content for the Content phone page: three videos (one being written, one blocked, one out),
// a long list of ideas, X posts in every state, and one Instagram post with two generated pictures.
// It is written through the Content modules themselves, into the throwaway OS's own data folder, before that OS starts.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Demo } from "./demo.ts";
import { put, square } from "./library.ts";
import { addDays, dayOf } from "../../src/lib/family.ts";

export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
/** Ids of what was made, for the test to open. */
export const made = { script: "", blocked: "", out: "", idea: "", link: "", suggested: "", second: "", draft: "", gram: "", needs: [] as string[] };
/** The script video ships ten days from the day the OS is made (on the test clock, test/clock.ts, so the day it is made
 *  is the day it is read), so its day is always written out ("Tue Dec 15") and never "Today", "Tomorrow" or a bare
 *  weekday. Until 2026-12-05 it was a fixed 2026-12-04, which read "Today" on Dec 4 and "Yesterday" on Dec 5. */
export const ship = { made: "", day: "" };
/** The ship day in words, worked out here rather than by the OS's own words.ts: weekday, month and day, with the
 *  year only when it isn't the year it was made in. */
export function shipWords() {
  const at = Date.parse(ship.day + "T12:00:00Z"), utc = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(at).replace(/,/g, "");
  return ship.day.slice(0, 4) === ship.made.slice(0, 4)
    ? utc({ weekday: "short", month: "short", day: "numeric" }) : utc({ weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

export const demo: Demo = {
  config(cfg, box) {
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }] };
    cfg.content.roots.push({ id: "ig", name: "Harbor Street Bakery", path: join(box.dir, "ig"), platform: "instagram", brand: "harbor" });
    mkdirSync(join(box.dir, "ig"));
  },
  env: () => ({ BWOS_PREVIEWS: "off" }),
  async seed(box) {
    Object.assign(process.env, { BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data"), BWOS_PREVIEWS: "off", NODE_ENV: "test" });
    put(join(box.library, "Inbox", "Studio", "2026-11-26_honey-loaf-plate__studio.png"), await square("#f5b301"), 3_600_000);
    const content = await import("../../server/content.ts"), x = await import("../../server/x.ts"), instagram = await import("../../server/instagram.ts");

    ship.made = dayOf(Date.now(), "America/Los_Angeles");
    ship.day = addDays(ship.made, 10);
    const script = content.create({ title: "Three new plates in the front-window light", status: "script", folder: { mode: "create", rootId: "yt" },
      fields: { topic: "Shoot each plate on the bone board by the window before 10 AM. One wide, one close, one with a hand reaching in.", shipDate: ship.day } });
    content.update(script.id, { nextAction: "Record the honey loaf take", waitingOn: "Nadia, for the new plates" });
    writeFileSync(join(box.yt, script.folder!, "01-script", "script.md"), `# Three new plates\n\nOpen on the window. The upload key is ${FAKE_KEY}.\n`);
    made.needs = [content.addNeed(script.id, { kind: "b-roll", label: "Close-up of the honey loaf, 5 seconds" }).id,
      content.addNeed(script.id, { kind: "thumbnail", label: "Thumbnail with the front window", owner: "editor" }, "tomas").id,
      content.addNeed(script.id, { kind: "music", label: "A calm track for the open" }).id,
      content.addNeed(script.id, { kind: "other", label: "A drone shot of the street" }).id];
    content.updateNeed(script.id, made.needs[2], { status: "done" });
    content.updateNeed(script.id, made.needs[3], { status: "dropped" });
    content.addDraft(script.id, { body: "# Three new plates, tighter\n\nStart on the hand reaching in.", note: "Tighter hook" }, "tomas");
    content.attachLibrary(script.id, { path: "Inbox/Studio/2026-11-26_honey-loaf-plate__studio.png" });
    const blocked = content.create({ title: "The counter at opening", status: "ready-to-record" });
    content.update(blocked.id, { blocker: "The new sign is not up yet" });
    const out = content.create({ title: "Why the oven stays on overnight", status: "published", fields: { publishedUrl: "https://video.example/watch/oven" } });
    Object.assign(made, { script: script.id, blocked: blocked.id, out: out.id });

    for (let n = 1; n <= 42; n++) content.addIdea({ title: `Loaf of the day ${String(n).padStart(2, "0")}`, note: "One loaf, one line about it." });
    made.link = content.addIdea({ url: "https://video.example/watch/proofing", title: "How long a loaf should proof", note: "Worth ten minutes.", tags: ["bread"] }).id;
    made.idea = content.addIdea({ title: "A week of bread, one loaf a day", tags: ["series", "bread"],
      note: "Seven short clips, one loaf each morning.\n\nMonday the honey loaf, Tuesday the seeded roll, and so on through the week. Each one ends on the price card. " + "It should feel like standing at the counter. ".repeat(8) }, "tomas").id;

    made.suggested = x.create({ body: "Three new plates in the window this week. Come see the honey loaf before 10.", why: "The new plates are the news this week." }, "tomas").id;
    made.second = x.create({ body: "We proof every loaf overnight. Here is why.", why: "Ties to the oven video." }, "default").id;
    made.draft = x.create({ body: "The front window sign goes up Friday." }).id;
    x.create({ body: "Closed Thursday for the holiday. Back Friday at 7.", state: "approved", day: "2026-12-03" });
    x.update(x.create({ body: "The seeded roll is back." }).id, { state: "posted" });
    x.update(x.create({ body: "An old joke about yeast." }, "tomas").id, { state: "dismissed" });

    const gram = instagram.create({ title: "The honey loaf, three ways", format: "carousel", brand: "harbor",
      caption: "Three plates, one loaf. In the window all week.\n\n#bread #bakery" }, "tomas");
    const folder = join(box.dir, "ig", gram.folder!);
    writeFileSync(join(folder, "01-source", "plate-one.png"), await square("#f5b301"));
    writeFileSync(join(folder, "01-source", "plate-two.png"), await square("#c0392b"));
    made.gram = gram.id;
  },
};
