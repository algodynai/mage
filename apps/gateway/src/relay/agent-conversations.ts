import os from "node:os";
import { getAgent } from "../config/index.js";
import { agentGatewayName } from "../rooms/peer-hub.js";
import { splitGatewaySuffix } from "@mage/shared/agent-id-wire";
import { addGatewaySuffix } from "./agent-id.js";
import { suffixAgentIds } from "./remote.js";

/**
 * The `agent` filter as the linked gateway knows it. Its own agent loses the suffix, and an agent of this computer
 * takes the name of this computer. An agent of a third gateway stays as it is, so it matches nothing there.
 */
export function conversationAgentFilter(agent: string, gatewayName: string): string {
  // A local ID may hold `@`.
  if (getAgent(agent) || !agent.includes("@")) return addGatewaySuffix(agent, agentGatewayName(os.hostname()));
  return splitGatewaySuffix(agent, [gatewayName]).agentId;
}

type Body = Record<string, unknown>;

function suffixConversationBody(value: unknown, gatewayName: string): unknown {
  if (Array.isArray(value)) return value.map((item) => suffixConversationBody(item, gatewayName));
  if (!value || typeof value !== "object") return value;
  const raw = value as Body;
  const record = suffixAgentIds(raw, gatewayName) as Body;
  for (const key of ["running", "items", "runs", "first", "children"]) {
    if (raw[key]) record[key] = suffixConversationBody(raw[key], gatewayName);
  }
  // The user asked the first agent. That is not an agent of the linked gateway.
  if (raw.callerAgentId === "user") record.callerAgentId = "user";
  // The agents of a room run are on that gateway too, unless their ID names another computer.
  if (typeof raw.conversationId === "string" && typeof raw.agentId === "string" && !raw.agentId.includes("@")) {
    record.gateway = gatewayName;
  }
  if (Array.isArray(raw.agents)) {
    record.agents = (raw.agents as Body[]).map((agent) => {
      const named = suffixAgentIds(agent, gatewayName) as Body;
      // An agent of this computer got its local ID, and it has no gateway.
      return String(named.agentId).endsWith(`@${gatewayName}`) ? { ...named, gateway: gatewayName } : named;
    });
  }
  // A run has the room name there, as a string. Only the room of a conversation has an ID.
  const room = (record.origin as { room?: { id?: string } | string } | undefined)?.room;
  if (typeof room === "object" && typeof room.id === "string") record.origin = { ...(record.origin as Body), room: { ...room, id: addGatewaySuffix(room.id, gatewayName) } };
  return record;
}

/** The answer of a conversation route of a linked gateway, with its names as this computer knows them. */
export function suffixAgentConversations(body: unknown, gatewayName: string): unknown {
  const prefix = `/api/relay/gateways/${encodeURIComponent(gatewayName)}`;
  // A room serves the avatars of its agents, so their URLs go through the relay.
  return JSON.parse(JSON.stringify(suffixConversationBody(body, gatewayName), (key, value: unknown) =>
    (key === "avatar" || key === "callerAvatar") && typeof value === "string" && value.startsWith("/api/rooms/")
      ? prefix + value : value));
}
