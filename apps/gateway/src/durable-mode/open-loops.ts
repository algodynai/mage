import type { AgentConfig, Answered } from "@mage/shared";
import { shorten } from "../durable/memory.js";
import { getAgent } from "../config/index.js";
import { oneLine } from "../history/condense.js";
import { plainText, previewText } from "@mage/shared/plain-text";
import { hasPage } from "@mage/shared/ui-page";
import { activityExcerpt } from "../durable/feed.js";
import type { LoopMemory, LoopThread } from "../durable/host.js";
import type { DurableWeb } from "../durable/web.js";
import { roomPerson } from "../rooms/access.js";
import { lentAvatar } from "../rooms/peer-hub.js";
import type { RoomMessage } from "../rooms/projection.js";
import type { RoomStore, RoomSummary } from "../rooms/store.js";
import { resolveAvatarForApi } from "../server/agent-avatar.js";
import { agentReadState, conversationSeenAt } from "./agent-read-store.js";
import {
  closedShowsMs, conversationId, isRead, readHandledReplies, readQuestions, readReadMarks, readStoredQuestions, setHandledReply,
  setQuestionPlace, setReadMark, type HandledReplies, type Question, type QuestionPlace,
} from "./question-store.js";
import { names, questionCheckOn } from "./questions.js";
import { unreadReply, unreadRoomMessage } from "./unread.js";

export type OpenLoop = {
  id: string;
  type: "question" | "loop" | "reply" | "run" | "thread";
  status: "waiting" | "new" | "working" | "quiet";
  /** YYYY-MM-DD, only on a question. */
  due?: string;
  agent: { id: string; name: string; avatar?: string };
  place: {
    kind: "main" | "thread" | "room" | "room-thread" | "none" | "memory";
    room?: { id: string; name: string };
    /** `hidden`: no thread list shows it, so no page can close it. */
    thread?: { id: string; title: string; hidden?: true };
    /** Only on a memory loop: what `href` opens. */
    opens?: "chat" | "room" | "runs";
  };
  text: string;
  /** Absent only on a memory loop with no stored date. */
  at?: number;
  href: string;
  /** The last two only on a posted item. */
  source?: { url: string; title?: string };
  key?: string;
  /** Only on a waiting item. */
  read?: boolean;
  /** Only on a waiting question whose text has a drawn block with a button, in a place that can draw it. */
  page?: true;
};

/** An item that an agent or the memory keeper closed, under the ID that it has when it is open. */
export type ClosedLoop = Pick<OpenLoop, "id" | "agent" | "place" | "text" | "href" | "source"> & {
  type: "question" | "loop" | "thread";
  closed: { at: number; by: "agent" | "keeper"; reason?: string; unanswered: boolean };
};

export type OpenLoopExchange = {
  request?: { author: string; self: boolean; text: string; at: number };
  /** `message`: the ID of the reply in the chat or room feed. A posted item has none. */
  reply?: { text: string; at: number; message?: string; answered?: Answered };
  mark?: number;
  /** Only of a posted item, which can move: where it is now. The client draws its page only in a row of this place. */
  place?: { kind: OpenLoop["place"]["kind"]; room?: string; thread?: string };
};

export type OpenLoopsInput = {
  dataDir: string;
  /** Absent for the owner of a single-user gateway. */
  userId?: string;
  /** The Durable agents that the user can see. */
  agents: AgentConfig[];
  web: DurableWeb;
  /** Absent when the user cannot use rooms. */
  rooms?: RoomStore;
  /** Gets what the list does not hold of each open memory loop, from the same read as the list. */
  onMemoryLoop?: (id: string, details: MemoryLoopDetails) => void;
};

export type MemoryLoopDetails = { note: string; waitsOn?: string; teamParent?: string };

const textLength = 240;
/** `["a", agent, thread]` or `["r", room, thread]`. A run adds its agent, so it has no exchange. */
const loopId = (...parts: (string | null)[]) => Buffer.from(JSON.stringify(parts)).toString("base64url");
const href = (base: string, thread?: string) => base + (thread ? "?thread=" + encodeURIComponent(thread) : "");

function localAgent(agent: AgentConfig): OpenLoop["agent"] {
  const avatar = resolveAvatarForApi(agent);
  return { id: agent.id, name: agent.name, ...(avatar && { avatar }) };
}

