// Without this, an error while drawing any screen makes React take down the whole app and leaves the bare page background
// (a blank window opening a document, fine after closing and reopening it). main.tsx has one around
// everything; App.tsx has one around the open tab, so the rest of the OS and the other tabs stay up. (A screen's own piece
// that didn't load never gets here: lib/pieces.tsx. A part of one that uses React's lazy() does.) Reload, not an
// automatic one: a failed import stays failed until the page reloads, and this way an editor's unsaved-work warning gets asked.
import { Component, type ReactNode } from "react";
import { staleBuild } from "../lib/stale-build";
import { reload } from "../lib/reload";
import { Button, Empty } from "./ui";

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) { return { error: error ?? "Unknown error" }; }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    const stale = staleBuild(error);
    return (
      <Empty title={stale ? "The OS was updated" : "This screen hit an error"}>
        <p>{stale
          ? "This window is still on the old version, so it couldn't load this. Reload to get the new one."
          : `${error instanceof Error ? error.message : String(error)}. Reload to try again.`}</p>
        <Button onClick={() => void reload()}>Reload</Button>
      </Empty>
    );
  }
}
