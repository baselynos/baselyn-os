// The project's private repo: adding (or taking off) a person on GitHub with the `gh` CLI the owner signed in on the
// machine this OS runs on.
//   • Only the owner's own button gets here (server/project-collab.ts registerOwner: the owner's cookie, no Authorization
//     header). No agent key, project key or share-link sign-in can start it.
//   • `gh` runs from argv, never a shell, with childEnv (AGENTS.md §3), and every call names github.com (`--hostname`), so
//     a gh set up for an Enterprise host never sends any of it there. A hard stop: SIGTERM at the time limit, SIGKILL a
//     few seconds later, and the caller gets its answer either way.
//   • The repo's owner and name come from the stored address parsed strictly (src/lib/project-collab.ts parseRepo) and
//     the user name is checked against GitHub's own rule before either reaches argv.
//   • Every change goes to the repository BY ITS NUMBER (`repositories/<id>/…`), never by its address: an address can be
//     renamed away and taken by another repo, and gh following a redirect can turn a DELETE into a GET. Before a change
//     the OS reads the repository by that number (it must answer with the same number); an answer that isn't the
//     expected one for that number counts as not done.
//   • A person is their GitHub ACCOUNT (its number), not their user name: the name is looked up from the number before a
//     removal and its check, and where both sides carry a number they must agree (a name alone is never enough then).
//   • What GitHub gives is what's shown: the repo is read first (an organization's repo has read and write; a personal
//     account's repo gives every collaborator write), and after every change the OS reads back what GitHub holds (the
//     invitation, or the collaborator's access) and reports that. A removal is checked the same way: no invitation left
//     for that account and not a collaborator, or it isn't called done.
//   • What comes back is plain words for the owner's screen and the project's activity. gh's own output (errors, codes,
//     request ids) is never shown: it's read only to pick the sentence.
import { spawn } from "node:child_process";
import { childEnv } from "./child-env.ts";
import {
  GH_ROLE_WORDS, GITHUB_USER, type BridgeRole, type GhRole, type ProjectRepo, type RepoAccess, type RepoFacts, type RepoOffer,
} from "../src/lib/project-collab.ts";

/** The `gh` to run: a stand-in in tests (test/fixtures/fake-gh.mjs), otherwise the one on PATH. */
const ghBin = () => process.env.BWOS_GH_BIN || "gh";
const ms = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
const OUT_MAX = 2 * 1024 * 1024;
const HOST = ["--hostname", "github.com"];

