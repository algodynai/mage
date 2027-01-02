import type { AgentConfig, DeliveryDestination, DeliveryJob, GatewayConfig } from "@mage/shared";
import { getMultiUserRuntime } from "@mage/extension-multi-user/runtime-state";
import { z } from "zod";
import { assertCliRuntimeRun } from "../agent-management/cli-runtimes.js";
import { cannotBeDrawn, plainText, previewText } from "@mage/shared/plain-text";
import { visualSource } from "@mage/shared/ui-fence";
import { Lexer } from "marked";
import { activityExcerpt } from "../durable/feed.js";
import { oneLine } from "../history/condense.js";
import type { DurableWeb } from "../durable/web.js";
import { CONFIG_DIR, getAgent, loadConfig } from "../config/index.js";
import { requireActorExecution } from "../extensions/runtime.js";
import { canUseRooms, roomPerson } from "../rooms/access.js";
import type { RoomStore } from "../rooms/store.js";
import { posted, postQuestion, readQuestions, readStoredQuestions, removeQuestions, withdrawQuestion, type JobAlert, type Question, type QuestionPlace } from "./question-store.js";
import type { Questions } from "./questions.js";
import { durableAgentEligible, durableModeEnabledFor } from "./resolve.js";

const realDate = (value: string) => new Date(value + "T00:00:00Z").toJSON()?.startsWith(value) === true;
const key = z.string().trim().min(1).max(200);
const person = z.string().trim().min(1).max(320).optional();
/** A model fills an optional field with empty text rather than leave it out. It counts as left out. */
const isBlank = (value: unknown) => typeof value === "string" && !value.trim();
const maybe = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => isBlank(value) ? undefined : value, schema.optional());

/** A page of a drawn block and text around it fit in this. */
export const contextLimit = 16_000;
const truncationMark = "\n[truncated]";

/** The result of a job is never refused: above the limit it arrives as plain text, so that no block is cut in half. */
function alertContext(text: string) {
  if (text.length <= contextLimit) return text;
  const readable = plainText(text);
  if (readable.length <= contextLimit) return readable;
  // Never leave a lone high surrogate behind when the cut lands mid-character.
  return readable.slice(0, contextLimit - truncationMark.length).replace(/[\uD800-\uDBFF]$/, "") + truncationMark;
}

export const postBody = z.object({
  key,
  question: z.string().trim().min(1).max(240),
  context: z.string().trim().max(contextLimit),
  suggestedAnswer: maybe(z.string().trim().min(1).max(1_000)),
  due: maybe(z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDate, "due must be a real date")),
  // A source without a URL to open is no source.
  source: z.preprocess((value) => isBlank((value as { url?: unknown } | undefined)?.url) ? undefined : value, z.object({
    url: z.string().url().max(2_000).refine((url) => /^https?:/i.test(url), "must be http or https"),
    title: maybe(z.string().trim().min(1).max(240)),
  }).optional()),
  waiting: z.boolean().default(true),
  person,
});
/** The reason of a close. The list shows one line of it. */
export const closeReason = z.string().transform(oneLine).pipe(z.string().min(1, "give the reason in one line").max(2_000));
export const withdrawBody = z.object({
  key: key.optional(), id: z.string().trim().min(1).max(1_000).optional(), reason: closeReason,
  answered: z.boolean().optional(), person,
}).refine((body) => (body.key === undefined) !== (body.id === undefined), { path: ["key"], message: "give key or id, exactly one" });
/** A field of one line. */
const line = (max: number) => z.string().transform(oneLine).pipe(z.string().min(1).max(max));
const tagBody = z.object({
  id: z.string().trim().min(1).max(1_000),
  waitsOn: line(100).nullable(),
  question: line(240).optional(),
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDate, "due must be a real date").optional(),
  closeOrKeep: z.boolean().optional(),
}).refine((body) => body.waitsOn === null || body.question !== undefined, { path: ["question"], message: "question is required with waitsOn" })
  .refine((body) => !body.closeOrKeep || body.waitsOn !== null, { path: ["closeOrKeep"], message: "closeOrKeep needs a waitsOn" });
const invalid = (error: z.ZodError) => error.issues.map(({ path, message }) => path.join(".") + ": " + message).join("; ");

