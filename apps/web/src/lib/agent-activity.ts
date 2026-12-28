import { batch, createSignal } from "solid-js";
import type { FeedItem } from "@mage/shared/types";
import { API_BASE, apiFetch } from "../api/core";

type Activity = {
  running: boolean;
  lastResponseAt: number;
  /** Thread that owns `lastResponseAt`, or null for Main. Older gateways omit it. */
  lastResponseThread?: string | null;
  /** When Main's and each open thread's newest reply finished; 0 while it runs or has no reply. */
  replies?: { main: number; threads: Record<string, number> };
  /** When the replies of `replies` started: the time of their feed items. */
  replyStarts?: { main: number; threads: Record<string, number> };
  excerpt: string;
  unread: boolean;
  workingThread?: string;
  working?: { main: boolean; threads: string[] };
  threadReply?: { thread: string; text: string; at: number };
  lastMessageAt?: number;
  ownExcerpt?: true;
  /** The conversation that a click on the agent opens, null for Main. Older gateways omit it. */
  focusThread?: string | null;
};
type Activities = Record<string, Activity>;

const [snapshot, setSnapshot] = createSignal<Activities>({});
const [hasWaitingQuestion, setWaitingQuestion] = createSignal(false);
/** An agent question waits for the viewer. */
export { hasWaitingQuestion };
const [finishedAgentTurns, setFinishedAgentTurns] = createSignal<{ id: string; unread: boolean }[]>([]);
type Exit = { closing: boolean; thread?: string };
const [exits, setExits] = createSignal(new Map<string, Exit>());
export const agentExitPhase = (id: string) => exits().get(id);
export { finishedAgentTurns };
export const hasUnreadAgent = (readingId?: string) => Object.entries(snapshot()).some(([id, entry]) =>
  id !== readingId && !entry.running && entry.unread);
export const agentActivity = (id: string) => Object.hasOwn(snapshot(), id) ? snapshot()[id] : undefined;
let snapshotReadAt = 0;
/** When the read behind the current snapshot started. A change after that moment is not in it. */
export const agentActivityReadAt = () => snapshotReadAt;
let saveRead: ((id: string, entry: Activity) => void) | undefined;
let saveConversationRead: ((id: string, thread: string | null, seenAt: number) => Promise<boolean>) | undefined;
let saveFinishedRead: typeof saveConversationRead;

/**
 * Mark the displayed conversation read up to its reply, when the feed shows that reply.
 * The agent mark moves only when this conversation owns the agent's newest reply.
 */
export function markAgentRead(id: string, items: readonly FeedItem[], thread?: string) {
  const entry = agentActivity(id);
  if (!entry) return;
  const shown = (at: number) => items.some((item) => item.role === "assistant" && item.timestamp === at);
  const replyAt = thread ? entry.replies?.threads[thread] : entry.replies?.main;
  const startedAt = thread ? entry.replyStarts?.threads[thread] : entry.replyStarts?.main;
  if (replyAt && startedAt && shown(startedAt)) saveConversationRead?.(id, thread ?? null, replyAt);
  if (entry.unread && entry.lastResponseThread === (thread ?? null) && shown(entry.lastResponseAt)) saveRead?.(id, entry);
}

/**
 * Mark a conversation read up to the reply that finished at `finishedAt`, without its feed.
 * The agent mark follows when a snapshot shows that reply as the newest of the agent.
 */
export function markAgentReadAt(id: string, thread: string | null, finishedAt: number): Promise<boolean> {
  return saveFinishedRead?.(id, thread, finishedAt) ?? Promise.resolve(false);
}

