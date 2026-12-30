import { createStore, produce } from "solid-js/store";
import { gatewayApiPath } from "../api/gateway";
import { apiFetch } from "../api/core";
import { gatewayLinkRevision } from "../api/relay-link";
import type { Requester } from "./requester";

/** The answer of `GET /api/admin/gateway-update`. */
export type GatewayUpdateStatus = {
  current: string;
  selfUpdate: boolean;
  latest?: { version: string; notesUrl: string };
  available: boolean;
  phase: "idle" | "preparing" | "waiting" | "restarting" | "updated" | "failed";
  target?: string;
  workingAgents: { id: string; name: string }[];
  busy: boolean;
  error?: { code: string; message: string };
};

/** What this window knows about the update of one linked gateway. */
export type GatewayUpdate = {
  status?: GatewayUpdateStatus;
  /** This window saw an update in progress. */
  sawProgress: boolean;
  /** The time of the first missed read during an update. */
  missedSince?: number;
  /** The gateway did not answer for 2 minutes. */
  offline: boolean;
  readFailed: boolean;
  /** A start got no answer, so the update can still begin. Read the status until this time. */
  checkUntil?: number;
  /** The server's message for a refused start. */
  refused?: string;
};

export const GATEWAY_UPDATE_POLL_MS = 2_000;
const READ_TIMEOUT_MS = 10_000;
const OFFLINE_AFTER_MS = 120_000;
const UNCERTAIN_START_MS = 120_000;
const empty: GatewayUpdate = { sawProgress: false, offline: false, readFailed: false };

// The state lives as long as the window, so a page that comes back during a restart still knows about it.
const [updates, setUpdates] = createStore<Record<string, GatewayUpdate | undefined>>({});
const requesters = new Map<string, Requester>();
const reads = new Map<string, Promise<void>>();
/** A start or cancel makes the answer of an older read stale. */
const generations = new Map<string, number>();

/** A new link revision can give the name to another gateway, so each request keeps the key it started with. */
export const gatewayUpdateKey = (name: string) => `${gatewayLinkRevision(name)}:${name}`;
const running = (status?: GatewayUpdateStatus) => status?.phase === "preparing" || status?.phase === "waiting" || status?.phase === "restarting";

export const gatewayUpdate = (name: string): GatewayUpdate => updates[gatewayUpdateKey(name)] ?? empty;

export const needsStatusRead = (name: string) =>
  isUpdateInProgress(name) || Date.now() < (gatewayUpdate(name).checkUntil ?? 0);

export function isUpdateInProgress(name: string) {
  const update = gatewayUpdate(name);
  return update.sawProgress && (update.missedSince !== undefined || running(update.status));
}

/** The gateway is down for its restart, so its other pages cannot answer. */
export function isGatewayRestarting(name: string) {
  const update = gatewayUpdate(name);
  return update.sawProgress && (update.missedSince !== undefined || update.status?.phase === "restarting");
}

export function hasUpdateDot(name: string) {
  const status = gatewayUpdate(name).status;
  return !!status?.selfUpdate && status.available && !isUpdateInProgress(name);
}

/** Keeps the last good capabilities of a gateway, which stand in while it restarts. */
export function holdRequester(name: string, requester: Requester) {
  requesters.set(gatewayUpdateKey(name), requester);
}

/** The kept capabilities during an update, and after it until the gateway's capabilities are read again. */
export function heldRequester(name: string, live: Requester) {
  const noAnswer = !live.ready || live.unknown;
  return noAnswer && gatewayUpdate(name).sawProgress ? requesters.get(gatewayUpdateKey(name)) : undefined;
}

function change(name: string, patch: Partial<GatewayUpdate>) {
  const key = gatewayUpdateKey(name);
  setUpdates(produce((all) => { all[key] = { ...(all[key] ?? empty), ...patch }; }));
}

