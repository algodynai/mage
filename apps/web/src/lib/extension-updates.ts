import type { ReleaseCatalogAgentRef, ReleaseCatalogErrorCode, ReleaseCatalogRow, ReleaseCatalogView } from "@mage/shared";
import { batch, createSignal } from "solid-js";
import {
  ReleaseCatalogError,
  changeReleaseCatalog,
  fetchReleaseCatalog,
  lostCatalogResponse,
  releaseCatalogChanged,
} from "../api/release-catalog";
import { gatewayKey, type GatewayName } from "../api/gateway";

export type ExtensionUpdateStatus = "available" | "queued" | "updating" | "waiting" | "updated" | "failed" | "unknown";

export interface ExtensionUpdateRow {
  id: string;
  name: string;
  version: string;
  installedVersion?: string;
  sha256: string;
  iconDataUri?: string;
  status: ExtensionUpdateStatus;
  inUseBy?: ReleaseCatalogAgentRef[];
  failureCode?: ReleaseCatalogErrorCode;
  failureMessage?: string;
  hiddenByDismiss?: boolean;
}

export interface DesktopExtensionUpdatesBridge {
  getDismissed(): Promise<Record<string, string> | undefined>;
  setDismissed(dismissed: Record<string, string>): Promise<Record<string, string> | undefined>;
}

declare global {
  interface Window {
    mageDesktopExtensionUpdates?: DesktopExtensionUpdatesBridge;
  }
}

export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
export const WAIT_POLL_INTERVAL_MS = 3_000;
export const BUSY_RETRY_MS = 1_000;
export const MAX_BUSY_RETRIES = 30;
export const AUTO_CLOSE_DELAY_MS = 4_000;

type GatewayState = {
  gateway: GatewayName;
  rows: Record<string, ExtensionUpdateRow>;
  rowOrder: string[];
  queue: Array<{ id: string; now: boolean; busyRetries?: number }>;
  running: string | null;
  waitTimer?: ReturnType<typeof setInterval>;
  retryTimer?: ReturnType<typeof setTimeout>;
};

const states = new Map<string, GatewayState>();
const [revision, setRevision] = createSignal(0);
const [dismissed, setDismissed] = createSignal<Record<string, string>>({});
let dismissedLoaded = false;
let dismissedLoadPromise: Promise<void> | undefined;
let ownEventDepth = 0;

function bump() {
  setRevision((value) => value + 1);
}

function getOrCreateState(gateway: GatewayName): GatewayState {
  const key = gatewayKey(gateway);
  let state = states.get(key);
  if (!state) {
    state = { gateway, rows: {}, rowOrder: [], queue: [], running: null };
    states.set(key, state);
  }
  return state;
}

function sanitizeDismissed(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  for (const [id, sha] of Object.entries(value)) {
    if (typeof id === "string" && id.length > 0 && typeof sha === "string" && sha.length > 0) {
      result[id] = sha;
    }
  }
  return result;
}

export function loadDismissedExtensionUpdates(): Promise<void> {
  if (dismissedLoaded) return Promise.resolve();
  if (dismissedLoadPromise) return dismissedLoadPromise;
  const bridge = window.mageDesktopExtensionUpdates;
  if (!bridge) {
    dismissedLoaded = true;
    return Promise.resolve();
  }
  dismissedLoadPromise = bridge
    .getDismissed()
    .then((data) => {
      if (data !== undefined) setDismissed(sanitizeDismissed(data));
    })
    .catch(() => undefined)
    .finally(() => {
      dismissedLoaded = true;
      dismissedLoadPromise = undefined;
      bump();
    });
  return dismissedLoadPromise;
}

function persistDismissed(next: Record<string, string>): void {
  setDismissed(next);
  const bridge = window.mageDesktopExtensionUpdates;
  if (bridge) void bridge.setDismissed(next).catch(() => undefined);
}

export function formatWaitingMessage(inUseBy: ReleaseCatalogAgentRef[] | undefined): string {
  const count = inUseBy?.length ?? 0;
  if (count === 1) return `Updates when ${inUseBy![0]!.name} finishes.`;
  if (count > 1) return `Updates when ${count} agents finish.`;
  return "Updates when running work finishes.";
}

