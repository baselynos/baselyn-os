// A take: a clip filmed on the phone with Record It (Content → Film), put where it belongs and written down on its clip.
// One upload at a time, each finished before the next begins, so a take that landed is on its clip whatever happens to
// the one after it. Asked again with the same upload (the answer was lost, the OS restarted) it answers that same take:
// where it really is, whatever the clip has been pointed at since. A try cut off halfway leaves the phone's upload here,
// and the next one finds out how far it got before it does anything: the file it finds must be that very recording
// (file-mark.ts), and a folder that can't be reached is waited for, never gone round.
//   · the Inbox: inbox.ts `keep` marks the upload before the file shows, and looks for it in the Inbox and in Done;
//   · a video's folder: where the file is about to show is kept with the upload first (uploads.ts `takePlace`).
import * as content from "../content.ts";
import { fileMark } from "../file-mark.ts";
import { typeOf } from "../library.ts";
import { ROLLS, type Take } from "../../src/lib/ideas.ts";
import { namedFor, type LineInbox } from "./inbox.ts";
import type { Filed } from "./protocol/messages.ts";
import { fail, lookup } from "./shared.ts";
import { uploads } from "./upload-store.ts";

type Inbox = Pick<LineInbox, "keep" | "holds">;
const BY = content.OWNERS[0];
const going = new Map<string, { clip: string; take: Promise<Take> }>();
const clipOf = (id: string) => lookup(content.ideas().find((idea) => idea.id === id), "That clip is no longer in Content.");
/** An upload is a take while the page's button sent it up, or once it's marked as one for the Inbox. */
const sent = (device: string, id: string) => uploads.file(device, id, uploads.useOf(device, id) === "inbox" ? "inbox" : "project");

/** This upload going in right now, if it is. It's a take of the one clip it was pressed into: any other is turned away,
 *  never answered with that clip's take. */
function goingIn(device: string, id: string, clipId: string) {
  const now = going.get(`${device}:${id}`);
  if (now && now.clip !== clipId) fail("failed", "That video is going on another clip right now.");
  return now?.take;
}

/** Every one of these is a video, looked at before any goes in. */
export function mustBeVideos(inbox: Inbox, device: string, clipId: string, ids: string[]) {
  const { takes } = clipOf(clipId);
  for (const id of ids) {
    if (takes.some((take) => take.id === id) || goingIn(device, id, clipId)) continue;
    if (inbox.holds(id, device)) fail("failed", "That file is already in your Inbox.");
    const { name, size } = sent(device, id);
    if (!size || (typeOf(name) !== "video" && !/\.3gp$/i.test(name))) fail("failed", `“${name}” isn’t a video. Pick the clip you filmed.`);
  }
}

/** The OS's word to the phone that filmed it: this very upload is a take of this clip, and how big it is. The size is the
 *  recording's own, read from the disk as it was put away (its mark); each way in checks the file under its last name too.
 *  Null for a take from before marks: then the phone keeps its copy. */
export function receiptOf(take: Take, clip: string): Filed | null {
  const size = Number(/^(\d+)-/.exec(take.mark ?? "")?.[1] ?? 0);
  return size ? { transfer: take.id, where: take.asset ? "video" : "inbox", clip, size } : null;
}

/** Puts one upload away and writes it down on the clip; the same one again answers the take it already is. */
export function keepTake(inbox: Inbox, device: string, id: string, clipId: string, note: string): Promise<Take> {
  const now = goingIn(device, id, clipId);
  if (now) return now;
  const key = `${device}:${id}`, take = put(inbox, device, id, clipId, note).finally(() => going.delete(key));
  going.set(key, { clip: clipId, take });
  return take;
}
async function put(inbox: Inbox, device: string, id: string, clipId: string, note: string): Promise<Take> {
  const clip = clipOf(clipId), had = clip.takes.find((take) => take.id === id);
  if (had) return had;
  if (inbox.holds(id, device)) fail("failed", "That file is already in your Inbox.");
  const file = sent(device, id), mark = lookup(await fileMark(file.abs), "Start the upload again."), at = new Date().toISOString();
  if (uploads.useOf(device, id) !== "inbox") {
    let place = uploads.takePlace(device, id);
    const before = place && await content.takeFiled(place.video, place.rel, file, BY);
    if (before === "away") fail("failed", "That video’s folder can’t be reached right now. Try again when it’s back.");
    let asset = before;
    const video = content.videoOf(clip);
    if (!asset && video) {
      const roll = clip.roll ?? ROLLS[1].id, name = lookup(namedFor(clip.title, file.name), "That clip needs a shorter name.");
      asset = await content.addTakeFile(video.id, { ...file, name }, roll, BY, (rel) => { place = uploads.takePlace(device, id, { video: video.id, roll, rel }); });
    }
    if (asset && place) {
      const take: Take = { id, name: asset.name, at, mark, asset: asset.id, video: place.video, roll: place.roll };
      content.addTakes(clipId, [take]);
      try { uploads.discard(device, id, "project"); } catch { console.warn("[app-line] Could not remove a take's upload."); }
      return take;
    }
  }
  uploads.asTake(device, id);
  const take = (name: string): Take => ({ id, name, at, mark });
  return take(await inbox.keep(id, device, clip.title, note, (name) => { content.addTakes(clipId, [take(name)]); }));
}
