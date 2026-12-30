import { createEffect, createSignal } from "solid-js";
import { capabilities } from "../lib/capabilities";
import { API_BASE, apiFetch } from "./core";

type DurableMode = { enabled: boolean; updatedAt?: string; unsynced?: string[]; threadsAsTabs: boolean };
const account = () => capabilities.multiUser ? capabilities.user?.id : "local";
const [mode, setMode] = createSignal<{ owner: string; data: DurableMode }>();
const [settledOwner, setSettledOwner] = createSignal<string>();
const [durableModeVersion, setDurableModeVersion] = createSignal(0);
let pendingRead: { owner: string; request: Promise<DurableMode> } | undefined;
let pendingSave: Promise<void> | undefined;

async function requestDurableMode(change?: { enabled: boolean } | { threadsAsTabs: boolean }): Promise<DurableMode> {
  const response = await apiFetch(`${API_BASE}/me/durable-mode`, {
    signal: AbortSignal.timeout(15_000),
    ...(change && {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    }),
  });
  if (!response.ok) throw new Error("Durable mode request failed");
  const data: DurableMode = await response.json();
  // A gateway without the setting keeps the tabs.
  return { enabled: data?.enabled === true, updatedAt: data?.updatedAt, unsynced: data?.unsynced, threadsAsTabs: data?.threadsAsTabs !== false };
}

export function getDurableMode(): Promise<DurableMode> {
  const owner = account();
  if (!owner) return requestDurableMode();
  const cached = mode();
  if (cached?.owner === owner) return Promise.resolve(cached.data);
  if (pendingRead?.owner === owner) return pendingRead.request;
  const version = durableModeVersion();
  const request = requestDurableMode().then((data) => {
    if (owner === account() && version === durableModeVersion()) setMode({ owner, data });
    return data;
  }).finally(() => {
    if (pendingRead?.request === request) pendingRead = undefined;
    if (owner === account()) setSettledOwner(owner);
  });
  pendingRead = { owner, request };
  return request;
}

export function useDurableMode() {
  createEffect(() => {
    if (account()) void getDurableMode().catch(() => undefined);
  });
  return () => {
    const result = mode();
    return result?.owner === account() && result?.data.enabled === true;
  };
}

export function saveDurableMode(enabled: boolean) {
  const owner = account();
  const request = requestDurableMode({ enabled }).then((data) => {
    if (owner && owner === account()) {
      setMode({ owner, data });
      setSettledOwner(owner);
      setDurableModeVersion((version) => version + 1);
    }
    return data;
  });
  const settled = request.then(() => {}, () => {});
  pendingSave = settled;
  void settled.then(() => {
    if (pendingSave === settled) pendingSave = undefined;
  });
  return request;
}

/** Each open thread is its own item of the sidebar: Natural conversations is on and "Show threads as tabs" is off. */
export function threadsAsItems(): boolean {
  const result = mode();
  return result?.owner === account() && result?.data.enabled === true && !result.data.threadsAsTabs;
}

/** Saves "Show threads as tabs". The sidebar and the pages follow at once. */
export async function saveThreadsAsTabs(threadsAsTabs: boolean): Promise<DurableMode> {
  const owner = account();
  const saved = await requestDurableMode({ threadsAsTabs });
  const known = mode();
  if (owner && owner === account() && known?.owner === owner) {
    setMode({ owner, data: { ...known.data, threadsAsTabs: saved.threadsAsTabs } });
  }
  return saved;
}

export function pendingDurableModeSave() {
  return pendingSave;
}

export function durableModeSettled(): boolean {
  const owner = account();
  return Boolean(owner && (mode()?.owner === owner || settledOwner() === owner));
}

/** The first read of the setting is on its way. It always ends, well or badly. */
export const durableModePending = () => Boolean(account()) && !durableModeSettled();

export { durableModeVersion };
