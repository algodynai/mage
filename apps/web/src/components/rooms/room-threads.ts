import { closeRoomThread, fetchRoomThreads, renameRoomThread, reopenRoomThread, startRoomThread, type RoomRef } from "../../api/rooms";
import { roomConversationUnread, roomThreadWorking } from "../../lib/unread";
import type { ThreadApi } from "../chat/thread-scope";

/**
 * Room threads on the shared thread bar: a "Room" first tab, no delete or reorder
 * (the gateway has neither). The bar's key is ignored because one room view serves one room.
 */
export function roomThreadApi(room: RoomRef, canStart: () => boolean, canRename: () => boolean): ThreadApi {
  return {
    rootLabel: "Room",
    tablistLabel: "Room and threads",
    unread: (_key, threadId) => roomConversationUnread(room, threadId),
    workingSource: "room",
    listedWorking: (threadId) => roomThreadWorking(room, threadId),
    allThreadsInMenu: true,
    canStart,
    canRename,
    rename: (_key, id, title) => renameRoomThread(room, id, title),
    list: () => fetchRoomThreads(room),
    start: (_key, messageId) => startRoomThread(room, messageId),
    close: (_key, thread) => closeRoomThread(room, thread),
    reopen: (_key, id) => reopenRoomThread(room, id),
  };
}