function roomAgent(rooms: RoomStore, roomId: string, agentId: string, authorName?: string): OpenLoop["agent"] {
  const member = rooms.membership(roomId, agentId);
  if (member?.peer) {
    const { name = authorName ?? agentId, avatar, avatarVersion } = rooms.linked?.advertised(member) ?? {};
    return { id: agentId, name, ...lentAvatar({ avatar }, avatarVersion, agentId, `/api/rooms/${roomId}/agent-avatar`) };
  }
  const agent = getAgent(agentId);
  return agent ? localAgent(agent) : { id: agentId, name: authorName ?? agentId };
}

/** The replies that asked a listed question, as read marks, by the item ID of their conversation. */
type Asked = Map<string, Set<number>>;

async function privateLoops(
  { agents, web, userId, dataDir }: OpenLoopsInput, asked: Asked, handled: HandledReplies,
): Promise<OpenLoop[]> {
  // The first list read sets the baseline, also when there is no conversation yet.
  const read = await agentReadState(dataDir, userId, undefined, { conversations: true });
  const loops = await Promise.all(agents.map(async (agent) => {
    const conversations = await web.loopConversations(agent, userId ?? "local");
    return conversations.flatMap((conversation): OpenLoop[] => {
      const { thread, running, finishedReply, lastRequest, lastMessageAt } = conversation;
      const threadId = thread?.id ?? null;
      const item = {
        agent: localAgent(agent),
        place: thread ? { kind: "thread" as const, thread } : { kind: "main" as const },
        href: href("/chat/" + encodeURIComponent(agent.id), thread?.id),
      };
      if (running) {
        return [{ ...item, id: loopId("a", agent.id, threadId, agent.id), type: "run", status: "working",
          text: activityExcerpt(lastRequest?.text ?? "", textLength), at: lastRequest?.timestamp ?? lastMessageAt ?? 0 }];
      }
      const id = loopId("a", agent.id, threadId);
      if (finishedReply && unreadReply(conversation, conversationSeenAt(read, agent.id, threadId)) &&
          finishedReply.at > (handled[id] ?? 0) && !asked.get(id)?.has(finishedReply.at)) {
        return [{ ...item, id, type: "reply", status: "new",
          text: activityExcerpt(finishedReply.text, textLength), at: finishedReply.at }];
      }
      // A handled quiet thread stays away until it gets a newer message.
      if (!thread || lastMessageAt === undefined || asked.has(id) || lastMessageAt <= (handled[id] ?? 0)) return [];
      return [{ ...item, id, type: "thread", status: "quiet", text: activityExcerpt(thread.title, textLength), at: lastMessageAt }];
    });
  }));
  return loops.flat();
}

function roomLoops(rooms: RoomStore, room: RoomSummary, userId: string, asked: Asked, handled: HandledReplies): OpenLoop[] {
  const state = rooms.listedState(room.id, userId);
  const threads = rooms.threads(room.id).filter((thread) => !thread.closed);
  return [undefined, ...threads].flatMap((thread): OpenLoop[] => {
    const place: OpenLoop["place"] = {
      kind: thread ? "room-thread" : "room",
      room: { id: room.id, name: room.name },
      ...(thread && { thread: { id: thread.id, title: thread.title } }),
    };
    const link = href("/rooms/" + encodeURIComponent(room.id), thread?.id);
    const loops: OpenLoop[] = rooms.liveRuns(room.id, thread?.id).map((run) => {
      const request = rooms.message(room.id, run.messageId, thread?.id);
      return { id: loopId("r", room.id, thread?.id ?? null, run.agentId), type: "run", status: "working",
        agent: roomAgent(rooms, room.id, run.agentId), place, href: link,
        text: activityExcerpt(request?.text ?? "", textLength), at: request?.timestamp ?? 0 };
    });
    const id = loopId("r", room.id, thread?.id ?? null);
    const reply = rooms.newestMessage(room.id, thread?.id, "agent");
    const unread = !!reply && !asked.get(id)?.has(reply.seq) && reply.timestamp > (handled[id] ?? 0) && (thread
      ? unreadRoomMessage(reply, rooms.threadReadSeq(thread.id, userId), state.threadBaselineAt)
      : unreadRoomMessage(reply, state.readSeq));
    if (unread) {
      loops.push({ id, type: "reply", status: "new", agent: roomAgent(rooms, room.id, reply.agentId!, reply.authorName), place,
        href: link, text: activityExcerpt(reply.text, textLength), at: reply.timestamp });
    } else if (thread && !loops.length && !asked.has(id)) {
      const last = rooms.newestMessage(room.id, thread.id, "any");
      const agentId = reply?.agentId ?? rooms.lastMentionedAgent(thread.id);
      // A thread with no agent message and no mention is only between people.
      if (last && agentId && last.timestamp > (handled[id] ?? 0)) {
        loops.push({ id, type: "thread", status: "quiet", agent: roomAgent(rooms, room.id, agentId, reply?.authorName), place,
          href: link, text: activityExcerpt(thread.title, textLength), at: last.timestamp });
      }
    }
    return loops;
  });
}

