// Studio → Video on the phone: the clips made, newest first, each opening in the app's viewer. Read-only.
// It reads what is filed in the Library. Nothing here makes a clip, asks a price or reaches an engine.
import { clips, length, madeFact, type Made } from "./media.ts";
import { definePage, money } from "./kit.ts";

const isClip = (asset: Made) => asset.type === "video" && !!asset.meta?.preset?.startsWith("video:");
const price = (usd: unknown) => typeof usd === "number" && usd > 0 ? money(usd) : "";

export default definePage({
  area: "video",
  fact: () => madeFact(isClip, "clip"),
  page: (ctx) => clips(ctx, {
    title: "Video", pick: isClip, tag: "VIDEO", one: "clip", hint: "Find a clip", empty: "No clips yet. Make one in Video on your OS.",
    facts: (asset) => { const clip = asset.meta?.video ?? {}; return [typeof clip.model === "string" && clip.model, length(Number(clip.seconds)), clip.audio === false && "no sound", price(clip.usd)]; },
  }),
});
