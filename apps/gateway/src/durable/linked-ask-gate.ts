import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { addGatewaySuffix } from "@mage/shared/agent-id-wire";
import { envLimit } from "../config/limits.js";
import { getAgent, onLoadedConfig } from "../config/index.js";
import { getDeviceApprovals, MAX_APPROVAL_COMMAND_CHARS, type DeviceApprovals } from "../relay/device-approvals.js";
import { linkedRoomPeerKey } from "../relay/device-link-client.js";
import { deviceAgentKey, deviceChatKey, getDeviceSettingsStore, type DeviceSettingsStore } from "../relay/device-settings.js";
import { getDeviceTurns } from "../relay/device-turns.js";
import type { RemoteGateway } from "../relay/store.js";
import { CONVERSATIONS_OFF_ELSEWHERE, type AgentRunAcceptance, type AgentRunPeer, type AgentRunsService, type LinkedChat, type RemoteStart, type WireFile } from "./agent-runs.js";
import { agentConversationsOn } from "./hop-limit.js";
import { deliverRunFiles, discardRunFiles, fileBytes, keepRunFile, MAX_FILE_MB, removeRunFiles, validIncoming, type RunFile } from "./run-files.js";

/** The user has this long to answer a request. */
const ASK_APPROVAL_MS = 60 * 60_000;
/** Most requests that wait for one link, as for device calls. */
const MAX_WAITING_ASKS = 20;

/** Why a request ended without a run. The asking gateway writes the text for its agent. */
export type AskDenial = "refused" | "timeout" | "cancelled" | "no_chat" | "too_long" | "busy" | "error" | "copy";

export type AskStartAnswer = AgentRunAcceptance | { pending: true; copying?: true } | { denied: AskDenial };

type Request = {
  peer: AgentRunPeer;
  start: RemoteStart;
  waiting: { approvalId: string; abort: AbortController; parentRunId?: string };
  /** The link came back. The card and a switch wait until the other gateway shows that it still asks. */
  reconnected?: boolean;
  /** The files of the request are on their way. No card waits. */
  copying?: boolean;
};

/**
 * What stays of a request that ended, without its text. It stays until a restart: a repeated ID must never make a second
 * card, and the asking gateway can read the reason late.
 */
type Ended = { peer: string; denied: AskDenial; error?: string; file?: string };

export type LinkedAskGateOptions = {
  service: AgentRunsService;
  gateways: () => RemoteGateway[];
  connected: (peer: string) => boolean;
  /** The request ended without a run. */
  changed: (peer: string, runId: string) => void;
  /** Runs an operation after the frames of the same run that arrived before it. */
  inOrder: (peer: string, runId: string, operation: () => Promise<void>) => Promise<void>;
  /** Copies one file of a request from the asking gateway, to a temporary file. */
  fetch: (peer: string, runId: string, file: WireFile, signal: AbortSignal) => Promise<string>;
  approvals?: DeviceApprovals;
  settings?: () => DeviceSettingsStore;
};

/**
 * Decides each request of a linked gateway to run an agent of this computer. It finds the chat from the data of this
 * computer only, never from the request. A request that waits for the user is in memory, as device calls are.
 */
export class LinkedAskGate {
  private readonly requests = new Map<string, Request>();
  private readonly endedRequests = new Map<string, Ended>();
  private readonly approvals: DeviceApprovals;
  private readonly settings: () => DeviceSettingsStore;
  private readonly unsubscribe: () => void;

  constructor(private readonly options: LinkedAskGateOptions) {
    this.approvals = options.approvals ?? getDeviceApprovals();
    this.settings = options.settings ?? getDeviceSettingsStore;
    // A save through the API and a hand edit of mage.json both get here.
    this.unsubscribe = onLoadedConfig(() => {
      if (agentConversationsOn()) return;
      for (const request of [...this.requests.values()]) {
        this.end(request, { denied: "error", error: CONVERSATIONS_OFF_ELSEWHERE });
        request.waiting.abort.abort();
      }
    });
  }

  close() {
    this.unsubscribe();
    for (const request of this.requests.values()) request.waiting.abort.abort();
    this.requests.clear();
  }

