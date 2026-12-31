// What an agent stopped to ask about, in plain words for the owner: "Restart a service", never the reason Hermes writes
// for itself ("stop/restart system service"). Hermes gives a fixed list of reasons (its approval patterns, joined with
// "; " when a step has several); each is matched here by its words. A reason this doesn't know gets a general line and
// is never shown raw. The step itself is always shown whole beside these words: they say what kind of thing it is, and
// never that it's safe. Pure, no imports: the server (server/chat-approvals.ts) and the Crew chat both read it.

type Kind = { is: RegExp; title: string; why: string };

// The most serious first: a step with several reasons is named by the first one it matches.
const KINDS: Kind[] = [
  { is: /reverse shell|exfiltration|credential file into|access to (?:SSH|Hermes) |metadata endpoint/i, title: "Read or send keys and sign-ins", why: "It could hand your keys or sign-ins to someone else. Say no unless you asked for exactly this." },
  { is: /format (?:drive|filesystem)|wipe (?:disk|free)|\bdd to|disk partition|disk copy|block device|root filesystem|drive root|system directory|home directory|shadow cop|delete backups|fork bomb/i, title: "Wipe or overwrite a disk or main folder", why: "It can erase a whole disk or folder for good." },
  { is: /shutdown|reboot|poweroff|\binit 0|boot configuration/i, title: "Shut down or restart the computer", why: "Everything running on that computer stops." },
  { is: /recursive delete|destructive delete|delete in root|find -delete|find -exec|xargs with rm|destructive flag|quiet switch|wipe Hermes|rm\b.*(?:delete|recursive)/i, title: "Delete files for good", why: "Files it deletes don't go to a trash you can open." },
  { is: /SQL (?:DROP|DELETE|TRUNCATE)|modify Hermes session store|overwrite Hermes session/i, title: "Delete or change saved records", why: "It changes a database directly, and there may be no undo." },
  { is: /force push/i, title: "Replace the shared copy of some code", why: "It overwrites the online copy, history included." },
  { is: /git (?:reset|clean|branch)/i, title: "Throw away code changes that weren't saved", why: "Changes nobody saved are gone after this." },
  { is: /volume (?:rm|prune)|system prune|container destruction/i, title: "Remove a running app's container or its saved data", why: "Its saved data can go with it." },
  { is: /hermes (?:gateway|update)|gateway process|launchd service|gateway outside|self-termination/i, title: "Restart or stop the agents", why: "Anything your agents are in the middle of stops." },
  { is: /approval settings|agent-instruction|Hermes config/i, title: "Change its own rules or settings", why: "It could change what it's allowed to do without asking." },
  { is: /credential|shell-rc|\.ssh|SSH/i, title: "Change a file that holds keys or sign-in settings", why: "A wrong change here can lock you out." },
  { is: /remote (?:content|script)|just-downloaded|Invoke-Expression|iwr/i, title: "Run a program straight from the internet", why: "Nobody has looked at that program first." },
  { is: /obfuscation|decoded content|encoded command/i, title: "Run a program that's written in code nobody can read", why: "What it does is hidden, so it can't be checked by reading it." },
  { is: /container lifecycle/i, title: "Stop or restart a service", why: "Whatever uses it is down until it's back." },
  { is: /kill/i, title: "Force a running program to close", why: "Work it hadn't saved is lost." },
  { is: /service/i, title: "Stop or restart a service", why: "Whatever uses it is down until it's back." },
  { is: /remote daemon|daemon redirect|default daemon|alternate daemon/i, title: "Run something on another computer", why: "It works on a different computer than usual." },
  { is: /uninstall/i, title: "Uninstall a program", why: "Other things may need that program." },
  { is: /registry|system config|system file/i, title: "Change this computer's settings", why: "It changes how the whole computer runs." },
  { is: /project env|env\/config/i, title: "Change an app's settings file", why: "The app reads its settings from it." },
  { is: /immediate execution/i, title: "Run a small script it wrote", why: "The safety check can't tell ahead of time what a script will do." },
  { is: /writable|permission|chown|chmod|ACLs|Everyone access/i, title: "Change who can open or run some files", why: "People or programs could get in where they couldn't before." },
  { is: /sudo|privilege/i, title: "Run a step with full control of the computer", why: "With full control, nothing on that computer is off limits to it." },
  { is: /execute_code|script execution|program execution|heredoc|shell (?:command|execution)|interpreter/i, title: "Run a small script it wrote", why: "The safety check can't tell ahead of time what a script will do." },
];
const OTHER: Omit<Kind, "is"> = { title: "Run a step that needs your OK", why: "Its safety check wasn't sure about this step." };

export type PlainStep = { title: string; why: string };

/** The kind of step, and why it stopped to ask. `reason` is Hermes' own words for it. */
export function plainStep(reason: string | null | undefined): PlainStep {
  const words = typeof reason === "string" ? reason : "";
  const found = KINDS.filter((kind) => kind.is.test(words));
  if (!found.length) return { title: OTHER.title, why: OTHER.why };
  return { title: found[0].title, why: [...new Set(found.map((kind) => kind.why))].slice(0, 3).join(" ") };
}

/** Is there anything in this step to read: a letter, a digit or a sign that shows on screen? One of blanks, or of marks
 *  nobody can see, is never one to say yes to. (A few letters show as nothing: the "ignorable" ones and the empty Braille
 *  cell.) The phone line (home/src/bridge.ts) and the agents' plug-in (bwapp/asks.py) have the same rule. */
export const readable = (command: string | null | undefined) => /(?![\p{DI}\u2800])[\p{L}\p{N}\p{P}\p{S}]/u.test(command ?? "");
