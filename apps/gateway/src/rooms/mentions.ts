/**
 * Room mentions of agents: the one module between the room log and `AgentRunsService`. It accepts or refuses a
 * mention, connects it to a run, settles it and resumes the agent that waits.
 *
 * The room log is the queue. Each step reads the stored state and is safe to repeat, so a restart repeats it.
 */
import { roomMentionId, roomMentionTokens, agentRoomMentionTokens, type AgentRun, type FeedItem, type RoomMention, type RoomRunTrace } from "@mage/shared";
import { assertCliRuntimeRun, isCliRuntimeAgent } from "../agent-management/cli-runtimes.js";
import { envLimit } from "../config/limits.js";
import { getAgent, loadConfig } from "../config/index.js";
import type { AgentRunRecord, AgentRunsService } from "../durable/agent-runs.js";
import { hopLimitOf } from "../durable/hop-limit.js";
import { logError } from "../logging.js";
import { GROUP_DONE, GROUP_RESUMING, roomRunRowId, type MentionGroup, type MentionRow, type RoomResume, type RoomStop, type RunStarter } from "./mention-log.js";
import type { RoomPeerHub } from "./peer-hub.js";
import type { RoomStore } from "./store.js";

type Place = { roomId: string; threadId?: string };

/** What the module needs from the Durable hosts. */
export type RoomRunHosts = {
  /** Lets the conversation of a local agent read the room log and its resumes. */
  wake(agentId: string, roomId: string, threadId?: string): void;
  stopTurn(agentId: string, roomId: string, runId: string, threadId?: string): Promise<unknown>;
  cancelMention(agentId: string, roomId: string, messageId: string, threadId?: string): Promise<unknown>;
};

const offlineLimitMs = () => envLimit("MAGE_LINKED_RUN_OFFLINE_MS", 60 * 60_000);
const gatewayOf = (agentId: string) => agentId.slice(agentId.lastIndexOf("@") + 1);
const stopped = (by: string) => "stopped by " + by;
const isOpen = (mention: MentionRow) => mention.state === "received" || mention.state === "working";