  private knownAnswer(peer: AgentRunPeer, { runId }: RemoteStart): AskStartAnswer | undefined {
    const request = this.requests.get(runId);
    const known = request?.peer.key ?? this.endedRequests.get(runId)?.peer;
    if (known) return known !== peer.key ? { refused: true } : { pending: true, ...(request?.copying && { copying: true }) };
  }

  /** A request that needs no OK. With files, the run starts when all of them are here. */
  async run(peer: AgentRunPeer, start: RemoteStart, userName: string): Promise<AskStartAnswer> {
    const known = this.knownAnswer(peer, start);
    if (known) return known;
    const { service } = this.options;
    if (!start.files?.length) return service.accept(peer, start, userName);
    const refusal = this.refusedFile(start) ?? await service.acceptance(peer, start);
    if (refusal) return refusal;
    const parentRunId = await service.parentOf(start);
    // The switch can go off during the wait, before the request is one that the switch ends.
    if (!agentConversationsOn()) return { error: CONVERSATIONS_OFF_ELSEWHERE };
    // A second copy of the same request can arrive during the reads above.
    const again = this.knownAnswer(peer, start);
    if (again) return again;
    const request: Request = { peer, start, waiting: { approvalId: "", abort: new AbortController(), parentRunId }, copying: true };
    this.requests.set(start.runId, request);
    void this.copy(request, userName);
    return { pending: true, copying: true };
  }

  private refusedFile({ files }: RemoteStart): { error: string } | undefined {
    const bad = files?.find((file) => !validIncoming(file));
    if (bad) return { error: `“${bad.name}” can't be received. A file needs an allowed type and at most ${MAX_FILE_MB} MB. Nothing was sent.` };
  }

  /** Copies the files and then starts the run. It never holds the queue of the run. */
  private async copy(request: Request, userName: string) {
    const { peer, start } = request;
    const { service, inOrder } = this.options;
    const { signal } = request.waiting.abort;
    const temporary: string[] = [];
    let current = "";
    try {
      for (const file of start.files!) {
        current = file.name;
        temporary.push(await this.options.fetch(peer.key, start.runId, file, signal));
      }
      // The disk copies run outside the queue too: a stop or a status never waits for them.
      const owner = { agentId: start.agent, userId: peer.userId === "local" ? undefined : peer.userId };
      const kept: RunFile[] = [];
      const delivered: RunFile[] = [];
      let started = false;
      try {
        for (const [index, file] of start.files!.entries()) {
          current = file.name;
          const source = { size: file.size, bytes: fileBytes(temporary[index]!) };
          kept.push({ ...await keepRunFile(source, file.name, owner), remoteId: file.fileId });
        }
        // One at a time, so that a failed copy does not lose the paths of the earlier ones.
        for (const file of kept) {
          current = file.name;
          delivered.push(...await deliverRunFiles([file], owner));
        }
        await inOrder(peer.key, start.runId, async () => {
          if (this.requests.get(start.runId) !== request) return;
          signal.throwIfAborted();
          const result = await service.accept(peer, start, userName, delivered);
          if (!("ok" in result)) return this.end(request, { denied: "error", ...("error" in result && { error: result.error }) });
          started = true;
          this.started(request);
        });
      } finally {
        if (!started) {
          await discardRunFiles(delivered, owner);
          await removeRunFiles(kept);
        }
      }
    } catch (error) {
      await inOrder(peer.key, start.runId, async () => {
        if (this.requests.get(start.runId) !== request) return;
        this.end(request, signal.aborted ? { denied: "cancelled" }
          : { denied: "copy", file: current, error: error instanceof Error ? error.message : String(error) });
      });
    } finally {
      await Promise.all(temporary.map((file) => fs.rm(file, { force: true })));
    }
  }

  /** The run has the request now. */
  private started(request: Request) {
    const above = this.runsAbove(request);
    this.requests.delete(request.start.runId);
    for (const runId of above) this.options.service.touch(runId);
  }

