import fs from "node:fs/promises";
import { plainText, previewText } from "@mage/shared/plain-text";
import path from "node:path";
import { getUserDataDir } from "@mage/extension-multi-user/isolation";
import { getMultiUserRuntime } from "@mage/extension-multi-user/runtime-state";
import type { AgentConfig } from "@mage/shared";
import { getAgent, loadConfig } from "../config/index.js";
import { logError } from "../logging.js";
import { canUseRooms, roomPerson } from "../rooms/access.js";
import type { RoomMessage } from "../rooms/projection.js";
import type { RoomStore } from "../rooms/store.js";
import { serializeByKey } from "../util/serialize.js";
import type { OpenLoopExchange } from "./open-loops.js";
import { checkQuestions } from "./question-check.js";
import {
  applyQuestionCheck, conversationId, dropQuestions, isUserId, openQuestionsAt, openQuestionsFor, readQuestions, setHandledQuestions, setHandledReply, type Question, type QuestionPlace, type QuestionReply,
} from "./question-store.js";

/** What a settled reply answered, and the reply itself. */
export type PrivateTurn = {
  /** The messages of the person that the run answered, oldest first. */
  requests: { sender?: string; senderId?: string; text: string; timestamp: number }[];
  /** `message`: the ID of the reply in the chat feed. */
  reply: { text: string; at: number; message: string };
};

type Judgement = {
  userId: string;
  where: QuestionPlace;
  before: string;
  reply: QuestionReply;
  /** A question for this person is not stored; answers still count. */
  answersOnly?: boolean;
  /** The page of the reply has an answer already. */
  answered?(): boolean;
};

export const questionCheckOn = () => !!loadConfig().maintenance;

/** The owner of a single-user gateway has no user ID in the data directory. */
const account = (userId: string) => userId === "local" ? undefined : userId;

/** Every person who can hold a question. */
async function questionUsers(dataDir: string): Promise<string[]> {
  const entries = await fs.readdir(path.dirname(getUserDataDir("any", dataDir)), { withFileTypes: true }).catch(() => []);
  return ["local", ...entries.flatMap((entry) => entry.isDirectory() && isUserId(entry.name) ? [entry.name] : [])];
}

/**
 * The open questions that this agent asked in the conversations of one memory audience, newest first.
 * A private audience has those of its owner. A room has those of each person in it: only a person who
 * wrote there gets one, and no posted item. No audience has a posted loop that does not wait. Other audiences
 * have none.
 */
export async function audienceQuestions(dataDir: string, agentId: string, key: string): Promise<string[]> {
  if (!questionCheckOn()) return [];
  const [kind, id = ""] = key.split(/:(.*)/s);
  if (kind !== "user" && kind !== "room") return [];
  const users = kind === "user" ? [id] : await questionUsers(dataDir);
  const asked = (await Promise.all(users.map((userId) => readQuestions(dataDir, account(userId))))).flat()
    .filter(({ agentId: asker, where, key, waiting }) =>
      asker === agentId && !!where && (kind === "user" ? where[0] === "a" : where[0] === "r" && where[1] === id) &&
      // A posted item keeps its room when a private run updates it, so its text stays out of the room's memory.
      !(key !== undefined && (kind === "room" || waiting === false)));
  return [...new Set(asked.sort((a, b) => b.at - a.at).map(({ question }) => question))];
}

export function names(text: string, fullName: string): boolean {
  return [fullName, fullName.split(/\s+/)[0]!].some((name) => !!name &&
    new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "iu").test(text));
}

/**
 * Keeps the open questions of each person. It checks each saved reply after the reply hooks return,
 * one reply of a conversation after the other.
 */
export class Questions {
  private readonly queues = new Map<string, Promise<void>>();
  /** A steered run settles each of its inputs with the same reply. */
  private readonly seen = new Set<string>();
  /**
   * What persons removed since the start. A reply from before a removal stores nothing there, also when its
   * check starts after it.
   */
  private readonly removals: { userId: string; at: number; matches(where: QuestionPlace): boolean }[] = [];
  private closed = false;

  constructor(
    private readonly dataDir: string,
    private readonly rooms: RoomStore | undefined,
    readonly changed: (agentId: string, userId: string) => void,
  ) {}

  close() {
    this.closed = true;
  }

