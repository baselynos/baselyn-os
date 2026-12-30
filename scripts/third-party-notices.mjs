// Run from the checkout, without the network. Lockfiles include dependencies that aren't on this machine.
// Keep the full inventory, including the frontend in devDependencies and Motion's independent install.
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
const read = (file) => readFileSync(resolve(root, file), "utf8");
const json = (file) => JSON.parse(read(file));
const groups = [read("scripts/third-party-assets.md").trim()];
const table = (title, cols, rows) => {
  const line = (cells) => "| " + cells.map((s) => String(s).replaceAll("|", "\\|")).join(" | ") + " |";
  groups.push(["## " + title + " (" + rows.length + ")", "", line(cols), line(cols.map(() => "---")), ...rows.map(line)].join("\n"));
};

const voices = readdirSync(resolve(root, "public/voices")).filter((s) => s.endsWith(".mp3")).sort();
const assets = [...read("src/lib/device/pack.ts").matchAll(/^\s*\['([^']+)', \d+, '[a-f0-9]+', (\w+)/gm)];
if (!assets.length || !voices.length) throw Error("Check the device pack and voice previews");
table("Device downloads", ["File", "Source", "Terms", "Bundled sample"], assets.map(([,file,source]) => {
  const mp3 = file.replace(/\.bin$/, ".mp3");
  const label = { kokoro: "Kokoro ONNX", english: "misaki-js", image: "U-2-Netp" }[source];
  if (!label) throw Error("Review download " + file);
  return [file, label, file === "spacy-tokenizer.json" ? "MIT" : "Apache-2.0", voices.includes(mp3) ? mp3 : "—"];
}));
for (const mp3 of voices) if (!assets.some(([,f]) => f === mp3.replace(/\.mp3$/, ".bin"))) throw Error("Review " + mp3);

// Keep the build graph separate so --check runs offline without compiling the client or importing add-ons.
// Collect actual rendered modules in both the main bundle and workers, including nested dependencies.
const graphFile = "scripts/browser-packages.json";
const lockedCore = json("package-lock.json").packages;
if (process.argv.includes("--build")) {
  const { build } = await import("vite");
  const paths = new Set();
  const capture = () => ({
    name: "collect-notice-packages",
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const id of Object.keys(chunk.modules)) {
          const path = id.replaceAll("\\", "/").split("/node_modules/").slice(1);
          if (!path.length) continue;
          const parts = path.at(-1).split("/");
          path[path.length - 1] = parts.slice(0, parts[0].startsWith("@") ? 2 : 1).join("/");
          paths.add("node_modules/" + path.join("/node_modules/"));
        }
      }
    },
  });
  // The compression plugin reads the built assets from disk. Never reuse the owner's dist directory.
  const outDir = mkdtempSync(resolve(tmpdir(), "baselyn-notices-"));
  try {
    await build({ root, logLevel: "error", plugins: [capture()], worker: { plugins: () => [capture()] }, build: { outDir } });
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
  if (!paths.size || [...paths].some((path) => !lockedCore[path])) throw Error("Browser modules differ from the npm lock");
  writeFileSync(resolve(root, graphFile), JSON.stringify([...paths].sort(), null, 2) + "\n");
}
const browser = new Set(json(graphFile));
if ([...browser].some((path) => !lockedCore[path])) throw Error("Refresh browser notices with --build");

// The published tarballs contain the terms even where the npm license field is absent.
const supplements = {
  "fuzzy@0.1.3": "MIT (LICENSE-MIT)", "khroma@2.1.0": "MIT (license)", "jstat@1.9.6": "MIT (LICENSE)",
  "buffers@0.1.1": "REVIEW — no grant found in package",
};
for (const [dir, title] of [["", "Core npm lock"], ["server/motion-base/", "Optional Motion npm lock"]]) {
  const packages = json(dir + "package-lock.json").packages;
  const rows = [];
  for (const path of Object.keys(packages).filter(Boolean).sort()) {
    const pkg = packages[path], name = path.split("node_modules/").at(-1);
    const direct = Object.hasOwn(packages[""].dependencies ?? {}, name) || Object.hasOwn(packages[""].devDependencies ?? {}, name);
    let terms = pkg.license ?? supplements[name + "@" + pkg.version];
    if (/^(@remotion\/|remotion$)/.test(name) && (!terms || terms.startsWith("SEE LICENSE"))) {
      terms = terms ? "Remotion terms (LICENSE.md)" : "REVIEW — no lock declaration, check Remotion terms";
    }
    const scope = [direct && path === "node_modules/" + name ? "direct" : "transitive", !dir && browser.has(path) ? "browser" : pkg.dev && "dev", pkg.optional && "optional"].filter(Boolean);
    rows.push([name, pkg.version, terms || "REVIEW — license not declared", scope.join(", ")]);
  }
  table(title, ["Package", "Version", "License", "Install"], rows);
}

// Exact release metadata from https://pypi.org/pypi/<name>/<version>/json (omit +cuNNN for upstream).
// Prefer license_expression, then license or classifiers. The snac and shazamio-core wheels supply MIT texts.
// On changing a pin, check the new distribution before updating the offline review file.
const python = json("scripts/python-licenses.json");
for (const dir of ["music-check", "voice-tts", "voice-tts/engines/chatterbox", "voice-tts/engines/phonon"]) {
  const file = "deploy/" + dir + (dir === "music-check" ? "/requirements.txt" : "/requirements.lock.txt");
  const rows = read(file).split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#")).map((line) => {
    const pin = line.replace(/^en-core-web-sm @ .*\/en_core_web_sm-([\d.]+)-py3-none-any\.whl$/, "en-core-web-sm==$1");
    if (!python[pin]) throw Error("Review Python license in " + file + " for " + pin.split(/[ @=]/)[0]);
    return [...pin.split("=="), python[pin]];
  });
  table(file, ["Python package", "Version", "License"], rows);
}

const out = groups.join("\n\n") + "\n";
const file = "THIRD-PARTY-NOTICES.md";
if (process.argv.includes("--check")) {
  if (out !== read(file)) throw Error("Regenerate " + file + " with node scripts/third-party-notices.mjs");
} else writeFileSync(resolve(root, file), out);