  async start(peer: AgentRunPeer, start: RemoteStart, userName: string): Promise<AskStartAnswer> {
    const known = this.knownAnswer(peer, start);
    if (known) return known;
    const { service } = this.options;
    const link = this.options.gateways().find((gateway) => linkedRoomPeerKey(gateway) === peer.key);
    if (!link) return { refused: true };
    const refusal = this.refusedFile(start) ?? await service.acceptance(peer, start);
    if (refusal) return refusal;
    const parentRunId = await service.parentOf(start);
    // The switch can go off during the wait, before the request is one that the switch ends.
    if (!agentConversationsOn()) return { error: CONVERSATIONS_OFF_ELSEWHERE };

    const chat = this.chatOf(peer.key, start);
    const settings = this.settings();
    if (!chat) {
      const callerKey = deviceAgentKey(link, addGatewaySuffix(start.callerId, link.name));
      return settings.getAgentFullBackground(callerKey) ? this.run(peer, start, userName) : { denied: "no_chat" };
    }
    if (this.allowed(link, chat)) return this.run(peer, start, userName);
    if (start.message.length > MAX_APPROVAL_COMMAND_CHARS) return { denied: "too_long" };
    if ([...this.requests.values()].filter((request) => request.peer.key === peer.key).length >= MAX_WAITING_ASKS) {
      return { denied: "busy" };
    }

    const request: Request = { peer, start, waiting: { approvalId: randomUUID(), abort: new AbortController(), parentRunId } };
    this.requests.set(start.runId, request);
    const timeoutMs = envLimit("MAGE_ASK_APPROVAL_MS", ASK_APPROVAL_MS);
    const requestedAt = Date.now();
    const answer = this.approvals.request({
      approvalId: request.waiting.approvalId,
      gateway: link.name, agentId: chat.agentId, chat: chat.chat, toolCallId: start.runId, tool: "ask_agent", cwd: "", arguments: {},
      ask: {
        asking: { id: addGatewaySuffix(start.callerId, link.name), name: start.callerName },
        asked: { id: start.agent, name: getAgent(start.agent)?.name ?? start.agent },
        message: start.message, ...(start.files?.length && { files: start.files.map(({ name, size }) => ({ name, size })) }),
        runId: start.runId, conversationId: start.conversationId, ...(start.viaRunId && { viaRunId: start.viaRunId }),
        // A conversation of the linked gateway can ask from a run that this computer does not have.
        ...((parentRunId ?? (chat.linked && start.parentRunId)) && { parentRunId: parentRunId ?? start.parentRunId }),
        requestedAt, endsAt: requestedAt + timeoutMs, connected: this.options.connected(peer.key),
      },
      page: undefined, signal: request.waiting.abort.signal, timeoutMs,
    });
    this.touch(request);
    void answer.then((outcome) => this.options.inOrder(peer.key, start.runId, async () => {
      if (this.requests.get(start.runId) !== request) return;
      if (outcome !== "approved") return this.end(request, { denied: outcome });
      // A stop can arrive after the answer and before the run.
      if (request.waiting.abort.signal.aborted) return this.end(request, { denied: "cancelled" });
      if (start.files?.length) {
        request.copying = true;
        this.touch(request);
        this.options.changed(peer.key, start.runId);
        void this.copy(request, userName);
        return;
      }
      try {
        const result = await service.accept(peer, start, userName);
        if (!("ok" in result)) return this.end(request, { denied: "error", ...("error" in result && { error: result.error }) });
      } catch (error) {
        return this.end(request, { denied: "error", error: error instanceof Error ? error.message : String(error) });
      }
      this.started(request);
    })).catch((error: unknown) => console.warn("[agent-runs] Could not answer a linked request", error));
    return { pending: true };
  }

  /** Undefined: no request waits or ended under this ID, so the runs of this computer have the answer. */
  status(peer: string, runId: string, hopLimit?: number): { pending: true; copying?: true } | { denied: AskDenial; error?: string; file?: string } | undefined {
    const ended = this.endedRequests.get(runId);
    if (ended) return ended.peer === peer ? { denied: ended.denied, ...(ended.error && { error: ended.error }), ...(ended.file && { file: ended.file }) } : undefined;
    const request = this.requests.get(runId);
    if (!request || request.peer.key !== peer) return;
    // The run takes the limit that the other gateway applies now, not the one of the request.
    if (hopLimit !== undefined) request.start.hopLimit = hopLimit;
    if (request.copying) return { pending: true, copying: true };
    if (request.reconnected) {
      request.reconnected = false;
      this.approvals.setAskConnected(request.waiting.approvalId, true);
      this.applySwitch(request);
    }
    return { pending: true };
  }

