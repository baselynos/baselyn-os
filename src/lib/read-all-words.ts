// What Read all says when it's done (the Crew panel's toast): how many chats it read, and whose it couldn't reach.
export function readAllWords(read: number, skipped: string[], name?: string) {
  const did = read ? `Marked ${read} ${read === 1 ? "chat" : "chats"}${name ? ` with ${name}` : ""} read.` : "";
  if (!skipped.length) return did || `Nothing ${name ? `with ${name} ` : ""}was unread.`;
  const own = (n: string) => (n.endsWith("s") ? `${n}'` : `${n}'s`);
  const who = skipped.length === 1 ? own(skipped[0]) : `${skipped.slice(0, -1).map(own).join(", ")} and ${own(skipped.at(-1)!)}`;
  const missed = `Couldn't reach ${who} chats; try again in a moment.`;
  return did ? `${did} ${missed}` : missed;
}
