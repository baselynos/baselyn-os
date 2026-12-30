// A project on the Projects page, yours or a connected one: its newest picture (or its colour), its name, one quiet
// line and at most one mark. A press opens it; the rest is in its ⋯ menu, which is its right-click menu too.
import { useState, type CSSProperties, type ReactNode } from "react";
import { Menu } from "../components/ui";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import "./project-card.css";

export function ProjectCard({ name, line, mark, picture, color, icon, here, onOpen, menu }: {
  name: string; line?: ReactNode; mark?: { words: string; tone?: "alert" | "signal"; onClick?: () => void };
  picture?: string; color?: string; icon?: ReactNode; here?: boolean; onOpen: () => void; menu: MenuItem[];
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const words = mark && <><i className={`need-dot ${mark.tone ?? "signal"}`} aria-hidden="true" />{mark.words}</>;
  return (
    <div className={`pj-card row-hover${here ? " here" : ""}`} style={color ? { "--pj": color } as CSSProperties : undefined} onClick={onOpen} data-ctx="" onContextMenu={(e) => openMenu(e, menu, name)}>
      <div className="pj-card-pic" aria-hidden="true">
        {picture && broken !== picture ? <img src={picture} alt="" loading="lazy" onError={() => setBroken(picture)} /> : icon ?? <span>{[...name.trim()][0]?.toUpperCase()}</span>}
      </div>
      <div className="pj-card-top">
        {/* (the name is the card's button for the keyboard and a screen reader; a press anywhere on the card opens it too) */}
        <button type="button" className="pj-card-name pj-card-open" onClick={(e) => { e.stopPropagation(); onOpen(); }}>{name}</button>
        <div className="row-acts" onClick={(e) => e.stopPropagation()}><Menu label={`More for ${name}`} items={menu} title={name} align="end" /></div>
      </div>
      {(line || mark) && <div className="pj-card-foot">
        <span className="pj-card-line ellipsis">{line}</span>
        {mark && (mark.onClick ? <button type="button" className="pj-card-mark" onClick={(e) => { e.stopPropagation(); mark.onClick!(); }}>{words}</button> : <span className="pj-card-mark">{words}</span>)}
      </div>}
    </div>
  );
}
