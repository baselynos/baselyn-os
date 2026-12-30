import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { configure, type Box } from "../helpers.ts";
import type { Demo } from "./demo.ts";

export const BRIDGE_KEY = "sample-bridge-" + "k".repeat(24);

export function bridgeDemo(url: string | undefined, key: string | undefined, on = true): Demo {
  return {
    config(cfg) {
      cfg.features.callDesk = on;
      if (url !== undefined) cfg.callDesk = { url, key: BRIDGE_KEY };
    },
    env: () => ({ BWOS_CALL_DESK_KEY: key }),
  };
}

const path = "/os/api/phone-bridge/call-desk/";
const bridges = new WeakMap<Box, Server>();

export const demo: Demo = {
  ...bridgeDemo(undefined, BRIDGE_KEY),
  async seed(box) {
    const server = createServer((req, res) => {
      let data: unknown;
      if (req.method === "GET" && req.url === path + "fact") {
        data = { fact: "2 to call", count: 2 };
      } else if (req.method === "POST" && req.url === path + "page") {
        req.resume();
        data = { ok: true, doc: { v: 1, title: "Today's Calls", blocks: [{ kind: "row", title: "Harbor Bakery", sub: "Ready to call" }] } };
      } else {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    bridges.set(box, server);
    const { port } = server.address() as AddressInfo;
    configure(box, (cfg) => { cfg.callDesk = { url: `http://127.0.0.1:${port}` }; });
  },
  async cleanup(box) {
    const server = bridges.get(box);
    if (!server) return;
    bridges.delete(box);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  },
};
