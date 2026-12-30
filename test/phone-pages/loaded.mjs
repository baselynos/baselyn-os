// For a test: writes down every file the OS loads as a module, one address a line, in the file BWOS_LOADED_FILE names.
// Given to the OS as NODE_OPTIONS=--import=<this file>. (test/app-line-boot-gate.test.ts)
import { register } from "node:module";
register("./loaded-hooks.mjs", import.meta.url);