export function formatFailureMessage(row: Pick<ExtensionUpdateRow, "name" | "version" | "installedVersion" | "failureCode">): string {
  const prev = row.installedVersion;
  switch (row.failureCode) {
    case "download":
      return prev ? `Couldn't download it. ${prev} still works.` : "Couldn't download it.";
    case "start":
      return prev ? `${row.version} didn't start. You're back on ${prev}.` : `${row.version} didn't start.`;
    case "off":
      return `${row.name} is off. The update failed.`;
    default:
      return prev ? `The update failed. ${prev} still works.` : "The update failed.";
  }
}

export function extensionUpdateRows(gateway: GatewayName, options?: { includeHidden?: boolean }): ExtensionUpdateRow[] {
  void revision();
  const state = states.get(gatewayKey(gateway));
  if (!state) return [];
  const rows: ExtensionUpdateRow[] = [];
  for (const id of state.rowOrder) {
    const row = state.rows[id];
    if (!row) continue;
    if (!options?.includeHidden && row.hiddenByDismiss) continue;
    rows.push(row);
  }
  return rows;
}

export function extensionUpdateRow(gateway: GatewayName, id: string): ExtensionUpdateRow | undefined {
  void revision();
  return states.get(gatewayKey(gateway))?.rows[id];
}

export function hasRunningExtensionUpdate(gateway: GatewayName): boolean {
  void revision();
  return Boolean(states.get(gatewayKey(gateway))?.running);
}

function rowFromCatalog(entry: ReleaseCatalogRow, existing?: ExtensionUpdateRow): ExtensionUpdateRow {
  return {
    id: entry.id,
    name: entry.name ?? existing?.name ?? entry.id,
    version: entry.version ?? existing?.version ?? "",
    installedVersion: entry.installedVersion ?? existing?.installedVersion,
    sha256: entry.sha256 ?? existing?.sha256 ?? "",
    iconDataUri: entry.iconDataUri ?? existing?.iconDataUri,
    status: existing?.status ?? "available",
    inUseBy: entry.inUseBy,
    failureCode: existing?.failureCode,
    failureMessage: existing?.failureMessage,
    hiddenByDismiss: existing?.hiddenByDismiss,
  };
}

function ensureOrder(state: GatewayState, id: string): void {
  if (!state.rowOrder.includes(id)) state.rowOrder.push(id);
}

function emitLocalCatalogChanged(gateway: GatewayName): void {
  ownEventDepth++;
  try {
    window.dispatchEvent(new CustomEvent(releaseCatalogChanged, { detail: gateway }));
  } finally {
    ownEventDepth--;
  }
}

export function isOwnCatalogChangeEvent(): boolean {
  return ownEventDepth > 0;
}

function stopWaitPollingIfIdle(state: GatewayState): void {
  const hasWaiting = Object.values(state.rows).some((row) => row.status === "waiting");
  if (!hasWaiting && state.waitTimer) {
    clearInterval(state.waitTimer);
    state.waitTimer = undefined;
  }
}

function ensureWaitPolling(state: GatewayState): void {
  if (state.waitTimer) return;
  state.waitTimer = setInterval(() => {
    void checkExtensionUpdates(state.gateway).catch(() => undefined);
  }, WAIT_POLL_INTERVAL_MS);
}

function sameInUseBy(a?: ReleaseCatalogAgentRef[], b?: ReleaseCatalogAgentRef[]): boolean {
  const al = a ?? [];
  const bl = b ?? [];
  if (al.length !== bl.length) return false;
  for (let i = 0; i < al.length; i++) {
    if (al[i]!.id !== bl[i]!.id || al[i]!.name !== bl[i]!.name) return false;
  }
  return true;
}

function sameRowData(a: ExtensionUpdateRow, b: ExtensionUpdateRow): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.version === b.version &&
    a.installedVersion === b.installedVersion &&
    a.sha256 === b.sha256 &&
    a.iconDataUri === b.iconDataUri &&
    a.status === b.status &&
    sameInUseBy(a.inUseBy, b.inUseBy)
  );
}

