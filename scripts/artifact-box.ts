// Artifacts' made-up samples as text, and what the phone app carries from here:
//   src/artifacts/samples.ts      samples/*.html as strings, for demo mode, the tests and the app's practice mode
//   <the app>/src/artifacts/box.ts, model.ts, saver.ts, samples.ts   the closed box, what an artifact is, how it saves and the samples
// Run it again after a change to src/artifacts/{box,model,saver}.ts or samples/*.html:
//   node scripts/artifact-box.ts [<the app's folder>/src/artifacts]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const HERE = join(import.meta.dirname, "..", "src", "artifacts"), read = (f: string) => readFileSync(join(HERE, f), "utf8");
const NOTE = "// Written by the OS's scripts/artifact-box.ts from its src/artifacts, never changed here: change it there, then run that again.\n";
export const samples = () => `${NOTE}export const SAMPLES = {\n${["stack", "island", "cleaning-day"].map((n) => `  ${JSON.stringify(n)}: ${JSON.stringify(read(`samples/${n}.html`))},`).join("\n")}\n} as const;\n`;
export const forApp = () => ({ "box.ts": NOTE + read("box.ts"), "model.ts": NOTE + read("model.ts"), "saver.ts": NOTE + read("saver.ts"), "samples.ts": samples() });
if (basename(process.argv[1] ?? "") === "artifact-box.ts") {
  writeFileSync(join(HERE, "samples.ts"), samples());
  const to = process.argv[2];
  if (to) { mkdirSync(to, { recursive: true }); for (const [name, text] of Object.entries(forApp())) writeFileSync(join(to, name), text); }
  console.log(to ? `samples.ts, and the app's four files in ${to}` : "samples.ts");
}
