import type { Answered } from "@mage/shared/types";
import { apiFetch } from "./core";
import { gatewayApiPath, rawAgentId, type GatewayName } from "./gateway";

export type OpenLoop = {
  id: string;
  type: "question" | "loop" | "reply" | "run" | "thread";
  status: "waiting" | "new" | "working" | "quiet";
  /** YYYY-MM-DD, only on a question or a waiting memory loop. */
  due?: string;
  /** Only on a waiting item. An older linked gateway sends none. */
  read?: boolean;
  /** Only on a waiting item: its text has a page with a button. */
  page?: boolean;
  agent: { id: string; name: string; avatar?: string };
  place: {
    kind: "main" | "thread" | "room" | "room-thread" | "none" | "memory";
    /** Only on a memory loop: where `href` goes. */
    opens?: "chat" | "room" | "runs";
    room?: { id: string; name: string };
    /** `hidden`: no thread list shows it, so the page does not close it. */
    thread?: { id: string; title: string; hidden?: boolean };
  };
  text: string;
  /** Absent only on a memory loop without a stored date. */
  at?: number;
  href: string;
  /** The linked gateway that owns the item. Its item, agent and room IDs end with `@<name>`, its calls take them raw. */
  gateway?: string;
  /** The last two only on a posted item. */
  source?: { url: string; title?: string };
  key?: string;
};

/** An item that an agent or its memory keeper closed in the last 7 days. */
export type ClosedLoop = Pick<OpenLoop, "agent" | "place" | "text" | "href" | "source" | "gateway"> & {
  /** The ID that the item has when it is open. */
  id: string;
  type: "question" | "loop" | "thread";
  closed: { at: number; by: "agent" | "keeper"; reason?: string; unanswered: boolean };
};

export type OpenLoopExchange = {
  request?: { author: string; self: boolean; text: string; at: number };
  /** `message` is the reply in the chat or room feed, whose page takes an answer. A posted item has none. */
  reply?: { text: string; at: number; message?: string; answered?: Answered };
  mark?: number;
  /** Only of a posted item, with its raw IDs. An older linked gateway sends none. */
  place?: { kind: OpenLoop["place"]["kind"]; room?: string; thread?: string };
};

const path = (gateway: GatewayName, suffix: string) => gatewayApiPath(gateway, "/api/me/open-loops" + suffix);

/** The relay code, when it says that the linked gateway does not answer. */
const away = (code: unknown) => code === "gateway_offline" || code === "remote_timeout" ? code : undefined;

/** Marks an item as done with, or clears the mark. `thread` becomes the place of a posted item without a chat. */
export async function setOpenLoopHandled(
  { id, at, gateway }: Pick<OpenLoop, "id" | "at" | "gateway">, handled: boolean, thread?: string,
  /** The mark follows a reply: a loop that had a close-or-keep question stays open. */
  reply?: boolean,
) {
  const response = await apiFetch(path(gateway, "/handled"), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    // The gateway requires `at`, and does not use it for a memory loop.
    body: JSON.stringify({ id: rawAgentId(id, gateway), at: at ?? 0, handled, thread, reply }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? "The request failed. Try again.");
  }
}

/** Marks a waiting loop as read or unread. `text` is the text that the user saw. */
export async function setOpenLoopRead({ id, text, gateway }: Pick<OpenLoop, "id" | "text" | "gateway">, read: boolean) {
  const response = await apiFetch(path(gateway, "/read"), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: rawAgentId(id, gateway), text, read }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? "The request failed. Try again.");
  }
}

/** A failure holds the status and the error code of the answer. */
async function read<T>(url: string): Promise<T> {
  const response = await apiFetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    const { error: code } = await response.json().catch(() => ({})) as { error?: string };
    throw Object.assign(new Error(away(code) ?? "Open loops request failed"), { status: response.status, code });
  }
  return response.json();
}

/** `questionCheck` is false when the gateway has no maintenance model: the list then has no questions. */
export type OpenLoopList = { items: OpenLoop[]; closed?: ClosedLoop[]; questionCheck: boolean };
export async function fetchOpenLoops(gateway?: string) {
  const list = await read<OpenLoopList>(path(gateway, ""));
  if (!Array.isArray(list?.items)) throw new Error("Invalid Open loops list");
  return list;
}
export const fetchOpenLoopExchange = ({ id, gateway }: Pick<OpenLoop, "id" | "gateway">) =>
  read<OpenLoopExchange>(path(gateway, "/exchange?id=" + encodeURIComponent(rawAgentId(id, gateway))));
