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
  /** Absent for a posted item without a chat. */
  where?: QuestionPlace;
  agentId: string;
  agentName: string;
  question: string;
  due?: string;
  /** The time of the reply or post that first asked it. */
  at: number;
  /** The reply that asked it last. */
  replyKey?: string;
  exchange?: OpenLoopExchange;
  /** Only on a posted item: agent, person and key name it. The fields up to `postedAt` come from the post. */
  key?: string;
  context?: string;
  suggestedAnswer?: string;
  source?: { url: string; title?: string };
  /** False for a loop that does not wait for the person. */
  waiting?: boolean;
  postedAt?: number;
  /** Only on the item of a scheduled job: its alerts so far. A post of an agent never has it. */
  count?: number;
  /** Only on the item of a job: the last alert was a failure. */
  failed?: boolean;
  /** Only on the item of a job: the start of the run of the last alert. */
  runAt?: number;
  /** When the person was done with it. It stays one day for Undo. */
  handled?: number;
  /** Only on an item that its agent withdrew, at `handled`. */
  closed?: AgentClose;
};

/** What an agent says when it closes its item. `answered`: the person answered the question, here or elsewhere. */
export type AgentClose = { reason: string; answered?: boolean };

export type QuestionReply = Pick<Question, "agentId" | "agentName"> & {
  replyKey: string;
  exchange: OpenLoopExchange;
  /** The first request that the run answered. */
  since?: number;
};
export type Post = Pick<Question, "agentId" | "agentName" | "question" | "due" | "context" | "suggestedAnswer" | "source" | "waiting"> & { key: string };

const writes = new Map<string, Promise<void>>();
const same = (a: QuestionPlace | undefined, b: QuestionPlace) => !!a && a.every((part, index) => part === b[index]);
const normal = (text: string) => text.trim().toLowerCase();
export const isUserId = (userId: string) => /^[a-zA-Z0-9_-]{1,100}$/.test(userId);
const day = 24 * 60 * 60 * 1000;
/** How long an item that an agent closed shows, and how long it can reopen. */
export const closedShowsMs = 7 * day;
/** A posted item stays longer, so that a monthly job finds its thread again under the same key. */
const keepHandled = ({ key, closed }: Question) => key !== undefined ? 30 * day : closed ? closedShowsMs : day;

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

/** The files of one person, beside the agent read marks. One task at a time reads and writes them. */
function withFiles<T>(dataDir: string, userId: string | undefined, task: (files: { questions: string; replies: string; marks: string }) => Promise<T>) {
  if (userId !== undefined && !isUserId(userId)) throw new Error("Invalid user id");
  const directory = path.dirname(getUserSessionsPath(userId, dataDir));
  const files = { questions: path.join(directory, "agent-questions.json"), replies: path.join(directory, "agent-handled.json"),
    marks: path.join(directory, "agent-loop-marks.json") };
  return serializeByKey(writes, directory, () => task(files));
}

/** What the person saw of a waiting loop when they marked it as read. */
export type ReadMark = { text: string; marked: number; at?: number };
export type ReadMarks = Record<string, ReadMark>;

export function readReadMarks(dataDir: string, userId?: string): Promise<ReadMarks> {
  return withFiles(dataDir, userId, (files) => readJson(files.marks, {}));
}

/** The calendar day of a time in the time zone of this gateway, as in the question check. */
export const calendarDay = (time: number) => new Intl.DateTimeFormat("sv-SE").format(time);

/** True when the mark of a waiting item holds for what the item is now. */
export function isRead(marks: ReadMarks, item: { id: string; text: string; at?: number; due?: string }): boolean {
  const mark = Object.hasOwn(marks, item.id) ? marks[item.id]! : undefined;
  // `at` of a question moves only when the agent asks again. A new note moves the date of a memory loop.
  if (!mark || normal(mark.text) !== normal(item.text) || (item.id.startsWith("q_") && mark.at !== item.at)) return false;
  // The due day arrived after the mark.
  return !(item.due && calendarDay(mark.marked) < item.due && item.due <= calendarDay(Date.now()));
}