/** Clients read the list every few seconds, so each text is parsed once. */
const pages = new Map<string, boolean>();
const pageTexts = 500;

function textHasPage(text: string): boolean {
  // Most texts have no block: they stay out of the cache.
  if (!text.includes("openui-lang")) return false;
  let page = pages.get(text);
  if (page === undefined) {
    page = hasPage(text);
    if (pages.size >= pageTexts) pages.delete(pages.keys().next().value!);
    pages.set(text, page);
  }
  return page;
}

/** The places that can draw a page: not a hidden thread of a project or a memory loop. */
const drawsPages = ({ kind, thread }: OpenLoop["place"]) => kind !== "memory" && !(kind === "thread" && thread!.hidden);

const plain = <T extends { text: string }>(part: T): T => ({ ...part, text: plainText(part.text) });

/** The exchange of a place that cannot draw a page: no block in it. */
const asPlainText = ({ request, reply, ...rest }: OpenLoopExchange): OpenLoopExchange => ({
  ...rest,
  ...(request && { request: plain(request) }),
  ...(reply && { reply: plain(reply) }),
});

/** Whether a client can show the page of a question and send an answer to it. */
function pageMark({ waiting, key, context, exchange }: Question): { page?: true } {
  // A question of a chat needs the ID of its reply: without it no client can answer the page.
  const text = key !== undefined ? context : exchange?.reply?.message && exchange.reply.text;
  return waiting !== false && text && textHasPage(text) ? { page: true } : {};
}

/** The place of one question, or nothing when it is closed to the user now. */
async function questionLoops(input: OpenLoopsInput, questions: Question[]): Promise<OpenLoop[]> {
  const { agents, web, rooms } = input;
  const user = input.userId ?? "local";
  const threads = new Map<string, Promise<Map<string, LoopThread>>>();
  const item = ({ id, question, due, at, waiting, source, key }: Question) => ({
    id, text: previewText(question), at, ...(due && { due }), ...(source && { source }), ...(key !== undefined && { key }),
    ...(waiting === false ? { type: "loop" as const, status: "quiet" as const } : { type: "question" as const, status: "waiting" as const }),
  });
  // A posted item needs an agent that the user can see, also in a room.
  const visible = (question: Question) => question.key === undefined || agents.some(({ id }) => id === question.agentId);
  const found = await Promise.all(questions.map(async (question): Promise<OpenLoop | undefined> => {
    if (!question.where) {
      const agent = agents.find(({ id }) => id === question.agentId);
      return agent && { ...item(question), ...pageMark(question), agent: localAgent(agent), place: { kind: "none" }, href: href("/chat/" + encodeURIComponent(agent.id)) };
    }
    const [kind, agentId, threadId] = question.where;
    const agent = kind === "a" && agents.find(({ id }) => id === agentId);
    if (!agent) return;
    let place: OpenLoop["place"] = { kind: "main" };
    if (threadId !== null) {
      if (!threads.has(agentId)) threads.set(agentId, web.loopThreadTitles(agent, user));
      const thread = (await threads.get(agentId)!).get(threadId);
      if (!thread) return;
      place = { kind: "thread", thread };
    }
    return { ...item(question), ...(drawsPages(place) && pageMark(question)), agent: localAgent(agent), place, href: href("/chat/" + encodeURIComponent(agentId), threadId ?? undefined) };
  }));
  // The private reads take time: the access checks of the rooms follow them, without a gap before the room reads.
  const accessible = questions.some(({ where }) => where?.[0] === "r") ? await rooms?.listAccessibleRooms(user) ?? [] : [];
  for (const question of questions) {
    if (!question.where || !visible(question)) continue;
    const [kind, roomId, threadId] = question.where;
    const room = kind === "r" && accessible.find(({ id }) => id === roomId);
    if (!room || !rooms!.mayAccess(room.id, user)) continue;
    const thread = threadId === null ? undefined : rooms!.thread(room.id, threadId);
    if (threadId !== null && !thread) continue;
    found.push({
      ...item(question),
      ...pageMark(question),
      agent: roomAgent(rooms!, room.id, question.agentId, question.agentName),
      place: {
        kind: thread ? "room-thread" : "room",
        room: { id: room.id, name: room.name },
        ...(thread && { thread: { id: thread.id, title: thread.title } }),
      },
      href: href("/rooms/" + encodeURIComponent(room.id), thread?.id),
    });
  }
  return found.filter((loop) => loop !== undefined);
}

