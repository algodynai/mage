import { createSignal } from "solid-js";
import type { FeedDetail, FeedItem, FeedToolCall, FeedWindow } from "@mage/shared/types";
import type { FeedSelector } from "../../api/feed";
import { createFeedWindow } from "../../components/chat/feed-window";

/** How often a running run is read again. */
export const RUN_POLL_MS = 2_000;

/** Calls `tick` again `RUN_POLL_MS` after it finished, never while it is pending, until `keepGoing` says stop or the stop function is called. */
export function pollWhile(tick: () => Promise<void>, keepGoing: () => boolean): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const next = () => {
    if (stopped || !keepGoing()) return;
    timer = setTimeout(async () => {
      await tick();
      next();
    }, RUN_POLL_MS);
  };
  next();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export const statusOf = (error: unknown) =>
  typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : undefined;

function withoutView(call: FeedToolCall): FeedToolCall {
  return { ...call, view: undefined, result: call.result && { ...call.result, view: undefined } };
}

function withoutViews<T extends Pick<FeedDetail, "toolCalls" | "parts">>(detail: T): T {
  const toolCalls = detail.toolCalls.map(withoutView);
  const parts = detail.parts?.map((part) => part.type === "tool" ? { ...part, call: withoutView(part.call) } : part);
  return { ...detail, toolCalls, parts };
}

const detailKey = (item: Extract<FeedItem, { role: "assistant" }>) => `${item.text}\u0000${item.toolCallCount}\u0000${item.hasTrace}`;

/**
 * The conversation of a run as the chat feed reads it: a window of messages, the details of their
 * tool calls, and a re-read of both for a run that is still going. App views are stripped from details.
 */
export function createRunConversation<Window extends FeedWindow = FeedWindow>(options: {
  agentId: string;
  read: (selector: FeedSelector, signal: AbortSignal) => Promise<Window>;
  readDetail: (id: string, signal: AbortSignal) => Promise<FeedDetail>;
  /** Called with every window read, for a source that carries run data beside the messages. */
  onWindow?: (window: Window) => void;
}) {
  const lifetime = new AbortController();
  const signal = () => AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]);
  let failure: unknown;
  const feed = createFeedWindow(async (selector) => {
    try {
      const window = await options.read(selector, signal());
      if (!lifetime.signal.aborted) options.onWindow?.(window);
      return { ...window, live: window.live ? withoutViews(window.live) : null };
    } catch (error) {
      failure = error;
      throw error;
    }
  });

  const requested = new Map<string, string>();
  const pending = new Map<string, Promise<void>>();
  const [loaded, setLoaded] = createSignal(new Map<string, FeedDetail>());
  const hasDetail = (item: FeedItem): item is Extract<FeedItem, { role: "assistant" }> =>
    item.role === "assistant" && (item.toolCallCount > 0 || !!item.hasTrace);
  const readDetail = async (item: Extract<FeedItem, { role: "assistant" }>) => {
    requested.set(item.id, detailKey(item));
    try {
      const value = await options.readDetail(item.id, signal());
      if (lifetime.signal.aborted) return;
      setLoaded((previous) => new Map(previous).set(item.id, withoutViews(value)));
    } catch {
      // A failed read can be tried again. A detail that was already loaded stays.
      if (!loaded().has(item.id)) requested.delete(item.id);
    }
  };
  const fetchDetail = (item: Extract<FeedItem, { role: "assistant" }>) => {
    const existing = pending.get(item.id);
    if (existing) return existing;
    const request = readDetail(item).finally(() => pending.delete(item.id));
    pending.set(item.id, request);
    return request;
  };
  const details = {
    get: (item: FeedItem) => loaded().get(item.id),
    load(item: FeedItem) {
      if (hasDetail(item) && !requested.has(item.id)) void fetchDetail(item);
    },
  };

  let sequence = 0;
  return {
    feed,
    details,
    /** The first read. Resolves with the status of the failure when there was one. */
    async open(): Promise<{ ok: true } | { ok: false; status?: number }> {
      failure = undefined;
      await feed.openTail();
      return feed.status() === "error" ? { ok: false, status: statusOf(failure) } : { ok: true };
    },
    /** Reads the newest messages again, and the detail of every answer that changed and of the last one. */
    async poll() {
      const page = await options.read({}, signal());
      if (lifetime.signal.aborted) return;
      options.onWindow?.(page);
      feed.onFrame({ type: "feed_snapshot", seq: ++sequence, agentId: options.agentId, items: page.items, hasBefore: page.hasBefore, live: page.live ? withoutViews(page.live) : null });
      const answers = page.items.filter((item) => item.role === "assistant");
      const last = answers.at(-1);
      await Promise.all(answers.filter((item) => item === last || (requested.has(item.id) && requested.get(item.id) !== detailKey(item))).map(fetchDetail));
    },
    dispose() {
      lifetime.abort();
      feed.dispose();
    },
  };
}
