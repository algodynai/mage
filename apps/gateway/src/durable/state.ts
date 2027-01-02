import type { AgentReport, AgentReportRequest, Answered } from "@mage/shared";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc, defineEntry, type ConversationId, type EntryId, type SubmissionId, type TaskId } from "@earendil-works/pi-durable";
import type { ChannelActor, ChannelMessage, ChannelPlaceKind, ChannelIngress, ChannelRoute, FileAttachment, McpAppViewReference, RunFailureKind, FailureMeta, StoredInTurnMode, SubagentReportInput, FeedTrigger } from "@mage/shared";
import type { WebSender } from "./contract.js";

export type StoredAgentReports = { conversationId: string; reports: AgentReport[]; request?: AgentReportRequest };
export type StoredSubagentReport = Pick<SubagentReportInput, "label" | "runId" | "attempt" | "status" | "error" | "instruction" | "output">;

type WebInput = {
  timestamp: number;
  sender: WebSender;
  surface?: "web";
  route: { surface: "web"; user: string };
  text: string;
  attachments?: { filename: string; mimeType: FileAttachment["mimeType"]; fileId?: string }[];
  inTurn?: StoredInTurnMode;
  subagent?: StoredSubagentReport;
  agentReports?: StoredAgentReports;
  extension?: true;
  /** The agent that passed an extension input on, and the name of the person. */
  agent?: { id: string; for?: string };
  /** Set when a trigger sent an extension input. */
  trigger?: FeedTrigger;
};
type ChannelEntry = Pick<WebInput, "timestamp" | "text" | "attachments"> & {
  surface: ChannelActor["surface"];
  actor: ChannelActor;
  owner?: string;
  route: ChannelRoute;
};

export type BackgroundChild = {
  id: ConversationId;
  owner?: string;
  teamParent?: string;
  name: string;
  kind: "job" | "webhook" | "agent";
  /** The team owner of an agent run that a team job or webhook asked for. */
  teamOwner?: string;
  /** The `Schedule` of a job run, as JSON. */
  schedule?: string;
  /** A job run with no digest in Main and no source for the memory keeper. */
  noTrace?: boolean;
  /** The agent that asked, for an agent run. */
  caller?: string;
  createdAt?: number;
};

export type TeamParent = {
  id: ConversationId;
  name: string;
  kind: BackgroundChild["kind"];
};

export type SharedParent = {
  id: ConversationId;
  kind: ChannelPlaceKind;
  ingress: ChannelIngress;
  firstMessage: ChannelMessage;
  lastThreadDigest?: string;
  archived?: boolean;
};

export type SharedParentRef = { key: string; id: ConversationId };

export type MainIdentityMap = {
  conversations: Record<string, number>;
  children?: Record<string, BackgroundChild>;
  parents?: Record<string, SharedParent>;
  teamParents?: Record<string, TeamParent>;
};

