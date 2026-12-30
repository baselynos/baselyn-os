#!/usr/bin/env node
// Stands in for deploy/music-check/listen.py in tests (BWOS_SHAZAM). The OS cuts each clip into a temp folder named
// "bwos-music-<track id>-<video id or file>-<random>"; this answers by that video id from FAKE_SHAZAM_SPEC:
//   { "<video id>": { "title", "artist", "isrc" } }   Shazam knew it
//   { "<video id>": null } or no entry                Shazam didn't
//   { "<video id>": "busy" }                          Shazam asked us to slow down
// and logs each clip to FAKE_SHAZAM_LOG.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, dirname } from "node:path";

const clip = process.argv[2] ?? "";
const m = basename(dirname(clip)).match(/^bwos-music-[0-9a-f]{10}-(.+)-[^-]{6}$/);
const video = m ? m[1] : "";
if (process.env.FAKE_SHAZAM_LOG) appendFileSync(process.env.FAKE_SHAZAM_LOG, JSON.stringify({ clip: basename(clip), video, at: Date.now(), exists: existsSync(clip) }) + "\n");
const spec = JSON.parse(readFileSync(process.env.FAKE_SHAZAM_SPEC, "utf8"));
const a = spec[video];
if (a === "busy") console.log(JSON.stringify({ error: "HTTP 429 Too Many Requests", busy: true }));
else console.log(JSON.stringify(a ? { title: a.title, artist: a.artist ?? null, isrc: a.isrc ?? null, album: null } : { title: null }));
