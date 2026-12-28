import { API_BASE, apiFetch } from "./core";

export type OpenLoop = {
  id: string;
  type: "question" | "reply" | "run" | "thread";
  status: "waiting" | "new" | "working" | "quiet";
  /** YYYY-MM-DD, only on a question. */
  due?: string;
  agent: { id: string; name: string; avatar?: string };
  place: {
    kind: "main" | "thread" | "room" | "room-thread";
    room?: { id: string; name: string };
    thread?: { id: string; title: string };
  };
  text: string;
  at: number;
  href: string;
};

export type OpenLoopExchange = {
  request?: { author: string; self: boolean; text: string; at: number };
  reply?: { text: string; at: number };
  mark?: number;
};

async function read<T>(path: string): Promise<T> {
  const response = await apiFetch(API_BASE + path, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("Open loops request failed");
  return response.json();
}

/** `questionCheck` is false when the gateway has no maintenance model: the list then has no questions. */
export const fetchOpenLoops = () => read<{ items: OpenLoop[]; questionCheck: boolean }>("/me/open-loops");
export const fetchOpenLoopExchange = (id: string) =>
  read<OpenLoopExchange>("/me/open-loops/exchange?id=" + encodeURIComponent(id));
