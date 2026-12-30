// Pick reference images from recent Library images, or upload new ones from this computer (Studio → Generate, Motion).
import { Upload, X } from "lucide-react";
import { thumbUrl } from "../lib/api";
import { Button, IconButton } from "./ui";
import { useAssets } from "../lib/assets";

export const MAX_REFS = 4;

export function RefPicker({ refs, onToggle, onUpload, onClose }: { refs: string[]; onToggle: (p: string) => void; onUpload: () => void; onClose: () => void }) {
  const images = useAssets("", { recursive: true, type: "image", limit: 48 });
  return (
    <div className="ref-picker">
      <div className="ref-picker-head">
        <span className="label">Add a reference · {refs.length}/{MAX_REFS}</span>
        <span className="grow" />
        <Button icon={<Upload size={13} />} onClick={onUpload}>Upload from this computer</Button>
        <IconButton label="Close the reference picker" title="Close" icon={<X size={13} />} onClick={onClose} />
      </div>
      {images.length ? (
        <div className="ref-picker-grid">
          {images.map((a) => (
            <button key={a.path} className={`ref-pick ${refs.includes(a.path) ? "on" : ""}`} title={a.name} aria-label={a.name} aria-pressed={refs.includes(a.path)} onClick={() => onToggle(a.path)}>
              <img src={thumbUrl(a.path, 160)} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      ) : (
        <div className="dim" style={{ padding: "12px 2px" }}>No images in the library yet. Upload one instead.</div>
      )}
      <div className="dim" style={{ fontSize: 12, paddingTop: 8 }}>
        You can also paste an image into the prompt (⌘V) or drag any tile from the grid onto it.
      </div>
    </div>
  );
}
