// "Open in Baselyn": a link into this OS that a phone opened in its browser (tapped in a chat, a message, a mail) goes on
// to the same place in the app, in one tap. A band above the page, like a notice's; closed, it stays closed until the
// next link. On a phone or an iPad only, with Phones on, and never in the OS installed on the Home Screen: whoever opened
// that chose it.
import { Smartphone, X } from "lucide-react";
import { useState } from "react";
import { IconButton } from "../components/ui";
import { has } from "../lib/instance";
import { openedInApp } from "../lib/store";

/** An iPad's browser says it's a Mac; its screen is touched. */
const handheld = () => /iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
const installed = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

export function OpenInApp() {
  const [to, setTo] = useState(() => (handheld() && !installed() ? openedInApp() : null));
  if (!to || !has("appLine")) return null;
  return (
    <div className="nb-banners nb-strip">
      <div className="nb-list">
        <div className="nb-banner">
          <div className="nb-main">
            <Smartphone size={16} className="nb-ico" />
            <span className="nb-title">This is in the app too</span>
          </div>
          <a className="btn sm primary" href={to}>Open in Baselyn</a>
          <IconButton label="Dismiss" icon={<X size={14} />} onClick={() => setTo(null)} />
        </div>
      </div>
    </div>
  );
}
