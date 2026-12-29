import { roomMentionId, roomMentions } from "@mage/shared/room-mentions";
import { reopenThread, sendMainMessage, sendThreadMessage } from "../../api/durable";
import type { OpenLoop } from "../../api/open-loops";
import { postRoomMessage } from "../../api/rooms";

const stopCommand = /^\/(stop|abort)$/;

/**
 * Sends a reply to the chat, room or thread of an item, on the route that the chat itself uses.
 * `text` is trimmed. A retry takes the same `clientSendId`.
 */
export async function sendReply({ agent, place }: OpenLoop, text: string, clientSendId: string): Promise<void> {
  // The gateway takes these as a stop, and a mention in front would make them a plain message.
  if (stopCommand.test(text)) throw new Error("Use this command in the chat.");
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
