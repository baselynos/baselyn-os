// A stand-in for the Security Check's checker, for a test OS (stand-in.py): made-up answers, nothing asked for.
import { fileURLToPath } from "node:url";

export const siteFixture = { BWOS_SECURITY_CHECKER: fileURLToPath(new URL("./stand-in.py", import.meta.url)), BWOS_SECURITY_MS: "8000" };
