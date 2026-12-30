import { useState, type RefObject } from "react";
import { ReadAloud, useDocumentReadingOn } from "../../../preview/read-aloud";
import { type ReadSource } from "../../../preview/read-text";
import { readSlides, slideChoices } from "./read-slide";

export function SlideReadAloud({ root, slides }: { root: RefObject<HTMLDivElement | null>; slides?: readonly { hidden: boolean }[] }) {
  const [selected, setSelected] = useState("");
  const enabled = useDocumentReadingOn();
  if (!enabled) return null;
  const choices = slides && slideChoices(slides);
  if (choices?.length === 0) return null;
  const source: ReadSource = (signal) => readSlides(root.current, selected, signal);
  return (
    <div className="dra-row pptx-read-row">
      {choices ? (
        <label className="pptx-read-scope">
          <span>Read scope</span>
          <select className="select" value={selected} onChange={(e) => setSelected(e.target.value)}>
            <option value="">Visible slides</option>
            {choices.map((number) => <option key={number} value={number}>Slide {number}</option>)}
          </select>
        </label>
      ) : (
        <span className="pptx-read-scope">Current slide</span>
      )}
      <ReadAloud key={selected} source={source} noText={choices && !selected ? "No readable text was found on the visible slides." : "This slide has no readable text."} />
    </div>
  );
}
