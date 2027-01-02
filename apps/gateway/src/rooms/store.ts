import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { isNoReply, NO_REPLY_TOKEN, roomMentionId, roomMentions, type Answered, type AnswerValues, type ChannelAddress, type ChannelMessage, type ChannelSurface, type FeedDetail, type FeedWindow, type RoomMention, type RoomRunStatus, type SubagentCompletion } from "@mage/shared";
import { activityExcerpt, type FeedSelector } from "../durable/feed.js";
import type { RoomDeliveryRoute } from "../durable/delivery.js";
import { snapshotDatabase } from "../durable-mode/backup.js";
import type { WebSender } from "../durable/contract.js";
import { GROUP_RESUMING, GROUP_WAITING, MentionLog, migrateMentionLog, type RoomResume, type RunStarter } from "./mention-log.js";
import { projectRoomMessage, type RoomMessage, type RoomMessageAttachment } from "./projection.js";
import { ChatProjectStore, isSafeChatProjectId } from "../chat-projects/store.js";
import { canUseRooms } from "./access.js";
import type { LinkedRooms } from "./linked-rooms.js";
import { CONTAINER_PROJECT_FILES_DIR } from "../agents/container.js";
import { attachRoomFile, executeRoomProjectTool, roomProjectPrompt, type RoomAttachment } from "./file-tools.js";
import { threadDigest } from "../durable/memory.js";
import { getAgent } from "../config/index.js";
import { roomAgentsBlock } from "../durable/prompt.js";
import { agentConversationsOn, configuredHopLimit } from "../durable/hop-limit.js";
import { plainText, previewText } from "@mage/shared/plain-text";
import { ThreadError } from "../durable/contract.js";
import { digestLine, firstLine, SURFACE_THREAD_IDLE_MS } from "../durable/threads.js";

export type RoomChannelBinding = ChannelAddress & { id: string; roomId: string; boundBy: string; createdAt: number };

type Room = { id: string; ownerUserId: string; hostPeer?: string | null; archivedAt?: number | null };
export type RoomAccessMode = "read" | "write";
export type RoomShare = { kind: "user"; id: string; mode: RoomAccessMode } | { kind: "all"; mode: RoomAccessMode };
export type RoomSummary = Room & { name: string; role: "owner" | RoomAccessMode; archived: boolean };
type RoomListItem = RoomSummary & { pinned: boolean; unread: boolean; working: boolean; lastMessageAt?: number; roomWorking: boolean;
  /** The newest message of a person or an agent. `own`: the viewer wrote it. */
  lastMessage: { author: string; text: string; own?: true } | null };
export type RoomMembership = {
  roomId: string; ownerUserId: string; agentId: string; generation: number; joinSeq: number;
  peer?: string | null; hostPeer?: string | null;
};
export type RoomAgentInput = string | { id: string; peer: string };
export type AgentRoomAuthor = Exclude<RoomAuthor, { kind: "user" }>;
export type RoomMentionProgress = { messageId: string; state: "working" | "ended" };
export type RoomAgentRun = Omit<RoomRunStatus, "agentId">;

export class RoomAgentConflict extends Error {}

type StoredThread = {
  id: string; roomId: string; title: string | null; startedById: string; startedByName: string; createdAt: number;
  lastActivityAt: number; closed: number; generation: number; forkSeq: number; forkedFrom: string | null; digestedGeneration: number;
};
export type RoomThreadFork = { messageId: string; authorName: string; text: string; timestamp: number };
export type RoomThreadDescription = {
  id: string; title: string; preview: string; createdAt: number; lastActivityAt: number; closed: boolean; generation: number;
  startedBy: { id: string; name: string }; working: boolean; fork?: RoomThreadFork;
  /** Messages of the thread, from people and agents. The fork source is not counted. */
  replyCount: number;
  /** Up to three distinct authors, newest message first. */
  participants: { id: string; name: string; kind: "user" | "agent" }[];
  /** Agents with a live run in the thread. Empty when `working` is false. */
  workingAgents: { id: string; name: string }[];
  /** When the last message was posted. Absent before the first reply, unlike `lastActivityAt`, which a reopen also moves. */
  lastReplyAt?: number;
};
/** What a home gateway needs to hold a read replica of a room thread. */
export type RoomThreadMirror = {
  threadId: string; forkSeq: number; forkedFrom: string | null; createdAt: number; startedById: string; startedByName: string;
};
/** The room position a thread branched at and the room message it came from. Agents seed from the room up to this point. */
export type RoomThreadSource = { forkSeq: number; forkedFrom?: string };

function agentInput(agent: RoomAgentInput) {
  return typeof agent === "string" ? { id: agent, peer: null } : agent;
}

function checkAgentNames(agents: ReturnType<typeof agentInput>[]) {
  const rawIds = new Map<string, ReturnType<typeof agentInput>>();
  for (const agent of agents) {
    const raw = (agent.peer ? roomMentionId(agent.id) : agent.id).toLowerCase();
    const existing = rawIds.get(raw);
    if (existing && (existing.peer || agent.peer)) {
      throw new RoomAgentConflict(`Room agent IDs must have distinct mentions: ${existing.id} and ${agent.id}`);
    }
    rawIds.set(raw, agent);
  }
}

type ChannelMention = { agentId: string; delivery: RoomDeliveryRoute; message: ChannelMessage; history?: string };

type RoomAuthor =
  | { kind: "user"; attachments?: RoomMessageAttachment[]; mentions?: string[]; surface?: ChannelSurface; channel?: ChannelMention;
    /** This message answers the drawn block of the message `to`. */
    answer?: { to: string; values: AnswerValues; asker: { id: string; name: string } };
    /** An agent posted this for a user. The message shows the agent, and the user started its mentions. */
    agentPost?: { agentId: string; starter: WebSender } }
  | { kind: "agent"; agentId: string; ref?: NonNullable<RoomMessage["ref"]>; replyTo?: string[]; report?: true;
    /** The mention messages whose resume input this turn answered. */
    resumed?: string[];
    /** The text is a failure row: it fails the run. */
    failed?: true }
  | { kind: "subagent"; agentId: string; completion: SubagentCompletion }
  | { kind: "digest" };

type StoredMessage = Omit<RoomMessage, "mentions" | "ref" | "mentionStates" | "replyTo" | "completion" | "attachments" | "answered"> & {
  /** On the row of an answered page: its `RoomAnswerRecord` as JSON. */
  answered?: string | null;
  anchor?: string | null;
  starter?: string | null;
  waiting?: number | null;
  notice?: number | null;
  completion: string | null;
  attachments: string | null;
  mentions: string;
  ref: string | null;
  mentionStates?: string;
  replyTo?: string;
};

/** The `Answered` value of a page, and the ID of the message that answered it. */
type RoomAnswerRecord = Answered & { message: string };

function publicAnswered(record: string): Answered {
  const { by, at, values } = JSON.parse(record) as RoomAnswerRecord;
  return { by, at, values };
}

// A room scope reads room_log by room id. A thread scope reads room_thread_log by thread id.
const ROOM_SCOPE = { log: "room_log", mentions: "room_mentions", key: "roomId" } as const;
const THREAD_SCOPE = { log: "room_thread_log", mentions: "room_thread_mentions", key: "threadId" } as const;

function scopeOf(threadId?: string) {
  return threadId === undefined ? ROOM_SCOPE : THREAD_SCOPE;
}

function projectedLog({ log, mentions, key }: typeof ROOM_SCOPE | typeof THREAD_SCOPE) {
  return `
  SELECT ${log}.*,
    (SELECT json_group_array(json_object('agentId', agentId, 'state', state, 'replyId', replyId, 'runId', runId, 'reason', reason, 'note', note, 'pending', pending))
     FROM ${mentions} WHERE ${key} = ${log}.${key} AND messageId = ${log}.id) AS mentionStates,
    (SELECT json_group_array(messageId ORDER BY source.seq)
     FROM ${mentions} JOIN ${log} AS source ON source.${key} = ${mentions}.${key} AND source.id = messageId
     WHERE ${mentions}.${key} = ${log}.${key} AND replyId = ${log}.id) AS replyTo
  FROM ${log}
`;
}

export type RoomEvent =
  /** `answers`: the message whose page this one answers. */
  | { type: "appended"; roomId: string; row: RoomMessage; answers?: string }
  | { type: "threadAppended"; roomId: string; threadId: string; row: RoomMessage; answers?: string }
  | { type: "accessChanged"; roomId: string; userId?: string }
  /** The read mark of a thread moved for one person. */
  | { type: "threadRead"; roomId: string; userId: string }
  | { type: "ownerHistoryChanged"; roomId: string }
  | { type: "renamed"; roomId: string }
  | { type: "agentAdded"; roomId: string; agentId: string }
  | { type: "mirrorSynced"; roomId: string; agentId: string }
  | { type: "agentRemoved"; roomId: string; agentId: string; membership: RoomMembership }
  | { type: "agentStatus"; roomId: string; threadId?: string; agentId?: string; messageIds?: string[] }
  | { type: "roomDeleted"; roomId: string; memberships: RoomMembership[] }
  /** The host of a mirror room sent a resume input for a local agent. */
  | { type: "resume"; roomId: string; threadId?: string; agentId: string };

/** A room row as a linked gateway gets it: it also names a channel starter, so the mirror knows the origin. */
export type PeerRoomMessage = Omit<RoomMessage, "answered"> & { starter?: RunStarter };

type StoredMention = RoomMention & { reason?: NonNullable<RoomMention["notStarted"]>["reason"]; note?: string; pending?: number };

function decode({ mentions, ref, mentionStates, replyTo, completion, attachments, anchor, starter: _starter, waiting: _waiting, notice: _notice, answered, ...row }: StoredMessage): RoomMessage {
  const states = mentionStates ? JSON.parse(mentionStates) as StoredMention[] : undefined;
  return {
    ...row, ...(answered && { answered: publicAnswered(answered) }), ...(attachments && { attachments: JSON.parse(attachments) }), ...(completion && { completion: JSON.parse(completion) }), mentions: JSON.parse(mentions), ref: ref === null ? null : JSON.parse(ref),
    ...(anchor && { anchor }),
    mentionStates: states?.map(({ agentId, state, replyId, runId, reason, note, pending }) => ({
      agentId, state, ...(replyId && { replyId }), ...(state === "ended" && runId && { runId }),
      ...(reason && { notStarted: { reason, text: note ?? "" } }), ...(pending === 1 && { pending: true as const }),
    })),
    replyTo: replyTo ? JSON.parse(replyTo) : undefined,
  };
}

