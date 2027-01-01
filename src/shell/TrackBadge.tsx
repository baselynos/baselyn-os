// The badge beside the OS's name: which update track this OS follows, always in sight. The title bar's update pill only
// shows when there's something to do, so on a quiet day nothing said Stable or Nightly without opening Settings.
// Only on an OS that updates itself: one that's sent its updates has no track to follow (server/updates.ts "managed").
import { Moon, ShieldCheck } from "lucide-react";
import { ME } from "../lib/instance";
import { useStore } from "../lib/store";
import { trackName, trackWords } from "../lib/track-map";
import { useUpdates } from "../lib/updates";

export function TrackBadge() {
  const { d } = useStore();
  const { status: st } = useUpdates({ auto: true });
  if (ME.role !== "owner" || st?.mode !== "pull") return null;
  const name = trackName(st.track), Icon = st.track === "nightly" ? Moon : ShieldCheck;
  return (
    <button type="button" className={`chip brand-track${st.track === "nightly" ? " signal" : ""}`} aria-label={`Update track: ${name}`} title={`${trackWords(st)} Click to see both.`}
      onClick={() => { d({ type: "settingsPage", page: "updates" }); d({ type: "open", tab: { id: "view:settings", kind: "view", view: "settings", title: "Settings" } }); }}>
      <Icon size={12} aria-hidden />{name}
    </button>
  );
}
