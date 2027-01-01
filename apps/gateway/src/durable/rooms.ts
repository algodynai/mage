import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT, withAbortSignal, type Context } from "@earendil-works/chord/context";
import {
  AssistantEntry, defineDoc, defineEntry, InboxDoc, LiveDoc,
  type Conversation, type ConversationId, type EntryId, type Harness, type HarnessInspection,
  type ConversationWatch, type Cursor, type InboxItem, type LiveState, type SettledSubmissionRecord, type SubmissionId, type Tx,
} from "@earendil-works/pi-durable";
import type { DurableStopResult, RoomReportScope, RoomReportTarget, SubagentReportInput, SubagentReportResult } from "@mage/shared";
import { canUseRooms } from "../rooms/access.js";
import { buildHandoff } from "../history/handoff.js";
import type { MaintenancePause } from "../durable-mode/maintenance.js";
import { logError } from "../logging.js";
import { roomHandoffTranscript, roomInput, roomRenewalTranscript } from "../rooms/context.js";
import type { AgentRoomAuthor, RoomMembership, RoomStore, RoomThreadSource } from "../rooms/store.js";
import { fallbackOriginalInputs } from "./fallback.js";
import { continueStoppedRun, observeFeed, runIdFor, runPositionFor } from "./feed.js";
import type { RoomDeliveryRoute } from "./delivery.js";
import { InputEntry, ReviewDoc, RoomInput, StoppedRoomRuns } from "./state.js";
import { RuntimeDoc } from "./runtime.js";
import { roomHistoryIds, type ReadableConversation } from "./session-history.js";

const context = BACKGROUND_CONTEXT;

