import { getScheduler, hasSchedulerContext } from "@mage/extension-scheduler";
import type { ExtensionAgentToolContext } from "@mage/shared";
import { z } from "zod";
import { agentsVisibleTo } from "../agent-management/visible-agents.js";
import { CONFIG_DIR, getActiveAgents } from "../config/index.js";
import type { LoopChange } from "../durable/memory.js";
import { suffixOpenLoops } from "../relay/open-loops.js";
import { fetchRemoteJson } from "../relay/remote.js";
import { getLinkedGateways } from "../relay/state.js";
import type { RemoteGateway } from "../relay/store.js";
import { canUseRooms, roomPerson } from "../rooms/access.js";
import { resolveWebBaseUrl } from "../util/web-url.js";
import { assertMayGet, openLoopHost, refuse } from "./open-loop-post.js";
import { compareOpenLoops, listOpenLoops, memoryDocument, memoryId, type MemoryLoopDetails, type OpenLoop, type OpenLoopsInput } from "./open-loops.js";
import { questionCheckOn } from "./questions.js";
import { durableAgentEligible } from "./resolve.js";

const partSize = 50;
const noPerson = "No person started this run, so it has no Open loops list. A person can ask again in a chat or a room.";

/** What the list reads for an account, as for a page request of that account. */
export async function listInput(userId: string, multiUser: boolean): Promise<OpenLoopsInput> {
  const { web, rooms } = openLoopHost()!;
  let agents = getActiveAgents();
  if (multiUser) {
    const { getMultiUserRuntime, getEligibleAccount } = await import("@mage/extension-multi-user");
    const account = getEligibleAccount(getMultiUserRuntime()!.db, userId, { approvalBypass: "superadmin" })!;
    agents = await agentsVisibleTo(agents, account);
  }
  const id = userId === "local" ? undefined : userId;
  return {
    dataDir: CONFIG_DIR, userId: id, agents: agents.filter(durableAgentEligible), web,
    ...(canUseRooms(id, multiUser) && { rooms }),
  };
}

