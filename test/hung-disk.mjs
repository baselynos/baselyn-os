// Loaded into a test's OS (NODE_OPTIONS=--import) to stand in for a network share that goes bad. While <ctl>/hang is
// there, every look at anything under HUNG_UNDER waits as it does on a real one: a synchronous one stops the process, any
// other keeps one of Node's few file threads (both are held by opening a pipe nobody writes to), until the test lets go
// (letGo in hung-share.ts). While <ctl>/broken is there, listing a folder there fails (EIO), though the folder answers.
import fs from "node:fs";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";

const under = process.env.HUNG_UNDER, ctl = process.env.HUNG_CTL;
const there = (p) => typeof p === "string" && (p.startsWith(under) || p.startsWith("/private" + under));
if (under) {
  const has = fs.existsSync, openNow = fs.openSync, closeNow = fs.closeSync, openAside = fs.promises.open, pipe = join(ctl, "pipe");
  const eio = (name, p) => Object.assign(new Error(`EIO: i/o error, ${name} '${p}'`), { code: "EIO" });
  for (const name of ["readdirSync", "statSync", "lstatSync", "readFileSync", "openSync", "existsSync", "realpathSync", "opendirSync", "mkdirSync"]) {
    const real = fs[name];
    fs[name] = Object.assign(function (p, ...rest) {
      if (there(p)) { while (has(join(ctl, "hang"))) closeNow(openNow(pipe, "r")); if (/dir/.test(name) && name !== "mkdirSync" && has(join(ctl, "broken"))) throw eio(name, p); }
      return real.call(this, p, ...rest);
    }, real);
  }
  for (const name of ["readdir", "stat", "lstat", "readFile", "open", "realpath", "opendir", "mkdir"]) {
    const real = fs.promises[name];
    fs.promises[name] = async function (p, ...rest) {
      if (there(p)) { while (has(join(ctl, "hang"))) await (await openAside(pipe, "r")).close(); if (/^(readdir|opendir)$/.test(name) && has(join(ctl, "broken"))) throw eio(name, p); }
      return real.call(this, p, ...rest);
    };
  }
  syncBuiltinESMExports();
}
