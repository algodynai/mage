/*
 * The one store of the sidebar items of extensions, for each account. The list, the group page and the item
 * page share it. docs/api.md "Sidebar items of extensions" describes the answer.
 */
import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import { API_BASE, apiFetch } from "../api/core";
import { useDurableMode } from "../api/durable-mode";
import { sidebarArrangement } from "./sidebar-arrangement";
import { capabilities } from "./capabilities";

export type ExtensionItem = {
  type: string;
  id: string;
  key: string;
  title: string;
  path: string;
  lastMessage?: string;
  activityAt?: number;
  unread?: boolean;
  working?: boolean;
  canRename?: boolean;
  actions?: { id: string; name: string; icon?: string; confirm?: string }[];
};
export type ExtensionAnswer = { id: string; name: string } & ({ status: "unavailable" } | {
  status: "ok";
  types: { id: string; name: string; icon: string }[];
  entries: { name: string; icon: string; path: string }[];
  items: ExtensionItem[];
});
export type AnsweredExtension = Extract<ExtensionAnswer, { status: "ok" }>;

type State = { owner: string; extensions?: ExtensionAnswer[]; failed: boolean };

const owner = () => capabilities.multiUser ? capabilities.user?.id : "local";
const [state, setState] = createSignal<State>();
const current = () => {
  const value = state();
  return value && value.owner === owner() ? value : undefined;
};

/** The last answer. A failed read keeps it. Undefined before the first answer. */
export const extensionAnswers = () => current()?.extensions;
export const extensionReadFailed = () => current()?.failed === true;
export const answeredExtensions = () => (extensionAnswers() ?? []).filter((entry) => entry.status === "ok");

export const extensionItemHref = (extension: string, type: string, id: string) =>
  `/items/${[extension, type, id].map(encodeURIComponent).join("/")}`;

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
    const { extensions } = await response.json() as { extensions: ExtensionAnswer[] };
    if (!Array.isArray(extensions)) throw new Error("Invalid items of extensions");
    await placeNewKeys(extensions);
    if (owner() === account) setState({ owner: account, extensions, failed: false });
  } catch {
    if (owner() === account) setState((previous) => ({
      owner: account, extensions: previous?.owner === account ? previous.extensions : undefined, failed: true,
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

/** Renames an item or runs one of its actions. Rejects with the error text of the gateway. */
export async function runExtensionAction(
  target: { extension: string; type: string; id: string } & ({ rename: string } | { action: string }),
) {
  try {
    const response = await apiFetch(`${API_BASE}/me/sidebar-extensions/action`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(target),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => undefined) as { error?: string } | undefined;
      throw new Error(body?.error ?? "The action failed.");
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
    const missing = extensionReadFailed() || extensionAnswers()?.some((entry) => entry.status === "unavailable");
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
