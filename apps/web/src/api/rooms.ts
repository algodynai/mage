import type { AgentRun, AgentRunDetail, Answered, ChatAnswer, FeedDetail, FeedItem, FeedWindow, RoomRunTrace } from "@mage/shared/types";
import { roomMentionId } from "@mage/shared/room-mentions";
import type { ChatProjectFile } from "./chat-projects";
import type { DashboardRecipient, DashboardShare } from "./dashboards";
import type { FeedSelector } from "./feed";
import { noteRoomRead, refreshingActivity } from "../lib/agent-activity";
import { apiFetch } from "./core";
import { gatewayApiPath, qualifiedAgentId, rawAgentId, type GatewayName } from "./gateway";

/** Room routes and composer tokens use raw IDs, scoped by a separate gateway name. */
export type RoomRef = { id: string; gateway?: string };
export type RoomRole = "owner" | "write" | "read";
export type RoomSummary = { id: string; name: string; role: RoomRole; ownerUserId: string; archived?: boolean };
export type RoomListRow = RoomSummary & { pinned: boolean; unread: boolean; working: boolean;
  /** An agent works in the room itself, not in a thread. Absent from an older linked gateway. */
  roomWorking?: boolean; archivedAt?: number; lastMessageAt?: number;
  /** `null` without a message. Absent from an older linked gateway. */
  lastMessage?: { author: string; text: string; own?: boolean } | null };

export function roomHref({ id, gateway }: RoomRef) {
  return `/rooms/${gateway === undefined ? "" : encodeURIComponent(gateway) + "/"}${encodeURIComponent(id)}`;
}

function roomPath(room: RoomRef, suffix: string) {
  return gatewayApiPath(room.gateway, `/api/rooms/${encodeURIComponent(room.id)}${suffix}`);
}

/** A room, or one of its threads. Feed, message, send, run, stop and cancel routes follow the scope. */
export type RoomScope = RoomRef & { threadId?: string };

function scopedPath(scope: RoomScope, suffix: string) {
  return roomPath(scope, (scope.threadId === undefined ? "" : "/threads/" + encodeURIComponent(scope.threadId)) + suffix);
}

async function roomRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, { signal: AbortSignal.timeout(15_000), ...init });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined) as { error?: string; message?: string; answered?: Answered } | undefined;
    throw Object.assign(new Error(body?.message ?? body?.error ?? `Room request failed (${response.status})`),
      { status: response.status, answered: body?.answered, refusal: body?.error });
  }
  return response.json();
}

export async function listRooms(gateway: GatewayName, { archived = false } = {}) {
  const { items } = await roomRequest<{ items: RoomListRow[] }>(gatewayApiPath(gateway, archived ? "/api/rooms?archived=1" : "/api/rooms"));
  if (!Array.isArray(items) || items.some((room) => typeof room?.id !== "string" || typeof room.name !== "string")) {
    throw new Error("Invalid room list");
  }
  return gateway === undefined ? items : items.map((room) => ({ ...room, id: rawAgentId(room.id, gateway) }));
}



// Codes of the relay for a linked gateway that it cannot reach.
export const linkedAway = ["gateway_offline", "remote_timeout", "unknown_gateway", "relay_unavailable"];

/** Throws an error whose message is ready to show. It never contains an error code. */
async function rename<T>(room: RoomRef, what: "room" | "thread", suffix: string, init: RequestInit): Promise<T> {
  const { gateway } = room;
  const failed = `${what === "room" ? "Room" : "Thread"} could not be renamed.`;
  const silent = gateway === undefined ? failed : `The gateway “${gateway}” did not answer.`;
  const response = await apiFetch(roomPath(room, suffix), { signal: AbortSignal.timeout(15_000), ...init })
    .catch(() => { throw new Error(silent); });
  const body = await response.json().catch(() => undefined) as (T & { error?: string }) | undefined;
  if (response.ok && body) return body;
  const error = body?.error;
  if (gateway !== undefined && !error && (response.status === 404 || response.status === 405)) {
    throw new Error(`The gateway “${gateway}” is too old to rename a ${what}. Update it, then try again.`);
  }
  if (error && linkedAway.includes(error)) throw new Error(silent);
  // A message of a gateway has words. One word alone, or words joined by "_", is a code.
  throw new Error(error && /\s/.test(error) ? `${failed} ${error}` : failed);
}

