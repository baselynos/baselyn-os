// Run by test/youtube.test.ts as its own process: loads server/youtube.ts with a queued download left over from a "restart"
// and a stand-in yt-dlp that writes a marker when it's started. Loading the module must start nothing (the seal and the
// rest of startup come first); recover(), which server/index.ts calls before it listens, picks the download up.
import { existsSync } from "node:fs";

const marker = process.argv[2];
const yt = await import("../../server/youtube.ts");
await new Promise((r) => setTimeout(r, 800));
const atImport = existsSync(marker);
yt.recover();
const t0 = Date.now();
while (!existsSync(marker) && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 50));
process.stdout.write(JSON.stringify({ atImport, afterRecover: existsSync(marker) }) + "\n");
process.exit(0);
