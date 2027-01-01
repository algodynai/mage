import { Hono, type Context } from "hono";
import { z } from "zod";
import { getAgent } from "../config/index.js";
import { addGatewaySuffix, isSupportedRemoteAgentId } from "../relay/agent-id.js";
import { fetchRemote, fetchRemoteJson } from "../relay/remote.js";
import { getLinkedGateways, resolveRemoteAgent } from "../relay/state.js";
import { mayUseLinks } from "../relay/link-trust.js";
import type { RemoteGateway } from "../relay/store.js";
import type { DurableWeb } from "../durable/web.js";
import { agentFocusSchema, agentFocusState } from "./agent-focus-store.js";
import { agentReadSchema, agentReadState, agentSeenAt, listSeenAt } from "./agent-read-store.js";
import { writeLinkedSetting } from "./linked-sync.js";
import { openLoopsInput } from "./open-loops-routes.js";
import { openLoopWaits } from "./open-loops.js";
import { openRoomThreads } from "./room-activity.js";
import { unreadReply } from "./unread.js";
import { durableAgentEligible, durableModeEnabledFor, durableModeFor } from "./resolve.js";

const agentFocusPath = "/me/agent-focus";
const linkedFocusPath = "/api" + agentFocusPath;
const timestamp = z.number().int().min(0).max(8_640_000_000_000_000);

const conversationRepliesSchema = z.object({ main: timestamp, threads: z.record(z.string(), timestamp) });
type ConversationReplies = z.infer<typeof conversationRepliesSchema>;
const linkedFocusSchema = z.object({ thread: z.string().min(1).nullable(), replies: conversationRepliesSchema });

function openSavedThread(replies: ConversationReplies, savedThread: string | null) {
  return savedThread !== null && Object.hasOwn(replies.threads, savedThread) ? savedThread : null;
}

function selectFocus(replies: ConversationReplies, seenAt: number, savedThread: string | null) {
  let newestAt = Math.max(seenAt, replies.main);
  let newestThread: string | null = null;
  for (const [thread, at] of Object.entries(replies.threads)) {
    if (at > newestAt) {
      newestAt = at;
      newestThread = thread;
    }
  }
  return newestAt > seenAt ? newestThread : openSavedThread(replies, savedThread);
}

async function readLinkedFocus(gateway: RemoteGateway, agentId: string) {
  try {
    const query = new URLSearchParams({ agentId, local: "1" });
    const response = await fetchRemote(gateway, linkedFocusPath + "?" + query, { signal: AbortSignal.timeout(1_500) });
    if (!response.ok) {
      await response.body?.cancel();
      return;
    }
    return linkedFocusSchema.safeParse(await response.json()).data;
  } catch {
    return undefined;
  }
}

const activitySchema = z.object({
  running: z.boolean(),
  lastResponseAt: timestamp,
  lastResponseThread: z.string().nullable().optional(),
  replies: z.object({ main: timestamp, threads: z.record(z.string(), timestamp) }).optional(),
  replyStarts: z.object({ main: timestamp, threads: z.record(z.string(), timestamp) }).optional(),
  excerpt: z.string(),
  workingThread: z.string().optional(),
  working: z.object({ main: z.boolean(), threads: z.array(z.string()) }).optional(),
  threadReply: z.object({ thread: z.string(), text: z.string(), at: timestamp }).optional(),
  lastMessageAt: timestamp.optional(),
  mainMessageAt: timestamp.optional().catch(undefined),
  ownExcerpt: z.literal(true).optional(),
  mainUnread: z.boolean().optional().catch(undefined),
  // Older gateways omit it. The browser then asks for the focus of that agent when it opens it.
  focus: linkedFocusSchema.optional().catch(undefined),
});

/** A thread of the list of a linked gateway: private with `agentId`, or of a room with `roomId`. */
const linkedThreadSchema = z.object({
  id: z.string().min(1), agentId: z.string().optional(), roomId: z.string().min(1).optional(),
  title: z.string(), lastActivityAt: timestamp, unread: z.boolean(), working: z.boolean(),
  excerpt: z.string().min(1).max(120).optional().catch(undefined),
  ownExcerpt: z.literal(true).optional().catch(undefined),
}).refine(({ agentId, roomId }) => (agentId === undefined) !== (roomId === undefined));

