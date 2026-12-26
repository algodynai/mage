import { loadConfig } from "../config/index.js";

export const DEFAULT_HOP_LIMIT = 3;

/** The limit that the setting of this gateway gives. */
export function configuredHopLimit(): number {
  return loadConfig().agentConversations?.hopLimit ?? DEFAULT_HOP_LIMIT;
}

/**
 * The hop limit of a conversation. A conversation that started here follows the setting at each read.
 * A conversation of another gateway follows the value that this gateway sent.
 */
export function hopLimitOf(conversation: { originGateway?: string; hopLimit?: number } | undefined): number {
  if (conversation?.originGateway === undefined) return configuredHopLimit();
  return conversation.hopLimit ?? DEFAULT_HOP_LIMIT;
}

/** What an agent reads about hops: the limit, and the highest hop with each agent that it already has one with. */
export type AgentHops = { limit: number; pairs: { name: string; hop: number }[] };

export function hopLines({ limit, pairs }: AgentHops): string[] {
  return pairs.map(({ name, hop }) => `You and ${name}: hop ${hop} of ${limit}.`);
}
