// A key pasted into chat by accident, seen before it's sent (shared by the web and the server; the phone app keeps the
// same rules in app/src/store/secretshape.ts). Only shapes a service gives its own secret keys: a false alarm here
// stops an ordinary message, so a long word, a hash, an id or a public key is never one. This looks; it never keeps,
// logs or sends what it saw, and says only whose key it looks like. (server/redact.ts is the wide net for what is shown.)
const SHAPES: [RegExp, string][] = [
  [/sk-ant-[A-Za-z0-9_-]{32,}/, "Anthropic key"],
  [/sk-or-v1-[a-f0-9]{48,}/, "OpenRouter key"],
  [/sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{32,}/, "OpenAI key"],
  [/sk-[A-Za-z0-9]{40,}/, "OpenAI key"],
  [/xai-[A-Za-z0-9]{40,}/, "xAI key"],
  [/(?:sk|rk)_live_[A-Za-z0-9]{16,}/, "Stripe key"],
  [/whsec_[A-Za-z0-9+/=]{24,}/, "webhook secret"],
  [/EAAA[A-Za-z0-9_-]{56,64}/, "Square key"],
  [/sq0csp-[A-Za-z0-9_-]{40,}/, "Square key"],
  [/gh[pousr]_[A-Za-z0-9]{36,}/, "GitHub token"],
  [/github_pat_[A-Za-z0-9_]{50,}/, "GitHub token"],
  [/xox[abeprs]-[A-Za-z0-9-]{20,}/, "Slack token"],
  [/AKIA[A-Z0-9]{16}/, "Amazon key"],
  [/AIza[A-Za-z0-9_-]{35}/, "Google key"],
  [/hf_[A-Za-z0-9]{34}/, "Hugging Face token"],
  [/re_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}/, "Resend key"],
  [/tskey-(?:auth|api|client)-[A-Za-z0-9-]{20,}/, "Tailscale key"],
  [/[MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,40}/, "Discord bot token"],
];
// (whole on both sides, a setting's NAME= aside: a run of the same characters around it is a longer word, a picture's data or a hash)
const WHOLE = SHAPES.map(([re, what]) => [new RegExp(`(?<![A-Za-z0-9_+/-])${re.source}(?![A-Za-z0-9_+/=-])`), what] as const);
const PEM = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/;
const UNSEEN = /[\u200b-\u200f\u2060\ufeff]/g;

/** The first key a text looks like it holds: whose, and the key itself for the private box to take over (null for a
 *  private key, which runs over many lines and belongs in a file). */
export function findKey(text: unknown): { what: string; value: string | null } | null {
  if (typeof text !== "string" || text.length < 16) return null;
  const t = text.replace(UNSEEN, "");
  if (PEM.test(t)) return { what: "private key", value: null };
  for (const [re, what] of WHOLE) { const m = re.exec(t); if (m) return { what, value: m[0] }; }
  return null;
}
/** Whose key a text looks like it holds ("GitHub token"), or null. */
export const keyIn = (text: unknown): string | null => findKey(text)?.what ?? null;
/** "a GitHub token", "an OpenAI key". */
export const withArticle = (what: string) => `${/^[AEIOaeio]|^xAI/.test(what) ? "an" : "a"} ${what}`;
export const keyWarning = (what: string) => `That looks like ${withArticle(what)}. Chat keeps what you send, so it wasn't sent.`;
/** For a box with no private box of its own: said once, and pressing Send again on the same words sends them. */
export const keyWarningTwice = (what: string) => `${keyWarning(what)} Take it out, or press Send again to send it anyway.`;