/** Stores the mark of one item, or removes it. Drops old marks of items that are not in `waiting`. */
export function setReadMark(
  dataDir: string, userId: string | undefined, id: string, mark: ReadMark | undefined, waiting: Set<string>,
) {
  return withFiles(dataDir, userId, async (files) => {
    const marks = await readJson<ReadMarks>(files.marks, {});
    if (mark) marks[id] = mark;
    else delete marks[id];
    for (const [other, { marked }] of Object.entries(marks)) {
      if (marked < Date.now() - 30 * day && !waiting.has(other)) delete marks[other];
    }
    await writeJsonAtomic(files.marks, marks);
  });
}

/** `change` returns the new list. It also gets the handled replies of the person. */
function withQuestions(
  dataDir: string, userId: string | undefined,
  change?: (questions: Question[], replies: HandledReplies) => Question[] | undefined,
) {
  return withFiles(dataDir, userId, async (files) => {
    // An old handled question is gone. The next write drops it from the file.
    const questions = (await readJson<Question[]>(files.questions, []))
      .filter((item) => !item.handled || item.handled > Date.now() - keepHandled(item));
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
    return questions.map((item) => changes(item) ? { ...item, handled: handled ? now : undefined, closed: undefined } : item);
  });
  const changed = before.filter(changes);
  if (handled) {
    for (const { where, exchange } of changed) {
      if (where && exchange?.reply) await setHandledReply(dataDir, userId, conversationId(where), exchange.reply.at);
    }
  }
  return [...new Set(changed.map((item) => item.agentId))];
}

export async function openQuestionsAt(dataDir: string, userId: string | undefined, where: QuestionPlace) {
  return (await readQuestions(dataDir, userId)).filter((item) => same(item.where, where));
}

/** What the host says about the alert of a job. No post argument can set it. */
export type JobAlert = { failed: boolean; runAt: number; status: (count: number) => string };

/** An agent finds only its posted items, and the scheduler only the items of jobs. One key can name one of each. */
export const posted = (item: Question, agentId: string, key: string, job: boolean) =>
  item.agentId === agentId && item.key === key && (item.count !== undefined) === job;

/**
 * Stores a posted item, or updates the one of the same agent, key and source. True when the item is new.
 * With `ifWaiting`, it only updates an item that the person did not handle.
 */
export async function postQuestion(
  dataDir: string, userId: string | undefined, post: Post, where: QuestionPlace | undefined, now: number, job?: JobAlert, ifWaiting?: boolean,
): Promise<boolean> {
  let created = false;
  await withQuestions(dataDir, userId, (questions) => {
    const old = questions.find((item) => posted(item, post.agentId, post.key, !!job));
    // Two entries of a job can name one person. The run posts once, also when the person handled it meanwhile.
    if (job && old?.runAt === job.runAt) return;
    if (ifWaiting && (!old || old.handled)) return;
    const place = where ?? old?.where;
    // A question of the check with the same text in that chat is the same question.
    const taken = job || !place ? undefined : questions.find((item) => item.key === undefined && !item.handled && item.agentId === post.agentId &&
      same(item.where, place) && normal(item.question) === normal(post.question));
    const from = taken ?? (old?.where && place && same(old.where, place) ? old : undefined);
    created = !old;
    const count = old && !old.handled && old.failed === job?.failed ? old.count! + 1 : 1;
    const item: Question = {
      ...post,
      ...(job && { count, failed: job.failed, runAt: job.runAt, context: job.status(count) + "\n\n" + post.context }),
      id: old?.id ?? taken?.id ?? "q_" + randomUUID(),
      at: old ? (old.handled ? now : old.at) : taken?.at ?? now,
      ...(place && { where: place }),
      ...(from && { replyKey: from.replyKey, exchange: from.exchange }),
      postedAt: now,
    };
    return [...questions.filter((other) => other !== old && other !== taken), item];
  });
  return created;
}

/**
 * Takes away the first item that `matches`. False when there is none. An agent gives `closed`, which makes the
 * record. A job clears its own item, so it gives none. A handled item stays as it is.
 */
export async function withdrawQuestion(
  dataDir: string, userId: string | undefined, matches: (question: Question) => boolean, closed?: AgentClose,
): Promise<boolean> {
  let found = false;
  await withQuestions(dataDir, userId, (questions) => {
    const index = questions.findIndex(matches);
    found = index >= 0;
    if (!found || questions[index]!.handled) return;
    return questions.map((item, at) => at === index ? { ...item, handled: Date.now(), closed } : item);
  });
  return found;
}

