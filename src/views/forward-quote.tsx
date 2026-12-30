import { sourceNames, type ForwardView } from "../lib/forward-view.ts";
import "./forward-quote.css";

/** A quoted filename or URL is data. Only verified uploads get a separate, interactive file tile. */
export function ForwardQuote({ view, sentAt }: { view: ForwardView; sentAt?: number }) {
  const { source, quote } = view;
  const date = new Date(source.at ?? sentAt ?? NaN);
  const when = Number.isFinite(date.valueOf()) ? date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : null;
  return <blockquote className={view.note ? "crew-forward with-note" : "crew-forward"}>
    <div className="label">{[source.sender, sourceNames[source.kind], when].filter(Boolean).join(" · ")}</div>
    {quote}
  </blockquote>;
}
