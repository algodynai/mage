import { HopLimitSchema } from "@mage/shared";
import { splitGatewaySuffix, addGatewaySuffix, isSupportedRemoteAgentId } from "@mage/shared/agent-id-wire";
import { z } from "zod";
import { envLimit } from "../config/limits.js";
import { localUserName } from "../local-user/profile.js";
import { getAgent } from "../config/index.js";
import { linkedRoomPeerKey } from "../relay/device-link-client.js";
import type { RemoteGateway } from "../relay/store.js";
import { agentGatewayName, fitRoomText, fitsRoomFrame, type RoomPeer, type RoomPeerHub } from "../rooms/peer-hub.js";
import { resolveAvatarForApi } from "../server/agent-avatar.js";
import { askedAgentName, callerAgentName, type AgentRunPeer, type AgentRunRecord, type AgentRunsService, type LinkedAgent,
  type LinkedAgentLinks, type RemoteRun, type RemoteStart } from "./agent-runs.js";
import { MAX_APPROVAL_COMMAND_CHARS } from "../relay/device-approvals.js";
import { LinkedAskGate, type AskDenial, type LinkedAskGateOptions } from "./linked-ask-gate.js";

const LIST_TIMEOUT_MS = 2_000;
const TICK_MS = 250;
const POLL_MS = 30_000;
/** A longer gap between two ticks means that the computer slept. */
const SLEEP_GAP_MS = 5_000;
/** Time for the links to connect again after a sleep. */
const WAKE_GRACE_MS = 30_000;

/** How long a run waits for its offline gateway before it fails. */
function offlineLimitMs(): number {
  return envLimit("MAGE_LINKED_RUN_OFFLINE_MS", 60 * 60_000);
}

const id = z.string().min(1).max(512);
const agentId = z.string().max(512).refine(isSupportedRemoteAgentId);
const name = z.string().max(512);
/** A status carries the local IDs of the other gateway. The relay path rules do not apply to them. */
const runAgentId = z.string().min(1).max(512);
const status = z.enum(["working", "waiting", "done", "failed", "stopped"]);
const wait = z.object({ startedAt: z.number(), endedAt: z.number().optional(), runIds: z.array(id) });
const remoteRun = z.object({
  id, parentRunId: id.nullable(), resumes: id.optional(), callerAgentId: runAgentId, callerName: name,
  askedAgentId: runAgentId, askedName: name, askedRole: z.string().optional(), askedAvatar: z.string().optional(), toolCallId: z.string(), task: z.string(),
  status, startedAt: z.number(), endedAt: z.number().optional(), hop: z.number().int(), error: z.string().optional(),
  stoppedBy: name.optional(), reply: z.string().optional(), owed: z.array(id), waits: z.array(wait),
});
const listedAgent = z.object({ id: agentId, name, role: z.string().optional(), avatar: z.string().optional() });
const listResult = z.array(z.unknown());
const denial = z.enum(["refused", "timeout", "cancelled", "no_chat", "too_long", "busy", "error"]);
const startResult = z.union([z.object({ ok: z.literal(true) }), z.object({ refused: z.literal(true) }), z.object({ error: z.string() }),
  z.object({ pending: z.literal(true) }), z.object({ denied: denial })]);
const statusResult = z.object({
  runs: z.array(remoteRun).optional(), pending: z.literal(true).optional(), denied: denial.optional(), error: z.string().max(4_000).optional(),
});
const frames = z.discriminatedUnion("op", [
  z.object({ op: z.literal("ask_list") }),
  z.object({
    op: z.literal("ask_start"), runId: z.string().uuid(), conversationId: z.string().uuid(), agent: agentId, message: z.string(),
    callerId: agentId, callerName: name, resumes: z.string().uuid().optional(), hop: z.number().int(), hopLimit: HopLimitSchema,
    parentRunId: z.string().uuid().optional(), viaRunId: z.string().uuid().optional(),
  }),
  z.object({ op: z.literal("ask_chat"), conversationId: z.string().uuid(), turnToken: z.string().min(1).max(200) }),
  z.object({ op: z.literal("ask_stop"), runId: id, stoppedBy: name }),
  z.object({ op: z.literal("ask_status"), runId: id, hopLimit: HopLimitSchema.optional() }),
  z.object({ op: z.literal("ask_changed"), runId: id }),
]);

