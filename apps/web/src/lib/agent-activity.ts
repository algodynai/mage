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
  /** Older linked gateways omit it, and they have no items in the thread list. */
  mainUnread?: boolean;
  /** The time of the latest message of Main. */
  mainMessageAt?: number;
};
type Activities = Record<string, Activity>;
/** A run is live in Main of the agent. A run in one of its threads does not count. */
export const mainWorking = (activity: Activity | undefined) =>
  !!activity?.running && (activity.working?.main ?? !activity.workingThread);
/** An open thread of an agent or of a room. A linked gateway's IDs are qualified. */
export type OpenThread = {
  id: string; agentId?: string; roomId?: string; unread: boolean; working: boolean;
  title: string; lastActivityAt: number; gateway?: string; excerpt?: string; ownExcerpt?: true;
};
/** `threadGateways` has each linked gateway that answered: false when it sent no thread list. */
type OpenThreads = { items: OpenThread[]; stamp: number; threadGateways: Record<string, boolean> };

const [snapshot, setSnapshot] = createSignal<Activities>({});
const noThreads: OpenThreads = { items: [], stamp: 0, threadGateways: {} };
const [threads, setThreads] = createSignal<OpenThreads>(noThreads);
/** The open threads of the last answer, and the stamp of the start of its read. */
export const openThreads = threads;
const conversationKey = (id: string, thread: string | null) => JSON.stringify([id, thread]);
/** The newest saved mark of each private conversation: it is read here up to that reply. */
const [savedReads, setSavedReads] = createSignal<ReadonlyMap<string, number>>(new Map());
/** An answer can still call a conversation unread for a reply that the saved mark covers. */
export function readHere(id: string, thread: string | null) {
  const replies = agentActivity(id)?.replies;
  const replyAt = thread === null ? replies?.main : replies?.threads[thread];
  return !!replyAt && replyAt <= (savedReads().get(conversationKey(id, thread)) ?? 0);
}
/** Orders a read against a saved room mark: the mark is a sequence number that the answers do not have. */
let clock = 0;
export const readStamp = () => ++clock;
/** When the mark of each room log and room thread was saved here. */
const [roomReads, setRoomReads] = createSignal<ReadonlyMap<string, number>>(new Map());
/** The room conversation got a saved mark after the read that started at `stamp`. */
export const roomReadSince = (roomId: string, threadId: string | undefined, stamp: number) =>
  (roomReads().get(conversationKey(roomId, threadId ?? null)) ?? 0) > stamp;
let refreshActivity: (() => Promise<void>) | undefined;
/** Reads the activity again, after this device changed what it lists. */
export const refreshAgentActivity = () => { void refreshActivity?.(); };
/** A change of the open threads: the activity answer follows it at once. */
export const refreshingActivity = <T>(change: Promise<T>) => change.then((value) => {
  refreshAgentActivity();
  return value;
});
export function noteRoomRead(roomId: string, threadId?: string) {
  setRoomReads((current) => new Map(current).set(conversationKey(roomId, threadId ?? null), readStamp()));
  refreshAgentActivity();
}
export const activityAgentIds = () => Object.keys(snapshot());
const [hasWaitingQuestion, setWaitingQuestion] = createSignal(false);
/** A loop that waits for the viewer is unread. */
export { hasWaitingQuestion };
const [finishedAgentTurns, setFinishedAgentTurns] = createSignal<string[]>([]);
type Exit = { closing: boolean; thread?: string };
const [exits, setExits] = createSignal(new Map<string, Exit>());
export const agentExitPhase = (id: string) => exits().get(id);
export { finishedAgentTurns };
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
 * A thread with a row of its own is not in the activity: its item gives the times as `reply`.
 */
export function markAgentRead(id: string, items: readonly FeedItem[], thread?: string,
  reply?: { startedAt: number; finishedAt: number }) {
  const shown = (at: number) => items.some((item) => item.role === "assistant" && item.timestamp === at);
  if (reply) {
    if (shown(reply.startedAt)) saveConversationRead?.(id, thread ?? null, reply.finishedAt);
    return;
  }
  const entry = agentActivity(id);
  if (!entry) return;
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
    const stamp = readStamp();
    try {
      const result = await apiFetch(API_BASE + "/me/agent-activity", { signal: signal() });
      if (!result.ok) return;
      const { agents, waiting, threads = [], threadGateways = {} }: {
        agents: Activities; waiting?: boolean; threads?: OpenThread[]; threadGateways?: Record<string, boolean>;
      } = await result.json();
      if (controller.signal.aborted) return;
      setWaitingQuestion(!!waiting);
      onSnapshot(agents);
      const next = Object.fromEntries(Object.entries(agents).map(([id, entry]) => [
        id, entry.lastResponseAt <= (marks.get(id) ?? 0) ? { ...entry, unread: false } : entry,
      ]));
      const finished = Object.keys(next).filter((id) => previous?.[id]?.running && !next[id].running);
      batch(() => {
        updateExits(next);
        previous = next;
        snapshotReadAt = readAt;
        setSnapshot(next);
        setThreads({ items: threads, stamp, threadGateways });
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
    const key = conversationKey(id, thread);
    const sent = conversationMarks.get(key) ?? 0;
    if (seenAt <= sent) return true;
    conversationMarks.set(key, seenAt);
    try {
      const result = await apiFetch(API_BASE + "/me/agent-read", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: id, thread, seenAt }), signal: signal(),
      });
      if (result.ok) {
        setSavedReads((current) => new Map(current).set(key, Math.max(seenAt, current.get(key) ?? 0)));
        return true;
      }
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
  refreshActivity = refresh;
  saveRead = mark;
  saveConversationRead = markConversation;
  saveFinishedRead = async (id, thread, finishedAt) => {
    const saved = await markConversation(id, thread, finishedAt);
    if (saved) {
      // An older save can end last: the newest reply of the conversation wins.
      const key = conversationKey(id, thread);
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
        refreshActivity = undefined;
        saveConversationRead = undefined;
        saveFinishedRead = undefined;
        batch(() => {
          setSnapshot({});
          setThreads(noThreads);
          setRoomReads(new Map());
          setSavedReads(new Map());
          setWaitingQuestion(false);
          setExits(new Map());
          setFinishedAgentTurns([]);
        });
      }
    },
  };
}