/** The thread with the names that this gateway knows. Nothing for a bad item, so the others stay. */
export function linkedThread(item: unknown, gateway: string): (z.infer<typeof linkedThreadSchema> & { gateway: string })[] {
  const thread = linkedThreadSchema.safeParse(item).data;
  if (!thread) return [];
  const { agentId, roomId } = thread;
  if (roomId !== undefined) {
    return isSupportedRemoteAgentId(roomId) ? [{ ...thread, gateway, roomId: addGatewaySuffix(roomId, gateway) }] : [];
  }
  if (!isSupportedRemoteAgentId(agentId!)) return [];
  const qualified = addGatewaySuffix(agentId!, gateway);
  return getAgent(qualified) ? [] : [{ ...thread, gateway, agentId: qualified }];
}

/**
 * A linked gateway lists a reply as new until it knows that I read it, so the read mark of a conversation goes there
 * too. A failure is no error: the mark is saved here.
 */
async function sendLinkedReadMark(mark: z.infer<typeof agentReadSchema>) {
  const gateways = getLinkedGateways();
  const remote = resolveRemoteAgent(mark.agentId, gateways);
  const gateway = gateways.find(({ name }) => name === remote.gateway);
  if (!gateway) return;
  try {
    // `local=1` stops the linked gateway from sending the mark on to a link of its own.
    await writeLinkedSetting(gateway, "/api/me/agent-read?local=1", { ...mark, agentId: remote.agentId }, AbortSignal.timeout(3_000));
  } catch {
    // The linked gateway is offline or refuses the mark.
  }
}

async function remoteActivity() {
  const linked = await Promise.all(getLinkedGateways().map(async (gateway) => ({
    name: gateway.name,
    body: await fetchRemoteJson<{ agents?: Record<string, unknown>; waiting?: unknown; threads?: unknown }>(gateway,
      "/api/me/agent-activity?local=1"),
  })));
  const entries: [string, z.infer<typeof activitySchema>][] = [];
  for (const { name, body } of linked) {
    for (const [id, entry] of Object.entries(body?.agents ?? {})) {
      if (!isSupportedRemoteAgentId(id)) continue;
      const qualified = addGatewaySuffix(id, name);
      if (getAgent(qualified)) continue;
      const parsed = activitySchema.safeParse(entry);
      // A gateway with no list of threads has no unread state of Main either.
      if (parsed.success) entries.push([qualified, Array.isArray(body?.threads) ? parsed.data : { ...parsed.data, mainUnread: undefined }]);
    }
  }
  // An older gateway sends no `waiting`.
  const threads = linked.flatMap(({ name, body }) =>
    Array.isArray(body?.threads) ? body.threads.flatMap((item) => linkedThread(item, name)) : []);
  // Each linked gateway that answered, and whether it sent its list of threads.
  const threadGateways = Object.fromEntries(linked.flatMap(({ name, body }) => body ? [[name, Array.isArray(body.threads)]] : []));
  return { entries, threads, threadGateways, waiting: linked.some(({ body }) => body?.waiting === true) };
}