  stop(peer: string, runId: string) {
    const request = this.requests.get(runId);
    if (request?.peer.key === peer) request.waiting.abort.abort();
  }

  /** A turn of a chat on this computer started a conversation on the linked gateway. */
  chat(peer: AgentRunPeer, conversationId: string, turnToken: string) {
    const link = this.options.gateways().find((gateway) => linkedRoomPeerKey(gateway) === peer.key);
    const turn = getDeviceTurns().find(turnToken);
    if (!link || !turn || turn.gateway !== link.name || turn.generation !== link.generation) return;
    this.options.service.linkChat(conversationId, peer.key, { agentId: addGatewaySuffix(turn.agentId, link.name), chat: turn.chat });
  }

  needsOk(runId: string): boolean {
    return [...this.requests.values()].some((request) => !request.copying && this.runsAbove(request).includes(runId));
  }

  /** Removes each card whose run above is no longer live, without a word from the asking gateway. */
  ended(runId: string) {
    for (const request of this.requests.values()) {
      if (request.start.viaRunId === runId) request.waiting.abort.abort();
    }
  }

  connection(peer: string, connected: boolean) {
    for (const request of this.requests.values()) {
      if (request.peer.key !== peer) continue;
      // A lost link ends a copy. The asking gateway fails the request.
      if (request.copying) {
        if (!connected) request.waiting.abort.abort();
        continue;
      }
      // The other gateway can have stopped the request while the link was down, so nothing can allow it yet.
      if (!connected) this.approvals.setAskConnected(request.waiting.approvalId, false);
      request.reconnected = connected;
    }
  }

  /** A switch that the user turned on while the link was down applies now. */
  private applySwitch(request: Request) {
    const link = this.options.gateways().find((gateway) => linkedRoomPeerKey(gateway) === request.peer.key);
    const chat = this.chatOf(request.peer.key, request.start);
    if (link && chat && this.allowed(link, chat)) this.approvals.answer(request.waiting.approvalId, true);
  }

  private chatOf(peer: string, { conversationId, viaRunId }: RemoteStart): (LinkedChat & { linked: boolean }) | undefined {
    const { service } = this.options;
    const conversation = service.conversationById(conversationId);
    // A conversation that this computer keeps has its chat. A link stored for another gateway never applies to it.
    if (conversation && conversation.originGateway === undefined) {
      // A job or webhook has no chat, so no card can show.
      if (!service.askedOn(viaRunId, peer, conversationId) || conversation.source) return;
      const chat = conversation.originConversation === "main" ? "session:durable-main" : `session:${conversation.originConversation}`;
      return { agentId: conversation.originAgentId, chat, linked: false };
    }
    const stored = service.linkedChat(conversationId, peer);
    return stored && { ...stored, linked: true };
  }

  private allowed(link: RemoteGateway, { agentId, chat, linked }: LinkedChat & { linked: boolean }): boolean {
    const settings = this.settings().getChat(deviceChatKey(link, agentId, chat));
    // Full access is a mode of the chat of a linked agent only.
    return settings.askAgents === true || (linked && settings.full);
  }

  private runsAbove({ waiting, start }: Request): string[] {
    const ids: string[] = [];
    let run = this.options.service.runById(waiting.parentRunId ?? start.viaRunId ?? "");
    while (run) {
      ids.push(run.id);
      run = run.parentRunId ? this.options.service.runById(run.parentRunId) : undefined;
    }
    return ids;
  }

  private touch(request: Request) {
    for (const runId of this.runsAbove(request)) this.options.service.touch(runId);
  }

  private end(request: Request, ended: Omit<Ended, "peer">) {
    const above = this.runsAbove(request);
    this.requests.delete(request.start.runId);
    this.endedRequests.set(request.start.runId, { peer: request.peer.key, ...ended });
    for (const runId of above) this.options.service.touch(runId);
    this.options.changed(request.peer.key, request.start.runId);
  }
}
