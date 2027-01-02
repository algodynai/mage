import { setImmediate } from "node:timers/promises";
import type { AgentConfig, ChatSearchHit, ChatSearchResult, ClosedChat } from "@mage/shared";
import { matchesName, nameWords } from "@mage/shared/name-match";
import { durableModeFor } from "../durable-mode/resolve.js";
import { isFeedMessage, searchFeedMessages } from "../durable/feed-projection.js";
import type { DurableWeb } from "../durable/web.js";
import type { ThreadItems } from "../extensions/sidebar.js";
import { logError } from "../logging.js";
import type { RoomStore, RoomSummary } from "../rooms/store.js";
import { resolveAvatarForApi } from "./agent-avatar.js";

const LIMIT = 50;

/**
 * Searches the conversations of this gateway that the caller can read: the Main chat and the threads of each agent,
 * and the rooms and room threads. It creates no store and changes no read mark.
 */
export async function searchChats({ query, userId, agents, durableWeb, rooms, threadItems, signal }: {
  query: string;
  userId: string | undefined;
  /** The agents that the caller can see. */
  agents: AgentConfig[];
  durableWeb: DurableWeb;
  /** Absent when the caller cannot use rooms. */
  rooms?: RoomStore;
  /** The hidden threads that the search covers, and what they show as. */
  threadItems(userId: string): Promise<ThreadItems>;
  signal?: AbortSignal;
}): Promise<ChatSearchResult> {
  if (!query.trim()) return { items: [], capped: false, closedChats: [] };
  const principal = userId ?? "local";
  // One more than the answer holds, so that `capped` is known.
  const limit = LIMIT + 1;
  const hits: ChatSearchHit[] = [];
  const roomHits: (ChatSearchHit & { kind: "room" })[] = [];
  const closedChats: ClosedChat[] = [];
  const closedRoomChats: (ClosedChat & { kind: "room" })[] = [];
  const items = await threadItems(principal);

  async function searchAgent(agent: AgentConfig) {
    if (!await durableModeFor(userId, agent)) return;
    const host = await durableWeb.existingHost(agent);
    if (!host || signal?.aborted) return;
    const avatar = resolveAvatarForApi(agent);
    const found = await host.chatSearch(principal, principal, query, limit, items.get(agent.id), signal);
    const chat = { kind: "chat" as const, agentId: agent.id, agentName: agent.name, ...(avatar && { avatar }) };
    hits.push(...found.hits.map((hit) => ({ ...hit, ...chat })));
    closedChats.push(...found.closed.map((thread) => ({ ...thread, ...chat })));
  }

  const words = nameWords(query);

  async function searchRoom(store: RoomStore, room: RoomSummary) {
    for (const thread of [undefined, ...store.threads(room.id)]) {
      // A room log read is synchronous. Give an abort and other requests a turn.
      await setImmediate();
      if (signal?.aborted) return;
      // The window reads the log and leaves the read mark of the user as it is.
      const items = store.window(room.id, Infinity, undefined, thread?.id)!.items.filter(isFeedMessage);
      const senders = new Map(items.map((item) => [item.id, item.sender ?? ""]));
      roomHits.push(...searchFeedMessages(items, query, limit).map((hit) => ({
        ...hit, kind: "room" as const, roomId: room.id, roomName: room.name, sender: senders.get(hit.id)!,
        ...(thread && { threadId: thread.id, threadTitle: thread.title }),
      })));
      const newest = items.at(-1);
      if (thread?.closed && newest && matchesName(thread.title, words)) closedRoomChats.push({
        kind: "room", roomId: room.id, roomName: room.name, threadId: thread.id, title: thread.title,
        messageId: newest.id, lastMessageAt: newest.timestamp,
      });
    }
  }

  for (const agent of agents) {
    if (signal?.aborted) break;
    await searchAgent(agent).catch((error: unknown) => logError("Chat search could not read an agent", error, { agentId: agent.id }));
  }
  if (rooms && !signal?.aborted) {
    const listed = await rooms.listAccessibleRooms(principal, {
      onUnreadable: (roomId, error) => logError("Chat search could not read a room", error, { roomId }),
    });
    for (const room of listed) {
      if (signal?.aborted) break;
      await searchRoom(rooms, room).catch((error: unknown) => logError("Chat search could not read a room", error, { roomId: room.id }));
    }
    // An aborted request has no reader, so it needs no more checks.
    if (signal?.aborted) return { items: [], capped: false, closedChats: [] };
    // Access can end while the search reads, so check it just before the answer.
    const readable = (roomId: string) => rooms.mayAccess(roomId, principal) && !rooms.isArchived(roomId);
    hits.push(...roomHits.filter(({ roomId }) => readable(roomId)));
    closedChats.push(...closedRoomChats.filter(({ roomId }) => readable(roomId)));
  }
  hits.sort((a, b) => b.timestamp - a.timestamp);
  // Newest first. A chat without a message goes last.
  closedChats.sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
  return { items: hits.slice(0, LIMIT), capped: hits.length > LIMIT, closedChats: closedChats.slice(0, LIMIT) };
}
