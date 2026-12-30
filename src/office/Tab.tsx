// The Office tab: one file in its editor. Small and in the main bundle; each editor (and the libraries behind it) is a
// separate chunk that loads when a file of that kind is first opened.
//   OfficeTab  — the editor tab (kind "office")
//   OfficeView — the same editors with readOnly set, for previews (Files, the Library lightbox): content only, nothing saved
// An editor is `({ file, readOnly }: EditorProps)`. readOnly = a preview: draw the content and nothing else (no OfficeBar,
// no toolbar, no saver). file.readOnly (without the prop) = a full editor whose file can't be saved in place: the bar
// says "Read only", OfficeNotices says why and offers "Save a copy".
import { lazy, Suspense } from "react";
import { Loader2 } from "lucide-react";
import { Empty } from "../components/ui";
import { KIND_LABEL, locName, officeKind, officeOn, type Loc, type OfficeKind } from "../lib/office";
import { useOfficeFile, type OfficeFile } from "./file";
import "./office.css";

export type EditorProps = { file: OfficeFile; readOnly?: boolean };
const EDITORS: Record<OfficeKind, React.LazyExoticComponent<(p: EditorProps) => React.JSX.Element | null>> = {
  doc: lazy(() => import("./doc")),
  sheet: lazy(() => import("./sheet")),
  deck: lazy(() => import("./deck")),
  pdf: lazy(() => import("./pdf")),
};
const Loading = ({ what }: { what: string }) => <div className="of-loading"><Loader2 size={16} className="spin" /> {what}</div>;

function Body({ loc, preview }: { loc: Loc; preview: boolean }) {
  const { file, error, loading } = useOfficeFile(loc, preview);
  const kind = officeKind(locName(loc));
  if (!kind) return <Empty title="Not an Office file">Office opens Word, Excel, PowerPoint, PDF, CSV, Markdown and text files.</Empty>;
  if (error) return <Empty title="Couldn't open it">{error}</Empty>;
  if (!file) return <Loading what={loading ? `Opening ${locName(loc)}…` : "…"} />;
  const Editor = EDITORS[file.meta.kind];
  return (
    <Suspense fallback={<Loading what={`Loading the ${KIND_LABEL[file.meta.kind].toLowerCase()} editor…`} />}>
      <Editor file={file} readOnly={preview} key={`${file.meta.loc}:${file.meta.rev}`} />
    </Suspense>
  );
}

export function OfficeTab({ loc }: { loc: Loc }) {
  if (!officeOn()) return <Empty title="Office is off">Office is turned off on this install.</Empty>;
  return <div className="of-tab"><Body loc={loc} preview={false} /></div>;
}

/** A read-only look at an Office file (previews): just the content, no bar, nothing saved. The caller draws the chrome. */
export function OfficeView({ loc }: { loc: Loc }) {
  if (!officeOn()) return <Empty title="Office is off">Office is turned off on this install, so this file can't be shown here.</Empty>;
  return <div className="of-tab of-view"><Body loc={loc} preview /></div>;
}
