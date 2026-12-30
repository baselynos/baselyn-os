// Script text helpers shared by the editor, the teleprompter export and the editor handoff.

// Plain text for a teleprompter (Elgato Camera Hub's Prompter takes pasted text): no Markdown symbols, no import
// comments, no links, readable breaks. "sentences" puts each sentence on its own line, which scrolls easier.
export type PrompterMode = "paragraphs" | "sentences";

export function toPrompter(md: string, mode: PrompterMode = "paragraphs") {
  let t = md.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
  t = t
    .split("\n")
    .map((line) => {
      let l = line.replace(/\s+$/, "");
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) return "";             // --- rules
      if (/^\s*```/.test(l)) return "";                                  // code fences
      l = l.replace(/^\s{0,3}#{1,6}\s+/, "");                             // # headings
      l = l.replace(/^\s*>\s?/, "");                                     // > quotes
      l = l.replace(/^(\s*)[-*+]\s+(\[[ xX]\]\s+)?/, "$1• ");             // - bullets / - [ ] tasks
      l = l.replace(/!\[[^\]]*\]\([^)]*\)/g, "");                          // images
      l = l.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");                       // [text](url)
      l = l.replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,!?:;]|$)/g, "$1$2"); // **b** *i*
      l = l.replace(/`([^`]+)`/g, "$1");
      return l;
    })
    .join("\n");
  if (mode === "sentences") {
    t = t
      .split("\n")
      .map((l) => (l.startsWith("• ") ? l : l.replace(/([.!?]["”’)]?)\s+(?=["“‘(]?[A-Z0-9])/g, "$1\n")))
      .join("\n");
  }
  return t.replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "") + "\n";
}

// A short, single-line excerpt of a passage for lists and share pages.
export const excerpt = (s: string, n = 90) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? one.slice(0, n - 1).trimEnd() + "…" : one;
};
