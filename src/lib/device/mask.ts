import type { Runtime } from './engine.ts';

// U²-Netp expects sRGB, ImageNet normalization, longest edge 320, zero padding.
// The full resolution pixels and their existing alpha stay on the device.
const side = 320;
export function maskInput(data: Uint8Array, w: number, h: number) {
  if (w < 1 || h < 1 || data.length !== w * h * 4) throw new Error('Invalid picture.');
  const scale = side / Math.max(w, h);
  const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
  const x0 = (side - width) >> 1, y0 = (side - height) >> 1;
  const rgb = new Float32Array(side * side * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const src = (Math.floor((y + 0.5) * h / height) * w + Math.floor((x + 0.5) * w / width)) * 4;
    const i = (y0 + y) * side + x0 + x;
    rgb[i] = (data[src] / 255 - 0.485) / 0.229;
    rgb[i + side * side] = (data[src + 1] / 255 - 0.456) / 0.224;
    rgb[i + 2 * side * side] = (data[src + 2] / 255 - 0.406) / 0.225;
  }
  return { rgb, x0, y0, width, height };
}

export function applyMask(data: Uint8Array, w: number, h: number, box: ReturnType<typeof maskInput>, mask: Float32Array) {
  let min = 1, max = 0;
  for (let y = 0; y < box.height; y++) for (let x = 0; x < box.width; x++) {
    const m = mask[(box.y0 + y) * side + box.x0 + x];
    min = Math.min(min, m); max = Math.max(max, m);
  }
  if (!(max - min > 0.1)) throw new Error('No clear subject. Try another photo.');
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, (y + 0.5) * box.height / h - 0.5);
    const row = (Math.floor(fy) + box.y0) * side + box.x0;
    const dy = fy - Math.floor(fy);
    const down = Math.floor(fy) + 1 < box.height ? side : 0;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, (x + 0.5) * box.width / w - 0.5);
      const i = row + Math.floor(fx), dx = fx - Math.floor(fx);
      const right = Math.floor(fx) + 1 < box.width ? 1 : 0;
      const alpha = (mask[i] * (1 - dx) + mask[i + right] * dx) * (1 - dy)
        + (mask[i + down] * (1 - dx) + mask[i + down + right] * dx) * dy;
      const a = (y * w + x) * 4 + 3;
      const weight = Math.min(1, Math.max(0, (alpha - min) / (max - min)));
      // Discard weak background haze and the color underneath it. A PNG
      // decoder can expose the RGB of fully transparent pixels.
      data[a] = weight < 0.04 ? 0 : Math.round(data[a] * weight);
      if (!data[a]) data[a - 3] = data[a - 2] = data[a - 1] = 0;
    }
  }
}

export async function cutout(ort: Runtime, model: string | Uint8Array, data: Uint8Array, w: number, h: number) {
  const box = maskInput(data, w, h);
  const options = { intraOpNumThreads: 2 };
  const session = typeof model === 'string' ? await ort.InferenceSession.create(model, options)
    : await ort.InferenceSession.create(model, options);
  try {
    const result = await session.run({ 'input.1': new ort.Tensor('float32', box.rgb, [1, 3, side, side]) });
    applyMask(data, w, h, box, result['1959'].data as Float32Array);
    return data;
  } finally { await session.release(); }
}
