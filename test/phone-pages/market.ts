// A made-up Market for its phone page: two skins (one sent in by a person), an add-on and a setup, with pictures, served
// from this computer the way the real list is served from the web. `asked` is every request it got. Nothing here is real.
import "../clock-on.ts";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { computeBundleSha256, computeTemplateSha256 } from "../../server/catalog.ts";
import type { Demo } from "./demo.ts";

const COMMIT = "50d3aa21b4f8c9e0123456789abcdef012345678";
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const webp = (body: string) => Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 "), Buffer.from(body.padEnd(20))]);
export const PICTURES: Record<string, Buffer> = { "pictures/harbor/cover.webp": webp("cover"), "pictures/harbor/small.webp": webp("small"), "pictures/harbor/wide.webp": webp("wide"), "pictures/harbor/home.webp": webp("harbor home"), "pictures/harbor/phone.webp": webp("harbor phone"), "pictures/bakery/home.webp": webp("bakery home") };
const pic = (path: string, label: string, tall = false) => ({ path, sha256: sha256(PICTURES[path]), label, tall });

/** `ground` is the skin's page color: changing it makes a new version of the same skin. */
function skin(id: string, name: string, more: object, ground = "#102030") {
  const files = new Map([["skin.css", Buffer.from(`:root { --bg-0: ${ground}; }\n`)], ["skin.json", Buffer.from(JSON.stringify({ name, defaultTheme: "dark", themeColor: { dark: ground, light: ground } }))]]);
  const pinned = [...files].map(([path, b]) => ({ path, sha256: sha256(b) }));
  return { files, entry: { id, name, version: "1.0.0", path: `skins/${id}`, commit: COMMIT, sha256: computeBundleSha256(pinned), files: pinned, swatches: [ground, "#203040", "#f0f0f0", "#30a0c0"], tags: [], ...more } };
}

export function madeUpMarket() {
  let ground = "#102030", web: Server | undefined;
  const asked: string[] = [];
  const now = () => {
    const skins = [skin("harbor", "Harbor", { description: "Deep blue and calm.", author: "Bruce Works", official: true, tags: ["dark"] }, ground), skin("bakery", "Bakery", { description: "Warm like bread.", author: "Priya N.", official: false })];
    skins.push(skin("meadow", "Meadow", { official: true }));
    const code = ["addon.json", "addon.ts"].map((path) => ({ path, sha256: sha256(Buffer.from(path)) }));
    const recipe = { skin: { id: "harbor", commit: COMMIT, sha256: skins[0].entry.sha256 }, layout: { kind: "core" as const, id: "standard" as const }, addons: [], features: ["school"] };
    const setup = { id: "front-desk", name: "Front Desk", description: "A calm start for a small shop.", version: "1.0.0", author: "Bruce Works", official: true, commit: COMMIT, tags: [], ...recipe };
    return { skins, doc: {
      version: 1, skins: skins.map((s) => s.entry), templates: [{ ...setup, sha256: computeTemplateSha256(setup as never) }],
      addons: [{ id: "tide-clock", name: "tide-clock", description: "Shows the tide.", version: "1.0.0", author: "Bruce Works", category: "Home", official: true, path: "addons/tide-clock", commit: COMMIT, sha256: computeBundleSha256(code), files: code, permissions: [], tags: [] }],
      shop: { commit: COMMIT, picks: ["skin:meadow", "skin:harbor"], send: "https://baselynos.app/market/#/send", items: {
        "skin:meadow": { price: 500 },
        "skin:harbor": { cover: { big: pic("pictures/harbor/cover.webp", ""), small: pic("pictures/harbor/small.webp", "") }, wide: pic("pictures/harbor/wide.webp", ""), line: "Blue water at dusk.", about: "Deep blue, easy on the eyes at night.", pictures: [pic("pictures/harbor/home.webp", "Home"), pic("pictures/harbor/phone.webp", "Phone", true)] },
        "skin:bakery": { line: "Warm like bread.", pictures: [pic("pictures/bakery/home.webp", "Home")] } } },
    } };
  };
  const demo: Demo = {
    async seed() {
      web = createServer((q, r) => {
        const path = new URL(q.url!, "http://x").pathname.slice(1), { skins, doc } = now();
        asked.push(path);
        const file = skins.flatMap((s) => [...s.files].map(([name, b]) => [`${s.entry.path}/${name}`, b] as const)).find(([at]) => at === path)?.[1];
        const body = path === "catalog.json" ? JSON.stringify(doc) : PICTURES[path] ?? file;
        if (body) r.end(body); else r.writeHead(404).end();
      });
      await new Promise<void>((ok) => web!.listen(0, "127.0.0.1", ok));
    },
    env: () => ({ BWOS_CATALOG_URL: `http://127.0.0.1:${(web!.address() as { port: number }).port}`, BWOS_CATALOG_ALLOW_TEST_SOURCE: "1" }),
    cleanup: () => { web?.close(); web?.closeAllConnections(); },
  };
  return { demo, asked, newVersion: () => { ground = "#112233"; } };
}
// (what scripts/phone-page.ts and the checks over every page show: a Market this OS has already looked at)
const ready = madeUpMarket();
export const demo: Demo = { ...ready.demo, async started(_box, owner) { const r = await owner.post("/os/api/catalog/refresh", {}); if (r.status !== 200) throw new Error("The made-up Market did not load"); } };
