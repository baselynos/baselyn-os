// Demo mode — Help: made-up how-to videos, so the Help page looks the way it does with real ones (a video beside an
// answer, "More videos" for one no answer asks). Poster pictures are sample art (lib/demo-art.ts); nothing plays in
// demo mode, and nothing here came from the Library. An add-on's own come from addons/client.ts (`demo.helpLessons`,
// e.g. the business add-on's Leads videos), in number order. Served by lib/demo-api.ts; checked by test/demo-guard.test.ts.
import type { AddonClient } from "./addon.ts";
import { ADDON_CLIENTS } from "../../addons/client.ts";
import { DEMO_LESSON_FOLDER, demoLesson } from "./demo-lesson.ts";

export const demoHelpLessons = () => {
  const extra = (ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => c.demo?.helpLessons ?? []);
  const core = [
    // "Next" goes on to the first of an add-on's videos when there is one
    demoLesson(1, "where-is-everything", "Where is everything?", "Getting around", extra[0]?.question ?? "", ["Every area has a button on the left", "Command = your home screen", "Click Search"], 30, "/?view=command"),
    demoLesson(4, "sample-tour", "A quick tour of the sample data", "Getting around", "", ["Turn on demo mode", "Click around"], 24),
  ];
  return { folder: DEMO_LESSON_FOLDER, note: null, lessons: [...core, ...extra].sort((a, b) => a.number - b.number) };
};
