// The icons of a conditional format's icon set, drawn as small SVGs (our own shapes, in the colours the sets are named
// for). `i` counts from the lowest value: 0 is the red / down / empty end of a set, n-1 the green / up / full end.
const RED = "#D63B3B", YEL = "#E9B12F", GRN = "#3C9A4E", GRY = "#8C8C8C", BLK = "#2F2F2F", PINK = "#F08C8C", GOLD = "#E8A812";
const arrow = (deg: number, fill: string) => <path d="M7 1.5 12 7H8.6v5.5H5.4V7H2z" fill={fill} transform={`rotate(${deg} 7 7)`} />;
const dot = (fill: string) => <circle cx="7" cy="7" r="5.5" fill={fill} />;
const flag = (fill: string) => <><path d="M3 1.5v11" stroke={BLK} strokeWidth="1.2" /><path d="M3.6 2h8l-2 2.6 2 2.6h-8z" fill={fill} /></>;
const bars = (on: number, n: number) => <>{Array.from({ length: n - 1 }, (_, k) => <rect key={k} x={1.5 + k * (11 / (n - 1))} y={12 - (k + 1) * (10 / (n - 1))} width={11 / (n - 1) - 1.2} height={(k + 1) * (10 / (n - 1))} fill={k < on ? "#3A6FB5" : "#C9D3DF"} />)}</>;
function symbol(i: number, ring: boolean) {
  const fill = [RED, YEL, GRN][i], mark = i === 0 ? <path d="M4.6 4.6 9.4 9.4M9.4 4.6 4.6 9.4" stroke={ring ? "#fff" : fill} strokeWidth="1.8" /> : i === 1 ? <path d="M7 3.5v4.2M7 9.6v.9" stroke={ring ? "#fff" : fill} strokeWidth="1.8" /> : <path d="M3.9 7.2 6.2 9.4 10.2 4.6" stroke={ring ? "#fff" : fill} strokeWidth="1.8" fill="none" />;
  return <>{ring && dot(fill)}{mark}</>;
}
function shape(set: string, i: number, n: number) {
  const base = set.replace(/^\d/, "");
  if (base === "Arrows" || base === "ArrowsGray") {
    const turns = n === 3 ? [180, 90, 0] : n === 4 ? [180, 135, 45, 0] : [180, 135, 90, 45, 0];
    const color = base === "ArrowsGray" ? GRY : i === 0 ? RED : i === n - 1 ? GRN : YEL;
    return arrow(turns[i] ?? 0, color);
  }
  if (base === "TrafficLights1" || base === "TrafficLights2") return <>{base === "TrafficLights2" && <circle cx="7" cy="7" r="6.5" fill={BLK} />}{dot([RED, YEL, GRN][i])}</>;
  if (base === "TrafficLights") return dot([BLK, RED, YEL, GRN][i]);
  if (base === "RedToBlack") return dot([BLK, GRY, PINK, RED][i]);
  if (base === "Signs") return i === 0 ? <path d="M7 1.5 12.5 7 7 12.5 1.5 7z" fill={RED} /> : i === 1 ? <path d="M7 2 12.5 12H1.5z" fill={YEL} /> : dot(GRN);
  if (base === "Symbols" || base === "Symbols2") return symbol(i, base === "Symbols");
  if (base === "Flags") return flag([RED, YEL, GRN][i]);
  if (base === "Rating") return bars(i, n === 4 ? 4 : 5);
  if (base === "Quarters") return <><circle cx="7" cy="7" r="5.5" fill="#fff" stroke={BLK} strokeWidth="1" />{i === 4 ? dot(BLK) : i > 0 && <path d={`M7 7V1.5A5.5 5.5 0 ${i > 2 ? 1 : 0} 1 ${7 + 5.5 * Math.sin((i * Math.PI) / 2)} ${7 - 5.5 * Math.cos((i * Math.PI) / 2)}z`} fill={BLK} />}</>;
  if (base === "Stars") return <path d="M7 1.3 8.7 5.1 12.8 5.4 9.7 8.1 10.6 12.2 7 10 3.4 12.2 4.3 8.1 1.2 5.4 5.3 5.1z" fill={i === 2 ? GOLD : i === 1 ? "url(#half)" : "#fff"} stroke={GOLD} strokeWidth="0.9" />;
  if (base === "Triangles") return i === 0 ? <path d="M2 4h10L7 11z" fill={RED} /> : i === 1 ? <rect x="2.5" y="6" width="9" height="2.2" fill={YEL} /> : <path d="M2 10h10L7 3z" fill={GRN} />;
  if (base === "Boxes") return <>{[0, 1, 2, 3].map((k) => <rect key={k} x={k % 2 ? 7.5 : 2} y={k < 2 ? 2 : 7.5} width="4.5" height="4.5" fill={k < i ? "#3A6FB5" : "#C9D3DF"} />)}</>;
  return dot([RED, YEL, GRN][Math.min(2, i)] ?? GRY);
}
export function CfIcon({ set, i, n }: { set: string; i: number; n: number }) {
  return (
    <svg className="sh-cf-icon" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      {set === "3Stars" && <defs><linearGradient id="half"><stop offset="50%" stopColor={GOLD} /><stop offset="50%" stopColor="#fff" /></linearGradient></defs>}
      {shape(set, i, n)}
    </svg>
  );
}
