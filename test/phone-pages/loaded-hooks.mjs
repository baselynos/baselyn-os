import { appendFileSync } from "node:fs";
export async function load(url, context, nextLoad) {
  if (process.env.BWOS_LOADED_FILE && url.startsWith("file:")) appendFileSync(process.env.BWOS_LOADED_FILE, url + "\n");
  return nextLoad(url, context);
}
