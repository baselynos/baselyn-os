// A layout can open some views with the side panel folded away (LOOK.focusViews, lib/layouts.ts; the standard one has none).
// The panel folds on the way in, and is how it was on the way out.
import { useEffect, useRef } from "react";
import { LOOK } from "./layout";
import { isPhone } from "./viewport";

export function useFocusViews(view: string, open: boolean, setOpen: (open: boolean) => void) {
  const before = useRef<boolean | null>(null); // the panel before the first of them; null while none is on screen
  useEffect(() => {
    if (LOOK.focusViews.includes(view)) {
      before.current ??= open;
      setOpen(false);
    } else if (before.current !== null) {
      setOpen(before.current && !isPhone());
      before.current = null;
    }
  }, [view]);
}
