import { activityExcerpt } from "../durable/feed.js";
import { projectRoomMessage } from "../rooms/projection.js";
import type { RoomStore } from "../rooms/store.js";
import { logError } from "../logging.js";
import { unreadRoomMessage } from "./unread.js";

/** The last message of a thread for the sidebar, from the text that the room feed shows for it. */
function lastMessage(rooms: RoomStore, threadId: string, userId: string) {
  const row = rooms.lastThreadMessage(threadId);
  if (!row) return {};
  const excerpt = activityExcerpt(projectRoomMessage(row).text);
  // A "user" row with an agent ID is a post of an agent.
  const own = row.authorKind === "user" && row.authorId === userId && !row.agentId;
  return excerpt ? { excerpt, ...(own && { ownExcerpt: true as const }) } : {};
}

/**
 * The open threads of each live room that `userId` can open, for the sidebar. It reads the room state of the user and
 * never sets it. No thread is unread for a message from before `since`, the baseline of this list.
 */
export async function openRoomThreads(rooms: RoomStore | undefined, userId: string, since: number) {
  if (!rooms) return [];
  const accessible = await rooms.listAccessibleRooms(userId, {
    onUnreadable: (roomId, error) => logError("Could not read room for the sidebar", error, { roomId }),
  });
  // No wait from here: the access checks hold for the answer.
  return accessible.filter(({ id }) => !rooms.isArchived(id) && rooms.mayAccess(id, userId)).flatMap(({ id: roomId }) => {
    const baseline = rooms.threadBaselineAt(roomId, userId);
    return rooms.openThreads(roomId).map(({ id, title, lastActivityAt, working }) => ({
      id, roomId, title, lastActivityAt, working,
      ...lastMessage(rooms, id, userId),
      unread: !working && baseline !== undefined && unreadRoomMessage(
        rooms.newestUnreadable(id, userId), rooms.threadReadSeq(id, userId), Math.max(baseline, since)),
    }));
  });
}
