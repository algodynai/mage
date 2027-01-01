/*
 * The one store of the sidebar items of extensions, for each account. The list, the group page and the item
 * page share it. docs/api.md "Sidebar items of extensions" describes the answer.
 */
import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import { API_BASE, apiFetch } from "../api/core";
import { useDurableMode } from "../api/durable-mode";
import { gatewayApiPath } from "../api/gateway";
import { linkedAway } from "../api/rooms";
import { sidebarArrangement } from "./sidebar-arrangement";
import { capabilities } from "./capabilities";

export type ExtensionItem = {
  type: string;
  id: string;
  key: string;
  title: string;
  /** An item has exactly one of `path`, a page of the extension, and `thread`, a chat. */
  path?: string;
  thread?: { agentId: string; id: string; role?: string; panel?: { name: string; icon: string; path: string } };
  lastMessage?: string;
  activityAt?: number;
  unread?: boolean;
  working?: boolean;
  /** The text of a question that waits for the person. */
  question?: string;
  tasks?: { done: number; total: number };
  /** The running workers of the thread. */
  workers?: number;
  /** When the newest finished reply of the thread started and ended. */
  reply?: { startedAt: number; finishedAt: number };
  canRename?: boolean;
  actions?: { id: string; name: string; icon?: string; confirm?: string }[];
};
/** `gateway` is the name of the linked gateway. A local extension has none. */
export type ExtensionAnswer = { id: string; name: string; gateway?: string } & ({ status: "unavailable" } | {
  status: "ok";
  /** The person can start a project on this gateway. Only `projects` gives it. */
  newProject?: boolean;
  types: { id: string; name: string; icon: string }[];
  entries: { name: string; icon: string; path: string }[];
  items: ExtensionItem[];
});
export type AnsweredExtension = Extract<ExtensionAnswer, { status: "ok" }>;
type LinkedAnswer = { gateway: string } & ({ status: "unavailable" } | { status: "ok"; extensions: ExtensionAnswer[] });

/** `away` has the linked gateways that did not answer. */
type State = { owner: string; extensions?: ExtensionAnswer[]; away: string[]; failed: boolean };

const owner = () => capabilities.multiUser ? capabilities.user?.id : "local";
const [state, setState] = createSignal<State>();
const current = () => {
  const value = state();
  return value && value.owner === owner() ? value : undefined;
};

/** The last answer. A failed read keeps it. Undefined before the first answer. */
export const extensionAnswers = () => current()?.extensions;
export const extensionReadFailed = () => current()?.failed === true;
export const awayGateways = () => current()?.away ?? [];
export const answeredExtensions = () => (extensionAnswers() ?? []).filter((entry) => entry.status === "ok");

/** The item that is this thread of the agent, for example the project of a chat. */
export const findThreadItem = (agentId: string | undefined, threadId: string | undefined) =>
  threadId === undefined ? undefined : answeredExtensions().flatMap((extension) => extension.items)
    .find((item) => item.thread?.agentId === agentId && item.thread?.id === threadId);

/** The extension of an item that a read gave. */
export const itemExtension = (item: ExtensionItem) => answeredExtensions().find((extension) => extension.items.includes(item))!;

/**
 * The last read said nothing about this extension, because it or its gateway missed. An open page of one of its items
 * stays then, so the person keeps what they see and typed.
 */
export const extensionMissedRead = (extension: { gateway?: string; id: string }) =>
  (extension.gateway !== undefined && awayGateways().includes(extension.gateway)) ||
  !!extensionAnswers()?.some((entry) => entry.gateway === extension.gateway && entry.id === extension.id && entry.status === "unavailable");

/** The address of an item: its chat, or else its page next to the sidebar. */
export const extensionItemHref = (extension: string, { type, id, thread }: Pick<ExtensionItem, "type" | "id" | "thread">, gateway?: string) =>
  thread ? `/chat/${encodeURIComponent(thread.agentId)}?thread=${encodeURIComponent(thread.id)}`
    : `/items/${[...(gateway === undefined ? [] : [gateway]), extension, type, id].map(encodeURIComponent).join("/")}`;

/** A key without a place would show at the top, then jump. So the order is read again before such a key shows. */
async function placeNewKeys(extensions: ExtensionAnswer[]) {
  const store = sidebarArrangement();
  const { items, pinned, groups } = store.current().arrangement;
  const placed = new Set([...items, ...pinned, ...groups.flatMap((group) => group.items)]);
  const unplaced = extensions.some((entry) => entry.status === "ok" && entry.items.some(({ key }) => !placed.has(key)));
  // Without this read, the list reads the order again by itself.
  if (unplaced) await store.read().catch(() => {});
}

