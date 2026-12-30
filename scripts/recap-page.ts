// Makes the page the phone's app plays Year Recap in (src/lib/recap/phone.ts, docs/RECAP.md): one script with the scenes
// and both typefaces inside it, as a TypeScript file the app keeps. Run it again whenever src/lib/recap/ changes:
//   node scripts/recap-page.ts <the app's folder>/src/recap/show.ts
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { build } from "vite";
import { HABITS, LAUGHS } from "../src/lib/recap/habits.ts";
import { KIND } from "../src/lib/recap/words.ts";

const HERE = join(import.meta.dirname, "..", "src", "lib", "recap");
const font = (name: string) => `data:font/woff2;base64,${readFileSync(join(HERE, name)).toString("base64")}`;
// The player's own rules, as the browser has them (views/recap.css), on a page that is nothing but the show.
const CSS = `html,body,#show{margin:0;height:100%;overflow:hidden;background:#073FF0;-webkit-text-size-adjust:100%}
#show{position:relative;touch-action:manipulation;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.recap-canvas{display:block;width:100%;height:100%}
.recap-bars{position:absolute;left:16px;right:16px;top:var(--bars,12px);display:flex;gap:4px;pointer-events:none}
.recap-bars i{position:relative;flex:1;height:3px;border-radius:2px;overflow:hidden}
.recap-bars i::before{content:"";position:absolute;inset:0;background:currentColor;opacity:.28}
.recap-bars b{position:relative;display:block;height:100%;background:currentColor;transform:scaleX(0);transform-origin:0 0}
.recap-words{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.recap-tap{position:absolute;inset:0 0 0 32%;padding:0;border:0;background:none;outline-offset:-8px;-webkit-tap-highlight-color:transparent}
.recap-tap.back{inset:0 68% 0 0}`;

export async function page(): Promise<string> {
  const out = await build({
    configFile: false, logLevel: "error", root: HERE, define: { FONTS: JSON.stringify({ display: font("FunnelDisplay.woff2"), sans: font("FunnelSans.woff2") }) },
    build: { write: false, target: ["safari17", "chrome111"], lib: { entry: join(HERE, "phone.ts"), formats: ["iife"], name: "yearRecap" } },
  });
  const chunk = (Array.isArray(out) ? out : [out]).flatMap((o) => ("output" in o ? o.output : [])).find((o) => o.type === "chunk");
  if (!chunk) throw new Error("vite made no script");
  const js = chunk.code.trim();
  if (/<\/script|<!--/i.test(js)) throw new Error("the script holds words that would end it early");
  // (the words this copy can draw: the app leaves out one a newer OS sends)
  const knows = { habits: Object.keys(HABITS), laughs: LAUGHS, kinds: Object.keys(KIND) };
  const made = createHash("sha256").update(CSS).update(js).digest("hex").slice(0, 12);
  return `// Made by the OS's scripts/recap-page.ts: the scenes, the player and the video maker of Year Recap, as the OS draws them.
// Never edited here: change src/lib/recap/ in the OS, then run the script again.
export const SHOW = { made: ${JSON.stringify(made)}, knows: ${JSON.stringify(knows)}, css: ${JSON.stringify(CSS)}, js: ${JSON.stringify(js)} };
`;
}
if (basename(process.argv[1] ?? "") === "recap-page.ts") {
  const to = process.argv[2];
  if (!to) { console.error("Say where the app keeps it: node scripts/recap-page.ts <app>/src/recap/show.ts"); process.exit(2); }
  const text = await page();
  writeFileSync(to, text);
  console.log(`${to}: ${Math.round(text.length / 1024)} KB`);
}
