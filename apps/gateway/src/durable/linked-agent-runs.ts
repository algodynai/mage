import { HopLimitSchema } from "@mage/shared";
import fs from "node:fs/promises";
import { splitGatewaySuffix, addGatewaySuffix, isSupportedRemoteAgentId } from "@mage/shared/agent-id-wire";
import { z } from "zod";
import { envLimit } from "../config/limits.js";
import { localUserName } from "../local-user/profile.js";
import { getAgent } from "../config/index.js";
import { linkedRoomPeerKey } from "../relay/device-link-client.js";
import type { RemoteGateway } from "../relay/store.js";
import { LinkedFiles } from "../rooms/linked-room-files.js";
import { agentGatewayName, fitRoomText, fitsRoomFrame, type RoomPeer, type RoomPeerHub } from "../rooms/peer-hub.js";
import { resolveAvatarForApi } from "../server/agent-avatar.js";
import { askedAgentName, callerAgentName, type AdditionAnswer, type AgentRunPeer, type AgentRunRecord, type AgentRunsService, type LinkedAgent,
  type KeptSteps, type LinkedAgentLinks, type RemoteAddition, type RemoteRun, type RemoteStart, type WireFile } from "./agent-runs.js";
import { deliverRunFiles, discardRunFiles, fileBytes, incomingDir, keepRunFile, parseRunFiles, readRunFile, removeRunFiles, validIncoming, writeIncoming, type RunFile } from "./run-files.js";
import { MAX_APPROVAL_COMMAND_CHARS } from "../relay/device-approvals.js";
import { agentConversationsOn } from "./hop-limit.js";
import { LinkedAskGate, type AskDenial, type LinkedAskGateOptions } from "./linked-ask-gate.js";

const LIST_TIMEOUT_MS = 2_000;
const TICK_MS = 250;
const POLL_MS = 30_000;
/** A longer gap between two ticks means that the computer slept. */
const SLEEP_GAP_MS = 5_000;
/** A copy has no time limit of its own: the progress limits and the loss of the link end it. */
const COPY_REQUEST_MS = 24 * 60 * 60_000;
const COPY_ATTEMPTS = 3;
/** The size limit of one answer with the steps of a run: one room frame, less the room for its envelope. */
const STEPS_BYTES = 9 * 1024 * 1024 - 4 * 1024;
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
const wait = z.object({ startedAt: z.number(), endedAt: z.number().optional(), runIds: z.array(id), handed_off: z.literal(true).optional() });
const wireFile = z.object({ fileId: z.string().uuid(), name: z.string().max(1_000), size: z.number().int().nonnegative() });
const fileRef = { runId: z.string().uuid(), fileId: z.string().uuid() };
const remoteRun = z.object({
  id, parentRunId: id.nullable(), resumes: id.optional(), callerAgentId: runAgentId, callerName: name,
  askedAgentId: runAgentId, askedName: name, askedRole: z.string().optional(), askedAvatar: z.string().optional(), toolCallId: z.string(), task: z.string(),
  status, startedAt: z.number(), endedAt: z.number().optional(), hop: z.number().int(), error: z.string().optional(),
  stoppedBy: name.optional(), reply: z.string().optional(), files: z.array(wireFile).optional(), owed: z.array(id), waits: z.array(wait),
  additions: z.array(z.object({ id, text: z.string().optional(), sentAt: z.number(), readAt: z.number().optional() })).optional(),
});
const listedAgent = z.object({ id: agentId, name, role: z.string().optional(), avatar: z.string().optional() });
const listResult = z.array(z.unknown());
const runFile = z.object({ fileId: z.string().uuid().optional(), name: z.string().max(1_000), size: z.number(), mimeType: z.string().max(512) });
// The web reads `parts`, or else `reasoning` and `toolCalls`. A step without them must not replace a kept one.
const step = z.object({
  toolCalls: z.array(z.object({ id: z.string(), name: z.string() }).passthrough()),
  parts: z.array(z.unknown()).optional(), reasoning: z.array(z.string()).optional(),
}).passthrough().refine((value) => value.parts !== undefined || value.reasoning !== undefined);
const stepsResult = z.union([z.object({ refused: z.literal(true) }), z.object({
  steps: z.object({ items: z.array(step), live: step.nullable() }), files: z.array(runFile).optional(), replyFiles: z.array(runFile).optional(),
  fullView: z.boolean(),
})]);
const denial = z.enum(["refused", "timeout", "cancelled", "no_chat", "too_long", "busy", "error", "copy"]);
// `denied` is first: a denial can have an `error` text too.
const addResult = z.union([z.object({ addition: z.enum(["next_step", "after_turn"]) }), z.object({ ended: z.literal(true) }),
  z.object({ waiting: z.literal(true) }),
  z.object({ denied: z.union([denial, z.literal("ended")]), error: z.string().max(4_000).optional() }),
  z.object({ refused: z.literal(true) }), z.object({ error: z.string().max(4_000) })]);
