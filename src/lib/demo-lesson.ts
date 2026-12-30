// A made-up how-to video for demo mode's Help (lib/demo-help.ts lists them; an add-on brings its own through
// addons/client.ts `demo.helpLessons`). Poster pictures are sample art; nothing plays in demo mode. No imports, so an
// add-on can use it without a loop through addons/client.ts.
export const DEMO_LESSON_FOLDER = "How-to videos";
export const demoLesson = (n: number, id: string, question: string, area: string, next: string, steps: string[], secs: number, link: string | null = null) => {
  const dir = `${DEMO_LESSON_FOLDER}/How-to ${String(n).padStart(2, "0")} - ${question.replace(/[?]/g, "")}`, base = `${dir}/how-to-${String(n).padStart(2, "0")}-${id}`;
  return {
    id: `demo-${String(n).padStart(2, "0")}-${id}`, number: n, question, title: "", series: "Sample: getting started", area, next, steps, help: [] as string[], link, made: "2026-10-19T09:15:00.000Z", demo: true,
    video: {
      wide: { mp4: `${base}-wide.mp4`, poster: `${base}-wide.jpg`, vtt: `${base}-wide.vtt`, seconds: secs },
      phone: { mp4: `${base}-phone-9x16.mp4`, poster: `${base}-phone-9x16.jpg`, vtt: `${base}-phone.vtt`, seconds: secs + 1 },
    },
  };
};