/** Posted items show also without a question check. */
async function listedQuestions(input: OpenLoopsInput): Promise<Question[]> {
  const questions = await readQuestions(input.dataDir, input.userId);
  return questionCheckOn() ? questions : questions.filter(({ key }) => key !== undefined);
}

const stillShows = (at: number) => at > Date.now() - closedShowsMs;

/** The record as the list gives it. The reason is one line. */
function closedRecord(at: number, by: "agent" | "keeper", reason: string | undefined, unanswered: boolean): ClosedLoop["closed"] {
  const line = shorten(oneLine(reason ?? ""), textLength);
  return { at, by, ...(line && { reason: line }), unanswered };
}

/** An open item as a closed one: the same ID, names, text and link. */
const asClosed = ({ id, type, agent, place, text, href: link, source }: OpenLoop, closed: ClosedLoop["closed"]): ClosedLoop =>
  ({ id, type: type as ClosedLoop["type"], agent, place, text, href: link, ...(source && { source }), closed });

/** The questions and posted items that their agents withdrew. */
async function closedQuestions(input: OpenLoopsInput): Promise<ClosedLoop[]> {
  const records = (await readStoredQuestions(input.dataDir, input.userId)).filter((question) =>
    question.closed && question.handled && stillShows(question.handled) && (questionCheckOn() || question.key !== undefined));
  if (!records.length) return [];
  const byId = new Map(records.map((question) => [question.id, question]));
  return (await questionLoops(input, records)).map((loop) => {
    const { handled, closed, waiting } = byId.get(loop.id)!;
    return asClosed(loop, closedRecord(handled!, "agent", closed!.reason, waiting !== false && !closed!.answered));
  });
}

/** The private threads that their agents closed. */
async function closedThreads({ agents, web, userId }: OpenLoopsInput): Promise<ClosedLoop[]> {
  const closed = await Promise.all(agents.map(async (agent) =>
    (await web.loopClosedThreads(agent, userId ?? "local")).map(({ id, title, at, reason }): ClosedLoop => ({
      id: loopId("a", agent.id, id),
      type: "thread",
      agent: localAgent(agent),
      place: { kind: "thread", thread: { id, title } },
      text: activityExcerpt(title, textLength),
      href: href("/chat/" + encodeURIComponent(agent.id), id),
      closed: closedRecord(at, "agent", reason, false),
    }))));
  return closed.flat();
}

/** The questions that wait, and the posted loops. */
async function postedAndAsked(input: OpenLoopsInput): Promise<{ questions: OpenLoop[]; quiet: OpenLoop[]; asked: Asked }> {
  const asked: Asked = new Map();
  const questions = await listedQuestions(input);
  if (!questions.length) return { questions: [], quiet: [], asked };
  const loops = (await questionLoops(input, questions)).sort(byWait);
  const listed = new Set(loops.map(({ id }) => id));
  for (const { id, where, exchange } of questions) {
    if (!listed.has(id) || !where) continue;
    const conversation = loopId(...where);
    const marks = asked.get(conversation) ?? new Set<number>();
    asked.set(conversation, exchange?.mark === undefined ? marks : marks.add(exchange.mark));
  }
  return {
    questions: loops.filter(({ status }) => status === "waiting"),
    quiet: loops.filter(({ status }) => status !== "waiting"),
    asked,
  };
}

