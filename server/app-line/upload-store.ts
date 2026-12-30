import { join } from "node:path";
import { config, DATA } from "../config.ts";
import { sendJournal } from "./send-journal.ts";
import { makeUploads } from "./uploads.ts";

// The phone line's uploads and the send journal that holds some of them, one of each for the whole OS: the line uses
// them while it's on, and the hourly sweep (`phone-line.ts`) uses them whether it's on or not.
const dir = join(DATA, "app-line");
export const journal = sendJournal(dir);
export const uploads = makeUploads(dir, journal.retained, config.appLine.maxUploadBytes, journal.holds);