export const renameRoom = (room: RoomRef, name: string) => rename<RoomSummary>(room, "room", "", json("PATCH", { name }));

export function archiveRoom(room: RoomRef, archived: boolean) {
  return roomRequest<{ archived: boolean }>(roomPath(room, "/archive"), { method: archived ? "PUT" : "DELETE" });
}

export async function createRoom(gateway: GatewayName, name: string, agentIds: string[]) {
  const room = await roomRequest<RoomSummary>(gatewayApiPath(gateway, "/api/rooms"), json("POST", {
    name, agentIds: agentIds.map((id) => roomAgentWireId(id, gateway)),
  }));
  return { ...room, id: rawAgentId(room.id, gateway) };
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

/** `description` and `avatar` come from the lending gateway for a borrowed agent. */
export type RoomAgent = { id: string; name: string; borrowed?: boolean; description?: string; avatar?: string };

export function roomAgentMention(agent: RoomAgent) {
  return agent.borrowed ? roomMentionId(agent.id) : agent.id;
}

export function roomAgentGateway(agent: RoomAgent) {
  // The suffix is the device hostname: show the part before the first dot.
  return agent.borrowed ? agent.id.slice(roomAgentMention(agent).length + 1).split(".")[0] : undefined;
}

export function roomAgentLabel(agent: RoomAgent) {
  const gateway = roomAgentGateway(agent);
  return gateway ? `${agent.name} · ${gateway}` : agent.name;
}

// The outer suffix identifies the relay target. Keep the member's own suffix intact.
function roomAgentWireId(id: string, gateway: GatewayName) {
  return id.includes("@") ? qualifiedAgentId(id, gateway) : id;
}

/** A lent agent's image loads from the gateway that lists it, so a gateway-relative URL takes the relay prefix. */
function roomAvatar<T extends { avatar?: string }>(agent: T, gateway: GatewayName): T {
  return agent.avatar?.startsWith("/api/rooms/") ? { ...agent, avatar: gatewayApiPath(gateway, agent.avatar) } : agent;
}

export async function fetchBorrowableRoomAgents(gateway: GatewayName): Promise<RoomAgent[]> {
  const { items } = await roomRequest<{ items: RoomAgent[] }>(gatewayApiPath(gateway, "/api/rooms/borrowable-agents"));
  return (items ?? []).map(({ id, ...profile }) => ({ ...roomAvatar(profile, gateway), id: rawAgentId(id, gateway), borrowed: true }));
}
export type RoomPerson = { id: string; name: string; image?: string | null };
export type RoomDetail = RoomSummary & {
  owner: RoomPerson;
  people: RoomPerson[];
  agents: RoomAgent[];
  hasAgents?: boolean;
  shares: DashboardShare[];
  /** Absent from the detail of an older linked gateway, which has no such setting. */
  ownerHistory?: boolean;
};

export async function fetchRoom(room: RoomRef, signal?: AbortSignal) {
  const detail = await roomRequest<RoomDetail>(roomPath(room, ""), signal ? { signal } : undefined);
  const gateway = room.gateway;
  if (gateway === undefined) return detail;
  const personImage = (person: RoomPerson) => person.image?.startsWith("/api/me/profile/photo?v=")
    ? { ...person, image: gatewayApiPath(gateway, person.image) } : person;
  return { ...detail, id: rawAgentId(detail.id, gateway),
    owner: personImage(detail.owner), people: detail.people.map(personImage),
    agents: detail.agents.map((agent) => ({ ...roomAvatar(agent, gateway), id: rawAgentId(agent.id, gateway) })) };
}

type RoomFeedPayload = Pick<FeedWindow, "roomRuns" | "roomQueued"> & ({ items: FeedItem[] } | { upsert: FeedItem[] });

function rawRoomAgent<T extends { agentId: string }>(record: T, gateway: GatewayName): T {
  return { ...record, agentId: rawAgentId(record.agentId, gateway) };
}

function normalizeRoomMessage<T extends FeedItem>(row: T, gateway: GatewayName): T {
  if (gateway === undefined || (row.role !== "user" && row.role !== "assistant")) return row;
  const mentions = row.mentions?.map((mention) => rawRoomAgent({ ...mention,
    live: mention.live && { ...mention.live, waitingFor: mention.live.waitingFor?.map((waited) => rawRoomAgent(waited, gateway)) } }, gateway));
  return { ...row, ...(mentions && { mentions }),
    ...(row.role === "assistant" && row.agentId && { agentId: rawAgentId(row.agentId, gateway) }) };
}

/** The relay qualifies agent IDs in snapshots and deltas, while message text contains raw @tokens. */
export function normalizeRoomFeed<T extends RoomFeedPayload>(payload: T, gateway: GatewayName): T {
  if (gateway === undefined) return payload;
  const items = (rows: FeedItem[]) => rows.map((row) => normalizeRoomMessage(row, gateway));
  const metadata = { ...payload, roomRuns: payload.roomRuns?.map((row) => rawRoomAgent(row, gateway)),
    roomQueued: payload.roomQueued?.map((row) => rawRoomAgent(row, gateway)) };
  return "items" in metadata ? { ...metadata, items: items(metadata.items) }
    : { ...metadata, upsert: items(metadata.upsert) };
}

export async function fetchRoomFeed(room: RoomScope, selector: FeedSelector, limit: number, signal: AbortSignal) {
  const query = new URLSearchParams({ limit: String(limit), ...selector });
  const payload = await roomRequest<FeedWindow>(scopedPath(room, "/feed?" + query), { signal });
  return normalizeRoomFeed(payload, room.gateway);
}
export async function fetchRoomMessage(room: RoomScope, id: string, signal: AbortSignal) {
  const item = await roomRequest<FeedDetail & FeedItem>(scopedPath(room, "/feed/messages/" + encodeURIComponent(id)), { signal });
  return normalizeRoomMessage(item, room.gateway);
}
export const markRoomRead = (room: RoomScope, seq: number) =>
  roomRequest<{ ok: true }>(scopedPath(room, "/read"), json("PUT", { seq })).then((saved) => {
    noteRoomRead(qualifiedAgentId(room.id, room.gateway), room.threadId);
    return saved;
  });
export const postRoomMessage = (room: RoomScope, clientSendId: string, message: string, attachments?: { fileId: string }[], answer?: ChatAnswer) =>
  roomRequest<{ id: string; seq: number; duplicate: boolean; answered?: Answered }>(scopedPath(room, "/messages"),
    json("POST", { clientSendId, message, attachments, answer }));
export const fetchRoomRun = (room: RoomScope, agentId: string, runId: string, signal: AbortSignal) =>
  roomRequest<RoomRunTrace>(scopedPath(room, `/agents/${encodeURIComponent(roomAgentWireId(agentId, room.gateway))}/run?runId=${encodeURIComponent(runId)}`), { signal });
export const stopRoomRun = (room: RoomScope, agentId: string, runId: string) =>
  roomRequest<{ status: "stopped" | "already_finished" }>(
    scopedPath(room, `/agents/${encodeURIComponent(roomAgentWireId(agentId, room.gateway))}/stop`), json("POST", { runId }),
  );
export const cancelRoomMention = (room: RoomScope, messageId: string, agentId: string) =>
  roomRequest<{ ok: true }>(
    scopedPath(room, `/messages/${encodeURIComponent(messageId)}/mentions/${encodeURIComponent(roomAgentWireId(agentId, room.gateway))}`), { method: "DELETE" },
  );
/** The agent IDs and avatars of a run of a linked gateway, as the room routes of this client name them. */
function rawRoomRun<T extends AgentRun>(run: T, gateway: GatewayName): T {
  if (gateway === undefined) return run;
  const who = <A extends { agentId: string; avatar?: string }>(agent: A): A => roomAvatar(rawRoomAgent(agent, gateway), gateway);
  return { ...who(run),
    callerAgentId: rawAgentId(run.callerAgentId, gateway),
    callerAvatar: run.callerAvatar?.startsWith("/api/rooms/") ? gatewayApiPath(gateway, run.callerAvatar) : run.callerAvatar,
    waitingFor: run.waitingFor?.map((waited) => rawRoomAgent(waited, gateway)),
    ...(run.origin.kind === "room" && { origin: { ...run.origin,
      agentId: rawAgentId(run.origin.agentId, gateway), roomId: rawAgentId(run.origin.roomId, gateway) } }) };
}
/** The runs that agents started in the room and its threads. `null` when the gateway has no such route. */
export async function fetchRoomAgentRuns(room: RoomRef, signal: AbortSignal) {
  try {
    const { items } = await roomRequest<{ items: AgentRun[] }>(roomPath(room, "/agent-runs"), { signal });
    return (items ?? []).map((run) => rawRoomRun(run, room.gateway));
  } catch (reason) {
    if ((reason as { status?: number }).status === 404) return null;
    throw reason;
  }
}
export type RoomAgentRunDetail = AgentRunDetail & { canStop: boolean };
/** `null` when the run does not exist or the user can't open the room. */
export async function fetchRoomAgentRun(room: RoomRef, runId: string, signal: AbortSignal): Promise<RoomAgentRunDetail | null> {
  try {
    const detail = await roomRequest<RoomAgentRunDetail>(agentRunPath(room, runId), { signal });
    const gateway = room.gateway;
    if (gateway === undefined) return detail;
    return { ...rawRoomRun(detail, gateway),
      path: detail.path?.map((step) => roomAvatar(rawRoomAgent(step, gateway), gateway)),
      children: detail.children?.map((child) => rawRoomRun(child, gateway)) };
  } catch (reason) {
    const status = (reason as { status?: number }).status;
    if (status === 404 || status === 403) return null;
    throw reason;
  }
}
const agentRunPath = (room: RoomRef, runId: string) => roomPath(room, "/agent-runs/" + encodeURIComponent(runId));
export const stopRoomAgentRun = (room: RoomRef, runId: string) =>
  roomRequest<{ status: "stopped" | "already_finished" }>(agentRunPath(room, runId) + "/stop", { method: "POST" });
export const fetchRoomText = (room: RoomRef, section: "instructions" | "notes") =>
  roomRequest<{ text: string }>(roomPath(room, "/" + section));
export const saveRoomText = (room: RoomRef, section: "instructions" | "notes", text: string) =>
  roomRequest<{ text: string }>(roomPath(room, "/" + section), json("PUT", { text }));
export const fetchRoomFiles = (room: RoomRef) =>
  roomRequest<{ items: ChatProjectFile[] }>(roomPath(room, "/files"));
export const roomFileHref = (room: RoomRef, id: string) =>
  roomPath(room, "/files/" + encodeURIComponent(id));
export function uploadRoomFile(room: RoomRef, file: File) {
  const data = new FormData();
  data.append("file", file);
  return roomRequest<ChatProjectFile>(roomPath(room, "/files"), { method: "POST", body: data });
}
export const deleteRoomFile = (room: RoomRef, id: string) =>
  roomRequest<{ ok: true }>(roomFileHref(room, id), { method: "DELETE" });
export const addRoomAgent = (room: RoomRef, agentId: string) =>
  roomRequest<{ ok: true }>(roomPath(room, "/agents"), json("POST", { agentId: roomAgentWireId(agentId, room.gateway) }));
export const removeRoomAgent = (room: RoomRef, agentId: string) =>
  roomRequest<{ ok: true }>(roomPath(room, "/agents/" + encodeURIComponent(roomAgentWireId(agentId, room.gateway))), { method: "DELETE" });
export const saveRoomOwnerHistory = (room: RoomRef, ownerHistory: boolean) =>
  roomRequest<{ ok: true; ownerHistory: boolean }>(roomPath(room, "/owner-history"), { method: ownerHistory ? "PUT" : "DELETE" });
export const deleteRoom = (room: RoomRef) =>
  roomRequest<{ ok: true }>(roomPath(room, ""), { method: "DELETE" });
export const leaveRoom = (room: RoomRef, userId: string) =>
  roomRequest<{ ok: true }>(roomPath(room, "/members/" + encodeURIComponent(userId)), { method: "DELETE" });
export const fetchRoomRecipients = (gateway: GatewayName) =>
  roomRequest<{ users: DashboardRecipient[] }>(gatewayApiPath(gateway, "/api/rooms/recipients"));
export const saveRoomSharing = (room: RoomRef, shares: DashboardShare[]) =>
  roomRequest<{ shares: DashboardShare[] }>(roomPath(room, "/sharing"), json("PATCH", { shares }));

/** A room thread as the gateway describes it. There is no `order`: open tabs sort by `createdAt`. */
export type RoomThread = {
  id: string;
  title: string;
  preview: string;
  createdAt: number;
  lastActivityAt: number;
  closed: boolean;
  generation: number;
  startedBy: { id: string; name: string };
  working: boolean;
  /** The thread's own messages, not the source message. 0 before the first reply. */
  replyCount: number;
  /** Up to three distinct authors, newest message first. */
  participants: { id: string; name: string; kind: "user" | "agent" }[];
  workingAgents: { id: string; name: string }[];
  lastReplyAt?: number;
  fork?: { messageId: string; authorName: string; text: string; timestamp?: number };
};

function rawRoomThread(thread: RoomThread, gateway: GatewayName): RoomThread {
  if (gateway === undefined) return thread;
  return { ...thread,
    participants: thread.participants.map((who) => who.kind === "agent" ? { ...who, id: rawAgentId(who.id, gateway) } : who),
    workingAgents: thread.workingAgents.map((who) => ({ ...who, id: rawAgentId(who.id, gateway) })) };
}

export async function fetchRoomThreads(room: RoomRef) {
  const { items } = await roomRequest<{ items: RoomThread[] }>(roomPath(room, "/threads"));
  if (!Array.isArray(items)) throw new Error("Invalid thread list");
  return items.map((thread) => rawRoomThread(thread, room.gateway));
}
/** Opens an empty thread, or the thread of a room message. */
export async function startRoomThread(room: RoomRef, messageId?: string) {
  const started = roomRequest<RoomThread>(roomPath(room, "/threads"), json("POST", messageId ? { messageId } : {}));
  return rawRoomThread(await refreshingActivity(started), room.gateway);
}
export async function closeRoomThread(room: RoomRef, { id, generation }: Pick<RoomThread, "id" | "generation">) {
  const closed = roomRequest<RoomThread>(roomPath(room, `/threads/${encodeURIComponent(id)}/close`), json("POST", { generation }));
  return rawRoomThread(await refreshingActivity(closed), room.gateway);
}
export async function renameRoomThread(room: RoomRef, id: string, title: string) {
  const renamed = rename<RoomThread>(room, "thread", `/threads/${encodeURIComponent(id)}/rename`, json("POST", { title }));
  return rawRoomThread(await refreshingActivity(renamed), room.gateway);
}
export async function reopenRoomThread(room: RoomRef, id: string) {
  const reopened = roomRequest<RoomThread>(roomPath(room, `/threads/${encodeURIComponent(id)}/reopen`), { method: "POST" });
  return rawRoomThread(await refreshingActivity(reopened), room.gateway);
}
