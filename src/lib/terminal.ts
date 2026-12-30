// Opening a terminal from anywhere in the OS. Its panel (shell/Terminal.tsx) is a piece of its own, loaded when it's shown.
import { post, type Session } from "./api";
import { isDemo } from "./demo-mode";
import { toast } from "./store";

// A terminal just opened from a button (Sign in, + Shell…) takes the keyboard, so typing or pasting (a sign-in code)
// goes straight into it; until 2026-10-19 the focus stayed on the page and ⌘V went nowhere until a click in the terminal.
let focusNext: string | null = null;
/** Whether this terminal should take the keyboard now (once). */
export const takesKeyboard = (id: string) => { if (focusNext !== id) return false; focusNext = null; return true; };

export async function newTerminal(d: any, reload: () => void, agent: "claude" | "codex" | "shell" | "claude-login" | "codex-login" | "agy-login" | "xai-login", where?: { ws: number | string; path?: string }) {
  if (isDemo()) return toast(d, "Demo mode — terminals are real shells, so they're off");
  try {
    const s = await post<Session>("/os/api/pty", { agent, ...(where ?? {}) });
    focusNext = s.id;
    reload();
    d({ type: "term", id: s.id });
    d({ type: "bottom", open: true });
  } catch (e: any) {
    toast(d, `Terminal failed: ${e.message}`, true);
  }
}
