import { API_BASE, apiFetch } from "./core";

export type OpenLoop = {
  id: string;
  type: "question" | "loop" | "reply" | "run" | "thread";
  status: "waiting" | "new" | "working" | "quiet";
  /** YYYY-MM-DD, only on a question or a waiting memory loop. */
  due?: string;
  agent: { id: string; name: string; avatar?: string };
  place: {
    kind: "main" | "thread" | "room" | "room-thread" | "none" | "memory";
    /** Only on a memory loop: where `href` goes. */
    opens?: "chat" | "room" | "runs";
    room?: { id: string; name: string };
    thread?: { id: string; title: string };
  };
  text: string;
  /** Absent only on a memory loop without a stored date. */
  at?: number;
  href: string;
  /** The last two only on a posted item. */
  source?: { url: string; title?: string };
  key?: string;
};

export type OpenLoopExchange = {
  request?: { author: string; self: boolean; text: string; at: number };
  reply?: { text: string; at: number };
  mark?: number;
};

/** Marks an item as done with, or clears the mark. `thread` becomes the place of a posted item without a chat. */
export async function setOpenLoopHandled({ id, at }: Pick<OpenLoop, "id" | "at">, handled: boolean, thread?: string) {
  const response = await apiFetch(API_BASE + "/me/open-loops/handled", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    // The gateway requires `at`, and does not use it for a memory loop.
    body: JSON.stringify({ id, at: at ?? 0, handled, thread }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? "The request failed. Try again.");
  }
}

async function read<T>(path: string): Promise<T> {
  const response = await apiFetch(API_BASE + path, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("Open loops request failed");
  return response.json();
}

/** `questionCheck` is false when the gateway has no maintenance model: the list then has no questions. */
export const fetchOpenLoops = () => read<{ items: OpenLoop[]; questionCheck: boolean }>("/me/open-loops");
export const fetchOpenLoopExchange = (id: string) =>
  read<OpenLoopExchange>("/me/open-loops/exchange?id=" + encodeURIComponent(id));
