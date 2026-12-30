// The one Settings row, used by every Settings page so they read as one screen: the name at the left, the control at the
// right. `hint` explains the setting: it waits behind the name (components/Help.tsx). `state` is what's true right now
// (on, signed in as, why it can't): it stays on screen, in one short line. A form inside a page uses Field.
import type { ReactNode } from "react";

/** A group's name on a settings page, with its explanation behind it. */
export const RowTitle = ({ help, children }: { help?: ReactNode; children: ReactNode }) => <h2 className="set-box-title">{children}{help && <span className="help">{help}</span>}</h2>;

/** A box of rows, with an optional plain name over it. Every Settings page is a stack of these. */
export function RowGroup({ title, help, right, className, children }: { title?: ReactNode; help?: ReactNode; right?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={className ? `set-box ${className}` : "set-box"}>
      {title && <div className="set-box-head"><RowTitle help={help}>{title}</RowTitle>{right}</div>}
      <div className="panel set-panel">{children}</div>
    </section>
  );
}

export function Row({ label, hint, state, className, children }: { label: ReactNode; hint?: ReactNode; state?: ReactNode; className?: string; children?: ReactNode }) {
  return (
    <div className={className ? `set-row ${className}` : "set-row"}>
      <div className="set-row-text"><div className="set-label">{label}</div>{state && <div className="set-hint">{state}</div>}{hint && <div className="set-hint help">{hint}</div>}</div>
      {children !== undefined && <div className="set-ctl">{children}</div>}
    </div>
  );
}
