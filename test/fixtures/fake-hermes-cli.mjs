// Stand-in for `hermes auth add xai-oauth --no-browser`, the device-code sign-in Settings → Sign-ins' xAI (Grok) card
// opens in a terminal: it prints the accounts.x.ai link and the code, the way Hermes does, then stops (the real one waits
// until the code is approved). FAKE_HERMES_CLI_LOG gets its arguments and whether an xAI API key or base URL reached it.
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
if (process.env.FAKE_HERMES_CLI_LOG) appendFileSync(process.env.FAKE_HERMES_CLI_LOG, JSON.stringify({ args, keyReached: "XAI_API_KEY" in process.env || "XAI_BASE_URL" in process.env }) + "\n");
console.log("To sign in, open https://accounts.x.ai/oauth2/device?user_code=WXYZ-1234\nand enter the code: WXYZ-1234\nWaiting for approval…");
