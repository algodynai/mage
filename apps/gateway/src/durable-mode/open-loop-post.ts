import type { AgentConfig, GatewayConfig } from "@mage/shared";
import { getMultiUserRuntime } from "@mage/extension-multi-user/runtime-state";
import { z } from "zod";
import { assertCliRuntimeRun } from "../agent-management/cli-runtimes.js";
import { CONFIG_DIR } from "../config/index.js";
import { requireActorExecution } from "../extensions/runtime.js";
import { canUseRooms, roomPerson } from "../rooms/access.js";
import type { RoomStore } from "../rooms/store.js";
import { postQuestion, withdrawQuestion, type QuestionPlace } from "./question-store.js";
import type { Questions } from "./questions.js";
import { durableModeEnabledFor } from "./resolve.js";

const realDate = (value: string) => new Date(value + "T00:00:00Z").toJSON()?.startsWith(value) === true;
const key = z.string().trim().min(1).max(200);
const person = z.string().trim().min(1).max(320).optional();

export const postBody = z.object({
  key,
  question: z.string().trim().min(1).max(240),
  context: z.string().trim().max(8_000),
  suggestedAnswer: z.string().trim().min(1).max(1_000).optional(),
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDate, "due must be a real date").optional(),
  source: z.object({
    url: z.string().url().max(2_000).refine((url) => /^https?:/i.test(url), "must be http or https"),
    title: z.string().trim().min(1).max(240).optional(),
  }).optional(),
  waiting: z.boolean().default(true),
  person,
});
export const withdrawBody = z.object({ key, person });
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
};

type OpenLoopHost = { questions: Questions; rooms?: RoomStore };
let host: OpenLoopHost | undefined;

/** The running gateway gives its questions and rooms. */
export function setOpenLoopHost(next: OpenLoopHost) {
  host = next;
}

const refuse = (message: string) => Object.assign(new Error(message), { status: 400, code: "invalid_input" });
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

/** Refuses a person who must not get an item of this agent. */
async function assertMayGet({ agent, config }: PostingRun, userId: string) {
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

export async function postOpenLoop(run: PostingRun, args: unknown) {
  const parsed = postBody.safeParse(args);
  if (!parsed.success) throw refuse(invalid(parsed.error));
  const { person: named, ...post } = parsed.data;
  const userId = await personId(run, named);
  if (!userId) throw refuse(noAccess);
  await assertMayGet(run, userId);
  const where = chatPlace(run, userId);
  const now = where?.[0] === "r" ? host!.rooms!.clock() : Date.now();
  const created = await postQuestion(CONFIG_DIR, account(userId), { ...post, agentId: run.agent.id, agentName: run.agent.name }, where, now);
  host?.questions.changed(run.agent.id, userId);
  return { person: { id: userId, name: roomPerson(userId).name }, status: created ? "new" : "updated" };
}

export async function withdrawOpenLoop(run: PostingRun, args: unknown) {
  const parsed = withdrawBody.safeParse(args);
  if (!parsed.success) throw refuse(invalid(parsed.error));
  const userId = await personId(run, parsed.data.person);
  // An unknown person and an unknown key give the same answer.
  if (!userId || !await withdrawQuestion(CONFIG_DIR, account(userId), run.agent.id, parsed.data.key)) {
    throw refuse("No item has this key.");
  }
  host?.questions.changed(run.agent.id, userId);
  return { status: "withdrawn" };
}
