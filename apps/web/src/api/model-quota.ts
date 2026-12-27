import { createSignal } from "solid-js";
import { API_BASE, apiFetch as fetch } from "./core";

export type QuotaWindow = { usedPercent: number; resetAt: number; status?: "allowed" | "rejected" | "limited" | "unknown" };
export type QuotaLogin = {
  provider: string;
  accountRef: string;
  plan?: string;
  source: string | null;
  updatedAt: number | null;
  stale: boolean;
  error: string | null;
  fiveHour: QuotaWindow | null;
  weekly: QuotaWindow | null;
  monthly: QuotaWindow | null;
  weeklyPace: number | null;
  fiveHourState: "ok" | "exhausted" | "absent" | "unknown";
};
export type QuotaDisplay = "used" | "left";
/** `display` is absent from gateways older than the used/left setting; treat that as "used". */
export type ModelQuota = { generatedAt: number; pollingEnabled: boolean; display?: QuotaDisplay; logins: QuotaLogin[] };
export type ModelQuotaSettings = { pollingEnabled: boolean; display: QuotaDisplay };

/** A ring login: the gateway numbers the logins of a provider and sends no account ref or source. */
export type QuotaRingLogin = Omit<QuotaLogin, "accountRef" | "source"> & { id: string };
export type QuotaRingReading = Omit<ModelQuota, "logins"> & { logins: QuotaRingLogin[] };

/** The caller may not read host quota; callers should drop any earlier reading. */
export class QuotaForbiddenError extends Error { }

async function readQuota<T extends { logins: unknown }>(path: string, forbidden: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { signal });
  if (res.status === 401 || res.status === 403) throw new QuotaForbiddenError(forbidden);
  if (!res.ok) throw new Error("Unable to load quota.");
  const body = (await res.json()) as T;
  if (!Array.isArray(body?.logins)) throw new Error("Unreadable quota response.");
  return body;
}

export const fetchModelQuota = (signal?: AbortSignal) =>
  readQuota<ModelQuota>("/admin/model-quota", "Only the superadmin can view model quota.", signal);

/** The usage the nav-rail rings draw, for whoever may use the server's CLIs. */
export const fetchQuotaRings = (signal?: AbortSignal) =>
  readQuota<QuotaRingReading>("/model-quota/rings", "You can't view usage rings.", signal);

const [savedSetting, setSavedSetting] = createSignal<{ version: number } & Partial<ModelQuotaSettings>>({ version: 0 });
/**
 * The last saved quota setting. It changes after every save so the nav-rail rings refetch at
 * once, and carries the saved value so a disable hides the rings even if that refetch fails.
 */
export const modelQuotaSavedSetting = savedSetting;

export async function saveModelQuotaSettings(change: { enabled?: boolean; display?: QuotaDisplay }): Promise<ModelQuotaSettings> {
  const res = await fetch(`${API_BASE}/admin/model-quota`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  });
  if (!res.ok) throw new Error("Could not save the quota setting.");
  const body = (await res.json()) as { pollingEnabled: boolean; display?: QuotaDisplay };
  const saved: ModelQuotaSettings = { pollingEnabled: body.pollingEnabled, display: body.display === "left" ? "left" : "used" };
  setSavedSetting((previous) => ({ version: previous.version + 1, ...saved }));
  return saved;
}

export async function setModelQuotaEnabled(enabled: boolean): Promise<boolean> {
  return (await saveModelQuotaSettings({ enabled })).pollingEnabled;
}
