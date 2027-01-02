/*
 * The one store of the sidebar items of extensions, for each account. The list, the group page and the item
 * page share it. docs/api.md "Sidebar items of extensions" describes the answer.
 */
import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import type { ChatSearchItem } from "@mage/shared/types";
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
  /** An item has exactly one of `path`, a page of the extension, `thread`, a chat, and `list`. */
  path?: string;
  thread?: { agentId: string; id: string; role?: string; panel?: { name: string; icon: string; path: string } };
  /** A type ID: the item opens the list of all items of this type, on all gateways. */
  list?: string;
  lastMessage?: string;
  activityAt?: number;
  unread?: boolean;
  working?: boolean;
  /** The text of a question that waits for the person. */
  question?: string;
  tasks?: { done: number; total: number };
  /** Short labels at the end of the row on the page of a list. */
  pills?: { icon: string; text: string }[];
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

/** A list item of one gateway, with the types of its extension. */
export type ExtensionList = { gateway?: string; extension: string; item: ExtensionItem; types: AnsweredExtension["types"] };

/** `away` has the linked gateways that did not answer. `lists` also keeps the lists that the last read missed. */
type State = { owner: string; extensions?: ExtensionAnswer[]; lists?: ExtensionList[]; away: string[]; failed: boolean };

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
/** The lists of all gateways, the local ones first. */
export const extensionLists = () => current()?.lists ?? [];
export const answeredExtensions = () => (extensionAnswers() ?? []).filter((entry) => entry.status === "ok");

/** The archived items that the person opened from the palette. No sidebar answer has them. */
const [archived, setArchived] = createSignal<{ owner: string; extensions: AnsweredExtension[] }>();
const archivedExtensions = () => {
  const value = archived();
  return value && value.owner === owner() ? value.extensions : [];
};

/** Keeps an archived item for this account, so that its chat shows as the item. */
export function rememberArchivedItem(
  { gateway, agentId, threadId }: { gateway?: string; agentId: string; threadId: string },
  { extension, type, id, title, role, panel }: ChatSearchItem,
) {
  const account = owner();
  if (!account) return;
  const key = ["ext", ...[gateway ?? "", extension, type.id, id].map(encodeURIComponent)].join("/");
  const item: ExtensionItem = { type: type.id, id, key, title, thread: { agentId, id: threadId, role, panel } };
  const kept = untrack(archivedExtensions).filter((entry) => entry.items[0]!.key !== key);
  setArchived({ owner: account, extensions: [
    ...kept, { id: extension, name: extension, gateway, status: "ok", types: [type], entries: [], items: [item] },
  ] });
}

/** The extensions of the last answer, and then the archived items. */
const itemSources = () => [...answeredExtensions(), ...archivedExtensions()];

/** The item that is this thread of the agent, for example the project of a chat. */
export const findThreadItem = (agentId: string | undefined, threadId: string | undefined) =>
  threadId === undefined ? undefined : itemSources().flatMap((extension) => extension.items)
    .find((item) => item.thread?.agentId === agentId && item.thread?.id === threadId);

/** The extension of an item that `findThreadItem` gave. */
export const itemExtension = (item: ExtensionItem) => itemSources().find((extension) => extension.items.includes(item))!;

/**
 * The last read said nothing about this extension, because it or its gateway missed. An open page of one of its items
 * stays then, so the person keeps what they see and typed.
 */
export const extensionMissedRead = (extension: { gateway?: string; id: string }) =>
  missed(extension, awayGateways(), extensionAnswers() ?? []);

const missed = ({ gateway, id }: { gateway?: string; id: string }, away: string[], answers: ExtensionAnswer[]) =>
  (gateway !== undefined && away.includes(gateway)) ||
  answers.some((entry) => entry.gateway === gateway && entry.id === id && entry.status === "unavailable");

function listsOf(extensions: ExtensionAnswer[], away: string[], previous: ExtensionList[]): ExtensionList[] {
  const answered = extensions.flatMap((entry) => entry.status !== "ok" ? [] : entry.items
    .filter((item) => item.list !== undefined)
    .map((item) => ({ gateway: entry.gateway, extension: entry.id, item, types: entry.types })));
  const kept = previous.filter((list) => missed({ gateway: list.gateway, id: list.extension }, away, extensions));
  return [...answered, ...kept].sort((a, b) => Number(a.gateway !== undefined) - Number(b.gateway !== undefined));
}

/** The items that the list of this type has: those of the extension on all gateways. */
export const listedItems = (extension: string, type: string) => answeredExtensions()
  .filter((entry) => entry.id === extension)
  .flatMap((entry) => entry.items.filter((item) => item.type === type && item.list === undefined)
    .map((item) => ({ extension: entry, item })));

/** The address of an item: its chat, or else its page next to the sidebar. A list has one address for all gateways. */
export const extensionItemHref = (extension: string, { type, id, thread, list }: Pick<ExtensionItem, "type" | "id" | "thread" | "list">, gateway?: string) =>
  thread ? `/chat/${encodeURIComponent(thread.agentId)}?thread=${encodeURIComponent(thread.id)}`
    : `/items/${[...(gateway === undefined || list !== undefined ? [] : [gateway]), extension, type, id].map(encodeURIComponent).join("/")}`;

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
    // An equal answer keeps the last one, so an open menu keeps its focus.
    if (owner() === account) setState((previous) => {
      const lists = listsOf(extensions, away, previous?.owner === account ? previous.lists ?? [] : []);
      const next = { owner: account, extensions, lists, away, failed: false };
      return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
    });
  } catch {
    if (owner() === account) setState((previous) => ({
      owner: account, extensions: previous?.owner === account ? previous.extensions : undefined,
      lists: previous?.owner === account ? previous.lists : undefined,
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
  setArchived(undefined);
  reading = undefined;
  watchers.clear();
  stop?.();
  stop = undefined;
}