/** The page of a team job or a team webhook. */
function runsPath(agentId: string, teamParent: string) {
  const [kind, name = ""] = teamParent.split(/:(.*)/s);
  return `/agents/${encodeURIComponent(agentId)}/${kind === "hook" ? "webhooks" : "schedules"}/${encodeURIComponent(name)}/runs`;
}

/**
 * The memory documents of these agents that the user can open, with where each one leads. The list, the open row,
 * Close and Undo all use it.
 */
export async function memoryDocuments({ web, rooms, userId }: OpenLoopsInput, agents: AgentConfig[]) {
  const user = userId ?? "local";
  const memberOf = new Map(agents.map((agent) => [agent.id, rooms?.roomsForAgent(agent.id).map(({ roomId }) => roomId) ?? []]));
  const accessible = [...memberOf.values()].some((ids) => ids.length) ? await rooms!.listAccessibleRooms(user) : [];
  const read = await Promise.all(agents.map(async (agent) => {
    const roomIds = memberOf.get(agent.id)!.filter((id) => accessible.some((room) => room.id === id));
    return { agent, documents: await web.loopMemory(agent, user, roomIds) };
  }));
  // The reads take time: check the rooms again, without a gap before the answer.
  const open = ({ roomId }: LoopMemory, agentId: string) => roomId === undefined ||
    (!rooms!.isArchived(roomId) && rooms!.mayAccess(roomId, user) &&
      rooms!.roomsForAgent(agentId).some((room) => room.roomId === roomId));
  return read.flatMap(({ agent, documents }) => documents.filter((document) => open(document, agent.id)).map((document) => {
    const { roomId, teamParent } = document;
    const chat = "/chat/" + encodeURIComponent(agent.id);
    return { ...document, agent,
      stillOpen: () => open(document, agent.id),
      place: { kind: "memory" as const, opens: roomId !== undefined ? "room" as const : teamParent !== undefined ? "runs" as const : "chat" as const },
      href: roomId !== undefined ? "/rooms/" + encodeURIComponent(roomId) : teamParent !== undefined ? runsPath(agent.id, teamParent) : chat };
  }));
}

/** The open loops of the memory documents, and the ones that an agent or the keeper closed. */
async function memoryLoops(input: OpenLoopsInput): Promise<{ open: OpenLoop[]; closed: ClosedLoop[] }> {
  const user = input.userId ?? "local";
  const documents = await memoryDocuments(input, input.agents);
  const loops = documents.map(({ agent, key, teamParent, topics, closed, place, href: link }) => {
    for (const { id, note, waitsOn } of topics) {
      input.onMemoryLoop?.(loopId("m", agent.id, key, id), { note, waitsOn, teamParent });
    }
    const loop = ({ id, title, question, waitsOn, due, updatedAt }: LoopMemory["topics"][number]): OpenLoop => {
      // On a shared gateway, "user" names no person outside the private memory.
      const waiting = !!question && !!waitsOn && ((waitsOn === "user" && (key === "user:" + user || input.userId === undefined)) ||
        names(waitsOn, roomPerson(user).name));
      return {
        id: loopId("m", agent.id, key, id),
        type: "loop",
        status: waiting ? "waiting" : "quiet",
        agent: localAgent(agent), place, href: link,
        text: waiting ? question : title,
        ...(waiting && due && { due }),
        ...(updatedAt !== undefined && { at: updatedAt }),
      };
    };
    return {
      open: topics.map(loop),
      closed: closed.map((record) => {
        const item = loop(record);
        const { at, by, reason, answered } = record.closed;
        // The keeper gives no fact about an answer.
        return asClosed(item, closedRecord(at, by === "keeper" ? "keeper" : "agent", reason,
          by === "agent" && item.status === "waiting" && !answered));
      }),
    };
  });
  return { open: loops.flatMap(({ open }) => open), closed: loops.flatMap(({ closed }) => closed) };
}

/** The item ID of a topic in a memory document. */
export const memoryLoopId = (agentId: string, key: string, topicId: string) => loopId("m", agentId, key, topicId);

/** The questions and posted items of an agent that wait for the user. */
export async function waitingQuestions(input: OpenLoopsInput, agentId: string): Promise<string[]> {
  return (await postedAndAsked(input)).questions.filter(({ agent }) => agent.id === agentId).map(({ text }) => text);
}

