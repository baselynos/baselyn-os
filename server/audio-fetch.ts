import type { Agent } from "undici";

let dispatcher: Agent | undefined;

const quoted = (name: string) => name.replace(/\n/g, "%0A").replace(/\r/g, "%0D").replace(/"/g, "%22");
/** The form as one Blob, written as fetch writes it (files stay on disk until they're read). Handed a FormData, Node 26
 *  goes on feeding the upload after the other side has hung up or the caller gave up, and the late error it throws
 *  reaches nobody and ends the process (Node 22 doesn't). A Blob is read only as it's sent. */
export function formBody(form: FormData) {
  const boundary = `----bwos-${crypto.randomUUID()}`, pieces: (string | Blob)[] = [];
  for (const [name, value] of form) {
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="${quoted(name.replace(/\r?\n|\r/g, "\r\n"))}"`;
    if (typeof value === "string") pieces.push(`${head}\r\n\r\n${value.replace(/\r?\n|\r/g, "\r\n")}\r\n`);
    else pieces.push(`${head}; filename="${quoted(value.name)}"\r\nContent-Type: ${value.type || "application/octet-stream"}\r\n\r\n`, value, "\r\n");
  }
  return { body: new Blob([...pieces, `--${boundary}--\r\n`]), type: `multipart/form-data; boundary=${boundary}` };
}

export async function fetchAudio(url: string, init: RequestInit & { body: FormData; signal: AbortSignal }) {
  // The caller's signal bounds the whole request, including reading the response body.
  // Load Undici after Node's FormData has initialized the built-in default dispatcher.
  const { Agent } = await import("undici");
  init.signal.throwIfAborted();
  dispatcher ??= new Agent({ headersTimeout: 0, bodyTimeout: 0 });
  const { body, type } = formBody(init.body), headers = new Headers(init.headers);
  headers.set("content-type", type);
  const options = { ...init, body, headers, dispatcher };
  return fetch(url, options);
}
