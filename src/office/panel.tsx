// The head of every side panel in the Office editors (Pages, Bookmarks, Comments, Helper, Redact, Sign in a PDF; Helper,
// Comments and AI Check beside a document; the spreadsheet's Helper; a slide's Helper and Comments): one look, its name
// (or its Tabs when it holds several), what's in it, then its own buttons and a named close button, always last.
// It is the shared .panel-head (styles.css), so Tabs in it sit flush on its bottom line. These panels are columns docked
// beside the page, sharing its room (--side-panel-w), not the shared SidePanel, which floats over the page on the
// drawer layer; on a phone the PDF's take the whole editor (pdf.css).
import type { ReactNode } from "react";
import { X } from "lucide-react";
import { IconButton, Tabs, type TabCount } from "../components/ui";

type Tab<T extends string> = { id: T; label: ReactNode; title?: string } & TabCount;
export function PanelHead<T extends string>({ icon, title, help, count, tabs, children, onClose, closeLabel, closeIcon }: {
  icon?: ReactNode;
  /** the panel's name, Title Case ("Comments") */
  title?: string;
  /** how it works, waiting behind the name (Help.tsx) */
  help?: ReactNode;
  /** how many things it holds, shown after the name */
  count?: ReactNode;
  /** several panes in one column: the shared Tabs in place of the name */
  tabs?: { value: T; items: readonly Tab<T>[]; onChange: (t: T) => void; label: string };
  /** the panel's own buttons, before the close */
  children?: ReactNode;
  onClose?: () => void;
  /** "Close the Comments panel" unless said otherwise */
  closeLabel?: string;
  closeIcon?: ReactNode;
}) {
  return (
    <div className={`panel-head of-panel-head${tabs ? " tabbed" : ""}`}>
      {tabs ? <Tabs flush label={tabs.label} value={tabs.value} items={tabs.items} onChange={tabs.onChange} /> : <>
        {icon && <span className="of-panel-icon" aria-hidden>{icon}</span>}
        {title && <span className="label of-panel-title">{title}{help && <span className="help">{help}</span>}</span>}
        {count !== undefined && <span className="mono dim">{count}</span>}
        <span className="grow" />
      </>}
      {children}
      {onClose && <IconButton label={closeLabel ?? `Close the ${title ?? "panel"}${title ? " panel" : ""}`} onClick={onClose} icon={closeIcon ?? <X size={14} />} />}
    </div>
  );
}
