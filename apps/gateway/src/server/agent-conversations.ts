import { Hono, type Context } from "hono";
import { isNoReply } from "@mage/shared";
import { getAgent } from "../config/index.js";
import { isExtensionLoaded } from "../extensions/registry.js";
import type { AgentConversation, AgentConversationDetail, AgentConversationRow, StopAgentConversationResponse, AgentConversationRunsResponse, AgentConversationsResponse, AgentRun, AgentRunDetail, RoomRunTrace } from "@mage/shared";
import { stoppedByName } from "../durable/agent-runs.js";
import { accountName } from "../durable/host.js";
import { localUserName } from "../local-user/profile.js";
import type { DurableHost } from "../durable/host.js";
import type { DurableWeb } from "../durable/web.js";
import { askedAgentName, askedAgentWireId, callerAgentName, callerAgentWireId, type AgentRunRecord, type AgentRunsService, type KeptSteps, type AgentConversationRecord, parsePagePosition, sourceOf, type AgentRef, type ConversationEntry, type ConversationPageQuery } from "../durable/agent-runs.js";
import { askAgentsBlock } from "../durable/prompt.js";
import { configuredHopLimit, hopLimitOf } from "../durable/hop-limit.js";
import { resolveAvatarForApi } from "./agent-avatar.js";
import { durableModeEnabledFor } from "../durable-mode/resolve.js";
import { canUseRooms } from "../rooms/access.js";
import { lentAvatar } from "../rooms/peer-hub.js";
import type { RoomStore } from "../rooms/store.js";
import type { RoomMessage } from "../rooms/projection.js";
import { listDashboardRecipients } from "../canvas/http-auth.js";

type Env = { Bindings: { durableWeb?: DurableWeb; rooms?: RoomStore } };
type AgentContext = Context<Env>;

export type AgentConversationRouteDeps = {
  getUserId: (c: Context) => Promise<string | undefined>;
  isSuperadmin: (c: Context) => Promise<boolean>;
};

/** The name of the user behind a conversation. */
async function agentRunUserName(owner: string) {
  return (owner === "local" ? localUserName() : await accountName(owner)) || undefined;
}

function toAgentRun(service: AgentRunsService, run: AgentRunRecord, conversation: AgentConversationRecord, userName?: string): AgentRun {
  const callerAvatar = run.callerPeer ? undefined : resolveAvatarForApi(getAgent(run.callerAgentId));
  const stored = run.stoppedByLabel ?? run.stoppedBy;
  const stoppedBy = stored === "user" ? userName
    : run.stoppedByLabel ?? (run.stoppedBy === undefined ? undefined : stoppedByName(run.stoppedBy));
  const asked = run.askedPeer ? undefined : getAgent(run.askedAgentId);
  const avatar = run.askedPeer ? run.askedAvatar : resolveAvatarForApi(asked);
  const role = run.askedPeer ? run.askedRole : asked?.role;
  const offlineSince = run.askedPeer && (run.status === "working" || run.status === "waiting")
    ? service.links?.offlineSince(run.askedPeer) : undefined;
  const offline = service.offlineDuring(run);
  // A request that the user did not allow is not a run.
  const isRun = (runId: string) => !service.runById(runId)?.asking;
  // A handoff wait is for the timeline and the link. `owedTo` gives its runs for the status.
  const waits = service.waitsFor(run.id).filter((wait) => !wait.handed_off).map(({ startedAt, endedAt, runIds }) =>
    ({ startedAt, ...(endedAt === undefined ? {} : { endedAt }), runIds: runIds.filter(isRun) }));
  const openRunIds = run.status === "working" || run.status === "waiting"
    ? new Set([...waits.filter((wait) => wait.endedAt === undefined).flatMap((wait) => wait.runIds), ...service.owedTo(run.id)])
    : new Set<string>();
  const waitingFor = [...openRunIds].filter(isRun).flatMap((runId) => {
    const target = service.runById(runId);
    // A handoff wait keeps the runs that already ended.
    return target && (target.status === "working" || target.status === "waiting")
      ? [{ runId, agentId: askedAgentWireId(target), name: askedAgentName(target) }] : [];
  });
  return {
    id: run.id,
    conversationId: run.conversationId,
    parentRunId: run.parentRunId,
    ...(run.resumes ? { resumes: run.resumes } : {}),
    agentId: askedAgentWireId(run),
    name: askedAgentName(run),
    ...(role ? { role } : {}),
    ...(run.askedPeer ? { gateway: run.askedGateway } : {}),
    ...(offlineSince === undefined ? {} : { offlineSince }),
    ...(offline.length ? { offline } : {}),
    ...(avatar ? { avatar } : {}),
    callerAgentId: callerAgentWireId(run),
    callerName: callerAgentName(run),
    ...(callerAvatar ? { callerAvatar } : {}),
    toolCallId: run.toolCallId,
    origin: { kind: "chat", agentId: conversation.originGateway ? `${conversation.originAgentId}@${conversation.originGateway}` : conversation.originAgentId, conversation: conversation.originConversation, request: conversation.request, title: conversation.title, source: sourceOf(conversation) },
    task: run.task,
    status: run.status,
    ...(waitingFor.length ? { waitingFor } : {}),
    waits,
    startedAt: run.startedAt,
    ...(run.endedAt === undefined ? {} : { endedAt: run.endedAt }),
    hop: run.hop,
    ...(run.error === undefined ? {} : { error: run.error }),
    ...(stoppedBy === undefined ? {} : { stoppedBy }),
    ...(run.handedOff ? { handedOff: true } : {}),
    ...((run.status === "working" || run.status === "waiting") && service.needsOk(run.id) ? { needsOk: true as const } : {}),
  };
}

/** What the projection of a room run needs, for one viewer. */
type RoomRunViewer = {
  durableWeb: DurableWeb;
  rooms: RoomStore;
  userId: string;
  /** The rooms that the viewer can open now. */
  names: Map<string, string>;
  images: Map<string, string>;
};

