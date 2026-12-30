// Imported class-deck slides are HTML the owner made (brand kit / Content Studio), but they still pass through DOMPurify
// before they're shown: no scripts, no event handlers, no forms or frames, and nothing that fetches from outside this
// app (remote <img> and CSS url() are dropped). The server maps the deck's own art to the bundled copies first.
import DOMPurify from "dompurify";

const SAFE_SRC = /^(\/(brand|bots)\/[\w.-]+|\/os\/api\/content\/assets\/\w+\/file|data:image\/(png|jpe?g|webp|gif);base64,[\w+/=]+)$/;
let hooked = false;
function hook() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("uponSanitizeAttribute", (_node, data) => {
    if (data.attrName === "src" && !SAFE_SRC.test(data.attrValue)) data.keepAttr = false;
    if (data.attrName === "style" && /url\(\s*['"]?(?!data:)/i.test(data.attrValue)) data.attrValue = data.attrValue.replace(/url\(\s*['"]?(?!data:)[^)]*\)/gi, "none");
    if (data.attrName === "href" || data.attrName === "srcset") data.keepAttr = false;
  });
}

const cache = new Map<string, string>();
/** The slide's frame (section style) + inner markup → safe HTML for a 1920×1080 box. */
export function deckSlideHtml(frame: string, inner: string) {
  const key = `${frame}\u0000${inner}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  hook();
  const raw = `<div style="position:relative;width:1920px;height:1080px;overflow:hidden;box-sizing:border-box;${frame.replace(/"/g, "'")}">${inner}</div>`;
  const clean = DOMPurify.sanitize(raw, {
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "link", "meta", "form", "input", "button", "textarea", "select", "video", "audio", "source", "base"],
    FORBID_ATTR: ["srcset", "action", "formaction", "xlink:href"],
    ALLOW_DATA_ATTR: false,
  });
  if (cache.size > 400) cache.clear();
  cache.set(key, clean);
  return clean;
}
