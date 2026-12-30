// School's routes and its background loop (server/school.ts does the work; it's loaded the first time School is
// used, so an OS with School off never opens its database). Everything is under /os/api/school, which the feature gate
// answers with 404 while School is off.
// The owner's only. A request that carries an Authorization header (an agent key) is refused on every one of these, even
// with the login cookie: agents never add, tick off, upload or submit. What they get is GET /os/api/agent/school — what's
// due and where its folder is — so they can help find things.
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, extname } from "node:path";
import { every } from "./timers.ts";
import * as features from "./features.ts";
import { OWNER } from "./instance.ts";

type School = typeof import("./school.ts");
let mod: Promise<School> | null = null;
const school = () => (mod ??= import("./school.ts").catch((e) => { mod = null; throw e; }));

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = {
  on: (method: string, pattern: string, h: Handler) => void;
  json: (res: ServerResponse, code: number, body: unknown) => void;
  body: (req: IncomingMessage, max?: number) => Promise<any>;
  sendFile: (req: IncomingMessage, res: ServerResponse, abs: string, cache?: string, sandbox?: boolean, headers?: Record<string, string>) => unknown;
};
const NO_AGENTS = { error: `Agents can't use School's controls. Only ${OWNER} adds, ticks off, uploads and submits. Agents read GET /os/api/agent/school.` };
// Tests only: a faster loop, so a reminder test doesn't wait a minute
const TICK = process.env.NODE_ENV === "test" && process.env.BWOS_SCHOOL_TICK_MS ? Number(process.env.BWOS_SCHOOL_TICK_MS) : 60_000;

export function register({ on, json, body, sendFile }: Kit) {
  // the owner's routes: never with an agent key
  const mine = (method: string, pattern: string, h: (s: School, req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown) =>
    on(method, pattern, async (req, res, url, params) => (req.headers.authorization ? json(res, 403, NO_AGENTS) : h(await school(), req, res, url, params)));

  mine("GET", "/os/api/school", (s, _q, res) => json(res, 200, s.overview()));
  mine("GET", "/os/api/school/settings", (s, _q, res) => json(res, 200, s.settings()));
  mine("PUT", "/os/api/school/settings", async (s, req, res) => json(res, 200, s.saveSettings(await body(req))));
  mine("POST", "/os/api/school/canvas/test", async (s, req, res) => json(res, 200, await s.testCanvas(await body(req))));
  mine("PUT", "/os/api/school/canvas", async (s, req, res) => json(res, 200, await s.connectCanvas(await body(req))));
  mine("DELETE", "/os/api/school/canvas", (s, _q, res) => json(res, 200, s.disconnectCanvas()));
  mine("PUT", "/os/api/school/feed", async (s, req, res) => json(res, 200, await s.setFeed(await body(req))));
  mine("DELETE", "/os/api/school/feed", (s, _q, res) => json(res, 200, s.removeFeed()));
  mine("POST", "/os/api/school/sync", async (s, _q, res) => json(res, 200, await s.sync()));
  mine("POST", "/os/api/school/courses", async (s, req, res) => json(res, 200, s.createCourse(await body(req))));
  mine("PATCH", "/os/api/school/courses/:id", async (s, req, res, _u, [id]) => json(res, 200, s.patchCourse(id, await body(req))));
  mine("DELETE", "/os/api/school/courses/:id", (s, _q, res, _u, [id]) => json(res, 200, s.removeCourse(id)));
  mine("POST", "/os/api/school/assignments", async (s, req, res) => json(res, 200, s.createAssignment(await body(req))));
  mine("GET", "/os/api/school/assignments/:id", (s, _q, res, _u, [id]) => json(res, 200, s.detail(id)));
  mine("PATCH", "/os/api/school/assignments/:id", async (s, req, res, _u, [id]) => json(res, 200, s.patchAssignment(id, await body(req))));
  mine("DELETE", "/os/api/school/assignments/:id", (s, _q, res, _u, [id]) => json(res, 200, s.removeAssignment(id)));
  mine("POST", "/os/api/school/assignments/:id/folder", (s, _q, res, _u, [id]) => json(res, 200, s.makeFolder(id)));
  mine("POST", "/os/api/school/assignments/:id/work", async (s, req, res, u, [id]) => json(res, 200, await s.uploadWork(id, u.searchParams.get("name") ?? "", req)));
  // a file from the assignment's folder: a PDF shows in the browser's viewer, everything else is sandboxed (no script ever runs)
  mine("GET", "/os/api/school/assignments/:id/file", (s, req, res, u, [id]) => {
    const abs = s.fileAbs(id, u.searchParams.get("area") ?? "canvas", u.searchParams.get("rel") ?? "");
    const name = basename(abs);
    sendFile(req, res, abs, "no-cache", extname(abs).toLowerCase() !== ".pdf", { "x-content-type-options": "nosniff", "content-disposition": `${u.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(name)}` });
  });
  // AI check (server/office-aicheck.ts): a Word, Markdown or text file in My work goes to Winston AI for a score, only
  // when the owner presses the button; no Winston key on this OS, a 503 that says so
  mine("POST", "/os/api/school/assignments/:id/aicheck", async (s, req, res, _u, [id]) => {
    const { rel } = await body(req, 10_000);
    const ai = await import("./office-aicheck.ts");
    if (!ai.aiCheckOn()) return json(res, 503, { error: "AI check needs a Winston AI key, and none is set up on this OS (WINSTON_API_KEY in the env file)." });
    json(res, 200, await ai.checkFile(s.fileAbs(id, "work", String(rel ?? ""))));
  });
  // submitting: the confirm step first (what goes where), then the send, which needs `confirm: true` and that step's `check`
  mine("POST", "/os/api/school/assignments/:id/submit/check", async (s, req, res, _u, [id]) => json(res, 200, await s.submitPreview(id, await body(req, 400_000))));
  mine("POST", "/os/api/school/assignments/:id/submit", async (s, req, res, _u, [id]) => json(res, 200, await s.submit(id, await body(req, 400_000))));

  // Agent API — School (Bearer agent key): read-only
  on("GET", "/os/api/agent/school", async (_q, res) => json(res, 200, (await school()).agentView()));

  // once a minute while School is on: due reminders, and a sync whenever the interval set in Settings has passed
  every("school-sync", "School sync", TICK, async () => (await school()).tick(),
    { first: Math.min(20_000, TICK), what: "Fetches classes, assignments and due dates from Canvas (or its calendar feed), files them into the School folder, and sends due reminders", on: () => features.on("school") });
}
