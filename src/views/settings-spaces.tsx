// Settings → Spaces: which tabs Work, Family and School each show (a tick per space), and whether your own uploads take
// the standard file name. Kept on the server (server/spaces.ts), so your phone and your Mac see the same; another
// device picks a change up when it next loads. Every tab lives in at least one space (to hide one altogether, right-click
// it in the sidebar), and Settings is in all of them.
import { useEffect, useState } from "react";
import { useStore, allViews, toast, type ViewId } from "../lib/store";
import { api, put } from "../lib/api";
import { Button, Seg } from "../components/ui";
import { Row, RowGroup } from "./settings-row";
import { VIEW_ICON } from "../shell/Chrome";
import { EVERY_SPACE, SPACES, setSpaceViews, viewsOf, type SpaceId } from "../lib/spaces";
import { fileDay, standardName } from "../lib/names";
import { OWNER } from "../lib/instance";
import type { SpacesPayload } from "../lib/instance-defs";

export function SpacesSettings() {
  const { s, d } = useStore();
  const [saved, setSaved] = useState<SpacesPayload | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<SpacesPayload>("/os/api/spaces").then(setSaved).catch(() => {}); }, []);
  const views = allViews().filter((v) => !EVERY_SPACE.includes(v.id));
  const lists = Object.fromEntries(SPACES.map((x) => [x.id, viewsOf(x.id)])) as Record<SpaceId, string[]>;
  void s.spacesRev; // drawn again after each change

  const send = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      const r = await put<SpacesPayload>("/os/api/spaces", body);
      setSaved(r);
      setSpaceViews(r);
      d({ type: "spacesChanged" });
      toast(d, done);
    } catch (e: any) { toast(d, e.message, true); }
    finally { setBusy(false); }
  };
  const toggle = (view: ViewId, space: SpaceId) => {
    const on = lists[space].includes(view);
    if (on && SPACES.filter((x) => lists[x.id].includes(view)).length === 1) return toast(d, "Every tab stays in at least one space. To hide it altogether, right-click it in the sidebar.");
    const next = Object.fromEntries(SPACES.map((x) => [x.id, x.id !== space ? lists[x.id] : on ? lists[x.id].filter((v) => v !== view) : [...lists[x.id], view]]));
    const label = views.find((v) => v.id === view)?.label ?? view, where = SPACES.find((x) => x.id === space)!.name;
    void send({ views: next, known: allViews().map((v) => v.id) }, on ? `${label} is out of ${where}` : `${label} is in ${where} now`);
  };
  const example = standardName("Lease agreement", OWNER, "pdf", fileDay());

  const naming = saved?.uploadNames ?? "keep";
  return (
    <div className="set-stack">
      <RowGroup title="Tabs in Each Space" className="sp-box" help="Tick where each tab shows. Settings is in every space. Kept on the server, so your phone and your computer match; another device picks it up when it next loads."
        right={saved?.views ? <Button kind="ghost" size="sm" disabled={busy} onClick={() => void send({ reset: true }, "Back to the starting tabs")}>Starting tabs</Button> : undefined}>
        <div className="sp-grid" role="table" aria-label="Which tabs each space shows" style={{ ["--spaces" as any]: SPACES.length }}>
          <div className="sp-grid-row sp-grid-head" role="row">
            <span role="columnheader">Tab</span>
            {SPACES.map((x) => <span key={x.id} role="columnheader" className="sp-grid-col"><span className="sp-dot" style={{ width: 8, height: 8, background: x.color }} /> {x.name}</span>)}
          </div>
          {views.map((v) => {
            const Icon = VIEW_ICON[v.id];
            return (
              <div key={v.id} className="sp-grid-row" role="row">
                <span role="cell" className="sp-grid-name"><Icon size={16} /> {v.label}</span>
                {SPACES.map((x) => {
                  const on = lists[x.id].includes(v.id);
                  return (
                    <span key={x.id} role="cell" className="sp-grid-col">
                      <input type="checkbox" checked={on} disabled={busy} aria-label={`${v.label} in ${x.name}`} onChange={() => toggle(v.id, x.id)} />
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>
      </RowGroup>

      <RowGroup title="File Names" help="What Studio, Motion, Voice, Songs, Video and the agents make is always named the standard way: the date, what it is, and who made it. Files in a project are also tagged with the project and its space, so the Library finds them by either.">
        <Row label="What you upload" state={naming === "standard" ? <>Renamed the standard way, like <span className="code">{example}</span>.</> : "Keeps the name it has."}
          hint="Standard renames uploads into the Library or a project. A name that's already standard stays.">
          <Seg label="What you upload" value={naming} disabled={busy || !saved} onChange={(v) => void send({ uploadNames: v }, v === "keep" ? "Uploads keep their names" : "Uploads take the standard name")}
            options={[{ id: "keep", label: "Keep my names" }, { id: "standard", label: "Standard names" }]} />
        </Row>
      </RowGroup>
    </div>
  );
}
