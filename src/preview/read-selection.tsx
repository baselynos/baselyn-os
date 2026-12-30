import { useEffect, useRef, useState, type ReactNode } from "react";
import { ReadAloud, useDocumentReadingOn } from "./read-aloud";

const MAX_CHARS = 1200;
const MAX_NODES = 512;
const BLOCKED = [
  "[hidden], [inert], [aria-hidden='true'], details:not([open])",
  "[data-no-copy], [data-nocopy], .no-copy, .nocopy, [data-read-selection='off']",
  "[data-sensitive], [data-private], [data-redacted]",
  "form, input, textarea, select, option, button, label, [contenteditable], [role='textbox']",
  "pre, code, kbd, samp, iframe, object, embed, svg, canvas, video, audio, script, style, template",
].join(", ");

function readableStyle(el: Element) {
  if (el.matches(BLOCKED)) return null;
  const css = getComputedStyle(el);
  return css.display === "none" || css.visibility !== "visible" || css.contentVisibility === "hidden" ||
    Number(css.opacity) === 0 || css.userSelect === "none" || css.getPropertyValue("-webkit-user-select") === "none" ||
    css.clipPath !== "none" || css.clip !== "auto" ||
    !["", "none"].includes(css.getPropertyValue("-webkit-text-security")) ? null : css;
}

function selectedText(root: HTMLElement | null, enabled: boolean) {
  if (!root?.isConnected || document.hidden || window.top !== window || !enabled) return "";
  const sel = window.getSelection();
  if (!sel || sel.rangeCount !== 1 || sel.isCollapsed || !root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return "";
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return "";
  const common = range.commonAncestorContainer;
  for (let el = common.parentElement; el; el = el.parentElement) if (!readableStyle(el)) return "";

  let remaining = MAX_NODES, length = 0;
  const result: string[] = [];
  const visit = (node: Node): boolean => {
    if (--remaining < 0) return false;
    if (node !== common && !range.intersectsNode(node)) return true;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node as Text;
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : text.length;
      if (end <= start) return true;
      if ((length += end - start) > MAX_CHARS) return false;
      const part = text.substringData(start, end - start);
      if (part.trim()) {
        const span = document.createRange();
        span.setStart(text, start);
        span.setEnd(text, end);
        if (!Array.from(span.getClientRects()).some((r) => r.width > 0 && r.height > 0)) return false;
      }
      result.push(part);
    } else if (node instanceof Element) {
      const css = readableStyle(node);
      if (!css) return false;
      const separate = node.localName === "br" || !css.display.startsWith("inline");
      if (separate) result.push("\n");
      for (let child = node.firstChild; child; child = child.nextSibling) if (!visit(child)) return false;
      if (separate) result.push("\n");
    }
    return true;
  };
  return visit(common) ? result.join("").trim() : "";
}

/** Use only around reviewed, ordinarily visible native prose. Never wrap a panel, editor or a whole workspace. */
export function ReadSelection({ children, section = "section" }: { children: ReactNode; section?: string }) {
  const content = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(false);
  const enabled = useDocumentReadingOn();
  useEffect(() => {
    if (!enabled) return;
    const update = () => setAvailable(!!selectedText(content.current, enabled));
    update();
    document.addEventListener("selectionchange", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [enabled]);
  return (
    <>
      <div ref={content}>{children}</div>
      {enabled && (
        <div
          className="read-selection-actions"
          onMouseDown={(e) => {
            if (e.button === 0 && e.target instanceof Element && e.target.closest("button")) e.preventDefault();
          }}
        >
          <ReadAloud
            label="Read selected text"
            canStart={available}
            noText={`Select visible text within this ${section} before reading.`}
            source={function* (signal) {
              const text = signal.aborted ? "" : selectedText(content.current, enabled);
              if (text) yield { text };
            }}
          />
          {!available && <span className="dra-note">Highlight text in this {section} (up to {MAX_CHARS} characters).</span>}
        </div>
      )}
    </>
  );
}