/** A link that this gateway opened has a `name#generation` key. An accepted link has the account ID. */
const dialled = (peer: string) => peer.includes("#");

const gatewayName = (peer: RoomPeer) => dialled(peer.key) ? peer.name : agentGatewayName(peer.name);
const runPeer = (peer: RoomPeer): AgentRunPeer => ({ key: peer.key, userId: peer.userId, name: gatewayName(peer) });

/** The browser of an accepting gateway can't load a stored image of the computer that opened the link. */
const portable = (avatar: string | undefined, dialledPeer: boolean) => dialledPeer || !avatar?.startsWith("/api/") ? avatar : undefined;

/** The relay serves a stored avatar under the ID with the gateway name. */
function relayedAvatar(avatar: string, rawId: string, gateway: string) {
  return avatar.replace(`/api/agents/${encodeURIComponent(rawId)}/`, `/api/agents/${encodeURIComponent(addGatewaySuffix(rawId, gateway))}/`);
}

/**
 * Keeps a run and its replies inside one frame. The asking gateway has the task of the top run, so it is not
 * sent back. Lower replies go first, then lower tasks, then the end of the top reply.
 */
function fitStatus(runs: RemoteRun[]): { runs: RemoteRun[] } {
  const fits = (value: RemoteRun[]) => fitsRoomFrame({ kind: "result", value: { runs: value } });
  const fitted = runs.map((run, index): RemoteRun => ({
    ...run, task: index ? run.task : "", error: run.error?.slice(0, 4_000), askedRole: run.askedRole?.slice(0, 512),
    askedAvatar: run.askedAvatar && run.askedAvatar.length <= 4_096 ? run.askedAvatar : undefined,
  }));
  for (let index = fitted.length - 1; index > 0 && !fits(fitted); index--) fitted[index] = { ...fitted[index]!, reply: undefined };
  for (let index = fitted.length - 1; index > 0 && !fits(fitted); index--) fitted[index] = { ...fitted[index]!, task: fitted[index]!.task.slice(0, 1_000) };
  const [top, ...below] = fitted;
  if (top?.reply !== undefined && !fits(fitted)) {
    fitted[0] = { ...top, reply: fitRoomText(top.reply, (reply) => fits([{ ...top, reply }, ...below])) };
  }
  return { runs: fitted };
}

/**
 * Asks agents across a device link, in both directions. A gateway that accepted the link runs its agents for the linked
 * account at once. The computer that opened the link asks its user first, through `LinkedAskGate`.
 */
export class LinkedAgentRuns implements LinkedAgentLinks {
  /** The last list of each live connection. */
  private readonly lists = new WeakMap<RoomPeer, LinkedAgent[]>();
  private readonly offline = new Map<string, number>();
  private readonly startedAt = Date.now();
  /** Offline time of each run that this gateway was awake to see. */
  private readonly waited = new Map<string, number>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly unsubscribes: (() => void)[];
  private readonly timer: NodeJS.Timeout;
  private lastTick = Date.now();
  private lastPoll = Date.now();
  private awakeAt = 0;
  private closed = false;
  /** The gateway name that each account used last, so a call to an offline computer says so. */
  private readonly computers = new Map<string, string>();
  private readonly gate: LinkedAskGate;
  /** The hop limit that the other gateway last got for each run. */
  private readonly sentLimits = new Map<string, number>();

  constructor(private readonly hub: RoomPeerHub, private readonly service: AgentRunsService, private readonly gateways: () => RemoteGateway[],
    private readonly linkStates: () => { name: string; connected: boolean }[] = () => [],
    gate: Pick<LinkedAskGateOptions, "approvals" | "settings"> = {}) {
    service.links = this;
    this.gate = new LinkedAskGate({ ...gate, service, gateways, connected: (key) => this.connected(key),
      inOrder: (peer, runId, operation) => this.inRun(`${peer}:${runId}`, operation),
      changed: (peer, runId) => this.changed(peer, runId) });
    this.unsubscribes = [
      hub.onConnect((peer) => this.onConnection(peer, true)),
      hub.onDisconnect((peer) => this.onConnection(peer, false)),
      hub.onAskFrame((peer, frame) => this.onFrame(peer, frames.parse(frame))),
    ];
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.gate.close();
    for (const unsubscribe of this.unsubscribes) unsubscribe();
  }

