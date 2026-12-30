import { blocked } from "../blocked.ts";
import { cleanName, listedName } from "../files.ts";
import { fail } from "./shared.ts";

export const PROJECT_FILE_MAX = 2 * 1024 ** 3;
export const PROJECT_BATCH_MAX = 8 * 1024 ** 3;

export function projectUploadName(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 255 || !raw.trim() || /[/\\\p{Cc}\p{Cf}]/u.test(raw))
    fail("failed", "Use a file name without a path.");
  const name = cleanName(raw).normalize("NFC").trim();
  if (!name || name.startsWith(".") || !listedName(name) || blocked(name) || Buffer.byteLength(name) > 235)
    fail("failed", "Choose a plain file name without a key or login.");
  return name;
}
