import { roomMentionId, roomMentions } from "@mage/shared/room-mentions";
import type { AnswerValues } from "@mage/shared/types";
import { reopenThread, sendAnswer, sendMainMessage, sendThreadMessage, startThreadWithMessage } from "../../api/durable";
import { uploadFiles } from "../../api/media";
import { fetchOpenLoopExchange, type OpenLoop, type OpenLoopExchange } from "../../api/open-loops";
import { postRoomMessage } from "../../api/rooms";
import { rawAgentId } from "../../api/gateway";
import type { PendingFile } from "../../lib/chat-runtime";
import { withBase } from "../../lib/path";
import { renderMarkdownBlocks } from "../../lib/markdown";
import { uploadRoomAttachments } from "../../lib/room-upload";
import { at, roomOf } from "./linked";

/** An agent that a message of this page can go to. `gateway` is set on the agent of a linked gateway. */
export type Recipient = OpenLoop["agent"] & { gateway?: string };

/** The exchange is of another place than the row. */
const elsewhere = ({ place: row, gateway }: OpenLoop, place: NonNullable<OpenLoopExchange["place"]>) => {
  const raw = (id: string | undefined) => id && rawAgentId(id, gateway);
  // A private thread has the same ID on both sides. A room and its thread can carry the name of their link.
  return place.kind !== row.kind || place.room !== raw(row.room?.id) || place.thread !== row.thread?.id;
};

/**
 * A posted item can move between a room and a private chat after the last list read: the page of the new place must
 * not show in the row of the old one. An older linked gateway sends no place, and only plain text for a room, so a
 * drawn block of a posted item in a room row is then of another place.
 */
export const stale = (item: OpenLoop, { reply, place }: OpenLoopExchange) => place ? elsewhere(item, place)
  : item.key !== undefined && !!item.place.room && !!reply?.text.includes("openui-lang")
    && renderMarkdownBlocks(reply.text, { visualFences: true }).some((block) => block.visual);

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

/** The exchange for a quote. One of another place never goes out: it can be private, and the row a room. */
async function readExchange(item: OpenLoop) {
  const exchange = await fetchOpenLoopExchange(item);
  if (stale(item, exchange)) throw new Error("This question moved. Send again when the list shows its new place.");
  return exchange;
}

/** The text of a message that has files and no text. */
const filesOnly = "Attached file(s).";

/** Uploads the files to the gateway of an agent. */
const upload = async (files: PendingFile[], agentId: string) =>
  files.length ? uploadFiles(files.map(({ file }) => file), agentId) : undefined;

/**
 * Sends a reply to the chat, room or thread of an item, on the route that the chat itself uses.
 * A posted item without a chat starts a thread, whose ID is `clientSendId`. A posted item is quoted, and so is
 * a memory loop, whose reply goes to Main:
 * `shown` is the exchange of the open row, and without one it is read first.
 * `text` is trimmed. A retry takes the same `clientSendId`.
 */
export const sendReply = (
  item: OpenLoop, text: string, clientSendId: string, shown?: OpenLoopExchange, files: PendingFile[] = [],
) => at(item.gateway, () => replyTo(item, text, clientSendId, shown, files));

async function replyTo(
  item: OpenLoop, text: string, clientSendId: string, shown: OpenLoopExchange | undefined, files: PendingFile[],
): Promise<void> {
  const { agent, place } = item;
  // A mention in front would make a stop command a plain message.
  refuseStop(text);
  const { room, thread } = place;
  const body = text || filesOnly;
  const full = item.key === undefined && place.kind !== "memory"
    ? body : await quoteMessage(item, shown ?? await readExchange(item), body);
  if (room) {
    // In a room, an agent runs only on a mention. Only a mention in my own text counts.
    // The gateway of the room knows its agents without the suffix of the link.
    const raw = rawAgentId(agent.id, item.gateway);
    const message = roomMentions(text, [raw]).length ? full : `@${roomMentionId(raw)} ${full}`;
    const attachments = files.length ? await uploadRoomAttachments(roomOf(item), files) : undefined;
    await postRoomMessage({ ...roomOf(item), threadId: thread?.id }, clientSendId, message, attachments);
  } else if (thread) {
    const attachments = await upload(files, agent.id);
    const send = () => sendThreadMessage(agent.id, thread.id, full, clientSendId, attachments);
    await send().catch(async (error: { status?: number }) => {
      // A question stays listed after its thread closed.
      if (error.status !== 409) throw error;
      await reopenThread(agent.id, thread.id);
      await send();
    });
  } else if (place.kind === "none") {
    await startThreadWithMessage(agent.id, full, clientSendId, await upload(files, agent.id));
  } else {
    await sendMainMessage(agent.id, full, clientSendId, await upload(files, agent.id));
  }
}

