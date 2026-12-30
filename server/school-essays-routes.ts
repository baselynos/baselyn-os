import { METHODS, type IncomingMessage, type ServerResponse } from "node:http";
import { ESSAYS_API as P } from "../src/lib/school-essays.ts";
import { EssayStore, essayId, type EssayChecker } from "./school-essays.ts";

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = {
  on: (method: string, pattern: string, handler: Handler) => void;
  json: (res: ServerResponse, code: number, value: unknown) => void;
  body: (req: IncomingMessage, max?: number) => Promise<any>;
  dataDir: string;
  role: (req: IncomingMessage) => string | null;
  enabled: () => boolean;
  demo?: () => boolean;
  checker: () => Promise<EssayChecker>;
};

export function registerEssays(k: Kit) {
  let store: Promise<EssayStore> | null = null;
  // Crucially lazy: refused requests never instantiate or access private storage or provider state.
  const get = () => store ??= k.checker().then((checker) => new EssayStore(k.dataDir, checker)).catch((e) => { store = null; throw e; });

  function route(pattern: string, handlers: Record<string, (s: EssayStore, req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown>, query: string[] = []) {
    for (const method of METHODS) {
      k.on(method, P + pattern, async (req, res, u, params) => {
        res.setHeader("cache-control", "private, no-store");
        res.setHeader("x-content-type-options", "nosniff");
        res.setHeader("cross-origin-resource-policy", "same-origin");
        const refuse = (code: number, error: string) => k.json(res, code, { error });
        if (Object.keys(req.headers).some((key) => key.toLowerCase() === "authorization") || k.role(req) !== "owner") {
          return refuse(403, "Owner sign-in is required. Agents cannot use Essays controls.");
        }
        if (!k.enabled()) return refuse(404, "School is unavailable.");
        if (k.demo?.() || req.headers["x-bwos-demo"] === "1") return refuse(403, "Essays are unavailable in demo mode. Nothing was read, saved or sent.");
        if (!handlers[method]) { res.setHeader("allow", Object.keys(handlers).join(", ")); return refuse(405, "Method not allowed."); }
        try {
          const raw = req.url ?? "", rawPath = raw.split("?")[0];
          if (!raw.startsWith(P) || rawPath !== u.pathname || /[%#\\]/.test(rawPath) || raw.includes("#") || raw.endsWith("?")) return refuse(400, "Invalid Essays request target.");
          if ([...u.searchParams.keys()].some((key) => !query.includes(key) || u.searchParams.getAll(key).length !== 1)) return refuse(400, "Invalid Essays query.");
          for (const id of params) essayId(id);
          return await handlers[method](await get(), req, res, u, params);
        } catch (e: any) {
          const code = [400, 402, 403, 404, 409, 413, 415, 429, 502, 503].includes(e?.code) ? e.code : 500;
          return refuse(code, code !== 500 ? e.message : "Essays could not complete that operation. No automatic retry will be made.");
        }
      });
    }
  }

  const download = (res: ServerResponse, name: string, bytes: Buffer, type = "application/octet-stream") => {
    res.writeHead(200, {
      "content-type": type,
      "content-length": bytes.length,
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())}`,
      "content-security-policy": "sandbox; default-src 'none'",
    });
    res.end(bytes);
  };

  route("", { GET: (s, _q, r) => k.json(r, 200, { essays: s.list(), status: s.status() }), POST: async (s, q, r) => k.json(r, 201, s.create(await k.body(q, 2_100_000))) });
  route("/status", { GET: (s, _q, r) => k.json(r, 200, s.status()) });
  route("/:id", { GET: (s, _q, r, _u, [id]) => k.json(r, 200, s.detail(id)) });
  route("/:id/revisions", { POST: async (s, q, r, _u, [id]) => k.json(r, 201, s.save(id, await k.body(q, 2_100_000))) });
  route("/:id/uploads", {
    POST: async (s, q, r, u, [id]) => {
      const name = u.searchParams.get("name") ?? "", base = essayId(u.searchParams.get("base"));
      const max = /\.docx$/i.test(name) ? 25 * 1024 ** 2 : 2_000_000;
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of q) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > max) throw Object.assign(Error("The upload is too large (Word: 25 MB; text: 2 MB)."), { code: 413 });
        chunks.push(bytes);
      }
      k.json(r, 201, await s.upload(id, name, Buffer.concat(chunks), base));
    },
  }, ["name", "base"]);
  route("/:id/originals/:original", { GET: (s, _q, r, _u, [id, original]) => { const file = s.original(id, original); download(r, file.name, file.bytes); } });
  route("/:id/revisions/:revision/text", {
    GET: (s, _q, r, _u, [id, revision]) => {
      const rev = s.detail(id).revisions.find((x) => x.id === revision);
      if (!rev) return k.json(r, 404, { error: "Revision not found." });
      download(r, "essay-" + revision + ".txt", Buffer.from(rev.text), "text/plain; charset=utf-8");
    },
  });
  route("/:id/revisions/:revision/word", {
    GET: async (s, _q, r, _u, [id, revision]) => {
      const rev = s.detail(id).revisions.find((x) => x.id === revision);
      if (!rev) return k.json(r, 404, { error: "Revision not found." });
      const { exportDocx } = await import("../src/office/doc/docx-export.ts"), { newModel } = await import("../src/office/doc/model.ts");
      const model = newModel();
      model.doc = { type: "doc", content: rev.text.split(/\r?\n/).map((text) => ({ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) })) };
      download(r, "essay-" + revision + ".docx", Buffer.from(await exportDocx(model, rev.title)), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    },
  });
  route("/:id/checks", { POST: async (s, q, r, _u, [id]) => k.json(r, 200, await s.scan(id, await k.body(q, 10_000))) });
  route("/:id/checks/:request", {
    GET: (s, _q, r, _u, [id, request]) => {
      const report = s.report(id, request);
      download(r, "winston-" + request + ".json", Buffer.from(JSON.stringify(report, null, 2)), "application/json");
    },
  });
}
