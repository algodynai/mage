import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AgentConfig, GatewayConfig } from "@mage/shared";
import { getAgent, getAgents } from "../config/index.js";
import { durableSessionHistory, roomHistoryIds, type ReadableConversation } from "../durable/session-history.js";
import { requireActorExecution } from "../extensions/runtime.js";
import { roomPerson } from "./access.js";
import { createRoom, postRoomMessage, RoomAgentRefused, RoomOperationError, setRoomArchived } from "./operations.js";
import type { RoomStore } from "./store.js";

/** The room tools of a direct chat. They act as the chat's user. Room conversations have their own tools in `file-tools.ts`. */
export const userRoomToolGroup = { extensionId: "rooms", extensionDescription: "Find, read, post to, create and archive the user's rooms." };

const text = { type: "string" };
const flag = { type: "boolean" };
const count = { type: "number" };
const tool = (name: string, description: string, properties: Record<string, object>, required: string[] = []) =>
  ({ name, description, parameters: { type: "object", properties, required } });

export const userRoomTools = [
  tool("room_list", "List the user's rooms with role and agents.", { name: { ...text, description: "Part of the name" }, archived: flag }),
  tool("room_read", "Read a room and its threads. Same actions and arguments as session_history.", {
    room_id: text, thread_id: text, action: { type: "string", enum: ["list", "search", "read"] }, query: text, session: text,
    role: text, since: text, until: text, limit: count, cursor: text, from: text, to: text, around: text, n: count, full: text,
  }, ["room_id", "action"]),
  tool("room_post", "Post to a room. An @mention starts that room agent.", { room_id: text, text }, ["room_id", "text"]),
  tool("room_create", "Create a room. You join only if agent_ids names you.", { name: text, agent_ids: { type: "array", items: text } }, ["name"]),
  tool("room_archive", "Archive a room of the user.", { room_id: text }, ["room_id"]),
];

const roomId = z.object({ room_id: z.string().min(1) });
const listArgs = z.object({ name: z.string().optional(), archived: z.boolean().optional() });
const readArgs = roomId.extend({ thread_id: z.string().min(1).optional() }).passthrough();
const postArgs = roomId.extend({ text: z.string().refine((value) => !!value.trim(), "Text is required") });
const createArgs = z.object({ name: z.string(), agent_ids: z.array(z.string()).optional() });

type UserRoomContext = { rooms: RoomStore; userId: string; agent: AgentConfig; config: GatewayConfig };

export async function executeUserRoomTool(name: string, args: unknown, context: UserRoomContext): Promise<unknown> {
  try {
    return await run(name, args, context);
  } catch (error) {
    if (error instanceof z.ZodError) return { isError: true, error: error.message };
    if (error instanceof RoomOperationError) return { isError: true, error: error.message };
    throw error;
  }
}

async function run(name: string, args: unknown, { rooms, userId, agent, config }: UserRoomContext) {
  const resolve = async (id: string) => {
    const room = await rooms.resolve(id, userId);
    if (!room) throw new RoomOperationError("Room not found", 404);
    return room;
  };
  if (name === "room_list") {
    const filter = listArgs.parse(args);
    const found = await rooms.listAccessibleRooms(userId, { archived: filter.archived });
    const wanted = filter.name?.toLowerCase() ?? "";
    return { rooms: found.filter((room) => room.name.toLowerCase().includes(wanted)).map(({ id, name, role, archived }) => ({
      id, name, role, archived,
      agents: rooms.memberships(id).map(({ agentId }) => ({ id: agentId, name: rooms.memberName(id, agentId) })),
    })) };
  }
  if (name === "room_read") {
    const { room_id, thread_id, ...query } = readArgs.parse(args);
    const { id } = await resolve(room_id);
    const conversation = (ref: string, threadId?: string): ReadableConversation => ({
      ref, current: false, messageIds: roomHistoryIds,
      // The window reads the log and leaves the read mark of the user as it is.
      read: async () => rooms.window(id, Infinity, undefined, threadId)!,
    });
    if (thread_id && !rooms.thread(id, thread_id)) return { isError: true, error: "Thread not found" };
    const audience = thread_id ? [conversation("thread:" + thread_id, thread_id)]
      : [conversation("room:" + id), ...rooms.threads(id).map((thread) => conversation("thread:" + thread.id, thread.id))];
    return durableSessionHistory({ ...query, ...(query.action === "read" && { session: query.session ?? audience[0]!.ref }) }, audience);
  }
  if (name === "room_post") {
    const post = postArgs.parse(args);
    const { id } = await resolve(post.room_id);
    const { row } = await postRoomMessage(rooms, {
      roomId: id, userId, text: post.text, producerId: `agent-post:${randomUUID()}`,
      author: { id: agent.id, name: agent.name },
      agentPost: { agentId: agent.id, starter: { id: userId, name: roomPerson(userId).name } },
    });
    return { message_id: row.id };
  }
  if (name === "room_create") {
    const create = createArgs.parse(args);
    // The same check by user ID that agent execution uses.
    const mayUse = async (agentId: string) => !!getAgent(agentId) &&
      requireActorExecution(agentId, config, userId === "local" ? undefined : userId).then(() => true, () => false);
    try {
      const room = await createRoom(rooms, userId, create.name, create.agent_ids ?? [], mayUse);
      return { room_id: room.id, name: room.name };
    } catch (error) {
      if (!(error instanceof RoomAgentRefused)) throw error;
      const usable: string[] = [];
      for (const { id, name } of getAgents()) if (await mayUse(id)) usable.push(`${id} (${name})`);
      return { isError: true, error: `You cannot use agent "${error.agentId}". Agents you can use: ${usable.join(", ") || "none"}.` };
    }
  }
  if (name === "room_archive") {
    const { id } = await resolve(roomId.parse(args).room_id);
    setRoomArchived(rooms, id, userId, true);
    return { room_id: id, archived: true };
  }
  return { isError: true, error: "Tool is no longer available." };
}
