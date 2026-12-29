import { roomMentionId, roomMentions } from "@mage/shared/room-mentions";
import { reopenThread, sendMainMessage, sendThreadMessage, startThreadWithMessage } from "../../api/durable";
import { fetchOpenLoopExchange, type OpenLoop, type OpenLoopExchange } from "../../api/open-loops";
import { postRoomMessage } from "../../api/rooms";
import { withBase } from "../../lib/path";

/** The gateway takes these as a stop, and no message of this page is one. */
function refuseStop(text: string) {
  if (/^\/(stop|abort)$/.test(text)) throw new Error("Use this command in the chat.");
}

export type Sending = {
  sending?: boolean;
  /** Why the last send failed. */
  error?: string;
  /** The send ID of each text that went out to an agent. A retry of that text to that agent uses it again. */
  ids?: ReadonlyMap<string, string>;
};

/** One send of a draft, with its sending state, its error and its send ID. False when it failed. */
export async function attempt(
  draft: Sending, patch: (change: Sending) => void, agentId: string, text: string, send: (id: string) => Promise<void>,
): Promise<boolean> {
  const key = JSON.stringify([agentId, text]);
  const id = draft.ids?.get(key) ?? crypto.randomUUID();
  patch({ sending: true, ids: new Map(draft.ids).set(key, id), error: undefined });
  try {
    await send(id);
    return true;
  } catch (error) {
    patch({ sending: false, error: error instanceof Error ? error.message : "" });
    return false;
  }
}

/**
 * Sends a reply to the chat, room or thread of an item, on the route that the chat itself uses.
 * `text` is trimmed. A retry takes the same `clientSendId`.
 */
export async function sendReply({ agent, place }: OpenLoop, text: string, clientSendId: string): Promise<void> {
  // A mention in front would make a stop command a plain message.
  refuseStop(text);
  const { room, thread } = place;
  if (room) {
    // In a room, an agent runs only on a mention.
    const message = roomMentions(text, [agent.id]).length ? text : `@${roomMentionId(agent.id)} ${text}`;
    await postRoomMessage({ id: room.id, threadId: thread?.id }, clientSendId, message);
  } else if (thread) {
    const send = () => sendThreadMessage(agent.id, thread.id, text, clientSendId);
    await send().catch(async (error: { status?: number }) => {
      // A question stays listed after its thread closed.
      if (error.status !== 409) throw error;
      await reopenThread(agent.id, thread.id);
      await send();
    });
  } else {
    await sendMainMessage(agent.id, text, clientSendId);
  }
}

/** Starts a new thread with an agent for a task. */
export async function sendTask(agentId: string, text: string, clientSendId: string): Promise<void> {
  refuseStop(text);
  await startThreadWithMessage(agentId, text, clientSendId);
}

/** The first message of a redirect. My text comes first: the working row shows the start. Then the item and its source. */
function quoteMessage({ agent, place, type, text: question, href }: OpenLoop, { request, reply }: OpenLoopExchange, text: string) {
  const quote = [
    request && `**${request.self ? "You" : request.author}:** ${request.text}`,
    reply && `**${agent.name}:** ${reply.text}`,
    type === "question" && `**Question:** ${question}`,
  ].filter(Boolean).join("\n\n").split("\n").map((line) => line ? "> " + line : ">").join("\n");
  const source = place.thread?.title ?? (place.room ? "#" + place.room.name : "Main");
  return [text, quote, `From ${agent.name} in ${source}: ${window.location.origin}${withBase(href)}`].filter(Boolean).join("\n\n");
}

/**
 * Gives an item to another agent, in a new thread that quotes it. `shown` is the exchange of the open row.
 * Without one, it is read first.
 */
export async function sendRedirect(
  item: OpenLoop, to: string, text: string, clientSendId: string, shown?: OpenLoopExchange,
): Promise<void> {
  refuseStop(text);
  const exchange = shown ?? await fetchOpenLoopExchange(item.id);
  await startThreadWithMessage(to, quoteMessage(item, exchange, text), clientSendId);
}
