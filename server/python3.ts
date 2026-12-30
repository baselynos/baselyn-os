// The Python this OS's own small helpers run on, or null. Apple's /usr/bin/python3 doesn't count: it's either a stand-in
// that asks to install developer tools, or a build whose TLS can't be held to what the Security Check needs.
import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

const USUAL = ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin"];
export function python3(): string | null {
  const dirs = [...(process.env.PATH ?? "").split(delimiter).filter((d) => isAbsolute(d)), ...USUAL];
  for (const dir of dirs) {
    if (process.platform === "darwin" && dir.replace(/\/+$/, "") === "/usr/bin") continue;
    const at = join(dir, "python3");
    // (a folder this process may not look in has none for it)
    try { if (existsSync(at)) return at; } catch { /* the next one */ }
  }
  return null;
}
