// What Settings → Updates and Settings → Add-ons & Skins are told when a request of theirs fails (server/index.ts):
// the server decides here, at its edge, which words the owner may see. A message from the OS's own code (a refusal
// written for the owner: "An OS update is running…") goes out marked `plain: true`, and only a message marked so is
// shown as it is (src/lib/api.ts, src/lib/plain-error.ts). Anything else (an error nobody wrote for the owner: a file
// system's, a parser's, a library's) goes out as one fixed sentence, unmarked, so the screen shows its own words; the
// details go to the server's log only. A message that looks raw (a path, an HTTP status, markup, a system error code)
// never goes out, whoever wrote it.
import { looksRaw } from "../src/lib/plain-error.ts";
import { sanitizeLogText } from "./skin.ts";

/** Sent for a failure that has no words of its own for the owner (not marked plain: the screen shows its own). */
export const OWNER_FALLBACK = "Something went wrong on your OS. Try again in a moment.";

export type OwnerError = { error: string; plain?: true };

/** The body for a refusal written for the owner: marked plain when it reads as plain words, else the fixed sentence
 *  (and the text goes to the log under `where`). */
export function ownerError(text: unknown, where: string): OwnerError {
  const t = typeof text === "string" ? text.trim() : "";
  if (t && t.length <= 400 && !looksRaw(t)) return { error: t, plain: true };
  console.warn(`bwos: ${where}: a refusal that isn't plain words was held back: ${sanitizeLogText(String(text ?? ""))}`);
  return { error: OWNER_FALLBACK };
}

/** The body for an error nobody wrote for the owner (thrown): always the fixed sentence; its details go to the log. */
export function ownerFailure(e: unknown, where: string): OwnerError {
  const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  console.warn(`bwos: ${where} failed: ${sanitizeLogText(detail)}`);
  return { error: OWNER_FALLBACK };
}
