/* Starts, renames, closes and reopens a thread of an agent or a room, on any gateway. */
import { peekCached, putCached } from "../../api/cache";
import type { OpenThread } from "../../lib/agent-activity";
import { rawAgentId, type GatewayName } from "../../api/gateway";
import { namesSentence } from "../../lib/names-sentence";
import { roomHref } from "../../api/rooms";
import { restoreKey, type Arrangement } from "../../lib/arrangement";
import { putAtTopOfGroup, sidebarArrangement } from "../../lib/sidebar-arrangement";
import { showToast } from "../../lib/toast";
import { roomThreadApi } from "../rooms/room-threads";
import { durableThreadApi, type ThreadRow } from "./thread-scope";

/** The agent or room of a thread. A linked gateway's agent and room IDs are qualified. */
export type ThreadOwner = { gateway?: GatewayName } &
  ({ agentId: string; roomId?: undefined } | { roomId: string; agentId?: undefined });

/** A thread of an agent or of a room. */
export type ThreadTarget = { id: string; gateway?: GatewayName } &
  ({ agentId: string; agentName: string; roomId?: undefined } | { roomId: string; agentId?: undefined; agentName?: undefined });

/** `conversation` is the agent ID or the room href: the key of the thread list of a page. */
export type ThreadChange = { conversation: string; id: string } & (
  /** `kept`: the gateway refused the close, or it failed. */
  | { state: "started" | "renamed"; thread: ThreadRow }
  | { state: "closing" | "kept" }
  | { state: "closed"; thread: ThreadRow; fromHeader?: boolean }
  | { state: "reopened"; thread: ThreadRow; open: boolean });