/** What the gateway knows about the run that posts. Nothing of it comes from the arguments of the call. */
export type PostingRun = {
  agent: AgentConfig;
  config: GatewayConfig;
  /** The account that gets the item without a named person. */
  userId?: string;
  /** The account that owns the Main or the private thread of the run. */
  chatOwnerId?: string;
  /** `main`, `thread:<id>` or `room:<id>[/thread:<id>]`. */
  chatRef?: string;
  /** The person whose list `open_loops_list` gives in this run. Absent for a run without a person. */
  readerId?: string;
  /** The room of the run, also for a channel thread of a room. */
  roomId?: string;
};

type OpenLoopHost = { questions: Questions; rooms?: RoomStore; web: DurableWeb };
let host: OpenLoopHost | undefined;

/** The running gateway gives its questions, rooms and reader of continuous sessions. */
export function setOpenLoopHost(next: OpenLoopHost) {
  host = next;
}

export const openLoopHost = () => host;

export const refuse = (message: string) => Object.assign(new Error(message), { status: 400, code: "invalid_input" });
const noAccess = "This person cannot use this agent.";
const multiUser = (config: GatewayConfig) => config.extensions?.multiUser?.enabled === true;

/** The account ID of the person of a call. Undefined for a named person who is unknown. */
export async function personId({ config, userId }: PostingRun, named: string | undefined): Promise<string | undefined> {
  if (!multiUser(config)) return "local";
  if (named === undefined) {
    if (!userId || userId === "local") throw refuse("Name the person this is for.");
    return userId;
  }
  const db = getMultiUserRuntime()?.db;
  if (!db) return;
  const { listUsers } = await import("@mage/extension-multi-user");
  return listUsers(db).users.find((user) => user.id === named || user.email.toLowerCase() === named.toLowerCase())?.id;
}

/** Refuses a person who must not get or read items through this agent. */
export async function assertMayGet({ agent, config }: PostingRun, userId: string) {
  if (multiUser(config)) {
    try {
      await requireActorExecution(agent.id, config, userId);
      await assertCliRuntimeRun(agent, { actorKind: "user", actorUserId: userId }, config);
    } catch {
      throw refuse(noAccess);
    }
  }
  if (!await durableModeEnabledFor(userId === "local" ? undefined : userId)) throw refuse("This person does not use Open loops.");
}

/** The chat of the run, when the person can open it in the list. */
function chatPlace({ agent, config, chatOwnerId, chatRef }: PostingRun, userId: string): QuestionPlace | undefined {
  if (!chatRef) return;
  const room = /^room:([^/]+)(?:\/thread:(.+))?$/.exec(chatRef);
  if (!room) {
    if ((chatOwnerId ?? "local") !== userId) return;
    if (chatRef === "main") return ["a", agent.id, null];
    return chatRef.startsWith("thread:") ? ["a", agent.id, chatRef.slice("thread:".length)] : undefined;
  }
  const [, roomId, threadId] = room;
  const rooms = host?.rooms;
  if (!rooms || !canUseRooms(userId === "local" ? undefined : userId, multiUser(config))) return;
  // The list does not show the rooms of a linked gateway.
  if (rooms.room(roomId!)?.hostPeer) return;
  if (!rooms.mayAccess(roomId!, userId) || (threadId !== undefined && !rooms.thread(roomId!, threadId))) return;
  return ["r", roomId!, threadId ?? null];
}

const account = (userId: string) => userId === "local" ? undefined : userId;

export async function postOpenLoop(run: PostingRun, args: unknown, job?: JobAlert, ifWaiting?: boolean) {
  const parsed = postBody.safeParse(args);
  if (!parsed.success) throw refuse(invalid(parsed.error));
  const { person: named, ...post } = parsed.data;
  const userId = await personId(run, named);
  if (!userId) throw refuse(noAccess);
  await assertMayGet(run, userId);
  const where = chatPlace(run, userId);
  const now = where?.[0] === "r" ? host!.rooms!.clock() : Date.now();
  const created = await postQuestion(CONFIG_DIR, account(userId), { ...post, agentId: run.agent.id, agentName: run.agent.name }, where, now, job, ifWaiting);
  host?.questions.changed(run.agent.id, userId);
  return { person: { id: userId, name: roomPerson(userId).name }, status: created ? "new" : "updated" };
}

const blockError = "context: the openui-lang block cannot be drawn. Put each statement on its own line as name = value, " +
  "define root and each name once, or write plain text.";

const fenceError = "context: the openui-lang block has no fence lines. Put ```openui-lang on the line before it " +
  "and ``` on the line after it.";

