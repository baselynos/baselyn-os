// Private Home socket only. The paired phone and relay cannot publish receipts.
import { chatRoot, stateDb } from "../comms.ts";
import { config } from "../config.ts";
import { forwardHistoryTitle, forwardReader, recordPhoneForward } from "../forward-history.ts";
import type { Message } from "./protocol/messages.ts";
import type { ForwardSpan } from "../../src/lib/forward-proof.ts";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { STORED_CONTENT_SQL, storedContent, storedWords } from "../chat-blocks.ts";
import { forwardWords } from "../../src/lib/forward-proof.ts";

const id = /^[A-Za-z0-9_-]{1,96}$/;
// Room for 65 KB tripled by quote prefixes, a phone-frame-sized note, and continued context.
// The socket's 96 KiB limit applies to the compact proof, never to the stored words.
const MAX_WIRE_UNITS = 288 * 1024;
export function phoneForward(frame: Record<string, unknown>) {
  const { profile, route, request, hash, length, span } = frame;
  if (typeof profile !== "string" || !config.hermes.profiles.some(p => p.id === profile)
    || typeof route !== "string" || !id.test(route) || typeof request !== "string" || !id.test(request)
    || typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)
    || typeof length !== "number" || !Number.isSafeInteger(length) || length <= 0 || length > MAX_WIRE_UNITS
    || !span || typeof span !== "object" || Array.isArray(span)) return false;
  const { kind, at, start, length: spanLength, note, sender, names } = span as ForwardSpan;
  if (!Array.isArray(names) || names.length > 16) return false;
  return recordPhoneForward(profile, sid => chatRoot(profile, sid), stateDb(profile), route, request, hash, length,
    { kind, at, start, length: spanLength, note, sender, names });
}

const sessionId = /^[A-Za-z0-9_.-]{1,128}$/;
export function phoneForwardViews(frame: Record<string, unknown>) {
  const { profile, sid, rows } = frame;
  const messages: { mid: number; text: string; forward: NonNullable<Message["forward"]> }[] = [];
  if (typeof profile !== "string" || !config.hermes.profiles.some(p => p.id === profile)
    || typeof sid !== "string" || !sessionId.test(sid) || !Array.isArray(rows) || rows.length > 80) return { messages };
  const path = stateDb(profile);
  if (!existsSync(path)) return { messages };
  const root = chatRoot(profile, sid);
  const read = forwardReader(profile, root);
  let title: string | undefined;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    title = forwardHistoryTitle(profile, root, db);
    if (read) {
      const find = db.prepare("select " + STORED_CONTENT_SQL + " from messages where session_id=? and id=? and role='user'");
      let bytes = 0;
      for (const loc of rows) {
        if (!loc || typeof loc.sid !== "string" || !sessionId.test(loc.sid) || !Number.isSafeInteger(loc.mid)
          || (loc.sid !== sid && chatRoot(profile, loc.sid) !== root)) continue;
        const row = find.get(loc.sid, loc.mid);
        const view = row && read(storedWords(storedContent(row.content)), loc.mid);
        if (!view) continue;
        const text = forwardWords(view);
        bytes += Buffer.byteLength(JSON.stringify(text));
        if (bytes > 400_000) break;
        messages.push({ mid: loc.mid, text, forward: { ...view.source, noteLength: view.note.length } });
      }
    }
  } catch { /* An older history schema has no projection. */ } finally { db.close(); }
  return { messages, title };
}
