import { randomUUID } from "node:crypto";
import { addGatewaySuffix } from "@mage/shared/agent-id-wire";
import { envLimit } from "../config/limits.js";
import { getAgent } from "../config/index.js";
import { getDeviceApprovals, MAX_APPROVAL_COMMAND_CHARS, type DeviceApprovals } from "../relay/device-approvals.js";
import { linkedRoomPeerKey } from "../relay/device-link-client.js";
import { deviceAgentKey, deviceChatKey, getDeviceSettingsStore, type DeviceSettingsStore } from "../relay/device-settings.js";
import { getDeviceTurns } from "../relay/device-turns.js";
import type { RemoteGateway } from "../relay/store.js";
import type { AgentRunAcceptance, AgentRunPeer, AgentRunsService, LinkedChat, RemoteStart } from "./agent-runs.js";

/** The user has this long to answer a request. */
const ASK_APPROVAL_MS = 60 * 60_000;
/** Most requests that wait for one link, as for device calls. */
const MAX_WAITING_ASKS = 20;

/** Why a request ended without a run. The asking gateway writes the text for its agent. */
export type AskDenial = "refused" | "timeout" | "cancelled" | "no_chat" | "too_long" | "busy" | "error";

export type AskStartAnswer = AgentRunAcceptance | { pending: true } | { denied: AskDenial };

type Request = {
  peer: AgentRunPeer;
  start: RemoteStart;
  waiting: { approvalId: string; abort: AbortController; parentRunId?: string };
  /** The link came back. The card and a switch wait until the other gateway shows that it still asks. */
  reconnected?: boolean;
};

/**
 * What stays of a request that ended, without its text. It stays until a restart: a repeated ID must never make a second
 * card, and the asking gateway can read the reason late.
 */
type Ended = { peer: string; denied: AskDenial; error?: string };

export type LinkedAskGateOptions = {
  service: AgentRunsService;
  gateways: () => RemoteGateway[];
  connected: (peer: string) => boolean;
  /** The request ended without a run. */
  changed: (peer: string, runId: string) => void;
  /** Runs an operation after the frames of the same run that arrived before it. */
  inOrder: (peer: string, runId: string, operation: () => Promise<void>) => Promise<void>;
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

  constructor(private readonly options: LinkedAskGateOptions) {
    this.approvals = options.approvals ?? getDeviceApprovals();
    this.settings = options.settings ?? getDeviceSettingsStore;
  }

  close() {
    for (const request of this.requests.values()) request.waiting.abort.abort();
    this.requests.clear();
  }

  async start(peer: AgentRunPeer, start: RemoteStart, userName: string): Promise<AskStartAnswer> {
    const known = this.requests.get(start.runId)?.peer.key ?? this.endedRequests.get(start.runId)?.peer;
    if (known) return known === peer.key ? { pending: true } : { refused: true };
    const { service } = this.options;
    const link = this.options.gateways().find((gateway) => linkedRoomPeerKey(gateway) === peer.key);
    if (!link) return { refused: true };
    const refusal = await service.acceptance(peer, start);
    if (refusal) return refusal;
    const parentRunId = await service.parentOf(start);

    const chat = this.chatOf(peer.key, start);
    const settings = this.settings();
    if (!chat) {
      const callerKey = deviceAgentKey(link, addGatewaySuffix(start.callerId, link.name));
      return settings.getAgentFullBackground(callerKey) ? service.accept(peer, start, userName) : { denied: "no_chat" };
    }
    if (this.allowed(link, chat)) return service.accept(peer, start, userName);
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
        message: start.message, runId: start.runId, ...(start.viaRunId && { viaRunId: start.viaRunId }),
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
      try {
        const result = await service.accept(peer, start, userName);
        if (!("ok" in result)) return this.end(request, { denied: "error", ...("error" in result && { error: result.error }) });
      } catch (error) {
        return this.end(request, { denied: "error", error: error instanceof Error ? error.message : String(error) });
      }
      // The run has the request now.
      const above = this.runsAbove(request);
      this.requests.delete(start.runId);
      for (const runId of above) service.touch(runId);
    })).catch((error: unknown) => console.warn("[agent-runs] Could not answer a linked request", error));
    return { pending: true };
  }

  /** Undefined: no request waits or ended under this ID, so the runs of this computer have the answer. */
  status(peer: string, runId: string, hopLimit?: number): { pending: true } | { denied: AskDenial; error?: string } | undefined {
    const ended = this.endedRequests.get(runId);
    if (ended) return ended.peer === peer ? { denied: ended.denied, ...(ended.error && { error: ended.error }) } : undefined;
    const request = this.requests.get(runId);
    if (!request || request.peer.key !== peer) return;
    // The run takes the limit that the other gateway applies now, not the one of the request.
    if (hopLimit !== undefined) request.start.hopLimit = hopLimit;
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
    return [...this.requests.values()].some((request) => this.runsAbove(request).includes(runId));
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
      if (!service.askedOn(viaRunId, peer, conversationId)) return;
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