const startResult = z.union([z.object({ ok: z.literal(true) }), z.object({ refused: z.literal(true) }), z.object({ error: z.string() }),
  z.object({ pending: z.literal(true), copying: z.literal(true).optional() }), z.object({ denied: denial })]);
const statusResult = z.object({
  runs: z.array(remoteRun).optional(), pending: z.literal(true).optional(), denied: denial.optional(), error: z.string().max(4_000).optional(),
  copying: z.literal(true).optional(), file: z.string().max(1_000).optional(),
});
const frames = z.discriminatedUnion("op", [
  z.object({ op: z.literal("ask_list") }),
  z.object({
    op: z.literal("ask_start"), runId: z.string().uuid(), conversationId: z.string().uuid(), agent: agentId, message: z.string(),
    callerId: agentId, callerName: name, resumes: z.string().uuid().optional(), hop: z.number().int(), hopLimit: HopLimitSchema,
    parentRunId: z.string().uuid().optional(), viaRunId: z.string().uuid().optional(), files: z.array(wireFile).optional(),
    takesFiles: z.literal(true).optional(), background: z.literal(true).optional(), toolCallId: z.string().max(512).optional(),
  }),
  z.object({ op: z.literal("ask_file_get"), ...fileRef }),
  z.object({ op: z.literal("ask_file_begin"), ...fileRef, name: z.string().max(200), size: z.number().int().nonnegative() }),
  z.object({ op: z.literal("ask_file_commit"), ...fileRef, transferId: z.string().uuid() }),
  z.object({ op: z.literal("ask_file_abort"), ...fileRef, transferId: z.string().uuid() }),
  z.object({ op: z.literal("ask_chat"), conversationId: z.string().uuid(), turnToken: z.string().min(1).max(200) }),
  z.object({ op: z.literal("ask_stop"), runId: id, stoppedBy: name }),
  z.object({ op: z.literal("ask_add"), runId: id, additionId: z.string().uuid(), callerId: agentId, message: z.string() }),
  z.object({ op: z.literal("ask_status"), runId: id, hopLimit: HopLimitSchema.optional() }),
  z.object({ op: z.literal("ask_changed"), runId: id }),
  z.object({ op: z.literal("ask_steps"), runId: id }),
]);

/** A link that this gateway opened has a `name#generation` key. An accepted link has the account ID. */
const dialled = (peer: string) => peer.includes("#");

const gatewayName = (peer: RoomPeer) => dialled(peer.key) ? peer.name : agentGatewayName(peer.name);
const fileKey = ({ runId, fileId }: { runId: string; fileId: string }) => JSON.stringify(["ask", runId, fileId]);