function apply(name: string, status: GatewayUpdateStatus) {
  const before = gatewayUpdate(name);
  const cameBack = before.sawProgress && (before.missedSince !== undefined
    || (before.status?.phase === "restarting" && status.phase !== "restarting")
    // A fast restart can happen between two reads.
    || (before.status?.phase !== "updated" && status.phase === "updated"));
  change(name, {
    status,
    sawProgress: running(status) || (status.phase !== "idle" && before.sawProgress),
    missedSince: undefined,
    offline: false,
    readFailed: false,
    ...(running(status) ? { checkUntil: undefined } : {}),
  });
  if (cameBack) requesters.get(gatewayUpdateKey(name))?.retry();
}

function missed(name: string) {
  if (!isUpdateInProgress(name)) {
    if (!gatewayUpdate(name).status) change(name, { readFailed: true });
    return;
  }
  const since = gatewayUpdate(name).missedSince ?? Date.now();
  change(name, { missedSince: since, offline: Date.now() - since >= OFFLINE_AFTER_MS });
}

const request = (name: string, action = "", init?: RequestInit) =>
  // Only a read has a time limit. A start fetches the release before it answers, which can be slow.
  apiFetch(gatewayApiPath(name, `/api/admin/gateway-update${action}`), init ?? { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });

/** Reads the status. Callers share the read in flight. */
export function readGatewayUpdate(name: string): Promise<void> {
  const key = gatewayUpdateKey(name);
  const current = reads.get(key);
  if (current) return current;
  const generation = generations.get(key);
  const stale = () => generations.get(key) !== generation || gatewayUpdateKey(name) !== key;
  const read: Promise<void> = (async () => {
    try {
      const response = await request(name);
      if (stale()) return;
      if (response.ok) {
        const status = await response.json() as GatewayUpdateStatus;
        if (!stale()) apply(name, status);
      } else if (response.status === 403) {
        // The right is gone: stop polling and read the capabilities again.
        change(name, { status: undefined, sawProgress: false, missedSince: undefined, offline: false, readFailed: true });
        requesters.get(key)?.retry();
      } else if (response.status >= 500) missed(name);
      else if (!gatewayUpdate(name).status) change(name, { readFailed: true });
    } catch {
      if (!stale()) missed(name);
    }
  })().finally(() => { if (reads.get(key) === read) reads.delete(key); });
  reads.set(key, read);
  return read;
}

async function send(name: string, action: "/start" | "/cancel") {
  const key = gatewayUpdateKey(name);
  const response = await request(name, action, { method: "POST" }).catch(() => undefined);
  generations.set(key, (generations.get(key) ?? 0) + 1);
  reads.delete(key);
  const body = await response?.json().catch(() => undefined) as unknown;
  // The answer of a replaced link says nothing about the new one.
  return { response, body, replaced: gatewayUpdateKey(name) !== key };
}

export async function startGatewayUpdate(name: string) {
  change(name, { refused: undefined, checkUntil: undefined });
  const { response, body, replaced } = await send(name, "/start");
  if (replaced) return;
  if (response?.ok && body) return apply(name, body as GatewayUpdateStatus);
  if (response?.status === 403 || response?.status === 409) {
    change(name, { refused: (body as { message?: string } | undefined)?.message ?? "" });
  } else change(name, { checkUntil: Date.now() + UNCERTAIN_START_MS });
  await readGatewayUpdate(name);
}

/** A 409 means the restart started: the next read shows it. */
export async function cancelGatewayUpdate(name: string) {
  const { response, body, replaced } = await send(name, "/cancel");
  if (replaced) return;
  if (response?.ok && body) return apply(name, body as GatewayUpdateStatus);
  await readGatewayUpdate(name);
}

/** State 4 and a refused start stay only until you leave the page. */
export function leaveUpdatePage(name: string) {
  const update = updates[gatewayUpdateKey(name)];
  if (!update) return;
  change(name, { refused: undefined, ...(update.status?.phase === "updated" ? { sawProgress: false } : {}) });
}

export function resetGatewayUpdatesForTests() {
  setUpdates(produce((all) => { for (const key of Object.keys(all)) delete all[key]; }));
  requesters.clear();
  reads.clear();
  generations.clear();
}