type Run = { code: number | "missing" | "timeout"; out: string; err: string };
function gh(args: string[]): Promise<Run> {
  // What gh needs and no more: the allowlist (PATH, HOME, the XDG folders: where gh keeps its sign-in, hosts.yml or the
  // keyring) and the network group (a proxy or certificate setting, if the machine uses one: gh talks to api.github.com).
  // GH_CONFIG_DIR only when the OS's own environment sets it, so a gh signed in under a moved config folder still finds
  // its sign-in. GH_TOKEN, GITHUB_TOKEN and GH_HOST never pass (childEnv drops every credential-shaped name, and GH_HOST
  // isn't on its list): gh uses its own sign-in, for github.com, by name.
  // GH_PROMPT_DISABLED: never wait on a question; NO_COLOR and GH_NO_UPDATE_NOTIFIER keep its output plain.
  const env = childEnv({
    groups: ["network"],
    extra: { GH_CONFIG_DIR: process.env.GH_CONFIG_DIR, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" },
  });
  const limit = ms("BWOS_GH_TIMEOUT_MS", 20_000), grace = ms("BWOS_GH_KILL_MS", 3_000);
  return new Promise((resolve) => {
    let out = "", err = "", settled = false, timedOut = false;
    const finish = (run: Run) => {
      if (settled) return;
      settled = true;
      clearTimeout(term);
      clearTimeout(kill);
      clearTimeout(last);
      resolve(run);
    };
    let child;
    try {
      child = spawn(ghBin(), args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch {
      return resolve({ code: "missing", out, err });
    }
    // the hard stop: ask it to stop, then make it, then answer whatever it does
    const term = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, limit);
    const kill = setTimeout(() => { child.kill("SIGKILL"); }, limit + grace);
    const last = setTimeout(() => finish({ code: "timeout", out, err }), limit + grace + 1_000);
    child.stdout.on("data", (chunk: Buffer) => { if (out.length < OUT_MAX) out += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { if (err.length < OUT_MAX) err += chunk.toString("utf8"); });
    child.on("error", (error: NodeJS.ErrnoException) => {
      finish({ code: error.code === "ENOENT" || error.code === "EACCES" ? "missing" : 1, out, err });
    });
    child.on("close", (code) => finish({ code: timedOut ? "timeout" : code ?? 1, out, err }));
  });
}

const SIGN_IN = "GitHub isn’t signed in on this OS’s computer, so the OS can’t send invites itself.";
const repoName = (repo: Pick<ProjectRepo, "owner" | "name">) => `${repo.owner}/${repo.name}`;

/** gh's error text, read only to choose plain words. Nothing of it is passed on. */
function failure(r: Run, what: { user?: string; removing?: boolean; repo: string }): string {
  if (r.code === "missing") return "GitHub’s command-line tool isn’t on this OS’s computer. Use GitHub’s own page instead.";
  if (r.code === "timeout") return "GitHub didn’t answer in time. Try again in a minute.";
  const said = `${r.err}\n${r.out}`, user = what.user ?? "them";
  if (/auth login|not logged in|authentication|HTTP 401/i.test(said)) return `${SIGN_IN} Use GitHub’s own page instead.`;
  if (/HTTP 404/i.test(said)) return `GitHub couldn’t find ${what.repo}${what.removing || !what.user ? "" : ` or the user ${user}`}, or this OS’s GitHub sign-in can’t manage it.`;
  if (/HTTP 403/i.test(said)) return `This OS’s GitHub sign-in isn’t allowed to ${what.removing ? "take people off" : "add people to"} ${what.repo}.`;
  if (/HTTP 422/i.test(said)) return what.removing ? `GitHub wouldn’t take ${user} off ${what.repo}.` : `GitHub wouldn’t add ${user}. Check the user name.`;
  if (/HTTP 5\d\d|could not resolve|connection|timeout|network/i.test(said)) return "Couldn’t reach GitHub just now. Try again in a minute.";
  return what.removing ? `GitHub didn’t take ${user} off. Try again, or use GitHub’s own page.` : `GitHub didn’t add ${user}. Try again, or use GitHub’s own page.`;
}
const json = (text: string): unknown => { try { return text.trim() ? JSON.parse(text) : null; } catch { return undefined; } };
const record = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, any> : null);
const posInt = (v: unknown) => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : null);
const ROLES: readonly GhRole[] = ["read", "triage", "write", "maintain", "admin"];
const role = (v: unknown): GhRole | null => ROLES.find((r) => r === v) ?? null;
const said404 = (r: Run) => /HTTP 404/i.test(`${r.err}\n${r.out}`);
/** Nothing was changed: gh isn't there (nothing was sent), or GitHub clearly refused (it answered 401, 403, 404 or 422).
 *  Anything else that isn't success (no answer in time, a dropped connection, a 5xx) leaves it unknown whether the
 *  change was made. */
const refused = (r: Run) => r.code === "missing" || (r.code !== "timeout" && /HTTP (401|403|404|422)\b/i.test(`${r.err}\n${r.out}`));

/** Whether this OS's gh is signed in to github.com itself (not only an Enterprise host). */
async function signedIn(): Promise<{ gh: RepoAccess["gh"]; message: string }> {
  const r = await gh(["auth", "status", "--hostname", "github.com"]);
  if (r.code === "missing") return { gh: "missing", message: "GitHub’s command-line tool isn’t on this OS’s computer, so the OS can’t send invites itself." };
  if (r.code === 0) return { gh: "ready", message: "This OS can send GitHub invites for you." };
  if (r.code === "timeout") return { gh: "signed-out", message: "GitHub didn’t answer in time, so the OS can’t send invites right now." };
  return { gh: "signed-out", message: SIGN_IN };
}

// ── The repo itself: its number, whose it is, private or not, and whether this sign-in may add people ──
const NAME_PART = /^[A-Za-z0-9._-]{1,100}$/;
/** GitHub's answer about a repository, or null when it isn't a whole one (no number, no owner/name). */
function factsOf(v: unknown): RepoFacts | null {
  const body = record(v), id = posInt(body?.id), full = typeof body?.full_name === "string" ? body.full_name : "";
  const m = /^([^/]+)\/([^/]+)$/.exec(full);
  if (!body || !id || !m || !GITHUB_USER.test(m[1]) || !NAME_PART.test(m[2])) return null;
  return {
    id, fullName: full, owner: m[1], name: m[2], kind: body.owner?.type === "Organization" ? "organization" : "personal",
    private: body.private === true, admin: body.permissions?.admin === true,
  };
}
type Read = { ok: true; facts: RepoFacts } | { ok: false; why: string };
const facts = new Map<string, { at: number; value: Read }>();
async function readFacts(repo: ProjectRepo): Promise<Read> {
  const r = await gh(["api", ...HOST, `repos/${repoName(repo)}`]);
  if (r.code !== 0) {
    if (said404(r)) return { ok: false, why: `GitHub couldn’t find ${repoName(repo)} with this OS’s sign-in. Check the repo address, or use GitHub’s own page.` };
    return { ok: false, why: failure(r, { repo: repoName(repo) }) };
  }
  const read = factsOf(json(r.out));
  return read ? { ok: true, facts: read } : { ok: false, why: "GitHub’s answer about the repo couldn’t be read. Try again in a minute." };
}
/** The repo at an address, kept a minute for the Share window (`fresh` for an invite, which must go by what GitHub says now). */
export async function repoFacts(repo: ProjectRepo, fresh = false) {
  const key = repoName(repo).toLowerCase(), kept = facts.get(key), ttl = ms("BWOS_GH_CACHE_MS", 60_000);
  if (!fresh && kept && Date.now() - kept.at < ttl) return kept.value;
  const value = await readFacts(repo);
  if (value.ok) facts.set(key, { at: Date.now(), value });
  else facts.delete(key);
  if (facts.size > 200) facts.delete(facts.keys().next().value!);
  return value;
}
/** The repository with this number, as GitHub has it now (its address may have changed). Only an answer about exactly
 *  this number counts. */
export async function repoById(id: number): Promise<Read> {
  if (!posInt(id)) return { ok: false, why: "The OS has no GitHub number for this repository, so it can’t be sure which one it is. Use GitHub’s own page." };
  const r = await gh(["api", ...HOST, `repositories/${id}`]);
  if (r.code !== 0) {
    if (said404(r)) return { ok: false, why: "GitHub can’t find that repository any more with this OS’s sign-in (it may have been deleted, or the sign-in lost access)." };
    return { ok: false, why: failure(r, { repo: "the repository" }) };
  }
  const read = factsOf(json(r.out));
  if (!read || read.id !== id) return { ok: false, why: "GitHub’s answer wasn’t about the repository this invite went to, so the OS changed nothing." };
  return { ok: true, facts: read };
}

/** What an invite would give, in plain words, for each kind of key; null with why when the OS can't send one here. */
export function offerFor(repo: Pick<ProjectRepo, "owner" | "name">, f: RepoFacts): { offer: Record<BridgeRole, RepoOffer> | null; why: string | null } {
  const name = repoName(repo);
  if (!f.private) return { offer: null, why: `${name} is public: anyone can already read it, and the OS only sends invites to private repos. Add someone who needs to change it on GitHub’s own page.` };
  if (!f.admin) return { offer: null, why: `This OS’s GitHub sign-in can’t manage who’s on ${name}, so it can’t send invites there. Ask the repo’s owner, or use GitHub’s own page.` };
  if (f.kind === "personal") {
    const line = `GitHub sends them an invite to ${name}. GitHub only has one access level on a personal repo: they will be able to change the code.`;
    return { offer: { viewer: { access: "write", line }, collaborator: { access: "write", line } }, why: null };
  }
  return {
    offer: {
      viewer: { access: "read", line: `GitHub sends them an invite to ${name} with read access: they can see and copy the code, not change it.` },
      collaborator: { access: "write", line: `GitHub sends them an invite to ${name} with write access: they can change the code.` },
    },
    why: null,
  };
}

/** Whether this OS can send invites to this repo, what each kind of key would get, and GitHub's facts about the repo.
 *  `fresh`: ask GitHub now (an invite), not the minute-old answer the Share window may use. */
export async function check(repo?: ProjectRepo | null, fresh = false): Promise<RepoAccess & { facts: RepoFacts | null }> {
  const signIn = await signedIn();
  if (signIn.gh !== "ready" || !repo?.github) return { ...signIn, offer: null, why: signIn.gh === "ready" ? null : signIn.message, facts: null, repoId: null };
  const read = await repoFacts(repo, fresh);
  if (!read.ok) return { ...signIn, offer: null, why: read.why, facts: null, repoId: null };
  return { ...signIn, ...offerFor(repo, read.facts), facts: read.facts, repoId: read.facts.id };
}
/** What the Share window asks when it opens (no facts: it needs only the words, and the repository's number). */
export async function access(repo?: ProjectRepo | null): Promise<RepoAccess> {
  const { facts: _facts, ...rest } = await check(repo);
  return rest;
}

// ── Who someone is on GitHub: an account number, and the user name it has now ──
export type Account = { accountId: number; login: string };
const accountOf = (v: unknown): Account | null => {
  const body = record(v), id = posInt(body?.id), login = typeof body?.login === "string" ? body.login : "";
  return id && GITHUB_USER.test(login) ? { accountId: id, login } : null;
};
/** The account a user name belongs to now. `missing`: GitHub has no such user. */
export async function accountFor(login: string): Promise<{ ok: true; account: Account } | { ok: false; missing: boolean; why: string }> {
  if (!GITHUB_USER.test(login)) return { ok: false, missing: true, why: "Only a GitHub user name can be invited." };
  const r = await gh(["api", ...HOST, `users/${login}`]);
  if (r.code !== 0) {
    if (said404(r)) return { ok: false, missing: true, why: `GitHub has no user called ${login}. Check the user name.` };
    return { ok: false, missing: false, why: failure(r, { repo: "GitHub" }) };
  }
  const account = accountOf(json(r.out));
  if (!account || account.login.toLowerCase() !== login.toLowerCase()) return { ok: false, missing: false, why: "GitHub’s answer about that user couldn’t be read. Try again in a minute." };
  return { ok: true, account };
}
/** The user name an account has now (it may have been renamed since the invite). Null: couldn't be established. */
export async function loginOf(accountId: number): Promise<string | null> {
  if (!posInt(accountId)) return null;
  const r = await gh(["api", ...HOST, `user/${accountId}`]);
  if (r.code !== 0) return null;
  const account = accountOf(json(r.out));
  return account && account.accountId === accountId ? account.login : null;
}

// ── Reading back what GitHub holds, by the repository's number and the account ──
type Invitation = { id: number; login: string; accountId: number | null; permission: GhRole | null; repoId: number | null };
const invitationOf = (v: unknown): Invitation | null => {
  const i = record(v), id = posInt(i?.id), login = typeof i?.invitee?.login === "string" ? i.invitee.login : "";
  return id && login ? { id, login, accountId: posInt(i!.invitee.id), permission: role(i!.permissions), repoId: posInt(i!.repository?.id) } : null;
};
const PAGES_MAX = 30;
/** Every pending invitation on the repository, page by page until GitHub sends an empty one. Null: couldn't read them all. */
async function pending(repoId: number): Promise<Invitation[] | null> {
  const out: Invitation[] = [];
  for (let page = 1; page <= PAGES_MAX; page++) {
    const r = await gh(["api", ...HOST, `repositories/${repoId}/invitations?per_page=100&page=${page}`]);
    const rows = r.code === 0 ? json(r.out) : undefined;
    if (!Array.isArray(rows)) return null;
    if (!rows.length) return out;
    for (const row of rows) {
      const i = invitationOf(row);
      if (i?.repoId !== null && i?.repoId !== undefined && i.repoId !== repoId) return null; // not this repository's list
      if (i) out.push(i);
    }
  }
  return null;
}
/** This account's invitation: by account number whenever the invitation carries one, by name only when it doesn't. */
const theirs = (i: Invitation, who: Account) => (i.accountId !== null ? i.accountId === who.accountId : i.login.toLowerCase() === who.login.toLowerCase());

/** What this account holds on the repository now: its collaborator access (null: none) and its waiting invitation (null:
 *  none). Null as a whole: it couldn't be read, or GitHub's answer was about another account. */
export type Held = { role: GhRole | null; invitation: { id: number; permission: GhRole | null } | null };
export async function heldBy(repoId: number, who: Account): Promise<Held | null> {
  const r = await gh(["api", ...HOST, `repositories/${repoId}/collaborators/${who.login}/permission`]);
  let now: GhRole | null = null;
  if (r.code === 0) {
    const body = record(json(r.out));
    if (!body) return null;
    const userId = posInt(body.user?.id);
    if (userId !== null && userId !== who.accountId) return null; // that name is someone else's account now
    now = role(body.role_name) ?? role(body.permission);
  } else if (!said404(r)) return null;
  const list = await pending(repoId);
  if (!list) return null;
  const inv = list.find((i) => theirs(i, who));
  return { role: now, invitation: inv ? { id: inv.id, permission: inv.permission } : null };
}
/** The access a holding shows: the collaborator's, else the waiting invitation's. */
export const heldRole = (h: Held): GhRole | null => h.role ?? h.invitation?.permission ?? null;

const RANK: Record<GhRole, number> = { read: 0, triage: 1, write: 2, maintain: 3, admin: 4 };
export const GH_WORDS = GH_ROLE_WORDS;
const said = (asked: "read" | "write", got: GhRole) => (got === asked ? "" : ` You asked for ${asked}${RANK[got] > RANK[asked] ? ": this is more" : ": this is different"}.`);

export type Outcome = {
  ok: boolean; state: "invited" | "member" | "unconfirmed" | "failed"; message: string; confirmed: GhRole | null; invitation: number | null;
};

/** Invite (or add, or change the access of) one GitHub account on the repository with this number, then read back what
 *  GitHub holds. A request whose answer was lost is read back too: what GitHub shows is the outcome. */
export async function invite(f: RepoFacts, who: Account, asked: "read" | "write"): Promise<Outcome> {
  const base = { confirmed: null, invitation: null } as const;
  if (!GITHUB_USER.test(who.login) || !posInt(f.id)) return { ...base, ok: false, state: "failed", message: "Only a GitHub repo and a GitHub user name can be invited." };
  const name = f.fullName, user = who.login;
  const r = await gh(["api", ...HOST, "-X", "PUT", `repositories/${f.id}/collaborators/${user}`, "-f", `permission=${asked === "read" ? "pull" : "push"}`]);
  if (r.code !== 0 && refused(r)) return { ...base, ok: false, state: "failed", message: failure(r, { user, repo: name }) };
  const answered = r.code === 0 ? invitationOf(json(r.out)) : null;
  const sure = r.code === 0 && (!answered || answered.repoId === null || answered.repoId === f.id);
  const held = await heldBy(f.id, who);
  if (held?.role) {
    return { ...base, ok: true, state: "member", confirmed: held.role, message: `${user} is on ${name}. GitHub shows ${GH_WORDS[held.role]} access.${said(asked, held.role)}` };
  }
  if (held?.invitation?.permission) {
    const p = held.invitation.permission;
    return {
      ...base, ok: true, state: "invited", confirmed: p, invitation: held.invitation.id,
      message: `GitHub invited ${user} to ${name}. GitHub shows ${GH_WORDS[p]} access, waiting for them to accept from their GitHub email or notifications.${said(asked, p)}`,
    };
  }
  // GitHub said it took it but holds nothing the OS can see, or the answer was lost and the read-back couldn't be done
  if (sure || held === null) {
    return {
      ...base, ok: false, state: "unconfirmed", invitation: held?.invitation?.id ?? answered?.id ?? null,
      message: sure ? `GitHub took the request for ${user} on ${name}, but the OS couldn’t confirm what access they have. Check again, or check GitHub’s own page.`
        : `The OS couldn’t tell whether GitHub took the request for ${user} on ${name}. It stays listed so you can check again.`,
    };
  }
  // the answer was lost and GitHub shows nothing for them: nothing was given
  return { ...base, ok: false, state: "failed", message: failure(r, { user, repo: name }) };
}

/** What GitHub holds now for a recorded account on a recorded repository (Check again, and records an OS left
 *  half-way). `state` none: neither an invitation nor access. */
export async function readBack(repoId: number, accountId: number): Promise<
  { ok: true; state: "invited" | "member" | "none"; confirmed: GhRole | null; invitation: number | null; facts: RepoFacts; login: string } | { ok: false; why: string; facts?: RepoFacts }
> {
  const repo = await repoById(repoId);
  if (!repo.ok) return { ok: false, why: repo.why };
  const login = await loginOf(accountId);
  if (!login) return { ok: false, why: "The OS couldn’t confirm which GitHub account this is.", facts: repo.facts };
  const held = await heldBy(repoId, { accountId, login });
  if (!held) return { ok: false, why: "The OS couldn’t read what GitHub holds for them.", facts: repo.facts };
  const state = held.role ? "member" : held.invitation ? "invited" : "none";
  return { ok: true, state, confirmed: heldRole(held), invitation: held.invitation?.id ?? null, facts: repo.facts, login };
}

/** Take one account off a repository, by its number: their invitation (the one recorded, and any other found for that
 *  account), then them as a collaborator; then check GitHub holds neither. Only that check makes it "removed". The user
 *  name is the account's name now, looked up from its number; the repository must answer to its number first. */
export async function remove(repoId: number | null, accountId: number | null, recordedInvitation: number | null):
  Promise<{ ok: boolean; message: string; facts: RepoFacts | null; login: string | null }> {
  const repo = await repoById(repoId ?? 0);
  if (!repo.ok) return { ok: false, message: `${repo.why} Nothing was changed. Try again, or use GitHub’s own page.`, facts: null, login: null };
  const name = repo.facts.fullName;
  const login = accountId ? await loginOf(accountId) : null;
  if (!login) return { ok: false, message: `The OS couldn’t confirm which GitHub account this invite went to, so it changed nothing on ${name}. Try again, or use GitHub’s own page.`, facts: repo.facts, login: null };
  const who = { accountId: accountId!, login }, problems: string[] = [];
  const del = async (path: string) => {
    const r = await gh(["api", ...HOST, "-X", "DELETE", path]);
    if (r.code === 0 && !r.out.trim()) return; // GitHub's "done" for a removal is an empty answer
    if (r.code === 0) { problems.push(`GitHub’s answer wasn’t a removal, so the OS doesn’t count it as done.`); return; }
    // already gone (accepted, withdrawn, or never there) is what removing wants
    if (!said404(r)) problems.push(failure(r, { user: login, removing: true, repo: name }));
  };
  if (recordedInvitation) await del(`repositories/${repoId}/invitations/${recordedInvitation}`);
  const before = await pending(repoId!);
  for (const i of before?.filter((x) => theirs(x, who) && x.id !== recordedInvitation) ?? []) await del(`repositories/${repoId}/invitations/${i.id}`);
  const now = await heldBy(repoId!, who);
  if (now?.role) await del(`repositories/${repoId}/collaborators/${login}`);
  // the check: nothing waiting for that account, and not a collaborator
  const after = await heldBy(repoId!, who);
  if (after && !after.role && !after.invitation && now) return { ok: true, message: `GitHub took ${login} off ${name}. Checked: no invite waiting for them, and they’re not on the repo.`, facts: repo.facts, login };
  const why = !after || !now ? "the OS couldn’t check what GitHub holds now"
    : after.role && after.invitation ? "GitHub still has an invite waiting for them and they’re still on the repo"
    : after.invitation ? "GitHub still has an invite waiting for them" : "they’re still on the repo";
  return { ok: false, message: `${login} may still have access to ${name}: ${why}. ${problems[0] ?? "Try again, or use GitHub’s own page."}`, facts: repo.facts, login };
}