export function createAgentActivityRoutes(deps: {
  dataDir: string;
  getUserId(c: Context): Promise<string | undefined>;
  isMultiUser(): boolean;
  getVisibleAgentIds(c: Context): Promise<string[]>;
}): Hono {
  const routes = new Hono();
  async function lastFocus(c: Context, userId: string | undefined) {
    const none = { agentId: null, thread: null };
    if (!await durableModeEnabledFor(userId)) return none;
    const saved = Object.entries(await agentFocusState(deps.dataDir, userId))
      .flatMap(([id, tab]) => tab.at === undefined ? [] : [{ id, thread: tab.thread, at: tab.at }])
      .sort((a, b) => b.at - a.at);
    const web = (c.env as { durableWeb: DurableWeb }).durableWeb;
    const trusted = mayUseLinks(c);
    let visible: string[] | undefined;
    for (const { id, thread } of saved) {
      const agent = getAgent(id);
      if (agent) {
        visible ??= await deps.getVisibleAgentIds(c);
        if (!visible.includes(id) || !await durableModeFor(userId, agent)) continue;
        const replies = await web.conversationReplies(agent, userId ?? "local");
        if (replies) return { agentId: id, thread: openSavedThread(replies, thread) };
        continue;
      }
      if (!trusted) continue;
      const gateways = getLinkedGateways();
      const remote = resolveRemoteAgent(id, gateways);
      const gateway = gateways.find(({ name }) => name === remote.gateway);
      if (!gateway) continue;
      const linked = await readLinkedFocus(gateway, remote.agentId);
      if (linked) return { agentId: id, thread: openSavedThread(linked.replies, linked.thread) };
    }
    return none;
  }
  routes.get("/me/agent-activity", async (c) => {
    const userId = await deps.getUserId(c);
    if (deps.isMultiUser() && (!userId || userId === "local")) return c.json({ error: "Unauthorized" }, 401);
    const forLink = c.req.query("local") === "1";
    if (!await durableModeEnabledFor(userId)) {
      // Over a link, an empty list would say that all threads are closed. No list says that there is none.
      return c.json({ agents: {}, waiting: false, ...(!forLink && { threads: [], threadGateways: {} }) });
    }
    const [read, saved] = await Promise.all([
      agentReadState(deps.dataDir, userId, undefined, { threads: true }), agentFocusState(deps.dataDir, userId),
    ]);
    const web = (c.env as { durableWeb: DurableWeb }).durableWeb;
    const agentsHere = (await deps.getVisibleAgentIds(c)).map(getAgent).filter(durableAgentEligible);
    // What the list of open threads needs of each local agent. A linked gateway applies its own marks.
    const local = new Map<string, Pick<NonNullable<Awaited<ReturnType<DurableWeb["activity"]>>>, "openThreads" | "mainReply">>();
    const trusted = mayUseLinks(c);
    const [entries, remote] = await Promise.all([
      Promise.all(agentsHere.map(async (agent) => {
        const found = await web.activity(agent, userId ?? "local");
        if (!found) return [agent.id, undefined] as const;
        const { openThreads, mainReply, ...activity } = found;
        local.set(agent.id, { openThreads, mainReply });
        const responses = activity.replyStarts;
        const thread = Object.hasOwn(saved, agent.id) ? saved[agent.id].thread : null;
        return [agent.id, { ...activity, focus: { thread: openSavedThread(responses, thread), replies: responses } }] as const;
      })),
      trusted && !forLink ? remoteActivity() : { entries: [], threads: [], threadGateways: {}, waiting: false },
    ]);
    const agents = Object.fromEntries([...entries, ...remote.entries].flatMap(([id, activity]) => {
      if (!activity) return [];
      const { focus, ...entry } = activity;
      const mainReply = local.get(id)?.mainReply;
      const seenAt = agentSeenAt(read, id);
      return [[id, {
        ...entry,
        unread: !entry.running && entry.lastResponseAt > seenAt,
        ...(mainReply && { mainUnread: unreadReply(mainReply, listSeenAt(read, id, null)) }),
        // The gateway that asks over a link applies its own read marks to `focus`.
        ...(focus && (forLink ? { focus } : { focusThread: selectFocus(focus.replies, seenAt, focus.thread) })),
      }]];
    }));
    const input = await openLoopsInput(c, deps, userId);
    const waiting = remote.waiting || await openLoopWaits(input);
    const threads = [
      ...[...local].flatMap(([agentId, { openThreads }]) => openThreads.map(({ id, title, lastActivityAt, lastMessage: { wholeExcerpt: _, ...lastMessage }, ...conversation }) => ({
        id, agentId, title, lastActivityAt, working: conversation.running,
        unread: unreadReply(conversation, listSeenAt(read, agentId, id)),
        ...lastMessage,
      }))),
      ...remote.threads,
      // Last: the access checks of the rooms then hold for the answer.
      ...await openRoomThreads(input.rooms, userId ?? "local", read.threadsBaselineAt!),
    ];
    return c.json({ agents, waiting, threads, ...(!forLink && { threadGateways: remote.threadGateways }) });
  });
  routes.put("/me/agent-read", async (c) => {
    const userId = await deps.getUserId(c);
    if (deps.isMultiUser() && (!userId || userId === "local")) return c.json({ error: "Unauthorized" }, 401);
    const body = agentReadSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "agentId and seenAt are required" }, 400);
    const web = (c.env as { durableWeb: DurableWeb }).durableWeb;
    await agentReadState(deps.dataDir, userId, body.data,
      { moved: () => web.activityChanged(body.data.agentId, userId ?? "local") });
    // A mark without a thread moves only the sidebar here.
    if (body.data.thread !== undefined && c.req.query("local") !== "1" && mayUseLinks(c)) await sendLinkedReadMark(body.data);
    return c.json({ ok: true });
  });
  routes.on(["GET", "PUT"], agentFocusPath, async (c) => {
    const userId = await deps.getUserId(c);
    if (deps.isMultiUser() && (!userId || userId === "local")) return c.json({ error: "Unauthorized" }, 401);

    const saving = c.req.method === "PUT";
    const focus = saving ? agentFocusSchema.safeParse(await c.req.json().catch(() => null)).data : undefined;
    const agentId = saving ? focus?.agentId : c.req.query("agentId");
    if (!agentId && !saving) return c.json(await lastFocus(c, userId));
    if (!agentId) return c.json({ error: saving ? "agentId and thread are required" : "agentId is required" }, 400);

    const agent = getAgent(agentId);
    const trusted = mayUseLinks(c);
    if (!agent) {
      const gateways = trusted ? getLinkedGateways() : [];
      const remote = resolveRemoteAgent(agentId, gateways);
      const gateway = gateways.find(({ name }) => name === remote.gateway);
      if (!gateway) return c.json({ error: "Agent not found" }, 404);
      if (!focus) {
        const linked = await readLinkedFocus(gateway, remote.agentId);
        if (!linked) return c.json({ thread: null });
        const read = await agentReadState(deps.dataDir, userId);
        return c.json({ thread: selectFocus(linked.replies, agentSeenAt(read, agentId), linked.thread) });
      }
      try {
        await writeLinkedSetting(gateway, linkedFocusPath, { ...focus, agentId: remote.agentId }, AbortSignal.timeout(3_000));
        await agentFocusState(deps.dataDir, userId, focus);
        return c.json({ ok: true });
      } catch {
        return c.json({ error: "Could not save linked agent focus" }, 502);
      }
    }
    if (!await durableModeFor(userId, agent) || !(await deps.getVisibleAgentIds(c)).includes(agentId)) {
      return c.json({ error: "Agent not found" }, 404);
    }
    if (focus) {
      await agentFocusState(deps.dataDir, userId, focus);
      return c.json({ ok: true });
    }

    const { durableWeb: web, multiUserBearerVerified } = c.env as {
      durableWeb: DurableWeb;
      multiUserBearerVerified?: boolean;
    };
    // A reverse proxy adds the device's address even to an authenticated relay call.
    const linkedBearer = multiUserBearerVerified === true && c.req.header("origin") === undefined &&
      c.req.header("sec-fetch-site") === undefined && !c.req.header("cookie");
    const shareReplies = c.req.query("local") === "1" && (trusted || linkedBearer);
    const read = shareReplies ? undefined : await agentReadState(deps.dataDir, userId);
    const replies = await web.conversationReplies(agent, userId ?? "local");
    if (!replies) return c.json({ error: "Agent not found" }, 404);
    const saved = await agentFocusState(deps.dataDir, userId);
    const thread = Object.hasOwn(saved, agentId) ? saved[agentId].thread : null;
    if (!read) return c.json({ thread: openSavedThread(replies, thread), replies });
    return c.json({ thread: selectFocus(replies, agentSeenAt(read, agentId), thread) });
  });
  return routes;
}
