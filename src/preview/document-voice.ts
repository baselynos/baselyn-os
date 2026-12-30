// Reuse the authenticated, in-memory Core Voice Mode endpoint (/os/api/speech).
const ENDPOINT = "/os/api/speech";
const VOICE_ID = /^[a-z0-9]{2,6}_[a-z0-9-]{2,40}$/;
const ERROR = "The voice service is unavailable right now.";

export async function getDocumentVoice(signal: AbortSignal): Promise<{ voice: string; speed?: number }> {
  const response = await fetch(ENDPOINT, { credentials: "same-origin", cache: "no-store", redirect: "error", signal });
  if (!response.ok) throw new Error(ERROR);
  const data = await response.json();
  if (data?.on !== true || data?.ok !== true) throw new Error(ERROR);
  const picked = typeof data.pick?.voice === "string" && VOICE_ID.test(data.pick.voice) ? data.pick.voice : null;
  const fallback = typeof data.voice === "string" && VOICE_ID.test(data.voice) ? data.voice
    : typeof data.defaultVoice === "string" && VOICE_ID.test(data.defaultVoice) ? data.defaultVoice : null;
  const voice = picked ?? fallback;
  if (!voice) throw new Error(ERROR);
  const speed = typeof data.pick?.speed === "number" && Number.isFinite(data.pick.speed) ? data.pick.speed : undefined;
  return { voice, speed };
}

export async function documentAudio(text: string, pick: { voice: string; speed?: number }, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice: pick.voice, ...(pick.speed !== undefined ? { speed: pick.speed } : {}) }),
  });
  if (!response.ok || response.headers.get("content-type")?.split(";")[0].trim() !== "audio/mpeg") {
    void response.body?.cancel().catch(() => {});
    throw new Error(ERROR);
  }
  const blob = await response.blob();
  if (blob.size < 64 || blob.size > 4 * 1024 * 1024) throw new Error("The voice service returned invalid audio.");
  return blob;
}
