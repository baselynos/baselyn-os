// Settings → Updates: Stable and Nightly as two lines, with a pin where this OS is (lib/track-map.ts works out where).
import type { CSSProperties } from "react";
import { trackPicture, trackWords } from "../lib/track-map";
import type { UpdateStatus } from "../lib/updates";
import "./track-map.css";

/** "Dec 31": the map has room for a day, not a year. */
const day = (iso: string | null | undefined) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
};
const x = (n: number) => ({ "--at": `${n}%` }) as CSSProperties;

export function TrackMap({ status: st }: { status: UpdateStatus }) {
  const map = trackPicture(st);
  if (!map) return null;
  const dates = { stable: day(st.tracks?.find((t) => t.id === "stable")?.date), nightly: day(st.tracks?.find((t) => t.id === "nightly")?.date) };
  const ends = { stable: map.stableAt, nightly: map.nightlyAt };
  const said = [trackWords(st), dates.stable && `Newest Stable: ${dates.stable}.`, dates.nightly && `Newest Nightly: ${dates.nightly}.`].filter(Boolean).join(" ");
  return (
    <div className="trk-map" role="img" aria-label={said}>
      {(["nightly", "stable"] as const).map((lane) => {
        const mine = st.track === lane, here = map.youLane === lane, atEnd = here && map.youAt === ends[lane];
        return (
          <div key={lane} className={`trk-lane ${lane}${mine ? " mine" : ""}${here ? " here" : ""}`} aria-hidden>
            <div className="trk-name">{lane === "nightly" ? "Nightly" : "Stable"}<span>{lane === "nightly" ? "Newest changes" : "Tested versions"}</span></div>
            <div className="trk-rail">
              {lane === "nightly" && <span className="trk-link" style={x(map.stableAt)} />}
              <span className="trk-line" style={x(ends[lane])} />
              <span className="trk-stop" style={x(ends[lane])} />
              {dates[lane] && <span className="trk-day" style={x(ends[lane])}>{dates[lane]}</span>}
              {here && <span className="trk-stop you" style={x(map.youAt)} />}
              {here && !atEnd && day(st.currentDate) && <span className="trk-day" style={x(map.youAt)}>{day(st.currentDate)}</span>}
              {here && <span className="trk-you" style={x(map.youAt)}>You Are Here</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