// Durable stores persist these identifiers across upgrades.
export const MainMap = defineDoc<MainIdentityMap>({
  kind: "yoplai.main",
  version: 1,
  scope: "session",
  initial: () => ({ conversations: {} }),
  checkpointWhen: (_state, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

export type StoredInput = WebInput | ChannelEntry;
export const InputEntry = defineEntry<StoredInput>("yoplai.web-input");
export const RoomInput = defineEntry<{ roomId: string; firstSeq: number; lastSeq: number; eventIds: string[]; publicText?: string; mentioned?: boolean; anchor?: string }>("yoplai.room-input");
export const ChildSeedEntry = defineEntry("yoplai.child-seed");
export const ChildInputEntry = defineEntry<{
  timestamp: number;
  text: string;
  surface: BackgroundChild["kind"];
  name: string;
  owner?: string;
  deliveryId?: string;
  /** The reports that woke a job or webhook run. */
  agentReports?: StoredAgentReports;
}>("yoplai.child-input");
export const ChildDigestEntry = defineEntry<{
  timestamp: number;
  text: string;
  excerpt?: string;
  surface: "job" | "webhook";
  name: string;
  key: string;
  status: "done" | "unanswered" | "aborted";
}>("yoplai.child-digest");
export type FailureNoteData = { submissionId: SubmissionId; kind: RunFailureKind; accessError?: string; userMessage?: string } & Pick<FailureMeta, "page" | "subscription">;
export const FailureNoteEntry = defineEntry<FailureNoteData>("yoplai.failure-note");

export const RUNTIME_API = "yoplai-runtime";
export type RuntimeToolView = {
  id: string;
  name: string;
  arguments: JsonValue;
  view?: McpAppViewReference;
  timestamp: number;
  endedAt?: number;
  outputPreview?: string;
  /** Set on native calls. A call that got no result is settled, not failed. */
  isError?: boolean;
  interrupted?: true;
  /** Stored for the record; display rows are flat. */
  parentToolCallId?: string;
  /** Thinking blocks before the call. Entries without it (views only) project first. */
  afterThinking?: number;
};
/** Narration that came before the final answer. Placed like a tool row. */
export type RuntimeTextView = { type: "text"; text: string; afterThinking: number };
export type RuntimeRow = RuntimeToolView | RuntimeTextView;
export const isRuntimeText = (row: RuntimeRow): row is RuntimeTextView => "type" in row;
export const RuntimeToolsEntry = defineEntry<RuntimeRow[]>("yoplai.runtime-tools");
type RuntimeRoundIdentity = { task: TaskId; timestamp: number; provider: string; model: string };
export type RuntimeStoppedData = RuntimeRoundIdentity & { rows: RuntimeRow[] };
export type FinishedRuntimeRound = RuntimeRoundIdentity & { entryId: EntryId };
export const RuntimeStoppedEntry = defineEntry<RuntimeStoppedData>("yoplai.runtime-stopped");
/** Passive marker: the CLI session was renewed. `firstKept` is the first input the new session received. */
export const SessionRenewedEntry = defineEntry<{ firstKept: EntryId; timestamp: number; indexed?: number }>("yoplai.session-renewed");

export const AbortedRuns = defineDoc<{ byFirst: Record<string, number[]> }>({
  kind: "yoplai.aborted-runs",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ byFirst: {} }),
  checkpointWhen: (_state, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

export const StoppedRoomRuns = defineDoc<{ runs: Record<string, { first: EntryId; through: EntryId; afterTask?: number; finishedRuntime?: FinishedRuntimeRound }> }>({
  kind: "mage.stopped-room-runs",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ runs: {} }),
  checkpointWhen: (_state, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

export type ReviewDecision = { state: "stream" | "held" | "approved" | "rejected"; hint?: string; digest?: string; answeredAt?: number; hiddenTools?: string[]; by?: string; unavailable?: true };

export const ReviewDoc = defineDoc<{
  byTask: Record<string, ReviewDecision>;
  rewriteFor?: number;
}>({
  kind: "yoplai.reply-review",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ byTask: {} }),
  checkpointWhen: (_state, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/** The saved answers and their send requests, by reply ID. A thread has the answers that existed where it starts. */
export const AnsweredDoc = defineDoc<{ byReply: Record<string, Answered>; sends: Record<string, string> }>({
  kind: "mage.answered",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ byReply: {}, sends: {} }),
  checkpointWhen: (_state, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/** What the thread list needs from the history. A record that has one needs no history read. */
export type ThreadSummary = {
  /** The first line of the first own user message. Set one time. */
  title?: string;
  /** The last own message, else the forked message, else empty. */
  preview: string;
  /** The time of the last own message. */
  messageAt?: number;
};

export type ThreadRecord = {
  conversationId: ConversationId;
  owner: string;
  createdAt: number;
  tabOrder?: number;
  surfaceKey?: string;
  parent?: SharedParentRef;
  roomId?: string;
  membershipGeneration?: number;
  lastActivityAt?: number;
  title?: string;
  dashboardId?: string;
  /** The extension that created the thread. Only it reads the history through its context. */
  ownerExtension?: string;
  /** In no list and no activity. It still opens by ID for its owner. */
  hidden?: boolean;
  forkedAt?: EntryId;
  forkedFrom?: string;
  generation: number;
  closed: boolean;
  deletedAt?: number;
  seeded?: boolean;
  digestedGeneration?: number;
  /** The generation for which the agent asked to close its own thread. A reopen makes it stale. */
  closeRequest?: number;
  /** The reason of that request. */
  closeReason?: string;
  /** Set when the agent closed the thread. A reopen raises the generation, so it is then stale. */
  agentClose?: { reason: string; at: number; generation: number };
  summary?: ThreadSummary;
};

export function closeRequested(thread: ThreadRecord) {
  return thread.closeRequest === thread.generation;
}

export function isPrivateThread(thread: ThreadRecord | undefined, owner: string): thread is ThreadRecord {
  return thread?.owner === owner && !thread.roomId && !thread.parent && thread.deletedAt === undefined;
}

export type GroupDigestLink = {
  ingress: ChannelIngress;
  threadId: string;
  generation: number;
  title: string;
  note: string;
};

export const ThreadMap = defineDoc<{
  threads: Record<string, ThreadRecord>;
  channelCursors?: Record<string, ChannelMessage>;
  groupLinks?: Record<string, GroupDigestLink>;
}>({
  kind: "yoplai.threads",
  version: 1,
  scope: "session",
  initial: () => ({ threads: {} }),
  checkpointWhen: (_state, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

export const ThreadSeedEntry = defineEntry("yoplai.thread-seed");
export type ThreadNoteData = {
  timestamp: number;
  threadKey?: string;
  threadId?: string;
  title: string;
  note: string;
  surface?: ChannelActor["surface"];
  group?: boolean;
};

export const ThreadNoteEntry = defineEntry<ThreadNoteData>("yoplai.thread-note");
