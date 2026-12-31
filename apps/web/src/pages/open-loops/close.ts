import { closeThread, fetchThreads, reopenThread } from "../../api/durable";
import { setOpenLoopHandled, type ClosedLoop, type OpenLoop } from "../../api/open-loops";
import { closeRoomThread, fetchRoomThreads, reopenRoomThread } from "../../api/rooms";
import { at, roomOf } from "./linked";

export type Closed = {
  text: "Thread closed" | "Marked handled" | "Loop closed";
  /** What the row says before it leaves. It comes from the result: the list can be older than the thread. */
  word: "Closed" | "Handled";
  /** The items that leave the list. */
  left: OpenLoop[];
  undo: () => Promise<void>;
};

/** A hidden thread is in no thread list, and the close of an item never closes it. */
const closes = ({ place }: OpenLoop) => !!place.thread && !place.thread.hidden;

/** What the close of an item does to a chat: an open thread closes, all else stays as it is. */
export const closeWord = (item: OpenLoop, threadClosed: boolean) =>
  item.place.kind === "memory" ? "Close loop" : closes(item) && !threadClosed ? "Close thread" : "Mark handled";

export const sameThread = (a: Pick<OpenLoop, "agent" | "place">, b: Pick<OpenLoop, "agent" | "place">) => !!a.place.thread && a.place.thread.id === b.place.thread?.id &&
  a.place.room?.id === b.place.room?.id && (!!a.place.room || a.agent.id === b.agent.id);

function threadApi(item: OpenLoop) {
  const { agent, place } = item;
  return place.room ? {
    list: () => fetchRoomThreads(roomOf(item)),
    close: (thread: { id: string; generation: number }) => closeRoomThread(roomOf(item), thread),
    reopen: (id: string) => reopenRoomThread(roomOf(item), id),
  } : {
    list: () => fetchThreads(agent.id),
    close: (thread: { id: string; generation: number }) => closeThread(agent.id, thread),
    reopen: (id: string) => reopenThread(agent.id, id),
  };
}

/** A question and a posted loop stay listed after their thread closed, until they are handled. */
const stays = ({ type }: OpenLoop) => type === "question" || type === "loop";

/**
 * The items whose thread is closed already.
 * A chat whose threads cannot be read keeps what `known` says.
 */
export async function inClosedThreads(items: OpenLoop[], known: ReadonlySet<string>): Promise<Set<string>> {
  const source = ({ agent, place }: OpenLoop) => `${place.room ? "room" : "agent"}/${place.room?.id ?? agent.id}`;
  const asked = items.filter((item) => stays(item) && item.place.thread);
  const lists = new Map(asked.map((item) => [source(item), threadApi(item).list]));
  const read = new Map(await Promise.all([...lists].map(async ([key, list]) => [key, await list().then(
    (threads) => new Set(threads.filter((thread) => thread.closed).map((thread) => thread.id)),
    () => undefined,
  )] as const)));
  return new Set(asked.filter((item) => read.get(source(item))?.has(item.place.thread!.id) ?? known.has(item.id))
    .map((item) => item.id));
}

/**
 * Closes one item of the list: its thread while that is open, else it marks the item handled.
 * `held` is the list at the time of the close.
 */
export async function closeItem(item: OpenLoop, held: OpenLoop[]): Promise<Closed> {
  const { undo, ...closed } = await at(item.gateway, () => closeOnItsGateway(item, held));
  return { ...closed, undo: () => at(item.gateway, undo) };
}

async function closeOnItsGateway(item: OpenLoop, held: OpenLoop[]): Promise<Closed> {
  const together = held.filter((other) => sameThread(item, other));
  if (closes(item)) {
    const threads = threadApi(item);
    const thread = (await threads.list()).find(({ id }) => id === item.place.thread!.id);
    if (!thread) throw new Error("Thread not found");
    if (!thread.closed) {
      await threads.close(thread);
      const left = [item, ...together.filter((other) => other.id !== item.id)];
      return { text: "Thread closed", word: "Closed", left, undo: async () => {
        await threads.reopen(thread.id);
        // The close handled the questions and posted loops of the thread. Older handled ones stay so.
        await Promise.all(left.filter(stays).map((other) => setOpenLoopHandled(other, false)));
      } };
    }
  }
  await setOpenLoopHandled(item, true);
  const memory = item.place.kind === "memory";
  return { text: memory ? "Loop closed" : "Marked handled", word: memory ? "Closed" : "Handled", left: [item], undo: () => setOpenLoopHandled(item, false) };
}

/** Opens an item again that an agent or its memory keeper closed: the calls that Undo uses. */
export const reopenItem = (item: ClosedLoop) => at(item.gateway, async () => {
  if (item.type === "thread") await reopenThread(item.agent.id, item.place.thread!.id);
  else await setOpenLoopHandled(item, false);
});