export function startAgentActivity(onSnapshot: (entries: Activities) => void) {
  const controller = new AbortController();
  const marks = new Map<string, number>();
  const pending = new Map<string, number>();
  let previous: Activities | undefined;
  const exitTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const setExit = (id: string, exit?: Exit) => setExits((current) => {
    const next = new Map(current);
    if (exit) next.set(id, exit);
    else next.delete(id);
    return next;
  });
  const updateExits = (next: Activities) => {
    for (const [id, timer] of exitTimers) {
      if (!Object.hasOwn(next, id) || next[id].running) {
        clearTimeout(timer);
        exitTimers.delete(id);
        setExit(id);
      }
    }
    if (!previous || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    for (const [id, entry] of Object.entries(next)) {
      if (entry.running || !Object.hasOwn(previous, id) || !previous[id].running) continue;
      const thread = previous[id].workingThread;
      setExit(id, { closing: true, thread });
      exitTimers.set(id, setTimeout(() => {
        setExit(id, { closing: false });
        exitTimers.set(id, setTimeout(() => {
          exitTimers.delete(id);
          setExit(id);
        }, 280));
      }, 240));
    }
  };
  let fetching = false;
  let queued = false;
  let burst: ReturnType<typeof setTimeout> | undefined;
  let trailing = false;
  const signal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
  const refresh = async () => {
    if (controller.signal.aborted) return;
    if (fetching) {
      queued = true;
      return;
    }
    fetching = true;
    const readAt = performance.now();
    try {
      const result = await apiFetch(API_BASE + "/me/agent-activity", { signal: signal() });
      if (!result.ok) return;
      const { agents, waiting }: { agents: Activities; waiting?: boolean } = await result.json();
      if (controller.signal.aborted) return;
      setWaitingQuestion(!!waiting);
      onSnapshot(agents);
      const next = Object.fromEntries(Object.entries(agents).map(([id, entry]) => [
        id, entry.lastResponseAt <= (marks.get(id) ?? 0) ? { ...entry, unread: false } : entry,
      ]));
      const finished = Object.entries(next)
        .filter(([id, entry]) => previous?.[id]?.running && !entry.running)
        .map(([id, { unread }]) => ({ id, unread }));
      batch(() => {
        updateExits(next);
        previous = next;
        snapshotReadAt = readAt;
        setSnapshot(next);
        if (finished.length) setFinishedAgentTurns(finished);
      });
      markFinished();
    } catch {
      // Keep the last snapshot until a refresh succeeds.
    } finally {
      fetching = false;
      if (queued) {
        queued = false;
        void refresh();
      }
    }
  };

  const mark = (id: string, entry: Activity) => {
    const seenAt = entry.lastResponseAt;
    if (seenAt <= (pending.get(id) ?? 0)) return;
    pending.set(id, seenAt);
    void (async () => {
      try {
        const result = await apiFetch(API_BASE + "/me/agent-read", {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ agentId: id, seenAt }), signal: signal(),
        });
        if (!result.ok || controller.signal.aborted) return;
        const saved = Math.max(seenAt, marks.get(id) ?? 0);
        marks.set(id, saved);
        setSnapshot((current) => {
          const latest = agentActivity(id);
          return latest?.unread && latest.lastResponseAt <= saved
            ? { ...current, [id]: { ...latest, unread: false } }
            : current;
        });
      } catch {
        // A later snapshot or visibility change can retry the mark.
      } finally {
        if (pending.get(id) === seenAt) pending.delete(id);
      }
    })();
  };
  const conversationMarks = new Map<string, number>();
  const markConversation = async (id: string, thread: string | null, seenAt: number) => {
    const key = JSON.stringify([id, thread]);
    const sent = conversationMarks.get(key) ?? 0;
    if (seenAt <= sent) return true;
    conversationMarks.set(key, seenAt);
    try {
      const result = await apiFetch(API_BASE + "/me/agent-read", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: id, thread, seenAt }), signal: signal(),
      });
      if (result.ok) return true;
    } catch {
      // A later snapshot or visibility change can retry the mark.
    }
    if (conversationMarks.get(key) === seenAt) conversationMarks.set(key, sent);
    return false;
  };
  // Replies that were read without their feed, until the agent mark is settled.
  const finishedReads = new Map<string, { id: string; thread: string | null; finishedAt: number }>();
  function markFinished() {
    for (const [key, { id, thread, finishedAt }] of finishedReads) {
      const entry = agentActivity(id);
      const replyAt = thread ? entry?.replies?.threads[thread] : entry?.replies?.main;
      // The snapshot does not have the reply yet.
      if (!entry || !replyAt || replyAt < finishedAt) continue;
      if (replyAt === finishedAt && entry.unread && entry.lastResponseThread === thread) mark(id, entry);
      else finishedReads.delete(key);
    }
  }
  saveRead = mark;
  saveConversationRead = markConversation;
  saveFinishedRead = async (id, thread, finishedAt) => {
    const saved = await markConversation(id, thread, finishedAt);
    if (saved) {
      // An older save can end last: the newest reply of the conversation wins.
      const key = JSON.stringify([id, thread]);
      if (finishedAt > (finishedReads.get(key)?.finishedAt ?? 0)) finishedReads.set(key, { id, thread, finishedAt });
      markFinished();
    }
    return saved;
  };
  const update = () => { void refresh(); };
  const poll = window.setInterval(update, 60_000);
  window.addEventListener("focus", update);
  window.addEventListener("durable-history-updated", update);
  document.addEventListener("visibilitychange", update);
  update();

  return {
    refresh,
    nudge() {
      if (burst !== undefined) {
        trailing = true;
        return;
      }
      update();
      burst = setTimeout(() => {
        burst = undefined;
        if (trailing) {
          trailing = false;
          update();
        }
      }, 250);
    },
    stop() {
      controller.abort();
      clearTimeout(burst);
      for (const timer of exitTimers.values()) clearTimeout(timer);
      exitTimers.clear();
      window.clearInterval(poll);
      window.removeEventListener("focus", update);
      window.removeEventListener("durable-history-updated", update);
      document.removeEventListener("visibilitychange", update);
      if (saveRead === mark) {
        saveRead = undefined;
        saveConversationRead = undefined;
        saveFinishedRead = undefined;
        batch(() => {
          setSnapshot({});
          setWaitingQuestion(false);
          setExits(new Map());
          setFinishedAgentTurns([]);
        });
      }
    },
  };
}
