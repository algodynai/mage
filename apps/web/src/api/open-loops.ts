import { API_BASE, apiFetch } from "./core";

export type OpenLoop = {
  id: string;
  type: "reply" | "run" | "thread";
  status: "new" | "working" | "quiet";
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

export const fetchOpenLoops = async () => (await read<{ items: OpenLoop[] }>("/me/open-loops")).items;
export const fetchOpenLoopExchange = (id: string) =>
  read<OpenLoopExchange>("/me/open-loops/exchange?id=" + encodeURIComponent(id));
