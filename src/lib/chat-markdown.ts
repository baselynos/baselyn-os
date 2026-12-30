// One Crew chat as a Markdown file. The project save (server/projects.ts, <project>/Chats/) and Crew's Export (copy,
// download, save to the Library) both write it, so a chat reads the same wherever it ends up: kept on the NAS, or pasted
// into another AI. The server passes redact() as `clean`, so secret-shaped text never leaves in it.
export type ChatTurn = { role: string; content?: string; notes?: string[]; tools?: { name?: string }[]; order?: string[]; ts?: unknown };
export type ChatDoc = {
  title: string;
  meta: [string, string][]; // "- Agent: Mira" lines under the title, in order; one with no value is left out
  intro?: string; // a line under them saying what the file is (Export: for whoever reads it next)
  turns: ChatTurn[];
  who: (role: string) => string;
  stamp: (ts: unknown) => string;
  clean?: (text: string) => string;
};

export function chatMarkdown(d: ChatDoc) {
  const clean = d.clean ?? ((t: string) => t);
  const lines = [`# ${d.title}`, "", ...d.meta.filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v}`), ""];
  if (d.intro) lines.push(d.intro, "");
  lines.push("---", "");
  for (const x of d.turns) {
    const when = x.ts ? d.stamp(x.ts) : "";
    lines.push(`**${d.who(x.role)}**${when ? ` · ${when}` : ""}`, "");
    // what she said on the way and the tools she ran, in the order they happened, as Crew shows them; chats saved
    // before the order was kept: notes, then tools
    const notes = x.notes ?? [], tools = x.tools ?? [];
    const order = x.order?.length ? [...x.order] : [];
    for (let n = order.filter((o) => o === "n").length; n < notes.length; n++) order.push("n");
    for (let t = order.filter((o) => o === "t").length; t < tools.length; t++) order.push("t");
    let ni = 0, ti = 0, ran: string[] = [];
    const flush = () => { if (ran.length) lines.push(`_Tools: ${[...new Set(ran)].join(", ")}_`, ""); ran = []; };
    for (const o of order) {
      if (o === "t") { const name = tools[ti++]?.name; if (name) ran.push(name); continue; }
      flush();
      const n = notes[ni++];
      if (n?.trim()) lines.push(clean(n).trim(), "");
    }
    flush();
    if (x.content?.trim()) lines.push(clean(x.content).trim(), "");
  }
  return lines.join("\n");
}