function migrate(db: Database.Database) {
  db.transaction(() => {
    const logColumns = db.pragma("table_info(room_log)") as { name: string }[];
    if (!logColumns.some(({ name }) => name === "authorKind")) db.exec(`
      ALTER TABLE room_log ADD COLUMN authorKind TEXT NOT NULL DEFAULT 'user';
      ALTER TABLE room_log ADD COLUMN agentId TEXT;
      ALTER TABLE room_log ADD COLUMN ref TEXT;
      ALTER TABLE room_log ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]';
    `);
    if (!logColumns.some(({ name }) => name === "surface")) db.exec("ALTER TABLE room_log ADD COLUMN surface TEXT");
    for (const log of ["room_log", "room_thread_log"]) {
      const columns = db.pragma(`table_info(${log})`) as { name: string }[];
      if (!columns.some(({ name }) => name === "completion")) db.exec(`ALTER TABLE ${log} ADD COLUMN completion TEXT`);
      if (!columns.some(({ name }) => name === "attachments")) db.exec(`ALTER TABLE ${log} ADD COLUMN attachments TEXT`);
      if (!columns.some(({ name }) => name === "answered")) db.exec(`ALTER TABLE ${log} ADD COLUMN answered TEXT`);
    }
    for (const mentions of ["room_mentions", "room_thread_mentions"]) {
      const columns = db.pragma(`table_info(${mentions})`) as { name: string }[];
      if (!columns.some(({ name }) => name === "runId")) db.exec(`ALTER TABLE ${mentions} ADD COLUMN runId TEXT`);
    }
    const memberColumns = db.pragma("table_info(room_members)") as { name: string }[];
    if (!memberColumns.some(({ name }) => name === "mode")) {
      db.exec("ALTER TABLE room_members ADD COLUMN mode TEXT NOT NULL DEFAULT 'read'");
    }
    const agentColumns = db.pragma("table_info(room_agents)") as { name: string }[];
    if (!agentColumns.some(({ name }) => name === "generation")) db.exec(`
      ALTER TABLE room_agents ADD COLUMN generation INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE room_agents ADD COLUMN joinSeq INTEGER NOT NULL DEFAULT 0;
      UPDATE room_agents SET joinSeq = COALESCE(
        (SELECT MAX(seq) FROM room_log WHERE room_log.roomId = room_agents.roomId), 0
      );
    `);
    if (!agentColumns.some(({ name }) => name === "peer")) {
      db.exec("ALTER TABLE room_agents ADD COLUMN peer TEXT; CREATE INDEX room_agents_by_peer ON room_agents(peer) WHERE peer IS NOT NULL");
    }
    const roomColumns = db.pragma("table_info(rooms)") as { name: string }[];
    if (!roomColumns.some(({ name }) => name === "hostPeer")) db.exec("ALTER TABLE rooms ADD COLUMN hostPeer TEXT");
    if (!roomColumns.some(({ name }) => name === "archivedAt")) db.exec("ALTER TABLE rooms ADD COLUMN archivedAt INTEGER");
    if (!roomColumns.some(({ name }) => name === "ownerHistory")) db.exec("ALTER TABLE rooms ADD COLUMN ownerHistory INTEGER NOT NULL DEFAULT 0");
    const userStateColumns = db.pragma("table_info(room_user_state)") as { name: string }[];
    if (!userStateColumns.some(({ name }) => name === "threadBaselineAt")) {
      db.exec("ALTER TABLE room_user_state ADD COLUMN threadBaselineAt INTEGER");
    }
    migrateMentionLog(db);
  }).immediate();
}

export class RoomStore {
  linked?: LinkedRooms;
  readonly mentionLog = new MentionLog(() => this.open());
  /** Accepts or refuses the mentions of a stored agent message, before anybody hears of the message. */
  agentMentioned?: (row: RoomMessage, threadId?: string) => void;
  /** Source of thread timestamps and idle checks. The Durable host replaces it with its injectable clock. */
  clock: () => number = Date.now;
  /** Display name of a registered agent. The Durable host supplies the configured name. */
  agentName: (agentId: string) => string = (agentId) => agentId;
  private readonly ready = new Map<string, Map<string, number>>();
  private readonly channelCommits = new Map<string, Set<Promise<void>>>();
  private readonly listeners = new Set<(event: RoomEvent) => void>();
  private readonly runs = new Map<string, Map<string, RoomRunStatus>>();
  private readonly filename: string;
  private db?: Database.Database;
  private closed = false;

  constructor(private readonly dataDir: string) {
    this.filename = path.join(dataDir, "rooms.sqlite");
  }

