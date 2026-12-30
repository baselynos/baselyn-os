/** One try, and one more a moment later when it fails (a connection that dropped for a second). */
export async function twice<T>(load: () => Promise<T>, wait = 700): Promise<T> {
  try { return await load(); } catch { await new Promise((r) => setTimeout(r, wait)); return load(); }
}
