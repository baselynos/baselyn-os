// Studio → Voice on the phone: the takes spoken, newest first, each playing in the app's viewer. Read-only.
// A take's title is the words that were spoken. Nothing here speaks anything.
import { size } from "./kit.ts";
import { clips, madeFact, maker, type Made } from "./media.ts";
import { definePage } from "./kit.ts";

const isTake = (asset: Made) => asset.type === "audio" && !!asset.meta?.preset?.startsWith("voice:");
// a voice with a plain name ("eve") is shown by it; one known only by a code is not named
const voice = (asset: Made) => { const id = asset.meta?.preset?.slice(6) ?? ""; return /^[a-z]{2,20}$/i.test(id) ? `Voice: ${id.charAt(0).toUpperCase()}${id.slice(1).toLowerCase()}` : ""; };

export default definePage({
  area: "voice",
  fact: () => madeFact(isTake, "take"),
  page: (ctx) => clips(ctx, {
    title: "Voice", pick: isTake, tag: "AUDIO", one: "take", hint: "Find a take by its words", empty: "No voice takes yet. Make one in Voice on your OS.",
    facts: (asset) => [voice(asset), asset.agent && asset.agent !== "studio" && `for ${maker(asset.agent)}`, size(asset.size)],
  }),
});