  private enqueue(key: string, task: () => Promise<void>) {
    void serializeByKey(this.queues, key, async () => {
      if (!this.closed) await task();
    }).catch((error: unknown) => {
      if (!this.closed) logError("Could not check a reply for questions", error instanceof Error ? error.name : "unknown");
    });
  }

  privateReply({ agent, userId, threadId, replyKey, read }: {
    agent: AgentConfig; userId: string; threadId: string | null; replyKey: string; read(): Promise<PrivateTurn | undefined>;
  }) {
    if (!questionCheckOn() || this.seen.has(replyKey)) return;
    this.seen.add(replyKey);
    // Only the inputs of one run share a key, and they settle together.
    if (this.seen.size > 200) this.seen.delete(this.seen.values().next().value!);
    const where: QuestionPlace = ["a", agent.id, threadId];
    this.enqueue(JSON.stringify([userId, ...where]), async () => {
      const turn = await read();
      if (!turn) return;
      const request = turn.requests.at(-1);
      await this.judge({
        userId, where,
        before: turn.requests.map(({ text }) => plainText(text)).join("\n\n"),
        reply: {
          agentId: agent.id, agentName: agent.name, replyKey, since: turn.requests[0]?.timestamp,
          exchange: {
            ...(request && { request: {
              author: request.sender || roomPerson(userId).name,
              self: !request.senderId || request.senderId === userId,
              text: request.text, at: request.timestamp,
            } }),
            reply: turn.reply, mark: turn.reply.at,
          },
        },
      });
    });
  }

  /** True when the check gave this person a question. */
  private async judge({ userId, where, before, reply, answersOnly, answered }: Judgement): Promise<boolean> {
    const user = account(userId);
    const open = await openQuestionsFor(this.dataDir, user, where, reply);
    // A queued check must not fall back to the agent's model.
    if (!questionCheckOn()) return false;
    const result = await checkQuestions({
      agentId: reply.agentId,
      agentName: reply.agentName,
      userId: user,
      person: roomPerson(userId).name,
      openQuestions: open.map(({ id, question }) => ({ id, question: previewText(question) })),
      messagesBeforeReply: before,
      agentReply: plainText(reply.exchange.reply!.text),
    });
    const removed = this.removals.some((removal) =>
      removal.userId === userId && removal.at >= reply.exchange.reply!.at && removal.matches(where));
    if (!result || this.closed || removed) return false;
    if (answersOnly) delete result.question;
    for (const agentId of await applyQuestionCheck(this.dataDir, user, where, result, reply, answered)) this.changed(agentId, userId);
    return !!result.question;
  }

  /** A new message of a room or room thread. Only the host of a room checks it. */
  roomReply(roomId: string, row: RoomMessage, threadId?: string) {
    const rooms = this.rooms;
    const fromAgent = row.authorKind === "agent" || (row.authorKind === "user" && !!row.agentId);
    if (!rooms || !fromAgent || !row.agentId || !questionCheckOn() || rooms.room(roomId)?.hostPeer) return;
    const agentId = row.agentId;
    const where: QuestionPlace = ["r", roomId, threadId ?? null];
    this.enqueue(JSON.stringify(where), () => this.checkRoomReply(rooms, where, agentId, row.id));
  }

