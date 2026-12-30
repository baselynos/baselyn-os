// What a demo sample route may answer besides data (lib/demo-api.ts and an add-on's samples, addons/client.ts `demo`):
// "no such sample" (a 404 like the server's), and sample art for a file route.
import { artSvg } from "./demo-art.ts";

export const NOT_FOUND = Symbol("not found");
export const or404 = <T,>(v: T | null | undefined) => v ?? NOT_FOUND;
export const svg = (seed: string) => ({ __svg: artSvg(seed) });