// Room conversations are keyed "room:<roomId>". A thread conversation is keyed "thread:<threadId>" and names its room.
// Durable stores persist these identifiers across upgrades.
const RoomMap = defineDoc<{ conversations: Record<string, { id: ConversationId; owner: string; roomId?: string; threadId?: string }> }>({
  kind: "yoplai.rooms",
  version: 1,
  scope: "session",
  initial: () => ({ conversations: {} }),
  checkpointWhen: (_state, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

const RoomProgress = defineDoc<{
  generation: number | null;
  mirror?: string;
  delivered: number;
  published: EntryId | null;
  /** `resume` is the message whose resume input this submission is. */
  pending: { id: SubmissionId; mentioned: boolean; mentionIds?: string[]; stoppedRunId?: string; report?: RoomReport; cardRefused?: true; resume?: string }[];
  /** A continued run keeps the `first` of the stopped run. A report has no `messageId`: its run starts after `after`. */
  continuation?: { first: EntryId; afterTask: number; messageId?: string; after?: EntryId };
}>({
  kind: "yoplai.room-progress",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ generation: null, delivered: 0, published: null, pending: [] }),
  checkpointWhen: (_state, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

const ROOM_BATCH_CHANGED = Symbol("room-batch-changed");

const RoomSeed = defineEntry("yoplai.room-seed");

export type RoomDelivery = { roomId: string; threadId?: string; agentId: string; lastSeq: number };

type RoomIdentity = { roomId: string; threadId?: string; id: ConversationId; owner: string; generation: number | null; mirror?: string };

/** One work lane and conversation per room, and one per room thread. */
function scopeKey(roomId: string, threadId?: string) {
  return threadId === undefined ? roomId : `${roomId}/${threadId}`;
}

function mirrorMembershipId(membership: RoomMembership) {
  return membership.hostPeer ? JSON.stringify([membership.hostPeer, membership.joinSeq]) : undefined;
}

export function resolveRoomReportTarget(store: RoomStore, agentId: string, owner: string, scope: RoomReportScope): RoomReportTarget {
  const membership = store.localMembership(scope.roomId, agentId);
  if (!membership || membership.ownerUserId !== owner) throw new Error("Report destination requires a local agent membership in a room owned by the report owner.");
  if (scope.threadId !== undefined && !store.threadSource(scope.roomId, scope.threadId)) throw new Error("Report destination thread does not belong to the room.");
  const mirror = mirrorMembershipId(membership);
  return { roomId: scope.roomId, ...(scope.threadId !== undefined && { threadId: scope.threadId }),
    membership: { generation: membership.generation, ...(mirror !== undefined && { mirror }) } };
}

type RoomReport = SubagentReportInput & { target: RoomReportTarget };

function matchesMembership(room: RoomIdentity, membership: RoomMembership | undefined) {
  return !!membership && membership.generation === room.generation && mirrorMembershipId(membership) === room.mirror;
}

type RoomHost = {
  active(): boolean;
  name(): string;
  fallbackReport(input: RoomReport, reason: string): Promise<SubagentReportResult>;
  reviewWindowOpen(id: ConversationId): boolean;
  waitForReviewWindow(conversation: Conversation, context: Context): Promise<void>;
  handoffMaxChars(): number;
  register(id: ConversationId, owner: string): Promise<void>;
  mutate<T>(id: ConversationId, action: () => Promise<T>): Promise<T>;
  configure(conversation: Conversation, useStoredInstructions?: boolean): Promise<(tx: Tx) => Promise<void>>;
  restore(conversation: Conversation, mirror: boolean): Promise<void>;
  answer(conversation: Conversation, id: EntryId): Promise<{ text: string; toolCalls?: number; hasTrace?: true } | undefined>;
  failure(conversation: Conversation, id: SubmissionId, result: Extract<SettledSubmissionRecord, { status: "unanswered" }>): Promise<string>;
  enqueue(tx: Tx, conversationId: ConversationId, id: SubmissionId, routes: RoomDeliveryRoute[]): Promise<void>;
  beforeFanout?(scope: Omit<RoomDelivery, "lastSeq">, signal: AbortSignal): void | Promise<void>;
  beforeCommit?(delivery: RoomDelivery, signal: AbortSignal): void | Promise<void>;
  afterCommit?(delivery: RoomDelivery, signal: AbortSignal): void | Promise<void>;
};

function answerSeekingInput(items: readonly InboxItem[]): { id: SubmissionId; anchor?: string } | undefined {
  for (const { id, mode, entry } of items) {
    if (mode === "write") continue;
    if (entry?.kind === InputEntry.kind && entry.data && typeof entry.data === "object" &&
        !Array.isArray(entry.data) && entry.data.subagent) return { id };
    if (entry?.kind !== RoomInput.kind) continue;
    const data = entry.data;
    if (data && typeof data === "object" && !Array.isArray(data) && data.mentioned === true && typeof data.anchor === "string") {
      return { id, anchor: data.anchor };
    }
  }
}

export class RoomConversations {
  private readonly byRoom = new Map<string, RoomIdentity>();
  private readonly byConversation = new Map<ConversationId, RoomIdentity>();
  private readonly work = new Map<string, { again: boolean; done?: Promise<void> }>();
  private readonly threads = new Set<ConversationId>();
  private readonly watches = new Map<ConversationId, ConversationWatch>();
  private readonly waiting = new Set<SubmissionId>();
  private readonly waitingForIdle = new Set<ConversationId>();
  private readonly waitingForWindow = new Set<ConversationId>();
  private readonly shutdown = new AbortController();

  constructor(
    private readonly harness: Harness,
    private readonly store: RoomStore,
    private readonly agentId: string,
    private readonly host: RoomHost,
    private readonly maintenance?: MaintenancePause,
  ) {}

  async watermarks() {
    const result = [];
    for (const { id, roomId, threadId } of this.byRoom.values()) {
      const progress = await this.harness.snapshot(RoomProgress, id, context);
      if (progress) result.push({ agentId: this.agentId, roomId, threadId, delivered: progress.delivered });
    }
    return result;
  }

  sessionRef(id: ConversationId) {
    const room = this.byConversation.get(id);
    return room && "room:" + room.roomId;
  }

  reportRef(id: ConversationId) {
    const room = this.byConversation.get(id);
    if (room && this.opens(id)) return "room:" + room.roomId + (room.threadId === undefined ? "" : "/thread:" + room.threadId);
  }

  private reportRefusal({ target, owner }: RoomReport) {
    const { roomId, threadId, membership } = target;
    if (!this.store.mayAccess(roomId, owner) || !canUseRooms(owner === "local" ? undefined : owner)) return "room owner lost access";
    const current = this.store.localMembership(roomId, this.agentId);
    if (!current || current.generation !== membership.generation || mirrorMembershipId(current) !== membership.mirror) return "agent membership changed";
    if (this.store.isArchived(roomId)) return "room is archived";
    if (threadId !== undefined) {
      const closed = this.store.threadClosed(roomId, threadId);
      if (closed === undefined) return "thread is unavailable";
      if (closed) return "thread is closed";
    }
  }

  async submitReport(input: RoomReport): Promise<SubagentReportResult> {
    const { target: { roomId, threadId }, requestId, owner, text, label, runId, attempt, status, error, instruction, output } = input;
    const key = scopeKey(roomId, threadId);
    const existing = this.byRoom.get(key);
    if (existing) {
      const conversation = await this.conversation(existing.id);
      if (await conversation.commit((tx) => tx.submissionByRequest(existing.id, requestId), context)) {
        return { status: "admitted", duplicate: true };
      }
    }
    const refusal = this.reportRefusal(input);
    if (refusal) return this.host.fallbackReport(input, refusal);
    const membership = this.store.localMembership(roomId, this.agentId)!;
    const room = existing ?? await this.open(membership, threadId);
    const conversation = await this.conversation(room.id);
    for (;;) {
      if (this.host.reviewWindowOpen(room.id)) {
        await this.host.waitForReviewWindow(conversation, withAbortSignal(this.shutdown.signal, context));
      }
      const result = await this.host.mutate(room.id, async () => {
        const refusal = this.reportRefusal(input);
        if (refusal) return { status: "refused", refusal } as const;
        const current = this.store.localMembership(roomId, this.agentId)!;
        if (!matchesMembership(room, current)) {
          await this.invalidate(room, conversation);
          await this.seed(room, conversation, current);
        }
        const configure = (await this.harness.snapshot(LiveDoc, room.id, context))?.run
          ? undefined : await this.host.configure(conversation, room.mirror !== undefined);
        return conversation.commit(async (tx) => {
          if (await tx.submissionByRequest(room.id, requestId)) return { status: "admitted", duplicate: true } as const;
          if (configure && !(await tx.doc(LiveDoc, room.id)).run) await configure(tx);
          const refusal = this.reportRefusal(input);
          if (refusal) return { status: "refused", refusal } as const;
          if (this.host.reviewWindowOpen(room.id)) return { status: "review" } as const;
          const sender = { id: owner, name: "Subagent " + label };
          const id = await conversation.admit(tx, {
            type: "input", requestId, content: "[from " + sender.name + " via web]\n" + text, whenBusy: "steer", onAbort: "keep",
            entry: { kind: InputEntry.kind, data: { timestamp: Date.now(), surface: "web", sender, route: { surface: "web", user: owner },
              text, extension: true, subagent: { label, runId, ...(attempt && { attempt }), status, ...(error && { error }),
                ...(instruction && { instruction }), output } } },
          });
          const { target, finishedAt } = input;
          const report: RoomReport = {
            agentId: this.agentId, owner, requestId, label, runId, status, output, text, target,
            ...(attempt !== undefined && { attempt }), ...(finishedAt !== undefined && { finishedAt }),
            ...(error !== undefined && { error }), ...(instruction !== undefined && { instruction }),
          };
          (await tx.doc(RoomProgress, room.id)).pending.push({ id, mentioned: false, report });
          return { status: "admitted", duplicate: false } as const;
        }, context);
      });
      if (result.status === "review") continue;
      if (result.status === "refused") return this.host.fallbackReport(input, result.refusal);
      this.wake(roomId, threadId);
      return result;
    }
  }

  registerThread(roomId: string, id: ConversationId, owner: string, generation: number) {
    this.byConversation.set(id, { id, roomId, owner, generation });
    return this.host.register(id, owner);
  }

  handoff(roomId: string, through = this.store.lastSeq(roomId)) {
    const transcript = roomHandoffTranscript(this.store.events(roomId, 0, through), this.agentId);
    return transcript.length ? buildHandoff({ transcript, maxChars: this.host.handoffMaxChars() }).text : "";
  }

  /** The room up to the thread's fork point. The selected message stays even when it is this agent's own answer. */
  private threadHandoff(roomId: string, { forkSeq, forkedFrom }: RoomThreadSource) {
    const transcript = roomHandoffTranscript(this.store.events(roomId, 0, forkSeq), this.agentId, forkedFrom);
    return transcript.length ? buildHandoff({ transcript, maxChars: this.host.handoffMaxChars() }).text : "";
  }

  /** Whether this conversation is the room's or a web room thread's own, not a bound channel thread's. */
  opens(id: ConversationId) {
    const room = this.byConversation.get(id);
    return !!room && this.byRoom.get(scopeKey(room.roomId, room.threadId)) === room;
  }

  /**
   * The room (or thread) log a renewed CLI session opens with: the rows before the first undispatched input, which
   * arrives in the message itself, and every earlier answer of this agent. Undefined when that input is a fresh `RoomSeed`, which already is the handoff.
   */
  async renewalTranscript(conversation: Conversation, id: ConversationId, before: EntryId) {
    const room = this.byConversation.get(id);
    const { items } = await conversation.entries({ order: "ascending", minEntryId: before }, 1, undefined, context);
    const first = items[0];
    if (!room || !first || first.id !== before) return undefined;
    const firstSeq = RoomInput.is(first) ? first.data.firstSeq
      : InputEntry.is(first) && "subagent" in first.data && first.data.subagent
        ? ((await this.harness.snapshot(RoomProgress, id, context))?.delivered ?? 0) + 1
        : undefined;
    if (firstSeq === undefined) return undefined;
    const rows = this.store.events(room.roomId, 0, this.store.lastSeq(room.roomId, room.threadId), room.threadId);
    return roomRenewalTranscript(rows, this.agentId, firstSeq);
  }

  isThread(id: ConversationId) {
    return this.threads.has(id);
  }

  async conversationFor(roomId: string, threadId?: string) {
    const room = this.byRoom.get(scopeKey(roomId, threadId));
    if (room && this.current(room) && this.host.active()) return this.harness.conversation(room.id, context);
  }

  async stop(roomId: string, userId: string, eligible: () => boolean, runId?: string, threadId?: string): Promise<DurableStopResult | { forbidden: true } | undefined> {
    const room = this.byRoom.get(scopeKey(roomId, threadId));
    if (!room) return eligible() ? { status: "already_finished" } : undefined;
    return this.host.mutate(room.id, async () => {
      if (!eligible()) return;
      if (!this.mayRun(room.id)) return { status: "already_finished" };
      const conversation = await this.conversation(room.id);
      for (;;) {
        const run = (await this.harness.snapshot(LiveDoc, room.id, context))?.run;
        const matches = run && (runId === undefined || runId === await runIdFor(this.harness, conversation, run));
        if (!eligible()) return;
        if (!matches) return { status: "already_finished" };
        const messageId = await this.runMessageId(room, conversation, run);
        const author = messageId && this.store.mentionLog.starterOf(roomId, threadId, messageId);
        if (!eligible()) return;
        if (this.store.roleOf(roomId, userId) !== "owner" && (!author || author.surface || author.id !== userId)) {
          // A task can turn over while its anchor is being read.
          const current = (await this.harness.snapshot(LiveDoc, room.id, context))?.run;
          if (!eligible()) return;
          if (current?.taskId !== run.taskId) continue;
          return { forbidden: true };
        }
        // The harness can hand work to a new task or start the next run
        // between the read and abort. Only retry while the public ID matches.
        if (await this.harness.abortTask(run.taskId, context) === "marked") {
          await this.harness.waitForTask(run.taskId, context);
          await this.recordStoppedRun(conversation, run);
          break;
        }
      }
      try {
        await this.withdrawResumes(room, conversation);
        await this.continueKeptInputs(room, conversation);
      } finally {
        this.wake(roomId, threadId);
      }
      return { status: "stopped" };
    });
  }

  /**
   * A resume that waits behind the stopped turn would start the run again. The agent has one run here, so each
   * queued resume belongs to it. Other queued requests stay.
   */
  private async withdrawResumes({ roomId, threadId }: RoomIdentity, conversation: Conversation) {
    this.store.mentionLog.dropResumes(roomId, threadId, this.agentId);
    const progress = await this.harness.snapshot(RoomProgress, conversation.id, context);
    for (const { id, resume } of progress?.pending ?? []) {
      if (resume === undefined) continue;
      const submission = await this.harness.submission(id, context);
      if ((await submission?.status(context))?.status === "queued") await submission!.abort(context);
    }
  }

  private async recordStoppedRun(conversation: Conversation, run: NonNullable<LiveState["run"]>) {
    const { id } = conversation;
    // The room work lane keeps publication and continuation behind this commit.
    await conversation.commit(async (tx) => {
      const { runFailure } = await tx.doc(LiveDoc, id);
      if (runFailure?.reason !== "aborted" || runFailure.taskId !== run.taskId) return;
      const through = await tx.latestEntryId(id);
      if (through === undefined) return;
      const position = await runPositionFor(this.harness, conversation, run, tx);
      if (!position) return;
      const { first, runId, afterTask } = position;
      const { runs } = await tx.doc(StoppedRoomRuns, id);
      const { finishedRound } = await tx.doc(RuntimeDoc, id);
      const review = (await tx.doc(ReviewDoc, id)).byTask[run.taskId];
      const finishedRuntime = finishedRound?.task === run.taskId && review?.state === "held" &&
        review.by === undefined && review.unavailable !== true ? finishedRound : undefined;
      runs[runId] = { first, through, ...(afterTask !== undefined && { afterTask }), ...(finishedRuntime && { finishedRuntime }) };
      const inputs = new Set(runFailure.inputs);
      const progress = await tx.doc(RoomProgress, id);
      for (const item of progress.pending) {
        if (inputs.has(item.id)) item.stoppedRunId = runId;
      }
    }, context);
  }

  async cancelMention(roomId: string, agentId: string, messageId: string, userId: string, threadId?: string) {
    const authorize = () => this.store.cancellableMention(roomId, messageId, agentId, userId, threadId);
    const cancel = async () => {
      const request = authorize();
      if (request.status !== "received") return request.status;
      if (request.submissionId === null) {
        this.store.endReceivedMention(roomId, messageId, agentId, threadId);
        return "cancelled";
      }
      if (!room) return "conflict";
      const id = request.submissionId as SubmissionId;
      const conversation = await this.conversation(room.id);
      const others = this.store.openSubmissionMentions(roomId, agentId, id, threadId).filter((other) => other !== messageId);
      const result = await this.withdrawMention(conversation, id, others, authorize);
      if (result === "cancelled") this.store.endReceivedMention(roomId, messageId, agentId, threadId);
      this.wake(roomId, threadId);
      return result;
    };
    const room = this.byRoom.get(scopeKey(roomId, threadId));
    return room ? this.host.mutate(room.id, cancel) : cancel();
  }

  /** A batch with other open requests stays queued, so that they are answered. Else it becomes passive context. */
  private withdrawMention(conversation: Conversation, id: SubmissionId, others: readonly string[],
    authorize?: () => ReturnType<RoomStore["cancellableMention"]>) {
    return conversation.commit(async (tx) => {
      const submission = await tx.submission(id);
      const inbox = await tx.doc(InboxDoc, conversation.id);
      const { run } = await tx.doc(LiveDoc, conversation.id);
      const current = authorize?.();
      if (current && current.status !== "received") return current.status;
      if (submission?.status !== "queued") return "conflict";
      const index = inbox.items.findIndex((item) => item.id === id);
      const input = inbox.items[index];
      if (!input?.entry || input.mode === "write" || typeof input.content !== "string" ||
          input.entry.kind !== RoomInput.kind) return "conflict";
      const stored = input.entry.data;
      if (!stored || typeof stored !== "object" || Array.isArray(stored)) return "conflict";
      const data = { ...stored };
      if (others.length) {
        const item = (await tx.doc(RoomProgress, conversation.id)).pending.find((item) => item.id === id);
        const kept = item?.mentionIds?.filter((messageId) => others.includes(messageId)) ?? [];
        if (item) item.mentionIds = kept;
        if (typeof data.anchor === "string" && !others.includes(data.anchor)) data.anchor = kept[0] ?? others[0]!;
        inbox.items[index] = { ...input, entry: { ...input.entry, data } };
        return "cancelled";
      }
      data.mentioned = false;
      delete data.anchor;
      const content = typeof data.publicText === "string" ? data.publicText : input.content;
      delete data.publicText;
      const entry = { ...input.entry, data, model: [{ role: "user" as const, content, timestamp: Date.now() }] };
      inbox.items.splice(index, 1);
      if (run && authorize) {
        // A busy conversation applies this write at a boundary. Keep the cancelled batch's queue position.
        await conversation.admit(tx, { type: "write", requestId: "room-cancel-context:" + id, entry });
        inbox.items.splice(index, 0, inbox.items.pop()!);
      } else {
        // A write submission to an idle room can place other retained inputs and start a run.
        // During recovery, append directly as well so scheduling stays paused.
        await tx.appendEntry(conversation.id, entry);
      }
      tx.settleSubmission(id, { status: "unanswered", reason: "aborted" });
      return "cancelled";
    }, context);
  }

  historyAudience(id: ConversationId): ReadableConversation[] | undefined {
    const room = this.byConversation.get(id);
    if (!room) return;
    if (!this.current(room)) return [];
    return [{
      ref: "room:" + scopeKey(room.roomId, room.threadId).replace("/", ":thread:"),
      current: true,
      messageIds: roomHistoryIds,
      read: async () => this.store.window(room.roomId, Infinity, undefined, room.threadId)!,
    }];
  }

  /** A room or web room thread with the setting on. Its owner's other conversations can open there. */
  ownerHistoryOffered(id: ConversationId): boolean {
    const room = this.byConversation.get(id);
    return !!room && this.current(room) && this.opens(id) && this.store.ownerHistory(room.roomId);
  }

  /**
   * The room owner, when the running turn may read their direct chat and private threads. A turn that a channel
   * message started or joined may not: its answer can leave for that channel.
   */
  async ownerHistoryAccess(id: ConversationId): Promise<string | undefined> {
    const room = this.byConversation.get(id);
    if (!room || !this.ownerHistoryOffered(id)) return;
    const run = (await this.harness.snapshot(LiveDoc, id, context))?.run;
    if (!run || await this.channelTurn(room, await this.conversation(id), run)) return;
    // The setting can change during the reads above.
    return this.ownerHistoryOffered(id) ? this.store.room(room.roomId)?.ownerUserId : undefined;
  }

  private async channelTurn(room: RoomIdentity, conversation: Conversation, run: NonNullable<LiveState["run"]>): Promise<boolean> {
    if (run.first === undefined) return true;
    const starter = await this.runMessageId(room, conversation, run);
    if (starter !== undefined && this.fromChannel(room, starter)) return true;
    // Every input from the first one of the run is in this turn, also one that joined it or that a fallback repeats.
    const first = await conversation.commit(async (tx) => {
      let first = run.first!;
      const pending = new Set(run.inputs);
      for (const submissionId of pending) {
        for (const original of await fallbackOriginalInputs(tx, room.id, submissionId)) pending.add(original);
        const entry = (await tx.submission(submissionId))?.entry;
        if (entry !== undefined && entry < first) first = entry;
      }
      return first;
    }, context);
    let cursor: Cursor | undefined;
    do {
      const page = await conversation.entries({ order: "ascending", minEntryId: first }, 100, cursor, context);
      for (const entry of page.items) {
        if (!RoomInput.is(entry)) continue;
        const { firstSeq, lastSeq, anchor } = entry.data;
        const mentions = this.store.events(room.roomId, firstSeq - 1, lastSeq, room.threadId)
          .flatMap((row) => row.mentions?.includes(this.agentId) ? [row.id] : []);
        if ([...mentions, ...(anchor ? [anchor] : [])].some((id) => this.fromChannel(room, id))) return true;
      }
      cursor = page.next;
    } while (cursor !== undefined);
    return false;
  }

  private fromChannel(room: RoomIdentity, messageId: string): boolean {
    return !!this.store.mentionLog.starterOf(room.roomId, room.threadId, messageId)?.surface;
  }

  mayRun(id: ConversationId): boolean | undefined {
    const room = this.byConversation.get(id);
    return room && this.current(room) && this.host.active();
  }

  private current(room: RoomIdentity) {
    return matchesMembership(room, this.store.localMembership(room.roomId, this.agentId));
  }

  private async register(room: RoomIdentity) {
    this.byRoom.set(scopeKey(room.roomId, room.threadId), room);
    this.byConversation.set(room.id, room);
    if (room.threadId !== undefined) this.threads.add(room.id);
    await this.host.register(room.id, room.owner);
    return room;
  }

  async prepareRecovery(inspection: HarnessInspection) {
    const map = await this.harness.snapshot(RoomMap, context);
    for (const [key, { id, owner, roomId: threadRoomId, threadId }] of Object.entries(map?.conversations ?? {})) {
      const roomId = threadRoomId ?? key.slice("room:".length);
      const progress = await this.harness.snapshot(RoomProgress, id, context);
      await this.register({ id, roomId, threadId, owner, generation: progress?.generation ?? null, mirror: progress?.mirror });
    }
    for (const room of this.byConversation.values()) {
      const conversation = await this.conversation(room.id);
      if (this.current(room) && this.host.active()) {
        const progress = await this.harness.snapshot(RoomProgress, room.id, context);
        for (const { id } of progress?.pending ?? []) {
          if (this.store.hasEndedMention(room.roomId, this.agentId, id, room.threadId)) {
            await this.withdrawMention(conversation, id, this.store.openSubmissionMentions(room.roomId, this.agentId, id, room.threadId));
          }
        }
      }
      if (this.current(room) && this.host.active() &&
          inspection.submissions.some((item) => item.conversationId === room.id && item.type !== "write")) {
        try {
          await this.host.restore(conversation, room.mirror !== undefined);
        } catch (error) {
          if (this.current(room) && this.host.active()) throw error;
        }
      }
      if (!this.current(room) || !this.host.active()) {
        if (!this.current(room)) await this.fallbackPendingReports(conversation);
        await this.withdraw(conversation);
        // Conversation.abort() also resumes the harness. Mark stale work while
        // scheduling is paused so no pre-removal generation or tool can resume.
        for (const { record: task } of inspection.tasks) {
          if (task.conversationId === room.id) await this.harness.abortTask(task.id, context);
        }
        if (!this.current(room) && this.byRoom.get(scopeKey(room.roomId, room.threadId)) === room) await this.clearProgress(room, conversation);
      }
    }
  }

  resume() {
    const scopes = new Map<string, { roomId: string; threadId?: string }>();
    for (const { roomId, threadId } of this.byRoom.values()) scopes.set(scopeKey(roomId, threadId), { roomId, threadId });
    for (const { roomId } of this.store.roomsForAgent(this.agentId)) scopes.set(roomId, { roomId });
    // A mention can be waiting in a thread that has no conversation yet.
    for (const { roomId, threadId } of this.store.pendingThreads(this.agentId)) scopes.set(scopeKey(roomId, threadId), { roomId, threadId });
    for (const { roomId, threadId } of scopes.values()) this.wake(roomId, threadId);
  }

  wakeScopes(roomId: string) {
    const threads = new Set<string>();
    for (const room of this.byRoom.values()) if (room.roomId === roomId && room.threadId !== undefined) threads.add(room.threadId);
    for (const pending of this.store.pendingThreads(this.agentId)) if (pending.roomId === roomId) threads.add(pending.threadId);
    this.wake(roomId);
    for (const threadId of threads) this.wake(roomId, threadId);
  }

  wake(roomId: string, threadId?: string) {
    if (this.shutdown.signal.aborted) return;
    const key = scopeKey(roomId, threadId);
    const existing = this.work.get(key);
    if (existing) {
      existing.again = true;
      return;
    }
    const work = { again: false, done: undefined as Promise<void> | undefined };
    this.work.set(key, work);
    work.done = this.drain(roomId, threadId, work);
  }

  private async drain(roomId: string, threadId: string | undefined, work: { again: boolean }) {
    const key = scopeKey(roomId, threadId);
    try {
      do {
        work.again = false;
        let release: (() => void) | undefined;
        try {
          if (this.host.beforeFanout) {
            await this.host.beforeFanout({ roomId, threadId, agentId: this.agentId }, this.shutdown.signal);
          }
          if (this.maintenance) release = await this.maintenance.enter(this.shutdown.signal);
          if (this.shutdown.signal.aborted) return;
          if (threadId === undefined) {
            // Child threads and web room threads stop when their membership generation is gone.
            for (const thread of this.byConversation.values()) {
              if (thread.roomId !== roomId || thread === this.byRoom.get(roomId) ||
                  thread.generation === null || this.current(thread)) continue;
              await this.host.mutate(thread.id, async () => {
                const conversation = await this.conversation(thread.id);
                await this.fallbackPendingReports(conversation);
                await conversation.abort(context);
                await this.withdraw(conversation);
                thread.generation = null;
              });
            }
          }
          let room = this.byRoom.get(key);
          if (!room) {
            const membership = this.store.localMembership(roomId, this.agentId);
            if (!membership || !this.host.active()) return;
            // A thread conversation starts when this agent is first mentioned in it.
            if (threadId !== undefined && !this.store.hasThreadMention(threadId, this.agentId)) return;
            room = await this.open(membership, threadId);
          }
          const identity = room;
          await this.host.mutate(room.id, async () => {
            if (!this.shutdown.signal.aborted) await this.sync(identity);
          });
        } catch (error) {
          this.report(error, roomId);
        } finally {
          release?.();
        }
      } while (work.again && !this.shutdown.signal.aborted);
    } finally {
      this.work.delete(key);
    }
  }

  private async open({ roomId, ownerUserId: owner }: RoomMembership, threadId?: string) {
    const id = await this.harness.commit(async (tx) => {
      const map = await tx.doc(RoomMap);
      const key = threadId === undefined ? "room:" + roomId : "thread:" + threadId;
      const existing = map.conversations[key];
      if (existing) return existing.id;
      const created = await tx.createConversation({ ownership: { kind: "ownerless" } });
      map.conversations[key] = { id: created.id, owner, ...(threadId !== undefined && { roomId, threadId }) };
      return created.id;
    }, context);
    return this.byRoom.get(scopeKey(roomId, threadId)) ?? this.register({ id, roomId, threadId, owner, generation: null });
  }

  private async conversation(id: ConversationId) {
    const conversation = await this.harness.conversation(id, context);
    if (!conversation) throw new Error("Could not open Durable room conversation.");
    return conversation;
  }

  private async sync(room: RoomIdentity) {
    const conversation = await this.conversation(room.id);
    const membership = this.store.localMembership(room.roomId, this.agentId);
    if (!matchesMembership(room, membership)) {
      await this.invalidate(room, conversation);
      if (!membership || !this.host.active() || this.shutdown.signal.aborted) return;
      const current = this.store.localMembership(room.roomId, this.agentId);
      if (!current || current.generation !== membership.generation ||
          mirrorMembershipId(current) !== mirrorMembershipId(membership)) return;
      // A replica can lose its thread rows with its last mirror member. Seeding now would save the room position as the
      // thread cursor and skip a later mention, so wait for the thread rows: their arrival wakes this scope again.
      if (room.threadId !== undefined && !this.store.threadSource(room.roomId, room.threadId)) return;
      await this.seed(room, conversation, membership);
    }
    if (!this.current(room) || !this.host.active()) return;
    await this.watchRun(room, conversation);
    await this.publishSettlements(room, conversation);
    await this.continueKeptInputs(room, conversation);
    if (this.current(room) && this.host.active() && !this.shutdown.signal.aborted) {
      await this.deliver(room, conversation);
      await this.resumeRuns(room, conversation);
    }
  }

  /** Gives the agent the input that resumes a waiting run, after the answers that it waits for. */
  private async resumeRuns(room: RoomIdentity, conversation: Conversation) {
    const { roomId, threadId } = room;
    for (const resume of this.store.mentionLog.resumes(roomId, threadId, this.agentId)) {
      const delivered = (await this.harness.snapshot(RoomProgress, room.id, context))?.delivered ?? 0;
      if (delivered < resume.upTo) return;
      const configure = (await this.harness.snapshot(LiveDoc, room.id, context))?.run
        ? undefined : await this.host.configure(conversation, room.mirror !== undefined);
      const id = await conversation.commit(async (tx) => {
        const requestId = `room-resume:${scopeKey(roomId, threadId)}:${this.agentId}:${resume.messageId}`;
        if (await tx.submissionByRequest(room.id, requestId)) return;
        const { run } = await tx.doc(LiveDoc, room.id);
        if (!this.current(room) || !this.host.active() || run?.afterRun || (run && this.host.reviewWindowOpen(room.id))) return "later" as const;
        if (!run) {
          if (!configure) return "later" as const;
          await configure(tx);
        }
        const submissionId = await conversation.admit(tx, {
          type: "input", requestId, content: resume.text, whenBusy: "steer", onAbort: "keep",
          entry: { kind: RoomInput.kind, data: { roomId, firstSeq: resume.upTo + 1, lastSeq: resume.upTo, eventIds: [], mentioned: true, anchor: resume.anchor } },
        });
        (await tx.doc(RoomProgress, room.id)).pending.push({ id: submissionId, mentioned: true, mentionIds: [], resume: resume.messageId });
        return submissionId;
      }, context);
      if (id === "later") {
        this.waitForIdle(room, conversation);
        return;
      }
      this.store.mentionLog.resumeAdmitted(resume);
      if (id !== undefined) {
        this.waitForSettlement(room, id);
        this.wake(roomId, threadId);
      }
    }
  }

  private async watchRun(room: RoomIdentity, conversation: Conversation) {
    if (this.watches.has(room.id)) return;
    const generation = room.generation;
    const watch = await conversation.watch(context, { min: 1, max: 1 });
    this.watches.set(room.id, watch);
    let previous: { taskId: number; first?: EntryId } | undefined;
    let through: EntryId | null | undefined;
    const refresh = async (view: ConversationWatch["value"]) => {
      const observed = observeFeed(view);
      const run = observed.live?.run;
      if (through !== observed.through) {
        through = observed.through;
        this.wake(room.roomId, room.threadId);
      }
      if (run?.taskId === previous?.taskId && run?.first === previous?.first && run) return;
      previous = run;
      try {
        const runId = run && await runIdFor(this.harness, conversation, run);
        const messageId = run && await this.runMessageId(room, conversation, run);
        const author = messageId && this.store.mentionLog.starterOf(room.roomId, room.threadId, messageId);
        if (!this.shutdown.signal.aborted && room.generation === generation && this.current(room)) {
          this.store.setRun(room.roomId, this.agentId, runId && messageId && author && this.host.active()
            ? { runId, messageId, startedBy: { id: author.id, name: author.name } } : undefined, room.threadId);
        }
      } catch (error) {
        this.report(error, room.roomId);
      }
    };
    await refresh(watch.value);
    watch.start(async (call) => {
      if (call.kind === "value") await refresh(call.value);
    });
  }

  /**
   * The local member who wrote the message that started the running turn, with the full key of that message.
   * Nothing for a message of an agent or of a channel author, and in a room of a linked gateway.
   */
  async personStart(id: ConversationId): Promise<{ userId: string; startMessage: string } | undefined> {
    const room = this.byConversation.get(id);
    if (!room || this.store.room(room.roomId)?.hostPeer) return;
    const run = (await this.harness.snapshot(LiveDoc, id, context))?.run;
    if (!run) return;
    const messageId = await this.runMessageId(room, await this.conversation(id), run);
    const message = messageId ? this.store.mentionLog.message(room.roomId, room.threadId, messageId) : undefined;
    // A post of an agent has its agent ID, also when the log counts it for a member.
    if (!message || message.authorKind !== "user" || message.agentId || message.surface) return;
    return { userId: message.authorId, startMessage: JSON.stringify([room.roomId, room.threadId ?? null, message.id]) };
  }

  /** The local member who started the running turn. A member who joins it later does not count. */
  async requester(id: ConversationId): Promise<string | undefined> {
    const room = this.byConversation.get(id);
    // The user IDs of a mirror belong to the host gateway, so they never match a local account.
    if (!room || this.store.room(room.roomId)?.hostPeer) return;
    const run = (await this.harness.snapshot(LiveDoc, id, context))?.run;
    if (!run) return;
    const messageId = await this.runMessageId(room, await this.conversation(id), run);
    const author = messageId && this.store.mentionLog.starterOf(room.roomId, room.threadId, messageId);
    // A channel author has a channel ID, not an account ID.
    return author && !author.surface ? author.id : undefined;
  }

  private async runMessageId(room: RoomIdentity, conversation: Conversation, run: NonNullable<LiveState["run"]>) {
    if (run.first === undefined) return;
    const continuation = (await this.harness.snapshot(RoomProgress, room.id, context))?.continuation;
    if (continuation?.first !== run.first || continuation.afterTask >= run.taskId) return this.runAnchor(room, conversation, run.first);
    return continuation.messageId ?? this.runAnchor(room, conversation, continuation.after!, continuation.after);
  }

  private async runAnchor(room: RoomIdentity, conversation: Conversation, first: EntryId, skip?: EntryId) {
    let cursor: Cursor | undefined;
    do {
      const page = await conversation.entries({ order: "ascending", minEntryId: first }, 100, cursor, context);
      for (const entry of page.items) {
        if (entry.id === skip) continue;
        if (AssistantEntry.is(entry)) return;
        if (!RoomInput.is(entry)) continue;
        if (entry.data.anchor) return entry.data.anchor;
        if (entry.data.mentioned === undefined) {
          const { firstSeq, lastSeq } = entry.data;
          const prior = roomInput(this.store.events(room.roomId, firstSeq - 1, lastSeq, room.threadId), this.agentId);
          if (prior?.anchor) return prior.anchor;
        }
      }
      cursor = page.next;
    } while (cursor !== undefined);
  }

  private async continueKeptInputs(room: RoomIdentity, conversation: Conversation) {
    const { id } = conversation;
    const live = await this.harness.snapshot(LiveDoc, id, context);
    if (!this.mayRun(id)) return;
    if (live?.run) {
      if (live.run.afterRun || live.run.yield) this.waitForIdle(room, conversation);
      return;
    }
    // A run stopped after it answered leaves no failure record. A failure for
    // another reason keeps its queued context until the next mention.
    if (live?.runFailure && live.runFailure.reason !== "aborted") return;
    const inbox = await this.harness.snapshot(InboxDoc, id, context);
    const kept = answerSeekingInput(inbox?.items ?? []);
    if (!kept) return;
    const configure = await this.host.configure(conversation, kept.anchor === undefined && room.mirror !== undefined);
    const last = (await conversation.entries({ order: "descending" }, 1, undefined, context)).items[0]?.id;
    await conversation.commit(async (tx) => {
      const { run, runFailure } = await tx.doc(LiveDoc, id);
      if (run || (runFailure && runFailure.reason !== "aborted") || !this.mayRun(id)) return;
      const next = answerSeekingInput((await tx.doc(InboxDoc, id)).items);
      if (!next) return;
      await configure(tx);
      await continueStoppedRun(tx, conversation, next.id, runFailure);
      if (runFailure?.first !== undefined) {
        const progress = await tx.doc(RoomProgress, id);
        progress.continuation = { first: runFailure.first, afterTask: runFailure.taskId,
          ...(next.anchor !== undefined ? { messageId: next.anchor } : { after: last! }) };
      }
    }, context);
  }

  private async withdraw(conversation: Conversation) {
    const inbox = await this.harness.snapshot(InboxDoc, conversation.id, context);
    for (const item of inbox?.items ?? []) {
      if (item.mode !== "write") await (await this.harness.submission(item.id, context))?.abort(context);
    }
  }

  private async invalidate(room: RoomIdentity, conversation: Conversation) {
    room.generation = null;
    const watch = this.watches.get(room.id);
    this.watches.delete(room.id);
    await watch?.stop();
    await this.fallbackPendingReports(conversation);
    // Mark the run before withdrawing kept inputs, so the current generation
    // cannot place a queued steer during cleanup.
    await conversation.abort(context);
    await this.withdraw(conversation);
    await this.clearProgress(room, conversation);
  }

  private async fallbackPendingReports(conversation: Conversation) {
    const progress = await this.harness.snapshot(RoomProgress, conversation.id, context);
    for (const { report } of progress?.pending ?? []) {
      if (report) await this.host.fallbackReport(report, "agent membership changed");
    }
  }

  private async clearProgress(room: RoomIdentity, conversation: Conversation) {
    room.generation = null;
    delete room.mirror;
    await conversation.commit(async (tx) => {
      const progress = await tx.doc(RoomProgress, room.id);
      progress.published = (await tx.latestEntryId(room.id)) ?? null;
      progress.generation = null;
      delete progress.mirror;
      progress.pending = [];
      delete progress.continuation;
      // The next dispatch opens a fresh CLI session whose first input is the new RoomSeed, so inputs from before the
      // removal count as dispatched: the seed already carries them.
      const runtime = await tx.doc(RuntimeDoc, room.id);
      delete runtime.session;
      runtime.sessionMeta = {};
      const latest = await tx.latestEntryId(room.id);
      if (latest !== undefined) runtime.dispatched = latest;
    }, context);
  }

  private async seed(room: RoomIdentity, conversation: Conversation, membership: RoomMembership) {
    const { generation, joinSeq } = membership;
    const mirror = mirrorMembershipId(membership);
    const thread = room.threadId === undefined ? undefined : this.store.threadSource(room.roomId, room.threadId);
    // A thread starts with the room as it was at its fork point and reads its own log from the beginning.
    const seed = thread ? this.threadHandoff(room.roomId, thread) : this.handoff(room.roomId, joinSeq);
    await conversation.commit(async (tx) => {
      const progress = await tx.doc(RoomProgress, room.id);
      if (seed) await conversation.admit(tx, {
        type: "write", requestId: `room:${scopeKey(room.roomId, room.threadId)}:${this.agentId}:seed:${generation}${mirror ?? ""}`,
        entry: { kind: RoomSeed.kind, model: [{ role: "user", content: seed, timestamp: Date.now() }] },
      });
      progress.generation = generation;
      if (mirror) progress.mirror = mirror;
      progress.delivered = thread ? 0 : joinSeq;
    }, context);
    room.generation = generation;
    room.mirror = mirror;
  }

  private async deliver(room: RoomIdentity, conversation: Conversation) {
    let configure: ((tx: Tx) => Promise<void>) | undefined;
    let releaseCommit: (() => void) | undefined;
    const admit = () => conversation.commit(async (tx) => {
      const progress = await tx.doc(RoomProgress, room.id);
      const lastSeq = this.store.lastSeq(room.roomId, room.threadId);
      const membership = this.store.localMembership(room.roomId, this.agentId);
      if (!membership || !matchesMembership(room, membership)) return;
      if (room.threadId === undefined) this.store.consumeChannelInputs(membership, progress.delivered);
      if (lastSeq <= progress.delivered) return;
      const after = progress.delivered;
      const rows = this.store.events(room.roomId, after, lastSeq, room.threadId);
      // A mention that is not accepted or refused yet holds the batch: the decision wakes this scope again.
      if (rows.some((row) => row.mentionStates?.some((mention) => mention.agentId === this.agentId && mention.pending))) return;
      const batch = roomInput(rows, this.agentId);
      if (!batch) {
        progress.delivered = lastSeq;
        return;
      }
      const { anchor, content, eventIds, mentionIds } = batch;
      const mentioned = anchor !== undefined;
      const { run } = await tx.doc(LiveDoc, room.id);
      if (run && this.host.reviewWindowOpen(room.id)) return { window: true } as const;
      if (run?.afterRun && !mentioned) return { idle: true } as const;
      if (!run && !mentioned && (await tx.doc(InboxDoc, room.id)).items.some(({ mode }) => mode !== "write")) return;
      if (!this.current(room) || !this.host.active()) return;
      if (!run && mentioned) {
        if (!configure) return { configure: true } as const;
        await configure(tx);
      }
      if (!this.current(room)) return;
      // Bound channels stage inputs for the room log only.
      const stagedInputs = room.threadId === undefined ? this.store.channelInputs(membership, after, lastSeq) : [];
      const channelInputs = stagedInputs.filter(({ seq }) => mentionIds.includes("r_" + seq));
      const history = new Map(channelInputs.flatMap(({ seq, history }) => history === null ? [] : [[seq, history]]));
      const modelContent = history.size ? roomInput(rows, this.agentId, history)!.content : content;
      const data = { roomId: room.roomId, firstSeq: after + 1, lastSeq, eventIds, mentioned, ...(history.size ? { publicText: content } : {}), ...(anchor ? { anchor } : {}) };
      const requestId = `room:${scopeKey(room.roomId, room.threadId)}:${this.agentId}:${lastSeq}`;
      const entry = { kind: RoomInput.kind, data };
      const id = await conversation.admit(tx, mentioned || run
        ? { type: "input", requestId, content: modelContent, whenBusy: "steer", onAbort: "keep", entry }
        : { type: "write", requestId, entry: { ...entry, model: [{ role: "user", content, timestamp: Date.now() }] } });
      if (channelInputs.length) await this.host.enqueue(tx, room.id, id, channelInputs.map(({ route }) => route));
      await this.host.beforeCommit?.({ roomId: room.roomId, ...(room.threadId !== undefined && { threadId: room.threadId }), agentId: this.agentId, lastSeq }, this.shutdown.signal);
      // SQLite cascades may remove staging while the Durable transaction is open.
      if (this.shutdown.signal.aborted || !this.current(room) || !this.host.active() ||
          (channelInputs.length && stagedInputs.length !== this.store.channelInputs(membership, after, lastSeq).length)) {
        throw ROOM_BATCH_CHANGED;
      }
      if (channelInputs.length) releaseCommit = this.store.holdChannelCommit(room.roomId);
      // Retain the targets in the Durable commit so a restart can repair a missed room-store link.
      if (mentioned || run) progress.pending.push({ id, mentioned, mentionIds });
      progress.delivered = lastSeq;
      return { id, lastSeq, membership, mentionIds, input: Boolean(mentioned || run), idle: Boolean(run?.afterRun) };
    }, context).finally(() => {
      releaseCommit?.();
      releaseCommit = undefined;
    }).catch((error: unknown) => {
      if (error !== ROOM_BATCH_CHANGED) throw error;
      this.wake(room.roomId, room.threadId);
      return undefined;
    });

    let admitted = await admit();
    if (admitted?.configure) {
      configure = await this.host.configure(conversation);
      admitted = await admit();
    }
    if (admitted?.id !== undefined) {
      this.store.linkMentions(room.roomId, this.agentId, admitted.id, admitted.mentionIds, room.threadId);
      if (room.threadId === undefined) this.store.consumeChannelInputs(admitted.membership, admitted.lastSeq);
      await this.host.afterCommit?.({ roomId: room.roomId, ...(room.threadId !== undefined && { threadId: room.threadId }), agentId: this.agentId, lastSeq: admitted.lastSeq }, this.shutdown.signal);
      if (admitted.input) {
        this.waitForSettlement(room, admitted.id);
        this.wake(room.roomId, room.threadId);
      }
    }
    if (admitted?.idle) this.waitForIdle(room, conversation);
    if (admitted?.window) this.waitForReviewWindow(room, conversation);
  }

  async finishTurn(id: ConversationId) {
    const room = this.byConversation.get(id);
    if (!room || this.byRoom.get(scopeKey(room.roomId, room.threadId)) !== room || !this.current(room)) return;
    const conversation = await this.conversation(id);
    await conversation.commit(async (tx) => {
      const inbox = await tx.doc(InboxDoc, id);
      const progress = await tx.doc(RoomProgress, id);
      const contextOnly = new Set(progress.pending.filter(({ mentioned, report }) => !mentioned && !report).map(({ id }) => id));
      if (!this.current(room) || !inbox.items.some((item) => item.mode === "steer") ||
          inbox.items.some((item) => item.mode === "write"
            ? item.entry.kind !== RoomInput.kind || item.entry.head !== undefined
            : item.mode !== "steer" || !contextOnly.has(item.id))) return;

      // Pi consumes leftover steers at the final boundary and starts another
      // run. When none mentions the agent, retain their context at this safe
      // boundary, once, after the answer and before any later admission.
      const retained = new Set<SubmissionId>();
      for (const item of inbox.items) {
        if (item.mode === "write") {
          const entry = await tx.appendEntry(id, { ...item.entry, kind: RoomInput.kind });
          tx.placeSubmission(item.id, entry.id);
          continue;
        }
        if (!item.entry || typeof item.content !== "string") throw new Error("Invalid queued room entry.");
        await tx.appendEntry(id, {
          ...item.entry, model: [{ role: "user", content: item.content, timestamp: Date.now() }],
        });
        tx.settleSubmission(item.id, { status: "unanswered", reason: "aborted" });
        retained.add(item.id);
      }
      inbox.items = [];
      progress.pending = progress.pending.filter((item) => !retained.has(item.id));
    }, context);
  }

  private waitForSettlement(room: RoomIdentity, id: SubmissionId) {
    if (this.waiting.has(id) || this.shutdown.signal.aborted) return;
    this.waiting.add(id);
    void (async () => {
      const submission = await this.harness.submission(id, context);
      await submission?.wait(withAbortSignal(this.shutdown.signal, context));
      this.wake(room.roomId, room.threadId);
    })().catch((error: unknown) => this.report(error, room.roomId)).finally(() => { this.waiting.delete(id); });
  }

  private waitForIdle(room: RoomIdentity, conversation: Conversation) {
    if (this.waitingForIdle.has(room.id) || this.shutdown.signal.aborted) return;
    this.waitingForIdle.add(room.id);
    void conversation.waitForIdle(withAbortSignal(this.shutdown.signal, context))
      .then(() => {
        this.waitingForIdle.delete(room.id);
        this.wake(room.roomId, room.threadId);
      }, (error: unknown) => {
        this.waitingForIdle.delete(room.id);
        this.report(error, room.roomId);
      });
  }

  private waitForReviewWindow(room: RoomIdentity, conversation: Conversation) {
    if (this.waitingForWindow.has(room.id) || this.shutdown.signal.aborted) return;
    this.waitingForWindow.add(room.id);
    void this.host.waitForReviewWindow(conversation, withAbortSignal(this.shutdown.signal, context))
      .then(() => {
        this.waitingForWindow.delete(room.id);
        this.wake(room.roomId, room.threadId);
      }, (error: unknown) => {
        this.waitingForWindow.delete(room.id);
        this.report(error, room.roomId);
      });
  }

  private async appendReportRow(room: RoomIdentity, reports: RoomReport[], producer: string, text: string, metadata: AgentRoomAuthor) {
    const append = () => this.store.appendFromAgent(room.roomId, this.agentId, producer,
      { id: this.agentId, name: this.host.name() }, text, metadata, room.threadId);
    let refusal = reports.map((report) => this.reportRefusal(report)).find(Boolean);
    if (!refusal) {
      try {
        await append();
        return true;
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        switch (error.message) {
          case "Linked room membership is unavailable": refusal = "agent membership changed"; break;
          case "Linked room thread is unavailable": refusal = "thread is unavailable"; break;
          case "Linked room is archived": refusal = "room is archived"; break;
          case "Linked room thread is closed": refusal = "thread is closed"; break;
          default: throw error;
        }
      }
    }
    for (const report of reports) await this.host.fallbackReport(report, refusal);
    return false;
  }

  private async publishReportCard(room: RoomIdentity, conversation: Conversation,
    { report, id, cardRefused }: { report: RoomReport; id: SubmissionId; cardRefused?: true }) {
    if (cardRefused) return false;
    const { label, status, attempt, finishedAt, requestId } = report;
    const durationMs = Math.max(0, Date.parse(finishedAt ?? "") - Date.parse(attempt ?? "")) || 0;
    const verb = status === "done" ? "finished" : status === "error" ? "failed" : "was interrupted";
    const text = `Subagent ${label.replace(/[\r\n]+/g, " ")} ${verb} in ${Math.round(durationMs / 1000)} s.`;
    const key = createHash("sha256").update(requestId).digest("hex");
    const accepted = await this.appendReportRow(room, [report], `subagent-card:${this.agentId}:${key}`, text,
      { kind: "subagent", agentId: this.agentId, completion: { label, status, durationMs } });
    if (!accepted) await conversation.commit(async (tx) => {
      const item = (await tx.doc(RoomProgress, room.id)).pending.find((item) => item.id === id);
      if (item) item.cardRefused = true;
    }, context);
    return accepted;
  }

  private async publishSettlements(room: RoomIdentity, conversation: Conversation) {
    const progress = await this.harness.snapshot(RoomProgress, room.id, context);
    if (!progress?.pending.length) return;
    const records = await conversation.commit((tx) => Promise.all(progress.pending.map(async ({ id, mentionIds = [], stoppedRunId, report, cardRefused, resume }) =>
      ({ record: await tx.submission(id), mentionIds, stoppedRunId, report, cardRefused, resume }))), context);
    const finished = new Set<SubmissionId>();
    const answers = new Map<EntryId, { submissions: SubmissionId[]; mentionIds: string[]; resumed: string[]; reports: { id: SubmissionId; report: RoomReport; cardRefused?: true }[] }>();
    let published = progress.published;
    try {
      for (const { record, mentionIds, stoppedRunId, report, cardRefused, resume } of records) {
        if (!record || !this.current(room) || this.shutdown.signal.aborted) return;
        this.store.linkMentions(room.roomId, this.agentId, record.id, mentionIds, room.threadId);
        if (record.status === "queued" || record.status === "placed") {
          if (record.status === "placed") this.store.updateSubmissionMentions(room.roomId, this.agentId, record.id, "working", room.threadId);
          this.waitForSettlement(room, record.id);
          continue;
        }
        if (record.status === "unanswered") {
          if (report) await this.publishReportCard(room, conversation, { id: record.id, report, cardRefused });
          if (record.reason !== "aborted") {
            const text = await this.host.failure(conversation, record.id, record);
            if (mentionIds.length || resume !== undefined) {
              if (!this.current(room) || this.shutdown.signal.aborted) return;
              // The row goes first: its append changes the mentions to replied.
              try {
                await this.store.appendFromAgent(room.roomId, this.agentId, `agent-failure:${this.agentId}:${conversation.id}:${record.id}`,
                  { id: this.agentId, name: this.host.name() }, text,
                  { kind: "agent", agentId: this.agentId, replyTo: mentionIds, failed: true, ...(resume !== undefined && { resumed: [resume] }) }, room.threadId);
              } catch (error) {
                logError("Could not post the room failure row", error,
                  { roomId: room.roomId, agentId: this.agentId, submissionId: record.id });
                // The host did not take the row. The next connection sends it again.
                if (room.mirror !== undefined) continue;
              }
            }
          }
          this.store.updateSubmissionMentions(room.roomId, this.agentId, record.id, "ended", room.threadId, record.reason === "aborted" ? stoppedRunId : undefined);
          finished.add(record.id);
          continue;
        }
        if (record.type === "write" || (published !== null && record.answer <= published)) {
          finished.add(record.id);
          continue;
        }
        const answer = answers.get(record.answer) ?? { submissions: [], mentionIds: [], resumed: [], reports: [] };
        if (resume !== undefined) answer.resumed.push(resume);
        if (report) answer.reports.push({ id: record.id, report, cardRefused });
        answer.submissions.push(record.id);
        answer.mentionIds.push(...mentionIds);
        answers.set(record.answer, answer);
      }
      for (const [answerId, { submissions, mentionIds, resumed, reports }] of [...answers].sort(([a], [b]) => a - b)) {
        const answer = await this.host.answer(conversation, answerId);
        if (!this.current(room) || this.shutdown.signal.aborted) return;
        const reportOnly = reports.length > 0 && mentionIds.length === 0 && resumed.length === 0;
        let cardsAccepted = true;
        for (const report of reports) {
          if (!await this.publishReportCard(room, conversation, report)) cardsAccepted = false;
        }
        if (answer?.text) {
          const producer = `agent:${this.agentId}:${room.id}:${answerId}`;
          const ref = { conversationId: room.id, answerId, ...(answer.toolCalls && { toolCalls: answer.toolCalls }),
            ...(answer.hasTrace && { hasTrace: answer.hasTrace }) };
          if (reportOnly) {
            if (cardsAccepted) await this.appendReportRow(room, reports.map(({ report }) => report), producer, answer.text, { kind: "agent", agentId: this.agentId, ref, report: true });
          } else {
            if (!this.current(room) || this.shutdown.signal.aborted) return;
            await this.store.appendFromAgent(room.roomId, this.agentId, producer,
              { id: this.agentId, name: this.host.name() }, answer.text,
              { kind: "agent", agentId: this.agentId, ref, replyTo: mentionIds, ...(resumed.length && { resumed }) }, room.threadId);
          }
        } else {
          // A turn without an answer still ends the wait of its resume.
          if (resumed.length) await this.store.appendFromAgent(room.roomId, this.agentId, `agent:${this.agentId}:${room.id}:${answerId}`,
            { id: this.agentId, name: this.host.name() }, "NO_REPLY",
            { kind: "agent", agentId: this.agentId, replyTo: mentionIds, resumed }, room.threadId);
          for (const id of submissions) this.store.updateSubmissionMentions(room.roomId, this.agentId, id, "ended", room.threadId);
        }
        published = answerId;
        for (const id of submissions) finished.add(id);
      }
    } finally {
      if (finished.size) await conversation.commit(async (tx) => {
        const state = await tx.doc(RoomProgress, room.id);
        state.published = published;
        state.pending = state.pending.filter(({ id }) => !finished.has(id));
      }, context);
    }
    if (finished.size && (await this.harness.snapshot(LiveDoc, room.id, context))?.run?.afterRun) {
      this.waitForIdle(room, conversation);
    }
  }

  private report(error: unknown, roomId: string) {
    if (!this.shutdown.signal.aborted) logError("Could not deliver Durable room conversation", error, { roomId, agentId: this.agentId });
  }

  async close() {
    this.shutdown.abort();
    await Promise.all([...this.work.values()].map(({ done }) => done));
    await Promise.all([...this.watches.values()].map((watch) => watch.stop()));
  }
}