/** A 409 with the saved answer: another send answered this page first. */
const had = (error: { status?: number; answered?: unknown }) => {
  if (error.status === 409 && error.answered) return true;
  throw error;
};

/**
 * Sends a press on the page of a reply as the chat or the room does: the sentence with the values, without a quote.
 * True when the page has an answer already, so this one sent no message. The gateway of a room adds the mention.
 */
export const sendPageAnswer = (
  item: OpenLoop, sentence: string, clientSendId: string, message: string, values: AnswerValues,
) => at(item.gateway, async () => {
  const { agent, place } = item;
  const answer = { to: { message }, values };
  // A closed room thread opens again by the message.
  if (place.room) {
    return postRoomMessage({ ...roomOf(item), threadId: place.thread?.id }, clientSendId, sentence, undefined, answer)
      .then(() => false, had);
  }
  const session = place.thread ? "thread:" + place.thread.id : "durable-main";
  const send = () => sendAnswer(agent.id, session, sentence, clientSendId, answer).then(() => false, had);
  return send().catch(async (error: { status?: number }) => {
    // A question stays listed after its thread closed.
    if (error.status !== 409 || !place.thread) throw error;
    await reopenThread(agent.id, place.thread.id);
    return send();
  });
});

/** Starts a new thread with an agent for a task. The files go to the gateway of that agent first. */
export async function sendTask(to: Recipient, text: string, clientSendId: string, files: PendingFile[]): Promise<void> {
  refuseStop(text);
  await at(to.gateway, async () => {
    const attachments = await upload(files, to.id);
    await startThreadWithMessage(to.id, text || filesOnly, clientSendId, attachments);
  });
}

/** An `@name` that the gateway would read as a mention. */
const mention = /(?<!\w)@(?=[A-Za-z0-9_-])/g;

/**
 * My text, then the item and its source: the first message of a redirect, and each message to the agent of a posted
 * item, which can have no memory of its run, or of a memory loop. My text comes first: the working row shows the start.
 */
async function quoteMessage(item: OpenLoop, { request, reply }: OpenLoopExchange, text: string, redirect = false) {
  const { agent, place, type, href, source, key } = item;
  // A quote never has the source of a drawn block. The parser loads only for a text that has one.
  const texts = [item.text, request?.text ?? "", reply?.text ?? ""];
  const plain = texts.some((text) => text.includes("openui-lang"))
    ? (await import("@mage/shared/plain-text")).plainText : (text: string) => text;
  const [question, asked, replied] = texts.map(plain);
  // In a room, the gateway reads mentions in the full text, also in a quote. A redirect goes to a private thread.
  const silent = !redirect && place.room;
  // The exchange of a memory loop is its note, which nobody said. Its question or title comes first.
  const memory = place.kind === "memory";
  const quote = (memory ? [
    `**${item.status === "waiting" ? "Question" : "Open loop"}:** ${question}`,
    replied,
  ] : [
    request && `**${request.self ? "You" : request.author}:** ${asked}`,
    replied && `**${agent.name}:** ${replied}`,
    type === "question" && `**Question:** ${question}`,
    type === "loop" && `**Loop:** ${question}`,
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
  files: PendingFile[] = [],
): Promise<void> {
  refuseStop(text);
  const exchange = shown ?? await at(item.gateway, () => readExchange(item));
  const message = await quoteMessage(item, exchange, text || filesOnly, true);
  await at(to.gateway, async () =>
    startThreadWithMessage(to.id, message, clientSendId, await upload(files, to.id)));
}
