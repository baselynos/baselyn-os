// The pictures a Crew step looked at or made. Pure, and the one reader of a step's pictures: the server reads each step
// with it from Hermes' history (server/comms.ts messageTurns, before a result is clipped), the route reads Hermes' own
// database with it before it serves one (server/step-pictures.ts), and the page reads a step still being streamed with it
// (src/views/chat-steps.tsx). Nothing here opens or fetches anything.
//
// Where Hermes puts a picture in a step (v0.23.6, read 2026-12-09):
//   • vision_analyze: what went in, `image_url` (a path, a web address or a data: address; only the first two count).
//   • image_generate: what went in, `image_url` / `reference_image_urls` (pictures it started from), and what came back,
//     JSON `{success, image, host_image?, agent_visible_image?, additional_images?}`. `host_image` is the file on this
//     machine when Hermes gives it, else `image` (a path, or a web address from a hosted model); `agent_visible_image` is
//     the same file as a sandboxed terminal sees it, so it's never a second picture. video_generate: what went in.
//   • browser_vision and browser_exec: the screenshot, `screenshot_path` at the top of the tool's own JSON result. Hermes
//     wraps a browser tool's result in an `<untrusted_tool_result source="<tool>">` block (agent/tool_dispatch_helpers.py),
//     and a browser_exec result whose screenshot it attached for the model ends in one line saying so; both come off
//     exactly, and then the whole rest must be that JSON. A path merely written in a result (a page, a file read, a search)
//     is never a screenshot.
//   • browser_get_images: web addresses in what came back: shown as plain links, never fetched.
// A web address is kept without its sign-in, query or fragment (where tokens ride): what every reader gets is already plain.
// A call through Hermes' tool bridge (`tool_call` with `{calls: [{name, arguments}]}`) is read as the call inside it. A
// result Hermes stored as parts (`\0json:[{type, text}, …]`) is read as its text parts, as the history's own API gives it.

export type StepLike = { name: string; args?: unknown; output?: unknown };
/** A step's pictures: files by absolute path (made first, then looked at) and web addresses. `made` and `shots` say which
 *  of the files the step made and which are screenshots (the rest it looked at). */
export type StepPictures = { files: string[]; links: string[]; made?: string[]; shots?: string[] };

/** At most this many of each per step: a step that names more shows these. */
export const PICTURES_PER_STEP = 12;
/** A result or an argument list longer than this is never read for pictures (a picture step's is a few KB). */
export const MAX_RESULT = 64 * 1024;
const MAX_PATH = 1024;
const NAME = /^[A-Za-z][\w.-]{0,127}$/;
const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

/** Hermes' tool bridge: one call inside `tool_call` is that call (its name and its arguments). Anything else is itself. */
export function unwrapBridge<T extends { name: string; args?: unknown }>(t: T): T {
  if (t.name !== "tool_call") return t;
  const a = parsed(t.args);
  const calls = a && typeof a === "object" ? (a as any).calls : null;
  if (!Array.isArray(calls) || calls.length !== 1) return t;
  const c = calls[0];
  if (!c || typeof c !== "object" || typeof c.name !== "string" || !NAME.test(c.name)) return t;
  return { ...t, name: c.name, args: parsed(c.arguments) ?? c.arguments ?? null };
}

const parsed = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  if (v.length > MAX_RESULT) return null;
  try { return JSON.parse(v); } catch { return null; }
};

// a lone half of a surrogate pair: not a string a URL or a path can carry (encodeURIComponent throws on one)
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** A path a step may name as a picture: absolute, plain (no `..` part, no control character, well formed), not too long. */
export function plainPicturePath(v: unknown): v is string {
  return typeof v === "string" && v.length > 1 && v.length <= MAX_PATH && v.startsWith("/") && !/[\u0000-\u001f\u007f]/.test(v)
    && !LONE.test(v) && !v.split("/").includes("..");
}
const webAddress = (v: unknown): v is string => typeof v === "string" && v.length <= 2048 && /^https?:\/\/[^\s"'<>]+$/i.test(v) && !LONE.test(v);
/** A web address as a picture's link: its scheme, host (and port) and path only; null for anything that isn't one. */
export function plainLink(v: unknown): string | null {
  if (!webAddress(v)) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:" || !u.host) return null;
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch { return null; }
}

// what went in that is a picture, by tool
const IN: Record<string, readonly string[]> = {
  vision_analyze: ["image_url"],
  image_generate: ["image_url", "reference_image_urls"],
  video_generate: ["image_url", "reference_image_urls"],
};
const SHOT_TOOLS: Record<string, true> = { browser_vision: true, browser_exec: true };
const IMAGES_TOOL = "browser_get_images";
const IMAGE_ADDRESS = /"(?:src|url)"\s*:\s*"(https?:\/\/(?:[^"\\\s]|\\.){1,2040})"/gi;
/** The tools whose result can carry a picture (the server reads only these results). */
export const RESULT_TOOLS: readonly string[] = ["image_generate", "browser_vision", "browser_exec", IMAGES_TOOL];

const STORED_JSON = "\u0000json:";
const MAX_STORED = 16 * 1024 * 1024;
/** A tool's result as text: a string as it is, and parts (as the history's API gives them, or as Hermes stores them,
 *  `\0json:` first) as their text parts joined. Null for anything else. */
export function resultText(v: unknown): string | null {
  let parts: unknown = v;
  if (typeof v === "string") {
    if (!v.startsWith(STORED_JSON)) return v;
    // stored parts carry the screenshot the model was shown (a data: address of a few hundred KB) beside the text, so the
    // parts may be large; their text is held to MAX_RESULT where it's read
    if (v.length > MAX_STORED) return null;
    try { parts = JSON.parse(v.slice(STORED_JSON.length)); } catch { return null; }
  }
  if (!Array.isArray(parts)) return null;
  return parts.map((p) => (p && typeof p === "object" && typeof (p as any).text === "string" ? (p as any).text : "")).join("");
}

