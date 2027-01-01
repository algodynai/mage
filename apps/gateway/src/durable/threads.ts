import type { EntryId, EntryRecord } from "@earendil-works/pi-durable";
import { previewText } from "@mage/shared/plain-text";
import type { FeedItem } from "@mage/shared";
import { feedItems, isFeedMessage, projectRecords } from "./feed-projection.js";
import { entryId } from "./feed.js";
import { InputEntry, type ThreadRecord, type ThreadSummary } from "./state.js";

/** A thread with no activity for this long is closed and digested. Channel threads and web room threads share it. */
export const SURFACE_THREAD_IDLE_MS = 24 * 60 * 60 * 1000;

export function threadRef(id: string) {
  return "thread:" + id;
}

export function firstLine(text: string, limit = Infinity) {
  return (text.split(/[\r\n]/, 1)[0] ?? "").trim().slice(0, limit);
}

/** The one line of a reply that a closed thread leaves in Main or in a room. */
export function digestLine(reply: string) {
  return firstLine(previewText(reply));
}

export function threadMessages(thread: Pick<ThreadRecord, "forkedAt">, items: readonly FeedItem[]) {
  const before = thread.forkedAt;
  return items.filter(isFeedMessage).filter((item) => before === undefined || (entryId(item.id) ?? 0) > before);
}

export function threadOrder(thread: ThreadRecord) {
  return thread.tabOrder ?? thread.createdAt;
}

export function summarizeThread(
  thread: Pick<ThreadRecord, "forkedAt" | "forkedFrom">, items: readonly FeedItem[],
): ThreadSummary {
  const own = threadMessages(thread, items);
  const first = own.find(({ role }) => role === "user");
  const last = own.at(-1);
  const fork = items.find(({ id }) => id === thread.forkedFrom);
  return {
    ...(first && { title: firstLine(first.text, 80) }),
    preview: threadPreview((last ?? fork)?.text ?? ""),
    ...(last && { messageAt: last.timestamp }),
  };
}

/** The summary of one input before it is an entry, with the rules of the feed. A report gives no message. */
export function summarizeInput(data: EntryRecord["data"]) {
  const entry = { id: 0 as EntryId, kind: InputEntry.kind, data } as EntryRecord;
  return summarizeThread({}, feedItems(projectRecords([entry], {}, new Set(), "en")));
}

/** Takes the last message of newer items. Items with no own message change nothing. */
export function updateSummary(summary: ThreadSummary, newer: ThreadSummary) {
  if (newer.messageAt === undefined) return;
  summary.preview = newer.preview;
  summary.messageAt = newer.messageAt;
}

export function threadPreview(text: string) {
  return firstLine(previewText(text), 120);
}

export function describeThread(id: string, thread: ThreadRecord, summary: ThreadSummary) {
  const title = thread.title ?? (summary.title || "New thread");
  return {
    id, title, preview: summary.preview,
    createdAt: thread.createdAt, lastActivityAt: thread.lastActivityAt ?? summary.messageAt ?? thread.createdAt,
    order: threadOrder(thread), closed: thread.closed, generation: thread.generation,
    ...(thread.dashboardId !== undefined && { dashboardId: thread.dashboardId }),
    ...(thread.forkedFrom !== undefined && { forkedFrom: thread.forkedFrom }),
  };
}
