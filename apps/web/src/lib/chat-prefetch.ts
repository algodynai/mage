import { agentKey, chatFeedKey, fetchAgent } from "../api/agents";
import { dropCachedKey, peekCached, prefetchCached } from "../api/cache";
import { fetchFeedWindow } from "../api/feed";
import type { Agent } from "../api/types";
import { FEED_PAGE_SIZE } from "../components/chat/feed-window";

export { agentKey, chatFeedKey };

/** How long, in milliseconds, a chat that opens can use a prefetched answer without a new request. */
export const PREFETCH_AGE = 5_000;

/** Reads what a chat needs to open. Call it when the pointer or the focus is on its link. */
export function prefetchChat(agentId: string, thread?: string): void {
  const known = peekCached<Agent>(agentKey(agentId));
  if (!known) prefetchCached(agentKey(agentId), () => fetchAgent(agentId));
  else if (!known.durable) return;
  const key = chatFeedKey(agentId, thread);
  // A chat that opens shares this read and can close before the answer, so a 404 drops the seed here.
  prefetchCached(key, () => fetchFeedWindow(agentId, {}, FEED_PAGE_SIZE, AbortSignal.timeout(15_000), thread)
    .catch((error) => {
      if (error?.status === 404) dropCachedKey(key);
      throw error;
    }), PREFETCH_AGE);
}
