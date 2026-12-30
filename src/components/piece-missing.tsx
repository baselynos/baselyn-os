// A screen's own piece of the program couldn't be loaded, twice (lib/pieces.tsx): said in its panel, with the two ways on.
// Mostly it's a window left open across an update from longer ago than the server keeps the old files for.
import { useEffect, useState } from "react";
import { reload } from "../lib/reload";
import { Button, Empty } from "./ui";

/** Whether the server now gives out another build than this window runs, or can't be reached at all. */
async function why(): Promise<"updated" | "away" | "other"> {
  const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src");
  try {
    const page = await fetch("/", { cache: "no-store" });
    if (!page.ok) return "away";
    return mine && !(await page.text()).includes(mine) ? "updated" : "other";
  } catch { return "away"; }
}
const SAY = {
  updated: { title: "The OS was updated", say: "This window is still on the old version, so it couldn't load this. Reload to get the new one." },
  away: { title: "Can't reach the OS", say: "This screen couldn't be loaded. Check the connection, then try again." },
  other: { title: "This screen didn't load", say: "Try again. If it keeps happening, reload the page." },
} as const;

export function PieceMissing({ again }: { again: () => void }) {
  const [is, setIs] = useState<keyof typeof SAY | null>(null);
  useEffect(() => { let on = true; void why().then((w) => { if (on) setIs(w); }); return () => { on = false; }; }, []);
  if (!is) return <span role="status" aria-label="Loading" />;
  return (
    <Empty title={SAY[is].title}>
      <p>{SAY[is].say}</p>
      <div className="row">
        {is !== "updated" && <Button kind="primary" onClick={again}>Try again</Button>}
        <Button kind={is === "updated" ? "primary" : "ghost"} onClick={() => void reload()}>Reload</Button>
      </div>
    </Empty>
  );
}