/** A file that this gateway asked for. Only such a file may arrive, on the same link and as it was announced. */
type Expected = { peer: string; name: string; size: number; signal: AbortSignal; begun?: true; temporary?: string };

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
  for (let index = fitted.length - 1; index > 0 && !fits(fitted); index--) {
    const run = fitted[index]!;
    fitted[index] = { ...run, task: run.task.slice(0, 1_000),
      additions: run.additions?.map((addition) => ({ ...addition, text: addition.text?.slice(0, 1_000) })) };
  }
  const [top, ...below] = fitted;
  if (top?.reply !== undefined && !fits(fitted)) {
    fitted[0] = { ...top, reply: fitRoomText(top.reply, (reply) => fits([{ ...top, reply }, ...below])) };
  }
  return { runs: fitted };
}

/** The Full view shows tool details. In multi-user mode only a superadmin has it. */
async function hasFullView(userId: string) {
  const { getMultiUserRuntime, getUser } = await import("@mage/extension-multi-user");
  const runtime = getMultiUserRuntime();
  if (!runtime) return true;
  const role: string | string[] | null | undefined = getUser(runtime.db, userId)?.role;
  return Array.isArray(role) ? role.includes("superadmin") : role === "superadmin";
}

type KeptCall = KeptSteps["steps"]["items"][number]["toolCalls"][number];