function reconcileCatalog(gateway: GatewayName, view: ReleaseCatalogView): void {
  const state = getOrCreateState(gateway);
  const local = gateway === undefined;
  const dismissedMap = local ? dismissed() : {};
  const byId = new Map(view.entries.map((entry) => [entry.id, entry]));
  const resumeIds: string[] = [];
  let changed = false;

  for (const [id, existing] of Object.entries({ ...state.rows })) {
    const entry = byId.get(id);
    if (existing.status === "failed" || existing.status === "unknown") {
      // Failed and unknown-outcome rows stay until a retry, status check, or dismiss.
      if (entry?.iconDataUri && !existing.iconDataUri) {
        state.rows[id] = { ...existing, iconDataUri: entry.iconDataUri };
        changed = true;
      }
      continue;
    }
    if (existing.status === "updated") {
      if (
        entry?.state === "update" &&
        entry.version &&
        entry.sha256 &&
        entry.sha256 !== existing.sha256 &&
        !(local && dismissedMap[id] === entry.sha256)
      ) {
        state.rows[id] = { ...rowFromCatalog(entry), status: "available" };
        changed = true;
        continue;
      }
      if (entry?.iconDataUri && !existing.iconDataUri) {
        state.rows[id] = { ...existing, iconDataUri: entry.iconDataUri };
        changed = true;
      }
      continue;
    }
    if (existing.status === "queued" || existing.status === "updating") {
      if (entry?.iconDataUri && !existing.iconDataUri) {
        state.rows[id] = { ...existing, iconDataUri: entry.iconDataUri };
        changed = true;
      }
      continue;
    }
    if (existing.status === "waiting") {
      if (!entry || entry.state !== "update") {
        delete state.rows[id];
        state.rowOrder = state.rowOrder.filter((key) => key !== id);
        changed = true;
        continue;
      }
      const nextUsers = entry.inUseBy ?? [];
      if (nextUsers.length === 0) {
        resumeIds.push(id);
      } else {
        const nextRow: ExtensionUpdateRow = { ...rowFromCatalog(entry, existing), status: "waiting", inUseBy: nextUsers };
        if (!sameRowData(existing, nextRow)) {
          state.rows[id] = nextRow;
          changed = true;
        }
      }
      continue;
    }
    // available: remove if no longer an update, or if dismissed for this sha256.
    if (!entry || entry.state !== "update" || (local && entry.sha256 && dismissedMap[id] === entry.sha256)) {
      delete state.rows[id];
      state.rowOrder = state.rowOrder.filter((key) => key !== id);
      changed = true;
      continue;
    }
    const nextRow: ExtensionUpdateRow = { ...rowFromCatalog(entry, existing), status: "available" };
    if (!sameRowData(existing, nextRow)) {
      state.rows[id] = nextRow;
      changed = true;
    }
  }

  for (const entry of view.entries) {
    if (entry.state !== "update" || !entry.version || !entry.sha256) continue;
    if (state.rows[entry.id]) continue;
    if (local && dismissedMap[entry.id] === entry.sha256) continue;
    state.rows[entry.id] = { ...rowFromCatalog(entry), status: "available" };
    ensureOrder(state, entry.id);
    changed = true;
  }

  stopWaitPollingIfIdle(state);
  if (changed) bump();
  for (const id of resumeIds) {
    enqueueExtensionUpdate(gateway, id, { now: false });
  }
}

export async function checkExtensionUpdates(gateway: GatewayName, refresh = false): Promise<ReleaseCatalogView | undefined> {
  if (gateway === undefined) await loadDismissedExtensionUpdates();
  const view = await fetchReleaseCatalog(gateway, refresh);
  if (view) reconcileCatalog(gateway, view);
  return view;
}

function unDismiss(id: string): void {
  const current = dismissed();
  if (!(id in current)) return;
  const next = { ...current };
  delete next[id];
  persistDismissed(next);
}

