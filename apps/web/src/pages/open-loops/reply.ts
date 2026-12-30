import { roomMentionId, roomMentions } from "@mage/shared/room-mentions";
import { reopenThread, sendMainMessage, sendThreadMessage, startThreadWithMessage } from "../../api/durable";
import { uploadFiles } from "../../api/media";
import { fetchOpenLoopExchange, type OpenLoop, type OpenLoopExchange } from "../../api/open-loops";
import { postRoomMessage } from "../../api/rooms";
import { rawAgentId } from "../../api/gateway";
import type { PendingFile } from "../../lib/chat-runtime";
import { withBase } from "../../lib/path";
import { at, roomOf } from "./linked";

/** An agent that a message of this page can go to. `gateway` is set on the agent of a linked gateway. */
export type Recipient = OpenLoop["agent"] & { gateway?: string };

/** The gateway takes these as a stop, and no message of this page is one. */
export function refuseStop(text: string) {
  if (/^\/(stop|abort)$/.test(text)) throw new Error("Use this command in the chat.");
}

export type Sending = {
  sending?: boolean;
  /** Why the last send failed. */
  error?: string;
  /** The send ID of each message that went out to an agent. A retry of it to that agent uses it again. */
  ids?: ReadonlyMap<string, string>;
};

/** One send of a draft, with its sending state, its error and its send ID. False when it failed. */
export async function attempt(
  draft: Sending, patch: (change: Sending) => void, agentId: string, text: string, send: (id: string) => Promise<void>,
  fileIds: string[] = [],
): Promise<boolean> {
  const key = JSON.stringify([agentId, text, ...fileIds]);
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
 * A posted item without a chat starts a thread, whose ID is `clientSendId`. A posted item is quoted, and so is
 * a memory loop, whose reply goes to Main:
 * `shown` is the exchange of the open row, and without one it is read first.
 * `text` is trimmed. A retry takes the same `clientSendId`.
 */
export const sendReply = (item: OpenLoop, text: string, clientSendId: string, shown?: OpenLoopExchange) =>
  at(item.gateway, () => replyTo(item, text, clientSendId, shown));

async function replyTo(item: OpenLoop, text: string, clientSendId: string, shown?: OpenLoopExchange): Promise<void> {
  const { agent, place } = item;
  // A mention in front would make a stop command a plain message.
  refuseStop(text);
  const { room, thread } = place;
  const full = item.key === undefined && place.kind !== "memory"
    ? text : quoteMessage(item, shown ?? await fetchOpenLoopExchange(item), text);
  if (room) {
    // In a room, an agent runs only on a mention. Only a mention in my own text counts.
    // The gateway of the room knows its agents without the suffix of the link.
    const raw = rawAgentId(agent.id, item.gateway);
    const message = roomMentions(text, [raw]).length ? full : `@${roomMentionId(raw)} ${full}`;
    await postRoomMessage({ ...roomOf(item), threadId: thread?.id }, clientSendId, message);
  } else if (thread) {
    const send = () => sendThreadMessage(agent.id, thread.id, full, clientSendId);
    await send().catch(async (error: { status?: number }) => {
      // A question stays listed after its thread closed.
      if (error.status !== 409) throw error;
      await reopenThread(agent.id, thread.id);
      await send();
    });
  } else if (place.kind === "none") {
    await startThreadWithMessage(agent.id, full, clientSendId);
  } else {
    await sendMainMessage(agent.id, full, clientSendId);
  }
}

/** Starts a new thread with an agent for a task. The files go to the gateway of that agent first. */
export async function sendTask(to: Recipient, text: string, clientSendId: string, files: PendingFile[]): Promise<void> {
  refuseStop(text);
  await at(to.gateway, async () => {
    const attachments = files.length ? await uploadFiles(files.map(({ file }) => file), to.id) : undefined;
    await startThreadWithMessage(to.id, text || "Attached file(s).", clientSendId, attachments);
  });
}

/** An `@name` that the gateway would read as a mention. */
const mention = /(?<!\w)@(?=[A-Za-z0-9_-])/g;

/**
 * My text, then the item and its source: the first message of a redirect, and each message to the agent of a posted
 * item, which can have no memory of its run, or of a memory loop. My text comes first: the working row shows the start.
 */
function quoteMessage(item: OpenLoop, { request, reply }: OpenLoopExchange, text: string, redirect = false) {
  const { agent, place, type, href, source, key } = item;
  // In a room, the gateway reads mentions in the full text, also in a quote. A redirect goes to a private thread.
  const silent = !redirect && place.room;
  // The exchange of a memory loop is its note, which nobody said. Its question or title comes first.
  const memory = place.kind === "memory";
  const quote = (memory ? [
    `**${item.status === "waiting" ? "Question" : "Open loop"}:** ${item.text}`,
    reply?.text,
  ] : [
    request && `**${request.self ? "You" : request.author}:** ${request.text}`,
    reply?.text && `**${agent.name}:** ${reply.text}`,
    type === "question" && `**Question:** ${item.text}`,
    type === "loop" && `**Loop:** ${item.text}`,
  ]).filter(Boolean).join("\n\n").split("\n").map((line) => line ? "> " + line : ">").join("\n");
  const chat = place.thread?.title ?? (place.room ? "#" + place.room.name : "Main");
  const from = (redirect || key === undefined) && place.kind !== "none" &&
    `From ${agent.name}${memory ? "’s memory" : ` in ${chat}`}: ${window.location.origin}${withBase(href)}`;
  const tail = [
    source && `Source: ${silent ? source.url.replace(mention, "%40") : source.url}`,
    key !== undefined && `Key: ${silent ? key.replace(mention, "@\u2060") : key}`,
  ].filter(Boolean).join("\n");
  return [text, silent ? quote.replace(mention, "@\u2060") : quote, from, tail].filter(Boolean).join("\n\n");
}

/**
 * Gives an item to another agent, in a new thread that quotes it. `shown` is the exchange of the open row.
 * Without one, it is read first.
 */
export async function sendRedirect(
  item: OpenLoop, to: Recipient, text: string, clientSendId: string, shown?: OpenLoopExchange,
): Promise<void> {
  refuseStop(text);
  const exchange = shown ?? await at(item.gateway, () => fetchOpenLoopExchange(item));
  await at(to.gateway, () => startThreadWithMessage(to.id, quoteMessage(item, exchange, text, true), clientSendId));
}