/** The memory document of a memory item. Undefined for an unknown one and for a forbidden one. */
export async function memoryDocument(input: OpenLoopsInput, agentId: string, key: string) {
  const agent = input.agents.find(({ id }) => id === agentId);
  return agent && (await memoryDocuments(input, [agent])).find((document) => document.key === key);
}

/** The agent, document and topic of a memory item ID. */
export function memoryId(id: string): { agentId: string; key: string; topicId: string } | undefined {
  const parts = decodeId(id);
  if (parts?.length !== 4 || parts[0] !== "m" || !parts.every((part) => typeof part === "string")) return;
  const [, agentId, key, topicId] = parts as string[];
  // The decoder ignores some characters: only the exact ID counts.
  if (loopId("m", agentId!, key!, topicId!) !== id) return;
  return { agentId: agentId!, key: key!, topicId: topicId! };
}

function decodeId(id: string): unknown[] | undefined {
  try {
    const parts: unknown = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
    return Array.isArray(parts) ? parts : undefined;
  } catch {
    return undefined;
  }
}

/** An item with no date comes last. */
const age = ({ at }: OpenLoop) => at ?? Number.MAX_SAFE_INTEGER;
/** Due date first, earliest first, then the longest wait. */
const byWait = (a: OpenLoop, b: OpenLoop) => (a.due ?? "9999-99-99").localeCompare(b.due ?? "9999-99-99") || age(a) - age(b);

const waitingMemory = async (input: OpenLoopsInput) =>
  (await memoryLoops(input)).open.filter(({ status }) => status === "waiting");

/** All items that wait for the user now, with the access checks of the list. */
const waitingItems = async (input: OpenLoopsInput) =>
  (await listOpenLoops(input)).filter(({ status }) => status === "waiting");
const ids = (items: OpenLoop[]) => new Set(items.map(({ id }) => id));

/** True when a question or a memory loop that waits for the user is unread. */
export async function openLoopWaits(input: OpenLoopsInput): Promise<boolean> {
  const marks = await readReadMarks(input.dataDir, input.userId);
  const unread = (item: OpenLoop) => !isRead(marks, item);
  // An unread question makes the memory read unnecessary.
  return (await postedAndAsked(input)).questions.some(unread) || (await waitingMemory(input)).some(unread);
}

/** Marks one waiting item as read or unread. False for an ID that does not wait for the user. */
export async function setOpenLoopRead(
  input: OpenLoopsInput, { id, text, read }: { id: string; text: string; read: boolean }, changed: (agentId: string) => void,
): Promise<boolean> {
  // The list comes first: one task at a time reads the files of a person.
  const waiting = await waitingItems(input);
  const item = waiting.find((item) => item.id === id);
  if (!item) return false;
  await setReadMark(input.dataDir, input.userId, id, read
    ? { text, marked: Date.now(), ...(id.startsWith("q_") && { at: item.at }) } : undefined, ids(waiting));
  changed(item.agent.id);
  return true;
}

const statusOrder = { waiting: 0, new: 1, working: 2, quiet: 3 };

/** The order of the list: by status, then the longest wait for waiting and quiet items, else the newest. */
export const compareOpenLoops = (a: OpenLoop, b: OpenLoop) => statusOrder[a.status] - statusOrder[b.status] ||
  (a.status === "waiting" ? byWait(a, b) : a.status === "quiet" ? age(a) - age(b) : b.at! - a.at!);

/** The open loops of one user, grouped by status and in display order. */
export async function listOpenLoops(input: OpenLoopsInput): Promise<OpenLoop[]> {
  return (await readLoops(input)).items;
}

