import { closeThread, fetchThreads, reopenThread } from "../../api/durable";
import { setOpenLoopHandled, type OpenLoop } from "../../api/open-loops";
import { closeRoomThread, fetchRoomThreads, reopenRoomThread } from "../../api/rooms";

export type Closed = {
  text: "Thread closed" | "Marked handled";
  /** The items that leave the list. */
  left: OpenLoop[];
  undo: () => Promise<void>;
};

/** What the close of an item does to a chat: a thread closes, Main and a room stay as they are. */
export const closeWord = ({ place }: OpenLoop) => place.thread ? "Close thread" : "Mark handled";

const sameThread = (a: OpenLoop, b: OpenLoop) => !!a.place.thread && a.place.thread.id === b.place.thread?.id &&
  a.place.room?.id === b.place.room?.id && (!!a.place.room || a.agent.id === b.agent.id);

function threadApi({ agent, place }: OpenLoop) {
  const room = place.room;
  return room ? {
    list: () => fetchRoomThreads({ id: room.id }),
    close: (thread: { id: string; generation: number }) => closeRoomThread({ id: room.id }, thread),
    reopen: (id: string) => reopenRoomThread({ id: room.id }, id),
  } : {
    list: () => fetchThreads(agent.id),
    close: (thread: { id: string; generation: number }) => closeThread(agent.id, thread),
    reopen: (id: string) => reopenThread(agent.id, id),
  };
}

/**
 * Closes one item of the list: its thread while that is open, else it marks the item handled.
 * `held` is the list at the time of the close.
 */
export async function closeItem(item: OpenLoop, held: OpenLoop[]): Promise<Closed> {
  const together = held.filter((other) => sameThread(item, other));
  if (item.place.thread) {
    const threads = threadApi(item);
    const thread = (await threads.list()).find(({ id }) => id === item.place.thread!.id);
    if (!thread) throw new Error("Thread not found");
    if (!thread.closed) {
      await threads.close(thread);
      const left = [item, ...together.filter((other) => other.id !== item.id)];
      return { text: "Thread closed", left, undo: async () => {
        await threads.reopen(thread.id);
        // The close handled the questions of the thread. Older handled ones stay so.
        await Promise.all(left.filter(({ type }) => type === "question").map((other) => setOpenLoopHandled(other, false)));
      } };
    }
  }
  await setOpenLoopHandled(item, true);
  return { text: "Marked handled", left: [item], undo: () => setOpenLoopHandled(item, false) };
}
