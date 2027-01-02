import type { PrivateTurn } from "../durable-mode/questions.js";
import { matchesName, nameWords } from "@mage/shared/name-match";
import type { ChatSearchItem } from "@mage/shared";
import { platformName } from "@mage/shared/branding";
import { assertCliRuntimeRun } from "../agent-management/cli-runtimes.js";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT, withAbortSignal, type Context } from "@earendil-works/chord/context";
import {
  AgentDoc, CompactionTask, configure, createRegistry, defineExtension, GenerationTask, Harness, hook, InboxDoc, LiveDoc, ProviderDoc,
  type AgentChange, type Conversation, type ConversationCreateOptions, type ConversationId, type ConversationView, type Cursor, type EntryDraft, type EntryId, type EntryRecord, type Extension, type HookApi, type LiveState, type SettledSubmissionRecord, type Submission, type SubmissionId, type TaskId, type Tx,
} from "@earendil-works/pi-durable";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { type AgentConversationSource, type RoomRunTrace, type Schedule,
  DEFAULT_RETRY_BASE_DELAY_SECONDS, DEFAULT_RETRY_MAX_ATTEMPTS, DURABLE_MAIN_SESSION_ID, channelWorkspace, isPiSdk, resolveQueueMode, runFailureMessage, type AgentConfig, type GatewayConfig, type AgentContextDetails, type AgentMemory, type FeedItem, type FeedTrigger, type FeedWindow, type FileAttachment, type FullHistoryMessage,
  type ChannelAdmission, type TurnOutcome, type ChannelCommand, type ChannelCommandResult, type ChannelIngress, type DmChannelInput, type ChannelMessageInput, type ChannelMessage, type ChannelHistoryResult, type JobTickInput, type JobTickResult, type WebhookAdmission, type WebhookInput, type DurableStopResult, type HistoryViewMode, type RunAgentResult, type SimpleHistoryMessage, type StreamEvent, type WsActiveTurnSnapshot, type WsServerMessage,
  type InTurnMode, type ExtensionInput, type ExtensionInputResult, type PrivateThreadOptions, type PrivateThreadHistory, type PrivateThreadHistoryOptions, type SubagentReportInput, type SubagentReportResult, type FeedHit,
  type ChatAnswer,
  type PrivateThreadScope,
} from "@mage/shared";
import { drawingText } from "@mage/shared/ui-drawing";
import { plainText } from "@mage/shared/plain-text";
import { CONFIG_DIR, getAgent, loadConfig, resolveWorkspaceDir } from "../config/index.js";
import { durableAgentEligible, durableModeFor } from "../durable-mode/resolve.js";
import { failedLogin, isSafeModelAccessError } from "../desktop/model-auth.js";
import { messageText, oneLine } from "../history/condense.js";
import { buildHandoff } from "../history/handoff.js";
import { legacyTranscript } from "../history/legacy-transcript.js";
import { generateSessionTitle } from "../maintenance/session-auto-title.js";
import { readToolLabels } from "../maintenance/tool-labels.js";
import { historyPage } from "../history/page.js";
import { reportExtensionWork } from "../agents/active-turns.js";
import { logError, logWarn } from "../logging.js";
import { notifyProviderQuota } from "../agents/quota-notification.js";
import type { OpsMetrics } from "../server/ops-metrics.js";
import { appendAttachmentContext, buildDocumentAttachmentContext, getAttachmentFilename, isImageAttachment, normalizeInboundAttachment, normalizeInboundAttachments } from "../sdk/attachments.js";
import { createDurableModels, type DurableModelsFactory } from "./models.js";
import { IMAGE_DIMENSIONS_REJECTION } from "../provider-bad-request.js";
import { runtimeFailureMessage } from "./runtime-failure.js";
import { leadAgent, leadDefaultOf } from "../agent-management/lead-models.js";
import { contextDetails } from "./context-details.js";
import { cliSessionCeiling, noteGatewayRequest, preventRuntimeReplay, RuntimeDoc, type RuntimeLiveTools } from "./runtime.js";
import { COMPACTION_MEMORY_CHARS, compactionInputCeiling, createMainCompactionSettings, keptLoadedTools, summarizeCompaction } from "./compaction.js";

import { hasDrawnBlock, DurableAttachmentError, ThreadError, type DurableWebInput, type WebSender } from "./contract.js";
import type { GatewayExtensionContext } from "../extensions/context.js";
import { getBuiltInExtensionRegistrations, isExtensionLoaded } from "../extensions/registry.js";
import { requireActorExecution, userMayReadTeamRuns, type ExtensionRuntime } from "../extensions/runtime.js";
import { closeKey, feedDetail, feedItems, feedSearch, isFeedMessage, searchFeedMessages, settledActivityText, subagentReportAsUser } from "./feed-projection.js";
import { getMcpAppView } from "../mcp-apps/capture.js";
import { continueStoppedRun, DurableFeed, emptyFeedWindow, entryId, observeFeed, runIdFor, type FeedSelector } from "./feed.js";
import { createReplyReview, draftDigest, WITHHELD_REPLY } from "./review.js";
import { abortWithoutFallback, durableFailureKind, fallbackOriginalInputs, getModelPolicy, originalFallbackInput, readFallbackStatus, reserveFallback, setModelPolicy, settleFallback } from "./fallback.js";
import { durableExecutionEnv, durableReportEnv } from "./env.js";
import { DurableSandboxPool } from "./sandbox/pool.js";
import { activityInstructions, askAgentsBlock, durableInstructions, durablePromptContributions } from "./prompt.js";
import { ensureWorkspaceFiles } from "../agents/workspace.js";
import { buildRuntimeSystemPrompt } from "../sdk/system-prompt.js";
import { turnPlanTools } from "./turn-plan.js";
import { MemoryKeeper, type KeeperOptions, type ReadOpenQuestions, type TeamOutcomes } from "./keeper.js";
import { packTeamOutcomes } from "./team-outcomes.js";
import { createMemoryTools, runMemoryTool, type KeeperRunArgs, type MemoryAccess } from "./memory-tools.js";
import { editTopic, emptyMemory, MemoryDoc, putThreadDigest, recordMemorySource, renderMemory, setLoopClosed, threadDigest, type Topic, recentClosed, CLOSED_MS, type ClosedTopic, changeLoop, type LoopChange } from "./memory.js";
import { durableHistoryIds, durableSessionHistory, type ReadableConversation } from "./session-history.js";
import type { ContainerExecutionEnv } from "./sandbox/container-env.js";
import { createDurableTools, DurableAccessDenied, ThreadScopeRefused } from "./tools.js";
import { inputsFromRequester, isHumanInput, requesterOwner } from "./requester.js";
import { ChildDigestEntry, ChildInputEntry, ChildSeedEntry, closeRequested, type BackgroundChild, type MainIdentityMap, FailureNoteEntry, type FailureNoteData, InputEntry, AbortedRuns, AnsweredDoc, RuntimeStoppedEntry, isPrivateThread, MainMap, ReviewDoc, ThreadMap, ThreadNoteEntry, ThreadSeedEntry, type ThreadRecord, type ThreadSummary, type SharedParent, type SharedParentRef, type GroupDigestLink, type ThreadNoteData, type StoredSubagentReport } from "./state.js";
import { describeThread, digestLine, firstLine, SURFACE_THREAD_IDLE_MS, summarizeInput, summarizeThread, threadMessages, threadOrder, threadPreview, threadRef, updateSummary } from "./threads.js";
import { ignoreDurableStore, prepareDurableStore } from "./store-path.js";
import { DeliveryQueue, type DeliveryFixture } from "./outbox.js";
import { RoomConversations, type RoomDelivery } from "./rooms.js";
import type { ReceiptLedger } from "./receipt-ledger.js";
import type { MaintenancePause } from "../durable-mode/maintenance.js";
import { channelHistoryContext } from "./channel-history.js";
import { mayDeliverToRoom, sharedParentKey, sharedPlaceEligible, type RoomDeliveryRoute, type SharedDeliveryRoute } from "./delivery.js";
import type { RoomMembership, RoomStore } from "../rooms/store.js";

import { handoffTranscript } from "./background.js";
import { teamRunAgent, teamRunOwner } from "./team-run-owner.js";
import type { AdditionPlace, AgentChildOutcome, AgentReportAdmission, AgentReportDelivery, AgentRunsService, AgentRunTargetHost, AskToolInput, ChatTurn } from "./agent-runs.js";
import { localUserName } from "../local-user/profile.js";

const CHILD_DIGEST_CHARS = 500;
const context = BACKGROUND_CONTEXT;
const BACKGROUND_POLL_MS = 100;
const REVIEW_WINDOW_OPEN = Symbol("review window open");
const toolSearch = createToolSearchExtension();
const routingWarnings = new Set<string>();

function inLane<Key, Result>(lanes: Map<Key, Promise<void>>, key: Key, operation: () => Promise<Result>) {
  const result = (lanes.get(key) ?? Promise.resolve()).then(operation);
  const tail = result.then(() => undefined, () => undefined);
  lanes.set(key, tail);
  void tail.then(() => {
    if (lanes.get(key) === tail) lanes.delete(key);
  });
  return result;
}

/** When the newest reply of Main and of each open thread started, also while its run goes on. */
/** One open thread of an agent, as the sidebar lists show it. */
function openThread({ id, thread, activity }: {
  id: string; thread: ThreadRecord; activity: Awaited<ReturnType<DurableFeed["activity"]>>;
}) {
  return {
    id,
    title: thread.title ?? (thread.summary?.title || "New thread"),
    lastActivityAt: thread.lastActivityAt ?? activity.lastMessageAt ?? thread.createdAt,
    running: activity.running,
    finishedReply: activity.finishedReply,
    lastMessage: {
      ...(activity.excerpt && { excerpt: activity.excerpt }),
      ...(activity.excerpt && activity.ownExcerpt && { ownExcerpt: true as const }),
      ...(activity.wholeExcerpt && { wholeExcerpt: true as const }),
    },
  };
}

function responseTimes({ mainActivity, threadActivities }: {
  mainActivity: { lastResponseAt: number };
  threadActivities: { id: string; activity: { lastResponseAt: number } }[];
}) {
  return {
    main: mainActivity.lastResponseAt,
    threads: Object.fromEntries(threadActivities.map(({ id, activity }) => [id, activity.lastResponseAt])),
  };
}

function primaryModel(agent: AgentConfig) {
  return { provider: isPiSdk(agent.sdk) ? agent.model.provider : agent.sdk, modelId: agent.model.model };
}

function threadNote(requestId: string, note: Omit<ThreadNoteData, "timestamp">) {
  const timestamp = Date.now();
  const content = `[${note.group ? "group DM thread" : "thread"} ${JSON.stringify(note.title)} closed] ${note.note}`;
  return {
    type: "write" as const, requestId,
    entry: { kind: ThreadNoteEntry.kind, data: { ...note, timestamp }, model: [{ role: "user" as const, content, timestamp }] },
  };
}

async function hasWork(tx: Tx, id: ConversationId) {
  return Boolean((await tx.doc(LiveDoc, id)).run) || (await tx.doc(InboxDoc, id)).items.some(({ mode }) => mode !== "write");
}

function surfaceThreadKey(ingress: ChannelIngress) {
  const workspace = channelWorkspace(ingress);
  return `sthread:${ingress.surface}:${workspace}:${ingress.channel}:${ingress.thread}`;
}

function findSurfaceThread(threads: Record<string, ThreadRecord>, owner: string, key: string, room?: RoomMembership, parent?: SharedParentRef) {
  return Object.entries(threads).find(([, thread]) => thread.deletedAt === undefined && thread.owner === owner && thread.surfaceKey === key &&
    thread.roomId === room?.roomId && thread.membershipGeneration === room?.generation && thread.parent?.id === parent?.id);
}

function threadCloseDue(thread: ThreadRecord, now: number) {
  const requested = closeRequested(thread);
  if ((!thread.surfaceKey && !requested) || thread.deletedAt !== undefined) return false;
  if (thread.closed) return thread.digestedGeneration !== thread.generation;
  return requested || (thread.lastActivityAt !== undefined && now - thread.lastActivityAt >= SURFACE_THREAD_IDLE_MS);
}

function nextThreadOrder(threads: Record<string, ThreadRecord>, owner: string, now: number) {
  return Object.values(threads).reduce((order, thread) =>
    isPrivateThread(thread, owner) && !thread.closed ? Math.max(order, threadOrder(thread) + 1) : order, now);
}
export type DurableHostOptions = {
  createModels?: DurableModelsFactory;
  afterMainCommit?: () => void | Promise<void>;
  /** Test fixture: runs after an input commit and its producer pin, before the admission returns. */
  afterInputCommit?: () => void | Promise<void>;
  /** Test fixture for classified calls before Durable commits a partial. */
  runtimeTraceFixture?: { partialIntervalMs: number; onClassified(): void };
  beforeRoomCommit?: (delivery: RoomDelivery, signal: AbortSignal) => void | Promise<void>;
  beforeRoomFanout?: (scope: Omit<RoomDelivery, "lastSeq">, signal: AbortSignal) => void | Promise<void>;
  afterBackupAgentSnapshots?: (signal: AbortSignal) => void | Promise<void>;
  backupPauseMs?: number;
  afterRoomCommit?: (delivery: RoomDelivery, signal: AbortSignal) => void | Promise<void>;
  afterChildSettlement?: () => void | Promise<void>;
  afterThreadArchive?: () => void | Promise<void>;
  afterThreadNote?: () => void | Promise<void>;
  now?: () => number;
  threadSweepIntervalMs?: number;
  fixture?: { extension: Extension; invisibleTools?: readonly string[] };
  wakeDelivery?: () => void;
  onActivity?: (owner: string) => void;
  /** A reply of Main or of a private thread settled. */
  onPrivateReply?: (reply: { userId: string; threadId: string | null; replyKey: string; read(): Promise<PrivateTurn | undefined> }) => void;
  /** A person answered the block of a reply of Main or of a private thread. It does not throw. */
  onAnswer?: (answer: { userId: string; threadId: string | null; reply: { message: string; at: number } }) => Promise<void>;
  /** The questions that this agent already asks in the chats of a memory audience. */
  openQuestions?: ReadOpenQuestions;
  deliveryFixture?: DeliveryFixture;
  receipts?: ReceiptLedger;
  maintenance?: MaintenancePause;
  keeper?: KeeperOptions;
  onTurnStopped?: (agentId: string, conversationId: ConversationId, turnRunId: string) => void | Promise<void>;
  agentRuns?: AgentRunsService;
};

/** A Durable chat the old client lists after a rollback. It carries the fields of a legacy session row. */
export type ReadOnlyChat = {
  sessionId: string;
  title: string;
  createdAt: number;
  lastActivity: number;
  messageCount: number;
  firstUserMessage: string;
};
type WebSubmission = DurableWebInput & { threadId?: string; subagent?: StoredSubagentReport; extension?: true; agent?: { id: string; for?: string }; trigger?: FeedTrigger };
type Admission = {
  surface: "web";
  sender: WebSender;
  text: string;
  requestId: string;
  attachments?: FileAttachment[];
  answer?: ChatAnswer;
  deviceTurnToken?: string;
  subagent?: StoredSubagentReport;
  extension?: true;
  agent?: { id: string; for?: string };
  trigger?: FeedTrigger;
} | DmChannelInput | RoomThreadAdmission | SharedChannelAdmission;
type ReadSharedHistory = (notBefore: number, after?: ChannelMessage) => Promise<ChannelHistoryResult | undefined>;
type SharedChannelAdmission = ChannelMessageInput & {
  delivery: SharedDeliveryRoute;
  history?: {
    first: ChannelMessage;
    read: ReadSharedHistory;
  };
};
type RoomThreadAdmission = ChannelMessageInput & {
  delivery: RoomDeliveryRoute;
  notBefore: number;
  readHistory(after?: ChannelMessage): Promise<ChannelHistoryResult | undefined>;
  attachments?: never;
  attachmentPreview?: never;
};
const CHANNEL_NO_LONGER_ELIGIBLE = Symbol("channel-no-longer-eligible");
type ChildAdmission = {
  schedule?: Schedule;
  noTrace?: boolean;
  scope: { owner: string; teamParent?: never; teamOwner?: never } | { owner?: never; teamParent: string; teamOwner?: never }
    | { owner?: never; teamParent?: never; teamOwner: string };
  kind: BackgroundChild["kind"];
  name: string;
  key: string;
  text: string;
  deliveryId?: string;
  signal?: AbortSignal;
  onCommitted?: () => void | Promise<void>;
  requestId?: string;
  noSeed?: boolean;
  /** The agent that asks, for an agent run. */
  caller?: string;
};

export type AgentCallerContext = Pick<AskToolInput, "owner" | "userName" | "caller">;

/** One memory document with its open loops. `teamParent` is `teamjob:<id>` or `hook:<name>`, `name` its job or webhook. */
/** A thread as the place of an open loop. No thread list shows a hidden one. */
export type LoopThread = { id: string; title: string; hidden?: true };

export type LoopMemory = { key: string; roomId?: string; teamParent?: string; name?: string; topics: readonly Topic[]; closed: readonly ClosedTopic[] };

/** The size of the text that opens a new CLI session, in characters. */
const SEED_MAX_CHARS = 150_000;

/** A turn failure that the feed already shows as a failure note. */
class NotedFailure extends Error {}

export class DurableHost {
  readonly deliveries: DeliveryQueue;
  private readonly feed: DurableFeed;
  private readonly keeper: MemoryKeeper;
  private readonly rooms?: RoomConversations;
  private readonly settlingChildren = new Map<Submission["id"], Promise<RunAgentResult>>();
  private readonly waitingDigests = new Set<string>();
  private readonly childKeys = new Map<ConversationId, string>();
  private readonly childKinds = new Map<ConversationId, BackgroundChild["kind"]>();
  private readonly teamScopes = new Map<ConversationId, { key: string; parentId: ConversationId }>();
  private readonly titlingThreads = new Set<string>();
  private readonly threadIds = new Map<ConversationId, string>();
  private readonly sharedAdmissions = new Map<string, Promise<void>>();
  private readonly sharedScopes = new Map<ConversationId, { key: string; parent: SharedParent }>();
  private readonly mainIds = new Set<ConversationId>();
  private readonly deviceTurnTokens = new Map<ConversationId, string>();
  private readonly mainWaiters = new Map<string, Set<(id: ConversationId) => void>>();
  private readonly admissions = new Map<ConversationId, Promise<void>>();
  private readonly conversationMutations = new Map<ConversationId, Promise<void>>();
  private readonly roomReportAdmissions = new Map<string, Promise<void>>();
  private readonly listeners = new Map<string, Set<(event: WsServerMessage) => void>>();
  private readonly liveRuntimeTools = new Map<ConversationId, RuntimeLiveTools>();
  private readonly feedListeners = new Map<ConversationId, Set<(revokedCloseKey?: string) => void>>();
  private threadSweepTimer?: ReturnType<typeof setInterval>;
  private threadSweep?: Promise<void>;
  private activeWorkSync?: Promise<void>;
  private activeWorkPending = false;
  private activeWorkTimer?: ReturnType<typeof setInterval>;
  private activeWorkClosed = false;
  /** The database that this open host uses. It stays the same until the host closes. */
  store!: string;
  private get activeWorkKey() { return `durable:${this.agent.id}`; }
  private readonly activeWorkStartedAt = new Map<string, string>();

  private constructor(
    private readonly harness: Harness,
    storage: Awaited<ReturnType<typeof openNodeSqliteStorage>>,
    private readonly models: Awaited<ReturnType<DurableModelsFactory>>,
    private readonly agent: AgentConfig,
    private readonly runtime: ExtensionRuntime,
    private readonly providerConversations: Map<string, ConversationId>,
    private readonly owners: Map<ConversationId, string>,
    private readonly tools: ReturnType<typeof createDurableTools>,
    private readonly boundary: Extension,
    private readonly codemode: ReturnType<typeof createCodemodeExtension>,
    private readonly sandbox: CodemodeSandbox,
    private readonly containerPool: DurableSandboxPool,
    private readonly review: ReturnType<typeof createReplyReview>,
    private readonly memoryTools: Extension,
    private readonly options: DurableHostOptions,
    private readonly roomStore?: RoomStore,
    private readonly channels?: GatewayExtensionContext,
  ) {
    this.deliveries = new DeliveryQueue(harness, agent.id, async (conversation, submission) => {
      const status = await submission.status(context);
      if (status.status === "queued" || status.status === "placed") return "waiting";
      const result = await this.effectiveSettlement(conversation, status, false);
      if (!result) return "waiting";
      if (result.status === "unanswered") {
        if (result.reason !== "aborted") await this.recordFailure(conversation, submission.id, result);
        return undefined;
      }
      if (result.type === "write") return undefined;
      const answer = await this.publicAnswer(conversation, result.answer);
      if (answer?.text) return result.answer;
    }, async (conversation, id) => {
      const answer = await this.publicAnswer(conversation, id);
      if (answer?.text) return { text: answer.text, plan: await this.feed.answerPlan(conversation, id) };
    }, (conversation, id) => this.feed.answerFiles(conversation, id), (id) => this.refreshFeed(id), options.deliveryFixture, roomStore, options.receipts, options.maintenance);
    this.feed = new DurableFeed(harness, agent, (selected) => {
      const names = tools.invisibleNames(selected);
      for (const name of options.fixture?.invisibleTools ?? []) names.add(name);
      return names;
    }, (conversation, callId) => {
      const owner = this.rooms?.sessionRef(conversation.id) ? undefined : this.owners.get(conversation.id);
      if (owner === undefined) return;
      return getMcpAppView({ agentId: agent.id, sessionId: this.sessionRef(conversation.id), userId: owner === "local" ? undefined : owner }, callId);
    }, this.deliveries, storage, ({ id }) => this.liveRuntimeTools.get(id));
    this.keeper = new MemoryKeeper(harness, this.feed, models, agent.id,
      { ...options.keeper, now: options.keeper?.now ?? (() => this.now()) }, (key, id) =>
      this.threadIds.has(id) && this.rooms?.sessionRef(id) === key && this.rooms.mayRun(id) === true,
      (owner, since, maxBytes) => this.readTeamOutcomes(owner, since, maxBytes), options.openQuestions);
    if (roomStore) this.rooms = new RoomConversations(harness, roomStore, agent.id, {
      active: () => durableAgentEligible(getAgent(agent.id)),
      name: () => (getAgent(agent.id) ?? agent).name,
      fallbackReport: (input, reason) => this.fallbackRoomReport(input, reason),
      reviewWindowOpen: review.reviewWindowOpen,
      waitForReviewWindow: review.waitForReviewWindow,
      handoffMaxChars: () => {
        const current = getAgent(agent.id) ?? agent;
        const fallback = isPiSdk(current.sdk) && current.fallback_model;
        return this.handoffMaxChars(primaryModel(current),
          fallback ? { provider: fallback.provider, modelId: fallback.model } : undefined);
      },
      register: async (id, owner) => {
        this.owners.set(id, owner);
        await this.registerProviderSession(id);
      },
      mutate: (id, action) => this.mutateConversation(id, action),
      configure: async ({ id }, useStoredInstructions) => {
        const stored = useStoredInstructions ? (await this.harness.snapshot(AgentDoc, id, context))?.instructions ?? null : undefined;
        const { change, primary, fallback } = await this.configureFor(id, stored);
        return async (tx) => {
          await configure(tx, id, change);
          await setModelPolicy(tx, id, primary, fallback);
        };
      },
      restore: async (conversation, mirror) => {
        const [current, live] = await Promise.all([
          this.harness.snapshot(AgentDoc, conversation.id, context),
          this.harness.snapshot(LiveDoc, conversation.id, context),
        ]);
        // Already-admitted mirror work has a persisted prompt. Startup can recover it while its host is offline.
        const { change, primary, fallback } = await this.configureFor(conversation.id, mirror ? current?.instructions ?? null : undefined, false);
        await conversation.configure({
          ...change, model: current?.model ?? change.model,
          instructions: live?.run ? current?.instructions ?? change.instructions : change.instructions,
        }, context);
        // The stored hash must describe the prompt that a waiting turn gets.
        if (!live?.run) await this.harness.commit((tx) => setModelPolicy(tx, conversation.id, primary, fallback), context);
      },
      answer: async (conversation, id) => {
        const answer = await this.publicAnswer(conversation, id);
        if (!answer?.text) return answer;
        const detail = await this.feed.answerDetail(conversation, id);
        return { ...answer, toolCalls: detail?.toolCalls.length,
          ...((detail?.reasoning.length || detail?.toolCalls.length) && { hasTrace: true as const }) };
      },
      failure: (conversation, id, result) => this.recordFailure(conversation, id, result),
      enqueue: (tx, conversationId, id, routes) => {
        const result = this.deliveries.enqueue(tx, conversationId, id, routes, this.now());
        void result.then(() => queueMicrotask(() => this.scheduleActiveWorkSync()));
        return result;
      },
      beforeFanout: options.beforeRoomFanout,
      beforeCommit: options.beforeRoomCommit,
      afterCommit: options.afterRoomCommit,
    }, options.maintenance);
  }

  async roomWatermarks() {
    return await this.rooms?.watermarks() ?? [];
  }