/** A page answers true when the closed thread was on its screen. */
type Listener = (change: ThreadChange) => boolean | void;
const listeners = new Set<Listener>();
export function onThreadChange(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const publish = (change: ThreadChange) => [...listeners].map((listener) => listener(change)).includes(true);

function scopeOf(target: ThreadOwner) {
  if (target.agentId !== undefined) return { api: durableThreadApi, conversation: target.agentId };
  const room = { id: rawAgentId(target.roomId, target.gateway), gateway: target.gateway };
  return { api: roomThreadApi(room, () => true, () => false), conversation: roomHref(room) };
}

/** The sidebar key of docs/api.md: raw IDs, and an empty gateway for this one. */
export function threadKey(thread: { id: string; agentId?: string; roomId?: string; gateway?: GatewayName }) {
  const owner = thread.agentId !== undefined ? "agent" : "room";
  const ownerId = rawAgentId(thread.agentId ?? thread.roomId!, thread.gateway);
  return "thread/" + [thread.gateway ?? "", owner, ownerId, thread.id].map(encodeURIComponent).join("/");
}

/**
 * The open threads of the last answers, for each account. Its store is the key: a source can leave the page
 * with the phone sidebar, and the next one must know which threads closed since then.
 */
export const seenThreads = new WeakMap<object, Map<string, OpenThread>>();

const reason = (error: unknown) => error instanceof Error ? error.message : "The thread could not be updated.";

const closing = new Set<string>();

let starting = false;
let started: string | undefined;

/** True once, for the page of a thread that this app just started: its composer then takes the focus. */
export function takeStartedThread(id: string) {
  if (started !== id) return false;
  started = undefined;
  return true;
}

/**
 * Creates a thread and opens its page. With `group`, its item is first in that group. A call while a start
 * runs does nothing.
 */
export async function startThread(owner: ThreadOwner, { group, open }: { group?: string; open: (href: string) => void }) {
  if (starting) return;
  starting = true;
  try {
    const { api, conversation } = scopeOf(owner);
    const thread = await api.start(conversation);
    // Before the address changes: the room page leaves a thread that its list does not have.
    publish({ conversation, id: thread.id, state: "started", thread });
    if (group) void putAtTopOfGroup(threadKey({ ...owner, id: thread.id }), group, "the new thread");
    started = thread.id;
    const page = owner.agentId !== undefined ? `/chat/${encodeURIComponent(owner.agentId)}` : conversation;
    open(page + "?" + new URLSearchParams({ thread: thread.id }));
  } catch (error) {
    showToast(reason(error), "error", { announce: true });
  } finally {
    starting = false;
  }
}

/** A failed rename says why, and the name stays. */
export async function renameThread(target: { id: string } & ThreadOwner, title: string) {
  const { api, conversation } = scopeOf(target);
  try {
    const thread = await api.rename!(conversation, target.id, title);
    publish({ conversation, id: target.id, state: "renamed", thread });
  } catch (error) {
    showToast(reason(error), "error", { announce: true });
  }
}

/** True after the gateway closed the thread. A message then says so, with Undo. */
export async function closeThreadWithUndo(target: ThreadTarget, options?: { fromHeader?: boolean }) {
  const key = threadKey(target);
  if (closing.has(key)) return false;
  closing.add(key);
  const { api, conversation } = scopeOf(target);
  const about = { conversation, id: target.id };
  let thread: ThreadRow | undefined;
  try {
    thread = (await api.list(conversation)).find((row) => row.id === target.id);
    if (!thread || thread.closed) return false;
    publish({ ...about, state: "closing" });
    // The key loses its place soon after the close. A page can close a thread before the sidebar read the
    // arrangement, and an arrangement that was not read must never be saved: it has no groups.
    const store = sidebarArrangement();
    const before = await store.answer().then(() => store.current().arrangement, () => undefined);
    const closed = await api.close(conversation, thread);
    const onScreen = publish({ ...about, state: "closed", thread: closed, fromHeader: options?.fromHeader });
    const rows = await api.list(conversation).catch(() => api.list(conversation)).catch(() => undefined);
    const cacheKey = api.cacheKey?.(conversation);
    const cached = cacheKey ? peekCached<ThreadRow[]>(cacheKey) : undefined;
    // Only this thread: a later close can be in the cache already, and this list can be older.
    if (rows && cached) putCached(cacheKey!, cached.flatMap((row) => row.id !== target.id ? [row] : rows.filter(({ id }) => id === row.id)));
    // The gateway deletes an agent thread that never got a message.
    const deleted = !!rows && !rows.some((row) => row.id === target.id);
    showToast(`Closed “${thread.title}”`, "info", { notice: deleted ? {} : {
      label: "Undo",
      run: () => void reopen(target, thread!.title, before, onScreen),
    } });
    return true;
  } catch (error) {
    publish({ ...about, state: "kept" });
    showToast(await refusal(error, target, thread), "error", { announce: true });
    return false;
  } finally {
    closing.delete(key);
  }
}

/** A 409 has two causes: the thread works, or its generation changed since the read. */
async function refusal(error: unknown, target: ThreadTarget, sent: ThreadRow | undefined) {
  if (!sent || !(error instanceof Error && "status" in error && error.status === 409)) return reason(error);
  const { api, conversation } = scopeOf(target);
  const now = (await api.list(conversation).catch(() => [])).find((row) => row.id === sent.id);
  if (!now || now.generation !== sent.generation) return reason(error);
  const names = target.agentId !== undefined ? [target.agentName] : (now.workingAgents ?? []).map((agent) => agent.name);
  return `Stop ${names.length ? namesSentence(names) : "the agents"} before closing this thread`;
}

async function reopen(target: ThreadTarget, title: string, before: Arrangement | undefined, open: boolean) {
  const { api, conversation } = scopeOf(target);
  try {
    const thread = await api.reopen(conversation, target.id);
    const store = sidebarArrangement();
    const key = threadKey(target);
    // An activity answer from before the reopen must not take the place away again.
    seenThreads.get(store)?.delete(key);
    // Before the next activity answer draws the row, so that it does not jump from the top.
    const error = `Couldn't put ${title} back at its place.`;
    if (before) void store.change((current) => restoreKey(current, before, key), { message: `${title} is back.`, error, movedId: key })
      .then((saved) => { if (!saved) showToast(error, "error", { announce: true }); });
    publish({ conversation, id: target.id, state: "reopened", thread, open });
  } catch (error) {
    showToast(reason(error), "error", { announce: true });
  }
}
