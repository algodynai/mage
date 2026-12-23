import { agentKey, fetchAgent } from "../api/agents";
import { peekCached, prefetchCached } from "../api/cache";
import { fetchFeedWindow } from "../api/feed";
import type { Agent } from "../api/types";
import { FEED_PAGE_SIZE } from "../components/chat/feed-window";

export { agentKey };

/** How long, in milliseconds, a chat that opens can use a prefetched answer without a new request. */
export const PREFETCH_AGE = 5_000;

/** Cache key of the newest page of a chat. The Main key is a prefix of the keys of its threads. */
export const chatFeedKey = (agentId: string, thread?: string) => `feed:${agentId}\n${thread ?? ""}`;

/** Reads what a chat needs to open. Call it when the pointer or the focus is on its link. */
export function prefetchChat(agentId: string, thread?: string): void {
  const known = peekCached<Agent>(agentKey(agentId));
  if (!known) prefetchCached(agentKey(agentId), () => fetchAgent(agentId));
  else if (!known.durable) return;
  prefetchCached(chatFeedKey(agentId, thread), () =>
    fetchFeedWindow(agentId, {}, FEED_PAGE_SIZE, AbortSignal.timeout(15_000), thread), PREFETCH_AGE);
}
