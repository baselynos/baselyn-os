// The words a screen shows for a request that failed (src/lib/api.ts ApiError): the server's own message when the
// server marked it as plain words for the owner (a JSON "error" with "plain": true, server/owner-words.ts), otherwise
// the screen's fixed fallback. Never a status code, a raw response, a file path, a system error code, an "error" the
// server didn't mark, or the browser's own network error. No imports, so the Node tests (and the server) read it as it
// is.

/** Raw things a message may not show: an absolute path, "HTTP 502", markup, a system error code. */
const RAW = /(?:^|[\s"'(:=])(?:~|\/[\w.@-]+)\/[\w.@-]+|\bHTTP\/?\s?\d{3}\b|<\/?[a-z!][^>]*>|\b(?:ENOENT|EACCES|EPERM|EEXIST|EXDEV|ENOTDIR|EISDIR|ENOTEMPTY|ENOSPC|EROFS|EBUSY|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b/;

/** Does `text` hold something raw a message may not show (see RAW)? */
export function looksRaw(text: string): boolean {
  return RAW.test(text);
}

export function plainError(e: unknown, fallback: string): string {
  if (!e || typeof e !== "object" || (e as { plain?: unknown }).plain !== true) return fallback;
  const m = (e as { message?: unknown }).message;
  if (typeof m !== "string") return fallback;
  const t = m.trim();
  if (!t || t.length > 400 || RAW.test(t)) return fallback;
  return t;
}
