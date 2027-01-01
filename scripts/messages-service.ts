// Run as a dedicated account behind a TLS proxy. Deliberately no access to the OS config or owner data.
import { createRelay } from "../server/message-relay.ts";
process.umask(0o077);
const file = process.env.MESSAGES_DB;
if (!file || !file.startsWith("/")) throw new Error("Set MESSAGES_DB to a private absolute database path.");
// Invite only, unless this says anyone who knows the address may join. Members it already has are never turned away.
const inviteOnly = process.env.MESSAGES_OPEN_TO_ANYONE !== "1";
const relay = createRelay(file, Date.now, { inviteOnly, abuseContact: process.env.MESSAGES_ABUSE_CONTACT, trustClientAddress: process.env.MESSAGES_TRUST_CLIENT_ADDRESS === "1" });
if (!process.env.MESSAGES_ABUSE_CONTACT) console.error("Set MESSAGES_ABUSE_CONTACT to the email address people should write to about abuse.");
relay.listen(Number(process.env.MESSAGES_PORT || 4194), "127.0.0.1");
for (const event of ["SIGINT", "SIGTERM"]) process.on(event, () => relay.close());
