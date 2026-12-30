// The same owner routes Settings uses. Never put the offer, check or cookie on
// the command line or in the test report.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const home = process.env.HOME;
assert.ok(existsSync("/.dockerenv") && home === "/home/tester");
const config = JSON.parse(readFileSync(home + "/.config/baselyn-os/config.json"));

export async function pair(call) {
  if (process.env.EXPECT_PHONES === "off") {
    assert.ok(!config.features.appLine);
    assert.ok(!existsSync(home + "/.local/share/baselyn-os/phone-line"));
    console.log("Unsupported Hermes kept its OS without the phone line.");
    return;
  }
  assert.ok(config.features.appLine);
  const base = "/os/api/app-line";
  const { pairing } = await call(base + "/pair", {});
  const cfg = JSON.parse(readFileSync(home + "/.local/share/baselyn-os/phone-line/config.json"));
  assert.equal(pairing.routes[0], "http://" + cfg.direct.host + ":" + cfg.direct.port);
  const first = cfg.profiles[0];
  const child = spawn(process.execPath, [join(import.meta.dirname, "../phone-line/check-phone.mjs")], {
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 150000,
  });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  child.stdin.end(JSON.stringify(pairing));
  let approved = false,
    received = false;
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (/^check \d{6}$/.test(line)) {
        let device;
        for (let i = 0; i < 30 && !device; i++) {
          device = (await call(base + "/devices")).waiting.find((item) => item.check === line.slice(6));
          if (!device) await wait(150);
        }
        assert.ok(device, "The phone and Settings must show the same check.");
        await call(base + "/waiting/" + device.id, { action: "approve", check: device.check });
        approved = true;
      } else if (line.startsWith("paired;")) {
        assert.ok(line.startsWith("paired; agents: " + first.name));
        assert.ok(
          config.hermes.profiles.every((p) => line.includes(p.name)),
          "Every profile must appear on the phone.",
        );
        console.log("Settings approved the stand-in phone and it saw all profiles.");
      } else if (line.startsWith("reply ")) {
        received =
          line.includes("Welcome from the local model.") && line.includes("Second profile.") === (first.id === "alex");
      }
    }
    assert.ok((await ended) === 0 && approved && received, "The stand-in phone did not receive the model reply.");
    console.log(first.name + " replied through the phone line.");
  } finally {
    child.kill();
  }
}

if (process.argv[2] === "--http") {
  const cookie = readFileSync(0, "utf8");
  const origin = "http://127.0.0.1:" + config.port;
  await pair(async (path, body) => {
    const result = await fetch(origin + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(result.status, 200, path);
    return result.json();
  });
}
