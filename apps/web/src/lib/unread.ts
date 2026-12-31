import { watchCached } from "../api/cache";
import { qualifiedAgentId } from "../api/gateway";
import type { Agent } from "../api/types";
import { activityAgentIds, agentActivity, openThreads, readHere, roomReadSince } from "./agent-activity";
import { agentsKey } from "./agent-list";
import { decodeRouteParam, mainChatReadingAgentId, stripBase } from "./path";
import { sidebarRooms, type SidebarRoom } from "./rooms";

/** Tabs, rows, tiles, group headers and the rail ask only this module which conversations are unread. */

/** The conversation on the screen: no `thread` is Main of the agent, or the log of the room. It gives no dot. */
export type Screen = { agentId?: string; roomId?: string; thread?: string };

/** The room list holds raw IDs and the gateway name. The thread list has qualified room IDs. */
const threadRoomId = (room: { id: string; gateway?: string }) => qualifiedAgentId(room.id, room.gateway);

/** What the URL names. It cannot tell an open Draft from Main or from the room. */
export function screenConversation(pathname: string, search: string): Screen {
  const thread = new URLSearchParams(search).get("thread") ?? undefined;
  const room = stripBase(pathname).match(/^\/rooms\/(?:([^/]+)\/)?([^/]+)$/);
  if (room) {
    const gateway = room[1] === undefined ? undefined : decodeRouteParam(room[1]);
    return { roomId: threadRoomId({ id: decodeRouteParam(room[2]), gateway }), thread };
  }
  const agentId = mainChatReadingAgentId(pathname, search);
  return agentId ? { agentId, thread } : {};
}

/** One conversation is unread: Main or a thread of an agent. */
export function conversationUnread(agentId: string, threadId?: string) {
  if (readHere(agentId, threadId ?? null)) return false;
  return threadId === undefined
    ? !!agentActivity(agentId)?.mainUnread
    : openThreads().items.some((thread) => thread.agentId === agentId && thread.id === threadId && thread.unread);
}

function unreadRoomThreads(roomId: string) {
  const { items, stamp } = openThreads();
  return items.filter((thread) => thread.roomId === roomId && thread.unread && !roomReadSince(roomId, thread.id, stamp));
}

/** `unread` of the room list: the room log. */
const unreadLog = (room: SidebarRoom) => room.unread && !roomReadSince(threadRoomId(room), undefined, room.readStamp ?? 0);

/** The room log (`unread` of the room list) or a thread of the room. */
export function roomConversationUnread(room: { id: string; gateway?: string }, threadId?: string) {
  if (threadId === undefined) return sidebarRooms().some((row) => row.id === room.id && row.gateway === room.gateway && unreadLog(row));
  return unreadRoomThreads(threadRoomId(room)).some((thread) => thread.id === threadId);
}

/** Whether a room thread works, from the answer that also gives its dot. Undefined without an item. */
export function roomThreadWorking(room: { id: string; gateway?: string }, threadId: string) {
  const roomId = threadRoomId(room);
  return openThreads().items.find((thread) => thread.roomId === roomId && thread.id === threadId)?.working;
}

/** Main of the agent is unread, for an agent whose threads have their own rows. */
export const mainChatUnread = (id: string, screen: Screen = {}) =>
  conversationUnread(id) && !(screen.agentId === id && !screen.thread);

/** The room log is unread, for a room whose threads have their own rows. */
export const roomLogUnread = (room: SidebarRoom, screen: Screen = {}) =>
  unreadLog(room) && !(screen.roomId === threadRoomId(room) && !screen.thread);

/**
 * Main or an open thread of the agent is unread. A gateway without `mainUnread` keeps the rule of the agent mark:
 * no dot while a run is live, or while the agent is open.
 */
export function agentUnread(id: string, screen: Screen = {}) {
  const entry = agentActivity(id);
  if (!entry) return false;
  const open = screen.agentId === id;
  const main = entry.mainUnread === undefined
    ? entry.unread && !entry.running && !open
    : conversationUnread(id) && !(open && !screen.thread);
  return main || openThreads().items.some((thread) => thread.agentId === id && thread.unread
    && !(open && screen.thread === thread.id) && !readHere(id, thread.id));
}

/** The room log or an open thread of the room is unread. */
export function roomUnread(room: SidebarRoom, screen: Screen = {}) {
  const id = threadRoomId(room);
  const open = screen.roomId === id;
  return roomLogUnread(room, screen)
    || unreadRoomThreads(id).some((thread) => !(open && screen.thread === thread.id));
}

/** For the dot on Chats. An agent that is hidden from the sidebar does not count, with its threads. */
export function anyAgentUnread(screen?: Screen) {
  const agents = watchCached<Agent[]>(agentsKey);
  // An agent that the list does not have can be a hidden one, so it gives no dot yet.
  const shown = new Set(agents?.filter((agent) => !agent.hiddenFromSidebar).map((agent) => agent.id));
  return activityAgentIds().some((id) => shown.has(id) && agentUnread(id, screen));
}
