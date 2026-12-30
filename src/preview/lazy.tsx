// The preview component, loaded the first time a file is previewed (it and its viewers stay out of the main bundle).
import { lazy, Suspense } from "react";
import type { FilePreviewProps } from "./index";

const Real = lazy(() => import("./index").then((m) => ({ default: m.FilePreview })));
export function FilePreview(p: FilePreviewProps) {
  return <Suspense fallback={<div className="of-loading">Opening…</div>}><Real {...p} /></Suspense>;
}
