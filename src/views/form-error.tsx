// What went wrong, inside an open dialog. A toast is drawn under a dialog, so a dialog says its own errors: the words are
// read out, and brought into view (a long form on a phone can be scrolled past them).
import { useEffect, useRef } from "react";

export function FormError({ children }: { children: string | null | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: "nearest" }); }, [children]);
  return children ? <div ref={box} className="banner alert" role="alert">{children}</div> : null;
}
