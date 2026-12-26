/**
 * The room log side of agent mentions: the stored columns, and what an agent message records in the
 * transaction that appends it. `RoomMentions` decides and settles. This file only reads and writes rooms.sqlite.
 */
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { agentRoomMentions, isNoReply } from "@mage/shared";

export const MENTION_TABLES = [
  { log: "room_log", mentions: "room_mentions", key: "roomId" },
  { log: "room_thread_log", mentions: "room_thread_mentions", key: "threadId" },
] as const;

type Scope = typeof MENTION_TABLES[number];
const tablesOf = (threadId?: string): Scope => MENTION_TABLES[threadId === undefined ? 0 : 1];

/** A group is the mentions of one agent message. Its author waits while the group is open. */
export const GROUP_WAITING = 0;
export const GROUP_RESUMING = 1;
export const GROUP_DONE = 2;

export type RunStarter = { id: string; name: string; surface?: string };

export type MentionRow = {
  roomId: string; threadId?: string; messageId: string; agentId: string;
  state: "received" | "working" | "replied" | "ended";
  replyId?: string; runId?: string; anchor?: string; reason?: "hop_limit" | "offline" | "not_allowed"; note?: string; outcome?: string;
  /** 1: not accepted or refused yet, so the asked agent does not get it. */
  pending?: number;
  /** 1: the gateway of the asked agent was not connected when the message was stored. A restart keeps that. */
  offline?: number;
};

export type MentionGroup = {
  roomId: string; threadId?: string; messageId: string; agentId: string; anchor: string;
  waiting: number; notice: number; seq: number; starter: RunStarter;
};

/** A turn that posted no message. `ref` names its trace, and `afterSeq` is the last message before it ended. */
export type SilentTurn = {
  roomId: string; threadId?: string; producerId: string; agentId: string; anchor?: string;
  ref?: { conversationId: number; answerId: number }; afterSeq: number; timestamp: number;
};

export type RoomResume = { roomId: string; threadId?: string; agentId: string; messageId: string; anchor: string; text: string; upTo: number };

/** The ID of the stored agent run that a mention makes: it follows from room, place, message and agent. */
/** A stop that the gateway of a borrowed agent did not take yet. */
export type RoomStop = { roomId: string; threadId?: string; agentId: string; anchor: string; runId?: string };

export function roomRunRowId(roomId: string, threadId: string | undefined, messageId: string, agentId: string): string {
  return "room_" + createHash("sha256").update(JSON.stringify([roomId, threadId ?? null, messageId, agentId])).digest("hex").slice(0, 32);
}

