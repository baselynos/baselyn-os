// Only bounded, nonsecret categories leave the adapter. Never expose upstream bodies,
// request headers, credential values or raw error.message through connection diagnostics.
export type ChatConnectionCode = "credential_unavailable" | "auth_rejected" | "unreachable" | "timeout" | "route_unavailable" | "busy" | "upstream_error";
export function chatConnectionFailure(error: unknown): { code: ChatConnectionCode; error: string; httpStatus?: number } {
  const e = error && typeof error === "object" ? error as { status?: unknown; name?: unknown; cause?: { code?: unknown }; code?: unknown } : {};
  const status = typeof e.status === "number" && Number.isInteger(e.status) && e.status >= 100 && e.status <= 599 ? e.status : undefined;
  const reason = String(e.cause?.code ?? e.code ?? "");
  if (status === 401 || status === 403) return { code: "auth_rejected", error: "Hermes rejected this app's saved connection. The existing sign-in needs attention; never paste keys into chat.", httpStatus: status };
  if (e.name === "TimeoutError" || e.name === "AbortError" || status === 408 || status === 504) return { code: "timeout", error: "The chat connection timed out. Check again in a moment.", ...(status ? { httpStatus: status } : {}) };
  if (status === 404) return { code: "route_unavailable", error: "The configured Hermes API did not recognize the connection-check route.", httpStatus: status };
  if (status === 429) return { code: "busy", error: "Hermes is limiting requests. Wait briefly, then check again.", httpStatus: status };
  if (["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "ECONNRESET"].includes(reason)) return { code: "unreachable", error: "This app could not reach the configured Hermes API." };
  return { code: "upstream_error", error: "The chat connection check failed. Check again; no successful connection has been confirmed.", ...(status ? { httpStatus: status } : {}) };
}
