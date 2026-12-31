// Settings → Training: every how-to video this OS can show, in one place, to play right there. Each one has
// Steps (its answer in Help, when one asks the same question) and Take me there (where that answer goes, Search and the
// space picker too; with no answer, where the lesson starts, from its lesson.json). The videos are the ones Help reads (server/help.ts, Library → How-to videos); a video for an area this OS
// doesn't have stays out, as in Help.
import { useStore } from "../lib/store";
import { has } from "../lib/instance";
import { HELP_TOPICS, LESSON_AREAS } from "../lib/help-topics";
import { lessonShown, lessonTopic, type HelpLesson } from "../lib/help";
import { Button, EmptyLine, Loading, Sec } from "../components/ui";
import { titleCase } from "../lib/title-case";
import { helpTopics } from "../lib/help-mine";
import { useData } from "../lib/data";
import { HELP_NAMES, takeMeThere, useHelpCtx, useLessons, Video } from "./help";

export function TrainingSettings() {
  const { d } = useStore();
  const ctx = useHelpCtx();
  const data = useLessons();
  const topics = helpTopics(useData().config);
  if (!data) return <Loading label="Loading the videos…" />;
  const list = data.lessons.filter((l) => {
    if (!lessonShown(l, LESSON_AREAS, has)) return false;
    const t = lessonTopic(l, HELP_TOPICS, HELP_NAMES);
    return !t || topics.includes(t);
  });
  if (!list.length) return <div className="panel"><EmptyLine>{data.note ?? "No how-to videos yet."}</EmptyLine></div>;
  const series = [...new Set(list.map((l) => l.series))].map((name) => [name, list.filter((l) => l.series === name)] as [string, HelpLesson[]]);
  return (
    <div className="training">
      {series.map(([name, lessons], i) => (
        <section key={name} className="help-group">
          <Sec label={titleCase(name || "How-To Videos")} help={i === 0 ? `Short videos of the OS: the real screens, a pointer that shows where to click, and a voice that says what to do. Play one here, open its steps, or go straight there.${data.standard ? " They come from baselynos.app, and one you've played stays on your OS." : ""}` : undefined} />
          <div className="training-grid">
            {lessons.map((l) => {
              const t = lessonTopic(l, HELP_TOPICS, HELP_NAMES);
              return (
                <div key={l.id} className="training-card">
                  <Video l={l} ctx={ctx} />
                  <div className="training-btns">
                    {(t || l.link) && <Button size="sm" onClick={() => (t ? takeMeThere(t, d) : d({ type: "link", url: l.link! }))}>Take me there</Button>}
                    {t && <Button size="sm" kind="ghost" onClick={() => d({ type: "help", topic: t.id })}>Steps</Button>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
