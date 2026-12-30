import type { ReactNode } from "react";
import { LockKeyhole } from "lucide-react";
import { Switch } from "../components/ui";
import type { Network } from "../lib/messages";
import "./message-audience.css";

type Mode = Network["mode"];
const modes = {
  local: { title: "Local", search: "Offline", requests: "Direct invites", picture: "Only you" },
  private: { title: "Contacts only", search: "Hidden", requests: "Off", picture: "Contacts only" },
  public: { title: "Public profile", search: "Visible", requests: "Ask first", picture: "Visible in search" },
} as const;

export function MessageAudience({ value, disabled, canConnect = true, name, handle, avatar, photo, editor, children, onChange }: {
  value: Mode; disabled: boolean; canConnect?: boolean; name: string; handle: string; avatar?: ReactNode; photo?: string;
  editor?: ReactNode; children?: ReactNode; onChange: (mode: Mode) => void;
}) {
  const online = value !== "local";
  const info = modes[value];
  return <div className="msg-audience">
    <label className="msg-preference">
      <span><b>Use online Messages</b><small>For messages and what you share. The rest of your OS stays private.</small></span>
      <Switch label="Use online Messages" disabled={disabled || !canConnect} checked={online} onChange={(on) => onChange(on ? "private" : "local")} />
    </label>
    <label className="msg-preference">
      <span><b>Show me in search</b><small>{online ? "People can find your name, username and photo even when you’re offline. You decide who can chat." : "Go online to let people find your profile."}</small></span>
      <Switch label="Show me in search" disabled={disabled || !online || !canConnect} checked={value === "public"} onChange={(on) => onChange(on ? "public" : "private")} />
    </label>
    {children}
    <b className="ma-head">What others see</b>
    <div className="ma-preview" data-mode={value}>
      <div className="msg-edit-photo">
        {avatar}
        <span><b>{name}</b>{handle && <small>@{handle}</small>}</span>
        <span className="ma-mode" aria-live="polite">{info.title}</span>
      </div>
      <dl>
        <div><dt>Profile search</dt><dd>{info.search}</dd></div>
        <div><dt>New requests</dt><dd>{info.requests}</dd></div>
        <div><dt>Profile photo</dt><dd>{photo ? info.picture : "Initials"}</dd></div>
      </dl>
      {editor}
    </div>
    <div className="ma-hint"><LockKeyhole size={16} aria-hidden />
      <span>{online ? "Your chats stay private. The relay sees names, contacts and delivery times." + (photo ? " It stores a small copy of your photo." : "")
        : "Local keeps your profile on this OS. Direct invites still work."}</span>
    </div>
  </div>;
}
