import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getUserSessionsPath } from "@mage/extension-multi-user/isolation";
import { writeJsonAtomic } from "../util/atomic-write.js";
import { serializeByKey } from "../util/serialize.js";
import type { OpenLoopExchange } from "./open-loops.js";
import type { QuestionCheckResult } from "./question-check.js";

/** Private: `["a", agent, thread]`. Room: `["r", room, thread]`. A null thread is Main or the room itself. */
export type QuestionPlace = ["a" | "r", string, string | null];

export type Question = {
  id: string;
  where: QuestionPlace;
  agentId: string;
  agentName: string;
  question: string;
  due?: string;
  /** The time of the reply that first asked it. */
  at: number;
  /** The reply that asked it last. */
  replyKey: string;
  exchange: OpenLoopExchange;
  /** When the person was done with it. It stays one day for Undo. */
  handled?: number;
};

export type QuestionReply = Pick<Question, "agentId" | "agentName" | "replyKey" | "exchange">;

const writes = new Map<string, Promise<void>>();
const same = (a: QuestionPlace, b: QuestionPlace) => a.every((part, index) => part === b[index]);
const normal = (text: string) => text.trim().toLowerCase();
export const isUserId = (userId: string) => /^[a-zA-Z0-9_-]{1,100}$/.test(userId);
const keepHandled = 24 * 60 * 60 * 1000;

/** The conversation of a place, as the ID of its reply item. */
export const conversationId = (where: QuestionPlace) => Buffer.from(JSON.stringify(where)).toString("base64url");

/** The time of the handled reply of each conversation. */
export type HandledReplies = Record<string, number>;

async function readJson<T>(file: string, empty: T): Promise<T> {
  const saved = await fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  return saved === undefined ? empty : JSON.parse(saved) as T;
}

/** The two files of one person, beside the agent read marks. One task at a time reads and writes them. */
function withFiles<T>(dataDir: string, userId: string | undefined, task: (files: { questions: string; replies: string }) => Promise<T>) {
  if (userId !== undefined && !isUserId(userId)) throw new Error("Invalid user id");
  const directory = path.dirname(getUserSessionsPath(userId, dataDir));
  const files = { questions: path.join(directory, "agent-questions.json"), replies: path.join(directory, "agent-handled.json") };
  return serializeByKey(writes, directory, () => task(files));
}

/** `change` returns the new list. It also gets the handled replies of the person. */
function withQuestions(
  dataDir: string, userId: string | undefined,
  change?: (questions: Question[], replies: HandledReplies) => Question[] | undefined,
) {
  return withFiles(dataDir, userId, async (files) => {
    // A question that was handled a day ago is gone. The next write drops it from the file.
    const questions = (await readJson<Question[]>(files.questions, []))
      .filter((item) => !item.handled || item.handled > Date.now() - keepHandled);
    const next = change?.(questions, await readJson<HandledReplies>(files.replies, {}));
    if (next) await writeJsonAtomic(files.questions, next);
    return { before: questions, after: next ?? questions };
  });
}

/** All stored questions, also the handled ones. */
export async function readStoredQuestions(dataDir: string, userId?: string): Promise<Question[]> {
  return (await withQuestions(dataDir, userId)).after;
}

/** The questions that still wait. */
export async function readQuestions(dataDir: string, userId?: string): Promise<Question[]> {
  return (await readStoredQuestions(dataDir, userId)).filter((item) => !item.handled);
}

export function readHandledReplies(dataDir: string, userId?: string): Promise<HandledReplies> {
  return withFiles(dataDir, userId, (files) => readJson(files.replies, {}));
}

/** Handles the replies up to `at` of one conversation, or undoes that. True when the mark changed. */
export function setHandledReply(dataDir: string, userId: string | undefined, conversation: string, at: number, handled = true) {
  return withFiles(dataDir, userId, async (files) => {
    const replies = await readJson<HandledReplies>(files.replies, {});
    const before = replies[conversation];
    if (handled) replies[conversation] = Math.max(at, before ?? 0);
    // A newer reply that was handled since stays handled.
    else if (before !== undefined && before <= at) delete replies[conversation];
    if (replies[conversation] === before) return false;
    await writeJsonAtomic(files.replies, replies);
    return true;
  });
}

/**
 * Handles the matching questions, or clears that. The reply that asked a handled question last is handled too.
 * Returns the agents whose questions changed.
 */
export async function setHandledQuestions(
  dataDir: string, userId: string | undefined, matches: (question: Question) => boolean, handled: boolean,
): Promise<string[]> {
  const changes = (item: Question) => matches(item) && !item.handled === handled;
  const { before } = await withQuestions(dataDir, userId, (questions) => {
    if (!questions.some(changes)) return;
    const now = Date.now();
    return questions.map((item) => changes(item) ? { ...item, handled: handled ? now : undefined } : item);
  });
  const changed = before.filter(changes);
  if (handled) {
    for (const { where, exchange } of changed) await setHandledReply(dataDir, userId, conversationId(where), exchange.reply!.at);
  }
  return [...new Set(changed.map((item) => item.agentId))];
}

export async function openQuestionsAt(dataDir: string, userId: string | undefined, where: QuestionPlace) {
  return (await readQuestions(dataDir, userId)).filter((item) => same(item.where, where));
}

/** Applies one check to one conversation. Returns the agents whose questions changed. */
export async function applyQuestionCheck(
  dataDir: string, userId: string | undefined, where: QuestionPlace, result: QuestionCheckResult, reply: QuestionReply,
): Promise<string[]> {
  const changed = new Set<string>();
  await withQuestions(dataDir, userId, (questions, replies) => {
    const next = questions.filter((item) => {
      if (item.handled || !same(item.where, where) || !result.answered.includes(item.id)) return true;
      changed.add(item.agentId);
      return false;
    });
    // A check can end after the person handled its reply: it then asks nothing.
    const question = (replies[conversationId(where)] ?? 0) >= reply.exchange.reply!.at ? undefined : result.question;
    if (question) {
      changed.add(reply.agentId);
      const index = next.findIndex((item) => !item.handled && same(item.where, where) && normal(item.question) === normal(question.text));
      const { id, at } = next[index] ?? { id: "q_" + randomUUID(), at: reply.exchange.reply!.at };
      const item: Question = { ...reply, id, where, at, question: question.text, ...(question.due && { due: question.due }) };
      if (index < 0) next.push(item);
      else next[index] = item;
    }
    return changed.size ? next : undefined;
  });
  return [...changed];
}

/** Removes the questions of a deleted thread, or of a whole room. Returns the agents whose questions changed. */
export async function dropQuestions(
  dataDir: string, userId: string | undefined, matches: (where: QuestionPlace) => boolean,
): Promise<string[]> {
  const { before } = await withQuestions(dataDir, userId, (questions) => {
    const next = questions.filter((item) => !matches(item.where));
    return next.length < questions.length ? next : undefined;
  });
  return [...new Set(before.filter((item) => matches(item.where)).map((item) => item.agentId))];
}