/** The open loops, and what agents and the keeper closed in the last 7 days, newest close first. */
export async function readLoops(input: OpenLoopsInput): Promise<{ items: OpenLoop[]; closed: ClosedLoop[] }> {
  const user = input.userId ?? "local";
  // Before the other reads: no read follows the last access check of the memory loops.
  const marks = await readReadMarks(input.dataDir, input.userId);
  const { questions, quiet, asked } = await postedAndAsked(input);
  const handled = await readHandledReplies(input.dataDir, input.userId);
  const [loops, rooms] = await Promise.all([privateLoops(input, asked, handled), input.rooms?.listAccessibleRooms(user) ?? []]);
  for (const room of rooms) {
    // The private reads take time: check the access again, without a gap before the room reads.
    if (input.rooms!.mayAccess(room.id, user)) loops.push(...roomLoops(input.rooms!, room, user, asked, handled));
  }
  const records = [...await closedThreads(input), ...await closedQuestions(input)];
  const { open: memory, closed } = await memoryLoops(input);
  records.push(...closed);
  loops.push(...quiet, ...memory.filter(({ status }) => status !== "waiting"));
  const waiting = [...questions, ...memory.filter(({ status }) => status === "waiting")]
    .map((item) => ({ ...item, read: isRead(marks, item) }));
  const sorted = [...waiting, ...loops].sort(compareOpenLoops);
  // The memory read takes time: check the room rows again.
  const open = ({ place: { room } }: Pick<OpenLoop, "place">) =>
    !room || (!input.rooms!.isArchived(room.id) && input.rooms!.mayAccess(room.id, user));
  return { items: sorted.filter(open), closed: records.filter(open).sort((a, b) => b.closed.at - a.closed.at) };
}

async function privateExchange(
  { agents, web, userId, dataDir }: OpenLoopsInput, agentId: string, threadId: string | null,
): Promise<OpenLoopExchange | undefined> {
  const agent = agents.find(({ id }) => id === agentId);
  if (!agent) return;
  const user = userId ?? "local";
  const [conversation] = await web.loopConversations(agent, user, threadId);
  if (!conversation) return;
  const read = await agentReadState(dataDir, userId, undefined, { conversations: true });
  const { finishedReply, latest, lastRequest } = conversation;
  const unread = unreadReply({ finishedReply }, conversationSeenAt(read, agentId, threadId));
  const reply = unread || latest?.role !== "user" ? finishedReply : undefined;
  const request = reply ? conversation.request : lastRequest;
  const exchange: OpenLoopExchange = {
    ...(request && { request: {
      author: request.sender || roomPerson(user).name,
      self: !request.senderId || request.senderId === user,
      text: request.text, at: request.timestamp,
    } }),
    ...(reply && { reply: { text: reply.text, at: reply.at, message: reply.id }, mark: reply.at }),
  };
  if (threadId === null) return exchange;
  // A thread that is gone or closed to the user now counts as hidden: no block leaves without that check.
  const thread = (await web.loopThreadTitles(agent, user)).get(threadId);
  return thread && !thread.hidden ? exchange : asPlainText(exchange);
}

async function roomExchange(
  { rooms, userId }: OpenLoopsInput, roomId: string, threadId: string | undefined,
): Promise<OpenLoopExchange | undefined> {
  const user = userId ?? "local";
  const room = await rooms?.resolve(roomId, user);
  if (!rooms || !room || (threadId !== undefined && !rooms.thread(room.id, threadId))) return;
  const state = rooms.listedState(room.id, user);
  const newest = rooms.newestMessage(room.id, threadId, "agent");
  const unread = threadId === undefined ? unreadRoomMessage(newest, state.readSeq)
    : unreadRoomMessage(newest, rooms.threadReadSeq(threadId, user), state.threadBaselineAt);
  const last = rooms.newestMessage(room.id, threadId, "any");
  const asked = !unread && !!last && last.authorKind === "user" && !last.agentId;
  const reply = asked ? undefined : newest;
  const answered = reply?.replyTo?.at(-1);
  const request: RoomMessage | undefined = !reply ? (asked ? last : undefined)
    : (answered ? rooms.message(room.id, answered, threadId) : undefined) ??
      rooms.newestMessage(room.id, threadId, "person", reply.seq);
  return {
    ...(request && { request: plain({
      author: request.authorName,
      self: !request.agentId && request.authorId === user,
      text: request.text, at: request.timestamp,
    }) }),
    ...(reply && { reply: {
      text: reply.text, at: reply.timestamp, message: reply.id, ...(reply.answered && { answered: reply.answered }),
    }, mark: reply.seq }),
  };
}

