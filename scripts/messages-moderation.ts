import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { moderate } from "../server/message-moderation.ts";

process.umask(0o077);
const path = process.env.MESSAGES_DB;
if (!path?.startsWith("/") || !existsSync(path)) throw new Error("Set MESSAGES_DB to the existing absolute mailbox database path.");
const db = new DatabaseSync(path);
try {
  const [, , command, id] = process.argv;
  console.log(JSON.stringify(moderate(db, command, id), null, 2));
} finally { db.close(); }