/** Removes the records that match, also handled ones. False when there is none. */
export async function removeQuestions(
  dataDir: string, userId: string | undefined, matches: (question: Question) => boolean,
): Promise<boolean> {
  const { before, after } = await withQuestions(dataDir, userId, (questions) => {
    const next = questions.filter((item) => !matches(item));
    return next.length < questions.length ? next : undefined;
  });
  return after.length < before.length;
}

/** Gives a posted item without a chat the thread of the answer. */
export async function setQuestionPlace(dataDir: string, userId: string | undefined, id: string, where: QuestionPlace) {
  await withQuestions(dataDir, userId, (questions) =>
    questions.map((item) => item.id === id && item.key !== undefined && !item.where ? { ...item, where } : item));
}

const postedIn = (item: Question, reply: QuestionReply) =>
  item.key !== undefined && reply.since !== undefined && item.postedAt! >= reply.since && item.postedAt! <= reply.exchange.reply!.at;

/** A check of this reply did not read an item that was posted in its run or after it. */
const unread = (item: Question, reply: QuestionReply) => item.key !== undefined && item.postedAt! >= (reply.since ?? reply.exchange.reply!.at);

/** The open questions of one conversation that a check of this reply can see as answered. Only the job changes its alert. */
export async function openQuestionsFor(dataDir: string, userId: string | undefined, where: QuestionPlace, reply: QuestionReply) {
  return (await openQuestionsAt(dataDir, userId, where))
    .filter((item) => item.count === undefined && (item.key === undefined || (item.agentId === reply.agentId && !unread(item, reply))));
}

/** Applies one check to one conversation. Returns the agents whose questions changed. */
export async function applyQuestionCheck(
  dataDir: string, userId: string | undefined, where: QuestionPlace, result: QuestionCheckResult, reply: QuestionReply,
  /** Read in the file step: the page of the reply can get its answer while the check runs. */
  answered?: () => boolean,
): Promise<string[]> {
  const changed = new Set<string>();
  const asking = { agentId: reply.agentId, agentName: reply.agentName, replyKey: reply.replyKey, exchange: reply.exchange };
  await withQuestions(dataDir, userId, (questions, replies) => {
    const next = questions.flatMap((item): Question[] => {
      if (item.handled || item.count !== undefined || !same(item.where, where) || !result.answered.includes(item.id)) return [item];
      // A posted item stays, so that its key and its thread stay known. Only its own agent changes it.
      if (item.key !== undefined && (item.agentId !== reply.agentId || unread(item, reply))) return [item];
      changed.add(item.agentId);
      return item.key === undefined ? [] : [{ ...item, handled: Date.now() }];
    });
    // A check can end after the person handled its reply, or after an answer to its page: it then asks nothing.
    const done = (replies[conversationId(where)] ?? 0) >= reply.exchange.reply!.at || answered?.();
    const question = done ? undefined : result.question;
    if (question) {
      changed.add(reply.agentId);
      const matches = (item: Question) => normal(item.question) === normal(question.text);
      // The agent posted this question in the same run: the posted item takes the reply.
      const posted = next.filter((item) => !item.handled && item.count === undefined && item.agentId === reply.agentId && item.waiting !== false &&
        same(item.where, where) && postedIn(item, reply)).sort((a, b) => a.postedAt! - b.postedAt!);
      const mine = posted.find(matches) ?? posted.at(-1);
      const open = (item: Question) => !item.handled && item.count === undefined && same(item.where, where);
      let index = mine ? next.indexOf(mine) : next.findIndex((item) => open(item) && matches(item) &&
        (item.key === undefined || item.agentId === reply.agentId));
      // The check can name the open question that the agent asked again with other words.
      if (index < 0) index = next.findIndex((item) => open(item) && item.id === question.repeats &&
        item.agentId === reply.agentId && item.waiting !== false);
      const old = next[index];
      const item: Question = old?.key !== undefined
        ? { ...old, replyKey: asking.replyKey, exchange: asking.exchange }
        : {
          ...asking, id: old?.id ?? "q_" + randomUUID(), where, at: old?.at ?? reply.exchange.reply!.at,
          question: question.text, ...(question.due && { due: question.due }),
        };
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
    const next = questions.filter((item) => !item.where || !matches(item.where));
    return next.length < questions.length ? next : undefined;
  });
  return [...new Set(before.filter((item) => item.where && matches(item.where)).map((item) => item.agentId))];
}
