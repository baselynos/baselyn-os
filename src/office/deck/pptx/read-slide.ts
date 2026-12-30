import type { ReadPart } from "../../../preview/read-text";

/** Keep the presentation order and original slide numbers, including gaps for hidden slides. */
export function slideChoices(slides: readonly { hidden: boolean }[]): number[] {
  return slides.flatMap((slide, i) => slide.hidden ? [] : [i + 1]);
}

function drawn(el: Element, slide: Element, bounds: DOMRect): boolean {
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height || rect.left >= bounds.right || rect.right <= bounds.left || rect.top >= bounds.bottom || rect.bottom <= bounds.top) return false;
  for (let node: Element | null = el; node && node !== slide; node = node.parentElement) {
    const css = getComputedStyle(node);
    if (css.display === "none" || css.visibility !== "visible" || css.opacity === "0") return false;
  }
  return true;
}

function slideText(slide: Element): string {
  const bounds = slide.getBoundingClientRect();
  if (!bounds.width || !bounds.height || !drawn(slide, slide, bounds) || getComputedStyle(slide).visibility !== "visible") return "";
  const paragraphs = [];
  for (const el of slide.querySelectorAll("[data-pptx-read-para], svg text")) {
    const text = el.localName === "text"
      ? (drawn(el, slide, bounds) ? (el.children.length ? [...el.children].map((line) => line.textContent).join(" ") : el.textContent) : "")
      : [...el.children].map((child) => child.localName === "br" ? "\n" : child.hasAttribute("data-bu") || child.hasAttribute("data-zw") || !drawn(child, slide, bounds) ? "" : child.textContent).join("");
    if (text?.trim()) paragraphs.push(text.trim());
  }
  return paragraphs.join("\n");
}

/** The scope is the mounted preview stack or the editor's main canvas, never its thumbnail rail. */
export function* readSlides(root: ParentNode | null, selected: string, signal: AbortSignal): Generator<ReadPart> {
  if (!root || signal.aborted) return;
  for (const slide of root.querySelectorAll("[data-pptx-read-slide]")) {
    if (signal.aborted) return;
    if (selected && slide.getAttribute("data-pptx-read-slide") !== selected) continue;
    const text = slideText(slide);
    if (text) yield { text };
  }
}
