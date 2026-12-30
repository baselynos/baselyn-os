// A second server process for test/chat-filing.test.ts: files `n` chats of its own into the same chat-filing.json, as
// fast as it can, while another copy of itself does the same. Prints how many writes were told to try again.
const [prefix, n] = [process.argv[2], Number(process.argv[3])];
const filing = await import("../../server/chat-filing.ts");
let retried = 0;
for (let i = 0; i < n; i++) {
  for (;;) {
    try { filing.update(`h:default:${prefix}${i}`, { seen: i + 1 }, "web"); break; }
    catch (e: any) { if (e?.code === 503 && e?.extra?.retry) { retried++; continue; } throw e; }
  }
}
console.log(JSON.stringify({ retried }));
