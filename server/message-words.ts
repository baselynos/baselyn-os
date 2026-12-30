// A deliberately small, local whole-word filter. A hit never creates a report.
const words = new Set([
  "fuck", "fucking", "motherfucker", "cunt", "porn", "porno", "sex", "sexting", "blowjob",
  "nigger", "nigga", "faggot", "kike", "chink", "spic",
]);
export function offensive(text: string) {
  return text.normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "").toLowerCase()
    .split(/[^\p{L}\p{N}]+/u).some(word => words.has(word));
}
export const reasons = ["spam", "harassment", "sexual", "violence", "child-safety", "impersonation", "other"];

// Whoever runs the mailbox says who answers for it: one plain address, safe in a mailto link. "" when it says none.
export function contactAddress(value: unknown) {
  return typeof value === "string" && value.length <= 254 && /^[a-z0-9_.+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value) ? value : "";
}