/** The last exchange of a reply or thread item, or the stored one of a question. Undefined for an unknown ID and for a forbidden one. */
export async function openLoopExchange(
  input: OpenLoopsInput, id: string,
): Promise<OpenLoopExchange | { reply: { text: string; at?: number } } | undefined> {
  if (id.startsWith("q_")) {
    const question = (await listedQuestions(input)).find((question) => question.id === id);
    const [loop] = question ? await questionLoops(input, [question]) : [];
    if (!loop) return;
    const suggested = question!.suggestedAnswer && "**Suggested answer:** " + question!.suggestedAnswer;
    const { kind, room, thread } = loop.place;
    const found: OpenLoopExchange | undefined = question!.key === undefined ? question!.exchange : {
      reply: { text: [question!.context, suggested].filter(Boolean).join("\n\n"), at: question!.at },
      place: { kind, ...(room && { room: room.id }), ...(thread && { thread: thread.id }) },
    };
    if (!found || !drawsPages(loop.place)) return found && asPlainText(found);
    // A request of a room can be a message of another agent, and the page draws no request.
    return loop.place.room && found.request ? { ...found, request: plain(found.request) } : found;
  }
  const memory = memoryId(id);
  if (memory) {
    const document = await memoryDocument(input, memory.agentId, memory.key);
    const topic = document?.topics.find((topic) => topic.id === memory.topicId);
    return topic && { reply: { text: plainText(topic.fullNote ?? topic.note), ...(topic.updatedAt !== undefined && { at: topic.updatedAt }) } };
  }
  const parts = decodeId(id);
  if (parts?.length !== 3) return;
  const [kind, owner, thread] = parts;
  if (typeof owner !== "string" || (thread !== null && (typeof thread !== "string" || !thread))) return;
  if (kind === "a") return privateExchange(input, owner, thread);
  if (kind === "r") return roomExchange(input, owner, thread ?? undefined);
}

/**
 * Marks one item of the list as handled, or clears the mark. False for an unknown ID and for a forbidden one.
 * `changed` hears of each agent whose list changed.
 */
export async function setOpenLoopHandled(
  input: OpenLoopsInput,
  { id, at, handled, thread: answered, reply }: { id: string; at: number; handled: boolean; thread?: string; reply?: boolean },
  changed: (agentId: string) => void,
  setHandledQuestion: (matches: (question: Question) => boolean, handled: boolean) => Promise<void>,
): Promise<boolean> {
  if (id.startsWith("q_")) {
    // A handled question is not listed: Undo finds it in the store.
    const question = (await readStoredQuestions(input.dataDir, input.userId)).find((question) => question.id === id);
    if (!question || !(await questionLoops(input, [question])).length) return false;
    // A posted item stays in the store for 30 days, so the Undo of an agent's close has its own limit.
    if (!handled && question.closed && !stillShows(question.handled!)) return false;
    if (handled && answered !== undefined && question.key !== undefined && !question.where) {
      // Only a private thread of the user with the agent of the item.
      const agent = input.agents.find((agent) => agent.id === question.agentId)!;
      if (!(await input.web.loopThreadTitles(agent, input.userId ?? "local")).has(answered)) return false;
      await setQuestionPlace(input.dataDir, input.userId, id, ["a", agent.id, answered]);
    }
    await setHandledQuestion((other) => other.id === id, handled);
    if (handled && reply) await setReadMark(input.dataDir, input.userId, id, undefined, ids(await waitingItems(input)));
    return true;
  }
  const memory = memoryId(id);
  if (memory) {
    const document = await memoryDocument(input, memory.agentId, memory.key);
    if (!document) return false;
    const done = await input.web.setMemoryLoopClosed(document.agent, input.userId ?? "local", memory.key, memory.topicId, handled, document.stillOpen, reply);
    // The loop can stay open under this ID: the same question asked again is then unread.
    if (done !== "missing" && handled && reply) await setReadMark(input.dataDir, input.userId, id, undefined, ids(await waitingItems(input)));
    if (done === "changed") changed(memory.agentId);
    return done !== "missing";
  }
  if (!await openLoopExchange(input, id)) return false;
  const where = JSON.parse(Buffer.from(id, "base64url").toString("utf8")) as QuestionPlace;
  const [kind, owner, thread] = where;
  if (await setHandledReply(input.dataDir, input.userId, conversationId(where), at, handled)) {
    const agentId = kind === "a" ? owner : input.rooms!.newestMessage(owner, thread ?? undefined, "agent")?.agentId;
    if (agentId) changed(agentId);
  }
  return true;
}