/** Refuses a block that the person cannot see: one that cannot be drawn, or one that shows as its code. */
function assertBlocksDraw(context: string, sent: string) {
  for (const token of new Lexer().lex(context)) {
    const block = visualSource(token);
    if (block && cannotBeDrawn(block)) throw refuse(blockError);
  }
  // The trim of the stored context takes the indent of a first code block away. A code block never misses its
  // fence lines, so such a text is read as the agent sent it.
  const first = new Lexer().lex(sent).find(({ type }) => type !== "space");
  const text = new Lexer().lex(first?.type === "code" ? sent : context)
    .filter(({ type }) => type !== "code").map(({ raw }) => raw).join("");
  // From that line on only: an apostrophe before it would open a string for the parser.
  const start = text.search(/^root = /m);
  if (start >= 0 && !cannotBeDrawn({ code: text.slice(start), closed: true })) throw refuse(fenceError);
}

/**
 * A post that an agent makes itself, with its tool or from its shell: the agent can correct it, so a broken block is
 * refused. The item of a job and of an extension thread goes to `postOpenLoop`, which takes each block.
 */
export async function postAgentOpenLoop(run: PostingRun, args: unknown) {
  const sent = (args as { context?: unknown } | undefined)?.context;
  const context = postBody.shape.context.safeParse(sent);
  if (context.success) assertBlocksDraw(context.data, sent as string);
  return postOpenLoop(run, args);
}

export async function withdrawOpenLoop(run: PostingRun, args: unknown) {
  const parsed = withdrawBody.safeParse(args);
  if (!parsed.success) throw refuse(invalid(parsed.error));
  const { key, id, person: named, reason, answered } = parsed.data;
  // An unknown item, an item of another agent and a hidden item give the same answer.
  const missing = () => refuse(`No item has this ${id === undefined ? "key" : "id"}.`);
  // A withdraw by ID and a withdraw in a room reach only what the list of the run can show.
  const listed = id !== undefined || run.roomId !== undefined;
  if (listed && run.readerId === undefined) throw missing();
  const userId = listed && named === undefined ? run.readerId : await personId(run, named);
  if (!userId) throw missing();
  // In a room that nobody else reads, a key still reaches each item of each person.
  const limited = id !== undefined || (run.roomId !== undefined && host!.rooms!.othersMayRead(run.roomId, run.readerId!));
  if (limited && userId !== run.readerId) throw missing();
  // The ID of a question or a posted item starts with q_. Each other ID can only be a memory loop.
  if (id !== undefined && !id.startsWith("q_")) {
    const { changeMemoryLoop } = await import("./open-loops-read.js");
    const change = { action: "drop" as const, note: reason, ...(answered && { answered }) };
    if (!await changeMemoryLoop(run, userId, run.roomId, id, change)) throw missing();
    host?.questions.changed(run.agent.id, userId);
    return { status: "withdrawn" };
  }
  // Read before the list: a post that moves the item during that read then changes its place here.
  const before = limited ? await readStoredQuestions(CONFIG_DIR, account(userId)) : [];
  const shown = limited ? await (await import("./open-loops-read.js")).shownInRun(run, userId, run.roomId) : undefined;
  const unmoved = (item: Question) => before.some((old) => old.id === item.id && old.postedAt === item.postedAt &&
    String(old.where) === String(item.where));
  // The item of a job stays under the control of the job.
  const matches = (item: Question) => item.agentId === run.agent.id && item.count === undefined &&
    (id === undefined ? item.key === key : item.id === id) && (!limited || (shown?.has(item.id) === true && unmoved(item)));
  if (!await withdrawQuestion(CONFIG_DIR, account(userId), matches, { reason, ...(answered && { answered }) })) throw missing();
  host?.questions.changed(run.agent.id, userId);
  return { status: "withdrawn" };
}

/** The host names the extension in the key, so an extension reaches only its own items. */
const extensionKey = (extensionId: string, itemKey: string) => `ext:${extensionId}:${itemKey}`;

/** The question of a private thread of an extension, for the owner of the thread. The caller checks the thread. */
export async function postThreadQuestion(
  extensionId: string, agent: AgentConfig, owner: string, threadId: string,
  item: { key: string; question: string; context: string; ifWaiting?: boolean },
) {
  await postOpenLoop(
    { agent, config: loadConfig(), userId: owner, chatOwnerId: owner, chatRef: "thread:" + threadId },
    // Only these three fields: another one, such as `person`, would reach the post.
    { key: extensionKey(extensionId, item.key), question: item.question, context: item.context },
    undefined, item.ifWaiting === true,
  );
}