function finishUpdatedRow(
  state: GatewayState,
  id: string,
  patch: Partial<Pick<ExtensionUpdateRow, "installedVersion" | "iconDataUri" | "inUseBy">>,
): void {
  const current = state.rows[id];
  if (!current) return;
  if (current.hiddenByDismiss) {
    delete state.rows[id];
    state.rowOrder = state.rowOrder.filter((key) => key !== id);
    return;
  }
  state.rows[id] = {
    ...current,
    installedVersion: patch.installedVersion ?? current.version,
    iconDataUri: patch.iconDataUri ?? current.iconDataUri,
    ...(patch.inUseBy !== undefined ? { inUseBy: patch.inUseBy } : {}),
    status: "updated",
    failureCode: undefined,
    failureMessage: undefined,
  };
}

function drainQueue(state: GatewayState): void {
  if (state.running || state.queue.length === 0) return;
  const nextItem = state.queue.shift()!;
  const row = state.rows[nextItem.id];
  if (!row) {
    drainQueue(state);
    return;
  }

  state.running = nextItem.id;
  state.rows[nextItem.id] = {
    ...row,
    status: "updating",
    failureCode: undefined,
    failureMessage: undefined,
  };
  bump();

  const targetSha = row.sha256;
  const gateway = state.gateway;

  void (async () => {
    try {
      const updated = await changeReleaseCatalog(gateway, nextItem.id, false, { now: nextItem.now });
      finishUpdatedRow(state, nextItem.id, {
        installedVersion: updated?.installedVersion,
        iconDataUri: updated?.iconDataUri,
        inUseBy: updated?.inUseBy,
      });
      state.running = null;
      emitLocalCatalogChanged(gateway);
      bump();
      drainQueue(state);
    } catch (error) {
      const current = state.rows[nextItem.id];
      state.running = null;

      if (error instanceof ReleaseCatalogError && error.code === "busy") {
        const retries = (nextItem.busyRetries ?? 0) + 1;
        if (retries <= MAX_BUSY_RETRIES && current) {
          state.rows[nextItem.id] = { ...current, status: "queued" };
          state.queue.unshift({ ...nextItem, busyRetries: retries });
          bump();
          if (!state.retryTimer) {
            state.retryTimer = setTimeout(() => {
              state.retryTimer = undefined;
              drainQueue(state);
            }, BUSY_RETRY_MS);
          }
          return;
        }
        if (current) {
          const failure: ExtensionUpdateRow = { ...current, status: "failed", failureCode: undefined, hiddenByDismiss: false };
          failure.failureMessage = formatFailureMessage(failure);
          state.rows[nextItem.id] = failure;
          if (gateway === undefined) unDismiss(nextItem.id);
        }
        bump();
        drainQueue(state);
        return;
      }

      if (error instanceof ReleaseCatalogError && error.code === "in_use") {
        if (current) {
          state.rows[nextItem.id] = {
            ...current,
            status: "waiting",
            inUseBy: error.inUseBy ?? current.inUseBy,
          };
          ensureWaitPolling(state);
        }
        bump();
        drainQueue(state);
        return;
      }

      if (lostCatalogResponse(error)) {
        try {
          const fresh = await fetchReleaseCatalog(gateway);
          const match = fresh?.entries.find((entry) => entry.id === nextItem.id);
          if (match && match.state === "installed" && (!targetSha || match.sha256 === targetSha)) {
            finishUpdatedRow(state, nextItem.id, {
              installedVersion: match.installedVersion,
            });
            emitLocalCatalogChanged(gateway);
            bump();
            drainQueue(state);
            return;
          }
        } catch {
          // Fall through to unknown (linked) or generic failure (local).
        }
        const latest = state.rows[nextItem.id];
        if (latest) {
          if (gateway !== undefined) {
            state.rows[nextItem.id] = {
              ...latest,
              status: "unknown",
              failureCode: undefined,
              failureMessage: undefined,
              hiddenByDismiss: false,
            };
          } else {
            const failure: ExtensionUpdateRow = {
              ...latest,
              status: "failed",
              failureCode: undefined,
              hiddenByDismiss: false,
            };
            failure.failureMessage = formatFailureMessage(failure);
            state.rows[nextItem.id] = failure;
            unDismiss(nextItem.id);
          }
        }
        bump();
        drainQueue(state);
        return;
      }

      if (current) {
        const code = error instanceof ReleaseCatalogError ? error.code : undefined;
        const failure: ExtensionUpdateRow = {
          ...current,
          status: "failed",
          failureCode: code,
          hiddenByDismiss: false,
        };
        failure.failureMessage = formatFailureMessage(failure);
        state.rows[nextItem.id] = failure;
        if (gateway === undefined) unDismiss(nextItem.id);
      }
      bump();
      drainQueue(state);
    }
  })();
}

