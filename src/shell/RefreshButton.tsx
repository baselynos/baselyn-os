// Refresh to update, an icon in the top bar: this window was open when the OS was updated and still shows the screens from
// before (lib/new-build.ts). Only there while that's so (an icon, hidden when it's up to date), for
// everyone who signs in, on every kind of install. Not the "Update ready" pill (UpdatePill.tsx, the owner's: an update
// that isn't installed yet). Pressed, it's the shared reload, which copies what's typed and not sent first (lib/reload.ts).
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { IconButton } from "../components/ui";
import { PRODUCT } from "../lib/instance";
import { lookAgain, useNewBuild } from "../lib/new-build";
import { reload } from "../lib/reload";
import { toast, useStore } from "../lib/store";
import { useUpdating } from "../lib/updates";

export function RefreshButton() {
  const { s, d } = useStore();
  const old = useNewBuild(), updating = useUpdating(); // (a window that's watching an update run reloads at its end already)
  const [busy, setBusy] = useState(false);
  if (!old || updating || s.demo) return null;
  const go = async () => {
    setBusy(true);
    const is = await lookAgain(); // (a reload while the OS restarts would leave the browser's own error page)
    setBusy(false);
    if (is === "away") return toast(d, `${PRODUCT} is restarting. Try again in a moment.`);
    if (is !== "same") void reload();
  };
  return <IconButton className="fresh-btn" label="Refresh to update" title={`Refresh to update: ${PRODUCT} has a new version`} disabled={busy} icon={<RefreshCw size={16} />} onClick={() => void go()} />;
}
