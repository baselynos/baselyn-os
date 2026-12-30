// xAI (Grok) for Studio → Video: the owner's SuperGrok sign-in that Hermes holds (studio.video.xai, server/xai-video.py),
// NEVER the xAI API key. Settings → Sign-ins opens a terminal running Hermes' own device-code
// sign-in (`hermes auth add xai-oauth --no-browser`: an accounts.x.ai link and a code, then it waits until approved).
// That terminal's environment has no XAI_API_KEY or xAI base-URL override in it. Imports only config, so pty.ts can use it.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { config } from "./config.ts";
import { shellQuote } from "./agy.ts";

export const xaiVideoOn = () => { const x = config.studio.video?.xai; return !!x && typeof x === "object"; };
// the hermes command: ~/.local/bin/hermes where it's installed (the VM), else hermes on PATH (BWOS_HERMES_CLI: tests)
export const hermesCli = () => process.env.BWOS_HERMES_CLI || (existsSync(join(homedir(), ".local", "bin", "hermes")) ? join(homedir(), ".local", "bin", "hermes") : "hermes");
export const xaiLoginCommand = () => `${shellQuote(hermesCli())} auth add xai-oauth --no-browser`;
export function xaiLoginEnv(base: Record<string, string>): Record<string, string> {
  const env = { ...base };
  delete env.XAI_API_KEY; delete env.XAI_BASE_URL;
  return env;
}
/** xAI publishes no allowance for a SuperGrok sign-in (2026-10-19: not in its docs, its API or Hermes). */
export const NO_ALLOWANCE = "xAI publishes no allowance for a SuperGrok sign-in, so how much is left can't be shown.";
