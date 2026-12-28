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
};

export type QuestionReply = Pick<Question, "agentId" | "agentName" | "replyKey" | "exchange">;

const writes = new Map<string, Promise<void>>();
const same = (a: QuestionPlace, b: QuestionPlace) => a.every((part, index) => part === b[index]);
const normal = (text: string) => text.trim().toLowerCase();
export const isUserId = (userId: string) => /^[a-zA-Z0-9_-]{1,100}$/.test(userId);

/** The open questions of one person, in a file beside the agent read marks. `change` returns the new list. */
function withQuestions(dataDir: string, userId: string | undefined, change?: (questions: Question[]) => Question[] | undefined) {
  if (userId !== undefined && !isUserId(userId)) throw new Error("Invalid user id");
  const file = path.join(path.dirname(getUserSessionsPath(userId, dataDir)), "agent-questions.json");
  return serializeByKey(writes, file, async () => {
    const saved = await fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    const questions = saved === undefined ? [] : JSON.parse(saved) as Question[];
    const next = change?.(questions);
    if (next) await writeJsonAtomic(file, next);
    return { before: questions, after: next ?? questions };
  });
}

export async function readQuestions(dataDir: string, userId?: string): Promise<Question[]> {
  return (await withQuestions(dataDir, userId)).after;
}

export async function openQuestionsAt(dataDir: string, userId: string | undefined, where: QuestionPlace) {
  return (await readQuestions(dataDir, userId)).filter((item) => same(item.where, where));
}

/** Applies one check to one conversation. Returns the agents whose questions changed. */
export async function applyQuestionCheck(
  dataDir: string, userId: string | undefined, where: QuestionPlace, result: QuestionCheckResult, reply: QuestionReply,
): Promise<string[]> {
  const changed = new Set<string>();
  await withQuestions(dataDir, userId, (questions) => {
    const next = questions.filter((item) => {
      if (!same(item.where, where) || !result.answered.includes(item.id)) return true;
      changed.add(item.agentId);
      return false;
    });
    const { question } = result;
    if (question) {
      changed.add(reply.agentId);
      const index = next.findIndex((item) => same(item.where, where) && normal(item.question) === normal(question.text));
      const { id, at } = next[index] ?? { id: "q_" + randomUUID(), at: reply.exchange.reply!.at };
      const item: Question = { ...reply, id, where, at, question: question.text, ...(question.due && { due: question.due }) };
      if (index < 0) next.push(item);
      else next[index] = item;
    }
    return changed.size ? next : undefined;
  });
  return [...changed];
}

/** Removes the questions of a thread, or of a whole room. Returns the agents whose questions changed. */
export async function dropQuestions(
  dataDir: string, userId: string | undefined, matches: (where: QuestionPlace) => boolean,
): Promise<string[]> {
  const { before } = await withQuestions(dataDir, userId, (questions) => {
    const next = questions.filter((item) => !matches(item.where));
    return next.length < questions.length ? next : undefined;
  });
  return [...new Set(before.filter((item) => matches(item.where)).map((item) => item.agentId))];
}
