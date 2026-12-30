// The small maker's mark beside a model's name. Only mounted in CrewRuntimePick (the model chip and model picker rows),
// never in chat messages, chat lists, or agent avatars.
import { Sparkles } from "lucide-react";
import { drawnSize, frameOf, makerOf, markOf } from "../lib/maker-marks";

export function MakerMark({ provider, model, size, room }: {
  provider: string; model: string; size: number; room: number;
}) {
  const shape = markOf(makerOf(provider, model));
  const drawn = shape ? drawnSize(shape, size, room) : null;
  return (
    <span className={shape && drawn ? "maker-mark maker-mark-official" : "maker-mark maker-mark-neutral"}
      style={{ width: size, height: size }} aria-hidden="true">
      {shape && drawn ? (
        <svg width={drawn} height={drawn} viewBox={frameOf(shape)} fill="currentColor">
          <path d={shape.d} />
        </svg>
      ) : (
        <Sparkles size={size} strokeWidth={1.75} />
      )}
    </span>
  );
}
