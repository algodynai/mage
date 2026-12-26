import { DURABLE_MAIN_SESSION_ID, type GatewayConfig } from "@mage/shared";
import { resolveRunActor } from "../extensions/runtime.js";
import { getConversationFiles } from "../media/conversation-files.js";

export function mainIdentity(owner: string, config: GatewayConfig) {
  const userId = owner === "local" ? undefined : owner;
  return {
    userId,
    sessionOwnerId: userId,
    requesterId: userId,
    ...resolveRunActor(config, userId),
    source: "web" as const,
    sender: { kind: "web" as const },
    background: false,
    sessionId: DURABLE_MAIN_SESSION_ID,
  };
}

/** `askedBy` is the agent that asked for a background run. Without it, the scheduler started the run. */
export function mainPrincipal(agentId: string, owner: string, config: GatewayConfig, background = false, sessionId = DURABLE_MAIN_SESSION_ID, container = false, askedBy?: string) {
  const identity = mainIdentity(owner, config);
  return {
    ...identity, background, sessionId,
    ...(askedBy !== undefined ? { source: "agent" as const, sender: { kind: "agent" as const, agentId: askedBy } }
      : background ? { source: "scheduler" as const, sender: { kind: "scheduler" as const } }
      : { source: identity.source, sender: identity.sender }),
    conversationFiles: getConversationFiles(agentId, sessionId, identity.userId, container),
  };
}
