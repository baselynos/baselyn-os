import type React from "react";
import { useEffect, useState } from "react";
import { BRAND, SKIN } from "../lib/instance";
// The Relay mark. A host skin keeps its own artwork.
const FILLS = {
  brand: { b: "#2A4282", tools: "var(--signal-text)" },
  reversed: { b: "var(--logo-b, #E8E4DA)", tools: "var(--signal-text)" }, // B follows the theme (bone on dark, navy on light)
  mono: { b: "currentColor", tools: "currentColor" },
} as const;

export type LogoVariant = keyof typeof FILLS;

// The skin's logo at this height. With a logoDark it's two images and the theme picks one (styles.css .skin-logo), so
// nothing re-renders when the theme changes.
function SkinLogo({ size, title }: { size: number; title: string }) {
  const img = (src: string, cls = "") => <img className={`skin-logo ${cls}`} src={src} alt={title} height={size} style={{ height: size, width: "auto" }} draggable={false} />;
  return SKIN!.logoDark ? <>{img(SKIN!.logo!, "on-light")}{img(SKIN!.logoDark, "on-dark")}</> : img(SKIN!.logo!);
}

// The header mark winks once per page load (styles.css .logo-wink), not each time the header is drawn again.
let winked = false;

export function Logo({ size = 24, variant = "reversed", title = SKIN?.logo ? BRAND : "Baselyn", wink = false }: { size?: number; variant?: LogoVariant; title?: string; wink?: boolean }) {
  const [winks] = useState(() => wink && !winked && !SKIN?.logo);
  useEffect(() => { if (winks) winked = true; }, [winks]);
  if (SKIN?.logo) return <SkinLogo size={size} title={title} />;
  const f = FILLS[variant];
  return (
    <svg width={size*1.45} height={size} viewBox="-7 11 114 78" role="img" aria-label={title} style={{display:"block"}}>
      <path fillRule="evenodd" fill={f.b} d="M-5 65H15Q19 65 19 61V32Q19 20 31 20H105V35H85Q81 35 81 39V68Q81 80 69 80H-5ZM33 40V60Q33 65 38 65H62Q67 65 67 60V40Q67 35 62 35H38Q33 35 33 40Z" />
      {[39,53.2].map(x=><rect key={x} x={x} y={44} width={7.8} height={12} rx={1.4} fill={f.tools} className={winks && x === 53.2 ? "logo-wink" : undefined}/>)}
    </svg>
  );
}

// Stand-in for a file with no picture (audio, docs, a video without a thumbnail): the mark in the placeholder's own
// faded tone, sized by CSS (.bw-mark) to the tile. `badge` is a small type icon in the corner.
export function LogoMark({ badge }: { badge?: React.ReactNode }) {
  const art = SKIN?.mascot ?? SKIN?.logo; // a skin's mascot stands in, quietened by CSS (.bw-mark img)
  if (art) return <><span className="bw-mark" aria-hidden><img src={art} alt="" draggable={false} /></span>{badge && <span className="bw-mark-kind" aria-hidden>{badge}</span>}</>;
  return <><span className="bw-mark" aria-hidden><Logo variant="mono" size={40} title="" /></span>{badge && <span className="bw-mark-kind" aria-hidden>{badge}</span>}</>;
}

// Loading state for work in progress (Studio renders): the B fills bottom-up in bone while the three tools
// pulse amber in turn. SMIL, so it runs inside the clipPath everywhere; reduced motion gets the still mark.
export function LogoLoader({ size = 56, title = "Working" }: { size?: number; title?: string }) {

  // a skin's loader: its mascot bobbing, or its logo breathing (styles.css .skin-loader; still under reduced motion)
  const own = SKIN ? (SKIN.loader === "mascot" ? SKIN.mascot : null) ?? SKIN.logo ?? SKIN.mascot : null;
  if (own) return <img className={`logo-loader skin-loader ${SKIN!.loader === "mascot" && SKIN!.mascot ? "mascot" : "logo"}`} src={own} alt={title} height={size} style={{ height: size, width: "auto" }} draggable={false} />;
  return <span className="logo-loader skin-loader"><Logo size={size} title={title}/></span>;
}