  private peer(key: string) {
    return this.hub.peers().find((peer) => peer.key === key && peer.agentRuns);
  }

  connected(key: string) {
    return !!this.peer(key);
  }

  offlineSince(key: string) {
    return this.connected(key) ? undefined : this.offline.get(key) ?? this.startedAt;
  }

  gatewayOf(owner: string, wireId: string) {
    const peers = this.hub.peers().filter((peer) => !dialled(peer.key) && peer.userId === owner && peer.agentRuns);
    const computer = this.computers.get(owner);
    // Only the local user of a desktop has links that it opened.
    const gateways = owner === "local" ? this.gateways() : [];
    const names = [...gateways.map((entry) => entry.name), ...peers.map(gatewayName), ...(computer ? [computer] : [])];
    const { gateway } = splitGatewaySuffix(wireId, names);
    const linked = gateways.find((entry) => entry.name === gateway);
    if (!linked) {
      if (!gateway) return;
      return { gateway, connected: peers.some((peer) => gatewayName(peer) === gateway) };
    }
    const key = linkedRoomPeerKey(linked);
    // An older gateway has a device link and no room peer. It is connected, and it has no agents to ask.
    const connected = this.linkStates().some((link) => link.name === linked.name && link.connected) ||
      this.hub.peers().some((peer) => peer.key === key);
    return { gateway: linked.name, connected };
  }

  async list(owner: string): Promise<LinkedAgent[]> {
    const peers = this.hub.peers().filter((peer) => peer.userId === owner && peer.agentRuns);
    const lists = await Promise.all(peers.map(async (peer) => {
      const gateway = gatewayName(peer);
      try {
        // One agent that can't be asked must not hide the others.
        const agents = listResult.parse(await this.hub.request(peer.key, { op: "ask_list" }, LIST_TIMEOUT_MS))
          .flatMap((entry) => listedAgent.safeParse(entry).data ?? []);
        const list = agents.map(({ id: rawId, avatar: listed, ...agent }): LinkedAgent => {
          const avatar = portable(listed, dialled(peer.key));
          return {
            ...agent, id: addGatewaySuffix(rawId, gateway), rawId, peer: peer.key, gateway,
            ...(avatar && { avatar: relayedAvatar(avatar, rawId, gateway) }),
            ...(!dialled(peer.key) && { needsApproval: true as const }),
          };
        });
        this.lists.set(peer, list);
        return list;
      } catch (error) {
        console.warn("[agent-runs] Could not list the agents of a linked gateway", gateway, error);
        return this.lists.get(peer) ?? [];
      }
    }));
    return lists.flat();
  }

  chat(owner: string, conversationId: string, turnToken: string) {
    for (const peer of this.hub.peers()) {
      if (!dialled(peer.key) && peer.userId === owner && peer.agentRuns) {
        this.hub.send(peer.key, { op: "ask_chat", conversationId, turnToken });
      }
    }
  }

  needsOk(runId: string) {
    return this.gate.needsOk(runId);
  }

  ended(runId: string) {
    this.gate.ended(runId);
  }

  private async userName(userId: string) {
    const { accountName } = await import("./host.js");
    return await accountName(userId) || undefined;
  }

