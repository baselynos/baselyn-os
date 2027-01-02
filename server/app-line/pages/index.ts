// Every area's phone page. To add one: write pages/<area>.ts (pages/README.md), then add its import and its name
// to the list, each on a line of its own, so two people adding areas never touch the same line.
import type { PageDef } from "./kit.ts";
import approvals from "./approvals.ts";
import artifacts from "./artifacts.ts";
import calendar from "./calendar.ts";
import callDesk from "./call-desk.ts";
import channels from "./channels.ts";
import content from "./content.ts";
import family from "./family.ts";
import files from "./files.ts";
import kitchen from "./kitchen.ts";
import library from "./library.ts";
import market from "./market.ts";
import motion from "./motion.ts";
import music from "./music.ts";
import office from "./office.ts";
import pages from "./pages.ts";
import projects from "./projects.ts";
import recap from "./recap.ts";
import review from "./review.ts";
import schedules from "./schedules.ts";
import school from "./school.ts";
import skills from "./skills.ts";
import songs from "./songs.ts";
import studio from "./studio.ts";
import usage from "./usage.ts";
import video from "./video.ts";
import voice from "./voice.ts";
import web from "./web.ts";

export const PAGES: readonly PageDef[] = [
  approvals,
  artifacts,
  calendar,
  callDesk,
  channels,
  content,
  family,
  files,
  kitchen,
  library,
  market,
  motion,
  music,
  office,
  pages,
  projects,
  recap,
  review,
  schedules,
  school,
  skills,
  songs,
  studio,
  usage,
  video,
  voice,
  web,
];