export function migrateMentionLog(db: Database.Database) {
  const add = (table: string, column: string, type: string) => {
    const columns = db.pragma(`table_info(${table})`) as { name: string }[];
    if (!columns.some(({ name }) => name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  for (const { log, mentions } of MENTION_TABLES) {
    for (const column of ["anchor", "reason", "note", "outcome"]) add(mentions, column, "TEXT");
    add(mentions, "pending", "INTEGER");
    add(mentions, "offline", "INTEGER");
    add(log, "anchor", "TEXT");
    add(log, "starter", "TEXT");
    add(log, "waiting", "INTEGER");
    add(log, "notice", "INTEGER");
  }
  add("room_agents", "agentMentions", "INTEGER NOT NULL DEFAULT 1");
  add("room_agents", "displayName", "TEXT");
  db.exec(`
    CREATE TABLE IF NOT EXISTS room_turns (
      roomId TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, scopeId TEXT NOT NULL, agentId TEXT NOT NULL,
      runId TEXT NOT NULL, anchor TEXT NOT NULL, PRIMARY KEY (scopeId, agentId, runId)
    );
    CREATE TABLE IF NOT EXISTS room_resumes (
      roomId TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, scopeId TEXT NOT NULL, threadId TEXT,
      agentId TEXT NOT NULL, messageId TEXT NOT NULL, anchor TEXT NOT NULL, text TEXT NOT NULL, upTo INTEGER NOT NULL,
      admitted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (scopeId, messageId)
    );
    CREATE TABLE IF NOT EXISTS room_silent_turns (
      roomId TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, scopeId TEXT NOT NULL, producerId TEXT NOT NULL,
      agentId TEXT NOT NULL, anchor TEXT, ref TEXT, afterSeq INTEGER NOT NULL, timestamp INTEGER NOT NULL,
      PRIMARY KEY (scopeId, producerId)
    );
    CREATE TABLE IF NOT EXISTS room_stops (
      roomId TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, scopeId TEXT NOT NULL, threadId TEXT,
      agentId TEXT NOT NULL, anchor TEXT NOT NULL, runId TEXT, PRIMARY KEY (scopeId, agentId, anchor)
    );
  `);
}

function compact<T>(row: unknown): T {
  return Object.fromEntries(Object.entries(row as Record<string, unknown>).filter(([, value]) => value !== null)) as T;
}

export class MentionLog {
  constructor(private readonly db: () => Database.Database) {}

  private select<T>(sql: string, ...args: unknown[]): T[] {
    return this.db().prepare(sql).all(...args).map((row) => compact<T>(row));
  }

  private mentionColumns({ mentions, key }: Scope) {
    const thread = key === "threadId" ? `${mentions}.threadId` : "NULL";
    return `SELECT ${mentions}.roomId AS roomId, ${thread} AS threadId, messageId, ${mentions}.agentId AS agentId,
      state, replyId, ${mentions}.anchor AS anchor, reason, note, outcome, pending, offline FROM ${mentions}`;
  }

  mention(threadId: string | undefined, roomId: string, messageId: string, agentId: string): MentionRow | undefined {
    const scope = tablesOf(threadId);
    return this.select<MentionRow>(`${this.mentionColumns(scope)} WHERE ${scope.key} = ? AND messageId = ? AND agentId = ?`,
      threadId ?? roomId, messageId, agentId)[0];
  }

  mentionsOf(roomId: string, threadId: string | undefined, messageId: string): MentionRow[] {
    const scope = tablesOf(threadId);
    return this.select<MentionRow>(`${this.mentionColumns(scope)} WHERE ${scope.key} = ? AND messageId = ? ORDER BY agentId`,
      threadId ?? roomId, messageId);
  }

  /** Mentions that still wait for a decision, in all rooms. */
  pendingDecisions(): MentionRow[] {
    return MENTION_TABLES.flatMap((scope) => this.select<MentionRow>(`${this.mentionColumns(scope)} WHERE pending = 1`));
  }

  update(mention: Pick<MentionRow, "roomId" | "threadId" | "messageId" | "agentId">,
    patch: Partial<Pick<MentionRow, "state" | "anchor" | "reason" | "note" | "outcome" | "pending" | "replyId" | "runId">>) {
    const { mentions, key } = tablesOf(mention.threadId);
    const entries = Object.entries(patch);
    this.db().prepare(`UPDATE ${mentions} SET ${entries.map(([column]) => column + " = ?").join(", ")}
      WHERE ${key} = ? AND messageId = ? AND agentId = ?`)
      .run(...entries.map(([, value]) => value ?? null), mention.threadId ?? mention.roomId, mention.messageId, mention.agentId);
  }

  private groups({ log, key }: Scope, where: string, ...args: unknown[]): MentionGroup[] {
    const thread = key === "threadId" ? "threadId" : "NULL";
    return this.select<Omit<MentionGroup, "starter"> & { starter: string }>(`SELECT roomId, ${thread} AS threadId, id AS messageId,
      agentId, anchor, waiting, COALESCE(notice, 0) AS notice, seq, starter FROM ${log} WHERE ${where} ORDER BY seq`, ...args)
      .map((group) => ({ ...group, starter: JSON.parse(group.starter) as RunStarter }));
  }

  /** The open groups of all rooms. */
  openGroups(): MentionGroup[] {
    return MENTION_TABLES.flatMap((scope) => this.groups(scope, "waiting IN (0, 1)"));
  }

  openGroupsOf(roomId: string, threadId: string | undefined, agentId: string): MentionGroup[] {
    const scope = tablesOf(threadId);
    return this.groups(scope, `${scope.key} = ? AND agentId = ? AND waiting IN (0, 1)`, threadId ?? roomId, agentId);
  }

  /** The runs of the requests that turns of this agent took in and did not answer. A stopped one is over. */
  workingAnchors(roomId: string, threadId: string | undefined, agentId: string): string[] {
    const { mentions, key } = tablesOf(threadId);
    return this.db().prepare(`SELECT anchor FROM ${mentions} WHERE ${key} = ? AND agentId = ? AND state = 'working'
      AND anchor IS NOT NULL AND (outcome IS NULL OR outcome = 'offline')`).pluck().all(threadId ?? roomId, agentId) as string[];
  }

  /** The unanswered mentions that the turns of one run of this agent took in, also those that joined it. */
  takenBy(roomId: string, threadId: string | undefined, agentId: string, anchor: string): MentionRow[] {
    const scope = tablesOf(threadId);
    return this.select(`${this.mentionColumns(scope)} WHERE ${scope.key} = ? AND ${scope.mentions}.agentId = ?
      AND ${scope.mentions}.anchor = ? AND state = 'working'`, threadId ?? roomId, agentId, anchor);
  }

  setGroup(group: Pick<MentionGroup, "roomId" | "threadId" | "messageId">, waiting: number) {
    const { log, key } = tablesOf(group.threadId);
    this.db().prepare(`UPDATE ${log} SET waiting = ? WHERE ${key} = ? AND id = ?`)
      .run(waiting, group.threadId ?? group.roomId, group.messageId);
  }

  /** The messages that the turns of one room run posted, oldest first. */
  runMessages(roomId: string, threadId: string | undefined, agentId: string, anchor: string): { id: string; text: string; seq: number }[] {
    const { log, key } = tablesOf(threadId);
    return this.select(`SELECT id, text, seq FROM ${log} WHERE ${key} = ? AND agentId = ? AND anchor = ? ORDER BY seq`,
      threadId ?? roomId, agentId, anchor);
  }

  message(roomId: string, threadId: string | undefined, id: string) {
    const { log, key } = tablesOf(threadId);
    const row = this.db().prepare(`SELECT id, seq, authorKind, agentId, authorId, authorName, surface, text, anchor, starter, timestamp
      FROM ${log} WHERE ${key} = ? AND id = ?`).get(threadId ?? roomId, id);
    return row ? compact<{ id: string; seq: number; authorKind: string; agentId?: string; authorId: string; authorName: string;
      surface?: string; text: string; anchor?: string; starter?: string; timestamp: number }>(row) : undefined;
  }

  /** The member who started the run that the mention in this message started. */
  starterOf(roomId: string, threadId: string | undefined, anchor: string): RunStarter | undefined {
    const message = this.message(roomId, threadId, anchor);
    if (!message) return;
    if (message.starter) return JSON.parse(message.starter) as RunStarter;
    return { id: message.authorId, name: message.authorName, ...(message.surface && { surface: message.surface }) };
  }

  recordTurn(roomId: string, threadId: string | undefined, agentId: string, runId: string, anchor: string) {
    this.db().prepare("INSERT OR IGNORE INTO room_turns (roomId, scopeId, agentId, runId, anchor) VALUES (?,?,?,?,?)")
      .run(roomId, threadId ?? roomId, agentId, runId, anchor);
  }

  turnAnchor(roomId: string, threadId: string | undefined, agentId: string, runId: string): string | undefined {
    return this.db().prepare("SELECT anchor FROM room_turns WHERE scopeId = ? AND agentId = ? AND runId = ?")
      .pluck().get(threadId ?? roomId, agentId, runId) as string | undefined;
  }

  lastTurn(roomId: string, threadId: string | undefined, agentId: string, anchor: string): string | undefined {
    return this.db().prepare("SELECT runId FROM room_turns WHERE scopeId = ? AND agentId = ? AND anchor = ? ORDER BY rowid DESC LIMIT 1")
      .pluck().get(threadId ?? roomId, agentId, anchor) as string | undefined;
  }

  /** False: this turn without a message was recorded before, so its sender repeats it. */
  recordSilentTurn(turn: SilentTurn): boolean {
    return this.db().prepare(`INSERT OR IGNORE INTO room_silent_turns (roomId, scopeId, producerId, agentId, anchor, ref, afterSeq, timestamp)
      VALUES (?,?,?,?,?,?,?,?)`).run(turn.roomId, turn.threadId ?? turn.roomId, turn.producerId, turn.agentId, turn.anchor ?? null,
      turn.ref ? JSON.stringify(turn.ref) : null, turn.afterSeq, turn.timestamp).changes > 0;
  }

  /** The turns of one room run that posted no message, oldest first. */
  silentTurns(roomId: string, threadId: string | undefined, agentId: string, anchor: string) {
    return this.select<{ producerId: string; ref?: string; afterSeq: number; timestamp: number }>(`SELECT producerId, ref, afterSeq, timestamp
      FROM room_silent_turns WHERE scopeId = ? AND agentId = ? AND anchor = ? ORDER BY rowid`, threadId ?? roomId, agentId, anchor)
      .map(({ ref, ...turn }) => ({ ...turn, ...(ref && { ref: JSON.parse(ref) as NonNullable<SilentTurn["ref"]> }) }));
  }

  addStop(stop: RoomStop) {
    this.db().prepare("INSERT OR REPLACE INTO room_stops (roomId, scopeId, threadId, agentId, anchor, runId) VALUES (?,?,?,?,?,?)")
      .run(stop.roomId, stop.threadId ?? stop.roomId, stop.threadId ?? null, stop.agentId, stop.anchor, stop.runId ?? null);
  }

  stops(): RoomStop[] {
    return this.select("SELECT roomId, threadId, agentId, anchor, runId FROM room_stops ORDER BY rowid");
  }

  stopSent(stop: RoomStop) {
    this.db().prepare("DELETE FROM room_stops WHERE scopeId = ? AND agentId = ? AND anchor = ?")
      .run(stop.threadId ?? stop.roomId, stop.agentId, stop.anchor);
  }

  addResume(resume: RoomResume) {
    this.db().prepare(`INSERT OR IGNORE INTO room_resumes (roomId, scopeId, threadId, agentId, messageId, anchor, text, upTo)
      VALUES (?,?,?,?,?,?,?,?)`).run(resume.roomId, resume.threadId ?? resume.roomId, resume.threadId ?? null, resume.agentId,
      resume.messageId, resume.anchor, resume.text, resume.upTo);
  }

  /** Resumes that the conversation of the agent did not admit yet. */
  resumes(roomId: string, threadId: string | undefined, agentId: string): RoomResume[] {
    return this.select(`SELECT roomId, threadId, agentId, messageId, anchor, text, upTo FROM room_resumes
      WHERE scopeId = ? AND agentId = ? AND admitted = 0 ORDER BY rowid`, threadId ?? roomId, agentId);
  }

  allResumes(): RoomResume[] {
    return this.select("SELECT roomId, threadId, agentId, messageId, anchor, text, upTo FROM room_resumes WHERE admitted = 0 ORDER BY rowid");
  }

  resumeAdmitted(resume: Pick<RoomResume, "roomId" | "threadId" | "messageId">) {
    this.db().prepare("UPDATE room_resumes SET admitted = 1 WHERE scopeId = ? AND messageId = ?")
      .run(resume.threadId ?? resume.roomId, resume.messageId);
  }

  /** Without `anchor`, drops the resumes of all runs of the agent in this place. */
  dropResumes(roomId: string, threadId: string | undefined, agentId: string, anchor?: string) {
    this.db().prepare("UPDATE room_resumes SET admitted = 1 WHERE scopeId = ? AND agentId = ? AND anchor = COALESCE(?, anchor)")
      .run(threadId ?? roomId, agentId, anchor ?? null);
  }

  /** Ends a group without a resume and finishes its run at once, so that no restart finds only one of the two. */
  closeGroup(group: MentionGroup): number {
    return this.db().transaction(() => {
      this.setGroup(group, GROUP_DONE);
      return this.finishRun(group.roomId, group.threadId, group.agentId, group.anchor);
    }).immediate();
  }

  /**
   * The run of `agentId` is over when no group of it is open. The mention that started it is answered then,
   * with the last message of the run.
   */
  finishRun(roomId: string, threadId: string | undefined, agentId: string, anchor: string): number {
    if (this.openGroupsOf(roomId, threadId, agentId).length) return 0;
    const start = this.mention(threadId, roomId, anchor, agentId);
    if (!start || (start.state !== "received" && start.state !== "working")) return 0;
    const last = this.runMessages(roomId, threadId, agentId, anchor).at(-1);
    this.update(start, { state: "replied", replyId: last?.id });
    return 1;
  }

  /** What an agent message will record. Called inside the append transaction, before the row is stored. */
  agentTurn(input: {
    roomId: string; threadId?: string; agentId: string; text: string; replyTo: readonly string[]; failed?: true;
    /** Agents that a mention can reach. Empty when the author or the room takes no mention. */
    agents: readonly string[];
    /** The run of this turn, from `RoomStore.liveRunAnchor`. */
    anchor?: string;
  }) {
    const { roomId, threadId, agentId, replyTo, anchor } = input;
    const open = this.openGroupsOf(roomId, threadId, agentId);
    // A mention of an agent that waits for this answer is part of the answer.
    const waiting = new Set([...replyTo, ...(anchor ? [anchor] : [])]
      .map((id) => this.message(roomId, threadId, id)).map((message) => message?.authorKind === "agent" ? message.agentId : undefined));
    const mentions = anchor === undefined || input.failed || isNoReply(input.text) ? []
      : agentRoomMentions(input.text, input.agents.filter((id) => id !== agentId && !waiting.has(id)));
    return { anchor, open, mentions, starter: anchor === undefined ? undefined : this.starterOf(roomId, threadId, anchor) };
  }

  /** Settles what an agent turn answered. `rowId` is absent when the answer posted no message. */
  settleTurn(input: {
    roomId: string; threadId?: string; agentId: string; rowId?: string; text: string; replyTo: readonly string[];
    resumed: readonly string[]; anchor?: string; mentions: readonly string[]; failed?: true;
  }): number {
    const { roomId, threadId, agentId, anchor, rowId } = input;
    const scopeId = threadId ?? roomId;
    const { mentions: table, key } = tablesOf(threadId);
    let changes = 0;
    for (const messageId of input.resumed) this.setGroup({ roomId, threadId, messageId }, GROUP_DONE);
    if (input.failed) {
      for (const group of this.openGroupsOf(roomId, threadId, agentId)) this.setGroup(group, GROUP_DONE);
      this.dropResumes(roomId, threadId, agentId);
    }
    const waits = input.mentions.length > 0 || this.openGroupsOf(roomId, threadId, agentId).length > 0;
    const reply = this.db().prepare(`UPDATE ${table} SET state = 'replied', replyId = ?, outcome = COALESCE(outcome, ?), anchor = COALESCE(anchor, ?)
      WHERE ${key} = ? AND messageId = ? AND agentId = ? AND state IN ('received', 'working')`);
    const outcome = input.failed ? "failed: " + input.text : null;
    for (const messageId of new Set([...input.replyTo, ...(input.failed && anchor ? [anchor] : [])])) {
      // The mention that started the run is answered when the run is over.
      if (waits && messageId === anchor) continue;
      changes += reply.run(rowId ?? null, outcome, anchor ?? null, scopeId, messageId, agentId).changes;
    }
    if (!waits && anchor !== undefined) changes += this.finishRun(roomId, threadId, agentId, anchor);
    return changes;
  }
}