  /** The error of a request that ended without a run, for the asking agent. */
  private async denialText(run: AgentRunRecord, denied: AskDenial, error?: string) {
    const conversation = this.service.conversationById(run.conversationId)!;
    const user = await this.userName(conversation.actingUser) ?? "The user";
    const asked = askedAgentName(run);
    const limit = MAX_APPROVAL_COMMAND_CHARS.toLocaleString("en-US");
    switch (denied) {
      case "refused": return `${user} refused this request. ${asked} did not get it. Go on without ${asked}.`;
      case "timeout": return `${user} didn't answer within 1 hour. ${asked} did not get the request. Go on without ${asked}.`;
      case "no_chat": return `Nobody is there to approve a request to an agent on ${run.askedGateway}. ` +
        `The user can allow it for ${callerAgentName(run)}'s scheduled jobs in “Access to this Mac”.`;
      case "too_long": return `The message has ${run.task.length.toLocaleString("en-US")} characters. The user can approve at most ${limit}. Send a shorter message.`;
      case "busy": return `Too many requests wait for ${user} on ${run.askedGateway}. ${asked} did not get the request.`;
      case "cancelled": return `The request was cancelled on ${run.askedGateway}. ${asked} did not get it.`;
      case "error": return error ?? `${run.askedGateway} could not start ${asked}.`;
    }
  }

  fits(start: RemoteStart) {
    return fitsRoomFrame({ kind: "frame", frame: { op: "ask_start", ...start } });
  }

