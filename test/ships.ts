// Some checks are about the copy strangers get: no household's names in it, and its third-party notices match its own
// packages. A copy with an add-on folder of its own never ships (deploy/vm/publish-core-release.sh refuses it), and it
// may say whatever its owner likes, so those checks skip themselves there.
import { readdirSync } from "node:fs";
import { join } from "node:path";

const addons = join(import.meta.dirname, "..", "addons");
export const OWN_COPY: string | false = readdirSync(addons, { withFileTypes: true }).some((d) => d.isDirectory())
  && "this copy has add-ons of its own, so it never ships";
