import { API_BASE, apiFetch, httpError } from "./core";

/** Uses a one-time link. The caller reads the status: 204, or 410 with `link_used` or `link_expired`. */
export function postSignIn(secret: string): Promise<Response> {
  return apiFetch(`${API_BASE}/remote-access/sign-in`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret }),
  });
}

/** Ends the session of this device only. */
export async function signOutDevice(): Promise<void> {
  const response = await apiFetch(`${API_BASE}/remote-access/sign-out`, { method: "POST" });
  if (!response.ok) throw httpError(response, "Failed to sign out this device");
}