/** The avatar route of an agent refuses a member who can't use it, so a room shows its agents through its own route. */
function roomAvatar(roomId: string, agentId: string, avatar: string | undefined) {
  const version = avatar === undefined ? null : /^\/api\/agents\/[^/]+\/avatar(?:\?v=(.*))?$/.exec(avatar);
  return version ? `/api/rooms/${roomId}/agent-avatar?agent=${encodeURIComponent(agentId)}${version[1] ? "&v=" + version[1] : ""}` : avatar;
}

function roomAgentAvatar(viewer: RoomRunViewer, roomId: string, agentId: string) {
  const member = viewer.rooms.membership(roomId, agentId);
  if (member?.peer) {
    const { avatar, avatarVersion } = viewer.rooms.linked?.advertised(member) ?? {};
    return lentAvatar({ avatar }, avatarVersion, agentId, `/api/rooms/${roomId}/agent-avatar`).avatar;
  }
  return roomAvatar(roomId, agentId, resolveAvatarForApi(getAgent(agentId)));
}

function roomOrigin(viewer: RoomRunViewer, conversation: AgentConversationRecord) {
  const roomId = conversation.roomId!;
  const image = viewer.images.get(conversation.actingUser);
  return {
    room: viewer.names.get(roomId) ?? "",
    user: { name: conversation.userName ?? "Someone", ...(image && { image }) },
    thread: conversation.threadId === undefined ? undefined
      : { threadId: conversation.threadId, thread: viewer.rooms.thread(roomId, conversation.threadId)?.title ?? "Thread" },
  };
}

function toRoomAgentRun(viewer: RoomRunViewer, service: AgentRunsService, run: AgentRunRecord, conversation: AgentConversationRecord): AgentRun {
  const roomId = conversation.roomId!;
  const { room, user, thread } = roomOrigin(viewer, conversation);
  const item = toAgentRun(service, run, conversation);
  // The room has its own avatar route, and its own list of awaited agents.
  delete item.waitingFor;
  delete item.avatar;
  delete item.callerAvatar;
  const waitingFor = run.status === "waiting" || run.status === "working"
    ? viewer.durableWeb.roomMentions?.storedWaitingFor(run, roomId, conversation.threadId) : undefined;
  const avatar = roomAgentAvatar(viewer, roomId, run.askedAgentId);
  const callerAvatar = roomAgentAvatar(viewer, roomId, run.callerAgentId);
  const offlineSince = run.status === "working" || run.status === "waiting"
    ? viewer.durableWeb.roomMentions?.offlineSince(roomId, run.askedAgentId) : undefined;
  const mentionAt = viewer.durableWeb.roomMentions?.taskMentionAt(run, roomId, conversation.threadId);
  return {
    ...item,
    ...(offlineSince !== undefined && { offlineSince }),
    ...(avatar && { avatar }),
    ...(callerAvatar && { callerAvatar }),
    ...(waitingFor?.length && { waitingFor }),
    origin: {
      kind: "room", agentId: conversation.originAgentId, roomId, room, ...thread,
      request: conversation.request, title: conversation.title, user, ...(mentionAt !== undefined && { mentionAt }),
    },
  };
}

/** The messages and steps of all turns of one room run, with the steps of its live turn. */
async function roomRunSteps({ durableWeb, rooms }: RoomRunViewer, roomId: string, threadId: string | undefined, agentId: string, anchor: string) {
  const messages = rooms.mentionLog.runMessages(roomId, threadId, agentId, anchor);
  // Without its gateway the run keeps its messages but has no steps.
  const traceOf = (ref: NonNullable<RoomMessage["ref"]>) =>
    durableWeb.roomDetail(roomId, agentId, ref, threadId).catch(() => undefined);
  const items: AgentRunDetail["steps"]["items"] = [];
  /** False: a turn or a message of the run has no steps here. */
  let complete = true;
  // A turn without a message has no feed row. It comes after the message that was last when it ended.
  const silent = rooms.mentionLog.silentTurns(roomId, threadId, agentId, anchor);
  const addSilentBefore = async (seq: number) => {
    while (silent.length && silent[0]!.afterSeq < seq) {
      const turn = silent.shift()!;
      const trace = turn.ref && await traceOf(turn.ref);
      if (!trace) {
        complete = false;
        continue;
      }
      items.push({
        role: "assistant", text: "", timestamp: turn.timestamp,
        ...trace, id: turn.producerId, parts: trace.parts?.filter((part) => part.type !== "text" || !isNoReply(part.text)), toolCallCount: trace.toolCalls.length,
      });
    }
  };
  for (const message of messages) {
    await addSilentBefore(message.seq);
    const found = rooms.get(roomId, message.id, threadId);
    if (!found?.source) {
      complete = false;
      continue;
    }
    const trace = await traceOf(found.source.ref);
    // The trace has an ID of its own. The step keeps the message ID, which the asked runs name.
    if (trace) items.push({ ...found.detail, ...trace, id: message.id, role: "assistant", toolCallCount: trace.toolCalls.length });
    else complete = false;
  }
  await addSilentBefore(Infinity);
  const current = rooms.currentRun(roomId, agentId, threadId);
  const live = current?.messageId === anchor
    ? await durableWeb.roomRun(roomId, agentId, threadId, current!.runId).catch(() => undefined) : undefined;
  if (current?.messageId === anchor && !live) complete = false;
  return { messages, complete, items: [...items, ...(live?.items ?? [])], live: live?.live ?? null };
}

