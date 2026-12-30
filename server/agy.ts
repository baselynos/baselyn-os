// The Antigravity CLI (agy), Studio's Google engine (config studio.google): what every agy run the OS starts shares —
// Studio's takes (studio.ts), the Sign-ins check and Test (signins.ts) and the Sign in terminal (pty.ts). Its updater
// stays off: what's installed changes only when the owner updates it (`agy update`). The rest is the environment the
// caller built with server/child-env.ts (never process.env).
// Imports nothing of the OS's, so a test can load it on its own.

export const agyEnv = (base: Record<string, string>): Record<string, string> => ({ ...base, AGY_CLI_DISABLE_AUTO_UPDATE: "true" });

// With these set, agy takes the terminal for an SSH session and offers a different sign-in. The OS's terminal isn't
// one: without them agy asks "Select login method" (Google OAuth), prints a link, and takes the code back.
export const SSH_VARS = ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"];

/** One word for a POSIX shell: as it is when it's plain, else single-quoted. */
export const shellQuote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
/** What the Sign in terminal types, and what Sign-ins copies where terminals are off: agy itself, interactive. */
export const agyLoginCommand = (bin: string) => `AGY_CLI_DISABLE_AUTO_UPDATE=true ${shellQuote(bin)}`;

// `agy -p /usage` answers in a few seconds with no model call: the plan's limits, per group of models (Gemini; Claude and
// GPT; Gemini 4 Argon), each bucket with the share left and when it resets. Studio's Google engine runs on the Gemini
// group. A run that reads them is signed in.
export type Bucket = { window: string; name: string; left: number; resetAt: string | null };
export type PlanGroup = { name: string; buckets: Bucket[] };
export function planUsage(answer: any): PlanGroup[] | null {
  const groups: any[] = Array.isArray(answer?.command?.data?.groups) ? answer.command.data.groups : [];
  const out = groups.map((g) => ({
    name: String(g?.name ?? "").trim().slice(0, 80),
    buckets: (Array.isArray(g?.buckets) ? g.buckets : []).filter((b: any) => typeof b?.remaining_fraction === "number" && Number.isFinite(b.remaining_fraction)).map((b: any) => ({
      window: String(b.window ?? "").slice(0, 20), name: String(b.name ?? "").trim().slice(0, 80),
      left: Math.min(1, Math.max(0, b.remaining_fraction)),
      resetAt: typeof b.reset_time === "string" && !Number.isNaN(Date.parse(b.reset_time)) ? b.reset_time : null,
    })),
  })).filter((g) => g.name && g.buckets.length);
  return out.length ? out : null;
}
export type Usage = { weekly: number | null; weeklyReset: string | null; fiveHour: number | null; fiveHourReset: string | null };
/** The Gemini group's weekly and 5-hour limits: what Studio's pictures draw on. */
export function geminiUsage(groups: PlanGroup[] | null): Usage | null {
  const g = groups?.find((x) => /^gemini models$/i.test(x.name));
  const w = g?.buckets.find((b) => b.window === "weekly"), h = g?.buckets.find((b) => b.window === "5h");
  if (!w && !h) return null;
  return { weekly: w?.left ?? null, weeklyReset: w?.resetAt ?? null, fiveHour: h?.left ?? null, fiveHourReset: h?.resetAt ?? null };
}