/** The record goes, also a handled one: no Undo brings a withdrawn question back. */
export async function withdrawThreadQuestion(extensionId: string, agentId: string, owner: string, itemKey: string) {
  const matches = (item: Question) => posted(item, agentId, extensionKey(extensionId, itemKey), false);
  if (await removeQuestions(CONFIG_DIR, account(owner), matches)) host?.questions.changed(agentId, owner);
}

export async function waitingThreadQuestions(extensionId: string, agentId: string, owner: string) {
  const prefix = extensionKey(extensionId, "");
  return (await readQuestions(CONFIG_DIR, account(owner))).flatMap((item) =>
    item.agentId === agentId && item.count === undefined && item.key?.startsWith(prefix) ? [item.key.slice(prefix.length)] : []);
}

/** Sets who a memory loop waits for. Only a run with a person can do it. */
export async function tagOpenLoop(run: PostingRun, args: unknown) {
  const parsed = tagBody.safeParse(args);
  if (!parsed.success) throw refuse(invalid(parsed.error));
  const { id, ...tag } = parsed.data;
  const { changeMemoryLoop } = await import("./open-loops-read.js");
  const changed = run.readerId !== undefined &&
    await changeMemoryLoop(run, run.readerId, run.roomId, id, { action: "tag", ...tag });
  if (!run.readerId || !changed) throw refuse("No item has this id.");
  if (changed === "asked") throw refuse("This loop already had a close-or-keep question. Never ask it again.");
  host?.questions.changed(run.agent.id, run.readerId);
  return { status: "tagged" };
}

type JobTarget = { agent: AgentConfig; destination: DeliveryDestination; job: DeliveryJob };
const jobKey = (job: DeliveryJob) => "job:" + job.id;

/** The person of a job target. A private job reaches only its owner. */
async function jobPerson({ agent, destination, job }: JobTarget) {
  if (destination.user === undefined) throw refuse("Open loops takes a person, not a channel.");
  const run: PostingRun = { agent, config: loadConfig() };
  if (multiUser(run.config) && job.owner !== undefined && await personId(run, destination.user) !== job.owner) {
    throw refuse("A private job delivers to its owner only.");
  }
  return { run, person: destination.user };
}

function statusLine({ failed, startedAt, tz = "UTC" }: DeliveryJob, count: number) {
  const time = new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short", timeStyle: "short" }).format(startedAt);
  return `**${failed ? "Failures" : "Alerts"}:** ${count} · **Last run:** ${time} (${tz})`;
}

/** Posts or updates the one item of a job for one person. */
export async function postJobAlert(target: JobTarget, text: string) {
  const { job } = target;
  const { run, person } = await jobPerson(target);
  // The run can be long: check the agent as it is now. The list never shows an item of an agent that
  // cannot run in continuous sessions.
  const agent = getAgent(run.agent.id);
  if (!durableAgentEligible(agent)) throw refuse("This agent cannot use Open loops.");
  await postOpenLoop({ ...run, agent }, {
    key: jobKey(job),
    question: activityExcerpt(job.failed ? text : `${job.name}: ${previewText(text)}`, 240),
    context: alertContext(text),
    source: { url: job.url, title: job.name.slice(0, 240) },
    person,
  }, { failed: job.failed, runAt: job.startedAt, status: (count) => statusLine(job, count) });
}

/** After a run with nothing to say: the item of an earlier failure leaves the list. */
export async function settleJobAlert(target: JobTarget) {
  const { run, person } = await jobPerson(target);
  const userId = await personId(run, person);
  // Only the item of a failure goes. A run with nothing to say often has no item to take away.
  const matches = (item: Question) => posted(item, run.agent.id, jobKey(target.job), true) && item.failed === true;
  if (userId && await withdrawQuestion(CONFIG_DIR, account(userId), matches)) host?.questions.changed(run.agent.id, userId);
}

/** The person target that a chat run can give to a job, or nothing when the person cannot use Open loops. */
export async function openLoopOffer({ agent, config, userId }: PostingRun) {
  const id = multiUser(config) ? userId : "local";
  if (!durableAgentEligible(agent) || !id || (multiUser(config) && id === "local")) return;
  try {
    await assertMayGet({ agent, config }, id);
  } catch {
    return;
  }
  return {
    label: "Open loops",
    anyJob: {
      user: id,
      guidance: (multiUser(config) ? "For a Team job, the user can name another person by email. " : "") +
        "Use this target for a job that needs the person only when there is something to decide, " +
        "and let the job answer NO_REPLY when there is nothing.",
    },
  };
}