/** Keeps the answer inside `STEPS_BYTES`: tool results go first, then steps, both oldest first. */
function fitSteps(answer: KeptSteps): KeptSteps {
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? "");
  const fitted = structuredClone(answer);
  const { items, live } = fitted.steps;
  let size = bytes(fitted);
  for (const item of [...items, ...(live ? [live] : [])]) {
    // A step lists a call in `toolCalls` and again in `parts`. The answer holds it once for each place.
    const places = new Map<KeptCall, number>();
    for (const call of [...item.toolCalls, ...(item.parts?.flatMap((part) => part.type === "tool" ? [part.call] : []) ?? [])]) {
      places.set(call, (places.get(call) ?? 0) + 1);
    }
    for (const [call, count] of places) {
      if (size <= STEPS_BYTES) return fitted;
      if (!call.result) continue;
      size -= bytes(call.result) * count;
      delete call.result;
    }
  }
  while (size > STEPS_BYTES && items.length) size -= bytes(items.shift());
  if (size > STEPS_BYTES) fitted.steps.live = null;
  return fitted;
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
  private readonly files: LinkedFiles;
  /** The read of the steps of each run, and the one that waits for it. */
  private readonly stepReads = new Map<string, { done: Promise<void>; next?: Promise<void> }>();
  private readonly expected = new Map<string, Expected>();
  /** The copy of the reply files of each run. */
  private readonly copies = new Map<string, AbortController>();
  /** The request files of each run whose commit is sent. */
  private readonly committed = new Map<string, Set<string>>();

  constructor(private readonly hub: RoomPeerHub, private readonly service: AgentRunsService, private readonly gateways: () => RemoteGateway[],
    private readonly linkStates: () => { name: string; connected: boolean }[] = () => [],
    gate: Pick<LinkedAskGateOptions, "approvals" | "settings"> = {}) {
    service.links = this;
    this.gate = new LinkedAskGate({ ...gate, service, gateways, connected: (key) => this.connected(key),
      inOrder: (peer, runId, operation) => this.inRun(`${peer}:${runId}`, operation),
      changed: (peer, runId) => this.changed(peer, runId),
      fetch: (peer, runId, file, signal) => this.fetch(peer, runId, file, signal) });
    this.files = LinkedFiles.of(hub);
    // A gateway that starts without a link does not know when it lost it.
    for (const run of service.openRemoteRuns()) this.lost(run, this.startedAt);
    // Temporary files of an earlier process are of no use.
    void fs.rm(incomingDir(), { recursive: true, force: true }).catch(() => {});
    // A restart during the copy of a request has the same result as a lost link.
    for (const run of service.openRemoteRuns()) if (run.asking && run.copying === 1) this.dropCopy(run);
    this.unsubscribes = [
      hub.onConnect((peer) => this.onConnection(peer, true)),
      hub.onDisconnect((peer) => this.onConnection(peer, false)),
      hub.onAskFrame((peer, frame, signal) => this.onFrame(peer, frames.parse(frame), signal)),
    ];
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.gate.close();
    for (const copy of this.copies.values()) copy.abort();
    for (const unsubscribe of this.unsubscribes) unsubscribe();
  }

  private peer(key: string) {
    return this.hub.peers().find((peer) => peer.key === key && peer.agentRuns);
  }

  connected(key: string) {
    return !!this.peer(key);
  }

  offlineSince(key: string) {
    return this.connected(key) ? undefined : this.service.openOffline(key) ?? this.offline.get(key) ?? this.startedAt;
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
            ...(peer.agentFiles && { files: true as const }),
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

  additionWaits(runId: string) {
    return this.gate.additionWaits(runId);
  }

  ended(runId: string) {
    this.gate.ended(runId);
    // A stop ends the copy. A run that only is too long offline still gets its files.
    if (this.service.runById(runId)?.status === "stopped") {
      this.copies.get(runId)?.abort();
      this.files.prune();
      this.service.dropReplyFiles(runId);
    }
  }

  private lost(run: AgentRunRecord, since: number) {
    if (run.status === "working" || run.status === "waiting") this.service.startOffline(run.askedPeer!, since);
  }

  /** Only the gateway that opened a link reads steps over it. */
  readSteps(runId: string): Promise<void> {
    const current = this.stepReads.get(runId);
    // A read under way can be from before the last change, so one more follows it.
    if (current) return current.next ??= current.done.then(() => this.readSteps(runId));
    const done = this.askSteps(runId)
      .catch((error: unknown) => console.warn("[agent-runs] Could not read the steps of a linked run", error))
      .finally(() => this.stepReads.delete(runId));
    this.stepReads.set(runId, { done });
    return done;
  }

  private async askSteps(runId: string) {
    const run = this.service.runById(runId);
    if (this.closed || !run?.askedPeer || run.asking || !dialled(run.askedPeer) || !this.connected(run.askedPeer)) return;
    // A run that the offline limit failed can still work on the other gateway.
    // Only the asked run has `openRemote`. It also holds for the runs below it.
    let open = run.status === "working" || run.status === "waiting";
    for (let above: typeof run | undefined = run; above && !open;
      above = above.parentRunId ? this.service.runById(above.parentRunId) : undefined) open = !!above.openRemote;
    const final = !open;
    const value = await this.hub.request(run.askedPeer, { op: "ask_steps", runId });
    if (this.closed) return;
    if (Buffer.byteLength(JSON.stringify(value)) > STEPS_BYTES) throw new Error("The steps are too large.");
    const answer = stepsResult.parse(value);
    this.service.keepSteps(runId, "refused" in answer ? undefined : answer as unknown as KeptSteps, final);
  }

  /** Keeps the steps of the runs that are live, or that ended since their last read. */
  private keepStepsOf(runIds: string[]) {
    for (const runId of runIds) {
      const status = this.service.runById(runId)?.status;
      if (status === "working" || status === "waiting" || !this.service.stepsFinal(runId)) void this.readSteps(runId);
    }
  }

  private async serveSteps(peer: RoomPeer, runId: string) {
    const refused = { refused: true as const };
    if (dialled(peer.key) || !this.service.askedOver(runId, peer.key)) return refused;
    const found = await this.service.stepsForViewer(peer.userId, runId);
    return found ? fitSteps({ ...found, fullView: await hasFullView(peer.userId) }) : refused;
  }

  private dropCopy(run: AgentRunRecord) {
    this.service.dropRequest(run.id, `The link to ${run.askedGateway} dropped while the files were copied. ` +
      `${askedAgentName(run)} did not get the request. Try again when it is back.`);
  }

  /** Asks the other gateway for one file, and returns the temporary file that has it. */
  private async fetch(peer: string, runId: string, file: WireFile, signal: AbortSignal): Promise<string> {
    const key = fileKey({ runId, fileId: file.fileId });
    const expected: Expected = { peer, name: file.name, size: file.size, signal };
    this.expected.set(key, expected);
    let abort: () => void;
    const aborted = new Promise<never>((_, reject) => {
      abort = () => { this.files.prune(); reject(new Error("The copy was stopped.")); };
    });
    signal.addEventListener("abort", abort!);
    try {
      signal.throwIfAborted();
      await Promise.race([this.hub.request(peer, { op: "ask_file_get", runId, fileId: file.fileId }, COPY_REQUEST_MS), aborted]);
      if (!expected.temporary) throw new Error("The file did not arrive.");
      return expected.temporary;
    } catch (error) {
      if (expected.temporary) await fs.rm(expected.temporary, { force: true });
      throw error;
    } finally {
      signal.removeEventListener("abort", abort!);
      this.expected.delete(key);
    }
  }

  private receiveFile(peer: RoomPeer, frame: Extract<z.infer<typeof frames>, { op: "ask_file_begin" }>) {
    const expected = this.expected.get(fileKey(frame));
    if (expected?.peer !== peer.key || expected.begun || expected.name !== frame.name || expected.size !== frame.size) {
      throw new Error("This file was not asked for.");
    }
    expected.begun = true;
    return this.files.begin(this.hub.fileLink(peer.key), fileKey(frame), frame, () => !expected.signal.aborted,
      async (source) => { expected.temporary = await writeIncoming(source); });
  }

  private async sendFile(peer: RoomPeer, { runId, fileId }: { runId: string; fileId: string }) {
    const file = this.service.fileForPeer(peer.key, runId, fileId);
    if (!file) throw new Error("File not found.");
    this.service.requestCopying(runId);
    const binding = { runId, fileId };
    await this.files.send(peer.key, {
      begin: { ...binding, op: "ask_file_begin", name: file.name },
      commit: (transferId) => ({ ...binding, op: "ask_file_commit", transferId }),
      abort: (transferId) => ({ ...binding, op: "ask_file_abort", transferId }),
    }, await readRunFile(fileId), () => !!this.service.fileForPeer(peer.key, runId, fileId), undefined, () => {
      const run = this.service.runById(runId);
      if (!run?.asking) return;
      const sent = this.committed.get(runId) ?? new Set<string>();
      this.committed.set(runId, sent.add(fileId));
      if (parseRunFiles(run.files).every((entry) => sent.has(entry.fileId!))) {
        this.committed.delete(runId);
        this.service.requestCopying(runId, true);
      }
    });
    return { ok: true };
  }

  /** Copies the reply files that this gateway does not have, then reads the run again. */
  private copyReply(runId: string, missing: WireFile[]) {
    if (this.copies.has(runId)) return;
    const stop = new AbortController();
    this.copies.set(runId, stop);
    void (async () => {
      for (const file of missing) {
        if (!await this.copyReplyFile(runId, file, stop.signal)) return false;
      }
      return this.deliverReply(runId, stop.signal);
    })().finally(() => this.copies.delete(runId)).then((complete) => complete ? this.sync(runId) : undefined)
      .catch((error: unknown) => console.warn("[agent-runs] Could not copy the files of a linked run", error));
  }

  /** Gives the asking agent its copies, when all files of the reply are here. False: a stop ended it. */
  private async deliverReply(runId: string, signal: AbortSignal): Promise<boolean> {
    const run = this.service.runById(runId)!;
    const userId = this.service.conversationById(run.conversationId)!.actingUser;
    const owner = { agentId: run.callerAgentId, userId: userId === "local" ? undefined : userId };
    for (const staged of parseRunFiles(run.replyFiles).filter((file) => file.fileId && !file.path)) {
      for (let attempt = 1; ; attempt++) {
        try {
          const delivered = await deliverRunFiles([staged], owner);
          if (this.service.runById(runId)?.status === "stopped") {
            await discardRunFiles(delivered, owner);
            return false;
          }
          // Also when the gateway closes now: the next start must not make a second copy.
          this.service.addReplyFile(runId, delivered[0]!);
          break;
        } catch (error) {
          if (signal.aborted) return false;
          if (attempt < COPY_ATTEMPTS) continue;
          this.service.addReplyFile(runId, { ...staged, fileId: undefined, error: error instanceof Error ? error.message : String(error) });
          await removeRunFiles([staged]);
          break;
        }
      }
    }
    return true;
  }

  /** False: a stop or a lost link ended the copy. The next read of the run starts it again. */
  private async copyReplyFile(runId: string, file: WireFile, signal: AbortSignal): Promise<boolean> {
    const run = this.service.runById(runId)!;
    const peer = run.askedPeer!;
    const userId = this.service.conversationById(run.conversationId)!.actingUser;
    const owner = { agentId: run.callerAgentId, userId: userId === "local" ? undefined : userId };
    const failed = (error: string) => this.service.addReplyFile(runId,
      { remoteId: file.fileId, name: file.name, size: file.size, mimeType: "application/octet-stream", error });
    if (!validIncoming(file)) {
      failed("Its name, type or size is not allowed.");
      return true;
    }
    for (let attempt = 1; ; attempt++) {
      try {
        const temporary = await this.fetch(peer, runId, file, signal);
        try {
          const source = { size: file.size, bytes: fileBytes(temporary) };
          const kept: RunFile = { ...await keepRunFile(source, file.name, owner), remoteId: file.fileId };
          // The agent gets no file before all of them are here: a stopped run brings none.
          if (signal.aborted) await removeRunFiles([kept]);
          else this.service.addReplyFile(runId, kept);
        } finally {
          await fs.rm(temporary, { force: true });
        }
        return true;
      } catch (error) {
        if (signal.aborted || !this.connected(peer)) return false;
        if (attempt === COPY_ATTEMPTS) {
          failed(error instanceof Error ? error.message : String(error));
          return true;
        }
      }
    }
  }

  private async userName(userId: string) {
    const { accountName } = await import("./host.js");
    return await accountName(userId) || undefined;
  }

  /** The error of a request that ended without a run, for the asking agent. */
  private async denialText(run: AgentRunRecord, denied: AskDenial, error?: string, file?: string) {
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
      case "copy": return `“${file}” could not be copied to ${run.askedGateway}: ${error}. ${asked} did not get the request.`;
    }
  }

  /** Why an addition did not arrive, for the asking agent. */
  private async additionDenialText(run: AgentRunRecord, denied: AskDenial, message: string, error?: string) {
    const user = await this.userName(this.service.conversationById(run.conversationId)!.actingUser) ?? "The user";
    const asked = askedAgentName(run);
    const gateway = run.askedGateway;
    switch (denied) {
      case "refused": return `${user} refused this addition. ${asked} did not get it.`;
      case "timeout": return `${user} didn't answer within 1 hour. ${asked} did not get the addition.`;
      case "no_chat": return `Nobody is there to approve an addition to a request on ${gateway}. ` +
        `The user can allow it for ${callerAgentName(run)}'s scheduled jobs in “Access to this Mac”.`;
      case "too_long": return `The message has ${message.length.toLocaleString("en-US")} characters. The user can approve at most ` +
        `${MAX_APPROVAL_COMMAND_CHARS.toLocaleString("en-US")}. Send a shorter message.`;
      case "busy": return `Too many requests wait for ${user} on ${gateway}. ${asked} did not get the addition.`;
      case "cancelled": return `The addition was cancelled on ${gateway}. ${asked} did not get it.`;
      default: return error ?? `${gateway} could not add to the request.`;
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

  takesAdditions(peer: string) {
    // The computer that opened a link has its own field: a gateway must know the answers of its user.
    return dialled(peer) ? !!this.peer(peer)?.agentAdditions : !!this.peer(peer)?.agentAdditionApprovals;
  }

  fitsAddition(add: RemoteAddition) {
    return fitsRoomFrame({ kind: "frame", frame: { op: "ask_add", ...add } });
  }

  add(peer: string, add: RemoteAddition, store: () => boolean): Promise<AdditionAnswer | undefined> {
    return this.inRun(add.runId, async () => store() ? this.sendAddition(peer, add) : undefined);
  }

  private async sendAddition(peer: string, add: RemoteAddition): Promise<AdditionAnswer> {
    try {
      const answer = addResult.parse(await this.hub.request(peer, { op: "ask_add", ...add }));
      if ("addition" in answer) return { state: "accepted", addition: answer.addition };
      if ("waiting" in answer) return { state: "waiting" };
      if ("denied" in answer) {
        if (answer.denied === "ended") return { state: "ended" };
        const run = this.service.runById(add.runId)!;
        return { state: "failed", error: await this.additionDenialText(run, answer.denied, add.message, answer.error) };
      }
      if ("error" in answer) return { state: "failed", error: answer.error };
      return "ended" in answer ? { state: "ended" } : { state: "refused" };
    } catch {
      return { state: "no-answer" };
    }
  }

  start(peer: string, start: RemoteStart) {
    this.sentLimits.set(start.runId, start.hopLimit);
    return this.inRun(start.runId, async () => {
      try {
        const answer = startResult.parse(await this.hub.request(peer, { op: "ask_start", ...start }));
        if ("refused" in answer) return { state: "refused" as const };
        if ("error" in answer) return { state: "failed" as const, error: answer.error };
        if ("pending" in answer) {
          if (answer.copying) this.service.requestCopying(start.runId);
          return { state: "pending" as const };
        }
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
      // Before the status read, so that no run settles here while the state of an addition is unknown.
      for (const add of this.service.openAdditions(runId)) {
        // A stop can arrive during the repeat before this one.
        if (!this.service.openAdditions(runId).some((open) => open.additionId === add.additionId)) break;
        // The other gateway can be an older version than at the first send.
        if (!this.takesAdditions(peer)) {
          this.service.addAnswered(runId, add.additionId, { state: "failed", error: `${run.askedGateway} can't receive additions.` });
          continue;
        }
        const answer = await this.sendAddition(peer, add);
        if (this.closed || answer.state === "no-answer") return;
        this.service.addAnswered(runId, add.additionId, answer);
      }
      run = this.service.runById(runId);
      if (!run?.openRemote) return;
      const hopLimit = this.service.hopLimitFor(runId);
      this.sentLimits.set(runId, hopLimit);
      const { runs: remote, pending, denied, error, copying, file } =
        statusResult.parse(await this.hub.request(peer, { op: "ask_status", runId, hopLimit }));
      if (copying) this.service.requestCopying(runId);
      if (this.closed || pending) return;
      // A stop can arrive during the read.
      run = this.service.runById(runId);
      if (!run?.openRemote) return;
      let runs = remote;
      if (run.asking) {
        if (denied) return this.service.denyRequest(runId, await this.denialText(run, denied, error, file));
        if (runs) this.service.approveRequest(runId);
        // The computer had the request, and its waiting list is in memory.
        else if (run.copying) return this.dropCopy(run);
        else if (run.acked) {
          const user = await this.userName(this.service.conversationById(run.conversationId)!.actingUser) ?? "the user";
          return this.service.denyRequest(runId,
            `${run.askedGateway} restarted before ${user} answered. ${askedAgentName(run)} did not get the request.`);
        }
      }
      const top = runs?.[0];
      if (runs && top?.id === runId && (top.status === "done" || top.status === "failed") && run.status !== "stopped") {
        const have = parseRunFiles(run.replyFiles);
        const missing = top.files?.filter((entry) => !have.some((other) => other.remoteId === entry.fileId)) ?? [];
        // The run stays live here until all copies are there, so that its caller gets one report with its files.
        // A restart can leave complete copies that the agent does not have yet.
        if (missing.length || have.some((other) => other.fileId && !other.path)) {
          this.copyReply(runId, missing);
          runs = [{ ...top, status: "working", reply: undefined, error: undefined }, ...runs.slice(1)];
        }
      }
      this.service.applyRemote(runId, runs?.map((remote) => {
        const avatar = portable(remote.askedAvatar, dialled(peer));
        return { ...remote, askedAvatar: avatar && relayedAvatar(avatar, remote.askedAgentId, run!.askedGateway!) };
      }));
      // Not awaited: a slow read must not delay a stop or a status.
      if (runs) this.keepStepsOf(runs.map((remote) => remote.id));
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
    if (connected) {
      this.offline.delete(peer.key);
      this.service.endOffline(peer.key, envLimit("MAGE_LINKED_OFFLINE_MIN_MS", 5_000));
    } else {
      this.offline.set(peer.key, Date.now());
      for (const run of this.service.openRemoteRuns()) if (run.askedPeer === peer.key) this.lost(run, Date.now());
    }
    this.gate.connection(peer.key, connected);
    if (!connected) {
      // Not after the commit of the last file: the run can exist then.
      for (const run of this.service.openRemoteRuns()) {
        if (run.askedPeer === peer.key && run.asking && run.copying === 1) this.dropCopy(run);
      }
    }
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

  private async onFrame(peer: RoomPeer, frame: z.infer<typeof frames>, signal: AbortSignal) {
    // A copy never waits for the queue of its run.
    switch (frame.op) {
      case "ask_file_get": return this.sendFile(peer, frame);
      case "ask_file_begin": return this.receiveFile(peer, frame);
      case "ask_file_commit":
      case "ask_file_abort": return this.files.finish(fileKey(frame), frame.transferId, frame.op === "ask_file_abort", signal);
    }
    if (frame.op === "ask_changed") {
      const run = this.service.runById(frame.runId);
      if (run?.askedPeer === peer.key) this.syncRuns([run]);
      return;
    }
    // Outside the queue of the run: a large read must not delay a stop or a status.
    if (frame.op === "ask_steps") return this.serveSteps(peer, frame.runId);
    if (frame.op === "ask_chat") {
      if (dialled(peer.key)) this.gate.chat(runPeer(peer), frame.conversationId, frame.turnToken);
      return;
    }
    // A stop or a status that follows a slow start waits for it.
    if (frame.op !== "ask_list") return this.inRun(`${peer.key}:${frame.runId}`, () => this.serve(peer, frame));
    return this.serve(peer, frame);
  }

  private async serve(peer: RoomPeer, frame: Extract<z.infer<typeof frames>, { op: "ask_list" | "ask_start" | "ask_stop" | "ask_status" | "ask_add" }>) {
    switch (frame.op) {
      case "ask_list": {
        if (!agentConversationsOn()) return [];
        const agents = await this.service.askable(peer.userId, "");
        return agents.map((agent) => {
          const avatar = resolveAvatarForApi(getAgent(agent.id));
          return { ...agent, ...(avatar && { avatar }) };
        });
      }
      case "ask_start": {
        if (!dialled(peer.key)) {
          return this.gate.run(runPeer(peer), frame, await this.userName(peer.userId) ?? "the user");
        }
        return this.gate.start(runPeer(peer), frame, localUserName() ?? "the user");
      }
      case "ask_add": {
        // The computer that opened the link asks its user first.
        return dialled(peer.key) ? this.gate.add(runPeer(peer), frame) : this.service.addForPeer(peer.key, frame);
      }
      case "ask_stop":
        this.gate.stop(peer.key, frame.runId);
        await this.service.stopForPeer(peer.key, frame.runId, frame.stoppedBy);
        return { ok: true };
      case "ask_status": {
        if (frame.hopLimit !== undefined) this.service.applyHopLimit(peer.key, frame.runId, frame.hopLimit);
        const request = this.gate.status(peer.key, frame.runId, frame.hopLimit);
        if (request) return request;
        const runs = await this.service.runsForPeer(peer.key, frame.runId);
        return runs ? fitStatus(runs.map((run) => ({ ...run, askedAvatar: resolveAvatarForApi(getAgent(run.askedAgentId)) }))) : {};
      }
    }
  }
}