export class RoomMentions {
  private readonly deciding = new Set<string>();
  private readonly offline = new Map<string, number>();
  private readonly sending = new Set<string>();
  private readonly started = Date.now();
  private readonly unsubscribes: (() => void)[];
  private scheduled?: NodeJS.Immediate;
  private readonly timer: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly rooms: RoomStore, private readonly runs: AgentRunsService,
    private readonly hub: RoomPeerHub, private readonly hosts: RoomRunHosts) {
    rooms.agentMentioned = (row, threadId) => this.decide(row.roomId, threadId, row.id);
    this.unsubscribes = [
      rooms.onEvent((event) => {
        if (event.type === "roomDeleted") this.runs.deleteRoom(event.roomId);
        else if (event.type === "agentRemoved") this.left(event.roomId, event.agentId);
        this.schedule();
      }),
      hub.onConnect((peer) => { this.offline.delete(peer.key); this.schedule(); }),
      hub.onDisconnect((peer) => { this.offline.set(peer.key, Date.now()); this.schedule(); }),
    ];
    this.timer = setInterval(() => this.schedule(), Math.max(50, Math.min(30_000, offlineLimitMs() / 4)));
    this.timer.unref();
  }

  /** Repairs after a restart: mentions without a decision, and groups and resumes that no event will bring back. */
  start() { this.schedule(); }

  close() {
    this.closed = true;
    clearImmediate(this.scheduled);
    clearInterval(this.timer);
    for (const unsubscribe of this.unsubscribes) unsubscribe();
  }

  private schedule() {
    if (this.closed || this.scheduled) return;
    this.scheduled = setImmediate(() => {
      this.scheduled = undefined;
      try { this.advance(); } catch (error) { logError("Could not advance room agent mentions", error); }
    });
  }

  private advance() {
    for (const { roomId, threadId, messageId } of this.rooms.mentionLog.pendingDecisions()) this.decide(roomId, threadId, messageId);
    for (const run of this.runs.openRoomRuns()) this.syncRun(run);
    for (const group of this.rooms.mentionLog.openGroups()) {
      if (group.waiting !== GROUP_RESUMING) this.advanceGroup(group);
    }
    for (const resume of this.rooms.mentionLog.allResumes()) this.dispatch(resume);
    for (const stop of this.rooms.mentionLog.stops()) void this.sendStop(stop);
  }

  /** Stops a borrowed agent, or withdraws its queued request. It stays stored until its gateway takes it. */
  private async sendStop(stop: RoomStop) {
    const { roomId, threadId, agentId, anchor } = stop;
    const member = this.rooms.membership(roomId, agentId);
    if (!member) return this.rooms.mentionLog.stopSent(stop);
    const key = JSON.stringify([roomId, threadId, agentId, anchor]);
    if (this.sending.has(key) || !this.rooms.present(member) || !this.rooms.linked) return;
    this.sending.add(key);
    try {
      // The turn can have started while the link was down, so ask which turn is live now. It names no message:
      // the room log says which run it is, and without a record it is the stopped one when no other run is live.
      const turn = await this.rooms.linked.command<RoomRunTrace | null | undefined>(member, { op: "room_run", threadId });
      const stopsTurn = !!turn && (turn.runId === stop.runId || anchor === (this.rooms.mentionLog.turnAnchor(roomId, threadId, agentId, turn.runId) ??
        this.rooms.liveRunAnchor(roomId, agentId, threadId) ?? anchor));
      const taken = stopsTurn
        ? (await this.hosts.stopTurn(agentId, roomId, turn.runId, threadId) as { status?: string } | undefined)?.status === "stopped"
        : await this.hosts.cancelMention(agentId, roomId, anchor, threadId) !== undefined;
      if (taken && !this.closed) this.rooms.mentionLog.stopSent(stop);
    } catch {
      // The next connection or tick sends it again.
    } finally {
      this.sending.delete(key);
    }
  }

  private borrowed(roomId: string, agentId: string) { return !!this.rooms.membership(roomId, agentId)?.peer; }

  /** When the gateway of a borrowed agent disconnected, while it still is. */
  offlineSince(roomId: string, agentId: string): number | undefined {
    const peer = this.rooms.membership(roomId, agentId)?.peer;
    if (!peer || this.hub.peers().some(({ key }) => key === peer)) return;
    return this.offline.get(peer) ?? this.started;
  }

  private decide(roomId: string, threadId: string | undefined, messageId: string) {
    for (const mention of this.rooms.mentionLog.mentionsOf(roomId, threadId, messageId)) {
      const key = JSON.stringify([roomId, threadId, messageId, mention.agentId]);
      if (mention.pending !== 1 || this.deciding.has(key)) continue;
      const message = this.rooms.mentionLog.message(roomId, threadId, messageId)!;
      const starter = this.rooms.mentionLog.starterOf(roomId, threadId, message.anchor!)!;
      const member = this.rooms.membership(roomId, mention.agentId);
      if (!member) continue;
      // A row means that the mention was accepted before the gateway stopped.
      if (this.runs.runById(roomRunRowId(roomId, threadId, messageId, mention.agentId))) {
        this.accept(mention, starter);
        continue;
      }
      if (mention.offline) {
        this.refuse(mention, "offline", `${gatewayOf(mention.agentId)} is offline. ${this.name(roomId, mention.agentId)} didn’t get this request.`);
        continue;
      }
      const agent = member.peer ? undefined : getAgent(mention.agentId);
      if (!agent || !loadConfig().extensions?.multiUser?.enabled || !isCliRuntimeAgent(agent)) {
        this.accept(mention, starter);
        continue;
      }
      this.deciding.add(key);
      // A channel author has no Mage account here, so the check fails closed.
      void assertCliRuntimeRun(agent, { actorKind: "user", actorUserId: starter.surface ? undefined : starter.id })
        .then(() => !starter.surface, () => false)
        .then((allowed) => {
          if (this.closed) return;
          if (allowed) this.accept(mention, starter);
          else this.refuse(mention, "not_allowed", `${starter.name} can’t use ${this.name(roomId, mention.agentId)}.`);
        })
        .catch((error: unknown) => logError("Could not decide a room mention", error, { roomId }))
        .finally(() => this.deciding.delete(key));
    }
  }

  private name(roomId: string, agentId: string) { return this.rooms.memberName(roomId, agentId); }

  private refuse(mention: MentionRow, reason: NonNullable<MentionRow["reason"]>, note: string) {
    this.rooms.mentionLog.update(mention, { state: "ended", reason, note, pending: 0 });
    this.rooms.mentionsChanged(mention.roomId, mention.threadId);
    this.wake(mention, mention.agentId);
  }

  private wake({ roomId, threadId }: Place, agentId: string) {
    if (this.rooms.localMembership(roomId, agentId)) this.hosts.wake(agentId, roomId, threadId);
  }

  /**
   * The text of a message as the title, request and task of a run show it. `mentionAt` is where it names
   * `askedAgentId` in place of its mention.
   */
  private shownText(roomId: string, text: string, byAgent: boolean, askedAgentId?: string): { text: string; mentionAt?: number } {
    const agents = this.rooms.memberships(roomId).map(({ agentId }) => agentId);
    let shown = "";
    let end = 0;
    let mentionAt: number | undefined;
    let atStart = false;
    for (const { agentId, index } of (byAgent ? agentRoomMentionTokens : roomMentionTokens)(text, agents)) {
      shown += text.slice(end, index);
      end = index + 1 + roomMentionId(agentId).length;
      if (index === 0) {
        atStart = true;
        continue;
      }
      if (agentId === askedAgentId) mentionAt ??= shown.length;
      shown += this.name(roomId, agentId);
    }
    shown += text.slice(end);
    if (atStart) {
      const trimmed = shown.replace(/^[\s,:]+/, "");
      if (mentionAt !== undefined) mentionAt -= shown.length - trimmed.length;
      shown = trimmed.replace(/^./u, (first) => first.toLocaleUpperCase());
    }
    return { text: shown, mentionAt };
  }

  /** Where the task of a stored room run names the asked agent. */
  taskMentionAt(run: AgentRunRecord, roomId: string, threadId?: string): number | undefined {
    const message = this.rooms.mentionLog.message(roomId, threadId, run.messageId!);
    return message && this.shownText(roomId, message.text, true, run.askedAgentId).mentionAt;
  }

  private accept(mention: MentionRow, starter: RunStarter) {
    const { roomId, threadId, messageId, agentId } = mention;
    const log = this.rooms.mentionLog;
    const id = roomRunRowId(roomId, threadId, messageId, agentId);
    const message = log.message(roomId, threadId, messageId)!;
    const author = message.agentId!;
    const anchor = log.message(roomId, threadId, message.anchor!)!;
    // The run of the author: a stored run when an agent mention started it.
    const parent = anchor.authorKind === "agent" ? this.runs.runById(roomRunRowId(roomId, threadId, anchor.id, author)) : undefined;
    if (!this.runs.runById(id)) {
      const request = this.shownText(roomId, anchor.text, false).text;
      const conversation = parent ? this.runs.conversationById(parent.conversationId)! : this.runs.roomConversation({
        key: JSON.stringify(["room", roomId, threadId ?? null, anchor.id, author]), actingUser: starter.id, firstAgentId: author,
        roomId, threadId, request, requestId: anchor.id, requestedAt: anchor.timestamp, userName: starter.name, userSurface: starter.surface,
      });
      const inserted = this.runs.insertRoomRun({
        id, conversationId: conversation.id, parentRunId: parent?.id ?? null, callerAgentId: author, askedAgentId: agentId,
        askedName: this.name(roomId, agentId), callerName: this.name(roomId, author), askedRole: getAgent(agentId)?.role,
        sessionKey: threadId === undefined ? "room:" + roomId : `room:${roomId}/${threadId}`, requestId: id, toolCallId: "",
        task: this.shownText(roomId, message.text, true).text, messageId,
      });
      if (!inserted) {
        const limit = hopLimitOf(conversation);
        this.refuse(mention, "hop_limit",
          `${this.name(roomId, author)} and ${this.name(roomId, agentId)} used all ${limit} hops in this conversation.`);
        return;
      }
    }
    log.update(mention, { pending: 0 });
    this.wake(mention, agentId);
    this.rooms.mentionsChanged(roomId, threadId);
  }

  /** Brings a stored run in line with its mention. The room settles these runs, never the session check. */
  private syncRun(run: AgentRunRecord) {
    const conversation = this.runs.conversationById(run.conversationId)!;
    const { roomId, threadId } = conversation as Place;
    const log = this.rooms.mentionLog;
    const mention = log.mention(threadId, roomId, run.messageId!, run.askedAgentId);
    if (!mention || mention.pending === 1) return;
    if (mention.anchor && mention.anchor !== mention.messageId) {
      this.runs.settleRoomRun(run.id, { roomRole: "joined", status: "done" });
      return;
    }
    const roomRole = mention.anchor ? "run" as const : undefined;
    const state = this.runState(mention, roomId, threadId);
    const ownOutcome = mention.outcome?.startsWith("stopped by ") || mention.outcome?.startsWith("failed: ");
    // A mention that ends before a turn took it in makes no run.
    const settledRole = ownOutcome ? roomRole : mention.state === "replied" ? "run"
      : mention.state === "ended" && !mention.anchor ? "joined" : roomRole;
    this.runs.settleRoomRun(run.id, { roomRole: settledRole, ...state });
  }

  /** The state of the run that the mention started, as the room log tells it. */
  private runState(mention: MentionRow, roomId: string, threadId: string | undefined):
    Pick<AgentRunRecord, "status" | "reply" | "error" | "stoppedByLabel"> {
    const log = this.rooms.mentionLog;
    const { agentId, outcome } = mention;
    if (outcome?.startsWith("stopped by ")) return { status: "stopped", stoppedByLabel: outcome.slice("stopped by ".length) };
    if (outcome?.startsWith("failed: ")) return { status: "failed", error: outcome.slice("failed: ".length) };
    if (mention.state === "replied") {
      return { status: "done", reply: mention.replyId ? log.message(roomId, threadId, mention.replyId)?.text : undefined };
    }
    if (mention.state === "ended") return { status: "stopped" };
    if (outcome === "offline") return { status: "failed", error: `${gatewayOf(agentId)} is offline` };
    const current = this.rooms.currentRun(roomId, agentId, threadId);
    const waiting = current?.messageId !== mention.messageId && log.openGroupsOf(roomId, threadId, agentId).length > 0;
    return { status: waiting ? "waiting" : "working" };
  }

  /** The run that the message of a member started. No row stores it. */
  firstRun(roomId: string, threadId: string | undefined, agentId: string, anchor: string) {
    const mention = this.rooms.mentionLog.mention(threadId, roomId, anchor, agentId);
    if (!mention) return;
    const state = this.runState(mention, roomId, threadId);
    const live = state.status === "working" || state.status === "waiting";
    return { ...state, waitingFor: live ? this.waitingFor(roomId, threadId, agentId) : [] };
  }

  private offlineTooLong(roomId: string, agentId: string) {
    const member = this.rooms.membership(roomId, agentId);
    if (!member?.peer || this.hub.peers().some(({ key }) => key === member.peer)) return false;
    return Date.now() - (this.offline.get(member.peer) ?? this.started) >= offlineLimitMs();
  }

  private advanceGroup(group: MentionGroup) {
    const { roomId, threadId, messageId, agentId, anchor } = group;
    const log = this.rooms.mentionLog;
    if (!this.rooms.membership(roomId, agentId)) {
      log.setGroup(group, GROUP_DONE);
      return;
    }
    const mentions = log.mentionsOf(roomId, threadId, messageId);
    for (const mention of mentions) {
      if (isOpen(mention) && !mention.outcome && this.offlineTooLong(roomId, mention.agentId)) {
        mention.outcome = "offline";
        log.update(mention, { outcome: "offline" });
      }
    }
    if (mentions.some((mention) => isOpen(mention) && mention.outcome !== "offline")) return;
    if (group.notice && mentions.every((mention) => mention.reason)) {
      if (log.closeGroup(group)) this.rooms.mentionsChanged(roomId, threadId);
      return;
    }
    log.addResume({ roomId, threadId, agentId, messageId, anchor, text: this.resumeText(group, mentions),
      upTo: this.rooms.lastSeq(roomId, threadId) });
    log.setGroup(group, GROUP_RESUMING);
    this.schedule();
  }

  private resumeText(group: MentionGroup, mentions: MentionRow[]) {
    const { roomId, threadId, messageId, agentId, starter } = group;
    const rows = mentions.map((mention) => this.runs.runById(roomRunRowId(roomId, threadId, messageId, mention.agentId)));
    const row = rows.find((run) => !!run);
    const conversation = row && this.runs.conversationById(row.conversationId);
    const limit = hopLimitOf(conversation);
    const lines = mentions.map((mention) => {
      const name = this.name(roomId, mention.agentId);
      if (mention.reason === "offline") return `- ${name}: did not start. ${gatewayOf(mention.agentId)} is offline.`;
      if (mention.reason === "not_allowed") return `- ${name}: did not start. ${starter.name} can't use ${name}.`;
      if (mention.reason === "hop_limit") {
        return `- ${name}: did not start. You used all ${limit} hops with ${name}. Answer with what you have and say what is missing.`;
      }
      if (mention.outcome === "offline") return `- ${name}: ${gatewayOf(mention.agentId)} is offline`;
      if (mention.outcome?.startsWith("stopped by ")) return `- ${name}: ${mention.outcome}`;
      if (mention.outcome) return `- ${name}: ${mention.outcome}`;
      return `- ${name}: answered`;
    });
    const hops = conversation ? this.runs.hopsOf(conversation, agentId) : { limit, pairs: [] };
    const asked = new Set(rows.flatMap((run) => run ? [run.askedName] : []));
    return [
      "[from Mage]",
      "The agents that you mentioned in this room are done. Their messages are above.",
      ...lines,
      ...hops.pairs.filter(({ name }) => asked.has(name)).map(({ name, hop }) => `You and ${name}: hop ${hop} of ${limit}.`),
      "Write a message if you have something to add or to finish. If not, reply with exactly NO_REPLY.",
    ].join("\n");
  }

  private dispatch(resume: RoomResume) {
    const member = this.rooms.membership(resume.roomId, resume.agentId);
    if (!member) return;
    if (!member.peer) {
      this.hosts.wake(resume.agentId, resume.roomId, resume.threadId);
      return;
    }
    const key = JSON.stringify([resume.roomId, resume.threadId, resume.messageId]);
    if (this.sending.has(key) || !this.rooms.present(member) || !this.rooms.linked) return;
    this.sending.add(key);
    void this.rooms.linked.command(member, {
      op: "room_resume", threadId: resume.threadId, messageId: resume.messageId, anchor: resume.anchor, text: resume.text, upTo: resume.upTo,
    }).then(() => { if (!this.closed) this.rooms.mentionLog.resumeAdmitted(resume); })
      // The next connection or tick sends it again.
      .catch(() => {})
      .finally(() => this.sending.delete(key));
  }

  /** Nobody resumes an agent that left. The store already failed the mentions of it. */
  private left(roomId: string, agentId: string) {
    const log = this.rooms.mentionLog;
    for (const group of log.openGroups()) {
      if (group.roomId !== roomId || group.agentId !== agentId) continue;
      log.setGroup(group, GROUP_DONE);
      log.dropResumes(roomId, group.threadId, agentId);
    }
  }

  /** The run of a turn ID, or the run of the live turn. */
  runAnchorOf(roomId: string, agentId: string, threadId: string | undefined, runId: string | undefined): string | undefined {
    const current = this.rooms.currentRun(roomId, agentId, threadId);
    // The room log still has the run of a borrowed agent whose gateway disconnected.
    const live = this.rooms.liveRunAnchor(roomId, agentId, threadId);
    if (runId === undefined || current?.runId === runId) return current?.messageId ?? live;
    const anchor = this.rooms.mentionLog.turnAnchor(roomId, threadId, agentId, runId);
    // Only a live run: an earlier run of the agent is over.
    if (anchor && (current?.messageId === anchor || live === anchor)) return anchor;
  }

  /** The member who started the conversation, and the room owner. */
  mayStop(roomId: string, threadId: string | undefined, anchor: string, userId: string): boolean {
    const starter = this.rooms.mentionLog.starterOf(roomId, threadId, anchor);
    return this.rooms.roleOf(roomId, userId) === "owner" || (!!starter && !starter.surface && starter.id === userId);
  }

  /** Stops a run and all runs below it. The stopped agent is not resumed. */
  async stop(roomId: string, threadId: string | undefined, agentId: string, anchor: string, by: string): Promise<void> {
    const log = this.rooms.mentionLog;
    for (const group of log.openGroupsOf(roomId, threadId, agentId)) {
      if (group.anchor === anchor) log.setGroup(group, GROUP_DONE);
    }
    log.dropResumes(roomId, threadId, agentId, anchor);
    const start = log.mention(threadId, roomId, anchor, agentId);
    if (start && isOpen(start)) log.update(start, { outcome: stopped(by), anchor });
    // Each agent that asked for something that this turn took in learns who stopped it.
    const taken = log.takenBy(roomId, threadId, agentId, anchor);
    for (const mention of taken) log.update(mention, { outcome: stopped(by) });
    const current = this.rooms.currentRun(roomId, agentId, threadId);
    const stopping: Promise<unknown>[] = [];
    if (this.borrowed(roomId, agentId)) {
      const request = { roomId, threadId, agentId, anchor, runId: current?.runId ?? log.lastTurn(roomId, threadId, agentId, anchor) };
      log.addStop(request);
      stopping.push(this.sendStop(request));
    } else if (current?.messageId === anchor) stopping.push(this.hosts.stopTurn(agentId, roomId, current.runId, threadId));
    // A run that ended, for example because its agent left the room, can have runs below it that still work.
    const stopBelow = (callerId: string, callerAnchor: string) => {
      for (const message of log.runMessages(roomId, threadId, callerId, callerAnchor)) {
        for (const mention of log.mentionsOf(roomId, threadId, message.id)) {
          // A mention that joined another run has no messages under its own ID, so this stays in owned runs.
          if (!isOpen(mention)) stopBelow(mention.agentId, message.id);
          else if (mention.anchor === message.id || log.openGroupsOf(roomId, threadId, mention.agentId)[0]?.anchor === message.id) {
            stopping.push(this.stop(roomId, threadId, mention.agentId, message.id, by));
          } else if (mention.state === "received") {
            log.update(mention, { outcome: stopped(by) });
            if (this.borrowed(roomId, mention.agentId)) {
              const request = { roomId, threadId, agentId: mention.agentId, anchor: message.id };
              log.addStop(request);
              stopping.push(this.sendStop(request));
            } else stopping.push(this.hosts.cancelMention(mention.agentId, roomId, message.id, threadId));
          }
        }
      }
    };
    stopBelow(agentId, anchor);
    await Promise.all(stopping);
    const after = log.mention(threadId, roomId, anchor, agentId);
    // The stopped turn can settle later, so keep its ID here: the run detail needs it.
    if (after && isOpen(after)) log.update(after, { state: "ended", ...(current?.messageId === anchor && { runId: current.runId }) });
    // The gateway of a borrowed agent can be offline, so no turn settles the mentions that joined this one.
    for (const { messageId } of taken) {
      const joined = log.mention(threadId, roomId, messageId, agentId);
      if (joined && isOpen(joined)) log.update(joined, { state: "ended" });
    }
    this.rooms.mentionsChanged(roomId, threadId);
  }

  /** Records who stopped a queued mention that a member cancelled. */
  cancelled(roomId: string, threadId: string | undefined, messageId: string, agentId: string, by: string) {
    const mention = this.rooms.mentionLog.mention(threadId, roomId, messageId, agentId);
    if (mention) this.rooms.mentionLog.update(mention, { outcome: stopped(by) });
    this.schedule();
  }

  /** The run that took a mention in, when it is an agent run that lists show. */
  private agentRunOf(roomId: string, threadId: string | undefined, messageId: string, agentId: string): string | undefined {
    const anchor = this.rooms.mentionLog.mention(threadId, roomId, messageId, agentId)?.anchor;
    const run = anchor === undefined ? undefined : this.runs.runById(roomRunRowId(roomId, threadId, anchor, agentId));
    return run && run.roomRole !== "joined" ? run.id : undefined;
  }

  /** The agents that the run of this agent waits for, each one once. */
  private waitingFor(roomId: string, threadId: string | undefined, agentId: string): NonNullable<AgentRun["waitingFor"]> {
    const log = this.rooms.mentionLog;
    const waited = new Map<string, NonNullable<AgentRun["waitingFor"]>[number]>();
    for (const group of log.openGroupsOf(roomId, threadId, agentId)) {
      for (const mention of log.mentionsOf(roomId, threadId, group.messageId).filter(isOpen)) {
        if (waited.get(mention.agentId)?.runId) continue;
        const runId = this.agentRunOf(roomId, threadId, group.messageId, mention.agentId);
        waited.set(mention.agentId, { agentId: mention.agentId, name: this.name(roomId, mention.agentId), ...(runId && { runId }) });
      }
    }
    return [...waited.values()];
  }

  /** Adds to each mention the live state of the run that took it in, and the stored run that the panel opens. */
  decorate(items: FeedItem[], roomId: string, threadId?: string): FeedItem[] {
    return items.map((item) => {
      if ((item.role !== "user" && item.role !== "assistant") || !item.mentions?.length) return item;
      return { ...item, mentions: item.mentions.map((mention) => this.decorateMention(mention, item.id, roomId, threadId)) };
    });
  }

  private decorateMention(mention: RoomMention, messageId: string, roomId: string, threadId?: string): RoomMention {
    const log = this.rooms.mentionLog;
    const stored = log.mention(threadId, roomId, messageId, mention.agentId);
    const anchor = stored?.anchor;
    if (mention.notStarted) return mention;
    const agentRunId = this.agentRunOf(roomId, threadId, messageId, mention.agentId);
    const starterOfRequest = mention.state === "received" && !this.rooms.room(roomId)?.hostPeer &&
      log.message(roomId, threadId, messageId)?.authorKind === "agent" ? log.starterOf(roomId, threadId, messageId) : undefined;
    const linked = {
      ...(agentRunId && { agentRunId }),
      ...(starterOfRequest && !starterOfRequest.surface && { cancelBy: starterOfRequest.id }),
    };
    const member = this.rooms.membership(roomId, mention.agentId);
    const offline = !!member?.peer && !this.hub.peers().some(({ key }) => key === member.peer);
    const current = this.rooms.currentRun(roomId, mention.agentId, threadId);
    const running = anchor !== undefined && current?.messageId === anchor;
    const waiting = anchor !== undefined && log.openGroupsOf(roomId, threadId, mention.agentId)[0]?.anchor === anchor;
    if (!running && !waiting && !(offline && mention.state === "working")) return { ...mention, ...linked };
    const starter = log.starterOf(roomId, threadId, anchor ?? messageId)!;
    const startedBy = { id: starter.id, name: starter.name };
    const runId = current && running ? current.runId : log.lastTurn(roomId, threadId, mention.agentId, anchor ?? messageId);
    const waitingFor = this.waitingFor(roomId, threadId, mention.agentId).map(({ agentId, name }) => ({ agentId, name }));
    return { ...mention, ...linked, live: {
      status: running || !waiting ? "working" : "waiting", startedBy, ...(runId && { runId }),
      ...(!running && waiting && { waitingFor }), ...(offline && { offline: true as const }),
    } };
  }

  /** The waiting list of a stored room run. A run that a member started has no `runId`. */
  storedWaitingFor(run: AgentRunRecord, roomId: string, threadId?: string): NonNullable<AgentRun["waitingFor"]> {
    return this.waitingFor(roomId, threadId, run.askedAgentId);
  }
}