function age(since: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - since) / 60_000));
  const [count, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 24 * 60 ? [Math.floor(minutes / 60), "hour"]
    : [Math.floor(minutes / (24 * 60)), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/**
 * The team jobs of an agent that are off, and a check for one that is gone, by the `teamParent` of a memory
 * document. A job that is now private gets no mark: its state belongs to its owner.
 */
export async function jobMarks(agentId: string) {
  if (!hasSchedulerContext()) return () => undefined;
  const jobs = new Map((await getScheduler().list(agentId)).map((job) => [job.id, job]));
  return (teamParent: string | undefined) => {
    if (!teamParent?.startsWith("teamjob:")) return;
    const job = jobs.get(teamParent.slice("teamjob:".length));
    if (!job) return "deleted" as const;
    return job.enabled || job.credentialMode === "owner" ? undefined : "disabled" as const;
  };
}

type ListedLoop = OpenLoop & { gateway?: string };
type LoopDetails = Map<string, MemoryLoopDetails>;

/** One item as the agent reads it: names in place of IDs, and a full link. */
function resultItem(item: ListedLoop, agentId: string, details: LoopDetails,
  jobMark: Awaited<ReturnType<typeof jobMarks>>, baseUrl: string, now: number) {
  const { id, type, status, agent, gateway, place: { kind, room, thread }, text, due, at, href, source } = item;
  const own = agent.id === agentId && !gateway;
  const loop = own ? details.get(id) : undefined;
  const job = jobMark(loop?.teamParent);
  return {
    // Only what the agent can withdraw by ID: its own questions, posted items and memory loops on this gateway.
    ...(own && (id.startsWith("q_") || loop) && { id }),
    ...(loop && { note: loop.note, ...(loop.waitsOn !== undefined && { waitsOn: loop.waitsOn }) }),
    ...(job && { job }),
    type, status, agent: agent.name, agentId: agent.id, ...(gateway && { gateway }),
    place: { kind, ...(room && { room: room.name }), ...(thread && { thread: thread.title }) },
    text, ...(due && { due }),
    ...(at && { since: new Date(at).toISOString(), age: age(at, now) }),
    link: baseUrl + href,
    ...(source && { source }),
  };
}

/** What the tool reads of a linked list. Another answer is no list. */
const linkedList = z.object({ items: z.array(z.object({
  id: z.string(), type: z.enum(["question", "loop", "reply", "run", "thread"]), status: z.enum(["waiting", "new", "working", "quiet"]),
  agent: z.object({ id: z.string(), name: z.string() }).passthrough(),
  place: z.object({
    kind: z.string(), room: z.object({ id: z.string(), name: z.string() }).passthrough().optional(),
    thread: z.object({ title: z.string() }).passthrough().optional(),
  }).passthrough(),
  text: z.string(), href: z.string(), due: z.string().optional(),
  // The last date that JavaScript can write.
  at: z.number().min(0).max(8.64e15).optional(),
  source: z.object({ url: z.string(), title: z.string().optional() }).optional(),
}).passthrough()) });

async function readLinked(gateway: RemoteGateway): Promise<ListedLoop[] | undefined> {
  const list = linkedList.safeParse(await fetchRemoteJson(gateway, "/api/me/open-loops?local=1")).data;
  try {
    return list && (suffixOpenLoops(list, gateway.name) as { items: ListedLoop[] }).items;
  } catch {
    // A link that cannot be decoded.
    return;
  }
}

/** The local list of each linked gateway, with the names of this gateway, and the gateways that gave none. */
async function linkedLoops() {
  const read = await Promise.all(getLinkedGateways().map(async (gateway) => ({ name: gateway.name, items: await readLinked(gateway) })));
  return {
    items: read.flatMap(({ items }) => items ?? []),
    missing: read.filter(({ items }) => !items).map(({ name }) => name),
  };
}

/** The room itself, its threads and its memory loops. */
const ofRoom = ({ place, href }: OpenLoop, roomId: string) =>
  place.room?.id === roomId || (place.kind === "memory" && href === "/rooms/" + encodeURIComponent(roomId));

/** True when the list of a run in this room holds only the items of the room. */
const othersRead = (roomId: string | undefined, userId: string) =>
  roomId !== undefined && openLoopHost()!.rooms!.othersMayRead(roomId, userId);

/**
 * The local items that `open_loops_list` can show in a run of this person, by ID. Undefined when the person cannot
 * use the list. `roomId` is the room of the run.
 */
export async function shownInRun({ agent, config }: Pick<ExtensionAgentToolContext, "agent" | "config">, userId: string, roomId?: string) {
  if (!openLoopHost() || !await assertMayGet({ agent, config }, userId).then(() => true, () => false)) return;
  const local = await listOpenLoops(await listInput(userId, config.extensions?.multiUser?.enabled === true));
  // Who reads the room is checked after the reads.
  const shared = othersRead(roomId, userId);
  return new Set((shared ? local.filter((item) => ofRoom(item, roomId!)) : local).map(({ id }) => id));
}

/**
 * Closes or tags one memory loop of the agent of the run, which the list of that run can show. `userId` is the
 * person of the run. False for each other ID.
 */
export async function changeMemoryLoop(
  run: Pick<ExtensionAgentToolContext, "agent" | "config">, userId: string, roomId: string | undefined, id: string, change: LoopChange,
) {
  const memory = memoryId(id);
  if (memory?.agentId !== run.agent.id || !(await shownInRun(run, userId, roomId))?.has(id)) return false;
  const input = await listInput(userId, run.config.extensions?.multiUser?.enabled === true);
  const document = await memoryDocument(input, memory.agentId, memory.key);
  if (!document) return false;
  // Both checks run in the commit: the room can change while the list is read.
  const allowed = () => document.stillOpen() && (!othersRead(roomId, userId) || document.roomId === roomId);
  // Outside the private memory of the person, "user" names nobody on a shared gateway: store the name.
  const named = change.action === "tag" && change.waitsOn === "user" && userId !== "local" && memory.key !== "user:" + userId
    ? { ...change, waitsOn: roomPerson(userId).name } : change;
  return openLoopHost()!.web.changeMemoryLoop(document.agent, memory.key, memory.topicId, named, allowed);
}

/**
 * The Open loops list for the person of a tool call. The host alone says who that is: nothing of it comes from the
 * arguments. Read only.
 */
export async function readOpenLoops({ agent, config, run }: ExtensionAgentToolContext, args: unknown) {
  const reader = run?.openLoopsReader;
  if (!reader || !openLoopHost()) throw refuse(noPerson);
  const requested = (args as { offset?: unknown } | undefined)?.offset ?? 0;
  if (!Number.isInteger(requested) || (requested as number) < 0) throw refuse("offset must be a whole number from 0.");
  const offset = requested as number;
  await assertMayGet({ agent, config }, reader.userId);
  const multiUser = config.extensions?.multiUser?.enabled === true;
  const { roomId, userId } = reader;
  // A room that others can read takes nothing from a linked gateway, so no request goes there.
  const linked = othersRead(roomId, userId) ? { items: [], missing: [] } : await linkedLoops();
  // The local list comes last: its access checks then hold for the answer, also after a slow linked gateway.
  const jobMark = await jobMarks(agent.id);
  const details: LoopDetails = new Map();
  const local: ListedLoop[] = await listOpenLoops({ ...await listInput(userId, multiUser),
    onMemoryLoop: (id, loop) => details.set(id, loop) });
  // Who reads the room is checked after the reads, just before the answer.
  const shared = othersRead(roomId, userId);
  const items = shared ? local.filter((item) => ofRoom(item, roomId!)) : [...local, ...linked.items].sort(compareOpenLoops);
  const missingGateways = shared ? [] : linked.missing;
  const part = items.slice(offset, offset + partSize);
  const remaining = Math.max(0, items.length - offset - part.length);
  const counts = { waiting: 0, new: 0, working: 0, quiet: 0 };
  for (const { status } of items) counts[status]++;
  const notes = [
    ...missingGateways.map((name) => `No answer from the linked gateway ${name}, so this list is not complete.`),
    shared && "Other people can read this room, so this list holds only the items of this room. Private items are left out.",
    remaining > 0 && `${remaining} more items remain. Call open_loops_list with offset ${offset + part.length} to read them.`,
  ].filter(Boolean);
  const now = Date.now();
  const baseUrl = resolveWebBaseUrl(config);
  return {
    items: part.map((item) => resultItem(item, agent.id, details, jobMark, baseUrl, now)),
    total: items.length, counts, remaining, missingGateways, questionCheck: questionCheckOn(),
    ...(notes.length > 0 && { note: notes.join(" ") }),
  };
}