  private open() {
    if (this.closed) throw new Error("Room store is closed");
    if (this.db) return this.db;
    fs.mkdirSync(this.dataDir, { recursive: true });
    const db = new Database(this.filename);
    try {
      db.pragma("journal_mode = WAL");
      db.pragma("foreign_keys = ON");
      db.exec(`
        CREATE TABLE IF NOT EXISTS rooms (
          id TEXT PRIMARY KEY,
          ownerUserId TEXT NOT NULL,
          createdAt INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS rooms_by_owner ON rooms(ownerUserId);
        CREATE TABLE IF NOT EXISTS room_members (
          roomId TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
          userId TEXT NOT NULL,
          PRIMARY KEY (roomId, userId)
        );
        CREATE INDEX IF NOT EXISTS room_members_by_user ON room_members(userId, roomId);
        CREATE TABLE IF NOT EXISTS room_general_access (
          roomId TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
          mode TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS room_user_state (
          roomId TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
          userId TEXT NOT NULL,
          pinned INTEGER NOT NULL DEFAULT 0,
          readSeq INTEGER,
          PRIMARY KEY (roomId, userId)
        );
        CREATE TABLE IF NOT EXISTS room_thread_user_state (
          threadId TEXT NOT NULL REFERENCES room_threads(id) ON DELETE CASCADE,
          userId TEXT NOT NULL,
          readSeq INTEGER NOT NULL,
          PRIMARY KEY (threadId, userId)
        );
        CREATE TABLE IF NOT EXISTS room_agents (
          roomId TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
          agentId TEXT NOT NULL,
          PRIMARY KEY (roomId, agentId)
        );
        CREATE INDEX IF NOT EXISTS room_agents_by_agent ON room_agents(agentId, roomId);
        CREATE TABLE IF NOT EXISTS room_agent_generations (
          roomId TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
          agentId TEXT NOT NULL,
          generation INTEGER NOT NULL,
          PRIMARY KEY (roomId, agentId)
        );
        CREATE TABLE IF NOT EXISTS room_channels (
          id TEXT PRIMARY KEY,
          roomId TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
          surface TEXT NOT NULL,
          workspace TEXT NOT NULL,
          channelId TEXT NOT NULL,
          boundBy TEXT NOT NULL,
          createdAt INTEGER NOT NULL,
          UNIQUE (surface, workspace, channelId)
        );
        CREATE INDEX IF NOT EXISTS room_channels_by_room ON room_channels(roomId);
        CREATE TABLE IF NOT EXISTS channel_cursors (
          bindingId TEXT NOT NULL REFERENCES room_channels(id) ON DELETE CASCADE,
          agentId TEXT NOT NULL,
          id TEXT NOT NULL,
          timestamp REAL NOT NULL,
          PRIMARY KEY (bindingId, agentId)
        );
        CREATE TABLE IF NOT EXISTS room_log (
          roomId TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          id TEXT NOT NULL,
          producerId TEXT NOT NULL,
          authorId TEXT NOT NULL,
          authorName TEXT NOT NULL,
          audience TEXT NOT NULL,
          text TEXT NOT NULL,
          timestamp INTEGER NOT NULL,
          PRIMARY KEY (roomId, seq),
          UNIQUE (roomId, id),
          UNIQUE (roomId, producerId)
        );
        CREATE TABLE IF NOT EXISTS room_channel_inputs (
          roomId TEXT NOT NULL,
          seq INTEGER NOT NULL,
          bindingId TEXT NOT NULL REFERENCES room_channels(id) ON DELETE CASCADE,
          agentId TEXT NOT NULL,
          generation INTEGER NOT NULL,
          route TEXT NOT NULL,
          history TEXT,
          PRIMARY KEY (roomId, seq),
          FOREIGN KEY (roomId, seq) REFERENCES room_log(roomId, seq) ON DELETE CASCADE,
          FOREIGN KEY (roomId, agentId) REFERENCES room_agents(roomId, agentId) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS room_mentions (
          roomId TEXT NOT NULL,
          messageId TEXT NOT NULL,
          agentId TEXT NOT NULL,
          state TEXT NOT NULL,
          submissionId INTEGER,
          replyId TEXT,
          PRIMARY KEY (roomId, messageId, agentId),
          FOREIGN KEY (roomId, messageId) REFERENCES room_log(roomId, id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS room_mentions_by_submission ON room_mentions(roomId, agentId, submissionId);
        CREATE INDEX IF NOT EXISTS room_mentions_by_reply ON room_mentions(roomId, replyId) WHERE replyId IS NOT NULL;
        CREATE INDEX IF NOT EXISTS room_mentions_queued ON room_mentions(roomId, messageId, agentId) WHERE state = 'received';
        CREATE TABLE IF NOT EXISTS room_threads (
          id TEXT PRIMARY KEY,
          roomId TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
          title TEXT,
          startedById TEXT NOT NULL,
          startedByName TEXT NOT NULL,
          createdAt INTEGER NOT NULL,
          lastActivityAt INTEGER NOT NULL,
          closed INTEGER NOT NULL DEFAULT 0,
          generation INTEGER NOT NULL DEFAULT 1,
          forkSeq INTEGER NOT NULL,
          forkedFrom TEXT,
          digestedGeneration INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS room_threads_by_room ON room_threads(roomId, lastActivityAt);
        CREATE TABLE IF NOT EXISTS room_thread_log (
          roomId TEXT NOT NULL,
          threadId TEXT NOT NULL REFERENCES room_threads(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          id TEXT NOT NULL,
          producerId TEXT NOT NULL,
          authorId TEXT NOT NULL,
          authorName TEXT NOT NULL,
          audience TEXT NOT NULL,
          text TEXT NOT NULL,
          timestamp INTEGER NOT NULL,
          authorKind TEXT NOT NULL DEFAULT 'user',
          agentId TEXT,
          ref TEXT,
          mentions TEXT NOT NULL DEFAULT '[]',
          surface TEXT,
          PRIMARY KEY (threadId, seq),
          UNIQUE (threadId, id),
          UNIQUE (threadId, producerId)
        );
        CREATE TABLE IF NOT EXISTS room_thread_mentions (
          roomId TEXT NOT NULL,
          threadId TEXT NOT NULL,
          messageId TEXT NOT NULL,
          agentId TEXT NOT NULL,
          state TEXT NOT NULL,
          submissionId INTEGER,
          replyId TEXT,
          PRIMARY KEY (threadId, messageId, agentId),
          FOREIGN KEY (threadId, messageId) REFERENCES room_thread_log(threadId, id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS room_thread_mentions_by_agent ON room_thread_mentions(agentId, state);
      `);
      migrate(db);
      this.db = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close() {
    this.closed = true;
    this.db?.close();
    this.db = undefined;
  }

  async backup(destination: string, signal: AbortSignal) {
    this.open();
    const db = new Database(this.filename, { readonly: true, fileMustExist: true, timeout: 0 });
    try {
      await snapshotDatabase(db, destination, signal);
    } finally {
      db.close();
    }
    // Read the sequence list from the copy so it reflects exactly what was saved.
    const snapshot = new Database(destination, { readonly: true });
    try {
      return snapshot.prepare(`
        SELECT rooms.id AS roomId, COALESCE(MAX(room_log.seq), 0) AS lastSeq
        FROM rooms LEFT JOIN room_log ON room_log.roomId = rooms.id GROUP BY rooms.id ORDER BY rooms.id
      `).all() as { roomId: string; lastSeq: number }[];
    } finally {
      snapshot.close();
    }
  }

  onEvent(listener: (event: RoomEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(event: RoomEvent) {
    for (const listener of this.listeners) listener(event);
  }

  room(id: string): Room | undefined {
    return this.open().prepare("SELECT id, ownerUserId, hostPeer, archivedAt FROM rooms WHERE id = ?").get(id) as Room | undefined;
  }

  projects(ownerUserId: string) {
    return new ChatProjectStore(this.dataDir, ownerUserId === "local" ? undefined : ownerUserId);
  }

  projectAccess(id: string, owner: string, agentId: string, paths: "host" | "container" | "linked" = "host") {
    if (this.room(id)?.hostPeer) {
      const { linked } = this;
      if (!linked) throw new Error("Linked rooms unavailable");
      return {
        filesPath: undefined,
        attach: (source: RoomAttachment, name: string, mayWrite: () => boolean, signal?: AbortSignal) =>
          linked.attach(id, agentId, source, name, mayWrite, signal),
        prompt: () => linked.project(id, agentId),
        execute: (name: string, args: unknown, _author: string, mayWrite: () => boolean) =>
          mayWrite() ? linked.tool(id, agentId, name, args, paths === "container") : { isError: true, error: "Room membership ended." },
      };
    }
    const project = {
      id, store: this.projects(owner),
      visibleFilesDir: paths === "container" ? CONTAINER_PROJECT_FILES_DIR : paths === "linked" ? null : undefined,
    };
    return {
      filesPath: project.store.filesDirectory(id),
      attach: (source: RoomAttachment, name: string, mayWrite: () => boolean) => attachRoomFile(project, source, name, mayWrite),
      prompt: async () => {
        const [prompt, agents] = [await roomProjectPrompt(project), this.agentsPrompt(id, agentId)];
        return { ...prompt, ...(agents && { agents }) };
      },
      execute: (name: string, args: unknown, author: string, mayWrite: () => boolean) =>
        executeRoomProjectTool(name, args, project, author, mayWrite),
    };
  }

  ensureRoom(id: string, ownerUserId: string, createdAt: number) {
    this.open().prepare("INSERT OR IGNORE INTO rooms (id, ownerUserId, createdAt) VALUES (?, ?, ?)").run(id, ownerUserId, createdAt);
  }

  ensureMirror(id: string, ownerUserId: string, hostPeer: string): boolean {
    if (!isSafeChatProjectId(id)) return false;
    const room = this.room(id);
    if (room) return room.hostPeer === hostPeer && room.ownerUserId === ownerUserId;
    if (this.localProjectExists(id)) return false;
    this.open().prepare("INSERT INTO rooms (id, ownerUserId, createdAt, hostPeer) VALUES (?, ?, ?, ?)")
      .run(id, ownerUserId, Date.now(), hostPeer);
    return true;
  }

  private localProjectExists(id: string) {
    if (this.projects("local").exists(id)) return true;
    try {
      return fs.readdirSync(path.join(this.dataDir, "sessions", "users"), { withFileTypes: true })
        .some((user) => user.isDirectory() && isSafeChatProjectId(user.name) && this.projects(user.name).exists(id));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  async create(ownerUserId: string, name: string, agentIds: RoomAgentInput[]): Promise<RoomSummary> {
    const agents = agentIds.map(agentInput);
    checkAgentNames(agents);
    const projects = this.projects(ownerUserId);
    const project = await projects.create(name);
    try {
      const db = this.open();
      db.transaction(() => {
        this.ensureRoom(project.id, ownerUserId, project.createdAt);
        const insert = db.prepare("INSERT INTO room_agents (roomId, agentId, generation, joinSeq, peer) VALUES (?, ?, 1, 0, ?)");
        for (const { id, peer } of agents) insert.run(project.id, id, peer);
      }).immediate();
    } catch (error) {
      await projects.delete(project.id);
      throw error;
    }
    for (const { id: agentId } of agents) this.emit({ type: "agentAdded", roomId: project.id, agentId });
    return { id: project.id, name: project.name, role: "owner", ownerUserId, archived: false };
  }

  /** The name of a room is the name of the chat project of its owner. Returns undefined if the user no longer owns it. */
  async rename(id: string, userId: string, name: string): Promise<RoomSummary | undefined> {
    const project = await this.projects(userId).update(id, { name }, () => this.roleOf(id, userId) === "owner");
    if (!project) return;
    this.emit({ type: "renamed", roomId: id });
    return { id, name: project.name, role: "owner", ownerUserId: userId, archived: this.isArchived(id) };
  }

  roleOf(id: string, userId: string): RoomSummary["role"] | undefined {
    const room = this.room(id);
    if (room?.ownerUserId === userId) return "owner";
    if (room?.hostPeer) return "write";
    const db = this.open();
    const explicit = db.prepare("SELECT mode FROM room_members WHERE roomId = ? AND userId = ?")
      .pluck().get(id, userId) as RoomAccessMode | undefined;
    const general = db.prepare("SELECT mode FROM room_general_access WHERE roomId = ?")
      .pluck().get(id) as RoomAccessMode | undefined;
    if (general && canUseRooms(userId === "local" ? undefined : userId)) {
      return explicit === "write" ? explicit : general;
    }
    return explicit;
  }

  mayAccess(id: string, userId: string): boolean {
    return this.roleOf(id, userId) !== undefined;
  }

  async resolve(id: string, userId: string): Promise<RoomSummary | undefined> {
    if (!isSafeChatProjectId(id)) return;
    const room = this.room(id);
    if (room && (room.hostPeer || !this.mayAccess(id, userId))) return;

    const ownerUserId = room?.ownerUserId ?? userId;
    const projects = this.projects(ownerUserId);
    const project = await projects.get(id);
    if (!project) return;
    if (!room) {
      // An async project read can finish after the deletion has already removed its room.
      if (!projects.exists(id)) return;
      this.ensureRoom(id, ownerUserId, project.createdAt);
    }
    const role = this.roleOf(id, userId);
    if (role) return { id, name: project.name, role, ownerUserId, archived: this.isArchived(id) };
  }

  /**
   * Resolves accessible room metadata without updating unread state or reading the room log.
   * With `onUnreadable`, a room whose metadata cannot be read is reported and left out.
   */
  async listAccessibleRooms(userId: string, { archived = false, onUnreadable }: {
    archived?: boolean; onUnreadable?: (roomId: string, error: unknown) => void;
  } = {}): Promise<RoomSummary[]> {
    const rooms = this.open().prepare(`
      SELECT id, archivedAt FROM rooms
      WHERE hostPeer IS NULL AND archivedAt IS ${archived ? "NOT NULL" : "NULL"} AND (ownerUserId = ? OR id IN (SELECT roomId FROM room_members WHERE userId = ?)
        OR id IN (SELECT roomId FROM room_general_access))
      ORDER BY createdAt, id
    `).all(userId, userId) as Array<Pick<Room, "id" | "archivedAt">>;
    const archivedAt = new Map(rooms.map((room) => [room.id, room.archivedAt]));
    const summaries = await Promise.all(rooms.map(({ id }) => this.resolve(id, userId).catch((error: unknown) => {
      if (!onUnreadable) throw error;
      onUnreadable(id, error);
      return undefined;
    })));
    return summaries.flatMap((room) => room && this.mayAccess(room.id, userId)
      ? [{ ...room, archivedAt: archivedAt.get(room.id) }] : []);
  }

  /** Lists the rooms the user can reach: the live ones, or only the archived ones with `archived`. */
  async list(userId: string, options?: { archived?: boolean }): Promise<RoomListItem[]> {
    const summaries = await this.listAccessibleRooms(userId, options);
    return summaries.flatMap((room) => {
      if (!room || !this.mayAccess(room.id, userId)) return [];
      const { id } = room;
      const db = this.open();
      const state = this.listedState(id, userId);
      // Thread runs make the room busy, but a thread reply never lights the room's unread mark.
      const unread = !this.runs.has(id) && !!db.prepare(`
        SELECT 1 FROM room_log WHERE roomId = ? AND seq > ?
        AND (authorKind = 'agent' OR (authorKind = 'user' AND authorId != ?)) LIMIT 1
      `).get(id, state.readSeq, userId);
      // The newest message of a person or an agent. Thread summaries and subagent reports are not messages.
      const last = this.newestMessage(id, undefined, "any");
      const { archivedAt, ...metadata } = room;
      return [{ ...metadata, pinned: !!state.pinned, unread, working: this.runs.has(id) || this.threadWorking(id),
        roomWorking: this.runs.has(id),
        ...(last && { lastMessageAt: last.timestamp }),
        lastMessage: last ? {
          author: last.authorName,
          // Without text, the projected message names its files.
          text: activityExcerpt(last.text.trim() ? last.text : projectRoomMessage(last).text),
          // A post that an agent made for the viewer has an agent ID, so it is not their own.
          ...(last.authorKind === "user" && !last.agentId && last.authorId === userId && { own: true as const }),
        } : null,
        ...(archivedAt != null && { archivedAt }) }];
    });
  }

  /** The room state of a user who lists the room. The first listing sets the read position and the thread baseline. */
  listedState(roomId: string, userId: string) {
    const db = this.open();
    db.prepare(`
      INSERT INTO room_user_state (roomId, userId, readSeq, threadBaselineAt) VALUES (?, ?, ?, ?)
      ON CONFLICT (roomId, userId) DO UPDATE SET readSeq = COALESCE(readSeq, excluded.readSeq),
        threadBaselineAt = COALESCE(threadBaselineAt, excluded.threadBaselineAt)
      WHERE readSeq IS NULL OR threadBaselineAt IS NULL
    `).run(roomId, userId, this.lastSeq(roomId), this.clock());
    return db.prepare("SELECT pinned, readSeq, threadBaselineAt FROM room_user_state WHERE roomId = ? AND userId = ?")
      .get(roomId, userId) as { pinned: number; readSeq: number; threadBaselineAt: number };
  }

  /** The thread baseline of a user in a room. Absent until the first listing of the room, and this does not set it. */
  threadBaselineAt(roomId: string, userId: string): number | undefined {
    return this.open().prepare("SELECT threadBaselineAt FROM room_user_state WHERE roomId = ? AND userId = ?")
      .pluck().get(roomId, userId) as number | null | undefined ?? undefined;
  }

  /** The newest message of a thread from an agent or from another person: what the unread mark of the room counts. */
  newestUnreadable(threadId: string, userId: string): { seq: number; timestamp: number } | undefined {
    return this.open().prepare(`
      SELECT seq, timestamp FROM room_thread_log WHERE threadId = ?
      AND (authorKind = 'agent' OR (authorKind = 'user' AND authorId != ?)) ORDER BY seq DESC LIMIT 1
    `).get(threadId, userId) as { seq: number; timestamp: number } | undefined;
  }

  threadReadSeq(threadId: string, userId: string): number {
    return this.open().prepare("SELECT readSeq FROM room_thread_user_state WHERE threadId = ? AND userId = ?")
      .pluck().get(threadId, userId) as number | undefined ?? 0;
  }

  markThreadRead(roomId: string, threadId: string, userId: string, seq: number) {
    const next = Math.min(seq, this.lastSeq(roomId, threadId));
    if (next <= this.threadReadSeq(threadId, userId)) return;
    this.open().prepare(`
      INSERT INTO room_thread_user_state (threadId, userId, readSeq) VALUES (?, ?, ?)
      ON CONFLICT (threadId, userId) DO UPDATE SET readSeq = MAX(readSeq, excluded.readSeq)
    `).run(threadId, userId, next);
    this.emit({ type: "threadRead", roomId, userId });
  }

  /**
   * The newest message of a room or thread from a person, from an agent, or from either. An agent message is one
   * that the feed shows as an agent message, which includes a post that an agent made for a user.
   */
  newestMessage(roomId: string, threadId: string | undefined, from: "agent" | "person" | "any", before?: number): RoomMessage | undefined {
    const scope = scopeOf(threadId);
    const agent = "(authorKind = 'agent' OR (authorKind = 'user' AND agentId IS NOT NULL))";
    const person = "(authorKind = 'user' AND agentId IS NULL)";
    const filter = from === "agent" ? agent : from === "person" ? person : `(${agent} OR ${person})`;
    const row = this.open().prepare(projectedLog(scope) + ` WHERE ${scope.key} = ? AND ${filter} AND seq < ? ORDER BY seq DESC LIMIT 1`)
      .get(threadId ?? roomId, before ?? Number.MAX_SAFE_INTEGER) as StoredMessage | undefined;
    return row && decode(row);
  }

  /**
   * The messages from the previous message of the agent of `reply`, at most the last 20, and the messages
   * that `reply` answers. Oldest first.
   */
  messagesBeforeReply(roomId: string, reply: RoomMessage, threadId?: string): RoomMessage[] {
    const scope = scopeOf(threadId);
    const rows = (this.open().prepare(projectedLog(scope) + ` WHERE ${scope.key} = ? AND seq < ? AND seq >= COALESCE((
        SELECT MAX(seq) FROM ${scope.log} WHERE ${scope.key} = ? AND agentId = ? AND authorKind != 'subagent' AND seq < ?
      ), 0) ORDER BY seq DESC LIMIT 20`)
      .all(threadId ?? roomId, reply.seq, threadId ?? roomId, reply.agentId, reply.seq) as StoredMessage[]).map(decode).reverse();
    const answered = (reply.replyTo ?? []).filter((id) => !rows.some((row) => row.id === id))
      .flatMap((id) => this.message(roomId, id, threadId) ?? []);
    return [...answered, ...rows].sort((a, b) => a.seq - b.seq);
  }

  /** The accounts that wrote in a room or thread. */
  writers(roomId: string, threadId?: string): string[] {
    const { log, key } = scopeOf(threadId);
    return this.open().prepare(`SELECT DISTINCT authorId FROM ${log} WHERE ${key} = ? AND authorKind = 'user' AND agentId IS NULL`)
      .pluck().all(threadId ?? roomId) as string[];
  }

  message(roomId: string, id: string, threadId?: string): RoomMessage | undefined {
    const scope = scopeOf(threadId);
    const row = this.open().prepare(projectedLog(scope) + ` WHERE ${scope.key} = ? AND id = ?`)
      .get(threadId ?? roomId, id) as StoredMessage | undefined;
    return row && decode(row);
  }

  /** The agent that a person mentioned last in a thread. */
  lastMentionedAgent(threadId: string): string | undefined {
    const mentions = this.open().prepare(`
      SELECT mentions FROM room_thread_log WHERE threadId = ? AND authorKind = 'user' AND agentId IS NULL AND mentions != '[]'
      ORDER BY seq DESC LIMIT 1
    `).pluck().get(threadId) as string | undefined;
    return mentions === undefined ? undefined : (JSON.parse(mentions) as string[]).at(-1);
  }

  liveRuns(roomId: string, threadId?: string): RoomRunStatus[] {
    return [...this.runs.get(threadId === undefined ? roomId : "thread:" + threadId)?.values() ?? []];
  }

  isArchived(roomId: string): boolean {
    return this.room(roomId)?.archivedAt != null;
  }

  setArchived(roomId: string, archived: boolean) {
    this.open().prepare("UPDATE rooms SET archivedAt = ? WHERE id = ?").run(archived ? Date.now() : null, roomId);
  }

  /** Whether agents in the room may read the owner's direct chat and private threads. A mirror has its host's value. */
  ownerHistory(roomId: string): boolean {
    const room = this.room(roomId);
    if (!room) return false;
    if (room.hostPeer) return !!this.linked?.ownerHistory(room.hostPeer, roomId);
    return !!this.open().prepare("SELECT ownerHistory FROM rooms WHERE id = ?").pluck().get(roomId);
  }

  setOwnerHistory(roomId: string, enabled: boolean) {
    this.open().prepare("UPDATE rooms SET ownerHistory = ? WHERE id = ?").run(enabled ? 1 : 0, roomId);
    this.emit({ type: "ownerHistoryChanged", roomId });
  }

  peerRow(row: RoomMessage, threadId?: string): PeerRoomMessage {
    const starter = this.mentionLog.starterOf(row.roomId, threadId, row.id);
    // Only the gateway that holds the room reads the record of an answer.
    const peer = { ...row, answered: undefined };
    return starter?.surface ? { ...peer, starter } : peer;
  }

  setPinned(roomId: string, userId: string, pinned: boolean) {
    this.open().prepare(`
      INSERT INTO room_user_state (roomId, userId, pinned) VALUES (?, ?, ?)
      ON CONFLICT (roomId, userId) DO UPDATE SET pinned = excluded.pinned
    `).run(roomId, userId, Number(pinned));
  }

  markRead(roomId: string, userId: string, seq: number) {
    this.open().prepare(`
      INSERT INTO room_user_state (roomId, userId, readSeq) VALUES (?, ?, ?)
      ON CONFLICT (roomId, userId) DO UPDATE SET readSeq = MAX(COALESCE(readSeq, 0), excluded.readSeq)
    `).run(roomId, userId, Math.min(seq, this.lastSeq(roomId)));
  }

  shares(roomId: string): RoomShare[] {
    const db = this.open();
    const members = db.prepare("SELECT userId AS id, mode FROM room_members WHERE roomId = ? ORDER BY userId")
      .all(roomId) as { id: string; mode: RoomAccessMode }[];
    const shares: RoomShare[] = members.map((member) => ({ kind: "user", ...member }));
    const general = db.prepare("SELECT mode FROM room_general_access WHERE roomId = ?")
      .pluck().get(roomId) as RoomAccessMode | undefined;
    if (general) shares.push({ kind: "all", mode: general });
    return shares;
  }

  /** True when a person other than this one can read the room: its owner, a share or a channel. Agents do not count. */
  othersMayRead(roomId: string, userId: string): boolean {
    return this.room(roomId)?.ownerUserId !== userId || this.channelBindings(roomId).length > 0 ||
      this.shares(roomId).some((share) => share.kind === "all" || share.id !== userId);
  }

  replaceShares(roomId: string, shares: RoomShare[]) {
    const db = this.open();
    db.transaction(() => {
      db.prepare("DELETE FROM room_members WHERE roomId = ?").run(roomId);
      db.prepare("DELETE FROM room_general_access WHERE roomId = ?").run(roomId);
      const addMember = db.prepare("INSERT INTO room_members (roomId, userId, mode) VALUES (?, ?, ?)");
      const addGeneral = db.prepare("INSERT INTO room_general_access VALUES (?, ?)");
      for (const share of shares) {
        if (share.kind === "user") addMember.run(roomId, share.id, share.mode);
        else addGeneral.run(roomId, share.mode);
      }
    }).immediate();
    this.emit({ type: "accessChanged", roomId });
  }

  addMember(roomId: string, userId: string, mode: RoomAccessMode = "read") {
    if (this.roleOf(roomId, userId) === "owner") return;
    this.open().prepare(`
      INSERT INTO room_members (roomId, userId, mode) VALUES (?, ?, ?)
      ON CONFLICT (roomId, userId) DO UPDATE SET mode = excluded.mode
    `).run(roomId, userId, mode);
    this.emit({ type: "accessChanged", roomId, userId });
  }

  removeMember(roomId: string, userId: string): boolean {
    const { changes } = this.open().prepare("DELETE FROM room_members WHERE roomId = ? AND userId = ?").run(roomId, userId);
    if (changes) this.emit({ type: "accessChanged", roomId, userId });
    return changes > 0;
  }

  addAgent(roomId: string, agent: RoomAgentInput) {
    const { id: agentId, peer } = agentInput(agent);
    const db = this.open();
    const previous = this.membership(roomId, agentId);
    if (previous?.peer === peer) return;
    if (previous && (!previous.peer || !peer)) throw new RoomAgentConflict("An agent with that ID is already in the room");
    checkAgentNames([{ id: agentId, peer }, ...this.memberships(roomId).filter((entry) => entry.agentId !== agentId)
      .map((entry) => ({ id: entry.agentId, peer: entry.peer ?? null }))]);
    db.transaction(() => {
      if (previous) this.deleteAgentRow(previous);
      db.prepare(`
        INSERT INTO room_agents (roomId, agentId, generation, joinSeq, peer)
        VALUES (?, ?, COALESCE((SELECT generation FROM room_agent_generations WHERE roomId = ? AND agentId = ?), 0) + 1, ?, ?)
      `).run(roomId, agentId, roomId, agentId, this.lastSeq(roomId), peer);
    }).immediate();
    if (previous) this.agentRemoved(previous);
    this.emit({ type: "agentAdded", roomId, agentId });
  }

  removeAgent(roomId: string, agentId: string) {
    return this.afterChannelCommits(roomId, () => {
      const membership = this.membership(roomId, agentId);
      if (!membership) return;
      this.open().transaction(() => this.deleteAgentRow(membership)).immediate();
      this.agentRemoved(membership);
    });
  }

  private deleteAgentRow({ roomId, agentId, generation }: RoomMembership) {
    const db = this.open();
    const outcome = `failed: ${this.memberName(roomId, agentId)} left the room`;
    db.prepare("DELETE FROM room_agents WHERE roomId = ? AND agentId = ?").run(roomId, agentId);
    db.prepare("INSERT OR REPLACE INTO room_agent_generations VALUES (?, ?, ?)").run(roomId, agentId, generation);
    for (const table of ["room_mentions", "room_thread_mentions"]) {
      db.prepare(`UPDATE ${table} SET state = 'ended', pending = 0, outcome = COALESCE(outcome, ?) WHERE roomId = ? AND agentId = ? AND state IN ('received', 'working')`)
        .run(outcome, roomId, agentId);
    }
  }

  private agentRemoved(membership: RoomMembership) {
    const { roomId, agentId } = membership;
    this.setReady(membership, false);
    this.emit({ type: "agentRemoved", roomId, agentId, membership });
  }

  addMirrorAgent(roomId: string, agentId: string, generation: number, joinSeq: number) {
    if (!this.room(roomId)?.hostPeer) throw new Error("Mirror room required");
    const { changes } = this.open().prepare(`
      INSERT OR IGNORE INTO room_agents (roomId, agentId, generation, joinSeq) VALUES (?, ?, ?, ?)
    `).run(roomId, agentId, generation, joinSeq);
    if (changes) this.emit({ type: "agentAdded", roomId, agentId });
  }

  mirrorSynced(roomId: string, agentId: string) {
    this.emit({ type: "mirrorSynced", roomId, agentId });
  }

  setReady({ roomId, agentId, generation }: RoomMembership, ready: boolean) {
    const agents = this.ready.get(roomId) ?? new Map<string, number>();
    if (ready) agents.set(agentId, generation);
    else agents.delete(agentId);
    if (agents.size) this.ready.set(roomId, agents);
    else this.ready.delete(roomId);
    if (!ready) {
      this.setRun(roomId, agentId);
      for (const threadId of this.threadIds(roomId)) this.setRun(roomId, agentId, undefined, threadId);
    }
    this.emit({ type: "agentStatus", roomId });
  }

  present({ roomId, agentId, generation, peer }: RoomMembership) {
    return !peer || this.ready.get(roomId)?.get(agentId) === generation;
  }

  setRun(roomId: string, agentId: string, run?: RoomAgentRun, threadId?: string) {
    if (run && !this.room(roomId)?.hostPeer) {
      // A resumed turn and a joined mention show with the first mention of their run.
      const anchor = this.liveRunAnchor(roomId, agentId, threadId) ?? run.messageId;
      const starter = this.mentionLog.starterOf(roomId, threadId, anchor);
      if (starter) run = { ...run, messageId: anchor, startedBy: { id: starter.id, name: starter.name } };
      this.mentionLog.recordTurn(roomId, threadId, agentId, run.runId, anchor);
    }
    const key = threadId === undefined ? roomId : "thread:" + threadId;
    const agents = this.runs.get(key) ?? new Map<string, RoomRunStatus>();
    const previous = agents.get(agentId);
    if (previous?.runId === run?.runId && previous?.messageId === run?.messageId) return;
    if (run) agents.set(agentId, { agentId, ...run });
    else agents.delete(agentId);
    if (agents.size) this.runs.set(key, agents);
    else this.runs.delete(key);
    this.emit({ type: "agentStatus", roomId, ...(threadId !== undefined && { threadId }), agentId, messageIds: [] });
  }

  private threadIds(roomId: string) {
    return this.open().prepare("SELECT id FROM room_threads WHERE roomId = ?").pluck().all(roomId) as string[];
  }

  private threadWorking(roomId: string) {
    return this.runs.size > 0 && this.threadIds(roomId).some((id) => this.runs.has("thread:" + id));
  }

  agentProgress(roomId: string, agentId: string, messageIds?: string[], threadId?: string) {
    const db = this.open();
    const { mentions: table, key } = scopeOf(threadId);
    const base = `SELECT messageId, state FROM ${table} WHERE ${key} = ? AND agentId = ? AND state IN ('working', 'ended')`;
    const scopeId = threadId ?? roomId;
    const mentions = messageIds === undefined ? db.prepare(base).all(scopeId, agentId)
      : messageIds.flatMap((id) => db.prepare(base + " AND messageId = ?").all(scopeId, agentId, id));
    const run = this.runs.get(threadId === undefined ? roomId : "thread:" + threadId)?.get(agentId);
    return { run, mentions: mentions as RoomMentionProgress[] };
  }

  applyRemoteProgress(member: RoomMembership, run: RoomAgentRun | undefined, mentions: RoomMentionProgress[], threadId?: string) {
    const { roomId, agentId } = member;
    const db = this.open();
    const { mentions: table, key } = scopeOf(threadId);
    const changed = db.transaction(() => {
      const update = db.prepare(`
        UPDATE ${table} SET state = @state WHERE ${key} = @scope AND agentId = @agentId AND messageId = @messageId
        AND (state = 'received' OR (@state = 'ended' AND state = 'working'))
      `);
      return mentions.reduce((count, item) => count + update.run({ scope: threadId ?? roomId, agentId, ...item }).changes, 0);
    }).immediate();
    this.anchorMentions(roomId, agentId, threadId, mentions.filter(({ state }) => state === "working").map(({ messageId }) => messageId));
    const author = run && this.mentionLog.starterOf(roomId, threadId, run.messageId);
    if (this.present(member)) {
      this.setRun(roomId, agentId, author && run ? { ...run, startedBy: { id: author.id, name: author.name } } : undefined, threadId);
    }
    if (changed) this.emit({ type: "agentStatus", roomId, ...(threadId !== undefined && { threadId }) });
  }

  endSeededMentions({ roomId, agentId }: RoomMembership, through: number) {
    const { changes } = this.open().prepare(`
      UPDATE room_mentions SET state = 'ended'
      WHERE roomId = ? AND agentId = ? AND state IN ('received', 'working')
        AND messageId IN (SELECT id FROM room_log WHERE roomId = ? AND seq <= ?)
    `).run(roomId, agentId, roomId, through);
    if (changes) this.emit({ type: "agentStatus", roomId });
  }

  membership(roomId: string, agentId: string): RoomMembership | undefined {
    return this.open().prepare(`
      SELECT room_agents.*, rooms.ownerUserId, rooms.hostPeer FROM room_agents JOIN rooms ON rooms.id = roomId
      WHERE roomId = ? AND agentId = ?
    `).get(roomId, agentId) as RoomMembership | undefined;
  }

  localMembership(roomId: string, agentId: string): RoomMembership | undefined {
    const membership = this.membership(roomId, agentId);
    return membership?.peer ? undefined : membership;
  }

  memberships(roomId: string): RoomMembership[] {
    return this.open().prepare(`
      SELECT room_agents.*, rooms.ownerUserId FROM room_agents JOIN rooms ON rooms.id = roomId
      WHERE roomId = ? ORDER BY agentId
    `).all(roomId) as RoomMembership[];
  }

  peerMemberships(peer: string): RoomMembership[] {
    return this.open().prepare(`
      SELECT room_agents.*, rooms.ownerUserId FROM room_agents JOIN rooms ON rooms.id = roomId
      WHERE peer = ? ORDER BY roomId, agentId
    `).all(peer) as RoomMembership[];
  }

  mirrors(): (Room & { hostPeer: string })[] {
    if (!this.db && !fs.existsSync(this.filename)) return [];
    return this.open().prepare("SELECT id, ownerUserId, hostPeer FROM rooms WHERE hostPeer IS NOT NULL")
      .all() as (Room & { hostPeer: string })[];
  }

  roomsForAgent(agentId: string): { roomId: string }[] {
    return this.open().prepare("SELECT roomId FROM room_agents WHERE agentId = ? AND peer IS NULL ORDER BY roomId")
      .all(agentId) as { roomId: string }[];
  }

  agentsForRoom(roomId: string): string[] {
    return this.memberships(roomId).filter((member) => this.present(member)).map(({ agentId }) => agentId);
  }

  channelBinding({ surface, workspace, channelId }: ChannelAddress) {
    if (!this.db && !fs.existsSync(this.filename)) return;
    return this.open().prepare("SELECT * FROM room_channels WHERE surface = ? AND workspace = ? AND channelId = ?")
      .get(surface, workspace, channelId) as RoomChannelBinding | undefined;
  }

  channelCursor(bindingId: string, agentId: string) {
    return this.open().prepare("SELECT id, timestamp FROM channel_cursors WHERE bindingId = ? AND agentId = ?")
      .get(bindingId, agentId) as ChannelMessage | undefined;
  }

  channelBindings(roomId: string) {
    return this.open().prepare("SELECT * FROM room_channels WHERE roomId = ? ORDER BY createdAt, id")
      .all(roomId) as RoomChannelBinding[];
  }

  bindChannel(roomId: string, boundBy: string, address: ChannelAddress, createdAt: number) {
    const db = this.open();
    return db.transaction(() => {
      const existing = this.channelBinding(address);
      if (existing) return existing;
      const binding: RoomChannelBinding = { ...address, id: randomUUID(), roomId, boundBy, createdAt };
      db.prepare(`
        INSERT INTO room_channels (id, roomId, surface, workspace, channelId, boundBy, createdAt)
        VALUES (@id, @roomId, @surface, @workspace, @channelId, @boundBy, @createdAt)
      `).run(binding);
      return binding;
    }).immediate();
  }

  // Pi persists its transaction after the callback returns. Hold off revocations
  // through that write so deleted staging cannot enter a newly committed turn.
  holdChannelCommit(roomId: string) {
    let done!: () => void;
    const commit = new Promise<void>((resolve) => { done = resolve; });
    const pending = this.channelCommits.get(roomId) ?? new Set<Promise<void>>();
    pending.add(commit);
    this.channelCommits.set(roomId, pending);
    return () => {
      pending.delete(commit);
      if (!pending.size) this.channelCommits.delete(roomId);
      done();
    };
  }

  private async afterChannelCommits<T>(roomId: string, revoke: () => T): Promise<T> {
    let pending: Set<Promise<void>> | undefined;
    while ((pending = this.channelCommits.get(roomId))) await Promise.all(pending);
    return revoke();
  }

  unbindChannel(roomId: string, id: string) {
    return this.afterChannelCommits(roomId, () => this.open().prepare(
      "DELETE FROM room_channels WHERE roomId = ? AND id = ?",
    ).run(roomId, id).changes > 0);
  }

  deleteRoom(roomId: string, ownerUserId: string) {
    return this.afterChannelCommits(roomId, () => {
      if (!this.db && !fs.existsSync(this.filename)) return;
      const memberships = this.memberships(roomId);
      const threads = this.threadIds(roomId);
      const { changes } = this.open().prepare("DELETE FROM rooms WHERE id = ? AND ownerUserId = ?").run(roomId, ownerUserId);
      if (changes) {
        this.ready.delete(roomId);
        this.runs.delete(roomId);
        for (const threadId of threads) this.runs.delete("thread:" + threadId);
        this.emit({ type: "roomDeleted", roomId, memberships });
      }
    });
  }

  lastSeq(roomId: string, threadId?: string): number {
    const { log, key } = scopeOf(threadId);
    const row = this.open().prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM ${log} WHERE ${key} = ?`)
      .get(threadId ?? roomId) as { seq: number };
    return row.seq;
  }

  hasProducer(roomId: string, producerId: string) {
    return !!this.open().prepare("SELECT 1 FROM room_log WHERE roomId = ? AND producerId = ?").get(roomId, producerId);
  }

  private insertLog(row: Omit<StoredMessage, "mentionStates" | "replyTo">, threadId?: string) {
    const columns = "roomId, seq, id, producerId, authorId, authorName, audience, text, timestamp, authorKind, agentId, ref, mentions, surface, completion, attachments";
    const values = "@roomId, @seq, @id, @producerId, @authorId, @authorName, @audience, @text, @timestamp, @authorKind, @agentId, @ref, @mentions, @surface, @completion, @attachments";
    const db = this.open();
    if (threadId === undefined) db.prepare(`INSERT INTO room_log (${columns}) VALUES (${values})`).run(row);
    else db.prepare(`INSERT INTO room_thread_log (threadId, ${columns}) VALUES (@threadId, ${values})`).run({ ...row, threadId });
  }

  applyMirrorRows(roomId: string, rows: readonly PeerRoomMessage[]): number {
    if (!this.room(roomId)?.hostPeer) throw new Error("Mirror room required");
    const db = this.open();
    const inserted: RoomMessage[] = [];
    const members = new Map(this.memberships(roomId).map((member) => [member.agentId, member]));
    const last = db.transaction(() => {
      let seq = this.lastSeq(roomId);
      for (const row of rows) {
        if (row.roomId !== roomId || row.seq > seq + 1) break;
        if (row.seq <= seq) continue;
        const { mentions, ref, completion, attachments, starter, ...stored } = row;
        this.insertLog({
          ...stored, authorKind: row.authorKind ?? "user", agentId: row.agentId ?? null, surface: row.surface ?? null,
          mentions: JSON.stringify(mentions ?? []), ref: ref ? JSON.stringify(ref) : null, completion: completion ? JSON.stringify(completion) : null,
          attachments: attachments?.length ? JSON.stringify(attachments) : null,
        });
        if (starter) db.prepare("UPDATE room_log SET starter = ? WHERE roomId = ? AND id = ?").run(JSON.stringify(starter), roomId, row.id);
        const addMention = db.prepare("INSERT INTO room_mentions (roomId, messageId, agentId, state, replyId) VALUES (?, ?, ?, ?, ?)");
        for (const agentId of new Set(mentions ?? [])) {
          const member = members.get(agentId);
          if (!member || row.seq <= member.joinSeq) continue;
          const status = row.mentionStates?.find((entry) => entry.agentId === agentId);
          addMention.run(roomId, row.id, agentId, status?.state ?? "received", status?.replyId ?? null);
        }
        if (row.agentId && row.replyTo?.length) {
          const reply = db.prepare("UPDATE room_mentions SET state = 'replied', replyId = ? WHERE roomId = ? AND messageId = ? AND agentId = ?");
          for (const id of row.replyTo) reply.run(row.id, roomId, id, row.agentId);
        }
        inserted.push(row);
        seq = row.seq;
      }
      return seq;
    }).immediate();
    for (const row of inserted) this.emit({ type: "appended", roomId, row });
    return last;
  }

  /**
   * Copies host rows of one thread onto the replica, in order, creating the thread on first sight.
   * Thread sequence numbers are their own namespace, so mentions need no join check.
   */
  applyMirrorThreadRows(roomId: string, thread: RoomThreadMirror, rows: readonly PeerRoomMessage[]): number {
    if (!this.room(roomId)?.hostPeer) throw new Error("Mirror room required");
    const db = this.open();
    const inserted: RoomMessage[] = [];
    const members = new Set(this.memberships(roomId).map((member) => member.agentId));
    const last = db.transaction(() => {
      db.prepare(`
        INSERT OR IGNORE INTO room_threads (id, roomId, startedById, startedByName, createdAt, lastActivityAt, forkSeq, forkedFrom)
        VALUES (@threadId, @roomId, @startedById, @startedByName, @createdAt, @createdAt, @forkSeq, @forkedFrom)
      `).run({ ...thread, roomId });
      if (!this.threadRow(roomId, thread.threadId)) throw new Error("Thread belongs to another room");
      let seq = this.lastSeq(roomId, thread.threadId);
      for (const row of rows) {
        if (row.roomId !== roomId || row.seq > seq + 1) break;
        if (row.seq <= seq) continue;
        const { mentions, ref, completion, attachments, starter, ...stored } = row;
        this.insertLog({
          ...stored, authorKind: row.authorKind ?? "user", agentId: row.agentId ?? null, surface: row.surface ?? null,
          mentions: JSON.stringify(mentions ?? []), ref: ref ? JSON.stringify(ref) : null, completion: completion ? JSON.stringify(completion) : null,
          attachments: attachments?.length ? JSON.stringify(attachments) : null,
        }, thread.threadId);
        if (starter) db.prepare("UPDATE room_thread_log SET starter = ? WHERE threadId = ? AND id = ?").run(JSON.stringify(starter), thread.threadId, row.id);
        const addMention = db.prepare(
          "INSERT INTO room_thread_mentions (roomId, threadId, messageId, agentId, state, replyId) VALUES (?, ?, ?, ?, ?, ?)");
        for (const agentId of new Set(mentions ?? [])) {
          if (!members.has(agentId)) continue;
          const status = row.mentionStates?.find((entry) => entry.agentId === agentId);
          addMention.run(roomId, thread.threadId, row.id, agentId, status?.state ?? "received", status?.replyId ?? null);
        }
        if (row.agentId && row.replyTo?.length) {
          const reply = db.prepare("UPDATE room_thread_mentions SET state = 'replied', replyId = ? WHERE threadId = ? AND messageId = ? AND agentId = ?");
          for (const id of row.replyTo) reply.run(row.id, thread.threadId, id, row.agentId);
        }
        inserted.push(row);
        seq = row.seq;
      }
      return seq;
    }).immediate();
    for (const row of inserted) this.emit({ type: "threadAppended", roomId, threadId: thread.threadId, row });
    return last;
  }

  /** The descriptor a replica needs for one thread of a room. */
  mirrorThread(roomId: string, threadId: string): RoomThreadMirror | undefined {
    const thread = this.threadRow(roomId, threadId);
    return thread && {
      threadId, forkSeq: thread.forkSeq, forkedFrom: thread.forkedFrom, createdAt: thread.createdAt,
      startedById: thread.startedById, startedByName: thread.startedByName,
    };
  }

  /** Open threads of a room with their last sequence, for a reconnecting replica. */
  openMirrorThreads(roomId: string): (RoomThreadMirror & { lastSeq: number })[] {
    return (this.open().prepare("SELECT id FROM room_threads WHERE roomId = ? AND closed = 0 ORDER BY createdAt, id")
      .pluck().all(roomId) as string[]).flatMap((id) => {
      const thread = this.mirrorThread(roomId, id);
      return thread ? [{ ...thread, lastSeq: this.lastSeq(roomId, id) }] : [];
    });
  }

  /** Threads where the agent has any mention. */
  mentionedThreads(roomId: string, agentId: string): string[] {
    return this.open().prepare("SELECT DISTINCT threadId FROM room_thread_mentions WHERE roomId = ? AND agentId = ?")
      .pluck().all(roomId, agentId) as string[];
  }

  /** The present agents that a mention of an agent can reach: all but those of an older linked gateway. */
  mentionableAgents(roomId: string): string[] {
    return (this.open().prepare("SELECT agentId FROM room_agents WHERE roomId = ? AND agentMentions = 1 ORDER BY agentId")
      .pluck().all(roomId) as string[]).filter((agentId) => !agentId.includes("@") || !!this.membership(roomId, agentId)?.peer);
  }

  /** What the gateway of a borrowed agent said, kept for the time while it is offline. */
  /** Only with at least two agents that can mention each other. */
  private agentsPrompt(roomId: string, reader: string): string | undefined {
    const members = this.mentionableAgents(roomId).flatMap((id) => this.membership(roomId, id) ?? [])
      .filter((member) => this.present(member));
    if (members.length < 2 || !members.some(({ agentId }) => agentId === reader) || !agentConversationsOn()) return;
    return roomAgentsBlock(members.filter(({ agentId }) => agentId !== reader).map((member) => {
      const id = member.agentId;
      const role = member.peer ? this.linked?.advertised(member)?.description : getAgent(id)?.role;
      return { id: roomMentionId(id), name: this.memberName(roomId, id), ...(role && { role }) };
    }), configuredHopLimit());
  }

  setAgentMentions({ roomId, agentId }: RoomMembership, supported: boolean, displayName?: string) {
    this.open().prepare("UPDATE room_agents SET agentMentions = ?, displayName = COALESCE(?, displayName) WHERE roomId = ? AND agentId = ?")
      .run(Number(supported), displayName ?? null, roomId, agentId);
  }

  /** The name of an agent of this room, also while its gateway is offline. */
  memberName(roomId: string, agentId: string): string {
    const member = this.membership(roomId, agentId);
    if (!member?.peer) return this.agentName(agentId);
    return this.linked?.agentName(member) ?? this.open().prepare("SELECT displayName FROM room_agents WHERE roomId = ? AND agentId = ?")
      .pluck().get(roomId, agentId) as string | null ?? roomMentionId(agentId);
  }

  /** The live turn of an agent in a room or thread. */
  currentRun(roomId: string, agentId: string, threadId?: string): RoomRunStatus | undefined {
    return this.runs.get(threadId === undefined ? roomId : "thread:" + threadId)?.get(agentId);
  }

  /**
   * The one live run of an agent in a room or thread, as the message that started it. It comes from host records:
   * a waiting run, else the oldest run of the requests that the agent works on and of the requests in `taken`,
   * which a turn takes in now. The order that the gateway of a borrowed agent sends never decides it.
   */
  liveRunAnchor(roomId: string, agentId: string, threadId?: string, taken: readonly string[] = []): string | undefined {
    const waiting = this.mentionLog.openGroupsOf(roomId, threadId, agentId)[0]?.anchor;
    if (waiting) return waiting;
    const position = (id: string) => Number(id.slice(id.indexOf("_") + 1));
    const anchors = [...this.mentionLog.workingAnchors(roomId, threadId, agentId),
      ...taken.map((id) => this.mentionLog.mention(threadId, roomId, id, agentId)?.anchor ?? id)];
    return anchors.sort((a, b) => position(a) - position(b))[0];
  }

  private anchorMentions(roomId: string, agentId: string, threadId: string | undefined, messageIds: readonly string[]) {
    const anchor = this.liveRunAnchor(roomId, agentId, threadId) ?? this.currentRun(roomId, agentId, threadId)?.messageId ??
      this.liveRunAnchor(roomId, agentId, threadId, messageIds)!;
    for (const messageId of messageIds) {
      const mention = this.mentionLog.mention(threadId, roomId, messageId, agentId);
      if (mention && !mention.anchor) this.mentionLog.update(mention, { anchor });
    }
  }

  append(roomId: string, producerId: string, author: WebSender, text: string, metadata: RoomAuthor = { kind: "user" }, threadId?: string) {
    if (this.room(roomId)?.hostPeer) throw new Error("Mirror rooms require a host append");
    const db = this.open();
    const { log, mentions, key } = scopeOf(threadId);
    const scopeId = threadId ?? roomId;
    let mentionChanges = 0;
    const result = db.transaction(() => {
      const existing = db.prepare(`SELECT * FROM ${log} WHERE ${key} = ? AND producerId = ?`)
        .get(scopeId, producerId) as StoredMessage | undefined;
      const answer = metadata.kind === "user" ? metadata.answer : undefined;
      const saved = answer && db.prepare(`SELECT answered FROM ${log} WHERE ${key} = ? AND id = ?`)
        .pluck().get(scopeId, answer.to) as string | null | undefined;
      if (existing) {
        if (answer && (!saved || (JSON.parse(saved) as RoomAnswerRecord).message !== existing.id)) {
          throw new ThreadError(409, "This send ID was used for another message");
        }
        return { row: decode(existing), duplicate: true };
      }
      if (saved) throw new ThreadError(409, "This block already has an answer", publicAnswered(saved));
      if (answer) {
        // A typed message to an absent agent wakes nobody, so an answer to it would get lost.
        const asker = this.membership(roomId, answer.asker.id);
        if (!asker || !this.present(asker)) throw new ThreadError(409, `${answer.asker.name} is not available in this room now.`);
      }

      const agentTurn = metadata.kind === "agent" ? this.mentionLog.agentTurn({
        roomId, threadId, agentId: metadata.agentId, text, replyTo: metadata.replyTo ?? [], failed: metadata.failed,
        // With no agents, a mention stays plain text and wakes nobody.
        agents: this.isArchived(roomId) || !this.mentionableAgents(roomId).includes(metadata.agentId) || !agentConversationsOn()
          ? [] : this.mentionableAgents(roomId),
        anchor: this.liveRunAnchor(roomId, metadata.agentId, threadId, metadata.replyTo),
      }) : undefined;
      const settle = (rowId?: string) => metadata.kind === "agent" && agentTurn ? this.mentionLog.settleTurn({
        roomId, threadId, agentId: metadata.agentId, rowId, text, replyTo: metadata.replyTo ?? [], resumed: metadata.resumed ?? [],
        anchor: agentTurn.anchor, mentions: agentTurn.mentions, failed: metadata.failed,
      }) : 0;
      const seq = this.lastSeq(roomId, threadId) + 1;
      const timestamp = threadId === undefined ? Date.now() : this.clock();
      const row: StoredMessage = {
        roomId, seq, id: (threadId === undefined ? "r_" : "t_") + seq, producerId, authorId: author.id, authorName: author.name,
        audience: "room:" + roomId, text, timestamp,
        authorKind: metadata.kind,
        surface: metadata.kind === "user" ? metadata.surface ?? null : null,
        agentId: metadata.kind === "agent" || metadata.kind === "subagent" ? metadata.agentId
          : metadata.kind === "user" ? metadata.agentPost?.agentId ?? null : null,
        attachments: metadata.kind === "user" && metadata.attachments?.length ? JSON.stringify(metadata.attachments) : null,
        completion: metadata.kind === "subagent" ? JSON.stringify(metadata.completion) : null,
        ref: metadata.kind === "agent" && metadata.ref ? JSON.stringify(metadata.ref) : null,
        mentions: JSON.stringify(metadata.kind === "user"
          ? metadata.mentions ?? roomMentions(text, this.memberships(roomId).filter((member) => this.present(member) &&
              (member.peer || !member.agentId.includes("@"))).map(({ agentId }) => agentId)) : agentTurn?.mentions ?? []),
      };
      this.insertLog(row, threadId);
      if (metadata.kind === "user" && metadata.answer) {
        const record: RoomAnswerRecord = { by: { id: author.id, name: author.name }, at: timestamp, values: metadata.answer.values, message: row.id };
        db.prepare(`UPDATE ${log} SET answered = ? WHERE ${key} = ? AND id = ?`).run(JSON.stringify(record), scopeId, metadata.answer.to);
      }
      if (metadata.kind === "user" && metadata.agentPost) {
        db.prepare(`UPDATE ${log} SET starter = ? WHERE ${key} = ? AND id = ?`)
          .run(JSON.stringify(metadata.agentPost.starter), scopeId, row.id);
      }
      if (agentTurn?.anchor !== undefined) {
        // A turn that only had refused mentions to read about must not start another such turn. A turn that also
        // answered a mention did not start from the notice alone.
        const notice = agentTurn.open.length > 0 && metadata.kind === "agent" && !metadata.replyTo?.length && agentTurn.open
          .filter((group) => metadata.resumed?.includes(group.messageId))
          .every((group) => this.mentionLog.mentionsOf(roomId, threadId, group.messageId).every((mention) => mention.reason));
        db.prepare(`UPDATE ${log} SET anchor = ?, starter = ?, waiting = ?, notice = ? WHERE ${key} = ? AND id = ?`).run(
          agentTurn.anchor, JSON.stringify(agentTurn.starter), agentTurn.mentions.length ? GROUP_WAITING : null,
          Number(notice && !!metadata.resumed?.length), scopeId, row.id);
        for (const agentId of agentTurn.mentions) {
          const offline = Number(!this.present(this.membership(roomId, agentId)!));
          db.prepare(`INSERT INTO ${mentions} (${key}, messageId, agentId, state, pending, offline${threadId === undefined ? "" : ", roomId"}) VALUES (?, ?, ?, 'received', 1, ?${threadId === undefined ? "" : ", ?"})`)
            .run(scopeId, row.id, agentId, offline, ...(threadId === undefined ? [] : [roomId]));
          mentionChanges++;
        }
      }
      if (threadId !== undefined) this.touchThread(threadId, row, metadata.kind === "user");
      if (metadata.kind === "user") {
        const insert = db.prepare(`INSERT INTO ${mentions} (${key}, messageId, agentId, state${threadId === undefined ? "" : ", roomId"}) VALUES (?, ?, ?, 'received'${threadId === undefined ? "" : ", ?"})`);
        for (const agentId of new Set(JSON.parse(row.mentions) as string[])) {
          mentionChanges += (threadId === undefined ? insert.run(scopeId, row.id, agentId) : insert.run(scopeId, row.id, agentId, roomId)).changes;
        }
      }
      mentionChanges += settle(row.id);
      if (metadata.kind === "user" && metadata.channel && threadId === undefined) {
        const { delivery, agentId, message, history } = metadata.channel;
        const { bindingId, generation } = delivery.room;
        db.prepare(`
          INSERT INTO room_channel_inputs (roomId, seq, bindingId, agentId, generation, route, history)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(roomId, seq, bindingId, agentId, generation, JSON.stringify(delivery), history ?? null);
        db.prepare(`
          INSERT INTO channel_cursors (bindingId, agentId, id, timestamp) VALUES (?, ?, ?, ?)
          ON CONFLICT (bindingId, agentId) DO UPDATE SET id = excluded.id, timestamp = excluded.timestamp
          WHERE excluded.timestamp > channel_cursors.timestamp
        `).run(bindingId, agentId, message.id, message.timestamp);
      }
      return { row: decode(row), duplicate: false };
    }).immediate();
    if (!result.duplicate && metadata.kind === "agent" && result.row.mentions?.length) {
      this.agentMentioned?.(result.row, threadId);
    }
    if (!result.duplicate) {
      const answers = metadata.kind === "user" ? metadata.answer?.to : undefined;
      this.emit(threadId === undefined ? { type: "appended", roomId, row: result.row, ...(answers && { answers }) }
        : { type: "threadAppended", roomId, threadId, row: result.row, ...(answers && { answers }) });
    }
    if (mentionChanges) this.emit({ type: "agentStatus", roomId, ...(threadId !== undefined && { threadId }) });
    return result;
  }

  /**
   * The IDs that the gateway of a borrowed agent may name: open requests that this agent got, and messages of
   * its own that it has a resume for. Any other ID would let it choose who started its run.
   */
  ownTurnIds(roomId: string, agentId: string, { replyTo, resumed }: { replyTo?: string[]; resumed?: string[] }, threadId?: string) {
    const resuming = this.mentionLog.openGroupsOf(roomId, threadId, agentId).filter((group) => group.waiting === GROUP_RESUMING);
    return {
      replyTo: replyTo?.filter((messageId) => {
        const mention = this.mentionLog.mention(threadId, roomId, messageId, agentId);
        return !!mention && !mention.pending && (mention.state === "received" || mention.state === "working");
      }),
      resumed: resumed?.filter((messageId) => resuming.some((group) => group.messageId === messageId)),
    };
  }

  /** Ends what a turn answered without a message: an agent that has nothing to add posts none. */
  settleSilentTurn(roomId: string, producerId: string, metadata: Extract<AgentRoomAuthor, { kind: "agent" }>, threadId?: string) {
    const { agentId, replyTo = [], resumed = [] } = metadata;
    const changes = this.open().transaction(() => {
      const turn = this.mentionLog.agentTurn({ roomId, threadId, agentId, text: NO_REPLY_TOKEN, replyTo, agents: [],
        anchor: this.liveRunAnchor(roomId, agentId, threadId, replyTo) });
      if (!this.mentionLog.recordSilentTurn({ roomId, threadId, producerId, agentId, anchor: turn.anchor, ref: metadata.ref,
        afterSeq: this.lastSeq(roomId, threadId), timestamp: Date.now() })) return;
      return this.mentionLog.settleTurn({ roomId, threadId, agentId, text: NO_REPLY_TOKEN, replyTo, resumed, anchor: turn.anchor, mentions: [] });
    }).immediate();
    if (changes !== undefined && (changes || resumed.length)) this.mentionsChanged(roomId, threadId);
  }

  /** No row comes back for a `NO_REPLY` answer. */
  async appendFromAgent(roomId: string, agentId: string, producerId: string, author: WebSender, text: string, metadata: AgentRoomAuthor, threadId?: string) {
    if (this.room(roomId)?.hostPeer) {
      if (!this.linked) throw new Error("Linked rooms unavailable");
      return this.linked.append(roomId, agentId, producerId, author, text, metadata, threadId);
    }
    if (metadata.kind === "agent" && isNoReply(text)) return void this.settleSilentTurn(roomId, producerId, metadata, threadId);
    return this.append(roomId, producerId, author, text, metadata, threadId).row;
  }

  private threadRow(roomId: string, threadId: string) {
    return this.open().prepare("SELECT * FROM room_threads WHERE id = ? AND roomId = ?")
      .get(threadId, roomId) as StoredThread | undefined;
  }

  private describeThread(thread: StoredThread): RoomThreadDescription {
    const db = this.open();
    const last = db.prepare("SELECT text FROM room_thread_log WHERE threadId = ? AND authorKind != 'digest' ORDER BY seq DESC LIMIT 1")
      .pluck().get(thread.id) as string | undefined;
    const replies = db.prepare("SELECT COUNT(*) AS count, MAX(timestamp) AS last FROM room_thread_log WHERE threadId = ? AND authorKind != 'digest'")
      .get(thread.id) as { count: number; last: number | null };
    const authors = db.prepare(`
      SELECT agentId, authorId, authorName, MAX(seq) AS seq FROM room_thread_log WHERE threadId = ? AND authorKind != 'digest'
      GROUP BY COALESCE(agentId, authorId) ORDER BY seq DESC LIMIT 3
    `).all(thread.id) as { agentId: string | null; authorId: string; authorName: string }[];
    const source = thread.forkedFrom === null ? undefined : db.prepare(
      "SELECT authorName, text, timestamp FROM room_log WHERE roomId = ? AND id = ?",
    ).get(thread.roomId, thread.forkedFrom) as { authorName: string; text: string; timestamp: number } | undefined;
    return {
      id: thread.id, title: thread.title ?? "New thread", preview: firstLine(previewText(last ?? source?.text ?? ""), 120),
      createdAt: thread.createdAt, lastActivityAt: thread.lastActivityAt, closed: !!thread.closed, generation: thread.generation,
      startedBy: { id: thread.startedById, name: thread.startedByName }, working: this.runs.has("thread:" + thread.id),
      replyCount: replies.count,
      participants: authors.map((author) => author.agentId === null
        ? { id: author.authorId, name: author.authorName, kind: "user" as const }
        : { id: author.agentId, name: author.authorName, kind: "agent" as const }),
      workingAgents: [...(this.runs.get("thread:" + thread.id)?.keys() ?? [])].sort()
        .map((id) => ({ id, name: this.agentName(id) })),
      ...(replies.last !== null && { lastReplyAt: replies.last }),
      ...(source && thread.forkedFrom !== null && { fork: { messageId: thread.forkedFrom, authorName: source.authorName, text: plainText(source.text).slice(0, 500), timestamp: source.timestamp } }),
    };
  }

  /** Opens a thread from the end of the room log, or from one of its messages. A missing message returns undefined. */
  createThread(roomId: string, starter: WebSender, fromMessageId?: string): RoomThreadDescription | undefined {
    const db = this.open();
    const created = db.transaction(() => {
      const source = fromMessageId === undefined ? undefined : db.prepare("SELECT seq, text FROM room_log WHERE roomId = ? AND id = ?")
        .get(roomId, fromMessageId) as { seq: number; text: string } | undefined;
      if (fromMessageId !== undefined && !source) return;
      const now = this.clock();
      const thread: StoredThread = {
        id: randomUUID(), roomId, title: source ? firstLine(previewText(source.text), 80) || null : null, startedById: starter.id,
        startedByName: starter.name, createdAt: now, lastActivityAt: now, closed: 0, generation: 1,
        forkSeq: source?.seq ?? this.lastSeq(roomId), forkedFrom: fromMessageId ?? null, digestedGeneration: 0,
      };
      db.prepare(`
        INSERT INTO room_threads (id, roomId, title, startedById, startedByName, createdAt, lastActivityAt, closed, generation, forkSeq, forkedFrom, digestedGeneration)
        VALUES (@id, @roomId, @title, @startedById, @startedByName, @createdAt, @lastActivityAt, @closed, @generation, @forkSeq, @forkedFrom, @digestedGeneration)
      `).run(thread);
      return thread;
    }).immediate();
    return created && this.describeThread(created);
  }

  thread(roomId: string, threadId: string): RoomThreadDescription | undefined {
    const thread = this.threadRow(roomId, threadId);
    return thread && this.describeThread(thread);
  }

  threads(roomId: string): RoomThreadDescription[] {
    const rows = this.open().prepare("SELECT * FROM room_threads WHERE roomId = ? ORDER BY lastActivityAt DESC, createdAt DESC, id")
      .all(roomId) as StoredThread[];
    return rows.map((thread) => this.describeThread(thread));
  }

  /** The open threads of a room, with no read of their logs. */
  openThreads(roomId: string): { id: string; title: string; lastActivityAt: number; working: boolean }[] {
    const rows = this.open().prepare("SELECT id, title, lastActivityAt FROM room_threads WHERE roomId = ? AND closed = 0 ORDER BY lastActivityAt DESC, createdAt DESC, id")
      .all(roomId) as Pick<StoredThread, "id" | "title" | "lastActivityAt">[];
    return rows.map(({ id, title, lastActivityAt }) =>
      ({ id, title: title ?? "New thread", lastActivityAt, working: this.runs.has("thread:" + id) }));
  }

  /** The newest message of a person or an agent in a thread. Digests and subagent reports are not messages. */
  lastThreadMessage(threadId: string): RoomMessage | undefined {
    const row = this.open().prepare("SELECT * FROM room_thread_log WHERE threadId = ? AND authorKind IN ('user', 'agent') ORDER BY seq DESC LIMIT 1")
      .get(threadId) as StoredMessage | undefined;
    return row && decode(row);
  }

  threadClosed(roomId: string, threadId: string): boolean | undefined {
    const thread = this.threadRow(roomId, threadId);
    return thread && !!thread.closed;
  }

  threadSource(roomId: string, threadId: string): RoomThreadSource | undefined {
    const thread = this.threadRow(roomId, threadId);
    return thread && { forkSeq: thread.forkSeq, ...(thread.forkedFrom !== null && { forkedFrom: thread.forkedFrom }) };
  }

  /** A thread is busy while an agent runs in it or a mention waits for one. */
  threadBusy(threadId: string): boolean {
    return this.runs.has("thread:" + threadId) || !!this.open().prepare(
      "SELECT 1 FROM room_thread_mentions WHERE threadId = ? AND state IN ('received', 'working') LIMIT 1",
    ).get(threadId);
  }

  hasThreadMention(threadId: string, agentId: string): boolean {
    return !!this.open().prepare("SELECT 1 FROM room_thread_mentions WHERE threadId = ? AND agentId = ? LIMIT 1").get(threadId, agentId);
  }

  /** Threads where the agent has a mention that no run has finished. */
  pendingThreads(agentId: string): { roomId: string; threadId: string }[] {
    return this.open().prepare(`
      SELECT DISTINCT roomId, threadId FROM room_thread_mentions WHERE agentId = ? AND state IN ('received', 'working')
    `).all(agentId) as { roomId: string; threadId: string }[];
  }

  private touchThread(threadId: string, row: StoredMessage, fromUser: boolean) {
    const db = this.open();
    db.prepare("UPDATE room_threads SET lastActivityAt = ? WHERE id = ?").run(row.timestamp, threadId);
    if (!fromUser) return;
    // A member's message reopens a closed thread for a new digest generation.
    db.prepare("UPDATE room_threads SET closed = 0, generation = generation + 1 WHERE id = ? AND closed = 1").run(threadId);
    db.prepare("UPDATE room_threads SET title = ? WHERE id = ? AND title IS NULL").run(firstLine(row.text, 80) || "New thread", threadId);
  }

  reopenThread(roomId: string, threadId: string): RoomThreadDescription | undefined {
    const db = this.open();
    db.prepare(`
      UPDATE room_threads SET closed = 0, generation = generation + 1, lastActivityAt = ? WHERE id = ? AND roomId = ? AND closed = 1
    `).run(this.clock(), threadId, roomId);
    return this.thread(roomId, threadId);
  }

  /** A person's title. It is never replaced: the first message fills only a missing title. */
  renameThread(roomId: string, threadId: string, title: string): RoomThreadDescription | undefined {
    this.open().prepare("UPDATE room_threads SET title = ? WHERE id = ? AND roomId = ?").run(title, threadId, roomId);
    this.emit({ type: "renamed", roomId });
    return this.thread(roomId, threadId);
  }

  /**
   * Closes a thread and writes its digest into the room log. The digest producer is keyed by thread and generation,
   * so a retry or a repeated sweep never writes it twice.
   */
  closeThread(roomId: string, threadId: string, generation: number):
    { status: "missing" | "stale" | "busy" } | { status: "closed"; thread: RoomThreadDescription } {
    const db = this.open();
    const thread = this.threadRow(roomId, threadId);
    if (!thread) return { status: "missing" };
    if (thread.generation !== generation) return { status: "stale" };
    if (!thread.closed) {
      if (this.threadBusy(threadId)) return { status: "busy" };
      db.prepare("UPDATE room_threads SET closed = 1 WHERE id = ?").run(threadId);
    }
    if (thread.digestedGeneration < generation) {
      const own = db.prepare("SELECT COUNT(*) FROM room_thread_log WHERE threadId = ?").pluck().get(threadId) as number;
      if (own > 0) {
        const answer = db.prepare("SELECT text FROM room_thread_log WHERE threadId = ? AND authorKind = 'agent' ORDER BY seq DESC LIMIT 1")
          .pluck().get(threadId) as string | undefined;
        const digest = threadDigest(threadId, thread.title ?? "New thread", digestLine(answer ?? "") || "no conclusion");
        this.append(roomId, `thread-note:${threadId}:${generation}`, { id: threadId, name: "Thread digest" },
          `[thread ${JSON.stringify(digest.title)} closed] ${digest.note}`, { kind: "digest" });
      }
      db.prepare("UPDATE room_threads SET digestedGeneration = ? WHERE id = ?").run(generation, threadId);
    }
    return { status: "closed", thread: this.thread(roomId, threadId)! };
  }

  /**
   * Closes every thread idle for 24 hours and finishes a close that stopped before its digest.
   * Only rooms this gateway hosts: a replica holds the host's thread rows and never closes them.
   */
  sweepThreads() {
    const due = this.open().prepare(`
      SELECT roomId, room_threads.id AS id, generation FROM room_threads JOIN rooms ON rooms.id = room_threads.roomId
      WHERE rooms.hostPeer IS NULL
        AND ((closed = 0 AND lastActivityAt <= ?) OR (closed = 1 AND digestedGeneration < generation))
    `).all(this.clock() - SURFACE_THREAD_IDLE_MS) as { roomId: string; id: string; generation: number }[];
    for (const { roomId, id, generation } of due) this.closeThread(roomId, id, generation);
  }

  channelInputs(membership: Pick<RoomMembership, "roomId" | "agentId" | "generation">, after: number, through: number) {
    const rows = this.open().prepare(`
      SELECT seq, route, history FROM room_channel_inputs
      WHERE roomId = @roomId AND agentId = @agentId AND generation = @generation AND seq > @after AND seq <= @through
      ORDER BY seq
    `).all({ ...membership, after, through }) as { seq: number; route: string; history: string | null }[];
    return rows.map(({ seq, route, history }) => ({ seq, route: JSON.parse(route) as RoomDeliveryRoute, history }));
  }

  consumeChannelInputs(membership: Pick<RoomMembership, "roomId" | "agentId" | "generation">, through: number) {
    this.open().prepare(`
      DELETE FROM room_channel_inputs
      WHERE roomId = @roomId AND agentId = @agentId AND generation = @generation AND seq <= @through
    `).run({ ...membership, through });
  }

  events(roomId: string, after: number, through: number, threadId?: string): RoomMessage[] {
    const scope = scopeOf(threadId);
    const rows = this.open().prepare(projectedLog(scope) + ` WHERE ${scope.key} = ? AND seq > ? AND seq <= ? ORDER BY seq`)
      .all(threadId ?? roomId, after, through) as StoredMessage[];
    return rows.map(decode);
  }

  linkMentions(roomId: string, agentId: string, submissionId: number, messageIds: readonly string[], threadId?: string) {
    if (!messageIds.length) return;
    const db = this.open();
    const { mentions, key } = scopeOf(threadId);
    const link = db.prepare(`
      UPDATE ${mentions} SET submissionId = ?
      WHERE ${key} = ? AND messageId = ? AND agentId = ? AND submissionId IS NULL AND state = 'received'
    `);
    db.transaction(() => {
      for (const messageId of messageIds) link.run(submissionId, threadId ?? roomId, messageId, agentId);
    }).immediate();
  }

  updateSubmissionMentions(roomId: string, agentId: string, submissionId: number, state: "working" | "ended", threadId?: string, runId?: string) {
    const { mentions, key } = scopeOf(threadId);
    const changed = this.open().prepare(`
      UPDATE ${mentions} SET state = @state, runId = @runId WHERE ${key} = @scope AND agentId = @agentId
      AND submissionId = @submissionId AND (state = 'received' OR (@state = 'ended' AND state = 'working'))
      RETURNING messageId
    `).pluck().all({ scope: threadId ?? roomId, agentId, submissionId, state, runId: runId ?? null }) as string[];
    if (state === "working") this.anchorMentions(roomId, agentId, threadId, changed);
    if (changed.length) this.emit({ type: "agentStatus", roomId, ...(threadId !== undefined && { threadId }), agentId, messageIds: changed });
  }

  hasEndedMention(roomId: string, agentId: string, submissionId: number, threadId?: string): boolean {
    const { mentions, key } = scopeOf(threadId);
    return !!this.open().prepare(`
      SELECT 1 FROM ${mentions} WHERE ${key} = ? AND agentId = ? AND submissionId = ? AND state = 'ended' LIMIT 1
    `).get(threadId ?? roomId, agentId, submissionId);
  }

  cancellableMention(roomId: string, messageId: string, agentId: string, userId: string, threadId?: string) {
    const role = this.roleOf(roomId, userId);
    if (!role) return { status: "missing" } as const;
    const { mentions, key } = scopeOf(threadId);
    const mention = this.open().prepare(`SELECT state, submissionId FROM ${mentions} WHERE ${key} = ? AND messageId = ? AND agentId = ?`)
      .get(threadId ?? roomId, messageId, agentId) as { state: RoomMention["state"]; submissionId: number | null } | undefined;
    if (!mention) return { status: "missing" } as const;
    const author = this.mentionLog.starterOf(roomId, threadId, messageId);
    if (role !== "owner" && (!author || author.surface || author.id !== userId)) return { status: "forbidden" } as const;
    if (mention.state !== "received") return { status: "conflict" } as const;
    return { status: "received", submissionId: mention.submissionId } as const;
  }

  /** The requests that one queued submission still carries for this agent. */
  openSubmissionMentions(roomId: string, agentId: string, submissionId: number, threadId?: string): string[] {
    const { mentions, key } = scopeOf(threadId);
    return this.open().prepare(`
      SELECT messageId FROM ${mentions} WHERE ${key} = ? AND agentId = ? AND submissionId = ? AND state IN ('received', 'working')
    `).pluck().all(threadId ?? roomId, agentId, submissionId) as string[];
  }

  /** Ends one request that no turn took in. */
  endReceivedMention(roomId: string, messageId: string, agentId: string, threadId?: string) {
    const { mentions, key } = scopeOf(threadId);
    const { changes } = this.open().prepare(`
      UPDATE ${mentions} SET state = 'ended'
      WHERE ${key} = ? AND messageId = ? AND agentId = ? AND state = 'received'
    `).run(threadId ?? roomId, messageId, agentId);
    if (changes) this.emit({ type: "agentStatus", roomId, ...(threadId !== undefined && { threadId }), agentId, messageIds: [messageId] });
  }

  messageAuthor(roomId: string, messageId: string, threadId?: string) {
    const { log, key } = scopeOf(threadId);
    return this.open().prepare(`
      SELECT authorId AS id, authorName AS name, surface FROM ${log}
      WHERE ${key} = ? AND id = ? AND authorKind = 'user'
    `).get(threadId ?? roomId, messageId) as (WebSender & { surface: ChannelSurface | null }) | undefined;
  }

  addResume(resume: RoomResume) {
    this.mentionLog.addResume(resume);
    this.emit({ type: "resume", roomId: resume.roomId, threadId: resume.threadId, agentId: resume.agentId });
  }

  /** Tells the feeds and linked gateways that mention states changed. */
  mentionsChanged(roomId: string, threadId?: string) {
    this.emit({ type: "agentStatus", roomId, ...(threadId !== undefined && { threadId }) });
  }

  /** Adds the live state of runs to the mentions of feed items. `RoomMentions` supplies it. */
  decorate?: (items: FeedWindow["items"], roomId: string, threadId?: string) => FeedWindow["items"];

  window(roomId: string, limit: number): FeedWindow;
  window(roomId: string, limit: number, selector: FeedSelector | undefined, threadId?: string): FeedWindow | undefined;
  window(roomId: string, limit: number, selector?: FeedSelector, threadId?: string): FeedWindow | undefined {
    const { log, mentions, key } = scopeOf(threadId);
    const scopeId = threadId ?? roomId;
    const last = this.lastSeq(roomId, threadId);
    let start = Math.max(0, last - limit);
    let end = last;
    if (selector) {
      const seq = this.open().prepare(`SELECT seq FROM ${log} WHERE ${key} = ? AND id = ?`)
        .pluck().get(scopeId, selector.id) as number | undefined;
      if (seq === undefined) return;
      switch (selector.direction) {
        case "before":
          end = seq - 1;
          start = Math.max(0, end - limit);
          break;
        case "after":
          start = seq;
          end = Math.min(last, start + limit);
          break;
        case "around":
          start = Math.max(0, Math.min(last - limit, seq - 1 - Math.floor(limit / 2)));
          end = Math.min(last, start + limit);
          break;
      }
    }
    const roomRuns = [...(this.runs.get(threadId === undefined ? roomId : "thread:" + threadId)?.values() ?? [])]
      .sort((a, b) => a.agentId.localeCompare(b.agentId));
    const roomQueued = (this.open().prepare(`
      SELECT ${mentions}.agentId, messageId FROM ${mentions} JOIN ${log}
      ON ${log}.${key} = ${mentions}.${key} AND ${log}.id = messageId
      WHERE ${mentions}.${key} = ? AND state = 'received' ORDER BY seq, ${mentions}.agentId
    `).all(scopeId) as NonNullable<FeedWindow["roomQueued"]>).filter(({ agentId }) => {
      const member = this.membership(roomId, agentId);
      return !member || this.present(member);
    });
    return {
      items: this.decorated(this.events(roomId, start, end, threadId).map(projectRoomMessage), roomId, threadId),
      hasBefore: start > 0, hasAfter: end < last, live: null, roomRuns, roomQueued,
    };
  }

  private decorated(items: FeedWindow["items"], roomId: string, threadId?: string) {
    return this.decorate?.(items, roomId, threadId) ?? items;
  }

  get(roomId: string, id: string, threadId?: string) {
    const scope = scopeOf(threadId);
    const row = this.open().prepare(projectedLog(scope) + ` WHERE ${scope.key} = ? AND id = ?`)
      .get(threadId ?? roomId, id) as StoredMessage | undefined;
    if (!row) return;
    const message = decode(row);
    const detail: FeedDetail = { ...this.decorated([projectRoomMessage(message)], roomId, threadId)[0]!, reasoning: [], toolCalls: [] };
    const source = message.authorKind === "agent" && message.agentId && message.ref
      ? { agentId: message.agentId, ref: message.ref } : undefined;
    return { detail, source };
  }
}
