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

/** The state of Remote access. A normal user of a multi-user gateway gets `devices` and `link` only. */
export type RemoteAccessStatus = {
  hostName?: string | null;
  /** On a multi-user gateway: where the host name comes from. */
  hostNameFrom?: "saved" | "config" | null;
  uiPort?: number;
  devices: number;
  /** Null: no host name, or no result of the address check yet. */
  reachable: boolean | null;
  link: { state: "open" | "used" | "expired"; expiresAt: string } | null;
};

async function request<T>(path: string, init: RequestInit, failure: string): Promise<T> {
  const response = await apiFetch(`${API_BASE}/remote-access${path}`, init);
  if (!response.ok) throw httpError(response, failure);
  return response.json() as Promise<T>;
}

export const fetchRemoteAccess = () => request<RemoteAccessStatus>("", {}, "Failed to read Remote access");

export const saveHostName = (hostName: string) =>
  request<RemoteAccessStatus>("/host", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hostName }),
  }, "Failed to save the host name");

export const removeHostName = () =>
  request<RemoteAccessStatus>("/host", { method: "DELETE" }, "Failed to remove the host name");

export const createSignInLink = () =>
  request<{ url: string; expiresAt: string }>("/link", { method: "POST" }, "Failed to make a link");

export const signOutAllDevices = () =>
  request<{ devices: number }>("/sign-out-all", { method: "POST" }, "Failed to sign out the devices");
