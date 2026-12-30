// Both screens crop first. Only a small, re-encoded square (never the selected file or its metadata)
// may become directory data. Limit the worst case for 100 contacts on the paired phone line.
export async function thumbnail(input: unknown): Promise<string | undefined> {
  if (typeof input !== "string" || input.length > 26000 || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(input)) return;
  try {
    const { default: sharp } = await import("sharp");
    const bytes = Buffer.from(input.slice(input.indexOf(",") + 1), "base64");
    const image = sharp(bytes, { limitInputPixels: 512 * 512, failOn: "warning" });
    if ((await image.metadata()).format !== "jpeg") return;
    const square = image.rotate().resize(96, 96, { fit: "cover" });
    for (const quality of [80, 60, 40, 25, 12]) {
      const jpeg = await square.clone().jpeg({ quality }).toBuffer();
      if (jpeg.length <= 2304) return "data:image/jpeg;base64," + jpeg.toString("base64");
    }
  } catch {
    // Bad or oversized photo. Nothing in the existing profile has changed.
  }
}
