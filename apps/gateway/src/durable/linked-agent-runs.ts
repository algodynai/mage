import { splitGatewaySuffix, addGatewaySuffix, isSupportedRemoteAgentId } from "@mage/shared/agent-id-wire";
import { z } from "zod";
import { envLimit } from "../config/limits.js";
import { getAgent } from "../config/index.js";
import { linkedRoomPeerKey } from "../relay/device-link-client.js";
import type { RemoteGateway } from "../relay/store.js";
import { fitRoomText, fitsRoomFrame, type RoomPeer, type RoomPeerHub } from "../rooms/peer-hub.js";
import { resolveAvatarForApi } from "../server/agent-avatar.js";
import type { AgentRunRecord, AgentRunsService, LinkedAgent, LinkedAgentLinks, RemoteRun, RemoteStart } from "./agent-runs.js";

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
const startResult = z.union([z.object({ ok: z.literal(true) }), z.object({ refused: z.literal(true) }), z.object({ error: z.string() })]);
const statusResult = z.object({ runs: z.array(remoteRun).optional() });
const frames = z.discriminatedUnion("op", [
  z.object({ op: z.literal("ask_list") }),
  z.object({
    op: z.literal("ask_start"), runId: z.string().uuid(), conversationId: z.string().uuid(), agent: agentId, message: z.string(),
    callerId: agentId, callerName: name, resumes: z.string().uuid().optional(), hop: z.number().int(), hopLimit: z.number().int().positive(),
  }),
  z.object({ op: z.literal("ask_stop"), runId: id, stoppedBy: name }),
  z.object({ op: z.literal("ask_status"), runId: id }),
  z.object({ op: z.literal("ask_changed"), runId: id }),
]);

/** A link that this gateway opened has a `name#generation` key. An accepted link has the account ID. */
const dialled = (peer: string) => peer.includes("#");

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
 * Asks agents across a device link. The gateway that opened the link lists, starts, stops and follows runs.
 * The other gateway runs them for the linked account.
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

  constructor(private readonly hub: RoomPeerHub, private readonly service: AgentRunsService, private readonly gateways: () => RemoteGateway[],
    private readonly linkStates: () => { name: string; connected: boolean }[] = () => []) {
    service.links = this;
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

  gatewayOf(wireId: string) {
    const gateways = this.gateways();
    const { gateway } = splitGatewaySuffix(wireId, gateways.map((entry) => entry.name));
    const linked = gateways.find((entry) => entry.name === gateway);
    if (!linked) return;
    const key = linkedRoomPeerKey(linked);
    // An older gateway has a device link and no room peer. It is connected, and it has no agents to ask.
    const connected = this.linkStates().some((link) => link.name === linked.name && link.connected) ||
      this.hub.peers().some((peer) => peer.key === key);
    return { gateway: linked.name, connected };
  }

  async list(): Promise<LinkedAgent[]> {
    const peers = this.hub.peers().filter((peer) => dialled(peer.key) && peer.agentRuns);
    const lists = await Promise.all(peers.map(async (peer) => {
      try {
        // One agent that can't be asked must not hide the others.
        const agents = listResult.parse(await this.hub.request(peer.key, { op: "ask_list" }, LIST_TIMEOUT_MS))
          .flatMap((entry) => listedAgent.safeParse(entry).data ?? []);
        const list = agents.map(({ id: rawId, avatar, ...agent }): LinkedAgent => {
          const wireId = addGatewaySuffix(rawId, peer.name);
          return {
            ...agent, id: wireId, rawId, peer: peer.key, gateway: peer.name,
            ...(avatar && { avatar: relayedAvatar(avatar, rawId, peer.name) }),
          };
        });
        this.lists.set(peer, list);
        return list;
      } catch (error) {
        console.warn("[agent-runs] Could not list the agents of a linked gateway", peer.name, error);
        return this.lists.get(peer) ?? [];
      }
    }));
    return lists.flat();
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
    return this.inRun(start.runId, async () => {
      try {
        const answer = startResult.parse(await this.hub.request(peer, { op: "ask_start", ...start }));
        if ("refused" in answer) return { state: "refused" as const };
        if ("error" in answer) return { state: "failed" as const, error: answer.error };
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
      run = this.service.runById(runId)!;
      if (!run.openRemote) return;
      const { runs } = statusResult.parse(await this.hub.request(peer, { op: "ask_status", runId }));
      if (!this.closed) this.service.applyRemote(runId, runs?.map((remote) => ({
        ...remote, ...(remote.askedAvatar && { askedAvatar: relayedAvatar(remote.askedAvatar, remote.askedAgentId, run!.askedGateway!) }),
      })));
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
    if (!dialled(peer.key) || this.closed) return;
    if (connected) this.offline.delete(peer.key);
    else this.offline.set(peer.key, Date.now());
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
    }
  }

  private async onFrame(peer: RoomPeer, frame: z.infer<typeof frames>) {
    if (frame.op === "ask_changed") {
      const run = this.service.runById(frame.runId);
      if (run?.askedPeer === peer.key) this.syncRuns([run]);
      return;
    }
    // A linked gateway can't run agents here: only an account that linked to this gateway can ask.
    if (dialled(peer.key)) throw new Error("This gateway does not accept requests to run its agents");
    // A stop or a status that follows a slow start waits for it.
    if (frame.op !== "ask_list") return this.inRun(`${peer.userId}:${frame.runId}`, () => this.serve(peer, frame));
    return this.serve(peer, frame);
  }

  private async serve(peer: RoomPeer, frame: Exclude<z.infer<typeof frames>, { op: "ask_changed" }>) {
    switch (frame.op) {
      case "ask_list": {
        const agents = await this.service.askable(peer.userId, "");
        return agents.map((agent) => {
          const avatar = resolveAvatarForApi(getAgent(agent.id));
          return { ...agent, ...(avatar && { avatar }) };
        });
      }
      case "ask_start": {
        const { accountName } = await import("./host.js");
        return this.service.accept(peer, frame, await accountName(peer.userId) || "the user");
      }
      case "ask_stop":
        await this.service.stopForPeer(peer.userId, frame.runId, frame.stoppedBy);
        return { ok: true };
      case "ask_status": {
        const runs = this.service.runsForPeer(peer.userId, frame.runId);
        return runs ? fitStatus(runs.map((run) => ({ ...run, askedAvatar: resolveAvatarForApi(getAgent(run.askedAgentId)) }))) : {};
      }
    }
  }
}
