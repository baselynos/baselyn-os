// How the OS starts (npm start, the systemd unit, the desktop app's launcher): first the core's secrets leave
// process.env (server/seal.ts), then an add-on change that was interrupted part-way is put back (server/catalog-boot.ts)
// before any module of the server or an add-on is loaded, and only then the server itself (server/index.ts). Node
// resolves every static import of a module before any of its code runs, so the put-back can't live in the server: an
// interrupted removal can leave the add-on lists naming a folder that isn't there, and the server would stop on it.
// If the put-back can't finish, the server isn't loaded at all: the process stops with a plain line in its log and exit
// code 1 (server/catalog-boot.ts stopUnlessPutBack).
import "./seal.ts";
import { recoverBeforeLoad, stopUnlessPutBack } from "./catalog-boot.ts";

// Node reads files on four threads unless it's told otherwise before it first needs one: a few more, so a shared folder
// that stops answering never holds them all (server/share-fs.ts).
process.env.UV_THREADPOOL_SIZE ??= "8";
recoverBeforeLoad();
stopUnlessPutBack();
await import("./index.ts");