/** Returns nothing when the viewer lost the room while the steps loaded. */
async function roomRunDetail(viewer: RoomRunViewer, run: AgentRunRecord, conversation: AgentConversationRecord): Promise<(AgentRunDetail & { canStop: boolean }) | undefined> {
  const { durableWeb, rooms, userId } = viewer;
  const service = durableWeb.agentRuns;
  const roomId = conversation.roomId!;
  const threadId = conversation.threadId;
  const { messages, items, live } = await roomRunSteps(viewer, roomId, threadId, run.askedAgentId, run.messageId!);
  const steps = { items, live };
  const runPath = service.pathOf(run);
  const children = await service.childrenOf(userId, run);
  // A finished run has no steps either while its gateway is away.
  const offlineSince = durableWeb.roomMentions?.offlineSince(roomId, run.askedAgentId);
  const agentStep = (agentId: string, name: string) => {
    const avatar = roomAgentAvatar(viewer, roomId, agentId);
    return { agentId, name, ...(avatar && { avatar }) };
  };
  if (!rooms.mayAccess(roomId, userId)) return;
  return {
    ...toRoomAgentRun(viewer, service, run, conversation),
    ...(offlineSince !== undefined && { offlineSince }),
    ...(messages.length && run.status !== "working" && run.status !== "waiting" ? { reply: messages.at(-1)!.text } : {}),
    steps,
    hopLimit: Math.max(hopLimitOf(conversation), run.hop),
    user: { name: conversation.userName ?? "Someone" },
    path: [agentStep(runPath[0].callerAgentId, callerAgentName(runPath[0])),
      ...runPath.map((step) => agentStep(step.askedAgentId, askedAgentName(step)))],
    children: children.map((child) => ({ ...toRoomAgentRun(viewer, service, child, conversation), turnId: child.messageId })),
    canStop: !!durableWeb.roomMentions?.mayStop(roomId, threadId, run.messageId!, userId),
  };
}

/** A run of this room. The room route checked the access of the viewer. */
function roomRunOf(viewer: RoomRunViewer, roomId: string, runId: string) {
  const run = viewer.durableWeb.agentRuns.runById(runId);
  const conversation = run && viewer.durableWeb.agentRuns.conversationById(run.conversationId);
  return run && run.roomRole === "run" && conversation?.roomId === roomId ? { run, conversation } : undefined;
}

async function stopRoomRun(viewer: RoomRunViewer, run: AgentRunRecord, conversation: AgentConversationRecord) {
  const { durableWeb, userId } = viewer;
  const mentions = durableWeb.roomMentions;
  if (!mentions?.mayStop(conversation.roomId!, conversation.threadId, run.messageId!, userId)) return;
  if (run.status !== "working" && run.status !== "waiting") return "already_finished" as const;
  await mentions.stop(conversation.roomId!, conversation.threadId, run.askedAgentId, run.messageId!, await agentRunUserName(userId) ?? "the user");
  return "stopped" as const;
}

/** Waits on runs that the viewer cannot see would name their agents. */
function toVisibleAgentRun(service: AgentRunsService, run: AgentRunRecord, conversation: AgentConversationRecord,
  visibleRunIds: Set<string>, userName?: string): AgentRun {
  const { waitingFor, ...item } = toAgentRun(service, run, conversation, userName);
  const shown = waitingFor?.filter((wait) => !wait.runId || visibleRunIds.has(wait.runId));
  // An agent that stopped a run is named only while the viewer sees it, as the first agent or in a visible run.
  const by = run.stoppedByLabel === undefined && run.stoppedBy !== "user" && !run.stoppedBy?.startsWith("user:") ? run.stoppedBy : undefined;
  if (by !== undefined && by !== conversation.originAgentId && ![...visibleRunIds].some((id) => service.runById(id)?.askedAgentId === by)) {
    delete item.stoppedBy;
  }
  return {
    ...item,
    waits: item.waits.map((wait) => ({ ...wait, runIds: wait.runIds.filter((id) => visibleRunIds.has(id)) })),
    ...(shown?.length ? { waitingFor: shown } : {}),
  };
}

function toAgentRefs(agents: AgentRef[]) {
  return agents.map(({ localId, avatar, ...agent }) => {
    const shown = localId === undefined ? avatar : resolveAvatarForApi(getAgent(localId));
    return { ...agent, ...(shown ? { avatar: shown } : {}) };
  });
}

function toAgentConversation(service: AgentRunsService, entry: ConversationEntry, userName?: string, viewer?: RoomRunViewer): AgentConversation {
  if (entry.conversation.roomId !== undefined) return toRoomConversation(viewer!, service, entry);
  const { conversation, runs, endedAt } = entry;
  const { originAgentId, originGateway, originConversation } = conversation;
  const agentId = originGateway ? `${originAgentId}@${originGateway}` : originAgentId;
  // The config knows no agent of a linked gateway. A run that it asked for has its name.
  const asked = originGateway ? runs.find((run) => callerAgentWireId(run) === agentId) : undefined;
  const local = originGateway ? undefined : getAgent(originAgentId);
  const avatar = resolveAvatarForApi(local);
  const visibleRunIds = new Set(runs.map((run) => run.id));
  return {
    id: conversation.id,
    title: conversation.title ?? "",
    origin: {
      agentId,
      name: (asked ? callerAgentName(asked) : local?.name) ?? originAgentId,
      ...(avatar ? { avatar } : {}),
      ...(originGateway ? {} : conversation.source ? { source: sourceOf(conversation) }
        : { place: originConversation === "main" ? "Main" : conversation.threadTitle ?? "Thread" }),
    },
    request: conversation.request,
    startedAt: conversation.startedAt,
    ...(endedAt === undefined ? {} : { endedAt }),
    hopLimit: Math.max(hopLimitOf(conversation), ...runs.map((run) => run.hop)),
    runs: runs.map((run) => toVisibleAgentRun(service, run, conversation, visibleRunIds, userName)),
  };
}

function toRoomConversation(viewer: RoomRunViewer, service: AgentRunsService, { conversation, runs, endedAt }: ConversationEntry): AgentConversation {
  const roomId = conversation.roomId!;
  const { room, user, thread } = roomOrigin(viewer, conversation);
  const avatar = roomAgentAvatar(viewer, roomId, conversation.originAgentId);
  return {
    id: conversation.id,
    title: conversation.title ?? "",
    origin: {
      agentId: conversation.originAgentId,
      name: viewer.rooms.memberName(roomId, conversation.originAgentId),
      ...(avatar && { avatar }),
      room: { id: roomId, name: room, ...(thread && { threadId: thread.threadId, thread: thread.thread }) },
      user,
    },
    request: conversation.request,
    startedAt: conversation.startedAt,
    ...(endedAt === undefined ? {} : { endedAt }),
    hopLimit: Math.max(hopLimitOf(conversation), ...runs.map((run) => run.hop)),
    runs: runs.map((run) => toRoomAgentRun(viewer, service, run, conversation)),
  };
}

