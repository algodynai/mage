import { createMemo, type Accessor } from "solid-js";
import type { GatewayName } from "../api/gateway";
import { createCachedRead } from "./cached-read";
import { agentsQuery } from "./page-reads";

/**
 * The gateway that one agent route belongs to. The page resolves it once from the
 * local agent list, then passes it to every call, link, and cache of that page.
 * A name with no `@` is local. A name with `@` needs the list: an ID suffix alone
 * never selects a gateway, because a local agent can have `@` in its ID.
 */
export type AgentTarget =
  | { state: "loading" }
  | { state: "ready"; agentId: string; gateway: GatewayName }
  | { state: "missing"; agentId: string };

export function useAgentTarget(agentId: Accessor<string>): { target: Accessor<AgentTarget>; retry: () => void } {
  const agents = createCachedRead(() => agentId().includes("@") && agentsQuery());
  const target = createMemo<AgentTarget>(() => {
    const id = agentId();
    if (!id.includes("@")) return { state: "ready", agentId: id, gateway: undefined };
    const agent = agents.data()?.find((candidate) => candidate.id === id);
    if (agent) return { state: "ready", agentId: id, gateway: agent.gateway };
    return agents.loading() ? { state: "loading" } : { state: "missing", agentId: id };
  }, { state: "loading" }, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  return { target, retry: () => void agents.refetch() };
}