// Hermes' wrapping of a browser tool's result: its own first line and the line it adds, then the result, then its close.
// Hermes defangs the tag inside the result, so the one close is the last line. Another tool's name in it: not this result.
const WRAPPED = /^<untrusted_tool_result source="([^"\n]{1,128})">\n[^\n]*\n\n([\s\S]*)\n<\/untrusted_tool_result>$/;
const ATTACHED = /\n\nThe screenshot from this call is attached[^\n]{0,200}$/;
function unwrapped(name: string, text: string): string | null {
  const m = WRAPPED.exec(text);
  if (!m) return text;
  return m[1] === name ? m[2] : null;
}
// a JSON object, also when it came as a JSON string holding one (one level)
function object(text: string): Record<string, unknown> | null {
  let v = parsed(text.trim());
  if (typeof v === "string") v = parsed(v.trim());
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** The pictures a step looked at or made. Never throws: a step it can't read has none. */
export function stepPictures(step: StepLike): StepPictures {
  try { return read(step); } catch { return { files: [], links: [] }; }
}

function read(step: StepLike): StepPictures {
  const t = unwrapBridge({ name: typeof step?.name === "string" ? step.name : "", args: step?.args });
  const name = t.name;
  const files: string[] = [], links: string[] = [], made: string[] = [], shots: string[] = [];
  const pic = (v: unknown, kind?: "made" | "shot") => {
    if (webAddress(v)) { const l = plainLink(v); if (l && !links.includes(l) && links.length < PICTURES_PER_STEP) links.push(l); return; }
    if (!plainPicturePath(v) || files.includes(v) || files.length >= PICTURES_PER_STEP) return;
    files.push(v);
    if (kind === "made") made.push(v);
    if (kind === "shot") shots.push(v);
  };
  const raw = resultText(step?.output);
  const text = raw !== null && raw.length <= MAX_RESULT ? raw : null;
  // made: what came back
  if (text && name === "image_generate") {
    const j = object(text);
    if (j && j.success === true) {
      pic(plainPicturePath(j.host_image) ? j.host_image : j.image, "made");
      if (Array.isArray(j.additional_images))
        for (const x of j.additional_images.slice(0, PICTURES_PER_STEP)) pic(x && typeof x === "object" ? ((x as any).path ?? (x as any).url) : x, "made");
    }
  }
  if (text && own(SHOT_TOOLS, name)) {
    const body = unwrapped(name, text);
    const j = body === null ? null : object(body.replace(ATTACHED, ""));
    if (j) pic(j.screenshot_path, "shot");
  }
  if (text && name === IMAGES_TOOL) {
    const body = unwrapped(name, text);
    if (body !== null) for (const m of body.matchAll(IMAGE_ADDRESS)) { const u = unescape(m[1]); if (webAddress(u)) pic(u); }
  }
  // looked at: what went in
  const a = parsed(t.args);
  for (const k of own(IN, name) ?? []) {
    const v = a && typeof a === "object" && Object.prototype.hasOwnProperty.call(a, k) ? (a as any)[k] : undefined;
    for (const one of Array.isArray(v) ? v.slice(0, PICTURES_PER_STEP) : [v]) pic(one);
  }
  return { files, links, ...(made.length ? { made } : {}), ...(shots.length ? { shots } : {}) };
}

// a JSON string's escapes, as JSON reads them (a bad one leaves the text as it was, which then isn't a plain address)
function unescape(s: string): string {
  try { return JSON.parse(`"${s}"`); } catch { return s; }
}

/** A step's pictures as plain data from elsewhere (the server's answer): files that are plain paths, links that are plain
 *  web addresses, `made` and `shots` among the files. Null when it isn't that shape. */
export function picturesShape(v: unknown): StepPictures | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const list = (x: unknown, ok: (s: unknown) => boolean) => (Array.isArray(x) && x.length <= 4 * PICTURES_PER_STEP && x.every(ok) ? (x as string[]) : null);
  const files = list(o.files, plainPicturePath), links = list(o.links, (l) => plainLink(l) === l);
  if (!files || !links) return null;
  const among = (k: "made" | "shots") => (o[k] === undefined ? [] : list(o[k], (f) => typeof f === "string" && files.includes(f)));
  const made = among("made"), shots = among("shots");
  if (!made || !shots) return null;
  return { files: [...files], links: [...links], ...(made.length ? { made: [...made] } : {}), ...(shots.length ? { shots: [...shots] } : {}) };
}

/** The name of the OS's own event with a step's pictures in a streamed turn (server/step-pictures.ts liveSteps). */
export const LIVE_PICTURES = "os.step.pictures";
const CHAT_ID = /^[A-Za-z0-9_.-]{1,128}$/;
/** The OS's own event in a streamed turn (server/step-pictures.ts liveSteps): which step, by the order the steps started
 *  (0 first), its pictures, and the chat they're in when Hermes has since moved the turn to a continuation. Null for
 *  anything else. */
export function livePictures(v: unknown): { step: number; pics: StepPictures; chat?: string } | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (!Number.isInteger(o.step) || (o.step as number) < 0 || (o.step as number) > 100_000) return null;
  const pics = picturesShape(o.pics);
  if (!pics) return null;
  if (o.chat !== undefined && (typeof o.chat !== "string" || !CHAT_ID.test(o.chat))) return null;
  return { step: o.step as number, pics, ...(typeof o.chat === "string" ? { chat: o.chat } : {}) };
}
