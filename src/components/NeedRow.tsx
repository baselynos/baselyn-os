// One row of something waiting (Command → Needs You, Overnight Review, Content → Today): a dot for how it stands, what
// it is, one line about it, and the one word for its state at the right. The whole row opens it; `acts` are its own
// buttons (they come up when the row is pointed at, focused or on a touch screen).
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

export type NeedTone = "alert" | "signal" | "calm";
export function NeedRow({ tone = "signal", title, meta, state, acts, onClick }: { tone?: NeedTone; title: ReactNode; meta?: ReactNode; state?: ReactNode; acts?: ReactNode; onClick?: () => void }) {
  const words = (
    <>
      <i className={`need-dot ${tone}`} aria-hidden />
      <span className="need-words"><span className="title">{title}</span>{meta && <span className="meta">{meta}</span>}</span>
      {state && <span className={`need-state ${tone}`}>{state}</span>}
    </>
  );
  return (
    <div className={`need ${onClick ? "opens" : ""}`}>
      {onClick ? <button type="button" className="need-open" onClick={onClick}>{words}</button> : <div className="need-open">{words}</div>}
      {acts && <span className="row-acts">{acts}</span>}
      {onClick && <ChevronRight size={14} className="need-go" aria-hidden />}
    </div>
  );
}