/** Undefined: `before` is not a cursor. */
function conversationPageQuery(c: AgentContext, defaultLimit: number): ConversationPageQuery | undefined {
  const cursor = c.req.query("before");
  const before = cursor === undefined ? undefined : parsePagePosition(cursor);
  if (cursor !== undefined && !before) return;
  const limit = Number.parseInt(c.req.query("limit") ?? "", 10);
  return {
    agent: c.req.query("agent") || undefined,
    q: c.req.query("q") || undefined,
    limit: Number.isNaN(limit) ? defaultLimit : Math.min(100, Math.max(1, limit)),
    before,
    here: c.req.query("started") === "here",
  };
}

/**
 * A run of the visible tree. When the agent that asked for it is hidden, the run names the nearest visible run
 * above it as its caller, and the first agent when there is none.
 */
function toTreeAgentRun(service: AgentRunsService, run: AgentRunRecord, runs: AgentRunRecord[], conversation: AgentConversationRecord,
  first: AgentRef, userName?: string): AgentRun {
  const item = toVisibleAgentRun(service, run, conversation, new Set(runs.map(({ id }) => id)), userName);
  if (service.runById(run.id)!.parentRunId === run.parentRunId) return item;
  const parent = runs.find(({ id }) => id === run.parentRunId);
  const rest: AgentRun = { ...item };
  delete rest.callerAvatar;
  const avatar = parent ? (parent.askedPeer ? parent.askedAvatar : resolveAvatarForApi(getAgent(parent.askedAgentId))) : first.avatar;
  return {
    ...rest,
    callerAgentId: parent ? askedAgentWireId(parent) : first.agentId,
    callerName: parent ? askedAgentName(parent) : first.name,
    ...(avatar ? { callerAvatar: avatar } : {}),
  };
}

