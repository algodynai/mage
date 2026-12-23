import { addGatewaySuffix, splitGatewaySuffix } from "@mage/shared/agent-id-wire";
import type { CapabilitiesResponse } from "./types";
import { dropCached, loadCached } from "./cache";
import { apiFetch } from "./core";

/**
 * Gateway context of a configuration call. `undefined` selects the local
 * gateway. A name selects one linked remote gateway through the narrow relay
 * routes. A page never derives the name from an object ID.
 */
export type GatewayName = string | undefined;

/** The relay route of one linked gateway. `path` starts with `/api/`. */
export function gatewayApiPath(gateway: GatewayName, path: string): string {
  return gateway === undefined ? path : `/api/relay/gateways/${encodeURIComponent(gateway)}${path}`;
}

/** Cache and request key that keeps equal object IDs of different gateways apart. */
export function gatewayKey(gateway: GatewayName, ...parts: string[]): string {
  return JSON.stringify([gateway ?? null, ...parts]);
}

/** The ID that the chat pages use for a raw remote agent ID. */
export function qualifiedAgentId(rawId: string, gateway: GatewayName): string {
  return gateway === undefined ? rawId : addGatewaySuffix(rawId, gateway);
}

/** The raw remote ID of a qualified agent ID of this gateway. */
export function rawAgentId(agentId: string, gateway: GatewayName): string {
  return gateway === undefined ? agentId : splitGatewaySuffix(agentId, [gateway]).agentId;
}

/**
 * Moves the agent segment of a remote route path (`/agents/<raw>/...`) to the
 * qualified agent ID. A path that names another agent stays unusable.
 */
export function qualifyAgentRoute(path: string, agentId: string, gateway: GatewayName): string | undefined {
  if (gateway === undefined) return path;
  const prefix = `/agents/${encodeURIComponent(rawAgentId(agentId, gateway))}/`;
  return path.startsWith(prefix) ? `/agents/${encodeURIComponent(agentId)}/${path.slice(prefix.length)}` : undefined;
}

/** Remote requester context. The result never replaces the local capabilities. */
export async function fetchGatewayCapabilities(gateway: string, signal?: AbortSignal): Promise<CapabilitiesResponse> {
  const response = await apiFetch(gatewayApiPath(gateway, "/api/capabilities"), { signal });
  if (!response.ok) throw Object.assign(new Error("Failed to fetch gateway capabilities"), { status: response.status });
  return response.json();
}

/** The configured gateway links. `unavailable` means that the local relay is off, as in local multi-user mode. */
export type GatewayList = { state: "ready"; names: string[] } | { state: "unavailable" };

const GATEWAY_LIST = "relay-gateways";
/** One page start asks for the list 4 or 5 times. Long enough to join those reads, too short to notice. */
const GATEWAY_LIST_MAX_AGE_MS = 2_000;

/** Call after a link is added or removed, and before a read that must be newer than the last one. */
export function forgetGatewayList(): void {
  dropCached(GATEWAY_LIST);
}

/**
 * Reads the redacted list of configured gateway names. It holds no URL or token. A link with no visible
 * agent or a gateway that is offline still appears. A failed read throws: it is not an empty list.
 * Callers share one request, so `signal` ends only the wait of its own caller.
 */
export function fetchGatewayList(signal?: AbortSignal): Promise<GatewayList> {
  const list = loadCached(GATEWAY_LIST, readGatewayList, GATEWAY_LIST_MAX_AGE_MS);
  if (!signal) return list;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    list.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function readGatewayList(): Promise<GatewayList> {
  const response = await apiFetch("/api/relay/gateways", { signal: AbortSignal.timeout(15_000) });
  // A disabled relay answers 403. A gateway that does not know the route answers 404. Both mean no linked gateways.
  if (response.status === 403 || response.status === 404) return { state: "unavailable" };
  if (!response.ok) throw new Error(`Failed to read linked gateways (${response.status})`);
  const body = (await response.json()) as { gateways?: { name?: unknown }[] };
  return { state: "ready", names: (body.gateways ?? []).flatMap((item) => (typeof item.name === "string" ? [item.name] : [])) };
}
