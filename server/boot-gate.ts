// The server's first step after the seal (server/index.ts imports it right after server/seal.ts, before anything else of
// its own): the start-up put-back of a Catalog change stopped part-way (server/catalog-boot.ts), the same one
// server/start.ts runs before it loads the server. Started either way, the OS loads only once nothing is part-way; if
// the put-back can't finish, the process stops here with a plain line in its log and exit code 1, before any module
// that reads the OS's data or an add-on runs. (An interrupted removal whose lists name a folder that's gone stops
// Node before any code runs at all; only server/start.ts can put that one back, so add-on changes need it.)
import { stopUnlessPutBack } from "./catalog-boot.ts";

stopUnlessPutBack();