  /** The operations on one run go in order, so a stop follows the answer to its start. */
  private inRun<T>(runId: string, operation: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(runId) ?? Promise.resolve()).then(operation);
    const tail: Promise<void> = result.then(() => {}, () => {}).then(() => {
      if (this.queues.get(runId) === tail) this.queues.delete(runId);
    });
    this.queues.set(runId, tail);
    return result;
  }

  start(peer: string, start: RemoteStart) {
    this.sentLimits.set(start.runId, start.hopLimit);
    return this.inRun(start.runId, async () => {
      try {
        const answer = startResult.parse(await this.hub.request(peer, { op: "ask_start", ...start }));
        if ("refused" in answer) return { state: "refused" as const };
        if ("error" in answer) return { state: "failed" as const, error: answer.error };
        if ("pending" in answer) return { state: "pending" as const };
        if ("denied" in answer) {
          const run = this.service.runById(start.runId)!;
          return { state: "denied" as const, error: await this.denialText(run, answer.denied) };
        }
        return { state: "ok" as const };
      } catch {
        // The status of the run tells later whether the request arrived.
        return { state: "no-answer" as const };
      }
    });
  }

  sync(runId: string): Promise<void> {
    return this.inRun(runId, async () => {
      if (this.closed) return;
      let run = this.service.runById(runId);
      if (!run?.askedPeer || !this.connected(run.askedPeer)) return;
      const peer = run.askedPeer;
      if (run.stopPending) {
        await this.hub.request(peer, { op: "ask_stop", runId, stoppedBy: run.stopPending });
        if (this.closed) return;
        this.service.stopSent(runId);
      }
      run = this.service.runById(runId);
      if (!run?.openRemote) return;
      const hopLimit = this.service.hopLimitFor(runId);
      this.sentLimits.set(runId, hopLimit);
      const { runs, pending, denied, error } = statusResult.parse(await this.hub.request(peer, { op: "ask_status", runId, hopLimit }));
      if (this.closed || pending) return;
      if (run.asking) {
        if (denied) return this.service.denyRequest(runId, await this.denialText(run, denied, error));
        if (runs) this.service.approveRequest(runId);
        // The computer had the request, and its waiting list is in memory.
        else if (run.acked) {
          const user = await this.userName(this.service.conversationById(run.conversationId)!.actingUser) ?? "the user";
          return this.service.denyRequest(runId,
            `${run.askedGateway} restarted before ${user} answered. ${askedAgentName(run)} did not get the request.`);
        }
      }
      this.service.applyRemote(runId, runs?.map((remote) => {
        const avatar = portable(remote.askedAvatar, dialled(peer));
        return { ...remote, askedAvatar: avatar && relayedAvatar(avatar, remote.askedAgentId, run!.askedGateway!) };
      }));
    });
  }

  changed(peer: string, runId: string) {
    this.hub.send(peer, { op: "ask_changed", runId });
  }

  private syncRuns(runs: AgentRunRecord[]) {
    for (const run of runs) {
      void this.sync(run.id).catch((error: unknown) => console.warn("[agent-runs] Could not read a linked run", error));
    }
  }

  private onConnection(peer: RoomPeer, connected: boolean) {
    if (this.closed) return;
    if (!dialled(peer.key) && peer.agentRuns) this.computers.set(peer.userId, gatewayName(peer));
    if (connected) this.offline.delete(peer.key);
    else this.offline.set(peer.key, Date.now());
    if (dialled(peer.key)) this.gate.connection(peer.key, connected);
    const open = this.service.openRemoteRuns().filter((run) => run.askedPeer === peer.key);
    for (const run of open) this.service.touch(run.id);
    if (connected) this.syncRuns(open);
  }

  /** Counts offline time only while this process runs: a sleep adds one tick. */
  private tick() {
    if (this.closed) return;
    const now = Date.now();
    const elapsed = Math.min(now - this.lastTick, TICK_MS * 2);
    if (now - this.lastTick > SLEEP_GAP_MS) this.awakeAt = now + WAKE_GRACE_MS;
    this.lastTick = now;
    const open = this.service.openRemoteRuns();
    for (const run of open) {
      if (this.connected(run.askedPeer!)) {
        this.waited.delete(run.id);
        continue;
      }
      if (now < this.awakeAt) continue;
      const waited = (this.waited.get(run.id) ?? 0) + elapsed;
      this.waited.set(run.id, waited);
      if (waited >= offlineLimitMs()) this.service.failOffline(run.id);
    }
    // A lost notification costs at most one interval.
    if (now - this.lastPoll >= envLimit("MAGE_LINKED_RUN_POLL_MS", POLL_MS)) {
      this.lastPoll = now;
      this.syncRuns(open);
    } else {
      // A new hop limit reaches the runs under way at once. An offline gateway reads it after the reconnect.
      const stale = open.filter((run) => this.sentLimits.has(run.id) && this.sentLimits.get(run.id) !== this.service.hopLimitFor(run.id));
      // Note the new limit now, so that a slow or offline gateway does not queue one read for each tick.
      for (const run of stale) this.sentLimits.set(run.id, this.service.hopLimitFor(run.id));
      this.syncRuns(stale);
    }
    for (const id of this.sentLimits.keys()) if (!open.some((run) => run.id === id)) this.sentLimits.delete(id);
  }

  private async onFrame(peer: RoomPeer, frame: z.infer<typeof frames>) {
    if (frame.op === "ask_changed") {
      const run = this.service.runById(frame.runId);
      if (run?.askedPeer === peer.key) this.syncRuns([run]);
      return;
    }
    if (frame.op === "ask_chat") {
      if (dialled(peer.key)) this.gate.chat(runPeer(peer), frame.conversationId, frame.turnToken);
      return;
    }
    // A stop or a status that follows a slow start waits for it.
    if (frame.op !== "ask_list") return this.inRun(`${peer.key}:${frame.runId}`, () => this.serve(peer, frame));
    return this.serve(peer, frame);
  }

  private async serve(peer: RoomPeer, frame: Exclude<z.infer<typeof frames>, { op: "ask_changed" | "ask_chat" }>) {
    switch (frame.op) {
      case "ask_list": {
        const agents = await this.service.askable(peer.userId, "");
        return agents.map((agent) => {
          const avatar = resolveAvatarForApi(getAgent(agent.id));
          return { ...agent, ...(avatar && { avatar }) };
        });
      }
      case "ask_start": {
        if (!dialled(peer.key)) {
          return this.service.accept(runPeer(peer), frame, await this.userName(peer.userId) ?? "the user");
        }
        return this.gate.start(runPeer(peer), frame, localUserName() ?? "the user");
      }
      case "ask_stop":
        this.gate.stop(peer.key, frame.runId);
        await this.service.stopForPeer(peer.key, frame.runId, frame.stoppedBy);
        return { ok: true };
      case "ask_status": {
        if (frame.hopLimit !== undefined) this.service.applyHopLimit(peer.key, frame.runId, frame.hopLimit);
        const request = this.gate.status(peer.key, frame.runId, frame.hopLimit);
        if (request) return request;
        const runs = this.service.runsForPeer(peer.key, frame.runId);
        return runs ? fitStatus(runs.map((run) => ({ ...run, askedAvatar: resolveAvatarForApi(getAgent(run.askedAgentId)) }))) : {};
      }
    }
  }
}
