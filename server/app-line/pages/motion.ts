// Studio → Motion on the phone: the motion graphics that were rendered, newest first, each opening in the app's
// viewer with its poster on the row. Read-only. A version that is written but not rendered yet plays only in the
// Edit Bay on the OS, so it is not listed here.
import { clips, madeFact, type Made } from "./media.ts";
import { definePage } from "./kit.ts";

// a rendered film and its poster are filed together, with the engine that drew them and "<film>/v<version>"
const isFilm = (asset: Made) => asset.type === "video" && !!asset.meta?.engine;
const version = (asset: Made) => asset.meta?.jobId?.match(/\/v(\d+)$/)?.[1];

export default definePage({
  area: "motion",
  fact: () => madeFact(isFilm, "film"),
  page: (ctx) => clips(ctx, {
    title: "Motion", pick: isFilm, tag: "VIDEO", one: "film", hint: "Find a film", empty: "No films yet. Make one in Motion on your OS.",
    facts: (asset) => [version(asset) && `Version ${version(asset)}`, asset.meta?.note && "made from your notes"],
    poster: (asset, all) => all.find((other) => other.type === "image" && !!other.meta?.engine && !!asset.meta?.jobId && other.meta?.jobId === asset.meta.jobId),
  }),
});