/** Plain text, one paragraph, at most 300 characters. */
function replyPreview(reply: string | undefined) {
  const text = reply?.replace(/^\s*(```.*|#{1,6}|>|[-*+](?=\s))\s*/gm, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)/g, "").replace(/\s+/g, " ").trim();
  if (!text) return {};
  const characters = Array.from(text);
  return { replyPreview: characters.length > 300 ? `${characters.slice(0, 299).join("")}…` : text };
}

function runDetailFiles({ files, replyFiles }: ReturnType<AgentRunsService["filesOf"]>) {
  const shown = (list: typeof files) => list.map(({ fileId, name, size, mimeType }) => ({ ...(fileId && { fileId }), name, size, mimeType }));
  return { ...(files.length && { files: shown(files) }), ...(replyFiles.length && { replyFiles: shown(replyFiles) }) };
}

/** A run without files of its own shows the files that its gateway named. */
function linkedRunFiles(own: ReturnType<typeof runDetailFiles>, kept: KeptSteps | undefined) {
  if (own.files || own.replyFiles || !kept) return own;
  return { ...(kept.files && { files: kept.files }), ...(kept.replyFiles && { replyFiles: kept.replyFiles }) };
}

const LINKED_STEPS_WAIT_MS = 2_000;

/** `visibleOnly` names no hidden agent above or below the run. */
async function agentRunDetailBody({ durableWeb, owner, run, conversation }: {
  durableWeb: DurableWeb; owner: string; run: AgentRunRecord; conversation: AgentConversationRecord;
}, visibleOnly: boolean, fullView: boolean): Promise<AgentRunDetail> {
  // A run of a linked gateway must never read the session of a local agent with the same ID.
  const asked = run.askedPeer ? undefined : getAgent(run.askedAgentId);
  let host: DurableHost | undefined;
  if (asked) {
    try {
      host = await durableWeb.existingHost(asked) ?? await durableWeb.host(asked);
    } catch {
      // The run stays readable without its steps.
    }
  }
  const service = durableWeb.agentRuns;
  if (run.askedPeer) {
    // A linked gateway that answers late leaves the kept steps.
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([service.links?.readSteps(run.id), new Promise((resolve) => { timer = setTimeout(resolve, LINKED_STEPS_WAIT_MS); })]);
    clearTimeout(timer);
  }
  const kept = run.askedPeer ? service.keptSteps(run.id) : undefined;
  const steps: Pick<RoomRunTrace, "items" | "live"> = host
    ? await host.agentRunTrace(run.sessionKey, run.firstEntry, service.lastEntryOf(run), run.requestId)
    : kept?.steps ?? { items: [], live: null };
  const userName = await agentRunUserName(owner);
  // The conversation page asks for the visible tree: it names no hidden agent above or below the run.
  const tree = visibleOnly ? await service.visibleTree(owner, conversation.id) : undefined;
  const shown = tree?.runs.find(({ id }) => id === run.id);
  const visibleRunIds = await service.visibleRunIds(owner, run.conversationId);
  const runPath = shown ? [shown] : service.pathOf(run);
  for (let above = shown?.parentRunId; tree && above; above = runPath[0].parentRunId) {
    runPath.unshift(tree.runs.find(({ id }) => id === above)!);
  }
  const shownPath = tree ? runPath : runPath.filter((step) => visibleRunIds.has(step.id));
  const origin = toAgentConversation(service, { conversation, runs: [] }, userName).origin;
  const item = (entry: AgentRunRecord) => tree
    ? toTreeAgentRun(service, entry, tree.runs, conversation, origin, userName)
    : toVisibleAgentRun(service, entry, conversation, visibleRunIds, userName);
  const children = tree ? tree.runs.filter((child) => child.parentRunId === run.id) : await service.childrenOf(owner, run);
  const body: AgentRunDetail = {
    ...item(shown ?? run),
    ...(run.reply === undefined ? {} : { reply: run.reply }),
    // The linked gateway already removed the calls that the account must not see.
    steps: tree && !run.askedPeer ? tree.steps(steps, run.id) : steps,
    ...(run.askedPeer && !kept && { stepsMissing: true as const }),
    ...((run.askedPeer ? kept?.fullView === false : !fullView) && { fullView: false as const }),
    ...linkedRunFiles(runDetailFiles(service.filesOf(run)), kept),
    // A lower limit can leave a run with a higher hop. The detail never says "Hop 4 of 2".
    hopLimit: Math.max(hopLimitOf(conversation), run.hop),
    ...(userName ? { user: { name: userName } } : {}),
    path: [
      tree ? { agentId: origin.agentId, name: origin.name, avatar: origin.avatar } : {
        agentId: callerAgentWireId(runPath[0]), name: callerAgentName(runPath[0]),
        avatar: runPath[0].callerPeer ? undefined : resolveAvatarForApi(getAgent(runPath[0].callerAgentId)) },
      ...shownPath.map((step) => ({ agentId: askedAgentWireId(step), name: askedAgentName(step),
        avatar: step.askedPeer ? step.askedAvatar : resolveAvatarForApi(getAgent(step.askedAgentId)) })),
    ].map(({ avatar, ...step }) => ({ ...step, ...(avatar ? { avatar } : {}) })),
    children: children.map(item),
  };
  return body;
}

/** The routes of the conversations between agents and of their runs, and what the room routes use of them. */
export function createAgentConversationRoutes(deps: AgentConversationRouteDeps) {
  const routes = new Hono<Env>();

  async function agentRunOwner(c: AgentContext) {
    return await deps.getUserId(c) ?? "local";
  }

  async function roomRunViewer(c: AgentContext): Promise<RoomRunViewer | undefined> {
    const env: Env["Bindings"] | undefined = c.env;
    const signedIn = await deps.getUserId(c);
    if (!env?.durableWeb || !env.rooms) return;
    const userId = signedIn ?? "local";
    const accessible = canUseRooms(signedIn, isExtensionLoaded("multiUser"))
      ? [...await env.rooms.listAccessibleRooms(userId), ...await env.rooms.listAccessibleRooms(userId, { archived: true })] : [];
    const images = new Map((await listDashboardRecipients()).flatMap(({ id, image }) => image ? [[id, image] as const] : []));
    return { durableWeb: env.durableWeb, rooms: env.rooms, userId, images, names: new Map(accessible.map(({ id, name }) => [id, name])) };
  }

  async function listRoomAgentRuns(c: AgentContext, roomId: string): Promise<Response> {
    const viewer = await roomRunViewer(c);
    if (!viewer?.names.has(roomId)) return c.json({ error: "Room not found" }, 404);
    const service = viewer.durableWeb.agentRuns;
    return c.json({ items: service.roomRuns(roomId).map((run) =>
      toRoomAgentRun(viewer, service, run, service.conversationById(run.conversationId)!)) });
  }

  async function roomAgentRunDetail(c: AgentContext, roomId: string, runId: string): Promise<Response> {
    const viewer = await roomRunViewer(c);
    const found = viewer?.names.has(roomId) ? roomRunOf(viewer, roomId, runId) : undefined;
    const detail = viewer && found ? await roomRunDetail(viewer, found.run, found.conversation) : undefined;
    return detail ? c.json(detail) : c.json({ error: "Run not found" }, 404);
  }

  async function stopRoomAgentRun(c: AgentContext, roomId: string, runId: string): Promise<Response> {
    const viewer = await roomRunViewer(c);
    const found = viewer?.names.has(roomId) ? roomRunOf(viewer, roomId, runId) : undefined;
    if (!viewer || !found) return c.json({ error: "Run not found" }, 404);
    const status = await stopRoomRun(viewer, found.run, found.conversation);
    return status ? c.json({ status }) : c.json({ error: "Only the run starter or room owner can stop this run" }, 403);
  }

  /** Undefined: Natural conversations is off for the signed-in user. */
  async function agentConversationsViewer(c: AgentContext) {
    const durableWeb = c.env?.durableWeb;
    if (!durableWeb) return;
    const owner = await agentRunOwner(c);
    if (!await durableModeEnabledFor(owner === "local" ? undefined : owner)) return;
    return { service: durableWeb.agentRuns, owner };
  }

  // GET /api/agent-conversations - the conversations between agents of the signed-in user
  routes.get("/agent-conversations", async (c) => {
    const viewer = await agentConversationsViewer(c);
    if (!viewer) return c.json({ error: "Not found" }, 404);
    const query = conversationPageQuery(c, 30);
    if (!query) return c.json({ error: "Invalid before" }, 400);
    const { service, owner } = viewer;
    const roomViewer = await roomRunViewer(c);
    const { agents, running, items, ...page } = await service.conversationPage(owner, { ...query, rooms: [...roomViewer?.names.keys() ?? []] });
    const userName = await agentRunUserName(owner);
    const body: AgentConversationsResponse = {
      ...page,
      ...(userName ? { user: { name: userName } } : {}),
      agents: toAgentRefs(agents),
      running: running.map((entry) => toAgentConversation(service, entry, userName, roomViewer)),
      items: items.map((entry) => toAgentConversation(service, entry, userName, roomViewer)),
    };
    return c.json(body);
  });

  // GET /api/agent-conversations/runs - the same runs as one list
  routes.get("/agent-conversations/runs", async (c) => {
    const viewer = await agentConversationsViewer(c);
    if (!viewer) return c.json({ error: "Not found" }, 404);
    const query = conversationPageQuery(c, 50);
    if (!query) return c.json({ error: "Invalid before" }, 400);
    const { service, owner } = viewer;
    const roomViewer = await roomRunViewer(c);
    const { agents, items, ...page } = await service.runPage(owner, { ...query, rooms: [...roomViewer?.names.keys() ?? []] });
    const userName = await agentRunUserName(owner);
    const body: AgentConversationRunsResponse = {
      ...page,
      ...(userName ? { user: { name: userName } } : {}),
      agents: toAgentRefs(agents),
      items: items.map(({ run, conversation, visibleRunIds }) => conversation.roomId === undefined
        ? toVisibleAgentRun(service, run, conversation, visibleRunIds, userName)
        : toRoomAgentRun(roomViewer!, service, run, conversation)),
    };
    return c.json(body);
  });

  /**
   * The page of the room conversation of the URL. Access to the room now decides, not the member who started it.
   * The run of the first agent is not stored, so the room log gives its state and steps.
   */
  async function roomConversationPage(c: AgentContext) {
    const viewer = await agentConversationsViewer(c);
    const roomViewer = viewer && await roomRunViewer(c);
    if (!viewer || !roomViewer) return;
    const { service } = viewer;
    const { durableWeb, rooms, userId, names } = roomViewer;
    const view = () => service.roomConversationView(c.req.param("id")!, [...names.keys()]);
    const found = view();
    const mentions = durableWeb.roomMentions;
    if (!found || !mentions) return;
    const roomId = found.conversation.roomId!;
    const { threadId, originAgentId: agentId, requestId: anchor } = found.conversation;
    if (anchor === undefined) return;
    const { messages, items, live, complete } = await roomRunSteps(roomViewer, roomId, threadId, agentId, anchor);
    // Read after the steps, so that a run that started meanwhile is not missing.
    const entry = view();
    const state = mentions.firstRun(roomId, threadId, agentId, anchor);
    if (!entry || !state || !rooms.mayAccess(roomId, userId)) return;
    const { conversation, runs } = entry;
    const facts = toRoomConversation(roomViewer, service, entry);
    const { room, user, thread } = roomOrigin(roomViewer, conversation);
    const liveStatus = state.status === "working" || state.status === "waiting";
    const firstEndedAt = liveStatus ? undefined : items.at(-1)?.timestamp;
    const endedAt = liveStatus || entry.endedAt === undefined ? undefined : Math.max(entry.endedAt, firstEndedAt ?? 0);
    const reply = state.status === "done" ? messages.at(-1)?.text : undefined;
    const role = getAgent(agentId)?.role;
    const first: AgentConversationRow = {
      id: "first", conversationId: conversation.id, parentRunId: null,
      agentId, name: facts.origin.name,
      ...(role && { role }),
      ...(facts.origin.avatar && { avatar: facts.origin.avatar }),
      callerAgentId: "user", callerName: user.name, toolCallId: "",
      origin: { kind: "room", agentId, roomId, room, ...thread, request: conversation.request, title: conversation.title, user },
      task: conversation.request,
      status: state.status,
      ...(state.waitingFor.length && { waitingFor: state.waitingFor }),
      ...(state.error !== undefined && { error: state.error }),
      ...(state.stoppedByLabel !== undefined && { stoppedBy: state.stoppedByLabel }),
      waits: [],
      startedAt: conversation.startedAt,
      ...(firstEndedAt !== undefined && { endedAt: firstEndedAt }),
      hop: 0,
      ...replyPreview(reply),
    };
    const detail: AgentConversationDetail = {
      ...facts, endedAt,
      origin: { ...facts.origin, conversation: conversation.originConversation },
      user: { name: user.name },
      canStop: mentions.mayStop(roomId, threadId, anchor, userId),
      first,
      runs: runs.map((run) => ({ ...toRoomAgentRun(roomViewer, service, run, conversation), ...replyPreview(run.reply) })),
    };
    const firstDetail: AgentRunDetail & { canStop: boolean } = {
      ...first,
      ...(reply !== undefined && { reply }),
      steps: { items, live },
      hopLimit: detail.hopLimit,
      user: { name: user.name },
      path: [{ agentId, name: first.name, ...(first.avatar && { avatar: first.avatar }) }],
      children: runs.filter((run) => run.parentRunId === null && run.callerAgentId === agentId)
        .map((run) => ({ ...toRoomAgentRun(roomViewer, service, run, conversation), turnId: run.messageId })),
      // The first run stops with its conversation.
      canStop: false,
    };
    const stop = async () => mentions.stop(roomId, threadId, agentId, anchor, await agentRunUserName(userId) ?? "the user");
    /** Undefined: the viewer lost the room while the steps loaded. */
    const timeline = async () => {
      const value = await service.roomTimeline({
        view: entry, endedAt,
        first: { items, live, complete, status: state.status, stoppedByLabel: state.stoppedByLabel },
        stepsOf: async (run) => roomRunSteps(roomViewer, roomId, threadId, run.askedAgentId, run.messageId!),
      });
      return rooms.mayAccess(roomId, userId) ? value : undefined;
    };
    return { roomViewer, detail, firstDetail, stop, timeline, viewerStarted: conversation.actingUser === userId };
  }

  /** The page of the conversation of the URL. Each reason for "not available" gives the same answer. */
  async function agentConversationPage(c: AgentContext) {
    const viewer = await agentConversationsViewer(c);
    const view = viewer && await viewer.service.conversationView(viewer.owner, c.req.param("id")!);
    if (!viewer || !view) return;
    const { service, owner } = viewer;
    const userName = await agentRunUserName(owner);
    const facts = toAgentConversation(service, view, userName);
    const { conversation, endedAt } = view;
    const role = conversation.originGateway ? undefined : getAgent(conversation.originAgentId)?.role;
    const waitingFor = view.first.waitingFor.map((run) => ({ runId: run.id, agentId: askedAgentWireId(run), name: askedAgentName(run) }));
    const first: AgentConversationRow = {
      id: "first", conversationId: conversation.id, parentRunId: null,
      agentId: facts.origin.agentId, name: facts.origin.name,
      ...(role ? { role } : {}),
      ...(facts.origin.avatar ? { avatar: facts.origin.avatar } : {}),
      callerAgentId: "user", callerName: userName ?? "You", toolCallId: "",
      origin: { kind: "chat", agentId: facts.origin.agentId, conversation: conversation.originConversation,
        request: conversation.request, title: conversation.title, source: facts.origin.source },
      task: conversation.request,
      status: view.first.status,
      ...(waitingFor.length ? { waitingFor } : {}),
      waits: [],
      startedAt: conversation.startedAt,
      ...(view.first.endedAt === undefined ? {} : { endedAt: view.first.endedAt }),
      hop: 0,
      ...(conversation.originGateway ? { gateway: conversation.originGateway } : {}),
      ...(service.firstNeedsOk(conversation.id) ? { needsOk: true as const } : {}),
      ...replyPreview(view.first.reply),
    };
    const detail: AgentConversationDetail = {
      ...facts,
      ...(endedAt === undefined ? {} : { endedAt }),
      origin: {
        ...facts.origin, conversation: conversation.originConversation,
        ...(conversation.surface && !conversation.originGateway ? { surface: conversation.surface } : {}),
        ...(conversation.originGateway ? { gateway: conversation.originGateway } : {}),
      },
      ...(userName ? { user: { name: userName } } : {}),
      first,
      runs: view.runs.map((run) => ({
        ...toTreeAgentRun(service, run, view.runs, conversation, facts.origin, userName), ...replyPreview(run.reply),
      })),
    };
    return { ...viewer, view, detail, userName };
  }

  // GET /api/agent-conversations/:id - one conversation for its own page
  routes.get("/agent-conversations/:id", async (c) => {
    const room = await roomConversationPage(c);
    if (room) {
      if (c.req.query("view") !== "timeline") return c.json(room.detail);
      const timeline = await room.timeline();
      if (!timeline) return c.json({ error: "Not found" }, 404);
      const { detail, viewerStarted } = room;
      // Only the timeline names the lane of the viewer "You".
      const origin = viewerStarted ? { ...detail.origin, user: { ...detail.origin.user!, viewer: true as const } } : detail.origin;
      // A stopped first agent waited past its last message: its lane ends with its last bar. Without a known stop it has no end.
      const last = timeline.bars.first?.at(-1);
      const end = last?.kind === "unknown" ? undefined : last?.endedAt;
      const first = detail.first.status !== "stopped" ? detail.first
        : last?.kind === "unknown" ? { ...detail.first, endedAt: undefined }
        : end !== undefined && end > (detail.first.endedAt ?? end) ? { ...detail.first, endedAt: end } : detail.first;
      return c.json({ ...detail, origin, first, timeline });
    }
    const page = await agentConversationPage(c);
    if (!page) return c.json({ error: "Not found" }, 404);
    if (c.req.query("view") !== "timeline") return c.json(page.detail);
    return c.json({ ...page.detail, timeline: await page.service.timeline(page.owner, page.view) });
  });

  // GET /api/agent-conversations/:id/first - the part of the first agent, as a run detail
  routes.get("/agent-conversations/:id/first", async (c) => {
    const roomPage = await roomConversationPage(c);
    // The page shows the tool details only with the Full view, as for a run.
    const fullView = await deps.isSuperadmin(c) ? {} : { fullView: false as const };
    if (roomPage) return c.json({ ...roomPage.firstDetail, ...fullView });
    const page = await agentConversationPage(c);
    if (!page) return c.json({ error: "Not found" }, 404);
    const { view, detail } = page;
    const { first } = detail;
    const body: AgentRunDetail = {
      ...first,
      ...(view.first.reply === undefined ? {} : { reply: view.first.reply }),
      steps: { items: view.first.steps, live: null },
      ...(detail.user ? { user: detail.user } : {}),
      path: [{ agentId: first.agentId, name: first.name, ...(first.avatar ? { avatar: first.avatar } : {}) }],
      children: detail.runs.filter((run) => run.parentRunId === null && run.callerAgentId === first.agentId),
      ...fullView,
    };
    return c.json(body);
  });

  // POST /api/agent-conversations/:id/stop - stop all of one conversation
  routes.post("/agent-conversations/:id/stop", async (c) => {
    const roomPage = await roomConversationPage(c);
    if (roomPage) {
      const { detail, stop } = roomPage;
      if (!detail.canStop) return c.json({ error: "Only the run starter or room owner can stop this conversation" }, 403);
      const live = detail.endedAt === undefined;
      if (live) await stop();
      const body: StopAgentConversationResponse = { status: live ? "stopped" : "already_finished" };
      return c.json(body);
    }
    const page = await agentConversationPage(c);
    if (!page) return c.json({ error: "Not found" }, 404);
    const { service, view, detail, userName } = page;
    if (view.conversation.originGateway) return c.json({ error: `Stop this conversation on ${view.conversation.originGateway}` }, 409);
    const live = detail.endedAt === undefined;
    if (live) await service.stopConversation(view.conversation.id, userName ? `user:${userName}` : "user");
    const body: StopAgentConversationResponse = { status: live ? "stopped" : "already_finished" };
    return c.json(body);
  });

  /** Agent runs exist only for a viewer in Durable mode. */
  async function agentRunsRequest(c: AgentContext) {
    const durableWeb = c.env?.durableWeb;
    const agent = getAgent(c.req.param("id")!);
    if (!durableWeb || !agent) return;
    const owner = await agentRunOwner(c);
    if (!await durableModeEnabledFor(owner === "local" ? undefined : owner)) return;
    return { durableWeb, agent, owner };
  }

  // GET /api/agents/:id/agent-runs - list the agent runs that the viewer can see
  routes.get("/agents/:id/agent-runs", async (c) => {
    const request = await agentRunsRequest(c);
    if (!request) return c.json({ error: "Agent not found" }, 404);
    const { durableWeb, agent, owner } = request;
    const service = durableWeb.agentRuns;
    const limit = Number.parseInt(c.req.query("limit") ?? "", 10);
    const viewer = await roomRunViewer(c);
    const runs = await service.listVisible(owner, agent.id, {
      rooms: [...viewer?.names.keys() ?? []],
      conversation: c.req.query("conversation"),
      limit: Number.isNaN(limit) ? 50 : Math.min(200, Math.max(1, limit)),
      before: c.req.query("before"),
    });
    const conversation = c.req.query("conversation");
    const working = conversation === undefined ? undefined : (await service.working(owner, agent.id, conversation)).map((run) => {
      const avatar = run.askedPeer ? run.askedAvatar : resolveAvatarForApi(getAgent(run.askedAgentId));
      return { agentId: askedAgentWireId(run), name: askedAgentName(run), ...(avatar ? { avatar } : {}) };
    });
    const userName = await agentRunUserName(owner);
    const conversations = await service.conversationsOf(owner, runs);
    const visibleRunIds = new Map(await Promise.all([...conversations.keys()]
      .map(async (id) => [id, await service.visibleRunIds(owner, id)] as const)));
    return c.json({
      items: runs.map((run) => {
        const conversation = conversations.get(run.conversationId)!;
        return conversation.roomId === undefined
          ? toVisibleAgentRun(service, run, conversation, visibleRunIds.get(run.conversationId)!, userName)
          : toRoomAgentRun(viewer!, service, run, conversation);
      }),
      ...(working ? { working, conversations: await service.conversationFacts(owner, runs) } : {}),
    });
  });

  /** The run of the URL, when the viewer can see it and the agent of the URL asks or is asked. */
  async function agentRunRequest(c: AgentContext) {
    const request = await agentRunsRequest(c);
    if (!request) return { error: "Agent not found" };
    const { durableWeb, agent, owner } = request;
    const viewer = await roomRunViewer(c);
    const detail = await durableWeb.agentRuns.detailVisible(owner, c.req.param("runId")!, [...viewer?.names.keys() ?? []]);
    if (!detail || (askedAgentWireId(detail.run) !== agent.id && callerAgentWireId(detail.run) !== agent.id)) {
      return { error: "Run not found" };
    }
    return { ...request, ...detail, viewer };
  }

  // GET /api/agents/:id/askable-agents - the agents that this agent can ask, and the text of its agents block
  routes.get("/agents/:id/askable-agents", async (c) => {
    const request = await agentRunsRequest(c);
    if (!request) return c.json({ error: "Agent not found" }, 404);
    const { durableWeb, agent, owner } = request;
    const askable = await durableWeb.agentRuns.askableAll(owner, agent.id);
    const working = durableWeb.agentRuns.workingAgentIds(owner);
    const agents = askable.map(({ needsApproval: _needsApproval, ...entry }) => {
      const avatar = entry.gateway ? entry.avatar : resolveAvatarForApi(getAgent(entry.id));
      return { ...entry, ...(avatar ? { avatar } : {}), ...(working.has(entry.id) ? { working: true } : {}) };
    });
    const hopLimit = configuredHopLimit();
    // The panel belongs to no conversation, so the text names no pair.
    const instructions = askable.length ? askAgentsBlock(askable, { limit: hopLimit, pairs: [] }) : "";
    return c.json({ agents, instructions, hopLimit });
  });

  // GET /api/agents/:id/agent-runs/:runId - one agent run with its steps
  routes.get("/agents/:id/agent-runs/:runId", async (c) => {
    const request = await agentRunRequest(c);
    if ("error" in request) return c.json({ error: request.error }, 404);
    const { run, conversation, viewer } = request;
    if (conversation.roomId !== undefined) {
      const detail = await roomRunDetail(viewer!, run, conversation);
      return detail ? c.json(detail) : c.json({ error: "Run not found" }, 404);
    }
    // The conversation page asks for the visible tree.
    return c.json(await agentRunDetailBody(request, c.req.query("tree") === "visible", await deps.isSuperadmin(c)));
  });

  /**
   * A visible run of the conversation of the URL. A run on a linked gateway has no local agent for an agent route
   * when its caller is hidden: a route of the asked agent would go to that gateway.
   */
  async function agentConversationRunRequest(c: AgentContext) {
    const viewer = await agentConversationsViewer(c);
    const detail = viewer && await viewer.service.detailVisible(viewer.owner, c.req.param("runId")!);
    if (!viewer || !detail || detail.conversation.id !== c.req.param("id")) return;
    return { ...viewer, ...detail, durableWeb: c.env.durableWeb! };
  }

  /** A run of the room conversation of the URL, while that conversation has its page. */
  async function roomConversationRun(c: AgentContext) {
    const viewer = await agentConversationsViewer(c);
    const roomViewer = viewer && await roomRunViewer(c);
    const id = c.req.param("id")!;
    const roomId = viewer?.service.conversationById(id)?.roomId;
    if (!roomViewer || roomId === undefined || !roomViewer.names.has(roomId)) return;
    const found = roomRunOf(roomViewer, roomId, c.req.param("runId")!);
    if (!found || found.conversation.id !== id) return;
    const { threadId, originAgentId, requestId } = found.conversation;
    const { durableWeb, rooms, userId } = roomViewer;
    if (requestId === undefined || !durableWeb.roomMentions?.firstRun(roomId, threadId, originAgentId, requestId)
      || !rooms.mayAccess(roomId, userId)) return;
    return { viewer: roomViewer, ...found };
  }

  routes.get("/agent-conversations/:id/runs/:runId", async (c) => {
    const room = await roomConversationRun(c);
    if (room) {
      const detail = await roomRunDetail(room.viewer, room.run, room.conversation);
      const fullView = await deps.isSuperadmin(c) ? {} : { fullView: false as const };
      return detail ? c.json({ ...detail, ...fullView }) : c.json({ error: "Not found" }, 404);
    }
    const request = await agentConversationRunRequest(c);
    return request ? c.json(await agentRunDetailBody(request, true, await deps.isSuperadmin(c))) : c.json({ error: "Not found" }, 404);
  });

  routes.post("/agent-conversations/:id/runs/:runId/stop", async (c) => {
    const room = await roomConversationRun(c);
    if (room) {
      const status = await stopRoomRun(room.viewer, room.run, room.conversation);
      return status ? c.json({ status }) : c.json({ error: "Only the run starter or room owner can stop this run" }, 403);
    }
    const request = await agentConversationRunRequest(c);
    if (!request) return c.json({ error: "Not found" }, 404);
    const { service, run, owner } = request;
    const live = run.status === "working" || run.status === "waiting";
    const userName = await agentRunUserName(owner);
    await service.stopRunTree(run.id, userName ? `user:${userName}` : "user");
    return c.json({ status: live ? "stopped" : "already_finished" });
  });

  // POST /api/agents/:id/agent-runs/:runId/stop - stop a run and all runs below it
  routes.post("/agents/:id/agent-runs/:runId/stop", async (c) => {
    const request = await agentRunRequest(c);
    if ("error" in request) return c.json({ error: request.error }, 404);
    const { durableWeb, owner, run, conversation, viewer } = request;
    if (conversation.roomId !== undefined) {
      const status = await stopRoomRun(viewer!, run, conversation);
      return status ? c.json({ status }) : c.json({ error: "Only the run starter or room owner can stop this run" }, 403);
    }
    const live = run.status === "working" || run.status === "waiting";
    // A finished run can still have live runs below it.
    const userName = await agentRunUserName(owner);
    await durableWeb.agentRuns.stopRunTree(run.id, userName ? `user:${userName}` : "user");
    return c.json({ status: live ? "stopped" : "already_finished" });
  });

  return { routes, roomAgentRuns: { list: listRoomAgentRuns, detail: roomAgentRunDetail, stop: stopRoomAgentRun } };
}
