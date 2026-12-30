// A PDF drawn to fit its box. An <iframe> leaves it to the browser's own viewer, and on an iPad that
// viewer won't fit the page to the frame, so an invoice's right edge is simply cut off. The pdf.js part loads on first use.
import { Suspense, lazy } from "react";
import { PdfReadAloud } from "../preview/read-pdf-button";

const Pages = lazy(() => import("./pdf-pages"));

export function PdfView({ src, title }: { src: string; title: string }) {
  return <><PdfReadAloud src={src} /><Suspense fallback={<div className="pdf-view" aria-label={title} />}><Pages src={src} title={title} /></Suspense></>;
}
