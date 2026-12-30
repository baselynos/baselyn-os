import { visibleText, type ForwardData } from "./outside-material.ts";
import type { ForwardView } from "./forward-proof.ts";
export { forwardTitle, forwardWords, sourceNames, type ForwardView } from "./forward-proof.ts";

export function forwardView({ forwarded, text, files }: ForwardData): ForwardView {
  const sender = visibleText(forwarded.sender ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const names = files.map(f => visibleText(f.name ?? "").replace(/\s+/g, " ").trim() || "File");
  return {
    source: { kind: forwarded.kind, ...(sender && { sender }), ...(forwarded.at !== undefined && { at: forwarded.at }) },
    note: forwarded.note?.trim() ?? "",
    quote: [text.trim() && visibleText(text, true), ...names].filter(Boolean).join("\n"),
  };
}
