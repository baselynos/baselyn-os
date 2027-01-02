// Settings → Features: every switchable area of the OS as a row with a switch (the registry in lib/instance-defs.ts).
// What an area does waits behind its name; one that sends something out, can cost money or opens this machine up says so
// on its row (SAYS here, an add-on's own `says`).
// A change is saved on the server (data/features.json) and takes hold at once, here and on the server: the view, its
// tabs, palette entries and links go, its routes answer 404, its background loops stop. Nothing is deleted; switching it
// back on brings it all back. A switch the install locked (config featuresLocked) shows as locked. In demo mode the
// switches flip on screen only.
import { useEffect, useState } from "react";
import { api, put } from "../lib/api";
import { useStore, toast } from "../lib/store";
import { useFeatureRev } from "../lib/data";
import { demoFeatures, setFeatures } from "../lib/instance";
import { FEATURE_GROUPS, type FeatureDef, type FeaturesState } from "../lib/instance-defs";
import { Loading, Switch } from "../components/ui";
import { Row, RowGroup } from "./settings-row";

const SAYS: Record<string, string> = {
  projectRepoInvites: "Invites people to a project's private GitHub repo, as this computer's sign-in.",
  securityCheck: "It looks at one website a project, only when you press Run. Check only a site you own or were asked to look after.",
  projectAi: "What the person's AI reads goes to the company behind it. You pick what each project shows, and can end it any time.",
  messages: "Goes to people on their own OS, sealed so only their OS can open it. Never agents.",
  chatComplete: "The end of what you type goes to this OS's completion model only, and only while this is on.",
  googleImages: "Uses your Google AI plan.",
  video: "Free on your own GPU, or paid per second through Higgsfield, with the price before you make it.",
  approvals: "Off: what your agents wait on you to OK can't be answered from the OS.",
  terminal: "Real shells on this machine.",
  appLine: "Lets phones you approve reach this OS.",
  appLinks: "The links pass through baselynos.app. It isn't sent whose OS they're for or what they open.",
  desktopLine: "Lets approved agents use their own tabs in the owner's desktop browser.",
};

export function FeatureSettings() {
  const { s, d } = useStore();
  const rev = useFeatureRev();
  const [st, setSt] = useState<FeaturesState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<FeaturesState>("/os/api/features").then((r) => { if (live) { setSt(r); setErr(null); } }).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [s.demo, rev]);

  const flip = async (f: FeatureDef, on: boolean) => {
    setBusy(f.id);
    try {
      const next = s.demo ? demoFeatures({ [f.id]: on }) : await put<FeaturesState>("/os/api/features", { [f.id]: on });
      setSt(next);
      setFeatures(next.features);
      toast(d, `${f.label} is ${on ? "on" : "off"}${s.demo ? " — demo mode, on screen only" : ""}`);
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(null);
  };

  if (err) return <div className="banner alert">{err}</div>;
  if (!st) return <Loading />;
  const label = (id: string) => st.registry.find((x) => x.id === id)?.label ?? id;
  return (
    <div className="set-stack">
      {FEATURE_GROUPS.map((g, i) => {
        const defs = st.registry.filter((f) => f.group === g && !(st.absent ?? []).includes(f.id));
        if (!defs.length) return null;
        return (
          <RowGroup key={g} title={g}>
            {i === 0 && <p className="set-say">Switched off, an area leaves the sidebar, the search and every link, and the server stops running it. Nothing is deleted, so switching it back on brings it all back.</p>}
            {defs.map((f) => {
              const set = st.settings[f.id], locked = st.locked.includes(f.id), waits = !!f.needs && !st.features[f.needs];
              const says = SAYS[f.id] ?? f.says ?? "";
              const why = locked ? "Locked in this OS's config." : waits ? `Needs ${label(f.needs!)}${set ? ": comes back on with it" : ""}.` : set && st.byItself?.includes(f.id) ? "On by itself, because you're online for Messages." : "";
              return (
                <Row key={f.id} className={set && !waits ? undefined : "is-off"} label={f.label} hint={f.description} state={[says, why].filter(Boolean).join(" ") || undefined}>
                  <Switch label={`${f.label}: ${set ? "on" : "off"}`} checked={set} waits={waits} disabled={locked || busy !== null} title={locked ? "Managed in this OS's server settings" : set ? "Switch off" : "Switch on"} onChange={() => void flip(f, !set)} />
                </Row>
              );
            })}
          </RowGroup>
        );
      })}
    </div>
  );
}
