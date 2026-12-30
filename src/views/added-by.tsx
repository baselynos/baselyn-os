// "Added by …" under a project item.
// One line, closed: "Robin’s Claude Code · says: Opus 5.5, high · 2h ago" (the model and level are only what the AI said,
// so the closed line marks them as that, apart from the person). Open: the person, how it came in, the AI, and the model and reasoning
// level as the AI reported them, when, and who changed it last. The same words as the share page (server/project-share.ts
// addedBy) and a connected project: src/lib/project-collab.ts authorLine / authorRows. React escapes every value.
import { ago } from "../lib/format";
import { AUTHOR_REPORTED_NOTE, authorHasReported, authorLine, authorRows, authorSpec, type Author } from "../lib/project-collab";
import "./added-by.css";

type Changed = { author?: Author; by?: string; at?: string };

function Rows({ author, fallback, at }: { author?: Author; fallback: string; at?: string }) {
  return <>
    {authorRows(author, fallback).map(([k, v]) => <div key={k} className="ab-row"><dt>{k}</dt><dd>{v}</dd></div>)}
    {at && <div className="ab-row"><dt>When</dt><dd>{new Date(at).toLocaleString()}</dd></div>}
  </>;
}

export function AddedBy({ author, fallback, at, changed }: { author?: Author; fallback: string; at?: string; changed?: Changed }) {
  const when = author?.at || at;
  const spec = authorSpec(author);
  const later = changed && (changed.author || changed.by) ? changed : null;
  const reported = authorHasReported(author) || authorHasReported(later?.author);
  return <details className="ab">
    <summary>
      <span className="ab-head">
        <span className="ab-line">Added by {authorLine(author, fallback)}</span>
        {spec && <span className="ab-spec"><span className="ab-sep" aria-hidden="true"> · </span><span className="ab-rep">says:</span> {spec}</span>}
        {when && <span className="ab-when"><span className="ab-sep" aria-hidden="true"> · </span>{ago(when)}</span>}
      </span>
    </summary>
    <dl className="ab-rows">
      <Rows author={author} fallback={fallback} at={when} />
      {later && <>
        <div className="ab-sub">Last changed by {authorLine(later.author, later.by ?? "")}</div>
        <Rows author={later.author} fallback={later.by ?? ""} at={later.author?.at || later.at} />
      </>}
    </dl>
    {reported && <p className="ab-note">{AUTHOR_REPORTED_NOTE}</p>}
  </details>;
}
