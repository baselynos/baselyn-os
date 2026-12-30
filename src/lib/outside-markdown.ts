import { marked, Renderer } from "marked";
import { webHref } from "./channels.ts";

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;"));

/** Build no image or raw HTML nodes, even before sanitization. Image references and inline images both reach image(). */
export function outsideMarkdown(source: string): string {
  const renderer = new Renderer();
  renderer.image = ({ href, text }) => {
    const url = webHref(href), label = escape(text || href);
    return url ? `<a href="${escape(url)}">${label}</a>` : label;
  };
  renderer.html = ({ text }) => escape(text);
  return marked.parse(source, { async: false, gfm: true, renderer });
}

/** Project workspaces and files from the shared inbox use the same renderer in preview and edit mode. */
export const outsideFileMarkdown = (path: string, workspace?: string | number) =>
  typeof workspace === "string" && workspace.startsWith("p:") || /(?:^|\/)Shared\/Inbox\//i.test(path);
