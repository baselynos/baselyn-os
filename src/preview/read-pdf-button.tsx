import { ReadAloud, useDocumentReadingOn } from "./read-aloud";

export function PdfReadAloud({ src }: { src: string }) {
  if (!useDocumentReadingOn()) return null;
  return (
    <div className="dra-row">
      <ReadAloud
        key={src}
        source={async function* (signal) {
          const { readPdfUrl } = await import("./read-pdf");
          if (!signal.aborted) yield* readPdfUrl(src, signal);
        }}
      />
    </div>
  );
}
