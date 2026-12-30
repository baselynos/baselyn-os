import { useRef, useState } from "react";

// Drag handle for the side panel (dir "v") and the bottom panel (dir "h", inverted: drag up = taller).
export function Resizer({ dir, value, min, max, invert, onChange }: { dir: "v" | "h"; value: number; min: number; max: number; invert?: boolean; onChange: (v: number) => void }) {
  const [drag, setDrag] = useState(false);
  const start = useRef({ pos: 0, value: 0 });
  return (
    <div
      className={`resizer ${dir} ${drag ? "dragging" : ""}`}
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        start.current = { pos: dir === "v" ? e.clientX : e.clientY, value };
        setDrag(true);
      }}
      onPointerMove={(e) => {
        if (!drag) return;
        const delta = (dir === "v" ? e.clientX : e.clientY) - start.current.pos;
        onChange(Math.round(Math.min(max, Math.max(min, start.current.value + (invert ? -delta : delta)))));
      }}
      onPointerUp={() => setDrag(false)}
    />
  );
}
