import { forwardRef, useEffect, useState } from 'react';
import type { LucideProps } from 'lucide-react';
import { pacificDay } from '../lib/calendar';
import '../views/calendar.css';
export const CalendarNavIcon = forwardRef<SVGSVGElement,LucideProps>(function CalendarNavIcon({size=22,strokeWidth=1.8},ref) {
 const [day,setDay]=useState(()=>pacificDay());
 useEffect(()=>{const update=()=>setDay(pacificDay());const t=setInterval(update,15000);document.addEventListener('visibilitychange',update);window.addEventListener('focus',update);return()=>{clearInterval(t);document.removeEventListener('visibilitychange',update);window.removeEventListener('focus',update);};},[]);
 return <span className="atlas-calendar-glyph" style={{width:size,height:size}} data-pacific-date={day}><svg ref={ref} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth}><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M3 9h18M8 2v5M16 2v5"/></svg><b>{Number(day.slice(8))}</b></span>;
});