  private async checkRoomReply(rooms: RoomStore, where: QuestionPlace, agentId: string, rowId: string) {
    const [, roomId, thread] = where;
    const threadId = thread ?? undefined;
    const message = rooms.message(roomId, rowId, threadId);
    if (!message) return;
    const rows = rooms.messagesBeforeReply(roomId, message, threadId);
    const before = rows.map((row) => {
      const fromAgent = row.authorKind === "agent" || !!row.agentId;
      return `[${row.authorName}] ${fromAgent ? plainText(row.text).slice(0, 600) : plainText(row.text)}`;
    }).join("\n");
    const answeredId = message.replyTo?.at(-1) ?? message.anchor;
    const request = (answeredId ? rooms.message(roomId, answeredId, threadId) : undefined) ??
      rooms.newestMessage(roomId, threadId, "person", message.seq);
    const agentName = getAgent(agentId)?.name ?? message.authorName;
    const firstId = message.replyTo?.[0] ?? answeredId;
    const since = (firstId ? rooms.message(roomId, firstId, threadId)?.timestamp : undefined) ?? request?.timestamp;
    const judge = (userId: string, answersOnly?: boolean) => this.judge({
      userId, where, before, answersOnly, answered: () => !!rooms.message(roomId, rowId, threadId)?.answered,
      reply: {
        agentId, agentName, replyKey: JSON.stringify([...where, rowId]), since,
        exchange: {
          ...(request && { request: {
            author: request.authorName,
            self: !request.agentId && request.authorId === userId,
            text: request.text, at: request.timestamp,
          } }),
          reply: { text: message.text, at: message.timestamp, message: message.id }, mark: message.seq,
        } satisfies OpenLoopExchange,
      },
    });

    if (!getMultiUserRuntime()) {
      await judge("local");
      return;
    }
    const may = (userId: string) => canUseRooms(userId, true) && rooms.mayAccess(roomId, userId);
    const starter = rooms.mentionLog.starterOf(roomId, threadId, message.anchor ?? answeredId ?? message.id)?.id;
    const checked = new Set<string>();
    let asked = false;
    for (const userId of rooms.writers(roomId, threadId)) {
      if (userId === starter || !may(userId) || !names(plainText(message.text), roomPerson(userId).name)) continue;
      checked.add(userId);
      asked = await judge(userId) || asked;
    }
    if (starter && may(starter)) {
      checked.add(starter);
      await judge(starter, asked && !names(plainText(message.text), roomPerson(starter).name));
    }
    for (const { authorId, agentId: poster } of rows) {
      if (poster || checked.has(authorId) || !may(authorId)) continue;
      checked.add(authorId);
      if ((await openQuestionsAt(this.dataDir, authorId, where)).length) await judge(authorId, true);
    }
  }

  private async drop(userId: string, at: number, matches: (where: QuestionPlace) => boolean) {
    this.removals.push({ userId, at, matches });
    for (const agentId of await dropQuestions(this.dataDir, account(userId), matches)) this.changed(agentId, userId);
  }

  private thread(userId: string, where: QuestionPlace) {
    // A room thread takes the time of its messages from the room store.
    const at = where[0] === "r" ? this.rooms!.clock() : Date.now();
    return { userId, at, matches: (other: QuestionPlace) => other.every((part, index) => part === where[index]) };
  }

  /** A person closed a thread. Its questions are handled, so that Undo can put them back. */
  async closeThread(userId: string, where: QuestionPlace) {
    const removal = this.thread(userId, where);
    this.removals.push(removal);
    await this.setHandled(userId, ({ where }) => !!where && removal.matches(where), true);
  }

  async deleteThread(userId: string, where: QuestionPlace) {
    const { at, matches } = this.thread(userId, where);
    await this.drop(userId, at, matches);
  }

  /**
   * A person answered the block of a reply in the chat: its questions are done. The reply is handled too, so that
   * a check of it that ends later asks nothing. The message counts more than this mark, so it does not throw.
   */
  async answered(agentId: string, userId: string, { threadId, reply }: { threadId: string | null; reply: { message: string; at: number } }) {
    const where: QuestionPlace = ["a", agentId, threadId];
    try {
      // First the mark: a check between the two steps then asks nothing.
      await setHandledReply(this.dataDir, account(userId), conversationId(where), reply.at);
      await this.setHandled(userId, (question) => !!question.where && question.where.every((part, index) => part === where[index]) &&
        question.exchange?.reply?.message === reply.message, true);
    } catch (error) {
      logError("Could not handle the question of an answered reply", error, { agentId });
    }
  }

  /** Handles the matching questions of a person, or clears that. */
  async setHandled(userId: string, matches: (question: Question) => boolean, handled: boolean) {
    for (const agentId of await setHandledQuestions(this.dataDir, account(userId), matches, handled)) this.changed(agentId, userId);
  }

  /** A member answered the page of a room message: its question is done for each person who has it. */
  async roomAnswered(roomId: string, threadId: string | undefined, messageId: string) {
    const replyKey = JSON.stringify(["r", roomId, threadId ?? null, messageId]);
    for (const userId of await questionUsers(this.dataDir)) {
      await this.setHandled(userId, (question) => question.replyKey === replyKey, true);
    }
  }

  async dropRoom(roomId: string) {
    for (const userId of await questionUsers(this.dataDir)) {
      await this.drop(userId, Infinity, ([kind, id]) => kind === "r" && id === roomId);
    }
  }
}