async function readOnce(account: string) {
  try {
    const response = await apiFetch(`${API_BASE}/me/sidebar-extensions`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error("Unable to load the items of extensions");
    const { extensions: local, linked = [] } = await response.json() as { extensions: ExtensionAnswer[]; linked?: LinkedAnswer[] };
    if (!Array.isArray(local)) throw new Error("Invalid items of extensions");
    // An extension is a gateway and an ID. The local ones come first.
    const extensions = [...local, ...linked.flatMap((answer) => answer.status === "ok"
      ? answer.extensions.map((extension) => ({ ...extension, gateway: answer.gateway })) : [])];
    await placeNewKeys(extensions);
    const away = linked.flatMap((answer) => answer.status === "ok" ? [] : [answer.gateway]);
    const next = { owner: account, extensions, away, failed: false };
    // An equal answer keeps the last one, so an open menu keeps its focus.
    if (owner() === account) setState((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
  } catch {
    if (owner() === account) setState((previous) => ({
      owner: account, extensions: previous?.owner === account ? previous.extensions : undefined,
      away: previous?.owner === account ? previous.away : [], failed: true,
    }));
  }
}

let reading: { owner: string; done: Promise<void>; next?: Promise<void> } | undefined;

/** One read at a time. A call during a read gives one more read after it, which starts after the call. */
export function readExtensionItems(): Promise<void> {
  const account = owner();
  if (!account) return Promise.resolve();
  if (reading?.owner === account) {
    return reading.next ??= reading.done.then(() => owner() === account ? readExtensionItems() : undefined);
  }
  const done = readOnce(account).finally(() => { if (reading?.done === done) reading = undefined; });
  reading = { owner: account, done };
  return done;
}

/** A run of an agent started or ended. Only an agent with a thread item changes what the items show. */
export function noteAgentActivity(agentId: string) {
  if (document.hidden || !watchers.size) return;
  if (answeredExtensions().some((extension) => extension.items.some((item) => item.thread?.agentId === agentId))) {
    void readExtensionItems();
  }
}

/**
 * Renames an item or runs one of its actions, on the gateway of the item. Rejects with a text that is ready
 * to show: the text of the extension, or a sentence of the app. It never rejects with a code.
 */
export async function runExtensionAction(
  { gateway, ...target }: { gateway?: string; extension: string; type: string; id: string } & ({ rename: string } | { action: string }),
) {
  const silent = gateway === undefined ? "The action failed." : `The gateway “${gateway}” did not answer.`;
  try {
    const response = await apiFetch(gatewayApiPath(gateway, "/api/me/sidebar-extensions/action"), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(target),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => { throw new Error(silent); });
    if (!response.ok) {
      const { error } = await response.json().catch(() => ({})) as { error?: string };
      if (error && linkedAway.includes(error)) throw new Error(silent);
      // The relay also answers with codes, which are words joined by "_". A local text shows as it is.
      const code = gateway !== undefined && /^[a-z0-9]+(_[a-z0-9]+)+$/.test(error ?? "");
      throw new Error(error && !code ? error : "The action failed.");
    }
  } finally {
    void readExtensionItems();
  }
}

/** The list and the item page that are on screen. They share one set of listeners and one timer. */
const watchers = new Set<() => boolean>();
let stop: (() => void) | undefined;
const onScreen = () => [...watchers].some((visible) => visible());

function start() {
  const refresh = () => { if (!document.hidden && watchers.size) void readExtensionItems(); };
  const timer = window.setInterval(() => {
    // A linked gateway can go away without a message, so its items are read again while it has any.
    const missing = extensionReadFailed() || awayGateways().length > 0 ||
      extensionAnswers()?.some((entry) => entry.gateway !== undefined || entry.status === "unavailable");
    if (missing && onScreen()) refresh();
  }, 15_000);
  window.addEventListener("focus", refresh);
  window.addEventListener("sidebar-changed", refresh);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    clearInterval(timer);
    window.removeEventListener("focus", refresh);
    window.removeEventListener("sidebar-changed", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}

/** Reads the items and follows changes while the caller is on the page. No read with Natural conversations off. */
export function watchExtensionItems(visible: () => boolean) {
  const durable = useDurableMode();
  createEffect(() => {
    if (!durable() || !owner()) return;
    const watcher = () => visible();
    watchers.add(watcher);
    stop ??= start();
    untrack(() => void readExtensionItems());
    onCleanup(() => {
      watchers.delete(watcher);
      if (watchers.size) return;
      stop?.();
      stop = undefined;
    });
  });
}

export function resetExtensionItemsForTests() {
  setState(undefined);
  reading = undefined;
  watchers.clear();
  stop?.();
  stop = undefined;
}
