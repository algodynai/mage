import { fetchAgents } from "../api";
import { dropCached, loadCached, peekCached, putCached } from "../api/cache";
import { gatewayKey } from "../api/gateway";
import type { Agent } from "../api/types";

/** Shared with the pages that list agents. */
export const agentsKey = gatewayKey(undefined, "agents");
const key = agentsKey;

async function readAgents(): Promise<Agent[]> {
  const agents = await fetchAgents();
  if (!Array.isArray(agents)) throw new Error("Invalid agent list");
  return agents;
}

/** The last list this viewer read, if any. */
export const knownAgents = () => peekCached<Agent[]>(key);
export const loadAgents = (maxAge = 0) => loadCached(key, readAgents, maxAge);

export function setKnownAgents(agents: Agent[]): void {
  putCached(key, agents);
}

/** Call after a write: the next `loadAgents` starts a new read instead of joining one from before the write. */
export function agentsChanged(): void {
  const agents = knownAgents();
  if (agents) putCached(key, agents);
  else dropCached(key);
}
