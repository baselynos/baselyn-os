// A question asked on a live voice call goes to the agent with a note under it (server/call-asks.ts). The chat shows the
// question, marked as asked on a call; the note is for the agent. Everything that differs from one question to the next
// is above the note, in sight: only these fixed words, with one code in them, are ever left out of the chat.
export const callNote = (code: string) => "(I asked this on a live voice call, so a word may be misheard. My own words come first. \"The voice took it as\" is how the voice "
  + "understood them: it can fill in what we were talking about, and where it asks for more than I did, keep to my words. "
  + "Start with the answer in one or two sentences I can hear, then any detail. Looking things up is fine, and so are my own notes and reminders. "
  + `If it would send, post, pay, book, share, delete or change anything else, don't do it yet: put it in Asks for my tap, with all of it in the detail and ${code} as the task.)`;

/** What was asked, when this message is one from a call, else null. */
export function askedOnCall(text: string): string | null {
  const all = text.trimEnd(), code = /(CALL-[A-Z2-9]{10}) as the task\.\)$/.exec(all)?.[1];
  const note = code && `\n\n${callNote(code)}`;
  return note && all.length > note.length && all.endsWith(note) ? all.slice(0, -note.length) : null;
}