export function enqueueExtensionUpdate(
  gateway: GatewayName,
  id: string,
  options: { now?: boolean; entry?: ReleaseCatalogRow } = {},
): void {
  const state = getOrCreateState(gateway);
  const existing = state.rows[id];
  if (existing?.status === "updating") return;

  const row: ExtensionUpdateRow = existing
    ? {
        ...existing,
        ...(options.entry ? rowFromCatalog(options.entry, existing) : {}),
        status: "queued",
        failureCode: undefined,
        failureMessage: undefined,
      }
    : options.entry
      ? { ...rowFromCatalog(options.entry), status: "queued" }
      : { id, name: id, version: "", sha256: "", status: "queued" };

  state.rows[id] = row;
  ensureOrder(state, id);

  const existingIndex = state.queue.findIndex((item) => item.id === id);
  if (existingIndex >= 0) {
    state.queue[existingIndex] = { id, now: Boolean(options.now || state.queue[existingIndex]!.now) };
  } else {
    state.queue.push({ id, now: Boolean(options.now) });
  }
  stopWaitPollingIfIdle(state);
  bump();
  drainQueue(state);
}

export function enqueueAllExtensionUpdates(gateway: GatewayName): void {
  const rows = extensionUpdateRows(gateway);
  const actionable = rows.filter((row) => row.status === "available" || row.status === "failed");
  if (actionable.length === 0) return;
  const state = getOrCreateState(gateway);
  batch(() => {
    for (const row of actionable) {
      if (state.rows[row.id]?.status === "updating") continue;
      state.rows[row.id] = {
        ...row,
        status: "queued",
        failureCode: undefined,
        failureMessage: undefined,
      };
      if (!state.queue.some((item) => item.id === row.id)) {
        state.queue.push({ id: row.id, now: false });
      }
    }
    bump();
  });
  drainQueue(state);
}

export function dismissLocalExtensionUpdates(): void {
  const state = states.get(gatewayKey(undefined));
  if (!state) return;
  const nextDismissed = { ...dismissed() };
  for (const id of [...state.rowOrder]) {
    const row = state.rows[id];
    if (!row || row.hiddenByDismiss) continue;
    if (row.sha256) nextDismissed[id] = row.sha256;
    if (row.status === "updating" || row.status === "queued" || row.status === "waiting") {
      // Keep running, queued, and waiting work alive; reopen only if one fails.
      state.rows[id] = { ...row, hiddenByDismiss: true };
    } else {
      delete state.rows[id];
      state.rowOrder = state.rowOrder.filter((key) => key !== id);
    }
  }
  persistDismissed(nextDismissed);
  bump();
}

export function clearCompletedExtensionUpdates(gateway: GatewayName): void {
  const state = states.get(gatewayKey(gateway));
  if (!state) return;
  for (const id of [...state.rowOrder]) {
    const row = state.rows[id];
    if (row && !row.hiddenByDismiss && row.status === "updated") {
      delete state.rows[id];
      state.rowOrder = state.rowOrder.filter((key) => key !== id);
    }
  }
  bump();
}

export function clearUnknownExtensionUpdate(gateway: GatewayName, id: string): void {
  const state = states.get(gatewayKey(gateway));
  if (!state || state.rows[id]?.status !== "unknown") return;
  delete state.rows[id];
  state.rowOrder = state.rowOrder.filter((key) => key !== id);
  bump();
}

export function resetExtensionUpdatesForTests(): void {
  for (const state of states.values()) {
    if (state.waitTimer) clearInterval(state.waitTimer);
    if (state.retryTimer) clearTimeout(state.retryTimer);
  }
  states.clear();
  setDismissed({});
  dismissedLoaded = false;
  dismissedLoadPromise = undefined;
  ownEventDepth = 0;
  bump();
}