  static async open(home: string, agent: AgentConfig, runtime: ExtensionRuntime, metrics: OpsMetrics, options: DurableHostOptions, rooms?: RoomStore, channels?: GatewayExtensionContext) {
    if (isPiSdk(agent.sdk) && !agent.model.provider) throw new Error("Durable requires model.provider to be set.");
    let harness: Harness | undefined;
    let host: DurableHost | undefined;
    const providerConversations = new Map<string, ConversationId>();
    const turnOf = async (sessionId: string | undefined) => {
      const id = sessionId && providerConversations.get(sessionId);
      if (!harness || !id) return;
      const { primary } = await getModelPolicy(harness, id);
      // Only a model of a project pins its turn. Every other conversation follows its agent.
      return primary?.lead?.model && { runtime: primary.lead.model.runtime ?? null, modelId: primary.modelId };
    };
    const models = await (options.createModels ?? createDurableModels)(agent, async (sessionId) => {
      const id = sessionId && providerConversations.get(sessionId);
      if (harness && id) {
        if ((host?.rooms?.mayRun(id) ?? host?.teamMayRun(id) ?? host?.sharedMayRun(id)) === false) throw new DurableAccessDenied();
        await host?.checkConversationScope(id);
        const [policy] = await Promise.all([getModelPolicy(harness, id), preventRuntimeReplay(harness, id)]);
        await noteGatewayRequest(harness, id);
        return policy;
      }
    }, Object.assign(async (sessionId: string | undefined) => {
      const id = sessionId && providerConversations.get(sessionId);
      if (!host || !harness || !id) throw new DurableAccessDenied();
      const { agent, config, principal } = await host.tools.authority(id);
      const conversation = await harness.conversation(id, context);
      const threadId = host.threadIds.get(id);
      const thread = threadId === undefined ? undefined : (await harness.snapshot(ThreadMap, context))?.threads[threadId];
      const forkedAt = thread?.forkedAt;
      if (!conversation) throw new DurableAccessDenied();
      const captureToolViews = host.rooms?.mayRun(id) === undefined && host.owners.has(id);
      const owner = host.owners.get(id);
      const ref = await host.reportConversationRef(id);
      const env = durableReportEnv(agent.id, owner && ref ? { owner, ref } : undefined);
      const opened = host;
      const inRoom = host.rooms?.mayRun(id) !== undefined;
      const renewable = owner !== undefined && !host.sharedScopes.has(id) &&
        (inRoom || host.mainIds.has(id) || isPrivateThread(thread, owner));
      // A room's own conversations share the room feed, which shows no per-agent seam.
      const seam = !host.rooms?.opens(id);
      return {
        agent, config, principal, conversation, harness, forkedAt, renewable, seam, captureToolViews, tools: host.tools, env,
        instructions: (await getModelPolicy(harness, id)).primary?.instructions,
        onTraceClassified: options.runtimeTraceFixture?.onClassified,
        registerLiveTools(state: RuntimeLiveTools) {
          opened.liveRuntimeTools.set(id, state);
          return {
            refresh: () => {
              if (opened.liveRuntimeTools.get(id) === state) opened.refreshFeed(id);
            },
            close: () => {
              if (opened.liveRuntimeTools.get(id) !== state) return;
              opened.liveRuntimeTools.delete(id);
              if (state.progress.size) opened.refreshFeed(id);
            },
          };
        },
        handoff: (before: EntryId) => opened.cliSessionSeed(conversation, id, before),
      };
    }, { turnOf }));
    const compactionSettings = createMainCompactionSettings(models);
    const store = await prepareDurableStore(home, agent);
    await fs.mkdir(path.dirname(store), { recursive: true, mode: 0o700 });
    await ignoreDurableStore(path.dirname(store));
    const storage = await openNodeSqliteStorage(store);
    const registry = createRegistry();
    const owners = new Map<ConversationId, string>();
    const memoryTools = createMemoryTools((id) => host?.memoryKey(id), async (id, args) => {
      if (!host) throw new Error("Durable host is not open.");
      return host.runMemoryKeeper(id, args);
    });
    const conversationContainer = (id: ConversationId, { agent, config, principal, roomProject, project }: Awaited<ReturnType<ReturnType<typeof createDurableTools>["authority"]>>) =>
      containerPool.environment(id, agent, config, {
        conversationFiles: principal.conversationFiles.hostPath,
        userId: principal.userId,
        roomFiles: roomProject?.filesPath,
        project,
      });
    const tools = createDurableTools(agent.id, runtime, registry, (id) => owners.get(id),
      (id) => host?.sessionRef(id) ?? DURABLE_MAIN_SESSION_ID,
      (id) => host?.childKeys.has(id) ?? false,
      (id) => host?.mainIds.has(id) === true || (host?.threadIds.has(id) === true && !host.sharedScopes.has(id)),
      (id) => host?.deviceTurnTokens.get(id),
      (id) => host?.rooms?.mayRun(id),
      () => metrics.increment("interrupted_tool_calls", agent.id), async (id, args, background) => {
        if (!host) throw new Error("Durable host is not open.");
        return host.sessionHistory(id, args, background);
      }, rooms, (id) => host?.teamMayRun(id) ?? host?.sharedMayRun(id), async (id) => host?.runHasNonHumanInput(id) ?? false,
      async (id) => host?.reportConversationRef(id), async (id): Promise<ContainerExecutionEnv | undefined> => {
        const access = await tools.authority(id);
        if (access.agent.sandbox?.enabled) return conversationContainer(id, access);
      }, async (id, name, args) => {
        if (!host) throw new Error("Durable host is not open.");
        return host.memoryToolCall(id, name, args);
      }, async (id, args, callId, signal, fileAccess) => {
        const service = options.agentRuns;
        const ctx = await host?.agentCallerContext(id);
        if (!service || !ctx) return { isError: true, error: "Tool is no longer available." };
        return service.execute({ callerAgentId: agent.id, owner: ctx.owner, userName: ctx.userName,
          toolCallId: callId, args, caller: ctx.caller, signal, fileAccess });
      }, async (id) => host?.askableAgents(id), async (id) => host?.askedBy(id), async (id) => {
        const sessionKey = host?.agentRunSessionKeyOf(id);
        return sessionKey === undefined ? undefined : options.agentRuns?.replyTarget(sessionKey, agent.id);
      }, async (id, args) => {
        if (!host) throw new Error("Durable host is not open.");
        return host.threadCloseTool(id, args);
      }, async (id) => host?.rooms?.requester(id), async (id) => host?.openLoopsReader(id),
      (id) => host?.rooms?.ownerHistoryOffered(id) === true, async (id, next) => host?.turnScope(id, next),
      async (id) => host?.toolTurn(id));
    const review = createReplyReview(agent, runtime, tools.authority, tools.invisibleNames, () => {
      if (!harness) throw new Error("Durable host is not open.");
      return harness;
    });
    const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });
    const containerPool = new DurableSandboxPool(home, agent.id);
    const codemode = createCodemodeExtension({ sandbox, models: false });
    registry.install(codemode);
    const boundary = defineExtension({
      name: "mage-run-boundary",
      hooks: [hook(GenerationTask, {
        async afterRun(run, api, context) {
          host?.noteTurn(api.conversationId, run.last);
          await host?.rooms?.finishTurn(api.conversationId);
          const inbox = await api.snapshot(InboxDoc, api.conversationId, context);
          if ((host?.rooms?.mayRun(api.conversationId) ?? host?.sharedMayRun(api.conversationId)) !== false && inbox?.items.some(({ mode }) => mode !== "write")) {
            await host?.configureQueuedRun(api.conversationId);
          }
          host?.scheduleActiveWorkSync();
          return undefined;
        },
      }), hook(CompactionTask, {
        async beforeCompact(compaction, api, context) {
          const summary = await summarizeCompaction(compaction, api, context, async () => {
            const selected = (await api.snapshot(AgentDoc, api.conversationId, context))?.extensions;
            const names = tools.invisibleNames(Array.isArray(selected) ? selected : []);
            for (const name of options.fixture?.invisibleTools ?? []) names.add(name);
            return names;
          }, async () => {
            const key = host?.memoryKey(api.conversationId);
            if (key === undefined) return;
            const memory = await api.snapshot(MemoryDoc, key, context);
            return memory && renderMemory(memory, COMPACTION_MEMORY_CHARS);
          });
          if (compaction.reason === "threshold" || compaction.reason === "overflow") {
            try {
              await host?.pruneLoadedTools(compaction.firstKept, api, context);
            } catch (error) {
              logWarn("Durable compaction tool prune failed", {
                agentId: agent.id, conversationId: api.conversationId, reason: compaction.reason,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
          return summary;
        },
      })],
    });
    registry.install(boundary);
    registry.install(review.extension);
    registry.install(memoryTools);
    registry.install(turnPlanTools);
    registry.install(CodingTools);
    registry.install(toolSearch);
    registry.install(tools.gate);
    if (options.fixture) registry.install(options.fixture.extension);
    try {
      harness = await Harness.open(storage, {
        models,
        registry,
        async env({ conversationId }) {
          const access = await tools.authority(conversationId);
          const { agent, config } = access;
          if (agent.sandbox?.enabled) return conversationContainer(conversationId, access);
          const owner = owners.get(conversationId);
          const ref = await host?.reportConversationRef(conversationId);
          return durableExecutionEnv(agent, config, owner && ref ? { owner, ref } : undefined);
        },
        settings() {
          const current = getAgent(agent.id) ?? agent;
          return {
            compaction: isPiSdk(current.sdk) ? compactionSettings : { enabled: false },
            steeringMode: "all", followUpMode: "all",
            ...(options.runtimeTraceFixture && { progress: { partialIntervalMs: options.runtimeTraceFixture.partialIntervalMs } }),
            ...(current.sandbox?.env?.PI_CACHE_RETENTION === "long" && { stream: { cacheRetention: "long" } }),
            // Pi Durable has no retry setting for one conversation, and a conversation of an agent on a CLI can run on a
            // gateway model. A CLI turn still runs one time: its dispatch guard refuses a second one.
            retry: {
              maxRetries: (current.retryMaxAttempts ?? DEFAULT_RETRY_MAX_ATTEMPTS) - 1,
              baseDelayMs: Math.round((current.retryBaseDelay ?? DEFAULT_RETRY_BASE_DELAY_SECONDS) * 1000),
            },
          };
        },
      }, context);
      host = new DurableHost(harness, storage, models, agent, runtime, providerConversations, owners, tools, boundary, codemode, sandbox, containerPool, review, memoryTools, options, rooms, channels);
      host.store = store;
      await host.resume();
      host.threadSweepTimer = setInterval(() => host?.wakeThreadSweep(), options.threadSweepIntervalMs ?? 60_000).unref();
      return host;
    } catch (error) {
      if (host) await host.close();
      else {
        if (harness) await harness.close(context);
        else await storage.close(context);
        await Promise.all([sandbox.close(), containerPool.close()]);
      }
      throw error;
    }
  }

  private noteTurn(id: ConversationId, last: EntryId) {
    // Web room threads do not feed the room's Memory.
    if (this.threadIds.has(id) || this.childKeys.has(id) || this.rooms?.isThread(id)) return;
    const key = this.memoryKey(id);
    if (key !== undefined) this.keeper.noteTurn(key, id, last);
  }

  /** Memory and earlier messages, with ids, to open a new CLI session partway through a conversation. */
  private async cliSessionSeed(conversation: Conversation, id: ConversationId, before: EntryId) {
    const transcript = this.rooms?.opens(id)
      ? await this.rooms.renewalTranscript(conversation, id, before)
      : handoffTranscript((await this.feed.read(conversation)).records).filter((entry) => Number(entry.id.slice(2)) < before);
    if (!transcript) return { text: "", indexed: 0 };
    const key = this.memoryKey(id);
    const memory = key === undefined ? undefined : await this.harness.snapshot(MemoryDoc, key, context);
    const memoryText = memory && renderMemory(memory, COMPACTION_MEMORY_CHARS);
    const { text, indexed } = buildHandoff({
      transcript, memory: memoryText ? { text: memoryText } : undefined, templates: await readToolLabels(),
      maxChars: SEED_MAX_CHARS,
      // Only where session_history can open every indexed id: a room-backed private thread reads the room log, not its own feed.
      olderIndex: this.rooms?.opens(id) || this.rooms?.sessionRef(id) === undefined,
    });
    return { text, indexed };
  }

  private memoryKey(id: ConversationId) {
    // The caller reads the steps of an agent run, so no Memory can enter its context.
    if (this.isAgentRunConversation(id)) return;
    const shared = this.sharedScopes.get(id);
    return shared ? sharedMemoryKey(shared.parent.id) : this.rooms?.sessionRef(id) ?? userMemoryKey(this.owners.get(id));
  }

  private teamMayRun(id: ConversationId) {
    if (this.teamScopes.has(id)) return this.childKeys.has(id) && loadConfig().extensions?.multiUser?.enabled === true &&
      durableAgentEligible(getAgent(this.agent.id));
  }

  private sharedMayRun(id: ConversationId) {
    const scope = this.sharedScopes.get(id);
    if (scope) return !scope.parent.archived && sharedPlaceEligible(this.agent.id, scope.parent.kind, scope.parent.ingress, this.roomStore);
  }

  async roomDetail(roomId: string, ref: { conversationId: number; answerId: number }, threadId?: string) {
    const conversation = await this.rooms?.conversationFor(roomId, threadId);
    if (!conversation || conversation.id !== ref.conversationId) return;
    const detail = await this.feed.answerDetail(conversation, ref.answerId as EntryId);
    // Removal or a config change can occur while the transcript is read.
    if (this.rooms?.mayRun(conversation.id)) return detail;
  }

  async roomRun(roomId: string, threadId?: string, runId?: string) {
    const conversation = await this.rooms?.conversationFor(roomId, threadId);
    if (!conversation) return;
    const run = await this.feed.roomRun(conversation, runId);
    if (this.rooms?.mayRun(conversation.id)) return run;
  }

  wakeRoom(roomId: string, threadId?: string) {
    this.rooms?.wake(roomId, threadId);
  }

  /** Wakes the room and every thread of it where this agent holds a conversation or a pending mention. */
  wakeRoomScopes(roomId: string) {
    this.rooms?.wakeScopes(roomId);
  }

  private async mainId(user: string): Promise<ConversationId | undefined> {
    const map = await this.harness.snapshot(MainMap, context);
    return map?.conversations[`main:${user}`] as ConversationId | undefined;
  }

  /** Test seam for identity recovery. This ID never goes over HTTP or WebSocket. */
  async conversationIdFor(user: string): Promise<string | undefined> {
    const id = await this.mainId(user);
    return id === undefined ? undefined : String(id);
  }

  /** A passive write fixture for entry kinds the HTTP interface cannot create. */
  async writePassiveEntry(owner: string, entry: EntryDraft, requestId?: string) {
    const conversation = await this.mainFor(owner);
    if (!conversation) throw new Error("Seed a Durable Main before writing an entry.");
    await conversation.commit((tx) => conversation.admit(tx, { type: "write", entry, requestId }), context);
  }

  async submitWeb(
    sender: WebSender,
    input: DurableWebInput & { threadId?: string },
    onEvent?: (event: StreamEvent) => void,
    deviceTurnToken?: string,
    onAdmitted?: (inTurn?: InTurnMode) => void,
  ): Promise<RunAgentResult> {
    const { conversation, submission, duplicate, inTurn } = await this.admitWebInput(sender, input, deviceTurnToken);
    onAdmitted?.(inTurn);
    try {
      const wait = await this.attachSubmission(conversation, submission, sender.id, !duplicate, onEvent);
      return await wait();
    } finally {
      this.clearDeviceTurnToken(conversation.id, duplicate, deviceTurnToken);
    }
  }

  async admitWeb(sender: WebSender, input: DurableWebInput & { threadId?: string }, deviceTurnToken?: string) {
    const { conversation, submission, inTurn, repliedAt } = await this.acceptWebInput(sender, input, deviceTurnToken);
    // Read after admission, so that a retry gets the saved record too.
    const answered = input.answer && await this.answeredFor(conversation, input.answer.to.message, input.clientSendId);
    // Also on a retry, which changes nothing more. A refused send does not come here.
    if (repliedAt !== undefined) {
      await this.options.onAnswer?.({ userId: sender.id, threadId: input.threadId ?? null,
        reply: { message: input.answer!.to.message, at: repliedAt } });
    }
    return { status: "accepted" as const, submissionId: submission.id, ...(inTurn && { inTurn }), ...(answered && { answered }) };
  }

  submitSubagentReport(input: SubagentReportInput): Promise<SubagentReportResult> {
    if (input.target !== "main" && "roomId" in input.target) {
      const { rooms } = this;
      if (!rooms) return Promise.resolve({ status: "not_durable" });
      const report = { ...input, target: input.target };
      return inLane(this.roomReportAdmissions, input.requestId, async () => {
        const main = await this.mainFor(input.owner);
        if (main && await main.commit((tx) => tx.submissionByRequest(main.id, "web:" + input.requestId + ":main"), context)) {
          return { status: "admitted", duplicate: true };
        }
        return rooms.submitReport(report);
      });
    }
    const { label, runId, attempt, status, error, instruction, output } = input;
    return this.submitTargetedWebInput({ ...input, label: "Subagent " + label }, { label, runId, attempt, status, error, instruction, output });
  }

  private async fallbackRoomReport(input: SubagentReportInput & { target: import("@mage/shared").RoomReportTarget }, reason: string): Promise<SubagentReportResult> {
    if (!await this.mayReadFeed(input.owner, input.owner)) {
      this.channels?.logger.warn(`[subagents] no Durable destination for report ${input.requestId}`);
      return { status: "not_durable" };
    }
    const { roomId, threadId } = input.target;
    return this.submitSubagentReport({ ...input, target: "main", requestId: input.requestId + ":main",
      text: `Room ${roomId}${threadId === undefined ? "" : " thread " + threadId} (${reason}):\n${input.text}` });
  }

  submitExtensionInput(input: ExtensionInput): Promise<ExtensionInputResult> {
    return this.submitTargetedWebInput(input);
  }

  async createExtensionThread(extensionId: string, owner: string, { title, hiddenFromSidebar }: PrivateThreadOptions) {
    const clean = firstLine(title, 80);
    if (!clean) throw new ThreadError(400, "Thread title is required");
    const { id } = await this.createOwnedThread(owner, { title: clean, ownerExtension: extensionId, hidden: hiddenFromSidebar });
    return id;
  }

  /** The caller need not be this agent: the check is on the owner and on the owner's access to it. */
  async readExtensionThreadHistory(
    extensionId: string, owner: string, threadId: string,
    { limit = 50, before, includeToolDetails }: PrivateThreadHistoryOptions = {},
  ): Promise<PrivateThreadHistory> {
    // The bounds of the chat feed route.
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new ThreadError(400, "History limit must be between 1 and 200");
    const thread = await this.requireExtensionThread(extensionId, owner, threadId);
    const { items, detail } = await this.historyFeed(await this.threadConversation(thread));
    const messages = threadMessages(thread, items);
    const end = before === undefined ? messages.length : messages.findIndex(({ id }) => id === before);
    if (end < 0) throw new ThreadError(400, "Invalid history cursor");
    const start = Math.max(0, end - limit);
    const page = messages.slice(start, end);
    return {
      messages: page.map((item) => {
        const toolCalls = includeToolDetails && item.role === "assistant" ? detail?.(item.id)?.toolCalls : undefined;
        return {
          id: item.id, role: item.role, text: item.text, timestamp: item.timestamp,
          ...(item.role === "user" && { sender: item.sender }),
          ...(toolCalls?.length && { toolCalls }),
        };
      }),
      ...(start > 0 && { before: page[0]!.id }),
    };
  }

  private async requireExtensionThread(extensionId: string, owner: string, threadId: string) {
    const thread = await this.requireThread(owner, threadId);
    if (thread.ownerExtension !== extensionId) throw new ThreadError(404, "Thread not found");
    return thread;
  }

  /** The list values of one thread of an extension, also of a hidden one. */
  async extensionThread(extensionId: string, owner: string, threadId: string) {
    await this.requireExtensionThread(extensionId, owner, threadId);
    const [found] = (await this.conversationActivity(owner, threadId))?.threadActivities ?? [];
    if (!found) throw new ThreadError(404, "Thread not found");
    return openThread(found);
  }

  private async submitTargetedWebInput(
    { owner, label, target, text, requestId, mainFallback, fromAgent, fromTrigger: trigger }: ExtensionInput,
    subagent?: StoredSubagentReport,
  ): Promise<ExtensionInputResult> {
    const sender = { id: owner, name: label };
    let message = text;
    let clientSendId = requestId;
    const agent = fromAgent === undefined ? undefined
      : { id: fromAgent, for: (owner === "local" ? localUserName() : await accountName(owner)) || undefined };
    if (target !== "main") {
      if ("roomId" in target) return { status: "not_durable" };
      const { threadId } = target;
      // A broken record can name no thread, and input without a thread goes to Main.
      if (mainFallback === false && !threadId) throw new ThreadError(404, "Thread not found");
      try {
        const { duplicate } = await this.acceptWebInput(sender, { message, clientSendId, threadId, subagent, extension: true, agent, trigger });
        return { status: "admitted", duplicate };
      } catch (error) {
        if (mainFallback === false || !(error instanceof ThreadError) || (error.status !== 404 && error.status !== 409)) throw error;
      }
      message = `Thread ${threadId}:\n${text}`;
      clientSendId += ":main";
    }
    const { duplicate } = await this.acceptWebInput(sender, { message, clientSendId, subagent, extension: true, agent, trigger });
    return { status: "admitted", duplicate };
  }

  private async acceptWebInput(sender: WebSender, input: WebSubmission, deviceTurnToken?: string) {
    const { conversation, submission, duplicate, inTurn, repliedAt } = await this.admitWebInput(sender, input, deviceTurnToken);
    void this.attachSubmission(conversation, submission, sender.id, !duplicate)
      .then((wait) => wait())
      .finally(() => this.clearDeviceTurnToken(conversation.id, duplicate, deviceTurnToken))
      .catch((error: unknown) => {
        logError("Could not complete Durable web submission", error, { agentId: this.agent.id, submissionId: submission.id });
      });
    return { conversation, submission, duplicate, inTurn, repliedAt };
  }

  /** The record that this send made. Admission also takes a send ID that another message used as a retry. */
  private async answeredFor(conversation: Conversation, reply: string, clientSendId: string) {
    const doc = await this.harness.snapshot(AnsweredDoc, conversation.id, context);
    const saved = doc?.byReply[reply];
    if (doc?.sends[reply] !== "web:" + clientSendId) {
      throw new ThreadError(409, "This send ID was used for another message", saved);
    }
    return saved;
  }

  private clearDeviceTurnToken(id: ConversationId, duplicate: boolean, token?: string) {
    if (!duplicate && token && this.deviceTurnTokens.get(id) === token) this.deviceTurnTokens.delete(id);
  }

  private async admitWebInput(
    sender: WebSender,
    { message, clientSendId, attachments, answer, threadId, subagent, extension, agent, trigger }: WebSubmission,
    deviceTurnToken?: string,
  ) {
    // New personal input is refused before it is queued, joined or steered into a live run.
    const checkRuntime = async (id?: ConversationId, scope?: PrivateThreadScope) => {
      if (!subagent) await assertCliRuntimeRun(await this.turnAgent(id, scope), { actorKind: "user", actorUserId: sender.id });
    };
    // A thread can have its own runtime, so its check waits for its conversation.
    if (threadId === undefined) await checkRuntime();
    const thread = threadId === undefined ? undefined : await this.requireThread(sender.id, threadId);
    if (thread?.closed) throw new ThreadError(409, "Thread is closed");
    // Before the message is stored, also while a run is live.
    const checkScope = async () => {
      if (threadId === undefined) return;
      return this.checkThreadScope(threadId, thread).catch((error: unknown) => {
        throw error instanceof DurableAccessDenied ? new ThreadError(403, error.message) : error;
      });
    };
    const scope = await checkScope();
    const conversation = thread ? await this.threadConversation(thread) : await this.openMain(sender.id);
    if (thread) {
      await this.registerProviderSession(conversation.id);
      await checkRuntime(conversation.id, scope);
    }
    const checkThread = () => {
      if (threadId !== undefined && this.threadIds.get(conversation.id) !== threadId) throw new ThreadError(404, "Thread not found");
    };
    // Asked again just before the commit: admission can wait for a review, and the right can go in that time.
    const eligible = threadId === undefined ? undefined : async () => {
      checkThread();
      await checkScope();
      return true;
    };
    let repliedAt: number | undefined;
    if (answer) {
      const reply = await this.feed.forkPoint(conversation, answer.to.message);
      if (reply?.role !== "assistant" || !hasDrawnBlock(reply.text)) {
        throw new ThreadError(404, "This message has no block to answer");
      }
      repliedAt = reply.completedAt;
    }
    const admitted = await this.admit(conversation, {
      surface: "web", sender, text: message, requestId: "web:" + clientSendId, attachments, answer, deviceTurnToken, subagent, extension, agent, trigger,
    }, eligible, undefined, threadId === undefined ? undefined : () => {
      checkThread();
      return true;
    }).catch(async (error: unknown) => {
      // Thread deletion can also revoke access while idle model configuration is in flight.
      checkThread();
      // The first refusal counts, also when the extension allows the thread a moment later.
      if (error instanceof ThreadScopeRefused) throw new ThreadError(403, error.message);
      await checkScope();
      throw error;
    });
    return { conversation, repliedAt, ...admitted };
  }

  submitChannel(input: DmChannelInput, eligible: () => Promise<boolean>, onCommitted?: () => void | Promise<void>): Promise<ChannelAdmission> {
    const key = sharedParentKey("dm", input.actor, input.route.ingress);
    return inLane(this.sharedAdmissions, key, async () => {
      if (!await eligible()) return { status: "not_durable" };
      await this.digestPairedDm(key, input.owner, eligible);
      return this.submitPairedChannel(input, eligible, onCommitted);
    });
  }

  private async submitPairedChannel(input: DmChannelInput, eligible: () => Promise<boolean>, onCommitted?: () => void | Promise<void>): Promise<ChannelAdmission> {
    // A steer into a busy conversation needs no dispatch, so the gate sits here too.
    await assertCliRuntimeRun(getAgent(this.agent.id) ?? this.agent, { actorKind: "user", actorUserId: input.owner });
    const { ingress } = input.route;
    const conversation = ingress.thread
      ? await this.openSurfaceThread(input.owner, ingress)
      : await this.openMain(input.owner);
    const admitted = await this.admit(conversation, input, eligible, onCommitted).catch((error: unknown) => {
      if (error !== CHANNEL_NO_LONGER_ELIGIBLE && !(error instanceof DurableAccessDenied)) throw error;
    });
    if (!admitted) return { status: "not_durable" };
    const { submission, duplicate } = admitted;
    if (duplicate) return { status: "admitted", duplicate };
    return { status: "admitted", duplicate, settled: this.observeTurn(this.attachSubmission(conversation, submission, input.owner, true)) };
  }

  submitSharedChannel(
    input: ChannelMessageInput & { kind: SharedParent["kind"] }, eligible: () => Promise<boolean>, readHistory: ReadSharedHistory,
  ): Promise<ChannelAdmission> {
    const key = sharedParentKey(input.kind, input.actor, input.route.ingress);
    return inLane(this.sharedAdmissions, key, () => this.admitSharedPlace(key, input, eligible, readHistory));
  }

  private async admitSharedPlace(
    key: string, input: ChannelMessageInput & { kind: SharedParent["kind"] }, eligible: () => Promise<boolean>, readHistory: ReadSharedHistory,
  ): Promise<ChannelAdmission> {
    if (!await eligible()) return { status: "not_durable" };
    const { kind, actor, message, route } = input;
    const { ingress } = route;
    const parent = await this.harness.commit(async (tx) => {
      const map = await tx.doc(MainMap);
      map.parents ??= {};
      const existing = map.parents[key];
      if (existing && !existing.archived) return { ...existing, ingress: { ...existing.ingress }, firstMessage: { ...existing.firstMessage } };
      const { id } = await tx.createConversation({ ownership: { kind: "ownerless" } });
      const parentIngress = { ...ingress };
      delete parentIngress.thread;
      delete parentIngress.replyUnder;
      const stored: SharedParent = { id, kind, ingress: parentIngress, firstMessage: message };
      map.parents[key] = stored;
      return stored;
    }, context);
    if (kind !== "dm" && message.timestamp < parent.firstMessage.timestamp) return { status: "ignored" };
    if (!this.sharedScopes.has(parent.id)) this.sharedScopes.set(parent.id, { key, parent });
    await this.registerProviderSession(parent.id);
    const conversation = ingress.thread
      ? await this.openSurfaceThread("", ingress, undefined, { key, id: parent.id })
      : await this.threadConversation({ conversationId: parent.id });
    const admitted = await this.admit(conversation, {
      ...input,
      delivery: { actor, route, shared: { key, parentId: parent.id, kind } },
      ...(kind !== "dm" && { history: { first: parent.firstMessage, read: readHistory } }),
    }, eligible).catch((error: unknown) => {
      if (error !== CHANNEL_NO_LONGER_ELIGIBLE && !(error instanceof DurableAccessDenied)) throw error;
    });
    if (!admitted) return { status: "ignored" };
    if (admitted.duplicate) return { status: "admitted", duplicate: true };
    return { status: "admitted", duplicate: false, settled: this.observeTurn(this.attachSubmission(conversation, admitted.submission, "", false)) };
  }

  /** Never rejects: failures are recorded in the feed, the caller only learns the outcome. */
  private observeTurn(attached: Promise<() => Promise<RunAgentResult>>): Promise<TurnOutcome> {
    return attached.then((wait) => wait()).then(
      (result): TurnOutcome => result.meta.aborted ? "stopped" : "done",
      (): TurnOutcome => "failed",
    );
  }

  private async digestPairedDm(key: string, owner: string, eligible: () => Promise<boolean>) {
    const parent = (await this.harness.snapshot(MainMap, context))?.parents?.[key];
    if (!parent || parent.archived) return;
    const threads = (await this.harness.snapshot(ThreadMap, context))?.threads ?? {};
    const open = Object.entries(threads).filter(([, thread]) =>
      thread.parent?.id === parent.id && thread.digestedGeneration !== thread.generation,
    ).sort(([, a], [, b]) => (a.lastActivityAt ?? a.createdAt) - (b.lastActivityAt ?? b.createdAt));
    const busy = await this.harness.commit(async (tx) => {
      for (const id of [parent.id, ...open.map(([, thread]) => thread.conversationId)]) {
        if (await hasWork(tx, id)) return true;
      }
      return false;
    }, context);
    if (busy) return;

    for (const [id, child] of open) {
      const digested = await this.mutateConversation(child.conversationId, async () => {
        const thread = (await this.harness.snapshot(ThreadMap, context))?.threads[id];
        if (!thread || thread.digestedGeneration === thread.generation) return true;
        const conversation = await this.threadConversation(thread);
        if (!thread.closed && !await this.archiveThread(conversation, id, true)) return false;
        await this.finishThreadClose(id, { ...thread, closed: true }, conversation);
        return true;
      });
      if (!digested) return;
    }
    if (!await eligible()) return;
    const current = (await this.harness.snapshot(MainMap, context))?.parents?.[key];
    const conversation = await this.threadConversation({ conversationId: parent.id });
    const items = feedItems((await this.feed.read(conversation)).records);
    const title = firstLine(items.find(({ role }) => role === "user")?.text ?? "", 80) || "Direct message";
    const lastAnswer = items.filter(({ role }) => role === "assistant").at(-1)?.text ?? "";
    const id = `dm:${parent.id}:1`;
    const digest = threadDigest(id, title, digestLine(lastAnswer) || current?.lastThreadDigest || "no conclusion");
    const main = await this.openMain(owner);
    if (!await eligible()) return;
    // The note and archive commit together, even if the sender later links a different Main.
    const archived = await main.commit(async (tx) => {
      const stored = (await tx.doc(MainMap)).parents?.[key];
      if (stored?.id !== parent.id || stored.archived || await hasWork(tx, parent.id)) return false;
      const { threads } = await tx.doc(ThreadMap);
      if (Object.values(threads).some((child) => child.parent?.id === parent.id && child.digestedGeneration !== child.generation)) return false;
      await main.admit(tx, threadNote(`thread-note:${id}`, { threadKey: id, title: digest.title, note: digest.note, surface: parent.ingress.surface }));
      const memory = await tx.doc(MemoryDoc, "user:" + owner, null);
      memory.topics = putThreadDigest(memory.topics, digest, this.now());
      stored.archived = true;
      return true;
    }, context);
    if (archived) {
      const scope = this.sharedScopes.get(parent.id);
      if (scope) scope.parent = { ...scope.parent, archived: true };
      await this.options.afterThreadNote?.();
    }
  }

  async submitRoomThread(input: RoomThreadAdmission, room: RoomMembership, eligible: () => boolean): Promise<ChannelAdmission> {
    const key = surfaceThreadKey(input.route.ingress);
    const { threads } = await this.harness.snapshot(ThreadMap, context) ?? { threads: {} };
    const earlier = Object.values(threads).filter((thread) =>
      thread.roomId === room.roomId && thread.surfaceKey === key && thread.membershipGeneration !== room.generation);
    if (earlier.length && await this.harness.commit(async (tx) => {
      for (const thread of earlier) {
        if (await tx.submissionByRequest(thread.conversationId, input.requestId)) return true;
      }
      return false;
    }, context)) {
      return eligible() ? { status: "admitted", duplicate: true } : { status: "ignored" };
    }
    if (!eligible()) return { status: "ignored" };
    const conversation = await this.openSurfaceThread(room.ownerUserId, input.route.ingress, room);
    const admitted = await this.admit(conversation, input, eligible).catch((error: unknown) => {
      if (error !== CHANNEL_NO_LONGER_ELIGIBLE && !(error instanceof DurableAccessDenied)) throw error;
    });
    if (!admitted) return { status: "ignored" };
    if (admitted.duplicate) return { status: "admitted", duplicate: true };
    return { status: "admitted", duplicate: false, settled: this.observeTurn(this.attachSubmission(conversation, admitted.submission, room.ownerUserId, false)) };
  }

  /**
   * The one place that knows if a job or webhook run is over, and with which answer. It goes on while it has runs
   * without a delivered report. Its answer is the answer of its last turn.
   */
  private async waitForBackground(conversation: Conversation, submission: Submission, owner: string, signal?: AbortSignal) {
    const service = this.options.agentRuns;
    const key = this.childKeys.get(conversation.id)!;
    let current = submission;
    for (;;) {
      // A shutdown gives a run that asked an agent no result: the next start continues it.
      const result = await this.waitForChild(conversation, current, owner).catch((error: unknown) => {
        if (this.activeWorkClosed && service?.backgroundState(this.agent.id, key).asked) return new Promise<never>(() => {});
        throw error;
      });
      if (!service || result.meta.aborted) return result;
      for (;;) {
        // A shutdown gives no result: the next start continues the run.
        if (this.activeWorkClosed) return new Promise<never>(() => {});
        if (signal?.aborted) {
          await this.writeChildDigest(conversation.id, "aborted", current.id);
          return { ...result, meta: { ...result.meta, aborted: true } };
        }
        const { waiting, report, ended } = service.backgroundState(this.agent.id, key);
        if (ended) {
          await this.writeChildDigest(conversation.id, ended.failure ? "unanswered" : "aborted", current.id);
          if (ended.failure) throw new Error(ended.failure);
          return { ...result, meta: { ...result.meta, aborted: true } };
        }
        const next = report === undefined ? undefined : await this.submissionOf(conversation, report);
        if (next && next.id !== current.id) {
          current = next;
          break;
        }
        if (!waiting) return result;
        await new Promise((resolve) => setTimeout(resolve, BACKGROUND_POLL_MS));
      }
    }
  }

  private async submissionOf(conversation: Conversation, requestId: string) {
    const record = await conversation.commit((tx) => tx.submissionByRequest(conversation.id, requestId), context);
    return record && await this.harness.submission(record.id, context) || undefined;
  }

  /** A job or webhook run, or an agent run: the conversations that a report can wake by key. */
  private async reportingChild(key: string) {
    const child = (await this.harness.snapshot(MainMap, context))?.children?.[key];
    return child && await this.harness.conversation(child.id, context) || undefined;
  }

  async submitWebhook(input: WebhookInput, onCommitted?: () => void | Promise<void>): Promise<WebhookAdmission> {
    const key = `webhook:${encodeURIComponent(input.name)}:${encodeURIComponent(input.deliveryId ?? input.requestId)}`;
    const child = await this.admitChild({
      key, scope: input.team ? { teamParent: "hook:" + input.name } : { owner: input.owner },
      kind: "webhook", name: input.name, text: input.text, deliveryId: input.deliveryId, onCommitted,
    });
    if (!child) return { status: "admitted", duplicate: true };
    const settled = this.waitForBackground(child.conversation, child.submission, input.owner ?? "").then(
      (result): TurnOutcome => result.meta.aborted ? "stopped" : "done",
      (): TurnOutcome => "failed",
    );
    return { status: "admitted", duplicate: child.duplicate, settled, run: key };
  }

  async runJobTick(input: JobTickInput, afterAdmission?: () => void): Promise<JobTickResult> {
    const key = `job:${input.jobId}:${input.tickTime}`;
    input.signal.throwIfAborted();
    input.onAdmitted?.(key);
    const admitted = await this.admitChild({
      key, scope: input.team ? { teamParent: "teamjob:" + input.jobId } : { owner: input.owner },
      kind: "job", name: input.jobName, text: input.prompt, signal: input.signal, schedule: input.schedule, noTrace: input.noTrace,
    });
    afterAdmission?.();
    if (!admitted) throw new Error("Durable tick belongs to another owner.");
    const { conversation, submission } = admitted;
    let aborting: Promise<void> | undefined;
    const abort = () => {
      // The reports go first, so that a report of the same moment starts no new turn.
      const by = typeof input.signal.reason === "string" ? input.signal.reason : "user";
      aborting ??= Promise.all([this.options.agentRuns?.stopBackground(this.agent.id, key, by), abortWithoutFallback(conversation)])
        .then(() => {});
      void aborting.catch(() => { /* Settlement or shutdown owns the caller's result. */ });
    };
    input.signal.addEventListener("abort", abort, { once: true });
    if (input.signal.aborted) abort();
    try {
      const result = await this.waitForBackground(conversation, submission, input.owner ?? "", input.signal);
      input.signal.throwIfAborted();
      if (result.meta.aborted) throw new Error("Durable tick was stopped.");
      return { status: "done", result };
    } finally {
      input.signal.removeEventListener("abort", abort);
      await aborting?.catch(() => { /* The tick already reported its settlement. */ });
    }
  }

  isAgentRunConversation(id: ConversationId) {
    return this.childKinds.get(id) === "agent";
  }

  agentRunSessionKeyOf(id: ConversationId) {
    return this.isAgentRunConversation(id) ? this.childKeys.get(id) : undefined;
  }

  async askedBy(id: ConversationId) {
    const key = this.agentRunSessionKeyOf(id);
    return key === undefined ? undefined : (await this.harness.snapshot(MainMap, context))?.children?.[key]?.caller;
  }

  async runAgentMessage({ sessionKey, owner, callerAgentId, name, text, requestId }: Parameters<AgentRunTargetHost["runAgentMessage"]>[0]) {
    const admitted = await this.admitChild({ key: sessionKey, scope: teamRunAgent(owner) === undefined ? { owner } : { teamOwner: owner }, kind: "agent", caller: callerAgentId, name, text, requestId, noSeed: true });
    if (!admitted) throw new Error("Agent run admission failed.");
    const firstEntry = (await admitted.submission.status(context)).entry as number | undefined;
    return { settled: this.agentOutcome(admitted.conversation, admitted.submission), firstEntry };
  }

  async stopAgentSession(sessionKey: string) {
    const conversation = await this.reportingChild(sessionKey);
    if (!conversation) return;
    await this.mutateConversation(conversation.id, () => abortWithoutFallback(conversation));
  }

  async addAgentMessage({ sessionKey, owner, name, text, requestId, idle, placed }: Parameters<AgentRunTargetHost["addAgentMessage"]>[0]) {
    const conversation = await this.agentRunChild(sessionKey);
    if (!conversation) return;
    const id = conversation.id;
    let admitted: { submissionId: SubmissionId; addition: AdditionPlace } | typeof REVIEW_WINDOW_OPEN | undefined = REVIEW_WINDOW_OPEN;
    while (admitted === REVIEW_WINDOW_OPEN) {
      if (this.review.reviewWindowOpen(id)) await this.review.waitForReviewWindow(conversation, context);
      admitted = await this.mutateConversation(id, async () => {
        const live = await this.harness.snapshot(LiveDoc, id, context);
        if (!live?.run && !idle) return;
        const configuration = live?.run ? undefined : await this.configureFor(id);
        const agent = await this.turnAgent(id);
        const runtime = agent.sdk ? this.runtime.getAgentRuntimes().get(agent.sdk)?.runtime : undefined;
        return conversation.commit(async (tx) => {
          if (this.review.reviewWindowOpen(id)) return REVIEW_WINDOW_OPEN;
          const { run } = await tx.doc(LiveDoc, id);
          if (!run) {
            if (!configuration) return;
            await configure(tx, id, configuration.change);
            await setModelPolicy(tx, id, configuration.primary, configuration.fallback);
          }
          const waiting = (await tx.doc(InboxDoc, id)).items.some(({ mode }) => mode !== "write");
          const steers = isPiSdk(agent.sdk) || (runtime?.capabilities.steering === true && !!runtime.steer && !waiting);
          const addition: AdditionPlace = !run || steers ? "next_step" : "after_turn";
          placed?.(addition);
          const submissionId = await conversation.admit(tx, {
            type: "input", requestId, content: text, whenBusy: "steer",
            entry: { kind: ChildInputEntry.kind, data: {
              timestamp: Date.now(), surface: "agent" as const, name, text, ...(teamRunAgent(owner) === undefined && { owner }),
            } },
          });
          return { submissionId, addition };
        }, context);
      });
    }
    if (!admitted) return;
    const submission = await this.harness.submission(admitted.submissionId, context);
    if (!submission) throw new Error("Could not find the admitted addition.");
    return { addition: admitted.addition, settled: this.agentOutcome(conversation, submission) };
  }

  async withdrawAgentAdditions(sessionKey: string, requestId: string) {
    const conversation = await this.agentRunChild(sessionKey);
    if (!conversation) return false;
    const id = conversation.id;
    return this.mutateConversation(id, () => conversation.commit(async (tx) => {
      const record = await tx.submissionByRequest(id, requestId);
      if ((await tx.doc(LiveDoc, id)).run || !record || record.entry !== undefined) return false;
      await withdrawQueuedAdditions(tx, id);
      return true;
    }, context));
  }

  async agentAdditionReads(sessionKey: string, requestIds: string[]) {
    const reads: Record<string, number> = {};
    const conversation = await this.agentRunChild(sessionKey);
    if (!conversation) return reads;
    await conversation.commit(async (tx) => {
      for (const requestId of requestIds) {
        const record = await tx.submissionByRequest(conversation.id, requestId);
        const entry = record?.entry === undefined ? undefined : await tx.entry(record.entry);
        const readAt = entry?.model?.[0]?.timestamp;
        if (readAt !== undefined) reads[requestId] = readAt;
      }
    }, context);
    return reads;
  }

  async agentSessionOutcome(sessionKey: string, requestId: string): Promise<AgentChildOutcome | "live" | undefined> {
    const found = await this.agentRunSubmission(sessionKey, requestId);
    if (!found) return;
    const { conversation, submission } = found;
    const status = await this.agentRunStatus(conversation, submission);
    if (status.status === "unanswered" && status.reason === "aborted" && status.entry === undefined) {
      return { state: "stopped", unread: true };
    }
    if (status.status === "done") {
      const answerEntry = answerEntryOf(status);
      const answer = answerEntry === undefined ? undefined : await this.publicAnswer(conversation, answerEntry);
      return { state: "done", reply: answer?.text ?? "", answerEntry };
    }
    if (status.status === "unanswered") {
      return status.reason === "aborted" ? { state: "stopped" }
        : { state: "failed", error: "The agent could not complete the turn." };
    }
    return "live";
  }

  async watchAgentSession(sessionKey: string, requestId: string) {
    const found = await this.agentRunSubmission(sessionKey, requestId);
    if (!found) throw new Error("Agent run not found.");
    return this.agentOutcome(found.conversation, found.submission);
  }

  /** Without `throughEntry` the run is the latest one in its session, so a live turn belongs to it. */
  async agentRunTrace(sessionKey: string, firstEntry?: number, throughEntry?: number, requestId?: string) {
    const conversation = await this.agentRunChild(sessionKey);
    if (!conversation) return { items: [], live: null };
    // A crash can occur after the admission and before the store of the first entry.
    if (firstEntry === undefined && requestId !== undefined) {
      const found = await this.agentRunSubmission(sessionKey, requestId);
      firstEntry = (await found?.submission.status(context))?.entry as number | undefined;
    }
    if (firstEntry === undefined) return { items: [], live: null };
    if (throughEntry !== undefined) return this.feed.traceBetween(conversation, firstEntry as EntryId, throughEntry as EntryId);
    return this.openTrace(conversation, firstEntry as EntryId);
  }

  /** The trace from one entry to now, with the live part of a live turn. */
  private async openTrace(conversation: Conversation, firstEntry: EntryId): Promise<{ items: RoomRunTrace["items"]; live: RoomRunTrace["live"] }> {
    const trace = await this.feed.roomRun(conversation);
    if (trace?.live) {
      // A woken run works in a later turn. Its earlier turns stay in the trace. The run ID starts with the first entry of the turn.
      const turnFirst = Number.parseInt(trace.runId!, 10);
      const earlier = turnFirst > firstEntry
        ? (await this.feed.traceBetween(conversation, firstEntry, (turnFirst - 1) as EntryId)).items : [];
      return { items: [...earlier, ...trace.items], live: trace.live };
    }
    return this.feed.traceBetween(conversation, firstEntry);
  }

  /** The chat or agent run that made a call. `threadGone`: a report for a closed thread goes to Main. */
  private async reportTarget(ref: string, owner: string) {
    if (ref === "main") return { conversation: await this.openMain(owner) };
    if (ref.startsWith("thread:")) {
      const thread = await this.threadOrGone(owner, ref);
      if (!thread || thread.closed) return { conversation: await this.openMain(owner), threadGone: true };
      const conversation = await this.threadConversation(thread);
      // An idle thread has no registered session after a restart: without it, no model request has a scope check.
      await this.registerProviderSession(conversation.id);
      return { conversation };
    }
    const conversation = await this.reportingChild(ref);
    return conversation && { conversation, child: true };
  }

  /** The chat of the owner. Undefined: it is gone or the owner cannot read it. A closed thread stays readable. */
  private async readableChat(ref: string, owner: string) {
    if (!await this.mayReadFeed(owner, owner)) return;
    if (ref === "main") return this.mainFor(owner);
    const thread = await this.threadOrGone(owner, ref);
    return thread && this.threadConversation(thread);
  }

  /** `ref` is a chat, or the key of the job or webhook run that holds the turns of the first agent. */
  async chatTurns(ref: string, owner: string, requestIds: string[]): Promise<ChatTurn[] | undefined> {
    const chat = ref === "main" || ref.startsWith("thread:");
    const origin = chat ? await this.readableChat(ref, owner) : await this.reportingChild(ref);
    // A report for a closed or deleted thread is in Main.
    const main = ref.startsWith("thread:") && requestIds.some((id) => id.endsWith(":main")) ? await this.readableChat("main", owner) : undefined;
    const turns: ChatTurn[] = [];
    for (const requestId of requestIds) {
      const conversation = ref.startsWith("thread:") && requestId.endsWith(":main") ? main : origin;
      if (!conversation) continue;
      if (requestId.startsWith("turn:")) {
        const turn = await this.turnByKey(conversation, requestId.slice("turn:".length));
        if (turn) turns.push({ requestId, ...turn });
        continue;
      }
      const submission = await this.submissionOf(conversation, requestId);
      if (!submission) continue;
      const status = await this.agentRunStatus(conversation, submission);
      const state = status.status === "done" ? "done" as const
        : status.status !== "unanswered" ? "live" as const : status.reason === "aborted" ? "stopped" as const : "failed" as const;
      const first = (await submission.status(context)).entry as EntryId | undefined;
      if (first === undefined) {
        turns.push({ requestId, startedAt: Date.now(), state, items: [] });
        continue;
      }
      const answer = answerEntryOf(status);
      // Without an answer the turn ends before the next input of the chat.
      const after = answer === undefined ? (await conversation.entries({ order: "ascending", minEntryId: (first + 1) as EntryId }, 500, undefined, context)).items : [];
      const next = after.findIndex((entry) => InputEntry.is(entry));
      const through = answer ?? (next === -1 ? after.at(-1)?.id : after[next - 1]?.id) ?? first;
      const [last] = (await conversation.entries({ order: "ascending", minEntryId: through, maxEntryId: through }, 1, undefined, context)).items;
      const message = last?.model?.[0];
      const published = state === "done" && message?.role === "assistant" ? await this.publicAnswer(conversation, through) : undefined;
      const trace = await this.feed.traceBetween(conversation, first, state === "live" ? undefined : through);
      const open = state === "live" ? (await this.feed.roomRun(conversation))?.live : undefined;
      turns.push({
        requestId, startedAt: await this.inputTime(conversation, first), state, items: trace.items,
        ...(open && { live: open }),
        ...(published?.text && { reply: published.text }),
        ...(state !== "live" && message && { endedAt: published?.timestamp ?? message.timestamp }),
      });
    }
    return origin || turns.length ? turns : undefined;
  }

  /** The time of the input that started a turn. */
  private async inputTime(conversation: Conversation, first: EntryId): Promise<number> {
    const [entry] = (await conversation.entries({ order: "ascending", minEntryId: first, maxEntryId: first }, 1, undefined, context)).items;
    if (entry && (InputEntry.is(entry) || ChildInputEntry.is(entry))) return entry.data.timestamp;
    return entry?.model?.[0]?.timestamp ?? Date.now();
  }

  /** The messages of the user that started their own turn, without the turns that count for the conversation. */
  async chatAsides(ref: string, owner: string, from: number, to: number, requestIds: string[]) {
    const conversation = await this.readableChat(ref, owner);
    if (!conversation) return [];
    const counted = new Set<EntryId>();
    for (const requestId of requestIds) {
      if (requestId.startsWith("turn:")) counted.add(Number.parseInt(requestId.split(":")[3] ?? "", 10) as EntryId);
      const submission = await this.submissionOf(conversation, requestId);
      const entry = (await submission?.status(context))?.entry as EntryId | undefined;
      if (entry !== undefined) counted.add(entry);
    }
    // Newest first, page by page, back to the start of the conversation.
    const newest = [];
    let cursor: Cursor | undefined;
    let reachedStart = false;
    do {
      const page = await conversation.entries({ order: "descending" }, 500, cursor, context);
      newest.push(...page.items);
      cursor = page.next;
      reachedStart = page.items.some((entry) => InputEntry.is(entry) && entry.data.timestamp <= from);
    } while (cursor !== undefined && !reachedStart);
    const entries = newest.reverse();
    return entries.flatMap((entry, index) => {
      if (!InputEntry.is(entry) || counted.has(entry.id)) return [];
      const data = entry.data;
      // A report, a note and a steered message start no turn of the user.
      if (("agentReports" in data && data.agentReports) || ("extension" in data && data.extension) ||
        ("subagent" in data && data.subagent) || ("inTurn" in data && data.inTurn === "steer")) return [];
      if (data.timestamp <= from || data.timestamp > to) return [];
      const after = entries.slice(index + 1);
      const next = after.findIndex((later) => InputEntry.is(later));
      const answer = [...(next === -1 ? after : after.slice(0, next))].reverse().find((later) => later.model?.[0]?.role === "assistant")?.model?.[0];
      const done = answer?.role === "assistant" && answer.stopReason !== "toolUse";
      return [{ startedAt: data.timestamp, ...(done && { endedAt: answer.timestamp }) }];
    });
  }

  /**
   * The turn of a stored turn key, for conversations without the request ID of their first turn.
   * A continue after Stop reuses the first entry, so the generation in the run ID sets which entries are its own.
   */
  private async turnByKey(conversation: Conversation, turnKey: string): Promise<Omit<ChatTurn, "requestId"> | undefined> {
    const [, id, runId = ""] = turnKey.split(":");
    const [first, generation] = runId.split("-").map((part) => Number.parseInt(part, 10)) as [EntryId, number];
    if (id !== String(conversation.id) || Number.isNaN(first) || Number.isNaN(generation)) return;
    const run = (await this.harness.snapshot(LiveDoc, conversation.id, context))?.run;
    const live = !!run && await runIdFor(this.harness, conversation, run) === runId;
    const aborted = [...(await this.harness.snapshot(AbortedRuns, conversation.id, context))?.byFirst[first] ?? []].sort((a, b) => a - b);
    const after = (await conversation.entries({ order: "ascending", minEntryId: (first + 1) as EntryId }, 500, undefined, context)).items;
    const next = after.findIndex((entry) => InputEntry.is(entry));
    const turn = next === -1 ? [...after] : after.slice(0, next);
    const startOfTaskAfter = (task: number | undefined) => task === undefined ? -1 : turn.findIndex((entry) =>
      (RuntimeStoppedEntry.is(entry) ? entry.data.task : entry.byTaskId ?? 0) > task);
    const from = generation ? startOfTaskAfter(aborted[generation - 1]) : 0;
    const to = startOfTaskAfter(aborted[generation]);
    const own = from === -1 ? [] : turn.slice(from, to === -1 ? undefined : to);
    const last = [...own].reverse().find((entry) => RuntimeStoppedEntry.is(entry) || entry.model?.[0]?.role === "assistant");
    const message = last?.model?.[0];
    const reason = message?.role === "assistant" ? message.stopReason : undefined;
    const state = live ? "live" as const
      : generation < aborted.length || (last && RuntimeStoppedEntry.is(last)) || reason === "aborted" ? "stopped" as const
      : reason === "stop" || reason === "length" ? "done" as const : "failed" as const;
    const published = state === "done" && last ? await this.publicAnswer(conversation, last.id) : undefined;
    const ownFirst = (generation ? own[0]?.id : undefined) ?? first;
    const trace = await this.feed.traceBetween(conversation, ownFirst, live ? undefined : own.at(-1)?.id ?? first);
    const open = live ? (await this.feed.roomRun(conversation))?.live : undefined;
    return {
      state,
      startedAt: await this.inputTime(conversation, first),
      items: trace.items,
      ...(open && { live: open }),
      ...(published?.text && { reply: published.text }),
      ...(!live && message && { endedAt: published?.timestamp ?? message.timestamp }),
    };
  }

  async stopChatTurn(ref: string, owner: string, requestIds: string[]): Promise<void> {
    // Each turn of a job or webhook run belongs to that run, so whatever is live there stops.
    if (ref !== "main" && !ref.startsWith("thread:")) return this.stopAgentSession(ref);
    for (const target of ref === "main" ? [ref] : [ref, "main"]) {
      const conversation = await this.readableChat(target, owner);
      const run = conversation && (await this.harness.snapshot(LiveDoc, conversation.id, context))?.run;
      if (!conversation || !run) continue;
      const runId = await runIdFor(this.harness, conversation, run);
      const ids = requestIds.filter((id) => (ref !== "main" && id.endsWith(":main")) === (target !== ref));
      const own = await conversation.commit(async (tx) => {
        for (const requestId of ids) {
          if (requestId.startsWith("turn:")) {
            if (requestId.endsWith(`:${conversation.id}:${runId}`)) return true;
            continue;
          }
          const record = await tx.submissionByRequest(conversation.id, requestId);
          if (record && run.inputs.includes(record.id)) return true;
        }
        return false;
      }, context);
      if (own) await this.stopConversation(conversation, owner, () => true, { runId });
    }
  }

  /** How the request of the live turn reached the chat. */
  private async turnSource(id: ConversationId, inputs: readonly SubmissionId[]) {
    return this.harness.commit(async (tx) => {
      for (const input of inputs) {
        const submission = await tx.submission(input);
        const entry = submission?.entry === undefined ? undefined : await tx.entry(InputEntry, submission.entry);
        if (!submission || !entry) continue;
        const surface = entry.data.surface;
        return {
          ...(submission.requestId !== undefined && { turnRequest: submission.requestId }),
          ...((surface === "web" || surface === "slack" || surface === "mattermost" || surface === "discord") && { surface }),
        };
      }
    }, context);
  }

  async agentTurnLive(ref: string, owner: string, turnKey: string) {
    const conversation = (await this.reportTarget(ref, owner))?.conversation;
    if (!conversation) return false;
    const live = await this.harness.snapshot(LiveDoc, conversation.id, context);
    return !!live?.run && turnKey === `${this.agent.id}:${conversation.id}:${await runIdFor(this.harness, conversation, live.run)}`;
  }

  /** Admits a report group as its own turn: only when the conversation is idle. */
  async deliverAgentReport(delivery: AgentReportDelivery): Promise<AgentReportAdmission> {
    const { owner, ref, reports, conversationId, request, due } = delivery;
    // The owner can lose access to the agent while the runs work.
    if (teamRunAgent(owner) === undefined && !await this.mayReadFeed(owner, owner)) return { state: "unavailable" };
    const target = await this.reportTarget(ref, owner);
    if (!target) return { state: "unavailable" };
    const { conversation, child, threadGone } = target;
    const id = conversation.id;
    // As after lost agent access: the report stays with the asked agent and does not go to Main.
    if (!await this.threadMayRun(id)) return { state: "unavailable" };
    const requestId = child ? delivery.requestId : "web:" + delivery.requestId + (threadGone ? ":main" : "");
    const text = threadGone ? `Thread ${ref.slice("thread:".length)}:\n${delivery.text}` : delivery.text;
    const find = () => conversation.commit((tx) => tx.submissionByRequest(id, requestId), context);
    const result = await this.mutateConversation(id, async () => {
      const existing = await find();
      if (existing) return { submissionId: existing.id, duplicate: true };
      if (!due() || this.admissions.has(id) || this.review.reviewWindowOpen(id)) return;
      if ((await this.harness.snapshot(LiveDoc, id, context))?.run) return;
      const configuration = await this.configureFor(id);
      // The request is not the latest user message when the user wrote again.
      const later = request && !threadGone
        ? feedItems((await this.feed.read(conversation)).records).filter((item) => item.role === "user").at(-1)?.id !== request.id
        : false;
      // The right can go while the turn is prepared.
      await this.checkConversationScope(id);
      return conversation.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, id);
        if (live.run || (await tx.doc(InboxDoc, id)).items.some(({ mode }) => mode !== "write") || !due()) return;
        // The next try sends the report of a closed or deleted thread to Main.
        if (ref.startsWith("thread:") && !threadGone) {
          const thread = (await tx.doc(ThreadMap)).threads[ref.slice("thread:".length)];
          if (!thread || thread.closed) return;
        }
        await configure(tx, id, configuration.change);
        await setModelPolicy(tx, id, configuration.primary, configuration.fallback);
        const timestamp = Date.now();
        const submissionId = await conversation.admit(tx, {
          type: "input", requestId, content: text, whenBusy: "followUp", onAbort: "keep",
          entry: child
            ? { kind: ChildInputEntry.kind, data: { timestamp, surface: "agent" as const, name: "Agent reports", owner, text,
              // An agent run keeps the report as its input. A job or webhook run shows it as a chat does.
              ...(!this.isAgentRunConversation(id) && { agentReports: { conversationId, reports } }) } }
            : { kind: InputEntry.kind, data: {
              timestamp, text, surface: "web" as const, sender: { id: owner, name: "Agent reports" },
              route: { surface: "web" as const, user: owner }, extension: true as const,
              agentReports: { conversationId, reports, ...(request && !threadGone && { request: { ...request, later } }) },
            } },
        });
        return { submissionId, duplicate: false };
      }, context);
    }).catch((error: unknown) => {
      // Not "busy": a right that comes back before the next try must not deliver a refused report.
      if (!(error instanceof ThreadScopeRefused)) throw error;
      return "refused" as const;
    });
    if (result === "refused") return { state: "unavailable" };
    if (!result) return { state: "busy" };
    const submission = await this.harness.submission(result.submissionId, context);
    if (!submission) return { state: "busy" };
    if (child) return { state: "admitted", settled: this.agentOutcome(conversation, submission) };
    void this.attachSubmission(conversation, submission, owner, !result.duplicate).then((wait) => wait())
      .catch((error: unknown) => logError("Could not complete an agent report turn", error, { agentId: this.agent.id }));
    return { state: "admitted" };
  }

  /** The conversation of the request, when the live turn is a wake-up turn. */
  private async reportedConversation(id: ConversationId, inputs: readonly SubmissionId[]) {
    return this.harness.commit(async (tx) => {
      const pending = new Set(inputs);
      for (const input of pending) {
        const submission = await tx.submission(input);
        if (submission?.type === "continue") {
          for (const original of await fallbackOriginalInputs(tx, id, input)) pending.add(original);
        }
        const entry = submission?.entry === undefined ? undefined : await tx.entry(InputEntry, submission.entry);
        const reported = entry && "agentReports" in entry.data ? entry.data.agentReports : undefined;
        if (reported) return reported.conversationId;
      }
    }, context);
  }

  /** Identifies the turn that asks another agent, for the ask_agent tool. */
  async agentCallerContext(id: ConversationId): Promise<AgentCallerContext | undefined> {
    const owner = this.owners.get(id) ?? await this.teamOwnerOf(id);
    // ask_agent does not exist in rooms, also in a room thread that a channel opens.
    if (!owner || this.rooms?.sessionRef(id) !== undefined) return;
    const userName = teamRunAgent(owner) !== undefined ? "the team" : (owner === "local" ? localUserName() : await accountName(owner)) ?? "the user";
    const background = await this.backgroundCaller(id);
    if (background) return { owner, userName, caller: background };
    const sessionKey = this.agentRunSessionKeyOf(id);
    if (sessionKey === undefined && !this.mainIds.has(id) && !(this.threadIds.has(id) && !this.sharedScopes.has(id))) return;
    const conversation = await this.harness.conversation(id, context);
    if (!conversation) return;
    const live = await this.harness.snapshot(LiveDoc, id, context);
    const turnRunId = live?.run ? await runIdFor(this.harness, conversation, live.run) : "none";
    const turnKey = `${this.agent.id}:${id}:${turnRunId}`;
    if (sessionKey !== undefined) return { owner, userName, caller: { kind: "agent-run", sessionKey, turnKey } };
    const conversationId = live?.run ? await this.reportedConversation(id, live.run.inputs) : undefined;
    const request = feedItems((await this.feed.read(conversation)).records).filter((item) => item.role === "user").at(-1);
    const source = live?.run ? await this.turnSource(id, live.run.inputs) : undefined;
    const threadId = this.threadIds.get(id);
    const threadTitle = threadId === undefined ? undefined : (await this.harness.snapshot(ThreadMap, context))?.threads[threadId]?.title;
    return {
      owner, userName,
      caller: { kind: "chat", sessionRef: this.sessionRef(id), turnKey, requestText: request?.text ?? "",
        ...(request && { requestAt: request.timestamp }),
        ...(request && { requestId: request.id }), ...(conversationId && { conversationId }),
        ...(this.deviceTurnTokens.has(id) && { deviceTurnToken: this.deviceTurnTokens.get(id) }),
        ...(threadTitle && { threadTitle }), ...source },
    };
  }

  /** The team owner of a team job or webhook, or of an agent run that one of them asked for. */
  private async teamOwnerOf(id: ConversationId) {
    const key = this.childKeys.get(id);
    const child = key === undefined ? undefined : (await this.harness.snapshot(MainMap, context))?.children?.[key];
    if (!child) return;
    return child.teamOwner ?? (child.teamParent === undefined ? undefined : teamRunOwner(this.agent.id));
  }

  private async backgroundCaller(id: ConversationId): Promise<AgentCallerContext["caller"] | undefined> {
    const run = this.childKeys.get(id);
    const child = run === undefined ? undefined : (await this.harness.snapshot(MainMap, context))?.children?.[run];
    const conversation = await this.harness.conversation(id, context);
    if (!run || !child || child.kind === "agent" || !conversation) return;
    const live = await this.harness.snapshot(LiveDoc, id, context);
    const turnKey = `${this.agent.id}:${id}:${live?.run ? await runIdFor(this.harness, conversation, live.run) : "none"}`;
    const first = await conversation.commit(async (tx) => {
      const input = await tx.submissionByRequest(id, run);
      return input?.entry === undefined ? undefined : tx.entry(ChildInputEntry, input.entry);
    }, context);
    const source: AgentConversationSource = child.kind === "job"
      ? { run, name: child.name, kind: "job", schedule: JSON.parse(child.schedule!) as Schedule } : { run, name: child.name, kind: "webhook" };
    if (child.teamParent !== undefined) source.team = true;
    return { kind: "background", source, turnKey, requestText: first?.data.text ?? "", ...(first && { requestAt: first.data.timestamp }) };
  }

  /** The agents that the turn in this conversation can ask with ask_agent. */
  async askableAgents(id: ConversationId) {
    const service = this.options.agentRuns;
    if (!service) return;
    const ctx = await this.agentCallerContext(id);
    if (!ctx) return;
    const agents = await service.askableAll(ctx.owner, this.agent.id);
    // With no agent to ask, the tool stays for the status and stop of its own runs.
    return agents.length || service.hasRuns({ ...ctx, callerAgentId: this.agent.id }) ? agents : undefined;
  }

  private async agentRunChild(sessionKey: string) {
    const child = (await this.harness.snapshot(MainMap, context))?.children?.[sessionKey];
    if (child?.kind !== "agent") return;
    return await this.harness.conversation(child.id, context) ?? undefined;
  }

  private async agentRunSubmission(sessionKey: string, requestId: string) {
    const conversation = await this.agentRunChild(sessionKey);
    if (!conversation) return;
    const submission = await this.submissionOf(conversation, requestId);
    return submission ? { conversation, submission } : undefined;
  }

  private async agentRunStatus(conversation: Conversation, submission: Submission) {
    const status = await submission.status(context);
    // A fallback can still answer an input that a model error left unanswered.
    if (status.status !== "unanswered" || status.reason !== "model_error") return status;
    return await readFallbackStatus(this.harness, conversation, submission.id) ?? status;
  }

  private agentOutcome(conversation: Conversation, submission: Submission): Promise<AgentChildOutcome> {
    return this.waitForChild(conversation, submission, "").then(
      async (result): Promise<AgentChildOutcome> => result.meta.aborted
        ? { state: "stopped", ...((await submission.status(context)).entry === undefined && { unread: true as const }) }
        : {
          state: "done", reply: result.payloads[0]?.text ?? "",
          answerEntry: answerEntryOf(await this.agentRunStatus(conversation, submission)),
        },
      (error: unknown): AgentChildOutcome | Promise<never> => {
        // Shutdown rejects the wait. The run stays live so that the next start can reconcile it.
        if (this.activeWorkClosed) return new Promise<never>(() => {});
        return { state: "failed", error: error instanceof Error ? error.message : String(error) };
      },
    );
  }

  private async admitChild({ key, scope, kind, name, text, deliveryId, signal, onCommitted, requestId = key, noSeed, caller, schedule, noTrace }: ChildAdmission) {
    const { owner, teamParent, teamOwner } = scope;
    signal?.throwIfAborted();
    const identity = await this.harness.commit(async (tx) => {
      const map = await tx.doc(MainMap);
      map.children ??= {};
      const existing = map.children[key];
      if (existing && (existing.owner !== owner || existing.teamParent !== teamParent)) return;
      let parentId: ConversationId | undefined;
      if (teamParent !== undefined) {
        map.teamParents ??= {};
        const parent = map.teamParents[teamParent];
        parentId = parent?.id ?? (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
        map.teamParents[teamParent] = { id: parentId, kind, name };
      }
      const child = existing ?? (map.children[key] = {
        id: (await tx.createConversation({ ownership: { kind: "ownerless" } })).id, ...scope, kind, name, ...(caller !== undefined && { caller }),
        ...(schedule && { schedule: JSON.stringify(schedule) }),
        ...(noTrace && { noTrace }),
        ...(teamParent !== undefined && { createdAt: Date.now() }),
      });
      return { id: child.id, parentId };
    }, context);
    if (!identity) return;
    const { id, parentId } = identity;
    this.registerChild(id, key, kind, owner, teamParent, teamOwner === undefined ? parentId : id);
    await this.registerProviderSession(id);
    const conversation = await this.harness.conversation(id, context);
    if (!conversation) throw new Error("Could not open Durable background conversation.");

    const { submissionId, duplicate } = await this.mutateConversation(id, async () => {
      const existing = await conversation.commit((tx) => tx.submissionByRequest(id, requestId), context);
      if (existing) return { submissionId: existing.id, duplicate: true };
      const { change, primary, fallback } = await this.configureFor(id);
      signal?.throwIfAborted();
      const seedKey = key + ":seed";
      if (!noSeed && !await conversation.commit((tx) => tx.submissionByRequest(id, seedKey), context)) {
        const parent = parentId === undefined ? await this.mainFor(owner!)
          : await this.harness.conversation(parentId, context);
        const transcript = parent ? handoffTranscript((await this.feed.read(parent)).records) : [];
        const memoryKey = parentId === undefined ? "user:" + owner : sharedMemoryKey(parentId);
        const memory = await this.harness.snapshot(MemoryDoc, memoryKey, context);
        const memoryText = memory && renderMemory(memory, COMPACTION_MEMORY_CHARS);
        const maxChars = this.handoffMaxChars(primary, fallback);
        const seed = buildHandoff({ transcript, memory: memoryText ? { text: memoryText } : undefined, maxChars }).text;
        // Durable accepts one submit per transaction. Persist the seed first and reuse it after a crash.
        await conversation.submit({
          type: "write", requestId: seedKey,
          entry: { kind: ChildSeedEntry.kind, model: [{ role: "user", timestamp: Date.now(), content: seed }] },
        }, context);
      }
      const timestamp = Date.now();
      const submissionId = await conversation.commit(async (tx) => {
        await configure(tx, id, change);
        await setModelPolicy(tx, id, primary, fallback);
        signal?.throwIfAborted();
        return conversation.admit(tx, {
          type: "input", requestId,
          content: kind === "webhook" ? `[from ${name.replace(/[\r\n[\]]/g, " ")} via webhook]\n${text}` : text,
          entry: { kind: ChildInputEntry.kind, data: { timestamp, surface: kind, name, ...(owner !== undefined && { owner }), text, ...(deliveryId !== undefined && { deliveryId }) } },
        });
      }, context);
      return { submissionId, duplicate: false };
    });
    await onCommitted?.();
    await this.options.afterInputCommit?.();
    const submission = await this.harness.submission(submissionId, context);
    if (!submission) throw new Error("Could not find the admitted Durable background input.");
    return { conversation, submission, duplicate };
  }

  private registerChild(id: ConversationId, key: string, kind: BackgroundChild["kind"], owner?: string, teamParent?: string, parentId?: ConversationId) {
    this.childKeys.set(id, key);
    this.childKinds.set(id, kind);
    // An agent run of a team has no team parent: it is its own scope.
    const scopeKey = teamParent ?? (kind === "agent" && parentId === id ? key : undefined);
    if (scopeKey !== undefined && parentId !== undefined) {
      const scope = { key: scopeKey, parentId };
      this.teamScopes.set(parentId, scope);
      this.teamScopes.set(id, scope);
    } else if (owner !== undefined) {
      this.owners.set(id, owner);
    }
  }

  private waitForChild(conversation: Conversation, submission: Submission, owner: string) {
    // By submission: a resumed agent run uses the same conversation as the run before it.
    let result = this.settlingChildren.get(submission.id);
    if (!result) {
      result = this.attachSubmission(conversation, submission, owner, false).then((wait) => wait())
        .finally(() => this.settlingChildren.delete(submission.id));
      this.settlingChildren.set(submission.id, result);
    }
    return result;
  }

  private async writeChildDigest(id: ConversationId, status: "done" | "unanswered" | "aborted", turn: SubmissionId, answer?: string) {
    const key = this.childKeys.get(id);
    if (!key || this.waitingDigests.has(key)) return;
    const child = (await this.harness.snapshot(MainMap, context))?.children?.[key];
    // An agent run returns its answer to the caller, not to Main or to memory.
    if (!child || child.kind === "agent" || child.noTrace) return;
    // A digest is written once, so it waits for the last turn of the run.
    const background = this.options.agentRuns?.backgroundState(this.agent.id, key);
    // A stop or a failure is final, also when the last turn said "done" before a restart.
    if (background?.ended) status = background.ended.failure ? "unanswered" : "aborted";
    else if (background?.waiting) return;
    else if (background?.report) {
      const conversation = await this.harness.conversation(id, context);
      if (conversation && (await this.submissionOf(conversation, background.report))?.id !== turn) return;
    }
    const scope = this.teamScopes.get(id);
    const memoryKey = scope ? sharedMemoryKey(scope.parentId) : "user:" + child.owner;
    const registered = await this.harness.commit(async (tx) => {
      const memory = await tx.doc(MemoryDoc, memoryKey, null);
      // Recovery can see a later failure note, but the original range is final.
      if (memory.sources?.[id]) return;
      const last = await tx.latestEntryId(id);
      if (last !== undefined && recordMemorySource(memory, id, last, child.name)) return last;
    }, context);
    if (registered !== undefined) this.keeper.noteSource(memoryKey, id, registered);
    await this.options.afterChildSettlement?.();
    const parent = scope ? await this.harness.conversation(scope.parentId, context) : await this.openMain(child.owner!);
    if (!parent) throw new Error("Could not open Durable background parent.");
    const label = status === "done" ? "completed" : status === "aborted" ? "stopped" : "failed";
    // Before the cut: a cut block keeps its source.
    const excerpt = answer ? oneLine(plainText(answer)).slice(0, CHILD_DIGEST_CHARS) : "";
    const text = oneLine(child.name) + " " + label + (excerpt ? ": " + excerpt : ".");
    const writeIfIdle = () => parent.commit(async (tx) => {
      if (await tx.submissionByRequest(parent.id, key)) return true;
      // A Main write queued mid-run can enter the very next tool round.
      if (!scope && (await tx.doc(LiveDoc, parent.id)).run) return false;
      const timestamp = Date.now();
      await parent.admit(tx, {
        type: "write", requestId: key,
        entry: {
          kind: ChildDigestEntry.kind,
          data: { timestamp, text, excerpt, surface: child.kind, name: child.name, key, status },
          model: [{ role: "user", timestamp, content: text }],
        },
      });
      return true;
    }, context);
    if (await writeIfIdle() || this.waitingDigests.has(key)) return;
    // The scheduler can deliver the tick even while a Main turn is still running.
    // The persisted child settlement can reconstruct this pending digest after a restart.
    this.waitingDigests.add(key);
    void (async () => {
      do { await parent.waitForIdle(context); } while (!await writeIfIdle());
    })().catch((error: unknown) => {
      logError("Could not write Durable background digest", error, { agentId: this.agent.id });
    }).finally(() => this.waitingDigests.delete(key));
  }

  /**
   * With `first`, the thread starts with that message. Its send ID is the thread ID, so a retry gives the
   * same thread and sends nothing. A message that is not accepted leaves no thread.
   */
  async createThread(
    owner: string, options: { messageId?: string; title?: string; dashboardId?: string },
    first?: { sender: WebSender } & DurableWebInput,
  ) {
    if (!first) return this.createOwnedThread(owner, options);
    const { sender, message, attachments, clientSendId: id } = first;
    return inLane(this.sharedAdmissions, "thread-first:" + id, async () => {
      const taken = (await this.harness.snapshot(ThreadMap, context))?.threads[id];
      // Refuses a thread of another owner, and a deleted one.
      const existing = taken && await this.requireThread(owner, id);
      const described = existing ? await this.describeThread(id, existing) : await this.createOwnedThread(owner, options, undefined, id);
      const accepted = async () => {
        const conversation = await this.threadConversation(await this.requireThread(owner, id));
        return !!await conversation.commit((tx) => tx.submissionByRequest(conversation.id, "web:" + id), context);
      };
      // A retry after a lost answer. The thread can be closed by now.
      if (existing && await accepted()) return described;
      // Only an empty thread can be left from a start that stopped half way.
      if (existing?.closed || (existing && described.preview)) throw new ThreadError(409, "This send ID is taken");
      try {
        await this.acceptWebInput(sender, { message, attachments, clientSendId: id, threadId: id });
      } catch (error) {
        if (!existing && !await accepted()) await this.dropThread(id);
        throw error;
      }
      return this.describeThread(id, await this.requireThread(owner, id));
    });
  }

  /** Removes a thread that never got a message. Its send ID is free again. */
  private async dropThread(id: string) {
    const conversationId = await this.harness.commit(async (tx) => {
      const { threads } = await tx.doc(ThreadMap);
      const conversationId = threads[id]?.conversationId;
      delete threads[id];
      return conversationId;
    }, context);
    if (conversationId === undefined) return;
    this.threadIds.delete(conversationId);
    this.owners.delete(conversationId);
  }

  async continueLegacySession(owner: string, legacy: { sessionId: string; title: string; archived: boolean; messages: FullHistoryMessage[] }) {
    const agent = getAgent(this.agent.id);
    if (!agent || !await this.mayReadFeed(owner, owner)) throw new ThreadError(404, "Agent not found");
    const memory = await this.harness.snapshot(MemoryDoc, "user:" + owner, context);
    const memoryText = memory && renderMemory(memory, COMPACTION_MEMORY_CHARS);
    const fallback = isPiSdk(agent.sdk) ? agent.fallback_model : undefined;
    const hint = isPiSdk(agent.sdk)
      ? "\n\nRead ids starting with legacy: using the legacy_history tool" + (legacy.archived ? " with includeArchived: true." : ".")
      : "";
    const maxChars = this.handoffMaxChars(
      primaryModel(agent),
      fallback && { provider: fallback.provider, modelId: fallback.model },
    ) - hint.length;
    const seed = buildHandoff({
      transcript: legacyTranscript(legacy.messages, { agentId: agent.id, sessionId: legacy.sessionId }),
      memory: memoryText ? { text: memoryText } : undefined,
      templates: await readToolLabels(),
      maxChars,
    }).text + hint;
    const first = legacy.messages.find(({ role }) => role === "user");
    const title = firstLine(legacy.title, 80) || (first && firstLine(messageText(first), 80)) || undefined;
    return this.createOwnedThread(owner, { title }, seed);
  }

  private handoffMaxChars(...refs: ({ provider?: string; modelId: string } | undefined)[]) {
    // At four characters per token, reserve at most a quarter of the smaller model ceiling for the handoff.
    return Math.min(...refs.flatMap((ref) => {
      const model = ref?.provider && this.models.getModel(ref.provider, ref.modelId);
      return model ? [compactionInputCeiling(model.contextWindow, model.maxTokens)] : [];
    }));
  }

  private async createOwnedThread(
    owner: string, options: { messageId?: string; title?: string; dashboardId?: string; ownerExtension?: string; hidden?: boolean }, seed?: string,
    id: string = randomUUID(),
  ) {
    if (!await this.mayReadFeed(owner, owner)) throw new ThreadError(404, "Agent not found");
    const { title, dashboardId, messageId, ownerExtension, hidden } = options;
    const main = messageId === undefined ? undefined : await this.mainFor(owner);
    const fork = main && messageId !== undefined ? await this.feed.forkPoint(main, messageId) : undefined;
    const forkedAt = fork?.at;
    if (messageId !== undefined && forkedAt === undefined) throw new ThreadError(404, "Message not found");
    const metadata = {
      owner, createdAt: Date.now(), generation: 1, closed: false,
      summary: { preview: threadPreview(fork?.text ?? "") },
      ...(title !== undefined && { title }),
      ...(dashboardId !== undefined && { dashboardId }),
      ...(ownerExtension !== undefined && { ownerExtension }),
      ...(hidden && { hidden }),
      ...(forkedAt !== undefined && { forkedAt, forkedFrom: messageId! }),
    };
    let tabOrder = metadata.createdAt;
    const create: ConversationCreateOptions = {
      ownership: { kind: "ownerless" },
      init: async (tx, conversationId) => {
        if (seed === undefined) {
          const map = await tx.doc(ThreadMap);
          tabOrder = nextThreadOrder(map.threads, owner, metadata.createdAt);
          map.threads[id] = { ...metadata, conversationId, tabOrder };
        }
        if (main) {
          const parent = await tx.doc(ReviewDoc, main.id);
          const child = await tx.doc(ReviewDoc, conversationId);
          child.byTask = { ...parent.byTask };
        }
      },
    };
    const conversation = main && forkedAt !== undefined
      ? await main.fork(forkedAt, create, context)
      : await this.harness.createConversation(create, context);
    this.threadIds.set(conversation.id, id);
    this.owners.set(conversation.id, owner);
    await this.registerProviderSession(conversation.id);
    const thread = { ...metadata, conversationId: conversation.id };
    if (seed !== undefined) {
      // Publish the owner record only once the seed is committed, so first sends always see it.
      await conversation.commit(async (tx) => {
        await conversation.admit(tx, {
          type: "write", requestId: "thread-seed:" + id,
          entry: { kind: ThreadSeedEntry.kind, model: [{ role: "user", content: seed, timestamp: Date.now() }] },
        });
        const { threads } = await tx.doc(ThreadMap);
        tabOrder = nextThreadOrder(threads, owner, metadata.createdAt);
        threads[id] = { ...thread, tabOrder, seeded: true };
      }, context);
    }
    return this.describeThread(id, { ...thread, tabOrder });
  }

  private threadExtension(thread: ThreadRecord) {
    if (!thread.ownerExtension || !isPrivateThread(thread, thread.owner)) return;
    const id = thread.ownerExtension;
    const extension = this.runtime.getLoadedExtensions().find((item) => item.id === id);
    if (!extension || !this.runtime.isEnabled(id, loadConfig())) return { id, extension, off: true as const };
    return { extension, off: false as const };
  }

  /**
   * A private thread that an extension created runs only while that extension allows it. Each refusal is a
   * `DurableAccessDenied`: any other error stops the open of the agent for all people.
   */
  private async checkThreadScope(threadId: string, thread: ThreadRecord | undefined) {
    if (!thread) return;
    const scope = this.threadExtension(thread);
    if (!scope) return;
    if (scope.off) throw new ThreadScopeRefused(`This thread belongs to the extension "${scope.id}", which is off.`);
    try {
      return await scope.extension.getPrivateThreadScope?.(getAgent(this.agent.id) ?? this.agent, { owner: thread.owner, threadId });
    } catch (error) {
      throw new ThreadScopeRefused(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * The scope of a thread for a turn. The model and the thinking level are read once, when the turn is configured
   * (`next`), and stay with the turn until it ends, also after a restart.
   */
  private async turnScope(id: ConversationId, next = false) {
    const scope = await this.checkConversationScope(id);
    if (!scope || next) return scope;
    const [live, policy] = await Promise.all([this.harness.snapshot(LiveDoc, id, context), getModelPolicy(this.harness, id)]);
    const lead = live?.run && policy.primary?.lead;
    return lead ? { ...scope, model: lead.model, thinking: lead.thinking } : scope;
  }

  /**
   * The agent of the running turn of a conversation. With the scope of its thread, an idle conversation gives the agent
   * of its next turn. Only a thread with its own model differs from the agent of the host.
   */
  private async turnAgent(id: ConversationId | undefined, scope?: PrivateThreadScope): Promise<AgentConfig> {
    const agent = getAgent(this.agent.id) ?? this.agent;
    if (id === undefined) return agent;
    const [live, policy] = await Promise.all([this.harness.snapshot(LiveDoc, id, context), getModelPolicy(this.harness, id)]);
    const lead = (live?.run && policy.primary?.lead) || scope;
    return lead ? leadAgent(agent, lead.model, lead.thinking) : agent;
  }

  private async checkConversationScope(id: ConversationId) {
    const threadId = this.threadIds.get(id);
    if (threadId === undefined) return;
    return this.checkThreadScope(threadId, (await this.harness.snapshot(ThreadMap, context))?.threads[threadId]);
  }

  /**
   * The conversation files that take the reply files of a run that the thread `ref` asked for.
   * Throws `ThreadScopeRefused` when the thread is refused.
   */
  async replyFilesSession(ref: string) {
    const threadId = ref.slice("thread:".length);
    const thread = (await this.harness.snapshot(ThreadMap, context))?.threads[threadId];
    // Nobody can ask an extension about its deleted thread, so the files must not move to another folder.
    if (!thread || (thread.ownerExtension && !isPrivateThread(thread, thread.owner))) {
      throw new ThreadScopeRefused("The thread that asked no longer exists.");
    }
    const scope = await this.checkThreadScope(threadId, thread);
    return scope?.sandbox && (getAgent(this.agent.id) ?? this.agent).sandbox?.enabled ? ref : DURABLE_MAIN_SESSION_ID;
  }

  private async threadMayRun(id: ConversationId) {
    return this.checkConversationScope(id).then(() => true, (error: unknown) => {
      if (!(error instanceof DurableAccessDenied)) throw error;
      return false;
    });
  }

  private async requireThread(owner: string, id: string) {
    const map = await this.harness.snapshot(ThreadMap, context);
    const thread = map?.threads[id];
    if (!isPrivateThread(thread, owner) || !await this.mayReadFeed(owner, owner)) {
      throw new ThreadError(404, "Thread not found");
    }
    return thread;
  }

  private threadOrGone(owner: string, ref: string) {
    return this.requireThread(owner, ref.slice("thread:".length)).catch((error: unknown) => {
      if (!(error instanceof ThreadError) || (error.status !== 404 && error.status !== 409)) throw error;
    });
  }

  private async reportConversationRef(conversationId: ConversationId) {
    if (this.mainIds.has(conversationId)) return "main";
    const room = this.rooms?.reportRef(conversationId);
    if (room) return room;
    const threadId = this.threadIds.get(conversationId);
    if (threadId === undefined) return;
    const thread = (await this.harness.snapshot(ThreadMap, context))?.threads[threadId];
    if (thread && !thread.roomId && !thread.parent) return threadRef(threadId);
  }

  private async openSurfaceThread(owner: string, ingress: ChannelIngress, room?: RoomMembership, parent?: SharedParentRef) {
    const key = surfaceThreadKey(ingress);
    const [id, conversationId] = await this.harness.commit(async (tx) => {
      const { threads } = await tx.doc(ThreadMap);
      const existing = findSurfaceThread(threads, owner, key, room, parent);
      if (existing) return [existing[0], existing[1].conversationId] as const;
      const id = randomUUID();
      const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
      const thread: ThreadRecord = {
        owner, conversationId: conversation.id, surfaceKey: key, createdAt: this.now(), generation: 1, closed: false,
        ...(room && { roomId: room.roomId, membershipGeneration: room.generation }),
        ...(parent && { parent }),
        // Room and shared channel threads are in no thread list.
        ...(!room && !parent && { summary: { preview: "" } }),
      };
      threads[id] = thread;
      return [id, conversation.id] as const;
    }, context);
    const conversation = await this.threadConversation({ conversationId });
    this.threadIds.set(conversation.id, id);
    if (room) await this.rooms?.registerThread(room.roomId, conversation.id, owner, room.generation);
    else {
      if (parent) this.sharedScopes.set(conversation.id, this.sharedScopes.get(parent.id)!);
      else this.owners.set(conversation.id, owner);
      await this.registerProviderSession(conversation.id);
    }
    return conversation;
  }

  private async threadConversation(thread: Pick<ThreadRecord, "conversationId">) {
    const conversation = await this.harness.conversation(thread.conversationId, context);
    if (!conversation) throw new ThreadError(404, "Thread not found");
    return conversation;
  }

  private async seedThread(conversation: Conversation, id: string, allowClosed: boolean) {
    await conversation.commit(async (tx) => {
      const thread = (await tx.doc(ThreadMap)).threads[id]!;
      if (thread.closed && !allowClosed) throw new ThreadError(409, "Thread is closed");
      if (thread.seeded) return;
      const seed = thread.roomId
        ? this.rooms?.handoff(thread.roomId)
        : renderMemory(await tx.doc(MemoryDoc, this.memoryKey(conversation.id)!, null), COMPACTION_MEMORY_CHARS);
      if (seed) await conversation.admit(tx, {
        type: "write",
        requestId: "thread-seed:" + id,
        entry: { kind: ThreadSeedEntry.kind, model: [{ role: "user", content: thread.roomId ? seed : "Agent memory\n" + seed, timestamp: Date.now() }] },
      });
      thread.seeded = true;
    }, context);
  }

  private sessionRef(id: ConversationId) {
    const room = this.rooms?.sessionRef(id);
    if (room !== undefined) return room;
    const shared = this.sharedScopes.get(id);
    if (shared) return shared.key;
    const childKey = this.childKeys.get(id);
    if (childKey !== undefined) return childKey;
    const team = this.teamScopes.get(id);
    if (team) return team.key;
    const threadId = this.threadIds.get(id);
    return threadId === undefined ? DURABLE_MAIN_SESSION_ID : threadRef(threadId);
  }

  private async threadsFor(owner: string) {
    const map = await this.harness.snapshot(ThreadMap, context);
    return Object.fromEntries(Object.entries(map?.threads ?? {}).filter(([, thread]) => isPrivateThread(thread, owner)));
  }

  /** The threads of `threadsFor` that a list can show. A read by ID and `quiescent` take all of them. */
  private async listableThreads(owner: string) {
    return Object.fromEntries(Object.entries(await this.threadsFor(owner)).filter(([, thread]) => !thread.hidden));
  }

  private async describeThread(id: string, thread: ThreadRecord) {
    return describeThread(id, thread, thread.summary ?? (await this.readSummary(thread)).summary);
  }

  /** Builds a summary from the full history. `through` is the newest entry that it saw. */
  private async readSummary(thread: ThreadRecord) {
    const conversation = await this.harness.conversation(thread.conversationId, context);
    const read = conversation && await this.feed.read(conversation);
    return {
      summary: summarizeThread(thread, read ? feedItems(read.records) : []),
      through: read?.entries.at(-1)?.id,
    };
  }

  async threadTitles(owner: string): Promise<ReadonlyMap<string, string>> {
    const threads = await this.threadsFor(owner);
    return new Map(Object.entries(threads).flatMap(([id, thread]) =>
      thread.title ? [[threadRef(id), thread.title]] : []));
  }

  async listThreads(owner: string) {
    if (!await this.mayReadFeed(owner, owner)) throw new ThreadError(404, "Agent not found");
    const threads = await this.listableThreads(owner);
    const built = await Promise.all(Object.entries(threads).filter(([, thread]) => !thread.summary)
      .map(async ([id, thread]) => ({ id, thread, ...await this.readSummary(thread) })));
    if (built.length) await this.saveSummaries(built);
    const summaries = new Map(built.map(({ id, summary }) => [id, summary]));
    const descriptions = Object.entries(threads).map(([id, thread]) =>
      describeThread(id, thread, thread.summary ?? summaries.get(id)!));
    return descriptions.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  /** A thread that changed after its read gets no summary here. The next list builds it again. */
  private async saveSummaries(built: { id: string; summary: ThreadSummary; through?: EntryId }[]) {
    await this.harness.commit(async (tx) => {
      const { threads } = await tx.doc(ThreadMap);
      for (const { id, summary, through } of built) {
        const thread = threads[id];
        if (!thread || thread.summary || await tx.latestEntryId(thread.conversationId) !== through) continue;
        // A queued input is not an entry yet. It can be the first message, which gives the title.
        if (summary.title === undefined &&
          (await tx.doc(InboxDoc, thread.conversationId)).items.some(({ mode }) => mode !== "write")) continue;
        thread.summary = summary;
      }
    }, context);
  }

  async reorderThreads(owner: string, ids: string[]) {
    if (!await this.mayReadFeed(owner, owner)) throw new ThreadError(404, "Agent not found");
    await this.harness.commit(async (tx) => {
      const { threads } = await tx.doc(ThreadMap);
      const ordered = [...new Set(ids)].flatMap((id) => {
        const thread = threads[id];
        return thread && isPrivateThread(thread, owner) && !thread.closed
          ? [thread] : [];
      });
      const slots = ordered.map(threadOrder).sort((a, b) => a - b);
      let previous = -Infinity;
      for (const [index, thread] of ordered.entries()) {
        previous = Math.max(slots[index]!, previous + 1);
        thread.tabOrder = previous;
      }
    }, context);
  }

  /** `reason` is set only when the agent closes. A close by the user writes no record. */
  async closeThread(owner: string, id: string, generation: number, reason?: string) {
    if (id === DURABLE_MAIN_SESSION_ID || id === "main") throw new ThreadError(400, "Main cannot be closed");
    const record = await this.requireThread(owner, id);
    const conversation = await this.threadConversation(record);
    return this.mutateConversation(conversation.id, async () => {
      const thread = await this.requireThread(owner, id);
      if (thread.generation !== generation) throw new ThreadError(409, "Stale generation");
      if (!thread.closed) await this.archiveThread(conversation, id, false, reason);
      const closed = await this.finishThreadClose(id, { ...thread, closed: true }, conversation, true);
      await this.publishThreadUpdate(owner, id);
      return closed;
    });
  }

  private async publishThreadUpdate(owner: string, id: string) {
    if (this.listeners.has(owner) && await this.mayReadFeed(owner, owner)) {
      this.publish(owner, { type: "history_updated", agentId: this.agent.id, sessionId: threadRef(id) });
    }
  }

  private async threadCloseTool(caller: ConversationId, args: unknown) {
    const owner = this.owners.get(caller)!;
    const { thread: input, reason: given } = (args ?? {}) as { thread?: unknown; reason?: unknown };
    const reason = typeof given === "string" ? oneLine(given) : "";
    if (!reason) return { isError: true, error: "reason is required: say in one line why you close the thread." };
    // Only an omitted input means the current thread. An empty reference names no thread.
    const id = typeof input === "string" ? input.trim().replace(/^thread:/, "") : this.threadIds.get(caller) ?? DURABLE_MAIN_SESSION_ID;
    try {
      if (id === DURABLE_MAIN_SESSION_ID || id === "main") throw new ThreadError(400, "Main cannot be closed");
      const thread = await this.requireThread(owner, id);
      // No list shows it: a close would send the next wake-up to Main unseen.
      if (thread.hidden) throw new ThreadError(409, "An extension manages this thread. You cannot close it.");
      const { title } = await this.describeThread(id, thread);
      if (thread.closed) {
        // A close that stopped half way has no note yet. The same steps complete it.
        if (thread.digestedGeneration !== thread.generation) await this.closeThread(owner, id, thread.generation);
        return `Thread ${JSON.stringify(title)} is already closed.`;
      }
      if (id === this.threadIds.get(caller)) {
        // A plain commit: a Stop holds this conversation's lane while it aborts the run.
        await this.harness.commit(async (tx) => {
          const stored = (await tx.doc(ThreadMap)).threads[id]!;
          stored.closeRequest = stored.generation;
          stored.closeReason = reason;
        }, context);
        return "This thread closes after your reply.";
      }
      await this.closeThread(owner, id, thread.generation, reason);
      return `Closed thread ${JSON.stringify(title)}.`;
    } catch (error) {
      if (error instanceof ThreadError) return { isError: true, error: error.message };
      throw error;
    }
  }

  async renameThread(owner: string, id: string, title: string) {
    if (id === DURABLE_MAIN_SESSION_ID || id === "main") throw new ThreadError(400, "Main cannot be renamed");
    const clean = firstLine(title, 80);
    if (!clean) throw new ThreadError(400, "Thread title is required");
    const record = await this.requireThread(owner, id);
    const conversation = await this.threadConversation(record);
    return this.mutateConversation(conversation.id, async () => {
      await this.requireThread(owner, id);
      const stored = await conversation.commit(async (tx) => {
        const thread = (await tx.doc(ThreadMap)).threads[id];
        if (!thread || thread.deletedAt !== undefined) throw new ThreadError(404, "Thread not found");
        thread.title = clean;
        // A nested object of a draft cannot be read after the commit.
        return { ...thread, ...(thread.summary && { summary: { ...thread.summary } }) };
      }, context);
      this.options.agentRuns?.setThreadTitle(owner, this.agent.id, threadRef(id), clean);
      await this.publishThreadUpdate(owner, id);
      return this.describeThread(id, stored);
    });
  }

  async reopenThread(owner: string, id: string) {
    const record = await this.requireThread(owner, id);
    const conversation = await this.threadConversation(record);
    return this.mutateConversation(conversation.id, async () => {
      const thread = await this.requireThread(owner, id);
      if (!thread.closed) return this.describeThread(id, thread);
      const closed = await this.finishThreadClose(id, thread, conversation);
      const generation = thread.generation + 1;
      const lastActivityAt = thread.surfaceKey ? this.now() : closed.lastActivityAt;
      const order = await conversation.commit(async (tx) => {
        const { threads } = await tx.doc(ThreadMap);
        const stored = threads[id]!;
        stored.tabOrder = nextThreadOrder(threads, owner, this.now());
        stored.closed = false;
        stored.generation = generation;
        if (stored.surfaceKey) stored.lastActivityAt = lastActivityAt;
        return stored.tabOrder;
      }, context);
      this.nudgeActivity(conversation.id, owner);
      return { ...closed, closed: false, generation, lastActivityAt, order };
    });
  }

  async deleteThread(owner: string, id: string) {
    if (id === DURABLE_MAIN_SESSION_ID || id === "main") throw new ThreadError(400, "Main cannot be deleted");
    const conversation = await this.threadConversation(await this.requireThread(owner, id));
    await this.mutateConversation(conversation.id, async () => {
      const thread = await this.requireThread(owner, id);
      if (!thread.closed) throw new ThreadError(409, "Close the thread before deleting it");
      await this.deleteClosedThread(owner, id, conversation);
    });
  }

  private async deleteClosedThread(owner: string, id: string, conversation: Conversation) {
    const provider = await this.harness.snapshot(ProviderDoc, conversation.id, context);
    await conversation.commit(async (tx) => {
      (await tx.doc(ThreadMap)).threads[id]!.deletedAt = this.now();
    }, context);
    this.threadIds.delete(conversation.id);
    this.owners.delete(conversation.id);
    if (provider) this.providerConversations.delete(provider.sessionId);
    const main = await this.mainFor(owner);
    const listeners = main && this.feedListeners.get(main.id);
    if (main && listeners?.size) {
      const key = closeKey(id);
      for (const refresh of listeners) refresh(key);
    }
  }

  private async archiveThread(conversation: Conversation, id: string, onlyIfIdle: boolean, reason?: string) {
    const archived = await conversation.commit(async (tx) => {
      if ((await tx.doc(LiveDoc, conversation.id)).run) {
        if (onlyIfIdle) return false;
        throw new ThreadError(409, "Stop the thread before closing it");
      }
      if (onlyIfIdle && (await tx.doc(InboxDoc, conversation.id)).items.some(({ mode }) => mode !== "write")) return false;
      const thread = (await tx.doc(ThreadMap)).threads[id]!;
      thread.closed = true;
      if (reason !== undefined) thread.agentClose = { reason, at: this.now(), generation: thread.generation };
      return true;
    }, context);
    if (archived) {
      const owner = this.owners.get(conversation.id);
      if (owner !== undefined) this.nudgeActivity(conversation.id, owner, true);
      await this.options.afterThreadArchive?.();
    }
    return archived;
  }

  private now() {
    return this.options.now?.() ?? Date.now();
  }

  private wakeThreadSweep() {
    this.threadSweep ??= this.sweepThreads().catch((error: unknown) => {
      logError("Could not scan Durable channel threads", error, { agentId: this.agent.id });
    }).finally(() => { this.threadSweep = undefined; });
  }

  private async sweepThreads() {
    const map = await this.harness.snapshot(ThreadMap, context);
    const now = this.now();
    for (const [id, candidate] of Object.entries(map?.threads ?? {})) {
      if (!threadCloseDue(candidate, now) || this.conversationMutations.has(candidate.conversationId)) continue;
      // A room thread close updates both stores. Channel input holds the ingress
      // fence while recovering a close, but the idle sweep enters on its own.
      const maintenance = candidate.roomId ? this.options.maintenance : undefined;
      const release = maintenance?.tryEnter();
      if (maintenance && !release) continue;
      try {
        await this.closeDueThread(id, candidate);
      } finally {
        release?.();
      }
    }
    const links = (await this.harness.snapshot(ThreadMap, context))?.groupLinks ?? {};
    for (const [key, link] of Object.entries(links)) {
      try {
        await this.linkGroupDigest(link);
        await this.harness.commit(async (tx) => { delete (await tx.doc(ThreadMap)).groupLinks?.[key]; }, context);
      } catch (error) {
        logError("Could not link Durable group thread digest", error, { agentId: this.agent.id, threadId: link.threadId });
      }
    }
  }

  /** Closes an idle channel thread, or a thread that its agent asked to close. A busy thread stays open. */
  private async closeDueThread(id: string, candidate: ThreadRecord) {
    try {
      await this.mutateConversation(candidate.conversationId, async () => {
        const thread = (await this.harness.snapshot(ThreadMap, context))?.threads[id];
        if (!thread || !threadCloseDue(thread, this.now())) return;
        const requested = closeRequested(thread);
        // A message that waits for admission must reach an open thread.
        if (requested && this.admissions.has(thread.conversationId)) return;
        const conversation = await this.threadConversation(thread);
        if (!thread.closed && !await this.archiveThread(conversation, id, true, requested ? thread.closeReason : undefined)) return;
        await this.finishThreadClose(id, { ...thread, closed: true }, conversation, requested);
        if (requested) await this.publishThreadUpdate(thread.owner, id);
      });
    } catch (error) {
      logError("Could not close Durable thread", error, { agentId: this.agent.id, threadId: id });
    }
  }

  private async finishThreadClose(id: string, thread: ThreadRecord, conversation: Conversation, deleteIfUnused = false) {
    const { records } = await this.feed.read(conversation);
    const description = describeThread(id, thread, summarizeThread(thread, feedItems(records)));
    const ownMessages = threadMessages(thread, feedItems(records.map(subagentReportAsUser)));
    // A thread closed before its first user turn leaves nothing behind: no close note, no Memory digest.
    if (!ownMessages.some(({ role }) => role === "user")) {
      if (deleteIfUnused) {
        await this.deleteClosedThread(thread.owner, id, conversation);
        return description;
      }
      await this.harness.commit(async (tx) => {
        const stored = (await tx.doc(ThreadMap)).threads[id];
        if (stored) stored.digestedGeneration = thread.generation;
      }, context);
      return description;
    }
    const answer = ownMessages.filter(({ role }) => role === "assistant").at(-1);
    const digest = threadDigest(id, description.title, digestLine(answer?.text ?? "") || "no conclusion");
    const key = thread.parent ? sharedMemoryKey(thread.parent.id) : thread.roomId ? "room:" + thread.roomId : "user:" + thread.owner;
    const commitDigest = async () => {
      const registered = await this.harness.commit(async (tx) => {
        const threads = await tx.doc(ThreadMap);
        const stored = threads.threads[id]!;
        if (stored.digestedGeneration === thread.generation) return;
        stored.digestedGeneration = thread.generation;
        const memory = await tx.doc(MemoryDoc, key, null);
        if (!thread.roomId) memory.topics = putThreadDigest(memory.topics, digest, this.now());
        if (thread.parent) {
          const parent = (await tx.doc(MainMap)).parents?.[thread.parent.key];
          if (parent?.id !== thread.parent.id) return;
          if (parent.kind === "dm") parent.lastThreadDigest = digest.note;
          if (parent.kind === "group") {
            threads.groupLinks ??= {};
            // A failed lookup may delay Main links without blocking the next thread turn.
            threads.groupLinks[`${id}:${thread.generation}`] = {
              ingress: { ...parent.ingress }, threadId: id, generation: thread.generation, title: digest.title, note: digest.note,
            };
          }
          return;
        }
        const last = await tx.latestEntryId(conversation.id);
        if (last !== undefined && recordMemorySource(memory, conversation.id, last, description.title, thread.forkedAt)) return last;
      }, context);
      if (registered !== undefined) this.keeper.noteSource(key, conversation.id, registered);
    };
    if (thread.roomId) {
      if (this.roomStore?.room(thread.roomId)) {
        await this.roomStore.appendFromAgent(thread.roomId, this.agent.id, `thread-note:${id}:${thread.generation}`,
          { id, name: "Thread digest" }, `[thread ${JSON.stringify(digest.title)} closed] ${digest.note}`, { kind: "digest" });
        await this.options.afterThreadNote?.();
      }
      await commitDigest();
      return description;
    }
    const target = thread.parent
      ? await this.threadConversation({ conversationId: thread.parent.id })
      : await this.openMain(thread.owner);
    const surface = thread.surfaceKey?.split(":")[1];
    await this.writeThreadNote(target, `thread-note:${id}:${thread.generation}`, {
      threadKey: id, title: digest.title, note: digest.note,
      ...(surface === "slack" || surface === "mattermost" ? { surface } : {}),
    });
    if (thread.digestedGeneration !== thread.generation) {
      await this.options.afterThreadNote?.();
      await commitDigest();
    }
    return description;
  }

  private async linkGroupDigest({ ingress, threadId, generation, title, note }: GroupDigestLink) {
    const participants = await this.channels?.listChannelParticipants({ agentId: this.agent.id, ingress });
    if (!participants) throw new Error("Group DM membership is unavailable");
    for (const owner of new Set(participants.map(({ owner }) => owner))) {
      if (!owner || !await this.mayReadFeed(owner, owner)) continue;
      const main = await this.openMain(owner);
      await this.writeThreadNote(main, `group-link:${threadId}:${generation}:${owner}`, { threadKey: threadId, title, note, surface: ingress.surface, group: true });
    }
  }

  private async writeThreadNote(target: Conversation, requestId: string, note: Omit<ThreadNoteData, "timestamp">) {
    await target.commit((tx) => target.admit(tx, threadNote(requestId, note)), context);
  }

  private async openMain(owner: string) {
    // Durable serializes commits on the Session line. The map and its ownerless
    // conversation are committed together before a separate admission.
    const id = await this.harness.commit(async (tx) => {
      const map = await tx.doc(MainMap);
      const key = `main:${owner}`;
      const existing = map.conversations[key] as ConversationId | undefined;
      if (existing !== undefined) return existing;
      const created = await tx.createConversation({ ownership: { kind: "ownerless" } });
      map.conversations[key] = created.id;
      return created.id;
    }, context);
    this.owners.set(id, owner);
    this.mainIds.add(id);
    for (const opened of this.mainWaiters.get(owner) ?? []) opened(id);
    await this.registerProviderSession(id);
    await this.options.afterMainCommit?.();
    const conversation = await this.harness.conversation(id, context);
    if (!conversation) throw new Error("Could not open Durable Main.");
    return conversation;
  }

  private async admit(
    conversation: Conversation, source: Admission, eligible?: () => boolean | Promise<boolean>,
    onCommitted?: () => void | Promise<void>,
    /** Asked after the commit, to stop the run that the input interrupts. A stored input is never refused. */
    mayInterrupt = eligible,
  ) {
    const admitted = await this.admitInput(conversation, source, eligible);
    // Right after the input is committed, so a failure later still leaves the producer pin.
    await onCommitted?.();
    await this.options.afterInputCommit?.();
    if (admitted.interruptRunId !== undefined) {
      const owner = requesterOwner(source) ?? "";
      await this.stopConversation(conversation, owner, mayInterrupt ?? (() => this.mayReadFeed(owner, owner)), {
        runId: admitted.interruptRunId, pendingInput: admitted.submission.id,
      });
    }
    return admitted;
  }

  private async admitInput(conversation: Conversation, source: Admission, eligible?: () => boolean | Promise<boolean>) {
    const { requestId, surface, text } = source;
    const name = source.surface === "web" ? source.sender.name : source.actor.name;
    const id = conversation.id;
    const findDuplicate = async () => {
      const existing = await conversation.commit((tx) => tx.submissionByRequest(id, requestId), context);
      if (!existing) return;
      if (eligible && !await eligible()) throw CHANNEL_NO_LONGER_ELIGIBLE;
      const submission = await this.harness.submission(existing.id, context);
      if (!submission) throw new Error("Could not find the admitted Durable input.");
      return { submission, duplicate: true, interruptRunId: undefined, inTurn: undefined };
    };
    const existing = await findDuplicate();
    if (existing) return existing;

    // An inbox item supersedes an onYield continuation in Durable, so a distinct
    // input waits out the review window (see waitForReviewWindow).
    const previous = this.admissions.get(id) ?? Promise.resolve();
    const admission = previous.then(async () => {
      const roomInput = "notBefore" in source ? source : undefined;
      const sharedInput = "delivery" in source && !("notBefore" in source) ? source : undefined;
      const sharedHistory = sharedInput?.history;
      const historyInput = roomInput ?? (sharedHistory && sharedInput);
      const cursorKey = roomInput
        ? JSON.stringify([roomInput.delivery.room.bindingId, roomInput.route.ingress.thread])
        : sharedHistory && JSON.stringify(["shared", id]);
      let missed: string | undefined;
      if (historyInput && cursorKey) {
        const existing = await findDuplicate();
        if (existing) return existing;
        const before = historyInput.message;
        const thread = historyInput.route.ingress.thread;
        const cursors = (await this.harness.snapshot(ThreadMap, context))?.channelCursors;
        const after = cursors?.[cursorKey] ?? (!thread ? sharedHistory?.first : undefined);
        const notBefore = roomInput?.notBefore ?? sharedHistory!.first.timestamp;
        if (!sharedHistory || before.timestamp > notBefore) {
          const result = roomInput ? await roomInput.readHistory(after) : await sharedHistory!.read(notBefore, after);
          const history = result && thread
            ? { ...result, messages: result.messages.filter(({ id }) => id !== thread) }
            : result;
          missed = channelHistoryContext(history, { notBefore, before, after });
        }
      }
      let attachments = source.attachments;
      if (source.surface === "web" && attachments?.length) {
        // A concurrent admission may already have saved this send while this one was waiting.
        const existing = await findDuplicate();
        if (existing) return existing;
        attachments = await normalizeInboundAttachments(attachments).catch(() => { throw new DurableAttachmentError(); });
      }
      const sandboxFiles = attachments?.length && getAgent(this.agent.id)?.sandbox?.enabled
        ? (await this.tools.authority(id)).principal.conversationFiles
        : undefined;
      const pathFor = sandboxFiles && (async (source: string) => {
        const filename = randomUUID() + path.extname(source).slice(0, 16);
        await fs.copyFile(source, path.join(sandboxFiles.hostPath, filename), fsConstants.COPYFILE_EXCL);
        return path.posix.join(sandboxFiles.runtimePath, filename);
      });
      const files = attachments?.map((file) => {
        const fileId = source.surface === "web" ? uploadFileId(file.path) : undefined;
        return { filename: getAttachmentFilename(file), mimeType: file.mimeType, ...(fileId && { fileId }) };
      });
      const images = await Promise.all((attachments ?? []).filter(isImageAttachment).map(async (file) => {
        const { path, mimeType } = source.surface === "web" ? file : await normalizeInboundAttachment(file);
        return { filename: getAttachmentFilename(file), path: pathFor ? await pathFor(path) : path, block: {
          type: "image" as const, mimeType, data: (await fs.readFile(path)).toString("base64"),
        } };
      }));
      const modelText = appendAttachmentContext(
        `[from ${[name, ...(source.surface === "web" && source.agent ? [source.agent.for ?? "the user"] : [])]
          .map((part) => part.replace(/[\r\n[\]]/g, " ")).join(" for ")} via ${surface}]\n${text}`,
        [
          await buildDocumentAttachmentContext(attachments, { includeUnextractedPath: true, pathFor }),
          ...images.map((image) => `Image: ${image.filename}\nPath: ${image.path}`),
          source.surface === "web" ? "" : source.attachmentPreview,
        ].filter(Boolean).join("\n\n"),
      );
      const admit = (seenFailure: LiveState["runFailure"], configuration?: Awaited<ReturnType<DurableHost["configureFor"]>>) => this.mutateConversation(id, async () => {
        if (roomInput && eligible && !await eligible()) throw CHANNEL_NO_LONGER_ELIGIBLE;
        const threadId = this.threadIds.get(id);
        if (threadId !== undefined) {
          if (source.surface !== "web") {
            const thread = (await this.harness.snapshot(ThreadMap, context))?.threads[threadId];
            if (thread?.closed && thread.digestedGeneration !== thread.generation) {
              await this.finishThreadClose(threadId, thread, conversation);
            }
          }
          await this.seedThread(conversation, threadId, source.surface !== "web");
        }
        // Reviewed replies, fallback and close recovery can delay admission while the actor unlinks.
        if (eligible && !await eligible()) throw CHANNEL_NO_LONGER_ELIGIBLE;
        // The running turn decides how a message can join it.
        const agent = await this.turnAgent(id);
        let releaseCommit: (() => void) | undefined;
        return conversation.commit(async (tx) => {
          const existing = await tx.submissionByRequest(conversation.id, requestId);
          if (existing) return { submissionId: existing.id, duplicate: true, interruptRunId: undefined, inTurn: undefined };
          // Checked inside the commit: a window can open after the wait in the loop below.
          if (this.review.reviewWindowOpen(id)) return REVIEW_WINDOW_OPEN;
          const live = await tx.doc(LiveDoc, id);
          if (live.run?.afterRun) return undefined;
          if (!live.run) {
            if (!configuration || live.runFailure?.taskId !== seenFailure?.taskId) return undefined;
            await configure(tx, id, configuration.change);
            await setModelPolicy(tx, id, configuration.primary, configuration.fallback);
          }
          const timestamp = Date.now();
          const threadMap = threadId === undefined && !historyInput ? undefined : await tx.doc(ThreadMap);
          const thread = threadId === undefined ? undefined : threadMap?.threads[threadId];
          if (thread?.closed) {
            if (source.surface === "web") throw new ThreadError(409, "Thread is closed");
            thread.closed = false;
            thread.generation++;
          }
          if (historyInput && cursorKey && threadMap) {
            if (roomInput && (this.rooms?.mayRun(id) !== true || (eligible && !await eligible()))) throw CHANNEL_NO_LONGER_ELIGIBLE;
            threadMap.channelCursors ??= {};
            const cursors = threadMap.channelCursors;
            if (!cursors[cursorKey] || cursors[cursorKey].timestamp < historyInput.message.timestamp) {
              cursors[cursorKey] = historyInput.message;
            }
          }
          const root = source.surface !== "web" && thread?.surfaceKey && thread.lastActivityAt === undefined
            ? oneLine(source.threadRoot ?? "").slice(0, 500)
            : "";
          if (thread?.surfaceKey) thread.lastActivityAt = this.now();
          const withRoot = root ? `Thread started from: ${root}\n\n${modelText}` : modelText;
          const inputText = missed ? `${withRoot}\n\n${missed}` : withRoot;
          const content = images.length ? [{ type: "text" as const, text: inputText }, ...images.map(({ block }) => block)] : inputText;
          const mode = resolveQueueMode(agent, { durable: true });
          const background = !isHumanInput(source);
          // A new message from the user cancels a close that the agent asked for.
          if (!background) {
            delete thread?.closeRequest;
            delete thread?.closeReason;
          }
          const interruptRunId = mode === "interrupt" && !background && live.run &&
            await inputsFromRequester(tx, id, live.run.inputs, source)
            ? await runIdFor(this.harness, conversation, live.run, tx)
            : undefined;
          let inTurn: InTurnMode | undefined;
          if (source.surface === "web" && !background && live.run) {
            inTurn = interruptRunId !== undefined ? "interrupt" : "queue";
            if (mode === "steer") {
              const runtime = agent.sdk && this.runtime.getAgentRuntimes().get(agent.sdk)?.runtime;
              if (isPiSdk(agent.sdk) || (runtime && runtime.capabilities.steering === true && runtime.steer &&
                (await tx.doc(InboxDoc, id)).items.length === 0 &&
                await inputsFromRequester(tx, id, live.run.inputs, source))) {
                inTurn = "steer";
              }
            }
          }
          const data = source.surface === "web"
            ? { timestamp, text, surface, sender: source.sender, route: { surface: "web", user: source.sender.id },
                ...(files?.length && { attachments: files }), ...(source.subagent && { subagent: source.subagent }),
                ...(source.extension && { extension: true }),
                ...(source.agent && { agent: source.agent }),
                ...(source.trigger && { trigger: source.trigger }),
                ...((inTurn === "steer" || inTurn === "interrupt") && { inTurn }) }
            : { timestamp, text, surface, ...(source.owner !== undefined && { owner: source.owner }), actor: source.actor, route: source.route, ...(files?.length && { attachments: files }) };
          if (source.surface === "web" && source.answer) {
            const { to, values } = source.answer;
            const { id: senderId, name } = source.sender;
            const { byReply, sends } = await tx.doc(AnsweredDoc, id);
            const saved = byReply[to.message];
            // A doc draft cannot leave its commit, so the error takes a copy.
            if (saved) throw new ThreadError(409, "This block already has an answer", structuredClone({ ...saved, by: { ...saved.by }, values: { ...saved.values } }));
            byReply[to.message] = { by: { id: senderId, name }, at: timestamp, values };
            sends[to.message] = requestId;
          }
          const submissionId = await conversation.admit(tx, {
            type: "input",
            requestId,
            content,
            whenBusy: background || mode === "steer" ? "steer" : "followUp",
            onAbort: "keep",
            entry: {
              kind: InputEntry.kind,
              data,
            },
          });
          if (thread?.summary) {
            const sent = summarizeInput(data);
            updateSummary(thread.summary, sent);
            // Only the first own user message gives the title.
            if (sent.title !== undefined) thread.summary.title ??= sent.title;
          }
          if (roomInput) {
            await this.deliveries.enqueue(tx, id, submissionId, roomInput.delivery, timestamp);
            const { room, route: { ingress } } = roomInput.delivery;
            if ((eligible && !await eligible()) || !mayDeliverToRoom(this.agent.id, room, ingress, this.roomStore)) {
              throw CHANNEL_NO_LONGER_ELIGIBLE;
            }
            releaseCommit = this.roomStore?.holdChannelCommit(room.id);
          } else if (sharedInput) {
            const { delivery } = sharedInput;
            await this.deliveries.enqueue(tx, id, submissionId, {
              ...delivery,
              shared: { ...delivery.shared, ...(thread && threadId && { thread: { id: threadId, generation: thread.generation } }) },
            }, timestamp);
          } else if (source.surface !== "web" && source.owner !== undefined) {
            await this.deliveries.enqueue(tx, id, submissionId, source, timestamp);
          }
          return { submissionId, duplicate: false, interruptRunId, inTurn };
        }, context).finally(() => releaseCommit?.());
      });
      let admission;
      while (!admission) {
        if (this.review.reviewWindowOpen(id)) {
          await this.review.waitForReviewWindow(conversation, context);
          continue;
        }
        const live = await this.harness.snapshot(LiveDoc, id, context);
        if (live?.run?.afterRun) {
          await conversation.waitForIdle(context);
          continue;
        }
        const failedInput = live?.runFailure?.inputs[0];
        // Give settlement a chance to reserve fallback before replacing the failed turn with a new one.
        if (!live?.run && failedInput !== undefined) {
          const fallback = await reserveFallback(conversation, failedInput, this.threadIds.get(id));
          if (fallback !== undefined) {
            const submission = await this.harness.submission(fallback, context);
            await submission?.wait(context);
            continue;
          }
        }
        const configuration = live?.run ? undefined : await this.configureFor(id);
        const admitted = await admit(live?.runFailure, configuration);
        if (admitted === REVIEW_WINDOW_OPEN) await this.review.waitForReviewWindow(conversation, context);
        else admission = admitted;
      }
      const { submissionId, duplicate, interruptRunId, inTurn } = admission;
      const submission = await this.harness.submission(submissionId, context);
      if (!submission) throw new Error("Could not find the admitted Durable input.");
      if (!duplicate && source.surface === "web" && source.deviceTurnToken && (this.mainIds.has(id) || this.threadIds.has(id))) {
        this.deviceTurnTokens.set(id, source.deviceTurnToken);
      }
      return { submission, duplicate, interruptRunId, inTurn };
    });
    const tail = admission.then(() => undefined, () => { /* The sender receives the admission error. */ });
    this.admissions.set(id, tail);
    void tail.then(() => {
      if (this.admissions.get(id) === tail) this.admissions.delete(id);
    });
    return admission;
  }

  private mutateConversation<T>(id: ConversationId, operation: () => Promise<T>): Promise<T> {
    return inLane(this.conversationMutations, id, operation);
  }

  /**
   * Whether this conversation gets the drawing text. The kind of the conversation decides, never the single turn:
   * the prompt stays the same between turns.
   */
  private drawingTextFor(id: ConversationId, agent: AgentConfig, config: GatewayConfig) {
    if (config.drawing?.enabled === false) return;
    const openLoopsJob = this.childKinds.get(id) === "job" &&
      this.runtime.isEnabled("openLoops", config) && agent.extensions?.openLoops?.enabled !== false;
    // A room, a room thread and a channel thread of a room.
    const inRoom = this.rooms?.mayRun(id) !== undefined;
    // Main and private threads.
    const personal = this.mainIds.has(id) || (this.threadIds.has(id) && !this.sharedScopes.has(id));
    return inRoom || personal || openLoopsJob ? drawingText : undefined;
  }

  /** With `next` false, a running turn keeps its own model and thinking level. */
  private async configureFor(id: ConversationId, storedRoomInstructions?: string | null, next = true) {
    const { agent, config, principal, roomProject, shared, lead } = await this.tools.authority(id, next);
    if (agent.modelRouting?.enabled && !routingWarnings.has(agent.id)) {
      routingWarnings.add(agent.id);
      logWarn("modelRouting is ignored for Durable agents", { agentId: agent.id });
    }
    const askable = await this.askableAgents(id).catch(() => undefined);
    const agentsBlock = askable?.length
      ? askAgentsBlock(askable, this.options.agentRuns!.hopsInSession(this.agent.id, this.agentRunSessionKeyOf(id)))
      : undefined;
    if (!isPiSdk(agent.sdk)) {
      const workspaceDir = resolveWorkspaceDir(agent.workspaceDir ?? agent.workspace);
      const firstRun = await ensureWorkspaceFiles(workspaceDir);
      const displayName = this.runtime.getAgentRuntimes().get(agent.sdk)?.runtime.displayName ?? agent.sdk;
      const contributions = await durablePromptContributions(agent, config, principal, this.runtime, shared);
      const prompt = await buildRuntimeSystemPrompt(agent, workspaceDir, displayName, undefined, firstRun, platformName(config.branding), {
        contributions, runtimePath: principal.conversationFiles.runtimePath,
      }, this.drawingTextFor(id, agent, config));
      const model = { provider: agent.sdk, modelId: agent.model.model };
      const change: AgentChange = {
        model,
        thinkingLevel: agent.reasoning ?? agent.thinkLevel ?? null,
        compaction: { enabled: false },
        extensions: [this.review.extension, this.tools.gate, this.boundary],
        instructions: [prompt.text, agentsBlock, (await roomProject?.prompt())?.agents,
          "User messages carry a [from <name> via web] header.", activityInstructions].filter(Boolean).join("\n\n"),
      };
      const fixed = [prompt.fixed, activityInstructions].join("\n\n");
      const instructions = createHash("sha256").update(fixed).digest("hex").slice(0, 16);
      return { change, primary: { ...model, ...(lead && { lead }), instructions }, fallback: undefined };
    }
    const { installed, summary } = await this.tools.extensions(id, next);
    const provider = agent.model.provider;
    if (!provider) throw new Error("Durable requires model.provider to be set.");
    const room = storedRoomInstructions === undefined ? await roomProject?.prompt() : undefined;
    const change: AgentChange = {
      model: { provider, modelId: agent.model.model },
      thinkingLevel: agent.reasoning ?? agent.thinkLevel ?? null,
      compaction: this.compactionFor(agent.model),
      extensions: [
        this.review.extension, CodingTools, this.tools.gate, this.boundary,
        ...(principal.background ? [] : [this.memoryTools]),
        ...(principal.sessionId === DURABLE_MAIN_SESSION_ID ? [turnPlanTools] : []), ...installed,
        ...(this.options.fixture ? [this.options.fixture.extension] : []),
        ...(agent.codemode ? [this.codemode] : []),
        ...(agent.toolDeferral?.enabled !== false ? [toolSearch] : []),
      ],
      instructions: storedRoomInstructions ?? await durableInstructions(agent, config, principal, this.runtime, shared, summary, room, agentsBlock, this.drawingTextFor(id, agent, config)),
    };
    const fallback = agent.fallback_model;
    return {
      change,
      primary: {
        provider, modelId: agent.model.model, ...(lead && { lead }),
        ...(agent.model.source ? { source: agent.model.source } : {}),
        ...(agent.auth?.mode ? { mode: agent.auth.mode } : {}),
      },
      fallback: fallback && { provider: fallback.provider, modelId: fallback.model },
    };
  }

  /**
   * The compaction of one gateway conversation. It is off for the whole host while the agent is on a CLI, so such a
   * conversation turns it on for itself. `null` follows the host again.
   */
  private compactionFor(model: AgentConfig["model"]): AgentChange["compaction"] {
    const current = getAgent(this.agent.id) ?? this.agent;
    if (isPiSdk(current.sdk)) return null;
    const { modelOverrides, ...policy } = createMainCompactionSettings(this.models);
    const key = `${model.provider}/${model.model}`;
    const override = modelOverrides?.[key];
    return { ...policy, ...(override && { modelOverrides: { [key]: override } }) };
  }

  private async configureQueuedRun(id: ConversationId) {
    const { change, primary, fallback } = await this.configureFor(id);
    await this.harness.commit(async (tx) => {
      await configure(tx, id, change);
      await setModelPolicy(tx, id, primary, fallback);
    }, context);
  }

  async pruneLoadedTools(firstKept: EntryId, api: Pick<HookApi, "conversationId" | "entries">, taskContext: Context) {
    const { conversationId } = api;
    const filter = (await this.harness.snapshot(AgentDoc, conversationId, taskContext))?.modelTools;
    if (!filter || Array.isArray(filter) || !filter.add?.length) return;

    const tail: EntryRecord[] = [];
    const query = { order: "ascending" as const, minEntryId: firstKept };
    let cursor: Cursor | undefined;
    do {
      const page = await api.entries(query, 100, cursor, taskContext);
      tail.push(...page.items);
      cursor = page.next;
    } while (cursor !== undefined);

    if (keptLoadedTools(filter.add, tail).length === filter.add.length) return;
    await this.harness.commit(async (tx) => {
      const state = await tx.doc(AgentDoc, conversationId);
      const current = state.modelTools;
      if (!current || Array.isArray(current) || !current.add?.length) return;
      const add = keptLoadedTools(current.add, tail);
      if (add.length !== current.add.length) state.modelTools = { ...current, add };
    }, taskContext);
  }

  private async continueKeptInputs(conversation: Conversation, user: string) {
    const id = conversation.id;
    const inbox = await this.harness.snapshot(InboxDoc, id, context);
    const next = inbox?.items.find(({ mode }) => mode !== "write");
    if (!next) return;
    const live = await this.harness.snapshot(LiveDoc, id, context);
    const failed = live?.runFailure;
    if (live?.run || (failed && failed.reason !== "aborted") || !(this.rooms?.mayRun(id) ?? this.sharedMayRun(id) ?? await this.mayReadFeed(user, user))) return;
    try {
      await this.configureQueuedRun(id);
    } catch (error) {
      // A refused thread keeps its queued input, and Stop still gives its normal result.
      if (error instanceof ThreadScopeRefused) return;
      throw error;
    }
    const threadId = this.threadIds.get(id);
    await conversation.commit(async (tx) => {
      if (threadId !== undefined && (await tx.doc(ThreadMap)).threads[threadId]?.closed) return;
      await continueStoppedRun(tx, conversation, next.id, failed);
    }, context);
  }

  private async registerProviderSession(id: ConversationId) {
    const provider = await this.harness.snapshot(ProviderDoc, id, context);
    if (provider) this.providerConversations.set(provider.sessionId, id);
  }

  private async resume() {
    const inspection = await this.harness.inspect(context);
    const map = await this.harness.snapshot(MainMap, context);
    const memoryKeys = new Set<string>();
    for (const [key, id] of Object.entries(map?.conversations ?? {})) {
      const owner = key.slice("main:".length);
      this.owners.set(id as ConversationId, owner);
      this.mainIds.add(id as ConversationId);
      memoryKeys.add("user:" + owner);
    }
    for (const [key, parent] of Object.entries(map?.teamParents ?? {})) {
      this.teamScopes.set(parent.id, { key, parentId: parent.id });
      memoryKeys.add(sharedMemoryKey(parent.id));
    }
    for (const [key, { id, owner, teamParent, teamOwner, kind }] of Object.entries(map?.children ?? {})) {
      this.registerChild(id, key, kind, owner, teamParent, teamOwner !== undefined ? id : teamParent === undefined ? undefined : map?.teamParents?.[teamParent]?.id);
      if (owner !== undefined) memoryKeys.add("user:" + owner);
    }
    for (const [key, parent] of Object.entries(map?.parents ?? {})) {
      this.sharedScopes.set(parent.id, { key, parent });
      if (!parent.archived) memoryKeys.add(sharedMemoryKey(parent.id));
    }
    const threads = await this.harness.snapshot(ThreadMap, context);
    for (const [threadId, { conversationId, owner, roomId, membershipGeneration, deletedAt, parent }] of Object.entries(threads?.threads ?? {})) {
      if (roomId) memoryKeys.add("room:" + roomId);
      if (deletedAt !== undefined) continue;
      if (parent) {
        const scope = this.sharedScopes.get(parent.id);
        if (!scope || scope.parent.archived) continue;
        this.sharedScopes.set(conversationId, scope);
      } else this.owners.set(conversationId, owner);
      this.threadIds.set(conversationId, threadId);
      if (roomId && membershipGeneration !== undefined) await this.rooms?.registerThread(roomId, conversationId, owner, membershipGeneration);
    }
    await this.rooms?.prepareRecovery(inspection);
    await this.keeper.resume(memoryKeys);
    const routes = [];
    const stopping: { conversation: Conversation; user: string }[] = [];
    const configured = new Set<ConversationId>();
    for (const record of inspection.submissions) {
      const threadId = this.threadIds.get(record.conversationId);
      const room = this.rooms?.mayRun(record.conversationId);
      if (room === false || (room && threadId === undefined)) continue;
      const shared = this.sharedMayRun(record.conversationId);
      const team = this.teamMayRun(record.conversationId);
      if (shared === false || team === false) continue;
      const user = this.owners.get(record.conversationId) ?? (shared || team ? "" : undefined);
      const child = this.childKeys.has(record.conversationId);
      if (user === undefined || (threadId !== undefined && threads?.threads[threadId]?.closed)) continue;
      const conversation = await this.harness.conversation(record.conversationId, context);
      if (!conversation || record.type === "write") continue;
      const id = record.type === "continue" ? await originalFallbackInput(this.harness, conversation, record.id) : record.id;
      if (id === undefined) continue;
      const submission = await this.harness.submission(id, context);
      if (!submission) continue;
      if (!configured.has(conversation.id)) {
        await this.registerProviderSession(conversation.id);
        const configuration = await this.configureFor(conversation.id, undefined, false).catch((error: unknown) => {
          if (!(error instanceof DurableAccessDenied)) throw error;
          // One ineligible owner cannot prevent the shared agent from opening.
          return undefined;
        });
        if (!configuration) continue;
        const current = await this.harness.snapshot(AgentDoc, conversation.id, context);
        await conversation.configure({ ...configuration.change, model: current?.model ?? configuration.change.model }, context);
        const run = (await this.harness.snapshot(LiveDoc, conversation.id, context))?.run;
        // A message that waits starts a new turn, with the setting of now.
        if (!run) await this.harness.commit((tx) => setModelPolicy(tx, conversation.id, configuration.primary, configuration.fallback), context);
        if (run) {
          const task = await this.harness.getTask(run.taskId, context);
          if (!child && task?.abortRequested && task.abortReason !== "restart") stopping.push({ conversation, user });
        } else if (!child) {
          await this.continueKeptInputs(conversation, user);
        }
        configured.add(conversation.id);
      }
      if (!child) routes.push(await this.attachSubmission(conversation, submission, user, !room && !shared));
    }
    this.harness.resume();
    this.rooms?.resume();
    for (const { conversation, user } of stopping) {
      void this.mutateConversation(conversation.id, async () => {
        await conversation.waitForIdle(context);
        await this.continueKeptInputs(conversation, user);
      }).catch(() => { /* The persisted inbox can be recovered on the next open. */ });
    }
    for (const wait of routes) void wait().catch(() => { /* Settlement already notified the owning subscribers. */ });
    void this.recoverChildDigests(map).catch((error: unknown) => {
      logError("Could not recover Durable background digests", error, { agentId: this.agent.id });
    });
    this.scheduleActiveWorkSync();
  }

  private scheduleActiveWorkSync(): void {
    if (this.activeWorkClosed) return;
    if (this.activeWorkSync) {
      this.activeWorkPending = true;
      return;
    }
    this.activeWorkSync = (async () => {
      do {
        this.activeWorkPending = false;
        if (this.activeWorkClosed) break;
        try {
          const inspection = await this.harness.inspect(context);
          if (this.activeWorkClosed) break;
          const now = new Date().toISOString();
          const seen = new Set<string>();
          const items: import("@mage/shared").ActiveWorkItem[] = [];
          for (const submission of inspection.submissions) {
            if (submission.type === "write" || submission.status !== "placed") continue;
            const id = `submission:${submission.id}`;
            seen.add(id);
            let startedAt = this.activeWorkStartedAt.get(id);
            if (!startedAt) {
              startedAt = now;
              this.activeWorkStartedAt.set(id, startedAt);
            }
            items.push({ kind: "durable", agentId: this.agent.id, id, resumable: true, startedAt });
          }
          for (const task of inspection.tasks) {
            if (task.state.kind === "sleeping" || task.state.kind === "blocked") continue;
            const id = `task:${task.record.id}`;
            if (items.length > 0 && task.state.kind !== "running") continue;
            seen.add(id);
            let startedAt = this.activeWorkStartedAt.get(id);
            if (!startedAt) {
              startedAt = now;
              this.activeWorkStartedAt.set(id, startedAt);
            }
            items.push({ kind: "durable", agentId: this.agent.id, id, resumable: true, startedAt });
          }
          for (const key of this.activeWorkStartedAt.keys()) {
            if (!seen.has(key)) this.activeWorkStartedAt.delete(key);
          }
          reportExtensionWork(this.activeWorkKey, items);
          if (items.length > 0 && !this.activeWorkTimer && !this.activeWorkClosed) {
            this.activeWorkTimer = setInterval(() => this.scheduleActiveWorkSync(), 1_000);
            this.activeWorkTimer.unref?.();
          } else if (items.length === 0 && this.activeWorkTimer) {
            clearInterval(this.activeWorkTimer);
            this.activeWorkTimer = undefined;
          }
        } catch {
          // The harness may be closing; avoid breaking turns on status snapshots.
        }
      } while (this.activeWorkPending && !this.activeWorkClosed);
    })().finally(() => {
      this.activeWorkSync = undefined;
    });
  }

  private async recoverChildDigests(map: MainIdentityMap | undefined) {
    for (const [key, child] of Object.entries(map?.children ?? {})) {
      // An agent run writes no digest; the agent run service reconciles it. A run with no trace has none to recover.
      if (child.kind === "agent" || child.noTrace) continue;
      const parent = child.teamParent === undefined
        ? map?.conversations[`main:${child.owner}`] as ConversationId | undefined
        : map?.teamParents?.[child.teamParent]?.id;
      const record = await this.harness.commit(async (tx) => {
        if (parent !== undefined && await tx.submissionByRequest(parent, key)) return;
        return tx.submissionByRequest(child.id, this.options.agentRuns?.backgroundState(this.agent.id, key).report ?? key);
      }, context);
      if (!record) continue;
      const conversation = await this.harness.conversation(child.id, context);
      const submission = await this.harness.submission(record.id, context);
      if (!conversation || !submission) continue;
      void this.waitForBackground(conversation, submission, child.owner ?? "").catch(() => { /* Failures are digested. */ });
    }
  }

  private async attachSubmission(
    conversation: Conversation, submission: Submission, user: string, notify: boolean,
    onEvent?: (event: StreamEvent) => void,
  ) {
    this.scheduleActiveWorkSync();
    let streamed = "";
    let streamedTask: TaskId | undefined;
    let readThrough: EntryId | undefined;
    let replyChanged = false;
    const sessionId = this.sessionRef(conversation.id);
    const allowsChangedReply = sessionId === DURABLE_MAIN_SESSION_ID && onEvent !== undefined &&
      !isPiSdk(getAgent(this.agent.id)?.sdk);
    const watch = notify ? await conversation.watch(context) : undefined;
    let acceptingPartials = true;
    const emitText = (taskId: TaskId | undefined, text: string) => {
      if (streamedTask !== taskId) {
        streamedTask = taskId;
        streamed = "";
      }
      if (!text.startsWith(streamed)) return false;
      const delta = text.slice(streamed.length);
      if (delta) {
        onEvent?.({ type: "text", data: delta });
        streamed = text;
      }
      return true;
    };
    let running = false;
    let through: EntryId | null = null;
    const onView = async (view: ConversationView) => {
      const observed = observeFeed(view);
      const { live } = observed;
      const isRunning = Boolean(live?.run);
      if (isRunning !== running || (isRunning && observed.through !== through)) {
        running = isRunning;
        through = observed.through;
        this.nudgeActivity(conversation.id, user);
      }
      const turn = await this.activeTurn(conversation, observed);
      if (!turn || !acceptingPartials) return;
      if (sessionId === DURABLE_MAIN_SESSION_ID && onEvent && !replyChanged && live?.run?.inputs.includes(submission.id)) {
        const after = readThrough ?? (await submission.status(context)).entry;
        const { through } = observed;
        if (!acceptingPartials) return;
        readThrough = after;
        if (after !== undefined && through !== null && through > after) {
          const rounds = await this.feed.replyRounds(conversation, after, through);
          if (!acceptingPartials) return;
          for (const { taskId, text } of rounds) replyChanged ||= !emitText(taskId, text);
          readThrough = through;
        }
        if (!acceptingPartials) return;
        if (!replyChanged) emitText(live.run.taskId, turn.text);
      }
      if (this.listeners.has(user) && await this.mayReadFeed(user, user) && acceptingPartials) {
        this.publish(user, turn);
      }
    };
    if (watch) {
      await onView(watch.value);
      watch.start(async (call) => {
        if (call.kind === "value") await onView(call.value);
      });
    }
    return async () => {
      let answeredBy: TaskId | undefined;
      let answer: EntryId | undefined;
      try {
        const { response, answerTask, inputEntry, answerEntry } = await this.settle(conversation, submission);
        answeredBy = answerTask;
        answer = answerEntry;
        acceptingPartials = false;
        await watch?.stop();
        // A watch can coalesce commits or stop before it delivers the last change.
        // Finish any stored rounds before acknowledging the submission.
        if (response.meta.aborted) {
          onEvent?.({ type: "done", meta: response.meta });
          return response;
        }
        const after = readThrough ?? inputEntry;
        if (notify && onEvent && !replyChanged && after !== undefined && answerEntry !== undefined && after < answerEntry) {
          const rounds = await this.feed.replyRounds(conversation, after, answerEntry);
          for (const { taskId, text } of rounds) replyChanged ||= !emitText(taskId, text);
        }
        const text = response.payloads[0]?.text ?? "";
        if ((!replyChanged && emitText(answerTask, text)) || allowsChangedReply) {
          onEvent?.({ type: "done", meta: response.meta });
        } else {
          onEvent?.({ type: "error", message: "The reply changed while streaming." });
        }
        return response;
      } catch (error) {
        acceptingPartials = false;
        onEvent?.({ type: "error", ...(error instanceof NotedFailure && { code: "run_failed" }), message: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        await watch?.stop();
        this.options.wakeDelivery?.();
        if (notify) void this.publishSettlement(conversation, user, answeredBy, answer).catch(() => { /* The harness may be closing. */ });
      }
    };
  }

  private nudgeActivity(conversationId: ConversationId, owner: string, closed = false) {
    this.scheduleActiveWorkSync();
    const notify = this.options.onActivity;
    if (!notify || this.owners.get(conversationId) !== owner) return;
    void (async () => {
      const threadId = this.threadIds.get(conversationId);
      if (threadId !== undefined) {
        const thread = (await this.harness.snapshot(ThreadMap, context))?.threads[threadId];
        if (thread?.owner !== owner || thread.roomId || thread.parent || (thread.closed && !closed)) return;
      } else if (!this.mainIds.has(conversationId)) return;
      if (await this.mayReadFeed(owner, owner)) notify(owner);
    })().catch((error: unknown) => {
      logError("Could not publish Durable activity", error, { agentId: this.agent.id });
    });
  }

  private async publishSettlement(conversation: Conversation, user: string, answeredBy?: TaskId, answer?: EntryId) {
    if (answeredBy !== undefined) {
      const run = (await this.harness.snapshot(LiveDoc, conversation.id, context))?.run;
      // The answer is available before after-run tasks release the live turn.
      if (run?.afterRun && run.taskId === answeredBy) await this.harness.waitForTask(answeredBy, context);
    }
    const threadId = this.threadIds.get(conversation.id);
    // Before any event, so a client that reloads the list gets the new values.
    if (threadId !== undefined) await this.refreshSummary(conversation, threadId);
    if (answeredBy !== undefined && threadId !== undefined) void this.titleThread(conversation, threadId);
    if (answer !== undefined) await this.reportPrivateReply(conversation, user, answer);
    this.nudgeActivity(conversation.id, user);
    if (this.listeners.has(user) && await this.mayReadFeed(user, user)) {
      this.publish(user, { type: "history_updated", agentId: this.agent.id, sessionId: this.sessionRef(conversation.id) });
    }
    if (threadId === undefined) return;
    const thread = (await this.harness.snapshot(ThreadMap, context))?.threads[threadId];
    if (thread && closeRequested(thread)) await this.closeDueThread(threadId, thread);
  }

  /** Takes the last message of a settled turn from the newest feed items. It does not throw. */
  private async refreshSummary(conversation: Conversation, id: string) {
    try {
      // The lane of the input commit, so a new input cannot land between the read and the write.
      await this.mutateConversation(conversation.id, async () => {
        const thread = (await this.harness.snapshot(ThreadMap, context))?.threads[id];
        if (!thread?.summary) return;
        const { records } = await this.feed.read(conversation, { limit: 1 });
        const newest = summarizeThread(thread, feedItems(records));
        await conversation.commit(async (tx) => {
          const summary = (await tx.doc(ThreadMap)).threads[id]?.summary;
          if (summary) updateSummary(summary, newest);
        }, context);
      });
    } catch (error) {
      logWarn("Durable thread summary update failed", { agentId: this.agent.id, sessionId: threadRef(id), error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Job, webhook, agent-run and shared channel conversations are not private conversations. */
  private async reportPrivateReply(conversation: Conversation, userId: string, answer: EntryId) {
    const notify = this.options.onPrivateReply;
    if (!notify) return;
    const threadId = this.threadIds.get(conversation.id) ?? null;
    const thread = threadId === null ? undefined : (await this.harness.snapshot(ThreadMap, context))?.threads[threadId];
    if (threadId === null ? (await this.mainFor(userId))?.id !== conversation.id : !isPrivateThread(thread, userId) || thread.hidden) return;
    notify({
      userId, threadId,
      replyKey: JSON.stringify([this.agent.id, conversation.id, answer]),
      read: () => this.feed.replyTurn(conversation, answer, thread?.forkedAt),
    });
  }

  private async titleThread(conversation: Conversation, id: string) {
    if (this.titlingThreads.has(id)) return;
    this.titlingThreads.add(id);
    const sessionId = threadRef(id);
    try {
      const thread = (await this.harness.snapshot(ThreadMap, context))?.threads[id];
      if (!thread || thread.deletedAt !== undefined || thread.title !== undefined) return;
      const messages = threadMessages(thread, feedItems((await this.feed.read(conversation)).records));
      const userText = messages.find(({ role }) => role === "user")?.text.trim();
      const assistantText = messages.reverse().find(({ role, text }) => role === "assistant" && text.trim())?.text.trim();
      if (!userText || !assistantText) return;

      const title = await generateSessionTitle({ agentId: this.agent.id, userId: thread.owner, sessionId, userText, assistantText });
      if (!title) return;
      await this.mutateConversation(conversation.id, async () => {
        const changed = await conversation.commit(async (tx) => {
          const stored = (await tx.doc(ThreadMap)).threads[id];
          if (!stored || stored.deletedAt !== undefined || stored.title !== undefined) return false;
          stored.title = title;
          return true;
        }, context);
        if (changed) this.options.agentRuns?.setThreadTitle(thread.owner, this.agent.id, sessionId, title);
        if (changed && this.listeners.has(thread.owner) && await this.mayReadFeed(thread.owner, thread.owner)) {
          this.publish(thread.owner, { type: "history_updated", agentId: this.agent.id, sessionId });
        }
      });
    } catch (error) {
      logWarn("Durable thread auto-title failed", { agentId: this.agent.id, sessionId, error: error instanceof Error ? error.message : String(error) });
    } finally {
      this.titlingThreads.delete(id);
    }
  }

  private async effectiveSettlement(conversation: Conversation, original: Awaited<ReturnType<Submission["wait"]>>, wait: boolean) {
    if (original.status !== "unanswered" || original.type !== "input" || original.reason !== "model_error") return original;
    const fallback = await settleFallback(this.harness, conversation, original.id, this.agent.id, wait, this.threadIds.get(conversation.id));
    return fallback === "waiting" ? undefined : fallback ?? original;
  }

  private async publicAnswer(conversation: Conversation, id: EntryId) {
    const answer = await conversation.commit((tx) => tx.entry(id), context);
    const review = await this.harness.snapshot(ReviewDoc, conversation.id, context);
    const decision = answer?.byTaskId === undefined ? undefined : review?.byTask[answer.byTaskId];
    const assistant = answer?.model?.find((item) => item.role === "assistant");
    if (!assistant || (decision?.state !== "stream" &&
        !(decision?.state === "approved" && decision.digest === draftDigest(assistant.content)))) return;
    const text = assistant.content.flatMap((block) => block.type === "text" ? [settledActivityText(block.text)] : []).filter((part) => part.trim()).join("\n");
    return { task: answer?.byTaskId, text, timestamp: decision.answeredAt ?? assistant.timestamp };
  }

  private async settle(conversation: Conversation, submission: Submission): Promise<{
    response: RunAgentResult; answerTask?: TaskId; inputEntry?: EntryId; answerEntry?: EntryId;
  }> {
    const original = await submission.wait(context);
    const result = await this.effectiveSettlement(conversation, original, true) ?? original;
    if (result.status === "unanswered") {
      // Before any write: a write to an idle conversation would start a turn with a queued addition.
      if (this.childKinds.get(conversation.id) === "agent") {
        await conversation.commit(async (tx) => {
          if (!(await tx.doc(LiveDoc, conversation.id)).run) await withdrawQueuedAdditions(tx, conversation.id);
        }, context);
      }
      // A turn failed or stopped: nobody can get the reports of the runs below.
      const key = this.childKeys.get(conversation.id);
      if (key && this.childKinds.get(conversation.id) !== "agent") {
        await this.options.agentRuns?.stopBackground(this.agent.id, key, "the failure of the run",
          result.reason === "aborted" ? undefined : "The run failed.");
      }
      await this.writeChildDigest(conversation.id, result.reason === "aborted" ? "aborted" : "unanswered", submission.id);
      if (result.reason === "aborted") {
        return { response: { payloads: [], meta: { durationMs: 0, sessionId: this.sessionRef(conversation.id), aborted: true } } };
      }
      throw new NotedFailure(await this.recordFailure(conversation, submission.id, result));
    }
    if (result.status !== "done" || result.type === "write" || original.entry === undefined) {
      throw new Error(`${platformName(loadConfig().branding)} could not complete the turn.`);
    }
    const input = await conversation.commit((tx) => tx.entry(original.entry!), context);
    const answer = await this.publicAnswer(conversation, result.answer);
    await this.writeChildDigest(conversation.id, "done", submission.id, answer?.text ?? WITHHELD_REPLY);
    if (!answer) {
      await this.recordWithheld(conversation, submission.id, result.answer);
      throw new NotedFailure(WITHHELD_REPLY);
    }
    const { text } = answer;
    return {
      answerTask: answer.task,
      inputEntry: original.entry,
      answerEntry: result.answer,
      response: {
        payloads: text ? [{ text }] : [],
        meta: {
          durationMs: InputEntry.is(input) || ChildInputEntry.is(input) ? Math.max(0, answer.timestamp - input.data.timestamp) : 0,
          sessionId: this.sessionRef(conversation.id),
        },
      },
    };
  }

  /** Writes a failure note once per requestId; the feed shows it when `data.userMessage` or the kind has text. */
  private writeFailureNote(conversation: Conversation, requestId: string, phrase: string, data: FailureNoteData) {
    return conversation.commit(async (tx) => {
      if (await tx.submissionByRequest(conversation.id, requestId)) return false;
      await conversation.admit(tx, {
        type: "write",
        requestId,
        entry: {
          kind: FailureNoteEntry.kind,
          data,
          // A model-visible write would place kept room inputs at an idle
          // boundary and could start a turn without a mention.
          ...(this.rooms?.sessionRef(conversation.id) === undefined && {
            model: [{ role: "user", content: `[previous reply failed: ${phrase}]`, timestamp: Date.now() }],
          }),
        },
      });
      return true;
    }, context);
  }

  /** A withheld reply must not look like a crash: leave a notice in the thread, naming the reviewer when known. */
  private async recordWithheld(conversation: Conversation, submissionId: SubmissionId, answerId: EntryId) {
    const answer = await conversation.commit((tx) => tx.entry(answerId), context);
    const review = await this.harness.snapshot(ReviewDoc, conversation.id, context);
    const by = answer?.byTaskId === undefined ? undefined : review?.byTask[answer.byTaskId]?.by;
    await this.writeFailureNote(conversation, "withheld:" + submissionId, "reply withheld by review", {
      submissionId, kind: "generic",
      userMessage: "Reply withheld by review: reviewer " + (by ? by + " " : "") + "unavailable",
    });
  }

  private async recordFailure(conversation: Conversation, submissionId: SubmissionId, result: Extract<SettledSubmissionRecord, { status: "unanswered" }>) {
    const kind = result.reason === "no_model" ||
      (result.reason === "model_error" && typeof result.detail === "string" && result.detail.startsWith("Provider is not configured:"))
      ? "provider_not_configured"
      : durableFailureKind(result.detail);
    // The legacy safety notice says the input was removed. Durable keeps the input.
    const durableKind = kind === "safety_refusal" ? "generic" : kind;
    const accessError = result.reason === "model_error" &&
      typeof result.detail === "string" && isSafeModelAccessError(result.detail) ? result.detail : undefined;
    const providerDetail = result.reason === "model_error" && result.detail === IMAGE_DIMENSIONS_REJECTION
      ? IMAGE_DIMENSIONS_REJECTION : undefined;
    const userMessage = result.reason === "model_error" ? runtimeFailureMessage(result.detail) ?? providerDetail : undefined;
    // Only the primary model of the conversation has a saved source. A `userMessage` wins over the login text.
    const login = accessError && userMessage === undefined
      ? await failedLogin(accessError, (await getModelPolicy(this.harness, conversation.id)).primary?.provider ?? this.agent.model.provider)
      : undefined;
    const phrase = durableKind === "provider_not_configured" ? "model provider not configured" : "model error";
    const recorded = await this.writeFailureNote(conversation, "failed:" + submissionId, phrase, {
      submissionId, kind: durableKind, ...(accessError && { accessError }), ...(userMessage !== undefined && { userMessage }), ...login,
    });
    if (recorded) {
      logWarn("Durable turn failed", {
        agentId: this.agent.id, conversationId: conversation.id, submissionId,
        reason: result.reason, kind: durableKind, ...(providerDetail && { detail: providerDetail }),
      });
      // The quota text says that the administrator was told. Do not delay the failure row for the notice.
      if (durableKind === "quota") {
        void (async () => {
          let override: { provider: string; model: string } | undefined;
          try {
            const model = (await this.harness.snapshot(AgentDoc, conversation.id, context))?.model;
            override = model && { provider: model.provider, model: model.modelId };
          } catch {
            override = undefined;
          }
          await notifyProviderQuota(this.agent, override);
        })().catch((error) => {
          logError("[agent] quota notification failed", error, { agentId: this.agent.id });
        });
      }
    }
    return userMessage ?? accessError ?? runFailureMessage(durableKind, this.agent.language ?? "en");
  }

  async subscribe(user: string, listener: (event: WsServerMessage) => void): Promise<() => void> {
    const listeners = this.listeners.get(user) ?? new Set();
    this.listeners.set(user, listeners);
    let updateSeen = false;
    const onUpdate = (event: WsServerMessage) => {
      if ((event.type === "active_turn" || event.type === "history_updated") && event.sessionId === DURABLE_MAIN_SESSION_ID) {
        updateSeen = true;
      }
      listener(event);
    };
    listeners.add(onUpdate);
    const unsubscribe = () => {
      listeners.delete(onUpdate);
      if (!listeners.size) this.listeners.delete(user);
    };
    try {
      const id = await this.mainId(user);
      const conversation = id === undefined ? undefined : await this.harness.conversation(id, context);
      if (conversation) {
        const watch = await conversation.watch(context);
        try {
          const turn = await this.activeTurn(conversation, observeFeed(watch.value));
          if (turn && await this.mayReadFeed(user, user) && !updateSeen) listener(turn);
        } finally {
          await watch.stop();
        }
      }
      return unsubscribe;
    } catch (error) {
      unsubscribe();
      throw error;
    }
  }

  private publish(user: string, event: WsServerMessage) {
    for (const listener of this.listeners.get(user) ?? []) listener(event);
  }

  private async activeTurn(
    conversation: Conversation,
    observed: ReturnType<typeof observeFeed>,
    projection?: Awaited<ReturnType<DurableFeed["read"]>>,
  ): Promise<WsActiveTurnSnapshot | null> {
    const { live } = observed;
    if (!live?.run) return null;
    const id = live.run.first;
    const first = id === undefined ? undefined : (await conversation.entries({ minEntryId: id, maxEntryId: id }, 1, undefined, context)).items[0];
    const partial = live.generation?.message;
    const timestamp = InputEntry.is(first) ? first.data.timestamp : partial?.timestamp ?? Date.now();
    const projected = await this.feed.live(conversation, observed, projection, false);
    if (!projected) return null;
    const attachedViews = projected.toolCalls.flatMap(({ id, parentToolCallId, name, view, status }) =>
      parentToolCallId && view && status === "done" ? [{ id, parentToolCallId, name, view, content: "", isError: false }] : []);
    return {
      type: "active_turn", agentId: this.agent.id, sessionId: this.sessionRef(conversation.id),
      runId: projected.runId,
      userText: null, userTimestamp: timestamp, startedAt: timestamp,
      text: projected.text, thinking: projected.reasoning.join(""),
      toolCalls: projected.toolCalls.map(({ id, name, arguments: args, parentToolCallId, status, view }) => (
        { id, name, arguments: args, parentToolCallId, status, view }
      )),
      ...(attachedViews.length ? { toolResults: attachedViews } : {}),
    };
  }

  async mayReadFeed(owner: string, principal: string) {
    if (principal !== owner) return false;
    const agent = getAgent(this.agent.id);
    try {
      if (!await durableModeFor(principal === "local" ? undefined : principal, agent)) return false;
      await requireActorExecution(this.agent.id, loadConfig(), principal);
      return true;
    } catch {
      return false;
    }
  }

  private async mainFor(owner: string) {
    const id = await this.mainId(owner);
    return id === undefined ? undefined : this.harness.conversation(id, context);
  }

  async stop(principal: string, runId?: string, threadId?: string): Promise<DurableStopResult | { forbidden: true }> {
    const conversation = await this.feedConversation(principal, threadId);
    return this.stopConversation(conversation, principal, () => this.mayReadFeed(principal, principal), { runId });
  }

  stopRoom(roomId: string, userId: string, eligible: () => boolean, runId?: string, threadId?: string) {
    return this.rooms?.stop(roomId, userId, eligible, runId, threadId);
  }

  cancelRoomMention(roomId: string, agentId: string, messageId: string, userId: string, threadId?: string) {
    return this.rooms?.cancelMention(roomId, agentId, messageId, userId, threadId);
  }

  async stopChannel({ owner, route: { ingress } }: Extract<ChannelCommand, { owner: string }>, eligible: () => Promise<boolean>): Promise<ChannelCommandResult> {
    let conversation: Conversation | undefined;
    if (ingress.thread) {
      const map = await this.harness.snapshot(ThreadMap, context);
      const target = findSurfaceThread(map?.threads ?? {}, owner, surfaceThreadKey(ingress));
      if (target) conversation = await this.threadConversation(target[1]);
    } else {
      conversation = await this.mainFor(owner);
    }
    const result = await this.stopConversation(conversation, owner, eligible);
    return "forbidden" in result ? { status: "not_durable" } : result;
  }

  async stopSharedChannel(
    { kind, actor, route: { ingress } }: Extract<ChannelCommand, { kind: SharedParent["kind"] }>,
    eligible: () => Promise<boolean>,
  ): Promise<ChannelCommandResult> {
    const key = sharedParentKey(kind, actor, ingress);
    const parent = (await this.harness.snapshot(MainMap, context))?.parents?.[key];
    let conversation: Conversation | undefined;
    if (parent && !parent.archived) {
      if (ingress.thread) {
        const map = await this.harness.snapshot(ThreadMap, context);
        const child = findSurfaceThread(map?.threads ?? {}, "", surfaceThreadKey(ingress), undefined, { key, id: parent.id });
        if (child && !child[1].closed) conversation = await this.threadConversation(child[1]);
      } else conversation = await this.threadConversation({ conversationId: parent.id });
    }
    const live = conversation && await this.harness.snapshot(LiveDoc, conversation.id, context);
    if (!conversation || !live?.run) return { status: await eligible() ? "already_finished" : "not_durable" };
    const runId = await runIdFor(this.harness, conversation, live.run);
    const result = await this.stopConversation(conversation, "", eligible, { runId });
    return "forbidden" in result ? { status: "not_durable" } : result;
  }

  private async stopConversation(
    conversation: Conversation | undefined, principal: string, eligible: () => boolean | Promise<boolean>,
    { runId, pendingInput }: { runId?: string; pendingInput?: SubmissionId } = {},
  ): Promise<DurableStopResult | { forbidden: true }> {
    if (!conversation) return await eligible() ? { status: "already_finished" } : { forbidden: true };
    const id = conversation.id;
    return this.mutateConversation(id, async () => {
      if (!await eligible()) return { forbidden: true };
      const matches = await conversation.commit(async (tx) => {
        const { run } = await tx.doc(LiveDoc, id);
        if (!run || (pendingInput !== undefined && run.afterRun)) return false;
        if (runId !== undefined && runId !== await runIdFor(this.harness, conversation, run, tx)) return false;
        // A fallback can reuse the previous run's ID and already own the new input.
        return pendingInput === undefined || (await tx.submission(pendingInput))?.status === "queued";
      }, context);
      if (!matches) return { status: "already_finished" };
      const liveState = await this.harness.snapshot(LiveDoc, id, context);
      const turnRunId = liveState?.run ? await runIdFor(this.harness, conversation, liveState.run) : undefined;
      await conversation.abort(context);
      if (turnRunId) {
        try {
          await this.options.onTurnStopped?.(this.agent.id, id, turnRunId);
        } catch (error) {
          logError("Could not stop work below a stopped turn", error, { agentId: this.agent.id });
        }
      }
      await this.continueKeptInputs(conversation, principal);
      return { status: "stopped" };
    });
  }

  private async feedConversation(owner: string, threadId?: string) {
    return threadId === undefined ? this.mainFor(owner) : this.threadConversation(await this.requireThread(owner, threadId));
  }

  async readMemory(owner: string): Promise<AgentMemory | { forbidden: true }> {
    if (!await this.mayReadFeed(owner, owner)) return { forbidden: true };
    const [stored, main, threads] = await Promise.all([
      this.harness.snapshot(MemoryDoc, "user:" + owner, context),
      this.mainFor(owner),
      this.threadsFor(owner),
    ]);
    const projection = main && await this.feed.read(main);
    const messages = new Map(feedItems(projection?.records.map(subagentReportAsUser) ?? []).filter(isFeedMessage).map((row) => [row.id, row]));
    const { topics, plan } = stored ?? emptyMemory();
    const agent = getAgent(this.agent.id);
    return {
      topics: topics.map(({ refs: ids, createdAt: _createdAt, updatedAt: storedUpdatedAt, fullNote, ...topic }) => {
        const refs = ids.flatMap((id) => {
          const message = messages.get(id);
          if (!message) return [];
          const { role, timestamp, text } = message;
          return [{
            id, role, timestamp, text: text.length > 240 ? text.slice(0, 239) + "…" : text,
            ...(message.role === "user" ? { sender: message.sender } : {}),
          }];
        });
        const threadId = topic.kind === "digest" && topic.id.startsWith("th_") ? topic.id.slice(3) : undefined;
        return {
          ...topic, refs,
          // A person reads this panel, so it gets the full text.
          note: fullNote ?? topic.note,
          updatedAt: refs.length ? Math.max(...refs.map(({ timestamp }) => timestamp)) : storedUpdatedAt ?? null,
          ...(threadId !== undefined && Object.hasOwn(threads, threadId) ? { threadId } : {}),
        };
      }),
      plan,
      gauge: await this.memoryGauge(agent, main, projection?.contextUsage.inputTokens ?? 0),
    };
  }

  /** What fills Main or a private thread of `owner`, and what it cost, since the last memory refresh. */
  async readContextDetails(owner: string, threadId?: string): Promise<AgentContextDetails | { forbidden: true }> {
    const thread = threadId === undefined ? undefined : await this.requireThread(owner, threadId);
    if (!thread && !await this.mayReadFeed(owner, owner)) return { forbidden: true };
    const conversation = thread ? await this.threadConversation(thread) : await this.mainFor(owner);
    const view = await conversation?.context(context) ?? { head: undefined, entries: [], contributions: [] };
    const scope = conversation && await this.checkConversationScope(conversation.id).catch(() => undefined);
    const agent = conversation ? await this.turnAgent(conversation.id, scope) : getAgent(this.agent.id);
    const { model, limitTokens, cli } = await this.contextBudget(agent, conversation);
    return contextDetails(view, {
      model, limitTokens, forkedAt: thread?.forkedAt,
      ...(cli && { cli: {
        name: this.runtime.getAgentRuntimes().get(agent!.sdk!)?.runtime.displayName ?? agent!.sdk!,
        since: cli.session?.since, tokens: cli.session?.tokens ?? 0,
      } }),
    });
  }

  /**
   * The limit that applies to a conversation: the one of the memory gauge and of the context details.
   * A CLI agent has the limit and the window of its CLI session.
   */
  private async contextBudget(agent: AgentConfig | undefined, conversation: Conversation | undefined) {
    if (agent && !isPiSdk(agent.sdk)) {
      const session = conversation && (await this.harness.snapshot(RuntimeDoc, conversation.id, context))?.session;
      const id = agent.model.model;
      return {
        model: { id, contextWindow: session?.window?.model === id ? session.window.contextWindow : null },
        limitTokens: cliSessionCeiling(session, id),
        cli: { session },
      };
    }
    const ref = agent && primaryModel(agent);
    const model = ref?.provider ? this.models.getModel(ref.provider, ref.modelId) : undefined;
    return {
      model: { id: ref?.modelId ?? "", contextWindow: model?.contextWindow ?? null },
      limitTokens: model ? compactionInputCeiling(model.contextWindow, model.maxTokens) : null,
    };
  }

  /** The size of Main against its limit. A CLI agent has the size of its CLI session. */
  private async memoryGauge(agent: AgentConfig | undefined, main: Conversation | undefined, inputTokens: number): Promise<AgentMemory["gauge"]> {
    const { limitTokens, cli } = await this.contextBudget(agent, main);
    return { inputTokens: cli ? cli.session?.tokens ?? 0 : inputTokens, ceilingTokens: limitTokens };
  }

  async dropMemoryTopic(owner: string, id: string, title: string) {
    if (!await this.mayReadFeed(owner, owner)) return "forbidden" as const;
    return this.harness.commit(async (tx) => {
      const doc = await tx.doc(MemoryDoc, "user:" + owner, null);
      const topic = doc.topics.find((item) => item.id === id);
      if (topic?.title !== title) return "stale" as const;
      if (topic.kind !== "open") return "not_open" as const;
      editTopic(doc, { id, action: "drop" }, this.now(), `user:${owner}`);
      return "dropped" as const;
    }, context);
  }

  /**
   * The memory documents whose loops `owner` can see: their private one, those of `roomIds`, and those of the team
   * jobs and team webhooks when they may read the team runs. The caller checks the rooms.
   */
  async loopMemory(owner: string, roomIds: readonly string[]): Promise<LoopMemory[]> {
    const documents: Omit<LoopMemory, "topics" | "closed">[] = [
      ...(await this.mayReadFeed(owner, owner) ? [{ key: "user:" + owner }] : []),
      ...roomIds.map((roomId) => ({ key: "room:" + roomId, roomId })),
    ];
    if (await userMayReadTeamRuns(this.agent.id, owner)) {
      const map = await this.harness.snapshot(MainMap, context);
      for (const [teamParent, { id, name }] of Object.entries(map?.teamParents ?? {})) {
        documents.push({ key: sharedMemoryKey(id), teamParent, name });
      }
    }
    const read = await Promise.all(documents.map(async (document) => {
      const memory = await this.harness.snapshot(MemoryDoc, document.key, context);
      if (!memory) return;
      const topics = memory.topics.filter(({ kind }) => kind === "open");
      // The newest record of each loop that is not open again. A person's own close is not listed.
      const closed = new Map(recentClosed(memory, this.now()).map((record) => [record.id, record]));
      for (const { id } of topics) closed.delete(id);
      return { ...document, topics, closed: [...closed.values()].filter((record) => !record.closed.by.startsWith("user:")) };
    }));
    return read.filter((document) => document !== undefined);
  }

  /** `key` is a document that `loopMemory` gave for this person. `allowed` checks the access again in the commit. */
  setMemoryLoopClosed(owner: string, key: string, topicId: string, closed: boolean, allowed: () => boolean, reply?: boolean) {
    return this.harness.commit(async (tx) => {
      const memory = await tx.doc(MemoryDoc, key, null);
      return allowed() ? setLoopClosed(memory, topicId, closed, this.now(), `user:${owner}`, reply) : "missing";
    }, context);
  }

  /** `key` is a document that `loopMemory` gave for the person of the run. `allowed` checks the access again in the commit. */
  changeMemoryLoop(key: string, topicId: string, change: LoopChange, allowed: () => boolean) {
    return this.harness.commit(async (tx) => {
      const memory = await tx.doc(MemoryDoc, key, null);
      return allowed() && changeLoop(memory, topicId, change, this.now());
    }, context);
  }

  /** Runs the keeper for one calling conversation's audience, from durable state. */
  async runMemoryKeeper(conversationId: ConversationId, args: Required<KeeperRunArgs>) {
    const key = this.memoryKey(conversationId);
    if (key === undefined) throw new Error("Memory audience is unavailable.");
    const stored = await this.harness.snapshot(MemoryDoc, key, context) ?? emptyMemory();
    const noted = this.keeper.peekMain(key);
    let mainId: ConversationId | undefined = noted?.id;
    if (mainId === undefined) {
      if (key.startsWith("user:")) mainId = await this.mainId(key.slice("user:".length));
      else if (key.startsWith("shared:")) mainId = Number(key.slice("shared:".length)) as ConversationId;
      else if (key.startsWith("room:") && !this.threadIds.has(conversationId)
        && !this.childKeys.has(conversationId) && !this.rooms?.isThread(conversationId)) mainId = conversationId;
    }
    const boundary: EntryId | undefined = noted?.last ?? stored.through ?? undefined;
    const main = mainId !== undefined && boundary !== undefined ? { id: mainId, last: boundary } : undefined;
    // The stored unread ranges `resume` schedules, plus the in-memory queue.
    const pending = new Map<ConversationId, EntryId>();
    for (const [sid, source] of Object.entries(stored.sources ?? {})) {
      if (source.through === null || source.through < source.last) {
        pending.set(Number(sid) as ConversationId, source.last);
      }
    }
    for (const [sid, last] of this.keeper.peekSources(key)) {
      const current = pending.get(sid);
      if (current === undefined || last > current) pending.set(sid, last);
    }
    let mainFrom: EntryId | undefined;
    if (main && args.lookbackHours > 0) {
      const conversation = await this.harness.conversation(main.id, context);
      if (conversation) {
        const start = await this.feed.lookbackStart(conversation, this.now() - args.lookbackHours * 3_600_000, main.last);
        if (start !== undefined) {
          mainFrom = Math.min(start, (stored.through ?? 0) + 1) as EntryId;
        }
      }
    }
    return this.keeper.runManual({
      key, main, pending: [...pending].sort(([a], [b]) => a - b), mainFrom,
      mode: args.dryRun ? "dry" : "live", hygieneForce: args.hygiene,
    });
  }

  /** Runs one shared memory tool (Pi extension and CLI bridge) under the caller's audience. */
  async memoryToolCall(id: ConversationId, name: string, args: unknown) {
    const access: MemoryAccess = {
      audienceOf: (conversationId) => this.memoryKey(conversationId),
      read: async (key) => (await this.harness.snapshot(MemoryDoc, key, context)) ?? emptyMemory(),
      edit: async (key, input, at) => this.harness.commit(async (tx) => editTopic(await tx.doc(MemoryDoc, key, null), input, at, "agent"), context),
      keeperRun: (conversationId, runArgs) => this.runMemoryKeeper(conversationId, runArgs),
      now: () => this.now(),
    };
    return runMemoryTool(access, id, name, args);
  }

  /**
   * True when the owner's Main, private threads and channel threads hold no run or queued input,
   * and no reply of theirs waits for delivery. Webhook and job children are background work and do not count.
   */
  async quiescent(owner: string) {
    const threads = await Promise.all(Object.values(await this.threadsFor(owner)).map((thread) => this.threadConversation(thread)));
    const main = await this.mainFor(owner);
    const ids = [...(main ? [main.id] : []), ...threads.map(({ id }) => id)];
    const busy = await this.harness.commit(async (tx) => {
      for (const id of ids) if (await hasWork(tx, id)) return true;
      return false;
    }, context);
    return !busy && await this.deliveries.settledFor(owner);
  }

  /** Main and each open listed thread. With `only`, that one conversation, also when it is a closed or hidden thread. */
  private async conversationActivity(owner: string, only?: string | null) {
    if (!await this.mayReadFeed(owner, owner)) return;
    const main = only ? undefined : await this.mainFor(owner);
    const threads = only === null ? [] : Object.entries(await (only === undefined ? this.listableThreads(owner) : this.threadsFor(owner)))
      .filter(([id, thread]) => only === undefined ? !thread.closed : id === only);
    const [mainActivity, threadActivities] = await Promise.all([
      this.feed.activity(main),
      Promise.all(threads.map(async ([id, thread]) => ({
        id, thread, activity: await this.feed.activity(await this.threadConversation(thread), thread.forkedAt),
      }))),
    ]);
    return { mainActivity, threadActivities };
  }

  async conversationReplies(owner: string) {
    const activity = await this.conversationActivity(owner);
    return activity && responseTimes(activity);
  }

  /** The titles of the private threads of `owner`, also of the closed ones. A deleted thread has none. */
  async loopThreadTitles(owner: string) {
    if (!await this.mayReadFeed(owner, owner)) return new Map<string, LoopThread>();
    return new Map(Object.entries(await this.threadsFor(owner)).map(([id, thread]): [string, LoopThread] =>
      [id, { id, title: thread.title ?? "New thread", ...(thread.hidden && { hidden: true as const }) }]));
  }

  /** The private threads of `owner` that the agent closed in the last 7 days, and that are still closed by that close. */
  async loopClosedThreads(owner: string) {
    if (!await this.mayReadFeed(owner, owner)) return [];
    return Object.entries(await this.threadsFor(owner)).flatMap(([id, thread]) => {
      const close = thread.agentClose;
      if (!thread.closed || !close || close.generation !== thread.generation || this.now() - close.at > CLOSED_MS) return [];
      return [{ id, title: thread.title ?? "New thread", at: close.at, reason: close.reason }];
    });
  }

  /** The conversations of the open-loops list. A thread that does not exist gives no conversation. */
  async loopConversations(owner: string, only?: string | null) {
    const conversations = await this.conversationActivity(owner, only);
    if (!conversations) return [];
    const { mainActivity, threadActivities } = conversations;
    return [
      ...(only ? [] : [{ thread: null, ...mainActivity }]),
      ...threadActivities.map(({ id, thread, activity }) =>
        ({ thread: { id, title: thread.title ?? "New thread" }, ...activity })),
    ];
  }

  async activity(owner: string) {
    const conversations = await this.conversationActivity(owner);
    if (!conversations) return;
    const { mainActivity, threadActivities } = conversations;
    const workingThreads: string[] = [];
    let workingThread: string | undefined;
    let workingAt = -Infinity;
    let lastResponseAt = mainActivity.lastResponseAt;
    let lastResponseThread: string | null = null;
    let threadReply: { thread: string; text: string; at: number } | undefined;
    for (const { id, thread, activity } of threadActivities) {
      const name = thread.title ?? "New thread";
      const activityAt = thread.lastActivityAt ?? activity.lastMessageAt ?? thread.createdAt;
      if (activity.running) workingThreads.push(id);
      if (!mainActivity.running && activity.running && activityAt > workingAt) {
        workingThread = name;
        workingAt = activityAt;
      }
      if (activity.lastResponseAt > lastResponseAt) {
        lastResponseAt = activity.lastResponseAt;
        lastResponseThread = id;
      }
      if (activity.replyExcerpt !== undefined &&
          activity.lastResponseAt > (threadReply?.at ?? mainActivity.lastMessageAt ?? 0)) {
        threadReply = { thread: name, text: activity.replyExcerpt, at: activity.lastResponseAt };
      }
    }
    const lastMessageAt = threadReply?.at ?? mainActivity.lastMessageAt;
    return {
      // The sidebar list of open threads. The activity route takes it out of the answer for the agent.
      openThreads: threadActivities.map(openThread),
      mainReply: { running: mainActivity.running, finishedReply: mainActivity.finishedReply },
      running: mainActivity.running || workingThread !== undefined,
      working: { main: mainActivity.running, threads: workingThreads },
      lastResponseAt,
      lastResponseThread,
      replies: {
        main: mainActivity.replyDoneAt ?? 0,
        threads: Object.fromEntries(threadActivities.map(({ id, activity }) => [id, activity.replyDoneAt ?? 0])),
      },
      // When each newest reply started: the time of its feed item. "replies" has the finish times.
      replyStarts: responseTimes(conversations),
      excerpt: mainActivity.excerpt,
      ...(mainActivity.ownExcerpt && { ownExcerpt: true as const }),
      ...(workingThread !== undefined && { workingThread }),
      ...(threadReply && { threadReply }),
      ...(lastMessageAt !== undefined && { lastMessageAt }),
      ...(mainActivity.lastMessageAt !== undefined && { mainMessageAt: mainActivity.lastMessageAt }),
    };
  }

  /** Read-only: recent team digests `owner` may read, oldest first, within `maxBytes` of `{"recentTeamOutcomes":[...]}`. */
  private async readTeamOutcomes(owner: string, since: number, maxBytes: number): Promise<TeamOutcomes | undefined> {
    if (!isExtensionLoaded("multiUser") || !durableAgentEligible(getAgent(this.agent.id))) return;
    if (!await userMayReadTeamRuns(this.agent.id, owner)) return;
    const map = await this.harness.snapshot(MainMap, context);
    const rows: TeamOutcomes["outcomes"] = [];
    for (const { id } of Object.values(map?.teamParents ?? {})) {
      const conversation = await this.harness.conversation(id, context);
      if (!conversation) continue;
      let cursor: Cursor | undefined;
      scan: do {
        const page = await conversation.entries({ order: "descending" }, 100, cursor, context);
        for (const entry of page.items) {
          if (!ChildDigestEntry.is(entry)) continue;
          if (entry.data.timestamp <= since) break scan;
          rows.push({
            sourceName: entry.data.name, text: entry.data.text, at: entry.data.timestamp,
          });
        }
        cursor = page.next;
      } while (cursor);
    }
    return packTeamOutcomes(rows, maxBytes);
  }

  async listTeamRuns() {
    const map = await this.harness.snapshot(MainMap, context);
    if (!map?.teamParents) return [];
    const { teamParents, children } = map;
    const listed = await this.harness.commit(async (tx) => {
      const byParent = new Map<string, { key: string; status: "running" | "completed" | "failed" | "stopped"; time: number }[]>(
        Object.keys(teamParents).map((key) => [key, []]),
      );
      const newest = Object.entries(children ?? {}).filter(([, child]) => child.teamParent !== undefined)
        .sort(([, a], [, b]) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || b.id - a.id);
      for (const [key, child] of newest) {
        const parentKey = child.teamParent!;
        const runs = byParent.get(parentKey);
        if (!teamParents[parentKey] || !runs || runs.length >= 20) continue;
        if (!await tx.submissionByRequest(child.id, key)) continue;
        runs.push({ key, status: "running", time: child.createdAt ?? 0 });
      }
      const parents = [];
      for (const [key, { id, kind, name }] of Object.entries(teamParents)) {
        const latest = await tx.latestEntryId(id);
        const digest = latest === undefined ? undefined : await tx.entry(latest);
        const runs = byParent.get(key)!;
        const lastActivityAt = Math.max(runs[0]?.time ?? 0, ChildDigestEntry.is(digest) ? digest.data.timestamp : 0) || null;
        parents.push({ key, kind, name, lastActivityAt, children: runs });
      }
      return parents.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
    }, context);
    for (const run of listed.flatMap((parent) => parent.children)) {
      const child = children![run.key]!;
      const conversation = await this.harness.conversation(child.id, context);
      const status = conversation && await this.backgroundRunStatus(map, run.key, child, conversation);
      run.status = status === "done" ? "completed" : status === "unanswered" ? "failed" : status === "aborted" ? "stopped" : "running";
    }
    return listed;
  }

  /** The one status of a job or webhook run. Undefined: it goes on. */
  private async backgroundRunStatus(map: MainIdentityMap, key: string, child: BackgroundChild, conversation: Conversation) {
    const parent = child.teamParent === undefined
      ? map.conversations[`main:${child.owner}`] as ConversationId | undefined
      : map.teamParents?.[child.teamParent]?.id;
    const background = this.options.agentRuns?.backgroundState(this.agent.id, key);
    const { input, digest } = await this.harness.commit(async (tx) => {
      const record = parent === undefined ? undefined : await tx.submissionByRequest(parent, key);
      return {
        input: await tx.submissionByRequest(child.id, background?.report ?? key),
        digest: record?.entry === undefined ? undefined : await tx.entry(record.entry),
      };
    }, context);
    if (ChildDigestEntry.is(digest)) return digest.data.status;
    if (background?.ended) return background.ended.failure ? "unanswered" as const : "aborted" as const;
    if (!input || background?.waiting) return;
    const result = input.status === "unanswered" && input.reason === "model_error"
      ? await readFallbackStatus(this.harness, conversation, input.id) ?? input : input;
    return result.status === "done" ? "done" as const
      : result.status === "unanswered" ? result.reason === "aborted" ? "aborted" as const : "unanswered" as const : undefined;
  }

  /** The name, start and status that the run page shows. */
  private async backgroundRunMeta(key: string, child: BackgroundChild, conversation: Conversation) {
    const map = (await this.harness.snapshot(MainMap, context))!;
    const entry = (await conversation.entries({ order: "ascending" }, 1, undefined, context)).items[0];
    const startedAt = entry?.model?.[0]?.timestamp ?? (ChildInputEntry.is(entry) ? entry.data.timestamp : undefined);
    if (startedAt === undefined) return;
    return { name: child.name, surface: child.kind, startedAt, status: await this.backgroundRunStatus(map, key, child, conversation) };
  }

  private async teamConversation(run: string) {
    const map = await this.harness.snapshot(MainMap, context);
    const parent = map?.teamParents?.[run];
    if (parent && Object.hasOwn(map?.teamParents ?? {}, run)) {
      return { conversation: await this.harness.conversation(parent.id, context), parent: true };
    }
    const child = map?.children?.[run];
    if (child?.teamParent !== undefined && map?.teamParents?.[child.teamParent]) {
      return { conversation: await this.harness.conversation(child.id, context), parent: false, child };
    }
  }

  async teamRunFeed(run: string, limit: number, selector?: FeedSelector) {
    const target = await this.teamConversation(run);
    if (target?.conversation) {
      const window = await this.feed.window(target.conversation, limit, { selector, includePlan: false, includeRuns: target.parent });
      const meta = target.child && await this.backgroundRunMeta(run, target.child, target.conversation);
      return window && { ...window, ...(meta && { run: meta }) };
    }
  }

  async teamRunDetail(run: string, id: string) {
    const target = await this.teamConversation(run);
    return this.readFeedDetail(target?.conversation, id);
  }

  private async ownedRun(owner: string, key: string) {
    const child = (await this.harness.snapshot(MainMap, context))?.children?.[key];
    if (child?.owner !== owner) throw new ThreadError(404, "Run not found");
    const conversation = await this.harness.conversation(child.id, context);
    if (!conversation) throw new ThreadError(404, "Run not found");
    return { child, conversation };
  }

  async feedWindow(owner: string, principal: string, limit: number, selector?: FeedSelector, threadId?: string, run?: string) {
    if (!await this.mayReadFeed(owner, principal)) return { forbidden: true as const };
    if (run !== undefined) {
      const { child, conversation } = await this.ownedRun(owner, run);
      const [window, meta] = await Promise.all([
        this.feed.window(conversation, limit, { selector }),
        this.backgroundRunMeta(run, child, conversation),
      ]);
      if (!meta) throw new ThreadError(404, "Run not found");
      return { window: window && { ...window, run: meta } };
    }
    const thread = threadId === undefined ? undefined : await this.requireThread(owner, threadId);
    const conversation = await (thread ? this.threadConversation(thread) : this.mainFor(owner));
    const window = conversation ? await this.feed.window(conversation, limit, { selector, includePlan: !thread, owner })
      : selector ? undefined : emptyFeedWindow;
    const scope = thread && this.threadExtension(thread);
    if (!window) return { window };
    // The sidebar does not list archived projects or list projects while the feature is off.
    const project = threadId && thread?.ownerExtension === "projects" && Object.keys(selector ?? {}).length === 0
      ? await (await import("@mage/extension-projects")).projectForThread(path.join(CONFIG_DIR, "extensions", "projects"), owner, this.agent.id, threadId).catch(() => undefined)
      : undefined;
    const page = project ? { ...window, project: { ...project, leadDefault: leadDefaultOf(this.agent.id) } } : window;
    if (!scope?.off) return { window: page };
    const registered = getBuiltInExtensionRegistrations().find(({ id }) => id === scope.id);
    const extension = scope.extension ?? await registered?.load().catch(() => undefined);
    return { window: { ...page, threadExtensionOff: { id: scope.id, name: extension?.displayName } } };
  }

  private async waitForMain(owner: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const waiters = this.mainWaiters.get(owner) ?? new Set();
    this.mainWaiters.set(owner, waiters);
    return new Promise<ConversationId>((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener("abort", abort);
        if (waiters.delete(opened) && !waiters.size) this.mainWaiters.delete(owner);
      };
      const fail = (error: unknown) => { cleanup(); reject(error); };
      const abort = () => fail(signal.reason);
      const opened = (id: ConversationId) => { cleanup(); resolve(id); };
      waiters.add(opened);
      signal.addEventListener("abort", abort, { once: true });
      // Subscribe before reading again so a concurrent first send cannot be missed.
      void this.mainId(owner).then((id) => { if (id !== undefined) opened(id); }, fail);
    });
  }

  private refreshFeed(id: ConversationId) {
    for (const changed of this.feedListeners.get(id) ?? []) changed();
  }

  async watchFeed(
    owner: string, principal: string, limit: number, signal: AbortSignal,
    publish: (window: FeedWindow, snapshot: boolean, revokedCloseKey?: string) => void,
  ): Promise<"forbidden" | "unavailable"> {
    if (!await this.mayReadFeed(owner, principal)) return "forbidden";
    signal.throwIfAborted();
    let conversation = await this.mainFor(owner);
    if (!conversation) {
      publish(emptyFeedWindow, true);
      conversation = await this.harness.conversation(await this.waitForMain(owner, signal), context);
    }
    if (!conversation) return "unavailable";
    const main = conversation;
    const watch = await main.watch(withAbortSignal(signal, context));
    let latest: ConversationView | undefined = watch.value;
    let refresh = Promise.resolve();
    const read = async (value: ConversationView | undefined, snapshot: boolean, revokedCloseKey?: string) => {
      const window = await this.feed.window(main, limit, { observation: value && observeFeed(value), owner });
      if (window && !signal.aborted) publish(window, snapshot, revokedCloseKey);
    };
    const queueRead = (snapshot: boolean, revokedCloseKey?: string) => {
      const next = refresh.then(() => read(latest, snapshot, revokedCloseKey));
      refresh = next.catch(() => { /* The feed or harness may be closing. */ });
      return next;
    };
    const listeners = this.feedListeners.get(main.id) ?? new Set<(revokedCloseKey?: string) => void>();
    this.feedListeners.set(main.id, listeners);
    const changed = (revokedCloseKey?: string) => { void queueRead(false, revokedCloseKey).catch(() => undefined); };
    listeners.add(changed);
    try {
      await queueRead(true);
      watch.start(async (call) => {
        latest = call.kind === "value" ? call.value : undefined;
        await queueRead(call.kind === "failed");
      });
      await watch.closed;
      return "unavailable";
    } finally {
      listeners.delete(changed);
      if (!listeners.size) this.feedListeners.delete(main.id);
      await watch.stop();
    }
  }

  private async historyAudience(caller: ConversationId, background: boolean) {
    const room = this.rooms?.historyAudience(caller);
    if (room) {
      // A background call can outlive its turn, so it reads the room alone.
      const owner = !background && room.length ? await this.rooms!.ownerHistoryAccess(caller) : undefined;
      return owner === undefined ? room : [...room, ...await this.ownerAudience(owner, caller)];
    }
    const team = this.teamScopes.get(caller);
    if (team) return this.teamMayRun(caller) ? [{
      ref: team.key, current: true, messageIds: durableHistoryIds,
      read: async () => this.historyFeed(await this.harness.conversation(team.parentId, context), true),
    }] : [];
    const shared = this.sharedScopes.get(caller);
    if (shared) return this.sharedMayRun(caller) ? [{
      ref: shared.key, current: true, messageIds: durableHistoryIds,
      read: async () => this.historyFeed(await this.harness.conversation(caller, context)),
    }] : [];
    const owner = this.owners.get(caller);
    if (owner === undefined) return [];
    const audience = await this.ownerAudience(owner, caller);
    if (!audience.length) return [];
    // An agent, job or webhook run also reads itself. No other conversation can list it.
    const run = this.childKeys.get(caller);
    if (run !== undefined) audience.push({
      ref: run,
      current: true,
      messageIds: durableHistoryIds,
      read: async () => this.historyFeed(await this.harness.conversation(caller, context)),
    });
    return audience;
  }

  /** The direct chat and private threads of a user with this agent. Empty when the user cannot use the agent. */
  private async ownerAudience(owner: string, caller: ConversationId): Promise<ReadableConversation[]> {
    if (!await this.mayReadFeed(owner, owner)) return [];
    const main = await this.mainFor(owner);
    const threads = await this.threadsFor(owner);
    const audience: ReadableConversation[] = [{
      ref: DURABLE_MAIN_SESSION_ID,
      current: main?.id === caller,
      messageIds: durableHistoryIds,
      read: () => this.historyFeed(main),
    }];
    for (const [id, record] of Object.entries(threads)) {
      // A hidden thread is readable only from inside it.
      if (record.hidden && record.conversationId !== caller) continue;
      audience.push({
        ref: threadRef(id),
        current: record.conversationId === caller,
        messageIds: durableHistoryIds,
        thread: { id, record },
        read: async () => this.historyFeed(await this.threadConversation(record)),
      });
    }
    return audience;
  }

  private async historyFeed(conversation: Conversation | undefined, digests = false) {
    if (!conversation) return { items: [] };
    const { records } = await this.feed.read(conversation);
    return { items: feedItems(records.map(subagentReportAsUser), undefined, digests), detail: (id: string) => feedDetail(records, id) };
  }

  /** True when the running turn of this conversation includes an extension input or a subagent report. */
  private async runHasNonHumanInput(id: ConversationId): Promise<boolean> {
    const conversation = await this.harness.conversation(id, context);
    if (!conversation) return false;
    return conversation.commit(async (tx) => {
      const pending = new Set((await tx.doc(LiveDoc, id)).run?.inputs ?? []);
      for (const submissionId of pending) {
        const submission = await tx.submission(submissionId);
        if (submission?.type === "continue") {
          for (const original of await fallbackOriginalInputs(tx, id, submissionId)) pending.add(original);
          continue;
        }
        const entry = submission?.entry === undefined ? undefined : await tx.entry(InputEntry, submission.entry);
        if (entry && !isHumanInput(entry.data)) return true;
      }
      return false;
    }, context);
  }

  /** The running turn, for the tools of `projects`. */
  private async toolTurn(id: ConversationId) {
    const conversation = await this.harness.conversation(id, context);
    const run = (await this.harness.snapshot(LiveDoc, id, context))?.run;
    if (!conversation || !run) return;
    const room = await this.rooms?.personStart(id);
    return { key: `${this.agent.id}:${id}:${await runIdFor(this.harness, conversation, run)}`, ...(room && { room }) };
  }

  /**
   * The person whose Open loops the running turn may read: the owner of a private chat or of a private job, or the
   * member who started a room run. Any other run has no person.
   */
  private async openLoopsReader(id: ConversationId): Promise<{ userId: string; roomId?: string } | undefined> {
    if (await this.runHasNonHumanInput(id)) return;
    const ref = await this.reportConversationRef(id);
    const roomId = ref === undefined ? undefined : /^room:([^/]+)/.exec(ref)?.[1];
    if (roomId !== undefined) {
      const userId = await this.rooms?.requester(id);
      return userId === undefined ? undefined : { userId, roomId };
    }
    if (ref !== undefined) {
      const userId = this.owners.get(id);
      return userId === undefined ? undefined : { userId };
    }
    const key = this.childKeys.get(id);
    const child = key === undefined ? undefined : (await this.harness.snapshot(MainMap, context))?.children?.[key];
    if (child?.kind !== "job" || child.teamParent !== undefined || child.owner === undefined) return;
    return { userId: child.owner };
  }

  private async sessionHistory(caller: ConversationId, args: unknown, background: boolean) {
    return durableSessionHistory(args, await this.historyAudience(caller, background));
  }
  async feedSearch(owner: string, principal: string, query: string, limit: number, threadId?: string) {
    if (!await this.mayReadFeed(owner, principal)) return { forbidden: true as const };
    const conversation = await this.feedConversation(owner, threadId);
    return { hits: conversation && query.trim() ? feedSearch((await this.feed.read(conversation)).records, query, limit) : [] };
  }

  /**
   * Matches in the Main chat and in each listed thread of the owner, open or closed. A hidden thread counts only when
   * `items` names it and the extension of the item made it. `closed` has the closed threads and the archived items whose
   * own title matches.
   */
  async chatSearch(
    owner: string, principal: string, query: string, limit: number, items?: ReadonlyMap<string, ReadonlyMap<string, ChatSearchItem>>,
    signal?: AbortSignal,
  ) {
    const closed: { threadId: string; title: string; lastMessageAt?: number; item?: ChatSearchItem }[] = [];
    if (!await this.mayReadFeed(owner, principal) || signal?.aborted) return { hits: [], closed };
    const words = nameWords(query);
    const main = await this.mainFor(owner);
    const hits: (FeedHit & { threadId?: string; threadTitle?: string; item?: ChatSearchItem })[] = main
      ? feedSearch((await this.feed.read(main)).records, query, limit) : [];
    if (signal?.aborted) return { hits, closed };
    for (const [threadId, thread] of Object.entries(await this.threadsFor(owner))) {
      const item = thread.ownerExtension === undefined ? undefined : items?.get(threadId)?.get(thread.ownerExtension);
      if (thread.hidden && !item) continue;
      // The store reads are synchronous under their promises. Give an abort a turn.
      await setImmediate();
      if (signal?.aborted) break;
      const { records } = await this.feed.read(await this.threadConversation(thread));
      const feed = feedItems(records);
      // A fork also holds the earlier Main messages. They are hits of Main only.
      const messages = threadMessages(thread, feed);
      const found = searchFeedMessages(messages, query, limit);
      // A thread with an item shows as the item, so only an archived item makes it a closed chat.
      const past = item ? item.archived : thread.closed;
      if (!found.length && !past) continue;
      const title = item?.title ?? describeThread(threadId, thread, summarizeThread(thread, feed)).title;
      hits.push(...found.map((hit) => ({ ...hit, threadId, threadTitle: title, ...(item && { item }) })));
      if (past && (item || messages.length) && matchesName(title, words)) {
        closed.push({ threadId, title, lastMessageAt: messages.at(-1)?.timestamp, ...(item && { item }) });
      }
    }
    return { hits, closed };
  }

  async feedDetail(owner: string, principal: string, id: string, threadId?: string, run?: string) {
    if (!await this.mayReadFeed(owner, principal)) return { forbidden: true as const };
    const conversation = run === undefined ? await this.feedConversation(owner, threadId) : (await this.ownedRun(owner, run)).conversation;
    return { detail: await this.readFeedDetail(conversation, id) };
  }

  private async readFeedDetail(conversation: Conversation | undefined, id: string) {
    const anchor = entryId(id);
    if (!conversation || anchor === undefined) return;
    const { records } = await this.feed.read(conversation, { id: anchor, limit: 1 });
    return feedDetail(records, id);
  }

  async history(user: string, view: HistoryViewMode, limit?: number, before?: string) {
    const id = await this.mainId(user);
    const conversation = id === undefined ? undefined : await this.harness.conversation(id, context);
    return this.projectHistory(conversation, DURABLE_MAIN_SESSION_ID, view, limit, before);
  }

  /**
   * Rollback read path: the owner's Durable Main or one private thread in the legacy history shape.
   * It never checks the live Durable setting, only that the chat is the owner's, and it never creates a conversation.
   */
  async readOnlyHistory(owner: string, sessionId: string, view: HistoryViewMode, limit?: number, before?: string) {
    let conversation: Conversation | undefined;
    if (sessionId === DURABLE_MAIN_SESSION_ID) {
      conversation = await this.mainFor(owner);
    } else if (sessionId.startsWith("thread:")) {
      const thread = (await this.threadsFor(owner))[sessionId.slice("thread:".length)];
      conversation = thread && await this.threadConversation(thread);
    }
    return this.projectHistory(conversation, sessionId, view, limit, before, false);
  }

  /** One read-only row for the owner's Main and one per listed thread, for the old sidebar. Chats without messages are left out. */
  async readOnlyChats(owner: string) {
    const rows: ReadOnlyChat[] = [];
    const add = (sessionId: string, title: string, items: readonly FeedItem[], createdAt?: number) => {
      const messages = items.filter(isFeedMessage);
      const first = messages.find(({ role }) => role === "user");
      if (!messages.length) return;
      rows.push({
        sessionId, title, createdAt: createdAt ?? messages[0]!.timestamp, lastActivity: messages.at(-1)!.timestamp,
        messageCount: messages.length, firstUserMessage: first?.text ?? "",
      });
    };
    const main = await this.mainFor(owner);
    if (main) add(DURABLE_MAIN_SESSION_ID, "Durable chat (read-only)", feedItems((await this.feed.read(main)).records));
    for (const [id, thread] of Object.entries(await this.listableThreads(owner))) {
      const items = feedItems((await this.feed.read(await this.threadConversation(thread))).records);
      add(threadRef(id), `${describeThread(id, thread, summarizeThread(thread, items)).title} (Durable thread, read-only)`, items, thread.createdAt);
    }
    return rows;
  }

  private async projectHistory(
    conversation: Conversation | undefined, sessionId: string, view: HistoryViewMode, limit?: number, before?: string, live = true,
  ) {
    if (!conversation) return { messages: [], view };
    const observed = await this.feed.observe(conversation);
    const projection = await this.feed.read(conversation, undefined, observed);
    const full = projection.records.flatMap((record) => "message" in record ? [record.message] : []);
    if (!full.length) return { messages: [], view };
    const activeTurn = await this.activeTurn(conversation, observed, projection);
    const messages: (FullHistoryMessage | SimpleHistoryMessage)[] = view === "full" ? full : full.flatMap((item) => {
      if (item.role !== "user" && item.role !== "assistant") return [];
      const content = messageText(item);
      return content ? [{
        role: item.role, content, timestamp: item.timestamp,
        ...(item.role === "assistant" && item.meta?.failure ? { meta: item.meta } : {}),
      }] : [];
    });
    let page;
    try {
      page = limit === undefined ? { messages, historyOffset: 0 } : historyPage(messages, limit, before);
    } catch {
      return { error: "Invalid history cursor" as const };
    }
    return {
      ...page,
      activeContextUsage: projection.contextUsage,
      sessionId,
      view,
      isStreaming: live && activeTurn !== null,
      activeTurn: live ? activeTurn : null,
    };
  }

  async close(): Promise<void> {
    this.activeWorkClosed = true;
    clearInterval(this.activeWorkTimer);
    this.activeWorkTimer = undefined;
    reportExtensionWork(this.activeWorkKey, []);
    clearInterval(this.threadSweepTimer);
    await this.rooms?.close();
    await this.threadSweep;
    this.keeper.close();
    try {
      await this.containerPool.close();
      await this.harness.close(context);
    } finally {
      this.review.close();
      await this.sandbox.close();
    }
  }
}

function sharedMemoryKey(parent: ConversationId) {
  return "shared:" + parent;
}

export async function accountName(userId: string) {
  const { getMultiUserRuntime, getUser } = await import("@mage/extension-multi-user");
  const runtime = getMultiUserRuntime();
  return runtime && getUser(runtime.db, userId)?.name.trim();
}

/** An addition must not wait in the inbox and join a later request. */
async function withdrawQueuedAdditions(tx: Tx, id: ConversationId) {
  const { items } = await tx.doc(InboxDoc, id);
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.mode !== "steer" || item.entry?.kind !== ChildInputEntry.kind) continue;
    tx.settleSubmission(item.id, { status: "unanswered", reason: "aborted" });
    items.splice(index, 1);
  }
}

function answerEntryOf(status: object) {
  return "answer" in status && typeof status.answer === "number" ? status.answer as EntryId : undefined;
}

function userMemoryKey(owner: string | undefined) {
  return owner === undefined ? undefined : "user:" + owner;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Inbound uploads are stored as `<fileId>.<ext>`; only a UUID basename is a downloadable media id. */
function uploadFileId(filePath: string): string | undefined {
  const id = path.basename(filePath, path.extname(filePath));
  return UUID.test(id) ? id : undefined;
}
