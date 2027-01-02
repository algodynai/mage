import { agentRoomMentions, roomMentionId, roomMentions, UserFacingError, type ChatAnswer } from "@mage/shared";
import { assertCliRuntimeRun } from "../agent-management/cli-runtimes.js";
import { validName } from "../chat-projects/routes.js";
import { getAgent } from "../config/index.js";
import { hasDrawnBlock, type WebSender } from "../durable/contract.js";
import { agentConversationsOn } from "../durable/hop-limit.js";
import type { RoomMessageAttachment } from "./projection.js";
import { RoomAgentConflict, type RoomAgentInput, type RoomStore } from "./store.js";

/** A refused room change, with the HTTP status that the routes return for it. */
export class RoomOperationError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409) {
    super(message);
  }
}

/** The user cannot add this agent ID to a room. */
export class RoomAgentRefused extends RoomOperationError {
  constructor(readonly agentId: string) {
    super("Accessible agent required", 400);
  }
}

export type MayUseAgent = (agentId: string) => Promise<boolean>;

export async function roomAgentMember(rooms: RoomStore, owner: string, agentId: string, mayUseAgent: MayUseAgent): Promise<RoomAgentInput> {
  try {
    const borrowed = await rooms.linked?.prepareMember(owner, agentId);
    if (borrowed) return borrowed;
  } catch (error) {
    if (error instanceof RoomAgentConflict) throw error;
    throw new RoomOperationError(error instanceof Error ? error.message : "Accessible agent required", 400);
  }
  if (await mayUseAgent(agentId)) return agentId;
  throw new RoomAgentRefused(agentId);
}

export async function createRoom(rooms: RoomStore, userId: string, name: unknown, agentIds: unknown, mayUseAgent: MayUseAgent) {
  if (!validName(name)) throw new RoomOperationError("Invalid room name", 400);
  if (!Array.isArray(agentIds) || new Set(agentIds).size !== agentIds.length ||
      !agentIds.every((id): id is string => typeof id === "string")) {
    throw new RoomOperationError("Unique accessible agents required", 400);
  }
  try {
    const members: RoomAgentInput[] = [];
    for (const agentId of agentIds) members.push(await roomAgentMember(rooms, userId, agentId, mayUseAgent));
    return await rooms.create(userId, name, members);
  } catch (error) {
    if (error instanceof RoomAgentConflict) throw new RoomOperationError(error.message, 409);
    throw error;
  }
}

export function setRoomArchived(rooms: RoomStore, roomId: string, userId: string, archived: boolean) {
  const role = rooms.roleOf(roomId, userId);
  if (!role) throw new RoomOperationError("Room not found", 404);
  if (role !== "owner") throw new RoomOperationError("Insufficient room access", 403);
  rooms.setArchived(roomId, archived);
}

/** Stores one message of a user, or of an agent that posts for this user, and so starts the mentioned agents. */
export async function postRoomMessage(rooms: RoomStore, post: {
  roomId: string; userId: string; text: string; producerId: string; author: WebSender;
  threadId?: string; attachments?: RoomMessageAttachment[];
  /** Answers a drawn block: `text` then mentions the agent who wrote it, and no other agent. */
  answer?: ChatAnswer;
  /** Set for a post of an agent. `author` is then the agent, and `starter` is the user that it acts for. */
  agentPost?: { agentId: string; starter: WebSender };
}) {
  const { roomId, userId, agentPost, answer } = post;
  let { text } = post;
  const members = rooms.memberships(roomId);
  const page = answer && rooms.message(roomId, answer.to.message, post.threadId);
  // A "user" row with an agent ID is a post that an agent made for a user, and shows as a message of the agent.
  const asker = page && (page.authorKind === "agent" || page.authorKind === "user") ? page.agentId ?? undefined : undefined;
  if (answer && (!asker || !hasDrawnBlock(page!.text))) throw new RoomOperationError("This message has no block to answer", 404);
  if (asker && !roomMentions(text, [asker]).length) text = `@${roomMentionId(asker)} ${text}`;
  // The text of an agent follows the mention rules for agents: code, quotes and links ask nobody.
  const mentions = asker ? [asker] : agentPost && (agentConversationsOn()
    ? agentRoomMentions(text, rooms.mentionableAgents(roomId).filter((agentId) => agentId !== agentPost.agentId &&
        rooms.present(rooms.membership(roomId, agentId)!)))
    : []);
  // Room runs use a service principal, so the author of the mention is checked here.
  try {
    for (const agentId of mentions ?? roomMentions(text, members.map(({ agentId }) => agentId))) {
      const agent = getAgent(agentId);
      if (agent) await assertCliRuntimeRun(agent, { actorKind: "user", actorUserId: userId });
    }
  } catch (error) {
    if (error instanceof UserFacingError) throw new RoomOperationError(error.message, 403);
    throw error;
  }
  // Access and the archive state can change during the permission wait above. Nothing awaits before the write.
  if (!rooms.mayAccess(roomId, userId)) throw new RoomOperationError("Room not found", 404);
  if (rooms.isArchived(roomId)) throw new RoomOperationError("Room is archived", 409);
  return rooms.append(roomId, post.producerId, post.author, text,
    { kind: "user", attachments: post.attachments, mentions, ...(agentPost && { agentPost }),
      ...(answer && { answer: { to: answer.to.message, values: answer.values, asker: { id: asker!, name: page!.authorName } } }) }, post.threadId);
}
