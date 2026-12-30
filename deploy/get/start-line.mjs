import { setTimeout as wait } from "node:timers/promises";
import { read } from "./hermes.mjs";
import { address, bindAddress, lineEnv } from "./phones.mjs";

const env = lineEnv(process.argv[2]);
// A login can precede the Wi-Fi connection. Stay closed until a private
// address is available. Never let the listener default to all interfaces.
while (!(await bindAddress(env.BWAPP_CONFIG_PATH))) await wait(15000);
Object.assign(process.env, env);
const { host } = JSON.parse(read(env.BWAPP_CONFIG_PATH)).direct;
await import("../phone-line/line.mjs");
// The router gave this computer another address: stop, and the service starts again on the new one.
setInterval(() => {
  const now = address(undefined, host);
  if (now && now !== host) process.kill(process.pid, "SIGTERM");
}, 20000).unref();
