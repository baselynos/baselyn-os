// The Calendar's icon: a calendar page with today's date on it.
import { forwardRef } from "react";
import { Calendar, type LucideProps } from "lucide-react";
import { useToday } from "../lib/today";

export const TodayIcon = forwardRef<SVGSVGElement, LucideProps>(function TodayIcon(props, ref) {
  return (
    <Calendar ref={ref} {...props}>
      <text x={12} y={19.4} textAnchor="middle" fill="currentColor" stroke="none" style={{ font: "800 10.5px var(--ui)", fontVariantNumeric: "tabular-nums" }}>{Number(useToday().slice(-2))}</text>
    </Calendar>
  );
});
