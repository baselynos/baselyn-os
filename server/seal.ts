// The first thing server/index.ts imports. ES modules run in import order, so this runs before any
// other module of the server, or a package one of them loads, is evaluated: from here on the core's secrets are only in
// child-env.ts (secret()), and nothing the server loads, nor anything one of those starts while it loads (sharp's
// detect-libc shell fallback, a WASI fallback, any import-time spawn), can find one in process.env.
// Imports child-env.ts only, which imports nothing.
import { sealSecrets } from "./child-env.ts";

sealSecrets();
