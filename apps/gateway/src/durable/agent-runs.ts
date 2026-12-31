import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { activityLiveLabel, stepLabel, type ActivityStep } from "@mage/shared/activity-summary";
import type { ToolLabelTemplates } from "@mage/shared/tool-labels";
import { DURABLE_MAIN_SESSION_ID, isPiSdk, type AgentConversationTimeline, type AgentConfig, type GatewayConfig, type AgentConversationSource, type AgentReport, type RoomRunTrace, type AgentRunFile, type AgentRunDetail } from "@mage/shared";
import { assertCliRuntimeRun, isCliRuntimeAgent } from "../agent-management/cli-runtimes.js";
import { envLimit } from "../config/limits.js";
import { getAgent, loadConfig } from "../config/index.js";
import { durableAgentEligible, durableModeFor } from "../durable-mode/resolve.js";
import { ATTACHMENTS_ONLY } from "./feed-projection.js";
import { readToolLabels } from "../maintenance/tool-labels.js";
import { allItems, cutTimelineBars, firstAgentTimes, isLive, roomFirstTimes, unknownBars, type TimelineSpan, type TimelineStep, type TimelineWait } from "./timeline-bars.js";
import { requireActorExecution, userMayReadTeamRuns } from "../extensions/runtime.js";
import { teamRunAgent, teamRunOwner } from "./team-run-owner.js";
import { agentConversationsOn, hopLines, hopLimitOf, type AgentHops } from "./hop-limit.js";
import { deliverRunFiles, discardRunFiles, parseRunFiles, removeRunFiles, runFileList, snapshotRunFiles, toPublicRunFiles, type RunFile, type RunFileSource } from "./run-files.js";

export type AgentRunStatus = "working" | "waiting" | "done" | "failed" | "stopped";

export type AgentRunRecord = {
  id: string; conversationId: string; parentRunId: string | null; resumes?: string;
  callerAgentId: string; callerGateway?: string; askedAgentId: string; askedGateway?: string;
  sessionKey: string; requestId: string; toolCallId: string; task: string; status: AgentRunStatus;
  startedAt: number; endedAt?: number; reply?: string; error?: string; stoppedBy?: string;
  /** The name that a linked gateway gave for who stopped the run. It is never a local ID. */
  stoppedByLabel?: string;
  /** JSON list of runs that a linked run handed off and still waits for. */
  owedRunIds?: string;
  hop: number; firstEntry?: number; answerEntry?: number;
  /** The turn that started the run. Absent for runs from before reports: they are never reported. */
  turnKey?: string;
  /** Link that runs the run. Absent: it runs here. `askedGateway` is then the name of that gateway. */
  askedPeer?: string;
  /** Link where the caller lives. Absent: it lives here. An agent is its ID plus this link. */
  callerPeer?: string;
  askedName?: string; askedRole?: string; askedAvatar?: string; callerName?: string;
  /** 1: the linked gateway did not give the final state of this run. */
  openRemote?: number;
  /** Who stopped the run, while the linked gateway does not know it. */
  stopPending?: string | null;
  /** 1: the linked gateway has the run. */
  acked?: number;
  /** 1: the caller does not wait for this run in its turn. */
  handedOff?: number;
  /** 1: a tool call already gave the final result to the caller. */
  collected?: number;
  /** 1: a request that the user of a linked computer did not allow. It is not a run, and no list or panel shows it. */
  asking?: number;
  /** JSON lists of `RunFile`: the files of the request, and the files of the reply. */
  files?: string;
  replyFiles?: string;
  /** A request whose files are copied to the other gateway. 2: the commit of the last file is sent. */
  copying?: number;
  /** 1: the linked caller can receive reply files. */
  callerFiles?: number;
  /**
   * For a room mention. "run": the mention started a run. "joined": it joined one, so this row only holds a hop.
   * Absent with `messageId`: not known yet. Only a "run" row shows.
   */
  roomRole?: "run" | "joined";
  /** The room message with the mention. */
  messageId?: string;
};

/** The chat of this computer where the user answers the requests of one conversation of a linked gateway. */
export type LinkedChat = { agentId: string; chat: string };

/** The runs that one turn started, until the caller has their reports. */
export type AgentRunGroup = {
  turnKey: string; conversationId: string; callerAgentId: string; parentRunId?: string | null;
  /** "main", "thread:<id>" or the session key of an agent run. */
  callerRef: string;
  turnOver: number; delivered: number;
  /** The request ID of the delivered report. */
  reportRequest?: string;
};

export type AgentReportDelivery = {
  owner: string; ref: string; requestId: string; text: string; reports: AgentReport[];
  conversationId: string; request?: { id: string; text: string };
  /** Checked at admission: a stop can drop the group while the delivery waits. */
  due: () => boolean;
};

/** "busy" is tried again soon. "unavailable" is tried again at the next gateway start. */
export type AgentReportAdmission =
  | { state: "busy" | "unavailable" }
  | { state: "admitted"; settled?: Promise<AgentChildOutcome> };

export type AgentConversationRecord = {
  id: string; actingUser: string; firstAgentId: string; originAgentId: string; originGateway?: string;
  /** "main" or "thread:<id>". */
  originConversation: string;
  request: string; startedAt: number; turnKey: string;
  /** The hop limit of the home gateway, for a conversation of a linked gateway. */
  hopLimit?: number;
  /** Feed id of the user message of the request. */
  requestId?: string;
  /**
   * Stored, so that search and paging run in SQL. It is the thread title when the thread has one.
   * Empty without a request text: the title then comes from the first run that the viewer can see.
   */
  title?: string;
  threadTitle?: string;
  /** JSON `AgentConversationSource`, when a job or a webhook started the conversation. */
  source?: string;
  /** 1 on a linked gateway, when a job or a webhook started the conversation on its own gateway. */
  background?: number;
  /** Where the request message came from. */
  surface?: "web" | "slack" | "mattermost" | "discord";
  /** Request ID of the admission that started the turn of the request. */
  turnRequest?: string;
  /** Set by Stop conversation. A stopped conversation takes no new run. */
  stoppedAt?: number;
  stoppedBy?: string;
  /** Set for a room conversation. Access to the room then decides who sees it, not `actingUser`. */
  roomId?: string;
  threadId?: string;
  userName?: string;
  userSurface?: string;
};

/** One turn of the first agent in the chat where the conversation started. */
export type ChatTurn = {
  /** The admission of the turn. */
  requestId: string;
  startedAt: number;
  /** The part of a live turn that is not in `items` yet. */
  live?: RoomRunTrace["live"];
  state: "live" | "done" | "failed" | "stopped";
  reply?: string;
  endedAt?: number;
  items: RoomRunTrace["items"];
};

/** A message that the asking agent added to a live run. `id` is also the request ID of its input. */
export type AgentRunAddition = {
  id: string; runId: string; text: string; sentAt: number;
  /** The input that the run followed before this one. */
  previousRequestId: string;
  /** 1: no final answer yet. */
  open?: number | null;
  /** 1: the user of the linked computer did not answer yet. */
  waits?: number | null;
  place?: AdditionPlace | null;
  /** Why it did not arrive on a linked gateway. */
  error?: string | null;
  /** When a linked gateway said that its agent got it. */
  readAt?: number | null;
};

/** Where an addition goes: into the current work, or into a turn after the current one. */
export type AdditionPlace = "next_step" | "after_turn";

/** The part of the first agent in a conversation. The gateway stores no run for it. */
export type FirstAgentPart = {
  status: AgentRunStatus;
  reply?: string;
  endedAt?: number;
  steps: RoomRunTrace["items"];
  /** Its own live runs that the viewer can see. */
  waitingFor: AgentRunRecord[];
  /** False: the chat cannot be read, so there are no steps and no reply. */
  readable: boolean;
  turns: ChatTurn[];
};

export type AgentConversationView = ConversationEntry & { first: FirstAgentPart };

export type AgentConversationFacts = { id: string; startedAt: number; endedAt?: number; agents: number; working: number; runs: number };

export type ConversationPageQuery = {
  /** An agent ID as the API gives it, asking or asked. */
  agent?: string;
  q?: string;
  limit: number;
  /** A position from `parsePagePosition`. */
  before?: PagePosition;
  /** The rooms that the viewer can open. */
  rooms?: string[];
  /** Only conversations that started on this gateway. */
  here?: boolean;
};

export type PagePosition = { time: number; id: string };

export function parsePagePosition(cursor: string): PagePosition | undefined {
  const match = /^(\d+)_([\w-]+)$/.exec(cursor);
  return match ? { time: Number(match[1]), id: match[2]! } : undefined;
}

const pageCursor = ({ time, id }: PagePosition) => `${time}_${id}`;

export type ConversationEntry = {
  conversation: AgentConversationRecord;
  /** Visible runs, oldest first. `parentRunId` is the nearest visible parent. */
  runs: AgentRunRecord[];
  endedAt?: number;
};

export type AgentRef = { agentId: string; name: string; localId?: string; avatar?: string; gateway?: string; working?: true };

export type AgentRunOverview = {
  counts: { conversations: number; agents: number };
  agents: AgentRef[];
  live: string[];
  /** The local agents that the viewer can use. It changes when the visible runs can change for that reason. */
  access: string;
  next?: string;
};

/** Empty when the request has only files. */
function requestWords(request: string): string {
  return ATTACHMENTS_ONLY.test(request.trim()) ? "" : request.trim();
}

/** The first sentence of the text, on one line, at most 80 characters. */
function conversationTitle(text: string): string {
  const line = text.trim().replace(/\s+/g, " ");
  const sentence = /^.*?[.!?](?= |$)/.exec(line)?.[0] ?? line;
  const characters = Array.from(sentence);
  if (characters.length <= 80) return sentence;
  const cut = characters.slice(0, 80).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : characters.slice(0, 79).join("")).trimEnd()}…`;
}

/** `needsApproval`: the user of its computer must allow each request. */
export type AskableAgent = { id: string; name: string; role?: string; avatar?: string; gateway?: string; needsApproval?: true };

export type LinkedAgent = AskableAgent & { gateway: string; rawId: string; peer: string; files?: true };

/** A file as one gateway announces it to the other. */
export type WireFile = { fileId: string; name: string; size: number };

export type RemoteStart = {
  runId: string; conversationId: string; agent: string; message: string; callerId: string; callerName: string;
  resumes?: string; hop: number; hopLimit: number;
  /** The call of `ask_agent` that asks. */
  toolCallId?: string;
  /** The run that asks. */
  parentRunId?: string;
  /** The nearest run above the new run that the receiving gateway asked for. */
  viaRunId?: string;
  files?: WireFile[];
  /** The asking gateway can receive reply files. */
  takesFiles?: true;
  /** A job or a webhook started the conversation, so no run in it can wait for a later delivery. */
  background?: true;
};

/** The link that carries a request. `name` is the gateway name of its agents, and `userId` is the user who owns the runs. */
export type AgentRunPeer = { key: string; userId: string; name: string };

export type AgentRunAcceptance = { ok: true } | { refused: true } | { error: string };

/** `handed_off`: the run waits after its turn for the reports of runs that it handed off. */
export type RunWait = { startedAt: number; endedAt?: number; runIds: string[]; handed_off?: true };

/** The steps and files of a run, as the gateway that runs it last gave them. */
export type KeptSteps = {
  steps: Pick<RoomRunTrace, "items" | "live">; files?: AgentRunFile[]; replyFiles?: AgentRunFile[]; fullView: boolean;
};

export type RemoteRun = {
  id: string; parentRunId: string | null; resumes?: string; callerAgentId: string; callerName: string;
  askedAgentId: string; askedName: string; askedRole?: string; askedAvatar?: string; toolCallId: string; task: string;
  status: AgentRunStatus; startedAt: number; endedAt?: number; hop: number; error?: string; stoppedBy?: string;
  reply?: string; files?: WireFile[]; owed: string[]; waits: RunWait[];
  /** The accepted additions. The top run has no texts, as it has no task. */
  additions?: { id: string; text?: string; sentAt: number; readAt?: number }[];
};

/** What the service needs from the gateway links. */
export interface LinkedAgentLinks {
  list(owner: string): Promise<LinkedAgent[]>;
  /** The linked gateway of this user that an ID such as `pom@ridge` names. */
  gatewayOf(owner: string, wireId: string): { gateway: string; connected: boolean } | undefined;
  /** A turn with a device turn token started a conversation here. */
  chat(owner: string, conversationId: string, turnToken: string): void;
  /** True while a request below the run waits for the answer of the user of this computer. */
  needsOk(runId: string): boolean;
  /** True while an addition to this run waits for the answer of the user of this computer. */
  additionWaits(runId: string): boolean;
  /** A run reached its end. */
  ended(runId: string): void;
  connected(peer: string): boolean;
  offlineSince(peer: string): number | undefined;
  fits(start: RemoteStart): boolean;
  /** Reads the steps of a linked run and keeps them. Does nothing while its gateway cannot be asked. */
  readSteps(runId: string): Promise<void>;
  start(peer: string, start: RemoteStart): Promise<{ state: "ok" | "refused" | "no-answer" | "pending" } | { state: "failed" | "denied"; error: string }>;
  /** Sends a stored stop and reads the state of the run again. */
  sync(runId: string): Promise<void>;
  /** A run changed here. Its caller can be on a linked gateway. */
  changed(peer: string, runId: string): void;
  /** True when the gateway of this link takes additions to its runs. */
  takesAdditions(peer: string): boolean;
  fitsAddition(add: RemoteAddition): boolean;
  /** Stores the addition with `store`, in the queue of its run, and sends it. Undefined: `store` returned false. */
  add(peer: string, add: RemoteAddition, store: () => boolean): Promise<AdditionAnswer | undefined>;
}

/** An addition as one gateway sends it to the other. */
export type RemoteAddition = { runId: string; additionId: string; callerId: string; message: string };

/** `no-answer`: the link gave none, so the addition stays open. */
export type AdditionAnswer = { state: "accepted"; addition: AdditionPlace } | { state: "ended" } | { state: "refused" } | { state: "no-answer" } |
  { state: "waiting" } | { state: "failed"; error: string };

/** The answer to an addition that this gateway takes. */
export type PeerAdditionAnswer = { addition: AdditionPlace } | { ended: true } | { refused: true } | { error: string };

export type AgentChildOutcome =
  | { state: "done"; reply: string; answerEntry?: number }
  | { state: "failed"; error: string }
  /** `unread`: an addition that was withdrawn before the agent got it. It says nothing about the run. */
  | { state: "stopped"; unread?: true };

const unread = (outcome: AgentChildOutcome | "live" | undefined) => typeof outcome === "object" && outcome.state === "stopped" && !!outcome.unread;

export interface AgentRunTargetHost {
  agentTurnLive(ref: string, owner: string, turnKey: string): Promise<boolean>;
  deliverAgentReport(delivery: AgentReportDelivery): Promise<AgentReportAdmission>;
  runAgentMessage(input: { sessionKey: string; owner: string; callerAgentId: string; name: string; text: string; requestId: string }):
    Promise<{ settled: Promise<AgentChildOutcome>; firstEntry?: number }>;
  stopAgentSession(sessionKey: string): Promise<void>;
  /** The conversation files session that takes the reply files for the thread `ref`. Throws when the thread is refused. */
  replyFilesSession(ref: string): Promise<string>;
  /**
   * Adds a message to the session of an agent run. `idle`: the run waits after its turn, so the message starts one.
   * Undefined: there is no live turn that could take it.
   */
  addAgentMessage(input: { sessionKey: string; owner: string; name: string; text: string; requestId: string; idle: boolean;
    /** Runs before the commit of the input, so that the place is stored whenever the input is. */
    placed?: (addition: AdditionPlace) => void }):
    Promise<{ addition: AdditionPlace; settled: Promise<AgentChildOutcome> } | undefined>;
  /** Withdraws the queued additions when no turn can take them. True: the agent never got the addition of `requestId`. */
  withdrawAgentAdditions(sessionKey: string, requestId: string): Promise<boolean>;
  /** When each addition got its place in the conversation. One without a place has no time. */
  agentAdditionReads(sessionKey: string, requestIds: string[]): Promise<Record<string, number>>;
  agentSessionOutcome(sessionKey: string, requestId: string): Promise<AgentChildOutcome | "live" | undefined>;
  watchAgentSession(sessionKey: string, requestId: string): Promise<AgentChildOutcome>;
  /** `requestId` finds the first entry when `firstEntry` is absent. */
  agentRunTrace(sessionKey: string, firstEntry?: number, throughEntry?: number, requestId?: string):
    Promise<{ items: RoomRunTrace["items"]; live: RoomRunTrace["live"] }>;
  /** The turns of these admissions, in their order. Undefined: the owner cannot read the chat. */
  chatTurns(ref: string, owner: string, requestIds: string[]): Promise<ChatTurn[] | undefined>;
  /** Stops the live turn of the chat, when one of these admissions started it. */
  stopChatTurn(ref: string, owner: string, requestIds: string[]): Promise<void>;
  /** The other messages of the user in the chat that started a turn of their own. Only their times. */
  chatAsides(ref: string, owner: string, from: number, to: number, requestIds: string[]):
    Promise<{ startedAt: number; endedAt?: number }[]>;
}

export function askAgentWaitMs(): number {
  return envLimit("MAGE_ASK_AGENT_WAIT_MS", 45_000);
}

export function localGatewayName(): string {
  return os.hostname().replace(/\.local$/, "");
}

/** Only the suffix of this gateway selects a local agent. Other suffixed names stay unknown. */
function resolveAskedAgent(name: string): { targetId: string; askedGateway?: string } {
  const at = name.lastIndexOf("@");
  const prefix = name.slice(0, at), suffix = name.slice(at + 1);
  if (!getAgent(name) && at > 0 && suffix === localGatewayName() && getAgent(prefix)) {
    return { targetId: prefix, askedGateway: suffix };
  }
  return { targetId: name };
}

const CONVERSATIONS_OFF = "Agent Conversations is off on this gateway. Answer without the other agent.";
/** What an agent of a linked gateway reads. */
export const CONVERSATIONS_OFF_ELSEWHERE = "Agent Conversations is off on the other gateway. Go on without this agent.";
const LIVE = "status IN ('working','waiting')";
const INTERRUPTED = "Interrupted by a gateway restart";
const POLL_MS = 250;
const ADDITION_READ_POLL_MS = 500;
const UNCONFIRMED = "It could not be confirmed.";
// About one minute of polls, so a short error does not end a run.
const DELIVERY_ERROR_LIMIT = 240;

const wireWait = ({ startedAt, endedAt, runIds, handed_off }: RunWait): RunWait => ({ startedAt, endedAt, runIds, handed_off });

const RUN_COLUMNS: Record<keyof AgentRunRecord, string> = {
  id: "id", conversationId: "conversation_id", parentRunId: "parent_run_id", resumes: "resumes",
  callerAgentId: "caller_agent", callerGateway: "caller_gateway", askedAgentId: "asked_agent", askedGateway: "asked_gateway",
  sessionKey: "session_key", requestId: "request_id", toolCallId: "tool_call_id", task: "task", status: "status",
  startedAt: "started_at", endedAt: "ended_at", reply: "reply", error: "error", stoppedBy: "stopped_by",
  stoppedByLabel: "stopped_by_label", owedRunIds: "owed_run_ids",
  hop: "hop", firstEntry: "first_entry", answerEntry: "answer_entry",
  turnKey: "turn_key", handedOff: "handed_off", collected: "collected", asking: "asking",
  askedPeer: "asked_peer", callerPeer: "caller_peer", askedName: "asked_name", askedRole: "asked_role",
  roomRole: "room_role", messageId: "message_id",
  askedAvatar: "asked_avatar", callerName: "caller_name", files: "files", replyFiles: "reply_files", copying: "copying", callerFiles: "caller_files", openRemote: "open_remote", stopPending: "stop_pending", acked: "acked",
};
const CONVERSATION_COLUMNS: Record<keyof AgentConversationRecord, string> = {
  id: "id", actingUser: "acting_user", firstAgentId: "first_agent", originAgentId: "origin_agent",
  originGateway: "origin_gateway", originConversation: "origin_conversation", request: "request",
  startedAt: "started_at", turnKey: "turn_key", requestId: "request_id", hopLimit: "hop_limit",
  title: "title", threadTitle: "thread_title", source: "source", background: "background", surface: "surface", turnRequest: "turn_request",
  stoppedAt: "stopped_at", stoppedBy: "stopped_by", roomId: "room_id", threadId: "thread_id", userName: "user_name", userSurface: "user_surface",
};
const GROUP_COLUMNS: Record<keyof AgentRunGroup, string> = {
  turnKey: "turn_key", conversationId: "conversation_id", callerAgentId: "caller_agent", parentRunId: "parent_run_id",
  callerRef: "caller_ref", turnOver: "turn_over", delivered: "delivered", reportRequest: "report_request",
};

const select = (columns: Record<string, string>, table: string) =>
  Object.entries(columns).map(([key, column]) => `${table}.${column} AS ${key}`).join(", ");
/** Wire IDs, as `askedAgentWireId` and `callerAgentWireId` give them. */
const ASKED_WIRE = "CASE WHEN runs.asked_peer IS NULL THEN runs.asked_agent ELSE runs.asked_agent || '@' || runs.asked_gateway END";
const CALLER_WIRE = "CASE WHEN runs.caller_peer IS NULL THEN runs.caller_agent ELSE runs.caller_agent || '@' || runs.caller_gateway END";
/**
 * A run that the viewer can see: the asked agent is linked, or the viewer can use it. A request is not a run.
 * A room run is visible with its room: `VISIBLE_RUNS` selects the rooms of the viewer.
 */
const VISIBLE = "(runs.asking IS NOT 1 AND CASE WHEN runs.message_id IS NULL THEN runs.asked_peer IS NOT NULL OR runs.asked_agent IN (SELECT value FROM json_each(@visible)) ELSE runs.room_role IS 'run' END)";
/** A chat conversation belongs to its user, or to its team. A room conversation belongs to who can open the room now. */
const OWNED = "CASE WHEN conversations.room_id IS NULL THEN conversations.acting_user IN (SELECT value FROM json_each(@users)) ELSE conversations.room_id IN (SELECT value FROM json_each(@rooms)) END";
/** The stored title, or else the title from the first visible run. A hidden task must not show or match. */
const SHOWN_TITLE = `COALESCE(NULLIF(conversations.title, ''), title_of((SELECT runs.task FROM runs
  WHERE runs.conversation_id = conversations.id AND ${VISIBLE} ORDER BY runs.started_at, runs.rowid LIMIT 1)))`;
const VISIBLE_RUNS = `FROM runs JOIN conversations ON conversations.id = runs.conversation_id
  WHERE ${OWNED} AND ${VISIBLE} AND (@here = 0 OR conversations.origin_gateway IS NULL)`;
const MATCHES = `((@agent IS NULL OR ${ASKED_WIRE} = @agent OR ${CALLER_WIRE} = @agent) AND (@q IS NULL
  OR instr(fold(runs.task), @q) OR instr(fold(${SHOWN_TITLE}), @q)
  OR (runs.asked_peer IS NULL AND runs.asked_agent IN (SELECT value FROM json_each(@named)))
  OR (runs.caller_peer IS NULL AND runs.caller_agent IN (SELECT value FROM json_each(@named)))
  OR instr(fold(runs.asked_name), @q) OR instr(fold(runs.caller_name), @q)))`;

/** `named` are the local agents whose name contains `q`. Their names are in the config, not here. */
type PageFilter = { users: string; visible: string; rooms: string; agent: string | null; q: string | null; named: string; here: number };

const fold = (text: string) => text.toLocaleLowerCase();

const RUN_SELECT = `SELECT ${select(RUN_COLUMNS, "runs")} FROM runs`;
const CONVERSATION_SELECT = `SELECT ${select(CONVERSATION_COLUMNS, "conversations")} FROM conversations`;

/** SQLite NULL means "absent" for every optional field. parentRunId stays null. */
function record<T>(row: unknown): T {
  return Object.fromEntries(Object.entries(row as Record<string, unknown>)
    .filter(([key, value]) => value !== null || key === "parentRunId")) as T;
}

/**
 * `ask_agent` calls name agents, tasks and replies. A call stays only when its run is visible,
 * and a `list` result keeps only the visible runs.
 */
/** The part of a settled or live step that can name an agent. */
type StepItem = Pick<ChatTurn["items"][number], "toolCalls" | "parts">;

function visibleAskCalls<T extends StepItem>(items: T[], startedRuns: Map<string, string>,
  visibleRun: (runId: string | undefined) => boolean): T[] {
  const parsed = (text: string | undefined) => {
    try {
      return JSON.parse(text ?? "") as { runId?: string; items?: { runId: string }[] } | null;
    } catch {
      return null;
    }
  };
  const shown = <C extends ChatTurn["items"][number]["toolCalls"][number]>(call: C): C | undefined => {
    if (!call.name.endsWith("ask_agent")) return call;
    const args = call.arguments as { action?: string; runId?: string } | undefined;
    const result = parsed(call.result?.text);
    if (args?.action === "list") {
      if (!call.result) return call;
      // A result that cannot be read can name anybody, so it goes away.
      return { ...call, result: result?.items && { ...call.result, text: JSON.stringify({ items: result.items.filter((run) => visibleRun(run.runId)) }) } };
    }
    const runId = startedRuns.get(call.id) ?? result?.runId ?? args?.runId;
    return visibleRun(runId) ? call : undefined;
  };
  return items.map((item) => {
    const toolCalls = item.toolCalls.flatMap((call) => shown(call) ?? []);
    const parts = item.parts?.flatMap((part): NonNullable<typeof item.parts> => {
      if (part.type !== "tool") return [part];
      const call = shown(part.call);
      return call ? [{ ...part, call }] : [];
    });
    return { ...item, toolCalls, toolCallCount: toolCalls.length, ...(parts && { parts }) };
  });
}

const ENDED_TRACE_LIMIT = 500;

/** The tool steps with their times, and the words of the run detail for each. */
function timelineSteps(items: StepItem[], templates: ToolLabelTemplates): TimelineStep[] {
  return items.flatMap((item) => {
    const parts = item.parts ?? item.toolCalls.map((call) => ({ type: "tool" as const, call }));
    return parts.flatMap((part, index) => {
      if (part.type !== "tool" || part.call.startedAt === undefined) return [];
      const previous = parts[index - 1];
      return [{
        startedAt: part.call.startedAt, endedAt: part.call.endedAt, ask: part.call.name.endsWith("ask_agent"),
        label: stepLabel(part.call, previous?.type === "thinking" ? previous.thinking : undefined, templates),
      }];
    });
  });
}

/**
 * The text of the live line of the run detail. The label of a call that is not stored yet can name a hidden agent, and
 * there is no call to check. So `pending` is true only when no agent is hidden from the viewer.
 */
function timelineLiveLabel(live: StepItem & { activity?: string } | undefined, templates: ToolLabelTemplates, pending: boolean): string {
  const parts = live?.parts ?? live?.toolCalls.map((call) => ({ type: "tool" as const, call })) ?? [];
  return activityLiveLabel(parts.flatMap((part, index): ActivityStep[] => part.type === "tool" ? [{ ...part.call, type: "tool" }]
    : part.type === "thinking" ? [{ type: "thinking", content: part.thinking, active: index === parts.length - 1 }] : []), pending ? live?.activity : undefined, { templates });
}

export class AgentRunStore {
  private readonly db: Database.Database;

  constructor(home: string) {
    fs.mkdirSync(home, { recursive: true });
    this.db = new Database(path.join(home, "agent-runs.sqlite"));
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, acting_user TEXT NOT NULL, first_agent TEXT NOT NULL, origin_agent TEXT NOT NULL,
        origin_gateway TEXT, origin_conversation TEXT NOT NULL, request TEXT NOT NULL, started_at INTEGER NOT NULL,
        turn_key TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, parent_run_id TEXT, resumes TEXT,
        caller_agent TEXT NOT NULL, caller_gateway TEXT, asked_agent TEXT NOT NULL, asked_gateway TEXT,
        session_key TEXT NOT NULL, request_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, task TEXT NOT NULL,
        status TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, reply TEXT, error TEXT, stopped_by TEXT,
        hop INTEGER NOT NULL, first_entry INTEGER, answer_entry INTEGER
      );
      CREATE INDEX IF NOT EXISTS runs_conversation ON runs (conversation_id);
      CREATE INDEX IF NOT EXISTS runs_session ON runs (session_key);
      CREATE INDEX IF NOT EXISTS runs_parent ON runs (parent_run_id);
      CREATE TABLE IF NOT EXISTS additions (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, text TEXT NOT NULL, sent_at INTEGER NOT NULL,
        previous_request_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS waits (
        id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER,
        run_ids TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS report_groups (
        turn_key TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, caller_agent TEXT NOT NULL, parent_run_id TEXT,
        caller_ref TEXT NOT NULL, turn_over INTEGER NOT NULL, delivered INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS background_ends (
        caller_agent TEXT NOT NULL, run TEXT NOT NULL, stopped_by TEXT NOT NULL, failure TEXT,
        PRIMARY KEY (caller_agent, run)
      );
      CREATE TABLE IF NOT EXISTS run_steps (run_id TEXT PRIMARY KEY, answer TEXT NOT NULL, final INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS offline_periods (peer TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER);
      CREATE TABLE IF NOT EXISTS linked_chats (
        conversation_id TEXT NOT NULL, peer TEXT NOT NULL, agent_id TEXT NOT NULL, chat TEXT NOT NULL,
        PRIMARY KEY (conversation_id, peer)
      );
    `);
    // `open`: no final answer yet. Here: the host did not admit it. On the asking gateway: the linked gateway did not answer.
    for (const column of ["open INTEGER", "place TEXT", "error TEXT", "read_at INTEGER", "waits INTEGER"]) {
      this.addColumn("additions", ...column.split(" ") as [string, string]);
    }
    this.addColumn("runs", "asking", "INTEGER");
    this.addColumn("runs", "turn_key", "TEXT");
    this.addColumn("runs", "handed_off", "INTEGER");
    this.addColumn("runs", "collected", "INTEGER");
    this.addColumn("conversations", "request_id", "TEXT");
    this.addColumn("conversations", "hop_limit", "INTEGER");
    for (const column of ["asked_peer", "caller_peer", "asked_name", "asked_role", "asked_avatar", "caller_name", "stop_pending", "stopped_by_label", "owed_run_ids", "files", "reply_files"]) {
      this.addColumn("runs", column, "TEXT");
    }
    this.addColumn("runs", "open_remote", "INTEGER");
    this.addColumn("runs", "copying", "INTEGER");
    this.addColumn("runs", "caller_files", "INTEGER");
    this.addColumn("runs", "acked", "INTEGER");
    this.addColumn("waits", "handed_off", "INTEGER");
    this.addColumn("conversations", "title", "TEXT");
    this.addColumn("conversations", "thread_title", "TEXT");
    this.addColumn("conversations", "source", "TEXT");
    this.addColumn("conversations", "background", "INTEGER");
    this.addColumn("report_groups", "report_request", "TEXT");
    for (const column of ["surface", "turn_request", "stopped_by"]) this.addColumn("conversations", column, "TEXT");
    this.addColumn("conversations", "stopped_at", "INTEGER");
    for (const column of ["room_id", "thread_id", "user_name", "user_surface"]) this.addColumn("conversations", column, "TEXT");
    this.addColumn("runs", "room_role", "TEXT");
    this.addColumn("runs", "message_id", "TEXT");
    this.db.function("fold", { deterministic: true }, (text) => typeof text === "string" ? fold(text) : null);
    this.db.function("title_of", { deterministic: true }, (text) => typeof text === "string" ? conversationTitle(text) : null);
    this.backfillTitles();
  }

  /** Conversations from before titles were stored. */
  private backfillTitles(): void {
    const untitled = this.db.prepare("SELECT id, request FROM conversations WHERE title IS NULL").all() as { id: string; request: string }[];
    const update = this.db.prepare("UPDATE conversations SET title = ? WHERE id = ?");
    this.db.transaction(() => { for (const { id, request } of untitled) update.run(conversationTitle(requestWords(request)), id); })();
  }

  /** Returns the conversations of the thread. */
  setThreadTitle(actingUser: string, agentId: string, conversation: string, title: string): string[] {
    return (this.db.prepare(`UPDATE conversations SET title = ?, thread_title = ?
      WHERE acting_user = ? AND origin_agent = ? AND origin_gateway IS NULL AND origin_conversation = ? RETURNING id`)
      .all(title, title, actingUser, agentId, conversation) as { id: string }[]).map((row) => row.id);
  }

  /** The running conversations, and the agents with a `working` run, by ID. */
  pageLive(filter: PageFilter): { conversations: string[]; agents: string[] } {
    const ids = (column: string, where: string) =>
      (this.db.prepare(`SELECT DISTINCT ${column} AS id ${VISIBLE_RUNS} AND ${where}`).all(filter) as { id: string }[]).map(({ id }) => id);
    return { conversations: ids("runs.conversation_id", LIVE), agents: ids(ASKED_WIRE, "status = 'working'") };
  }

  /** One run of each agent that asks or is asked in a visible run: the latest one. */
  pageAgentRuns(filter: PageFilter): { asked: AgentRunRecord[]; caller: AgentRunRecord[] } {
    const latest = (wire: string) => this.runs(`WHERE runs.rowid IN (SELECT MAX(runs.rowid) ${VISIBLE_RUNS} GROUP BY ${wire})`, filter);
    return { asked: latest(ASKED_WIRE), caller: latest(CALLER_WIRE) };
  }

  /** `live` conversations by start, or ended ones by end, newest first. A negative limit gives all. */
  conversationPositions(filter: PageFilter, live: boolean, limit: number, before?: PagePosition): PagePosition[] {
    return this.db.prepare(`SELECT id, time FROM (
      SELECT conversations.id AS id, MAX(${LIVE}) AS live, MAX(${MATCHES}) AS matched,
        CASE WHEN MAX(${LIVE}) THEN conversations.started_at ELSE MAX(COALESCE(runs.ended_at, runs.started_at)) END AS time
      ${VISIBLE_RUNS} GROUP BY conversations.id
    ) WHERE live = @live AND matched AND (@beforeId IS NULL OR (time, id) < (@beforeTime, @beforeId))
    ORDER BY time DESC, id DESC LIMIT @limit`)
      .all({ ...filter, live: Number(live), limit, beforeTime: before?.time ?? null, beforeId: before?.id ?? null }) as PagePosition[];
  }

  /** Live or other matching runs, newest start first. A negative limit gives all. */
  pageRuns(filter: PageFilter, live: boolean, limit: number, before?: PagePosition): AgentRunRecord[] {
    return this.runs(`JOIN (SELECT runs.id AS id ${VISIBLE_RUNS} AND ${MATCHES} AND (${LIVE}) = @live
        AND (@beforeId IS NULL OR (runs.started_at, runs.id) < (@beforeTime, @beforeId))
        ORDER BY runs.started_at DESC, runs.id DESC LIMIT @limit) AS page ON page.id = runs.id
      ORDER BY runs.started_at DESC, runs.id DESC`,
      { ...filter, live: Number(live), limit, beforeTime: before?.time ?? null, beforeId: before?.id ?? null });
  }

  private addColumn(table: string, column: string, type: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some(({ name }) => name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }

  openGroup(group: Omit<AgentRunGroup, "turnOver" | "delivered">): void {
    this.db.prepare(`INSERT OR IGNORE INTO report_groups (turn_key, conversation_id, caller_agent, parent_run_id, caller_ref, turn_over, delivered)
      VALUES (?,?,?,?,?,0,0)`).run(group.turnKey, group.conversationId, group.callerAgentId, group.parentRunId ?? null, group.callerRef);
  }

  private groups(where: string, ...args: unknown[]): AgentRunGroup[] {
    return this.db.prepare(`SELECT ${select(GROUP_COLUMNS, "report_groups")} FROM report_groups ${where}`)
      .all(...args).map((row) => record<AgentRunGroup>(row));
  }

  /** The groups of one conversation. A group without `parentRunId` belongs to the first agent. */
  conversationGroups(conversationId: string) { return this.groups("WHERE conversation_id = ? ORDER BY rowid", conversationId); }

  markStopped(conversationId: string, stoppedAt: number, stoppedBy: string): void {
    this.db.prepare("UPDATE conversations SET stopped_at = ?, stopped_by = ? WHERE id = ? AND stopped_at IS NULL")
      .run(stoppedAt, stoppedBy, conversationId);
  }

  group(turnKey: string) { return this.groups("WHERE turn_key = ?", turnKey)[0]; }
  openGroups() { return this.groups("WHERE delivered = 0 ORDER BY rowid"); }

  workingAgentIds(actingUser: string): Set<string> {
    const rows = this.db.prepare(`SELECT DISTINCT ${ASKED_WIRE} AS id
      FROM runs WHERE status = 'working'
      AND conversation_id IN (SELECT id FROM conversations WHERE acting_user = ? AND room_id IS NULL)`).all(actingUser) as { id: string }[];
    return new Set(rows.map((row) => row.id));
  }
  groupRuns(turnKey: string) { return this.runs("WHERE turn_key = ? ORDER BY started_at, rowid", turnKey); }

  endTurn(turnKey: string): void {
    this.db.prepare("UPDATE report_groups SET turn_over = 1 WHERE turn_key = ?").run(turnKey);
    this.db.prepare("UPDATE runs SET handed_off = 1 WHERE turn_key = ? AND collected IS NULL").run(turnKey);
  }

  /** A stored entry never changes. */
  linkChat(conversationId: string, peer: string, { agentId, chat }: LinkedChat): void {
    this.db.prepare("INSERT OR IGNORE INTO linked_chats (conversation_id, peer, agent_id, chat) VALUES (?,?,?,?)")
      .run(conversationId, peer, agentId, chat);
  }

  linkedChat(conversationId: string, peer: string): LinkedChat | undefined {
    return this.db.prepare("SELECT agent_id AS agentId, chat FROM linked_chats WHERE conversation_id = ? AND peer = ?")
      .get(conversationId, peer) as LinkedChat | undefined;
  }

  /** The asking agent has the errors of these requests. */
  collectRequests(turnKey: string): void {
    this.db.prepare("UPDATE runs SET collected = 1 WHERE turn_key = ? AND asking = 1").run(turnKey);
  }

  /** Deletes each ended request that the asking agent has. A stop that the other gateway does not know yet stays. */
  purgeRequests(): RunFile[] {
    const ended = `asking = 1 AND collected = 1 AND stop_pending IS NULL AND NOT ${LIVE}`;
    const files = this.runs(`WHERE ${ended}`).flatMap((run) => parseRunFiles(run.files));
    this.db.prepare(`DELETE FROM runs WHERE ${ended}`).run();
    return files;
  }

  /** One transaction: a restart sees the old request with an open group, or the new request. */
  markDelivered(turnKey: string, parentRunId: string | undefined, requestId: string, deliveredAt: number): RunFile[] {
    return this.db.transaction(() => {
      if (parentRunId !== undefined) {
        this.updateRun(parentRunId, { requestId });
        this.closeHandoffWait(parentRunId, deliveredAt);
      }
      this.db.prepare("UPDATE report_groups SET report_request = ? WHERE turn_key = ?").run(requestId, turnKey);
      this.closeGroup(turnKey);
      this.collectRequests(turnKey);
      return this.purgeRequests();
    })();
  }

  /** Also drops a group that must not wake anybody. */
  closeGroup(turnKey: string): void {
    this.db.prepare("UPDATE report_groups SET delivered = 1 WHERE turn_key = ?").run(turnKey);
  }

  private runs(where: string, ...args: unknown[]): AgentRunRecord[] {
    return this.db.prepare(`${RUN_SELECT} ${where}`).all(...args).map((row) => record<AgentRunRecord>(row));
  }

  private conversation(where: string, value: string): AgentConversationRecord | undefined {
    const row = this.db.prepare(`${CONVERSATION_SELECT} WHERE ${where} = ?`).get(value);
    return row ? record<AgentConversationRecord>(row) : undefined;
  }

  private insert(table: string, columns: Record<string, string>, value: object): void {
    const entries = Object.entries(value).filter(([, field]) => field !== undefined);
    this.db.prepare(`INSERT INTO ${table} (${entries.map(([key]) => columns[key]).join(",")}) VALUES (${entries.map(() => "?").join(",")})`)
      .run(...entries.map(([, field]) => field));
  }

  conversationOfBackground(actingUser: string, agentId: string, run: string): AgentConversationRecord | undefined {
    const row = this.db.prepare(`${CONVERSATION_SELECT} WHERE acting_user = ? AND origin_agent = ? AND origin_conversation = ?
      AND source IS NOT NULL`).get(actingUser, agentId, run);
    return row ? record<AgentConversationRecord>(row) : undefined;
  }
  /** Why a job or webhook run ended early. The first reason wins, and it holds after a restart. */
  endBackground(callerAgentId: string, run: string, stoppedBy: string, failure?: string): void {
    this.db.prepare("INSERT OR IGNORE INTO background_ends (caller_agent, run, stopped_by, failure) VALUES (?,?,?,?)")
      .run(callerAgentId, run, stoppedBy, failure ?? null);
  }

  backgroundEnd(callerAgentId: string, run: string): { failure: string | null } | undefined {
    return this.db.prepare("SELECT failure FROM background_ends WHERE caller_agent = ? AND run = ?")
      .get(callerAgentId, run) as { failure: string | null } | undefined;
  }

  callerGroups(callerAgentId: string, callerRef: string) {
    return this.groups("WHERE caller_agent = ? AND caller_ref = ? AND parent_run_id IS NULL ORDER BY rowid", callerAgentId, callerRef);
  }
  conversationByTurnKey(turnKey: string) { return this.conversation("turn_key", turnKey); }
  getConversation(id: string) { return this.conversation("id", id); }
  createConversation(conversation: AgentConversationRecord): AgentConversationRecord {
    this.insert("conversations", CONVERSATION_COLUMNS, conversation);
    return conversation;
  }

  /** Only a conversation of another gateway takes a limit. One that started here follows the setting. */
  setHopLimit(conversationId: string, hopLimit: number): void {
    this.db.prepare("UPDATE conversations SET hop_limit = ? WHERE id = ? AND origin_gateway IS NOT NULL").run(hopLimit, conversationId);
  }

  getRun(id: string): AgentRunRecord | undefined { return this.runs("WHERE id = ?", id)[0]; }

  /** The runs that a local agent asks or is asked in one conversation. */
  runsOfAgent(conversationId: string, agentId: string): AgentRunRecord[] {
    return this.runs(`WHERE conversation_id = ? AND ((caller_agent = ? AND caller_peer IS NULL) OR (asked_agent = ? AND asked_peer IS NULL))
      ORDER BY started_at, rowid`, conversationId, agentId, agentId);
  }

  /** Counts the runs between the pair, in both directions, and inserts in one transaction. */
  insertRunWithHop(run: Omit<AgentRunRecord, "hop">, limit: number): { ok: true; hop: number } | { ok: false } {
    return this.db.transaction((): { ok: true; hop: number } | { ok: false } => {
      const caller = [run.callerAgentId, run.callerPeer ?? null];
      const asked = [run.askedAgentId, run.askedPeer ?? null];
      // A request that ended without the OK of the user uses no hop.
      const { count } = this.db.prepare(`SELECT COUNT(*) AS count FROM runs WHERE conversation_id = ? AND NOT (asking IS 1 AND NOT ${LIVE})
        AND ((caller_agent = ? AND caller_peer IS ? AND asked_agent = ? AND asked_peer IS ?)
          OR (caller_agent = ? AND caller_peer IS ? AND asked_agent = ? AND asked_peer IS ?))`)
        .get(run.conversationId, ...caller, ...asked, ...asked, ...caller) as { count: number };
      if (count >= limit) return { ok: false };
      this.insert("runs", RUN_COLUMNS, { ...run, hop: count + 1 });
      return { ok: true, hop: count + 1 };
    }).immediate();
  }

  insertRun(run: AgentRunRecord): void { this.insert("runs", RUN_COLUMNS, run); }

  addAddition({ id, runId, text, sentAt, previousRequestId }: AgentRunAddition): void {
    // A repeat of a linked gateway finds the row that a crash left without its input.
    this.db.prepare("INSERT OR REPLACE INTO additions (id, run_id, text, sent_at, previous_request_id, open) VALUES (?,?,?,?,?,1)")
      .run(id, runId, text, sentAt, previousRequestId);
  }
  updateAddition(id: string, { open, place, error, readAt, waits }: Pick<AgentRunAddition, "open" | "place" | "error" | "readAt" | "waits">): void {
    this.db.prepare(`UPDATE additions SET open = ?, place = COALESCE(?, place), error = ?, read_at = COALESCE(?, read_at), waits = ?
      WHERE id = ?`).run(open ?? null, place ?? null, error ?? null, readAt ?? null, waits ?? null, id);
  }
  removeAddition(id: string): void { this.db.prepare("DELETE FROM additions WHERE id = ?").run(id); }

  private additions(where: string, value: string): AgentRunAddition[] {
    return this.db.prepare(`SELECT id, run_id AS runId, text, sent_at AS sentAt, previous_request_id AS previousRequestId,
      open, place, error, read_at AS readAt, waits FROM additions WHERE ${where} = ? ORDER BY sent_at, rowid`).all(value) as AgentRunAddition[];
  }
  addition(id: string) { return this.additions("id", id)[0]; }
  additionsOf(runId: string) { return this.additions("run_id", runId); }

  keptSteps(runId: string): { answer: string; final: number } | undefined {
    return this.db.prepare("SELECT answer, final FROM run_steps WHERE run_id = ?").get(runId) as { answer: string; final: number } | undefined;
  }
  keepSteps(runId: string, answer: string | undefined, final: boolean): void {
    if (answer === undefined) this.db.prepare("DELETE FROM run_steps WHERE run_id = ?").run(runId);
    else this.db.prepare("INSERT OR REPLACE INTO run_steps (run_id, answer, final) VALUES (?, ?, ?)").run(runId, answer, Number(final));
  }

  openOffline(peer: string): number | undefined {
    return (this.db.prepare("SELECT started_at AS startedAt FROM offline_periods WHERE peer = ? AND ended_at IS NULL").get(peer) as
      { startedAt: number } | undefined)?.startedAt;
  }
  startOffline(peer: string, startedAt: number): void {
    if (this.openOffline(peer) === undefined) this.db.prepare("INSERT INTO offline_periods (peer, started_at) VALUES (?, ?)").run(peer, startedAt);
  }
  /** A period shorter than `minimum` is dropped. */
  endOffline(peer: string, endedAt: number, minimum: number): void {
    this.db.prepare("DELETE FROM offline_periods WHERE peer = ? AND ended_at IS NULL AND ? - started_at < ?").run(peer, endedAt, minimum);
    this.db.prepare("UPDATE offline_periods SET ended_at = ? WHERE peer = ? AND ended_at IS NULL").run(endedAt, peer);
  }
  offlinePeriods(peer: string, from: number, to: number): { startedAt: number; endedAt?: number }[] {
    return (this.db.prepare(`SELECT started_at AS startedAt, ended_at AS endedAt FROM offline_periods
      WHERE peer = ? AND started_at <= ? AND (ended_at IS NULL OR ended_at >= ?) ORDER BY started_at`).all(peer, to, from) as
      { startedAt: number; endedAt: number | null }[]).map(({ startedAt, endedAt }) => ({ startedAt, ...(endedAt !== null && { endedAt }) }));
  }

  /** Only for a run that the linked gateway refused: it must use no hop. */
  deleteRun(id: string): void { this.db.prepare("DELETE FROM runs WHERE id = ?").run(id); }

  replaceWaits(runId: string, waits: RemoteRun["waits"]): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM waits WHERE run_id = ?").run(runId);
      for (const wait of waits) {
        this.db.prepare("INSERT INTO waits (run_id, started_at, ended_at, run_ids, handed_off) VALUES (?,?,?,?,?)")
          .run(runId, wait.startedAt, wait.endedAt ?? null, JSON.stringify(wait.runIds), wait.handed_off ? 1 : null);
      }
    })();
  }

  /** Runs whose state or stop the linked gateway still has to exchange. */
  openRemoteRuns(): AgentRunRecord[] {
    return this.runs("WHERE asked_peer IS NOT NULL AND (open_remote = 1 OR stop_pending IS NOT NULL) ORDER BY started_at, rowid");
  }

  updateRun(id: string, patch: Partial<Omit<AgentRunRecord, "id">>): void {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
    if (!entries.length) return;
    // A terminal run never goes back to a live status.
    const guard = patch.status === "working" || patch.status === "waiting" ? ` AND ${LIVE}` : "";
    this.db.prepare(`UPDATE runs SET ${entries.map(([key]) => `${RUN_COLUMNS[key as keyof AgentRunRecord]} = ?`).join(", ")} WHERE id = ?${guard}`)
      .run(...entries.map(([, value]) => value), id);
  }

  clearRunError(id: string): void { this.db.prepare("UPDATE runs SET error = NULL WHERE id = ?").run(id); }
  clearStopPending(id: string): void { this.db.prepare("UPDATE runs SET stop_pending = NULL WHERE id = ?").run(id); }

  openWait(runId: string, startedAt: number, runIds: string[]): number {
    return Number(this.db.prepare("INSERT INTO waits (run_id, started_at, run_ids) VALUES (?,?,?)")
      .run(runId, startedAt, JSON.stringify(runIds)).lastInsertRowid);
  }

  closeWait(id: number, endedAt: number): void {
    this.db.prepare("UPDATE waits SET ended_at = ? WHERE id = ? AND ended_at IS NULL").run(endedAt, id);
  }

  /** At most one handoff wait of a run is open. A run that is accepted later joins it, and its start stays. */
  openHandoffWait(runId: string, startedAt: number, runIds: string[]): void {
    this.db.prepare(`UPDATE waits SET run_ids = (SELECT json_group_array(value) FROM
        (SELECT value FROM json_each(waits.run_ids) UNION SELECT value FROM json_each(@runIds)))
      WHERE run_id = @runId AND handed_off = 1 AND ended_at IS NULL`).run({ runId, runIds: JSON.stringify(runIds) });
    this.db.prepare(`INSERT INTO waits (run_id, started_at, run_ids, handed_off) SELECT @runId, @startedAt, @runIds, 1
      WHERE NOT EXISTS (SELECT 1 FROM waits WHERE run_id = @runId AND handed_off = 1 AND ended_at IS NULL)`)
      .run({ runId, startedAt, runIds: JSON.stringify(runIds) });
  }

  closeHandoffWait(runId: string, endedAt: number): void {
    this.db.prepare("UPDATE waits SET ended_at = ? WHERE run_id = ? AND handed_off = 1 AND ended_at IS NULL").run(endedAt, runId);
  }

  waitsFor(runId: string): ({ id: number; runId: string } & RunWait)[] {
    return (this.db.prepare("SELECT id, run_id AS runId, started_at AS startedAt, ended_at AS endedAt, run_ids AS runIds, handed_off AS handedOff FROM waits WHERE run_id = ? ORDER BY id")
      .all(runId) as { id: number; runId: string; startedAt: number; endedAt: number | null; runIds: string; handedOff: number | null }[])
      .map(({ endedAt, runIds, handedOff, ...wait }) => ({ ...wait, ...(endedAt === null ? {} : { endedAt }),
        runIds: JSON.parse(runIds) as string[], ...(handedOff ? { handed_off: true as const } : {}) }));
  }

  /** The sync waits on a run. A handoff wait does not end with one of its runs. */
  openWaitsContaining(runId: string): { id: number; runId: string }[] {
    return this.db.prepare(`SELECT id, run_id AS runId FROM waits WHERE ended_at IS NULL AND handed_off IS NOT 1
      AND EXISTS (SELECT 1 FROM json_each(waits.run_ids) WHERE value = ?)`).all(runId) as { id: number; runId: string }[];
  }

  findOwnRun(runId: string, callerAgentId: string, actingUser: string, conversationId?: string): AgentRunRecord | undefined {
    return this.runs(`JOIN conversations ON conversations.id = runs.conversation_id
      WHERE runs.id = ? AND runs.caller_agent = ? AND runs.caller_peer IS NULL AND conversations.acting_user = ?
      AND conversations.room_id IS NULL AND conversations.id = COALESCE(?, conversations.id)`, runId, callerAgentId, actingUser, conversationId ?? null)[0];
  }

  liveRunInSession(sessionKey: string, askedAgentId: string): AgentRunRecord | undefined {
    return this.runs(`WHERE session_key = ? AND asked_agent = ? AND ${LIVE} ORDER BY started_at DESC, rowid DESC LIMIT 1`, sessionKey, askedAgentId)[0];
  }

  /** The first entry of the run that comes after this one in the same session. */
  nextFirstEntry({ sessionKey, firstEntry }: AgentRunRecord): number | undefined {
    if (firstEntry === undefined) return;
    return this.runs("WHERE session_key = ? AND first_entry > ? ORDER BY first_entry LIMIT 1", sessionKey, firstEntry)[0]?.firstEntry;
  }

  /** The live runs that the session check settles. The room settles its own. */
  liveRuns(): AgentRunRecord[] { return this.runs(`WHERE ${LIVE} AND message_id IS NULL`); }

  /** Room rows that can still change: live ones, and a run that only the offline limit ended. */
  openRoomRuns(): AgentRunRecord[] {
    return this.runs(`WHERE message_id IS NOT NULL AND (${LIVE} OR (status = 'failed' AND error LIKE '% is offline')) ORDER BY started_at, rowid`);
  }

  roomRuns(roomId: string, limit: number): AgentRunRecord[] {
    return this.runs(`JOIN conversations ON conversations.id = runs.conversation_id
      WHERE conversations.room_id = ? AND runs.room_role = 'run' ORDER BY runs.started_at DESC, runs.id DESC LIMIT ?`, roomId, limit);
  }

  deleteRoom(roomId: string): void {
    this.db.transaction(() => {
      const ids = "SELECT id FROM conversations WHERE room_id = ?";
      this.db.prepare(`DELETE FROM waits WHERE run_id IN (SELECT id FROM runs WHERE conversation_id IN (${ids}))`).run(roomId);
      this.db.prepare(`DELETE FROM runs WHERE conversation_id IN (${ids})`).run(roomId);
      this.db.prepare("DELETE FROM conversations WHERE room_id = ?").run(roomId);
    })();
  }

  /** A late answer of a linked gateway can change a failed room run, so this has no terminal guard. */
  setRoomRun(id: string, patch: Partial<AgentRunRecord>): void {
    const entries = Object.entries(patch);
    this.db.prepare(`UPDATE runs SET ${entries.map(([key]) => `${RUN_COLUMNS[key as keyof AgentRunRecord]} = ?`).join(", ")} WHERE id = ?`)
      .run(...entries.map(([, value]) => value ?? null), id);
  }

  /** All runs below the run in the parent chain, deepest first. */
  descendantsOf(runId: string): AgentRunRecord[] {
    return this.runs(`JOIN (
      WITH RECURSIVE tree(id, depth) AS (
        SELECT id, 1 FROM runs WHERE parent_run_id = ?
        UNION ALL SELECT child.id, tree.depth + 1 FROM runs child JOIN tree ON child.parent_run_id = tree.id
      ) SELECT id, depth FROM tree
    ) AS tree ON tree.id = runs.id ORDER BY tree.depth DESC`, runId);
  }

  runsInConversation(id: string): AgentRunRecord[] {
    return this.runs("WHERE conversation_id = ? ORDER BY started_at, rowid", id);
  }

  listForCaller(caller: string, actingUser: string, limit: number, conversationId?: string): AgentRunRecord[] {
    return this.runs(`JOIN conversations ON conversations.id = runs.conversation_id
      WHERE runs.caller_agent = ? AND runs.caller_peer IS NULL AND conversations.acting_user = ? AND conversations.room_id IS NULL
      AND conversations.id = COALESCE(?, conversations.id)
      ORDER BY runs.started_at DESC, runs.id DESC LIMIT ?`, caller, actingUser, conversationId ?? null, limit);
  }

  /** `conversation` selects only the runs that the agent asked directly from that chat. */
  listForAgent(agentId: string, actingUsers: string[], options: { conversation?: string; limit: number; before?: string; rooms?: string[] }): AgentRunRecord[] {
    // The rows of a direct chat never list room runs.
    const rooms = options.conversation === undefined ? options.rooms ?? [] : [];
    const where = ["((runs.asked_agent = ? AND runs.asked_peer IS NULL) OR (runs.caller_agent = ? AND runs.caller_peer IS NULL))",
      `CASE WHEN conversations.room_id IS NULL THEN conversations.acting_user IN (SELECT value FROM json_each(?))
        ELSE runs.room_role IS 'run' AND conversations.room_id IN (SELECT value FROM json_each(?)) END`,
      "runs.asking IS NOT 1"];
    const args: unknown[] = [agentId, agentId, JSON.stringify(actingUsers), JSON.stringify(rooms)];
    if (options.conversation !== undefined) {
      // A wake-up turn in Main can continue a thread request. Its runs belong to the chat of the call.
      where.push("conversations.origin_agent = ?", "conversations.origin_gateway IS NULL",
        "COALESCE((SELECT caller_ref FROM report_groups WHERE report_groups.turn_key = runs.turn_key), conversations.origin_conversation) = ?",
        "runs.parent_run_id IS NULL");
      args.push(agentId, options.conversation);
    }
    if (options.before !== undefined) {
      where.push("(runs.started_at, runs.id) < (SELECT started_at, id FROM runs WHERE id = ?)");
      args.push(options.before);
    }
    return this.runs(`JOIN conversations ON conversations.id = runs.conversation_id
      WHERE ${where.join(" AND ")} ORDER BY runs.started_at DESC, runs.id DESC LIMIT ?`, ...args, options.limit);
  }

  close(): void { this.db.close(); }
}

export function sourceOf(conversation: AgentConversationRecord): AgentConversationSource | undefined {
  return conversation.source === undefined ? undefined : JSON.parse(conversation.source) as AgentConversationSource;
}

export type AskToolInput = {
  callerAgentId: string;
  owner: string;
  userName: string;
  toolCallId: string;
  args: unknown;
  caller:
    /** `conversationId` is set in a wake-up turn: its calls stay in the conversation of the request. */
    | { kind: "chat"; sessionRef: string; turnKey: string; requestText: string; requestAt?: number; requestId?: string; conversationId?: string; deviceTurnToken?: string; threadTitle?: string;
      surface?: AgentConversationRecord["surface"]; turnRequest?: string }
    | { kind: "agent-run"; sessionKey: string; turnKey?: string }
    /** A turn of a job or webhook run. `source.run` is its key. */
    | { kind: "background"; source: AgentConversationSource; turnKey: string; requestText: string; requestAt?: number };
  waitLimitMs?: number;
  signal?: AbortSignal;
  /** Reads the files that the asking agent attaches. */
  fileAccess?: RunFileSource;
};

type AskArgs =
  | { action: "start"; agent: string; message: string; handOff: boolean; files: string[] }
  | { action: "resume"; runId: string; message: string; handOff: boolean; files: string[] }
  | { action: "steer"; runId: string; message: string }
  | { action: "status"; runId: string; wait: boolean }
  | { action: "stop"; runId: string }
  | { action: "list" };

function parseAskArgs(value: unknown): AskArgs | string {
  const args = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const text = (key: string) => typeof args[key] === "string" && (args[key] as string).trim() ? args[key] as string : undefined;
  const agent = text("agent")?.trim(), runId = text("runId")?.trim(), message = text("message");
  const handOff = args.mode === "async";
  const files = args.files ?? [];
  if (!Array.isArray(files) || !files.every((file): file is string => typeof file === "string" && !!file.trim())) {
    return "files must be a list of paths.";
  }
  switch (args.action) {
    case "start": return agent && message ? { action: "start", agent, message, handOff, files } : "start needs agent and message.";
    case "resume": return runId && message ? { action: "resume", runId, message, handOff, files } : "resume needs runId and message.";
    case "steer":
      if (files.length) return "steer takes text only, without files.";
      return runId && message ? { action: "steer", runId, message } : "steer needs runId and message.";
    case "status": return runId ? { action: "status", runId, wait: args.wait === true } : "status needs runId.";
    case "stop": return runId ? { action: "stop", runId } : "stop needs runId.";
    case "list": return { action: "list" };
    default: return "action must be start, resume, steer, status, stop or list.";
  }
}

const failure = (error: string) => ({ isError: true as const, error });
const RUN_NOT_FOUND = "Run not found.";
const NOT_ANSWERED_HINT = "The user did not answer the request yet. Call ask_agent with action status and wait true to wait, or end your turn and get the report later.";
const HANDED_OFF_HINT = "Tell the user who you asked, then end your turn. Do not poll: one message will bring all reports. To add to the request while it runs, call ask_agent with action steer.";
const COPYING_HINT = "The files are still being copied. Call ask_agent with action status and wait true to wait, or end your turn and get the report later.";
const BACKGROUND_HANDED_OFF_HINT = "End your turn. Do not poll: one message will bring all reports. Then write the final answer of this run. To add to the request while it runs, call ask_agent with action steer.";
const STILL_WORKING_HINT = "Still working. Call ask_agent with action status and wait true to wait again, or end your turn and get the report later. To add to the request, call ask_agent with action steer.";
const ADDITION_WAITS_HINT = "An addition waits for the OK of the user. The agent does not have it yet. " +
  "End your turn: the report says if it did not arrive. Do not send it again.";
const ADDITION_HINTS: Record<AdditionPlace, string> = {
  next_step: "The agent gets the addition at its next step. One report will cover the request and the addition.",
  after_turn: "The agent handles the addition after its current turn. One report will cover the request and the addition.",
};

function callerRef(caller: AskToolInput["caller"]): string {
  if (caller.kind === "agent-run") return caller.sessionKey;
  if (caller.kind === "background") return caller.source.run;
  return caller.sessionRef === "durable-main" ? "main" : caller.sessionRef;
}

const waitingHint = (run: AgentRunRecord) => run.copying ? COPYING_HINT : NOT_ANSWERED_HINT;

/** The reply files that the asking agent gets. A stopped run brings none. */
function replyFilesOf(run: AgentRunRecord): RunFile[] {
  return isLive(run) || run.status === "stopped" || run.callerPeer ? [] : parseRunFiles(run.replyFiles);
}

const wireFiles = (files: RunFile[]): WireFile[] =>
  files.flatMap(({ fileId, name, size }) => fileId ? [{ fileId, name, size }] : []);

function reportText(request: string, additions: string[], reports: AgentReport[], files: ReadonlyMap<string, string>,
  undelivered: ReadonlyMap<string, string[]>, hops: AgentHops, background: boolean): string {
  return [
    background ? "Reports from the agents that you asked. Write the final answer of this run."
      : "Reports from the agents that you asked. The user did not write this message. Write one reply to the user.",
    `Original request:\n${request}`,
    ...additions.map((addition) => `Added to the request:\n${addition}`),
    ...reports.map((report) => [
      `## ${report.name} (run ${report.run}): ${report.status}`,
      report.status === "done" ? report.text : "",
      files.get(report.run) ?? "",
      report.error ? `Error: ${report.error}` : "",
      report.stoppedBy ? `Stopped by ${report.stoppedBy}.` : "",
      ...(undelivered.get(report.run) ?? []).map((line) => `Addition not delivered: ${line}`),
    ].filter(Boolean).join("\n")),
    // The instructions of Main and threads name no pair, so that the prompt cache of a chat stays.
    hopLines(hops).join("\n"),
  ].filter(Boolean).join("\n\n");
}

/** A stored `stoppedBy` is an agent ID, "user", or "user:<name>", so a user name never reads as an agent ID. */
export function stoppedByName(stoppedBy: string): string {
  if (stoppedBy === "user") return stoppedBy;
  return stoppedBy.startsWith("user:") ? stoppedBy.slice("user:".length) : getAgent(stoppedBy)?.name ?? stoppedBy;
}

/** The ID of an agent outside the store: `<id>@<gateway>` for a linked agent. */
export function askedAgentWireId(run: AgentRunRecord): string {
  return run.askedPeer ? `${run.askedAgentId}@${run.askedGateway}` : run.askedAgentId;
}

export function callerAgentWireId(run: AgentRunRecord): string {
  return run.callerPeer ? `${run.callerAgentId}@${run.callerGateway}` : run.callerAgentId;
}

export function askedAgentName(run: AgentRunRecord): string {
  return (run.askedPeer ? run.askedName : getAgent(run.askedAgentId)?.name ?? run.askedName) ?? run.askedAgentId;
}

export function callerAgentName(run: AgentRunRecord): string {
  return (run.callerPeer ? run.callerName : getAgent(run.callerAgentId)?.name ?? run.callerName) ?? run.callerAgentId;
}

function runStoppedBy(run: AgentRunRecord): string | undefined {
  return run.stoppedByLabel ?? (run.stoppedBy === undefined ? undefined : stoppedByName(run.stoppedBy));
}

/** A run for the result of `ask_agent`. The instructions of a turn don't change, so the hop numbers are here too. */
/** The additions that did not reach a linked gateway, each on one line with its reason. */
function notDelivered(run: AgentRunRecord, additions: AgentRunAddition[]): string[] {
  return additions.flatMap(({ text, open, error }) => {
    const reason = error ?? (open && run.askedPeer && !isLive(run) ? UNCONFIRMED : undefined);
    const line = text.replace(/\s+/g, " ").trim();
    return reason ? [`“${line.length > 80 ? `${line.slice(0, 80)}…` : line}”: ${reason}`] : [];
  });
}

/** True while an addition to this live run of a linked gateway waits for the user there. */
const additionWaits = (run: AgentRunRecord, additions: AgentRunAddition[]) =>
  !!run.askedPeer && isLive(run) && additions.some(({ open, waits }) => open && waits);

function snapshot(run: AgentRunRecord, hopLimit: number, additions: AgentRunAddition[]) {
  const undelivered = notDelivered(run, additions);
  const files = replyFilesOf(run);
  const failed = files.filter((file) => !file.path);
  return {
    ...(files.length && { files: files.flatMap(({ name, size, path }) => path ? [{ name, size, path }] : []) }),
    ...(failed.length && { filesNotCopied: failed.map(({ name, error }) => `“${name}” could not be copied: ${error}`) }),
    ...(undelivered.length && { additionsNotDelivered: undelivered }),
    ...(additionWaits(run, additions) && { hint: ADDITION_WAITS_HINT }),
    runId: run.id, agent: askedAgentWireId(run), status: run.status, hop: run.hop, hopLimit,
    ...(run.reply === undefined ? {} : { reply: run.reply }),
    ...(run.error === undefined ? {} : { error: run.error }),
    ...(runStoppedBy(run) === undefined ? {} : { stoppedBy: runStoppedBy(run) }),
  };
}

export class AgentRunsService {
  private readonly store: AgentRunStore;
  private readonly now: () => number;
  /** Runs that have a host promise attached, so no poll is necessary. */
  private readonly pending = new Set<string>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private reconciled?: Promise<void>;
  /** The steps of ended runs, for the timeline of a live page. */
  private readonly endedTraces = new Map<string, Pick<RoomRunTrace, "items" | "live">>();
  /** A call that is in progress when its turn stops must not start a run. */
  private readonly stoppedTurns = new Set<string>();
  /**
   * The last host operation of each session. Admissions and stops run one at a time,
   * because a host stop aborts all work of its session.
   */
  private readonly sessionQueues = new Map<string, Promise<unknown>>();
  /** The run that the host got last in each session. Its turn makes the calls of that session. */
  private readonly admitted = new Map<string, string>();
  /** Agent runs whose turn ended, and that wait for the reports of their own runs. */
  private readonly held = new Set<string>();
  /** Groups that cannot be delivered before the next gateway start. */
  private readonly undeliverable = new Set<string>();
  /** Why a job or webhook run cannot get its report. */
  private readonly deliveryErrors = new Map<string, number>();
  private pumpTimer?: NodeJS.Timeout;
  private pumping = false;
  private pumpAgain = false;
  private closed = false;
  links?: LinkedAgentLinks;

  constructor(private readonly opts: {
    home: string;
    hostFor: (id: string) => Promise<AgentRunTargetHost>;
    onChanged?: (owner: string, run: AgentRunRecord, originAgentId: string, roomId?: string) => void;
    now?: () => number;
    /** A report delivery is new input, so it takes the ingress fence. */
    enterIngress?: (owner: string) => Promise<() => void>;
  }) {
    this.store = new AgentRunStore(opts.home);
    this.now = opts.now ?? Date.now;
  }

  async askable(owner: string, callerAgentId: string): Promise<AskableAgent[]> {
    const config = loadConfig();
    const teamAgent = teamRunAgent(owner);
    if (teamAgent !== undefined) return this.teamAskable(config, teamAgent, callerAgentId);
    const userId = owner === "local" ? undefined : owner;
    const allowed = await Promise.all(config.agents.map(async (agent: AgentConfig) => {
      if (agent.id === callerAgentId || !await durableModeFor(userId, agent)) return false;
      try {
        await requireActorExecution(agent.id, config, userId);
        if (config.extensions?.multiUser?.enabled && isCliRuntimeAgent(agent)) {
          await assertCliRuntimeRun(agent, { actorKind: "user", actorUserId: userId, source: "agent" }, config);
        }
        return true;
      } catch {
        return false;
      }
    }));
    return config.agents.filter((_, index) => allowed[index])
      .map(({ id, name, role }) => ({ id, name, ...(role ? { role } : {}) }));
  }

  private async teamAskable(config: GatewayConfig, teamAgent: string, callerAgentId: string): Promise<AskableAgent[]> {
    const { canTeamRunUseAgent } = await import("@mage/extension-multi-user");
    const allowed = await Promise.all(config.agents.map(async (agent) => {
      if (agent.id === callerAgentId || !durableAgentEligible(agent) || !canTeamRunUseAgent(teamAgent, agent.id)) return false;
      if (!isCliRuntimeAgent(agent)) return true;
      return assertCliRuntimeRun(agent, { actorKind: "service", actorUserId: undefined, source: "agent" }, config)
        .then(() => true, () => false);
    }));
    return config.agents.filter((_, index) => allowed[index])
      .map(({ id, name, role }) => ({ id, name, ...(role ? { role } : {}) }));
  }

  /** The viewer, and the team runs that the viewer can read. */
  private async ownersOf(viewerOwner: string): Promise<string[]> {
    const config = loadConfig();
    if (!config.extensions?.multiUser?.enabled) return [viewerOwner];
    const readable = await Promise.all(config.agents.map((agent) => userMayReadTeamRuns(agent.id, viewerOwner)));
    return [viewerOwner, ...config.agents.filter((_, index) => readable[index]).map((agent) => teamRunOwner(agent.id))];
  }

  /** Local agents, then agents of connected linked gateways. Only the local user of a desktop has links. */
  async askableAll(owner: string, callerAgentId: string): Promise<AskableAgent[]> {
    // Not in `askable`: that one also decides which past runs a person can see.
    if (!agentConversationsOn()) return [];
    const local = await this.askable(owner, callerAgentId);
    const linked = await this.links?.list(owner) ?? [];
    return [...local, ...linked.filter((agent) => !getAgent(agent.id))
      .map(({ rawId: _rawId, peer: _peer, ...agent }) => agent)];
  }

  async execute(input: AskToolInput): Promise<unknown> {
    const args = parseAskArgs(input.args);
    if (typeof args === "string") return failure(args);
    const { callerAgentId, owner } = input;
    if (args.action === "list") {
      return {
        items: this.store.listForCaller(callerAgentId, owner, 20, this.teamConversationId(input)).map((run) => ({
          runId: run.id, agent: askedAgentWireId(run), status: run.status, task: run.task, startedAt: run.startedAt,
          ...(run.endedAt === undefined ? {} : { endedAt: run.endedAt }),
        })),
      };
    }
    if (args.action === "start") return this.start(input, args.agent, args.message, args.files, args.handOff);
    const own = this.store.findOwnRun(args.runId, callerAgentId, owner, this.teamConversationId(input));
    if (!own) return failure(RUN_NOT_FOUND);
    if (args.action === "resume") return this.start(input, askedAgentWireId(own), args.message, args.files, args.handOff, own);
    if (args.action === "steer") return this.steer(input, own, args.message);
    if (args.action === "stop") {
      await this.stopRunTree(own.id, callerAgentId);
      return this.give(input, own.id);
    }
    if (!args.wait || !isLive(own)) return this.give(input, own.id);
    return this.waitForRun(input, own, this.callerRun(input));
  }

  /**
   * All team jobs of an agent have one owner, so a team run reads only the runs of its own conversation.
   * An empty ID matches nothing. Undefined: a user owns the runs, and no conversation limits them.
   */
  private teamConversationId(input: Pick<AskToolInput, "caller" | "callerAgentId" | "owner">): string | undefined {
    const { caller, callerAgentId, owner } = input;
    if (teamRunAgent(owner) === undefined) return;
    if (caller.kind === "background") return this.store.conversationOfBackground(owner, callerAgentId, caller.source.run)?.id ?? "";
    return this.callerRun(input)?.conversationId ?? "";
  }

  /** A room conversation, created once for its key. */
  roomConversation(input: { key: string; actingUser: string; firstAgentId: string; roomId: string; threadId?: string;
    request: string; requestId: string; requestedAt: number; userName: string; userSurface?: string }): AgentConversationRecord {
    const { key, requestedAt, ...conversation } = input;
    return this.store.conversationByTurnKey(key) ?? this.store.createConversation({
      ...conversation, id: randomUUID(), originAgentId: input.firstAgentId, originConversation: input.threadId === undefined ? "main" : "thread:" + input.threadId,
      title: conversationTitle(requestWords(input.request)), startedAt: requestedAt, turnKey: key,
    });
  }

  /** False: the pair used all its hops. */
  insertRoomRun(run: Omit<AgentRunRecord, "hop" | "status" | "startedAt">): boolean {
    const limit = hopLimitOf(this.store.getConversation(run.conversationId));
    return this.store.insertRunWithHop({ ...run, status: "working", startedAt: this.now() }, limit).ok;
  }

  openRoomRuns() { return this.store.openRoomRuns(); }
  roomRuns(roomId: string) { return this.store.roomRuns(roomId, 200); }
  deleteRoom(roomId: string) { this.store.deleteRoom(roomId); }

  /** The state that the room gives for a stored run. Nothing changes when it is the stored one. */
  settleRoomRun(runId: string, state: Pick<AgentRunRecord, "status" | "roomRole" | "reply" | "error" | "stoppedByLabel">): void {
    const run = this.store.getRun(runId);
    if (!run) return;
    const roomRole = state.roomRole ?? run.roomRole;
    // The room waits after a turn for the agents that it mentioned. At most one such wait is open.
    if (state.status === "waiting") {
      this.store.openHandoffWait(runId, this.now(), this.store.runsInConversation(run.conversationId)
        .filter((child) => child.parentRunId === runId && isLive(child)).map((child) => child.id));
    } else this.store.closeHandoffWait(runId, this.now());
    if (run.status === state.status && run.roomRole === roomRole && run.error === state.error && run.reply === state.reply) return;
    const live = state.status === "working" || state.status === "waiting";
    this.store.setRoomRun(runId, { status: state.status, roomRole, reply: state.reply, error: state.error,
      stoppedByLabel: state.stoppedByLabel, endedAt: live ? undefined : this.now() });
    if (roomRole === "run") this.changed(runId);
  }

  hopsOf(conversation: AgentConversationRecord, agentId: string): AgentHops {
    return this.hops(conversation, agentId);
  }

  /** The hops of an agent. Without a session, it reads from a chat, which follows the setting and names no pair. */
  hopsInSession(agentId: string, sessionKey?: string): AgentHops {
    const id = sessionKey === undefined ? undefined : this.admitted.get(sessionKey);
    const run = sessionKey === undefined ? undefined
      : id === undefined ? this.store.liveRunInSession(sessionKey, agentId) : this.store.getRun(id);
    return this.hops(run && this.store.getConversation(run.conversationId), agentId);
  }

  private hops(conversation: AgentConversationRecord | undefined, agentId: string): AgentHops {
    const pairs = new Map<string, { name: string; hop: number }>();
    for (const run of conversation ? this.store.runsOfAgent(conversation.id, agentId) : []) {
      // A request that ended without the OK of the user used no hop.
      if (run.asking && !isLive(run)) continue;
      const asks = run.callerAgentId === agentId && run.callerPeer === undefined;
      const other = asks ? askedAgentWireId(run) : callerAgentWireId(run);
      const hop = Math.max(run.hop, pairs.get(other)?.hop ?? 0);
      pairs.set(other, { name: asks ? askedAgentName(run) : callerAgentName(run), hop });
    }
    return { limit: hopLimitOf(conversation), pairs: [...pairs.values()] };
  }

  private snapshot(run: AgentRunRecord) {
    return snapshot(run, hopLimitOf(this.store.getConversation(run.conversationId)), this.store.additionsOf(run.id));
  }

  /** The result of a run for the caller. A final result that reaches the caller leaves its group. */
  private give(input: AskToolInput, runId: string) {
    const run = this.store.getRun(runId)!;
    const group = run.turnKey === undefined ? undefined : this.store.group(run.turnKey);
    if (!isLive(run) && !input.signal?.aborted && (!group ? run.asking === 1 : group.callerRef === callerRef(input.caller) &&
      !(group.turnOver && group.turnKey === input.caller.turnKey))) {
      this.store.updateRun(runId, { collected: 1 });
    }
    this.purgeRequests();
    return {
      ...this.snapshot(run),
      ...(run.asking && isLive(run) ? { hint: waitingHint(run) } : {}),
      // A request that ended without a run is a failed call, not an answer.
      ...(run.asking && run.status === "failed" ? { isError: true as const } : {}),
    };
  }

  /** The live run of an agent that calls from its own agent run. A stopped turn has none. */
  private callerRun({ caller, callerAgentId }: Pick<AskToolInput, "caller" | "callerAgentId">): AgentRunRecord | undefined {
    if (caller.kind !== "agent-run") return undefined;
    const id = this.admitted.get(caller.sessionKey);
    // After a restart, the host continues the live run that it had.
    const run = id === undefined ? this.store.liveRunInSession(caller.sessionKey, callerAgentId) : this.store.getRun(id);
    return run && isLive(run) ? run : undefined;
  }

  private async start(input: AskToolInput, agent: string, message: string, paths: string[], handOff: boolean, resumed?: AgentRunRecord): Promise<unknown> {
    const { callerAgentId, owner, caller } = input;
    if (!agentConversationsOn()) return failure(CONVERSATIONS_OFF);
    // A local agent with exactly that ID wins. Then a linked gateway name. Then the suffix of this gateway.
    const link = !getAgent(agent) ? this.links?.gatewayOf(owner, agent) : undefined;
    if (resumed?.askedPeer && !this.links?.connected(resumed.askedPeer)) return failure(`${resumed.askedGateway} is offline`);
    if (link && !link.connected) return failure(`${link.gateway} is offline`);
    const remote = !!link || !!resumed?.askedPeer;
    const { targetId: localId, askedGateway: localGateway } = resumed
      ? { targetId: resumed.askedAgentId, askedGateway: resumed.askedGateway }
      : resolveAskedAgent(agent);
    if (!resumed && !remote && localId === callerAgentId) return failure("You can't ask yourself.");
    // Read it before any await: after a stop and a resume, the session has a different live run.
    const parentRun = this.callerRun(input);
    const askable = await this.askableAll(owner, callerAgentId);
    const unknown = () => failure(`No agent "${agent}". You can ask: ${askable.map((candidate) => candidate.id).join(", ") || "none"}.`);
    const linked = remote ? (await this.links!.list(owner)).find((candidate) => candidate.id === agent) : undefined;
    const target = remote ? linked : askable.find((candidate) => candidate.id === localId);
    if (!target || (resumed?.askedPeer && linked?.peer !== resumed.askedPeer)) return unknown();
    const targetId = linked?.rawId ?? localId;
    if (linked && paths.length && !linked.files) return failure(`${linked.gateway} must be updated to receive files. Nothing was sent.`);
    const userId = owner === "local" ? undefined : owner;
    let files: RunFile[] = [];
    if (paths.length) {
      // A team run has no user, so it has no place to keep or open files.
      if (!input.fileAccess || teamRunAgent(owner) !== undefined) return failure("Files can't be attached here.");
      try {
        files = await snapshotRunFiles(paths, input.fileAccess, { agentId: callerAgentId, userId });
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    }
    /** The call failed: nothing keeps the snapshots. */
    const refuse = async <T>(result: T) => {
      await removeRunFiles(files);
      return result;
    };

    // No await from here to the insert, so the switch, the busy check and the hop count stay true.
    if (!agentConversationsOn()) return refuse(failure(CONVERSATIONS_OFF));
    if (resumed) {
      const busy = this.store.liveRunInSession(resumed.sessionKey, resumed.askedAgentId);
      if (busy) return refuse(failure(`That conversation is still working (run ${busy.id}). Call status with wait true to wait for it, or steer to add to it.`));
    }
    if (caller.kind === "agent-run" && (!parentRun || !isLive(this.store.getRun(parentRun.id)!))) return refuse(failure(RUN_NOT_FOUND));
    if (caller.kind === "chat" && this.stoppedTurns.has(caller.turnKey)) return refuse(failure("This turn was stopped."));
    const known = caller.kind === "agent-run"
      ? this.store.getConversation(parentRun!.conversationId)!
      : caller.kind === "background" ? this.store.conversationOfBackground(owner, callerAgentId, caller.source.run)
      : (caller.conversationId === undefined ? undefined : this.store.getConversation(caller.conversationId)) ??
        this.store.conversationByTurnKey(caller.turnKey);
    if (known?.stoppedAt !== undefined) return refuse(failure("This conversation was stopped."));
    const source = caller.kind === "background" ? caller.source : known && sourceOf(known);
    const rootAgentId = caller.kind === "background" ? callerAgentId : known?.originAgentId;
    // A stop of the job or webhook run can come during the awaits above.
    if (source && (input.signal?.aborted || this.store.backgroundEnd(rootAgentId!, source.run))) return refuse(failure("This turn was stopped."));
    const conversation = known ?? (caller.kind === "background"
      ? this.createBackgroundConversation(input) : this.createChatConversation(input));

    const runId = randomUUID();
    const sessionKey = resumed?.sessionKey ?? `agent:${randomUUID()}`;
    const limit = hopLimitOf(conversation);
    const callerName = getAgent(callerAgentId)?.name ?? callerAgentId;
    const remoteStart: RemoteStart | undefined = linked && {
      runId, conversationId: conversation.id, agent: targetId, message, callerId: callerAgentId, callerName,
      resumes: resumed?.id, hop: limit, hopLimit: limit, takesFiles: true, toolCallId: input.toolCallId, parentRunId: parentRun?.id, viaRunId: this.askedFrom(parentRun, linked.peer),
      ...(files.length && { files: wireFiles(files) }),
      ...((conversation.source || conversation.background) && { background: true as const }),
    };
    // A request with files is not a run until the other gateway has them.
    const requested = !!linked && (!!linked.needsApproval || files.length > 0);
    if (remoteStart && !this.links!.fits(remoteStart)) return refuse(failure(`The message is too large to send to ${linked!.gateway}.`));
    const inserted = this.store.insertRunWithHop({
      id: runId, conversationId: conversation.id, parentRunId: parentRun?.id ?? null, resumes: resumed?.id,
      callerAgentId, askedAgentId: targetId, askedGateway: linked?.gateway ?? localGateway, sessionKey, requestId: runId,
      toolCallId: input.toolCallId, task: message, status: "working", startedAt: this.now(),
      turnKey: caller.turnKey, ...(handOff ? { handedOff: 1 } : {}),
      ...(linked && { askedPeer: linked.peer, askedName: linked.name, askedRole: linked.role, askedAvatar: linked.avatar, openRemote: 1 }),
      ...(files.length && { files: JSON.stringify(files) }),
      ...(requested && { asking: 1, status: "waiting", ...(!linked!.needsApproval && { copying: 1 }) }),
    }, limit);
    if (!inserted.ok) {
      return refuse(failure(`You and ${target.name} have used all ${limit} hops in this conversation. Answer with what you have and say what is missing.`));
    }
    if (caller.turnKey !== undefined) {
      this.store.openGroup({ turnKey: caller.turnKey, conversationId: conversation.id, callerAgentId,
        parentRunId: parentRun?.id, callerRef: callerRef(caller) });
      this.schedulePump();
    }
    this.pending.add(runId);
    this.changed(runId);

    if (remoteStart) {
      const answer = await this.links!.start(linked!.peer, { ...remoteStart, hop: inserted.hop });
      if (answer.state === "refused" || answer.state === "denied") {
        this.pending.delete(runId);
        this.store.deleteRun(runId);
        this.changed(parentRun?.id ?? runId);
        return refuse(answer.state === "denied" ? failure(answer.error) : unknown());
      }
      if (answer.state === "failed") {
        this.settleRun(runId, { state: "failed", error: answer.error });
        this.store.updateRun(runId, { openRemote: 0 });
        return this.give(input, runId);
      }
      if (answer.state === "ok" || answer.state === "pending") this.store.updateRun(runId, { acked: 1 });
      if (answer.state === "ok") this.approveRequest(runId);
    } else {
      const source = sourceOf(conversation);
      const origin = source ? `the ${source.kind === "job" ? "scheduled job" : "webhook"} “${source.name}”`
        : conversation.originConversation === "main" ? "Main" : "a thread";
      let copies: RunFile[];
      try {
        copies = await deliverRunFiles(files, { agentId: targetId, userId });
      } catch (error) {
        this.settleRun(runId, { state: "failed", error: error instanceof Error ? error.message : String(error) });
        return this.give(input, runId);
      }
      const text = [`[from ${callerName} (agent), for ${teamRunAgent(owner) !== undefined ? "the team" : input.userName}, in ${origin}]\n` +
        `Your final answer goes back to ${callerName}. The user does not read this conversation. ` +
        `send_file attaches files to your answer.\n\n${message}`, runFileList(copies)].filter(Boolean).join("\n\n");
      if (!await this.admit(runId, targetId, sessionKey, owner, callerAgentId, callerName, text)) return this.give(input, runId);
    }
    const current = this.store.getRun(runId)!;
    if (handOff && isLive(current)) {
      const handedOffHint = sourceOf(conversation) ? BACKGROUND_HANDED_OFF_HINT : HANDED_OFF_HINT;
      return { runId, agent: askedAgentWireId(current), status: current.status, hop: inserted.hop, hopLimit: limit,
        hint: current.asking ? `${waitingHint(current)} ${handedOffHint}` : handedOffHint };
    }
    return this.waitForRun(input, this.store.getRun(runId)!, parentRun);
  }

  /** Adds a message to a live run of this agent. It never waits for the answer. */
  private async steer(input: AskToolInput, own: AgentRunRecord, message: string): Promise<unknown> {
    const { callerAgentId, owner } = input;
    if (!agentConversationsOn()) return failure(CONVERSATIONS_OFF);
    const resume = `call ask_agent with action resume and runId ${own.id}`;
    // Additions go only down the tree, so two agents that asked each other cannot pass the hop limit with them.
    const parentRun = this.callerRun(input);
    if (input.caller.kind === "agent-run" && !parentRun) return failure(RUN_NOT_FOUND);
    if (parentRun && own.parentRunId !== parentRun.id) {
      return failure("Your current run did not start that run, so you cannot add to it.");
    }
    if (own.askedPeer) return this.steerLinked(input, own, message, parentRun);
    const askable = await this.askable(owner, callerAgentId);
    if (!askable.some((agent) => agent.id === own.askedAgentId)) {
      return failure(`No agent "${own.askedAgentId}". You can ask: ${askable.map((agent) => agent.id).join(", ") || "none"}.`);
    }
    const host = await this.opts.hostFor(own.askedAgentId);
    // After a restart, the turns of the run need their watchers before an addition marks the run as followed.
    await this.reconcile();
    // The lane of the session also takes the reports, so the stored request ID is the one of the newest input.
    return this.inSession(own.sessionKey, async () => {
      if (!agentConversationsOn()) return failure(CONVERSATIONS_OFF);
      const run = this.store.getRun(own.id)!;
      if (!isLive(run)) return failure(`That run ended. Nothing was sent. For a new request, ${resume}.`);
      const stopped = this.stoppedFor(input, run, parentRun);
      if (stopped) return failure(stopped);
      const name = getAgent(callerAgentId)?.name ?? callerAgentId;
      const addition = await this.addToRun(host, run, { id: randomUUID(), message, from: `${name} (agent)`, name });
      if (!addition) return failure(`That run is ending. Nothing was sent. When it ends, ${resume}.`);
      return { ...this.snapshot(this.store.getRun(run.id)!), addition, hint: ADDITION_HINTS[addition] };
    });
  }

  /** Why the calling turn can no longer add to the run. */
  private stoppedFor(input: AskToolInput, run: AgentRunRecord, parentRun?: AgentRunRecord): string | undefined {
    const { caller } = input;
    const conversation = this.store.getConversation(run.conversationId)!;
    const source = sourceOf(conversation);
    if (parentRun && !isLive(this.store.getRun(parentRun.id)!)) return RUN_NOT_FOUND;
    if (conversation.stoppedAt !== undefined) return "This conversation was stopped.";
    if (input.signal?.aborted || (caller.kind === "chat" && this.stoppedTurns.has(caller.turnKey)) ||
      (source && this.store.backgroundEnd(conversation.originAgentId, source.run))) return "This turn was stopped.";
  }

  /** Admits an addition into the session of a local run, inside its lane. Undefined: no live turn could take it. */
  private async addToRun(host: AgentRunTargetHost, run: AgentRunRecord,
    { id, message, from, name }: { id: string; message: string; from: string; name: string }): Promise<AdditionPlace | undefined> {
    const owner = this.store.getConversation(run.conversationId)!.actingUser;
    const previousRequestId = run.requestId;
    const idle = this.held.has(run.id);
    // Stored before the admission, so that an answer of this moment cannot settle the run without the addition.
    this.store.addAddition({ id, runId: run.id, text: message, sentAt: this.now(), previousRequestId });
    this.store.updateRun(run.id, { requestId: id });
    const revert = () => {
      this.store.updateRun(run.id, { requestId: previousRequestId });
      this.store.removeAddition(id);
    };
    let admitted: Awaited<ReturnType<AgentRunTargetHost["addAgentMessage"]>>;
    try {
      admitted = await host.addAgentMessage({ sessionKey: run.sessionKey, owner, name, requestId: id, idle,
        placed: (place) => this.store.updateAddition(id, { open: 1, place }),
        text: `[from ${from}, adding to the request that is in progress]\n` +
          `This adds to the request that is in progress. ${name} gets only your last answer, ` +
          `so that answer must cover the request and all additions.\n\n${message}` });
    } catch (error) {
      revert();
      throw error;
    }
    if (!admitted) return void revert();
    this.store.updateAddition(id, { place: admitted.addition });
    if (idle) {
      // The addition starts a turn. The run waits again after it.
      this.held.delete(run.id);
      this.store.closeHandoffWait(run.id, this.now());
      this.resumeCaller(run.id);
    }
    this.follow(run.id, admitted.settled, id);
    this.changed(run.id);
    if (run.callerPeer) void this.announceRead(host, run, id).catch(() => { /* The store closed. */ });
    return admitted.addition;
  }

  /** The asking gateway learns at once when the agent got an addition. A lost notice costs one poll of its link. */
  private async announceRead(host: AgentRunTargetHost, { id, sessionKey }: AgentRunRecord, additionId: string) {
    while (!this.closed && isLive(this.store.getRun(id)!)) {
      if ((await host.agentAdditionReads(sessionKey, [additionId]))[additionId] !== undefined) return this.changed(id);
      await new Promise((resolve) => setTimeout(resolve, ADDITION_READ_POLL_MS).unref());
    }
  }

  private async steerLinked(input: AskToolInput, own: AgentRunRecord, message: string, parentRun?: AgentRunRecord): Promise<unknown> {
    const gateway = own.askedGateway!;
    const links = this.links!;
    const asked = askedAgentName(own);
    const resume = `call ask_agent with action resume and runId ${own.id}`;
    const ended = () => failure(`${asked} already finished, so nothing was sent. Its report is on its way. ` +
      `For a new request after the report, ${resume}.`);
    if (!isLive(own)) return failure(`That run ended. Nothing was sent. For a new request, ${resume}.`);
    const goesOn = `The run goes on. When it ends, ${resume}.`;
    if (!links.connected(own.askedPeer!)) return failure(`${gateway} is offline. Nothing was sent.`);
    if (!links.takesAdditions(own.askedPeer!)) return failure(`${gateway} can't receive additions. Nothing was sent. ${goesOn}`);
    if (own.asking) {
      return failure(`The request is still on its way to ${gateway}. Nothing was sent. ` +
        "Wait, or stop the request and start again with the whole message.");
    }
    const id = randomUUID();
    const add = { runId: own.id, additionId: id, callerId: input.callerAgentId, message };
    if (!links.fitsAddition(add)) return failure(`The message is too large to send to ${gateway}.`);
    let stopped: string | undefined;
    const answer = await links.add(own.askedPeer!, add, () => {
      const run = this.store.getRun(own.id)!;
      if (!isLive(run)) return false;
      stopped = this.stoppedFor(input, run, parentRun);
      if (stopped) return false;
      this.store.addAddition({ id, runId: run.id, text: message, sentAt: this.now(), previousRequestId: "" });
      return true;
    });
    if (!answer) return stopped ? failure(stopped) : ended();
    const run = () => this.snapshot(this.store.getRun(own.id)!);
    if (answer.state === "no-answer") {
      return { ...run(), addition: "not_confirmed", hint: `The link to ${gateway} gave no answer. The addition goes out ` +
        "again when the link is back. It cannot arrive twice. Do not send it again." };
    }
    if (answer.state === "waiting") {
      this.addAnswered(own.id, id, answer);
      return { ...run(), addition: "waiting_for_ok", hint: ADDITION_WAITS_HINT };
    }
    if (answer.state === "accepted") {
      this.store.updateAddition(id, { place: answer.addition });
      this.changed(own.id);
      return { ...run(), addition: answer.addition, hint: ADDITION_HINTS[answer.addition] };
    }
    this.store.removeAddition(id);
    if (answer.state === "ended") return ended();
    return failure(answer.state === "failed" ? answer.error : `${gateway} refused the addition. Nothing was sent. ${goesOn}`);
  }

  /** The additions that the linked gateway did not answer yet, oldest first. Only for a live run. */
  openAdditions(runId: string): RemoteAddition[] {
    const run = this.store.getRun(runId);
    if (!run?.askedPeer || !isLive(run)) return [];
    return this.store.additionsOf(runId).filter((addition) => addition.open)
      .map(({ id, text }) => ({ runId, additionId: id, callerId: run.callerAgentId, message: text }));
  }

  /** The answer of the linked gateway to an addition. Only "waiting" is not final. */
  addAnswered(runId: string, additionId: string, answer: Exclude<AdditionAnswer, { state: "no-answer" }>): void {
    const run = this.store.getRun(runId)!;
    const waited = !!this.store.addition(additionId)?.waits;
    if (answer.state === "waiting") {
      if (waited) return;
      this.store.updateAddition(additionId, { open: 1, waits: 1 });
    } else if (answer.state === "accepted") this.store.updateAddition(additionId, { place: answer.addition });
    else {
      this.store.updateAddition(additionId, { error: answer.state === "ended" ? `${askedAgentName(run)} had already finished.`
        : answer.state === "refused" ? `${run.askedGateway} refused it.` : answer.error });
    }
    this.changed(runId);
    // The runs above need the OK, or no longer need it.
    if (waited || answer.state === "waiting") this.changedAbove(runId);
  }

  /**
   * An addition that this link sends for a run that it asked for. It is safe to repeat.
   * `gate` can hold it back for the user. `known` gives the state of an addition that it has, and `admit`
   * runs right before the run gets the addition. An answer of one of them ends the call.
   */
  async addForPeer<Held = never>(peer: string, { runId, additionId, callerId, message }: RemoteAddition,
    gate?: { known: () => Held | undefined; admit: (run: AgentRunRecord) => Held | undefined }): Promise<PeerAdditionAnswer | Held> {
    const asked = this.store.getRun(runId);
    if (asked?.callerPeer !== peer || asked.askedPeer || asked.callerAgentId !== callerId) return { refused: true };
    // An ID names one addition of one run.
    if ((this.store.addition(additionId)?.runId ?? runId) !== runId) return { refused: true };
    const host = await this.opts.hostFor(asked.askedAgentId);
    // The host alone says whether the addition is in: then nothing else matters.
    const accepted = async () => {
      if (await host.agentSessionOutcome(asked.sessionKey, additionId) === undefined) return;
      const stored = this.store.addition(additionId);
      const addition = stored?.place ?? "next_step";
      if (stored?.open) this.store.updateAddition(additionId, { place: addition });
      return { addition };
    };
    const known = await accepted();
    if (known) return known;
    const held = gate?.known();
    if (held) return held;
    if (!agentConversationsOn()) return { error: CONVERSATIONS_OFF_ELSEWHERE };
    const askable = await this.askable(this.store.getConversation(asked.conversationId)!.actingUser, "");
    if (!askable.some((agent) => agent.id === asked.askedAgentId)) return { refused: true };
    await this.reconcile();
    return this.inSession(asked.sessionKey, async () => {
      const run = this.store.getRun(runId)!;
      if (!isLive(run) || this.store.getConversation(run.conversationId)!.stoppedAt !== undefined) return { ended: true as const };
      // Checked again with no await before the insert: the switch and the ID can change during the waits above.
      if (!agentConversationsOn()) return { error: CONVERSATIONS_OFF_ELSEWHERE };
      if ((this.store.addition(additionId)?.runId ?? runId) !== runId) return { refused: true as const };
      const waiting = gate?.admit(run);
      if (waiting) return waiting;
      const name = callerAgentName(run);
      const addition = await this.addToRun(host, run, { id: additionId, message, name, from: `${name} (agent) on ${run.callerGateway}` });
      return addition ? { addition } : { ended: true as const };
    });
  }

  /** The additions of a run, oldest first, with the time when the asked agent got each one. */
  async additionsOf(run: AgentRunRecord): Promise<NonNullable<AgentRunDetail["additions"]>> {
    const stored = this.store.additionsOf(run.id);
    if (!stored.length) return [];
    if (run.askedPeer) {
      return stored.map(({ id, text, sentAt, readAt, open, error, waits }) => {
        const failed = error ?? (open && !isLive(run) ? UNCONFIRMED : undefined);
        return { id, text, sentAt, ...(readAt != null && { readAt }), ...(failed && { error: failed }),
          ...(open && waits && !failed && { waitsForOk: true as const }) };
      });
    }
    const host = await this.opts.hostFor(run.askedAgentId);
    const reads = await host.agentAdditionReads(run.sessionKey, stored.map(({ id }) => id));
    // An addition that a crash left without its input is not accepted.
    return stored.filter(({ id, open }) => !open || reads[id] !== undefined)
      .map(({ id, text, sentAt }) => ({ id, text, sentAt, ...(reads[id] !== undefined && { readAt: reads[id] }) }));
  }

  private createBackgroundConversation({ callerAgentId, owner, caller }: AskToolInput): AgentConversationRecord {
    if (caller.kind !== "background") throw new Error("Only a job or webhook turn starts this conversation");
    const { source, requestText, requestAt, turnKey } = caller;
    return this.store.createConversation({
      id: randomUUID(), actingUser: owner, firstAgentId: callerAgentId, originAgentId: callerAgentId,
      originConversation: source.run, request: requestText, startedAt: Math.min(requestAt ?? this.now(), this.now()), turnKey,
      title: source.kind === "job" ? source.name : conversationTitle(requestText), source: JSON.stringify(source),
    });
  }

  /**
   * The state of a job or webhook run. `waiting`: it has runs without a delivered report, so it is not over.
   * `report`: the request ID of the last delivered report, whose turn holds the latest answer.
   * `ended`: a stop or a failure ended it, with the text of the failure.
   */
  backgroundState(agentId: string, run: string): { asked: boolean; waiting: boolean; report?: string; ended?: { failure: string | null } } {
    const groups = this.store.callerGroups(agentId, run);
    const report = groups.flatMap((group) => group.reportRequest ?? []).at(-1);
    const waiting = groups.some((group) => !group.delivered && this.store.groupRuns(group.turnKey).some((child) => !child.collected));
    const ended = this.store.backgroundEnd(agentId, run);
    return { asked: groups.length > 0, waiting, ...(report && { report }), ...(ended && { ended }) };
  }

  /** Drops the reports of a job or webhook run, so nothing wakes it, and stops the runs below it. */
  async stopBackground(agentId: string, run: string, by: string, failureText?: string): Promise<void> {
    // Stored before the groups close, so no digest takes an earlier answer as the final one.
    this.store.endBackground(agentId, run, by, failureText);
    const groups = this.store.callerGroups(agentId, run).filter((group) => !group.delivered);
    for (const group of groups) {
      this.store.closeGroup(group.turnKey);
      this.store.collectRequests(group.turnKey);
    }
    await Promise.all(groups.flatMap((group) => this.store.groupRuns(group.turnKey))
      .map((child) => this.stopRunTree(child.id, { label: by })));
    this.purgeRequests();
  }

  private createChatConversation({ callerAgentId, owner, caller }: AskToolInput): AgentConversationRecord {
    if (caller.kind !== "chat") throw new Error("Only a chat turn starts a conversation");
    const conversation = this.store.createConversation({
      id: randomUUID(), actingUser: owner, firstAgentId: callerAgentId, originAgentId: callerAgentId,
      originConversation: caller.sessionRef === "durable-main" ? "main" : caller.sessionRef,
      title: caller.threadTitle ?? conversationTitle(requestWords(caller.requestText)), threadTitle: caller.threadTitle,
      request: caller.requestText, requestId: caller.requestId,
      startedAt: Math.min(caller.requestAt ?? this.now(), this.now()), turnKey: caller.turnKey,
      surface: caller.surface, turnRequest: caller.turnRequest,
    });
    if (caller.deviceTurnToken) this.links?.chat(owner, conversation.id, caller.deviceTurnToken);
    return conversation;
  }

  /** The nearest run, from this one up, that the gateway of the link asked this gateway for. */
  private askedFrom(run: AgentRunRecord | undefined, peer: string): string | undefined {
    let current = run;
    while (current && !(current.callerPeer === peer && !current.askedPeer)) {
      current = current.parentRunId ? this.store.getRun(current.parentRunId) : undefined;
    }
    return current?.id;
  }

  /** True when this gateway asked for the run on this link, and the run is live in that conversation. */
  askedOn(runId: string | undefined, peer: string, conversationId: string): boolean {
    const run = runId === undefined ? undefined : this.store.getRun(runId);
    return !!run && run.askedPeer === peer && !run.callerPeer && run.conversationId === conversationId && isLive(run);
  }

  /** Gives the message to the host of a local agent. False: the run settled or stopped instead. */
  private async admit(runId: string, agentId: string, sessionKey: string, owner: string, callerAgentId: string, name: string, text: string) {
    try {
      const host = await this.opts.hostFor(agentId);
      return await this.inSession(sessionKey, async () => {
        // A stop can arrive before the host admits the message.
        if (!isLive(this.store.getRun(runId)!)) return false;
        this.admitted.set(sessionKey, runId);
        const { settled, firstEntry } = await host.runAgentMessage({ sessionKey, owner, callerAgentId, name, text, requestId: runId });
        if (firstEntry !== undefined) this.store.updateRun(runId, { firstEntry });
        this.follow(runId, settled);
        return true;
      });
    } catch (error) {
      this.settleRun(runId, { state: "failed", error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  /**
   * The rules for a request of a linked gateway. It changes nothing. A conversation that this gateway keeps takes a
   * request only below a run that this gateway asked for on that link.
   */
  async acceptance(peer: AgentRunPeer, start: RemoteStart): Promise<AgentRunAcceptance | undefined> {
    const existing = this.store.getRun(start.runId);
    if (existing) return existing.callerPeer === peer.key && !existing.askedPeer ? { ok: true } : { refused: true };
    const askable = await this.askable(peer.userId, "");
    // After the wait, so the switch stays true until the insert. An error and not a refusal, so the other agent reads why.
    if (!agentConversationsOn()) return { error: CONVERSATIONS_OFF_ELSEWHERE };
    if (!askable.some((agent) => agent.id === start.agent)) return { refused: true };
    const conversation = this.store.getConversation(start.conversationId);
    if (conversation && (conversation.actingUser !== peer.userId ||
      (conversation.originGateway === undefined && !this.askedOn(start.viaRunId, peer.key, conversation.id)))) return { refused: true };
    const resumed = start.resumes === undefined ? undefined : this.store.getRun(start.resumes);
    if (start.resumes !== undefined && (resumed?.callerPeer !== peer.key || resumed.askedPeer || resumed.callerAgentId !== start.callerId ||
      resumed.askedAgentId !== start.agent)) return { refused: true };
    if (resumed && this.store.liveRunInSession(resumed.sessionKey, start.agent)) return { error: "That conversation is still working." };
  }

  /** The run that asks, when this gateway knows it below the run that it asked for. */
  async parentOf({ parentRunId, viaRunId, conversationId }: RemoteStart): Promise<string | undefined> {
    const known = () => {
      const parent = parentRunId === undefined ? undefined : this.store.getRun(parentRunId);
      return parent?.conversationId === conversationId ? parent.id : undefined;
    };
    if (!known() && parentRunId !== undefined && viaRunId !== undefined && this.store.getRun(viaRunId)?.askedPeer) {
      await this.links?.sync(viaRunId).catch(() => {});
    }
    return known();
  }

  /** Starts a run that an agent of a linked gateway asks for. */
  async accept(peer: AgentRunPeer, start: RemoteStart, userName: string, files: RunFile[] = []): Promise<AgentRunAcceptance> {
    const refusal = await this.acceptance(peer, start);
    if (refusal) return refusal;
    const parentRunId = await this.parentOf(start);
    // The reads above wait, so the rules are checked again. No await from here to the insert.
    const late = await this.acceptance(peer, start);
    if (late) return late;
    const { userId, key } = peer;
    let conversation = this.store.getConversation(start.conversationId);
    const kept = conversation !== undefined && conversation.originGateway === undefined;
    const resumed = start.resumes === undefined ? undefined : this.store.getRun(start.resumes);
    // The limit of the home gateway can change between two requests of one conversation.
    if (conversation) this.store.setHopLimit(conversation.id, start.hopLimit);
    conversation ??= this.store.createConversation({
      id: start.conversationId, actingUser: userId, firstAgentId: start.callerId, originAgentId: start.callerId,
      originGateway: peer.name, originConversation: "main", request: "", title: "", startedAt: this.now(),
      turnKey: `peer:${start.conversationId}`, hopLimit: start.hopLimit, ...(start.background && { background: 1 }),
    });
    const sessionKey = resumed?.sessionKey ?? `agent:${randomUUID()}`;
    const run = {
      id: start.runId, conversationId: conversation.id, parentRunId: parentRunId ?? (kept ? start.viaRunId! : null), resumes: start.resumes,
      callerAgentId: start.callerId, callerGateway: peer.name, callerPeer: key, callerName: start.callerName,
      askedAgentId: start.agent, sessionKey, requestId: start.runId, toolCallId: start.toolCallId ?? "", task: start.message,
      status: "working" as const, startedAt: this.now(), ...(files.length && { files: JSON.stringify(files) }), ...(start.takesFiles && { callerFiles: 1 }),
    };
    // The gateway that keeps the conversation holds the hop limit.
    const limit = hopLimitOf(conversation);
    if (!kept) this.store.insertRun({ ...run, hop: start.hop });
    else if (!this.store.insertRunWithHop(run, limit).ok) {
      return { error: `You and ${getAgent(start.agent)?.name ?? start.agent} have used all ${limit} hops in this conversation.` };
    }
    this.pending.add(start.runId);
    this.changed(start.runId);
    const name = start.callerName;
    const text = [`[from ${name} (agent) on ${peer.name}, for ${userName}]\n` +
      `${name} is on another computer and can't open your files. Your final answer goes back to ${name} and must contain what ${name} needs. ` +
      `send_file attaches files to your answer. The user does not read this conversation.\n\n${start.message}`, runFileList(files)]
      .filter(Boolean).join("\n\n");
    // The sender keeps the gateway name: a local agent can have the same ID.
    void this.admit(start.runId, start.agent, sessionKey, userId, `${start.callerId}@${peer.name}`, name, text).catch(() => {});
    return { ok: true };
  }

  /** Stores the limit that the home gateway applies now to the conversation of a run that this link asked for. */
  applyHopLimit(peer: string, runId: string, hopLimit: number): void {
    const run = this.store.getRun(runId);
    if (run?.callerPeer === peer && !run.askedPeer) this.store.setHopLimit(run.conversationId, hopLimit);
  }

  /** The limit that this gateway applies to the conversation of a run. */
  hopLimitFor(runId: string): number {
    const run = this.store.getRun(runId);
    return hopLimitOf(run && this.store.getConversation(run.conversationId));
  }

  /** The run that this link asked for, and all runs below it that the reading gateway does not run itself. */
  async runsForPeer(peer: string, runId: string): Promise<RemoteRun[] | undefined> {
    // Read first, so that the states below are all of one moment.
    const additions = new Map<string, NonNullable<AgentRunDetail["additions"]>>();
    for (const run of [this.store.getRun(runId), ...this.store.descendantsOf(runId)]) {
      if (run && !run.askedPeer && this.store.additionsOf(run.id).length) additions.set(run.id, await this.additionsOf(run));
    }
    const top = this.store.getRun(runId);
    if (!top || top.callerPeer !== peer || top.askedPeer) return;
    const own = new Set<string>();
    const below = this.store.descendantsOf(runId).reverse().filter((run) => {
      if (run.askedPeer !== peer && !own.has(run.parentRunId!)) return true;
      own.add(run.id);
      return false;
    });
    return [top, ...below].map((run): RemoteRun => ({
      id: run.id, parentRunId: run === top ? null : run.parentRunId, resumes: run.resumes, callerAgentId: run.callerAgentId,
      callerName: callerAgentName(run), askedAgentId: run.askedAgentId, askedName: askedAgentName(run),
      askedRole: getAgent(run.askedAgentId)?.role, toolCallId: run.toolCallId, task: run.task, status: run.status,
      startedAt: run.startedAt, endedAt: run.endedAt, hop: run.hop, error: run.error,
      stoppedBy: runStoppedBy(run), owed: this.owedTo(run.id),
      reply: run.reply, ...(run === top && run.status !== "stopped" && run.replyFiles && { files: wireFiles(parseRunFiles(run.replyFiles)) }),
      waits: this.store.waitsFor(run.id).map(wireWait),
      ...(additions.get(run.id)?.length && {
        additions: additions.get(run.id)!.map(({ text, ...addition }) => ({ ...addition, ...(run !== top && { text }) })),
      }),
    }));
  }

  async stopForPeer(peer: string, runId: string, stoppedBy: string): Promise<void> {
    // The link can also stop each run below a run that it asked for.
    if (this.askedFrom(this.store.getRun(runId), peer) !== undefined) await this.stopRunTree(runId, { label: stoppedBy });
  }

  /** The files of the request and of the reply, for the run detail. A stopped run brings no reply files. */
  filesOf(run: AgentRunRecord) {
    const reply = isLive(run) || run.status === "stopped" ? [] : parseRunFiles(run.replyFiles);
    return { files: parseRunFiles(run.files), replyFiles: reply };
  }

  /** The steps of a run of this gateway, for a viewer who can open its detail. Undefined: the viewer cannot. */
  async stepsForViewer(viewerOwner: string, runId: string): Promise<Omit<KeptSteps, "fullView"> | undefined> {
    const found = await this.detailVisible(viewerOwner, runId);
    if (!found || found.run.askedPeer) return;
    const { run } = found;
    const host = await this.opts.hostFor(run.askedAgentId);
    const trace = await host.agentRunTrace(run.sessionKey, run.firstEntry, this.lastEntryOf(run), run.requestId);
    const tree = await this.visibleTree(viewerOwner, run.conversationId);
    return { steps: tree.steps(trace, run.id), ...toPublicRunFiles(this.filesOf(run)) };
  }

  keptSteps(runId: string): KeptSteps | undefined {
    const kept = this.store.keptSteps(runId);
    return kept && JSON.parse(kept.answer) as KeptSteps;
  }
  /** True when the kept steps were read after the run ended. */
  stepsFinal(runId: string): boolean { return !!this.store.keptSteps(runId)?.final; }
  /** Replaces the kept steps. Undefined deletes them. */
  keepSteps(runId: string, answer: KeptSteps | undefined, final: boolean): void {
    this.store.keepSteps(runId, answer && JSON.stringify(answer), final);
  }

  openOffline(peer: string) { return this.store.openOffline(peer); }
  startOffline(peer: string, startedAt: number): void { this.store.startOffline(peer, startedAt); }
  endOffline(peer: string, minimum: number): void { this.store.endOffline(peer, this.now(), minimum); }
  offlineDuring(run: AgentRunRecord) {
    return run.askedPeer ? this.store.offlinePeriods(run.askedPeer, run.startedAt, run.endedAt ?? this.now()) : [];
  }

  /** True when this link asked for this run or for a run above it. */
  askedOver(runId: string, peer: string): boolean { return this.askedFrom(this.store.getRun(runId), peer) !== undefined; }

  /** The run that a `send_file` call of this agent run adds to. */
  replyTarget(sessionKey: string, askedAgentId: string) {
    const id = this.admitted.get(sessionKey);
    const run = id === undefined ? this.store.liveRunInSession(sessionKey, askedAgentId) : this.store.getRun(id);
    if (!run || !isLive(run) || run.askedAgentId !== askedAgentId) return;
    const userId = this.store.getConversation(run.conversationId)!.actingUser;
    return {
      userId: userId === "local" ? undefined : userId,
      refusal: teamRunAgent(userId) !== undefined ? "Files can't be attached here."
        : run.callerPeer && !run.callerFiles
        ? `${run.callerGateway} must be updated to receive files. Nothing was sent.` : undefined,
      attach: async (file: RunFile) => {
        // A caller on this gateway gets its copy now. A linked caller asks for the file later.
        const [copy] = run.callerPeer ? [file] : await this.deliverReplyFiles(run.id, [file]);
        this.addReplyFile(run.id, copy!);
      },
    };
  }

  /**
   * Gives the asking agent its copies of reply files, in the folder of the conversation that asked.
   * Throws when that conversation is a thread that is refused now.
   */
  async deliverReplyFiles(runId: string, files: readonly RunFile[]): Promise<RunFile[]> {
    const run = this.store.getRun(runId)!;
    const conversation = this.store.getConversation(run.conversationId)!;
    const userId = conversation.actingUser;
    const ref = (run.turnKey ? this.store.group(run.turnKey)?.callerRef : undefined) ??
      (run.parentRunId ? undefined : conversation.originConversation);
    const session = ref?.startsWith("thread:")
      ? await (await this.opts.hostFor(run.callerAgentId)).replyFilesSession(ref)
      : DURABLE_MAIN_SESSION_ID;
    return deliverRunFiles(files, { agentId: run.callerAgentId, userId: userId === "local" ? undefined : userId }, session);
  }

  /** A stopped run of a linked gateway brings no reply files: removes the ones that arrived. */
  dropReplyFiles(runId: string): void {
    const run = this.store.getRun(runId);
    if (!run?.askedPeer) return;
    const files = parseRunFiles(run.replyFiles);
    if (!files.length) return;
    this.store.updateRun(runId, { replyFiles: "[]" });
    const userId = this.store.getConversation(run.conversationId)!.actingUser;
    void discardRunFiles(files, { agentId: run.callerAgentId, userId: userId === "local" ? undefined : userId })
      .catch((error: unknown) => console.warn("[agent-runs] Could not delete run files", error));
  }

  addReplyFile(runId: string, file: RunFile): void {
    const files = parseRunFiles(this.store.getRun(runId)?.replyFiles)
      .filter((other) => file.remoteId === undefined || other.remoteId !== file.remoteId);
    this.store.updateRun(runId, { replyFiles: JSON.stringify([...files, file]) });
  }

  /** A file that this link may read: of a live request to it, or of the ended reply of a run that it asked for. */
  fileForPeer(peer: string, runId: string, fileId: string): RunFile | undefined {
    const run = this.store.getRun(runId);
    if (!run) return;
    const request = run.askedPeer === peer && !run.callerPeer && !!run.asking && isLive(run);
    const reply = run.callerPeer === peer && !run.askedPeer && !isLive(run) && run.status !== "stopped";
    if (!request && !reply) return;
    return parseRunFiles(request ? run.files : run.replyFiles).find((file) => file.fileId === fileId);
  }

  /** The files of a request are on their way. It then needs no OK. */
  requestCopying(runId: string, committed = false): void {
    const run = this.store.getRun(runId);
    if (!run?.asking || !isLive(run) || run.copying === 2 || (run.copying === 1 && !committed)) return;
    this.store.updateRun(runId, { copying: committed ? 2 : 1 });
    this.changedAbove(runId);
  }

  /** The copy of a request failed. A stop keeps the other gateway from a late start. */
  dropRequest(runId: string, error: string): void {
    const run = this.store.getRun(runId);
    if (!run?.asking || !isLive(run)) return;
    this.store.updateRun(runId, { stopPending: run.askedGateway });
    this.denyRequest(runId, error);
  }

  private purgeRequests() {
    this.removeFiles(this.store.purgeRequests());
  }

  private removeFiles(files: RunFile[]) {
    if (files.length) void removeRunFiles(files).catch((error: unknown) => console.warn("[agent-runs] Could not delete run files", error));
  }

  /** The user of the linked computer allowed the request: it is a run now. */
  approveRequest(runId: string): void {
    const run = this.store.getRun(runId);
    if (!run?.asking || !isLive(run)) return;
    // Only now the request is a run.
    this.store.updateRun(runId, { asking: 0, status: "working", startedAt: this.now() });
    this.changed(runId);
    this.changedAbove(runId);
  }

  /** The request ended without the OK of the user. The asking agent gets the error, and no run starts. */
  denyRequest(runId: string, error: string): void {
    if (!this.store.getRun(runId)?.asking) return;
    this.store.updateRun(runId, { openRemote: 0 });
    this.settleRun(runId, { state: "failed", error });
  }

  linkChat(conversationId: string, peer: string, chat: LinkedChat): void { this.store.linkChat(conversationId, peer, chat); }
  linkedChat(conversationId: string, peer: string) { return this.store.linkedChat(conversationId, peer); }

  /** True while a request below the run waits for the answer of the user. */
  needsOk(runId: string): boolean {
    return this.store.descendantsOf(runId).some((run) => this.runNeedsOk(run)) || !!this.links?.needsOk(runId);
  }

  /** True while a request that the first agent itself made waits for the OK of the user. */
  firstNeedsOk(conversationId: string): boolean {
    const origin = this.store.getConversation(conversationId)?.originAgentId;
    return this.store.runsInConversation(conversationId).some((run) => run.parentRunId === null &&
      (this.runNeedsOk(run) || (run.callerAgentId === origin && !!this.links?.additionWaits(run.id))));
  }

  /** The request of the run, or an addition to it, waits for the user of the linked computer. */
  private runNeedsOk(run: AgentRunRecord): boolean {
    if (run.asking) return !run.copying && isLive(run);
    return !!run.askedPeer && isLive(run) && additionWaits(run, this.store.additionsOf(run.id));
  }

  /** True when the agent asked for a run, so it can still read and stop it. */
  hasRuns(input: Pick<AskToolInput, "caller" | "callerAgentId" | "owner">): boolean {
    return this.store.listForCaller(input.callerAgentId, input.owner, 1, this.teamConversationId(input)).length > 0;
  }

  openRemoteRuns() { return this.store.openRemoteRuns(); }

  stopSent(runId: string): void {
    this.store.clearStopPending(runId);
    this.purgeRequests();
  }

  /** Sends the change of a linked run to the listeners, for example when its gateway disconnects. */
  touch(runId: string): void { this.changed(runId); }

  /**
   * Applies the state that the linked gateway gave for a run that was asked there. Undefined: it does not know the run.
   * Applying a state twice changes nothing.
   */
  applyRemote(runId: string, runs: RemoteRun[] | undefined): void {
    const top = this.store.getRun(runId);
    if (!top?.askedPeer || !top.openRemote) return;
    if (!runs) {
      // Stays open until the state is stored, so that a crash between the writes is recovered.
      this.settleRun(runId, { state: "failed", error: `The request did not reach ${top.askedGateway}` });
      this.store.updateRun(runId, { openRemote: 0 });
      return;
    }
    const peer = top.askedPeer;
    const [remoteTop, ...below] = runs;
    if (!remoteTop || remoteTop.id !== runId) return;
    // The whole status must be one tree below the requested run, or nothing of it is written.
    const tree = new Set([runId]);
    for (const remote of below) {
      const known = this.store.getRun(remote.id);
      if (!remote.parentRunId || !tree.has(remote.parentRunId) || (known && (known.askedPeer !== peer ||
        known.conversationId !== top.conversationId || known.parentRunId !== remote.parentRunId))) return;
      tree.add(remote.id);
    }
    for (const remote of below) {
      let run = this.store.getRun(remote.id);
      if (!run) {
        // Stop ends the conversation: a late snapshot adds no run.
        if (this.store.getConversation(top.conversationId)?.stoppedAt !== undefined) continue;
        this.store.insertRun({
          id: remote.id, conversationId: top.conversationId, parentRunId: remote.parentRunId, resumes: remote.resumes,
          callerAgentId: remote.callerAgentId, callerPeer: peer, callerGateway: top.askedGateway, callerName: remote.callerName,
          askedAgentId: remote.askedAgentId, askedPeer: peer, askedGateway: top.askedGateway, askedName: remote.askedName,
          askedRole: remote.askedRole, askedAvatar: remote.askedAvatar, sessionKey: `peer:${remote.id}`, requestId: remote.id, toolCallId: remote.toolCallId,
          task: remote.task, status: "working", startedAt: remote.startedAt, hop: remote.hop,
        });
        run = this.store.getRun(remote.id)!;
        this.changed(run.id);
      }
      this.applyState(run, remote);
    }
    if (!top.acked) this.store.updateRun(runId, { acked: 1 });
    // Before the run settles, so that its report names them. The status lists each addition that arrived.
    if (remoteTop.status !== "working" && remoteTop.status !== "waiting") {
      for (const { id, open, waits } of this.store.additionsOf(runId)) {
        if (!open || !waits || remoteTop.additions?.some((addition) => addition.id === id)) continue;
        this.store.updateAddition(id, { error: `The run ended before ${askedAgentName(top)} got it.` });
        this.changedAbove(runId);
      }
    }
    this.applyState(this.store.getRun(runId)!, remoteTop);
    if (remoteTop.status !== "working" && remoteTop.status !== "waiting") this.store.updateRun(runId, { openRemote: 0 });
  }

  /** Stores what the linked gateway says about accepted additions. True: one of them changed. */
  private applyAdditions(runId: string, additions: NonNullable<RemoteRun["additions"]>): boolean {
    let changed = false;
    for (const { id, text, sentAt, readAt } of additions) {
      let stored = this.store.addition(id);
      if (stored && stored.runId !== runId) continue;
      if (!stored) {
        // The texts of the top run are not sent back: this gateway has them.
        if (text === undefined) continue;
        this.store.addAddition({ id, runId, text, sentAt, previousRequestId: "" });
        stored = this.store.addition(id)!;
      } else if (!stored.open && !stored.error && (readAt === undefined || stored.readAt === readAt)) continue;
      this.store.updateAddition(id, { readAt });
      if (stored.waits) this.changedAbove(runId);
      changed = true;
    }
    return changed;
  }

  private applyState(run: AgentRunRecord, remote: RemoteRun): void {
    // Also for a stopped run: its gateway can say late that an addition arrived.
    if (this.applyAdditions(run.id, remote.additions ?? [])) this.changed(run.id);
    // A stopped run stays stopped, also when the other side finished in the meantime.
    if (run.status === "stopped") return;
    const final = remote.status !== "working" && remote.status !== "waiting";
    const waitsChanged = JSON.stringify(this.store.waitsFor(run.id).map(wireWait)) !== JSON.stringify(remote.waits.map(wireWait));
    if (waitsChanged) this.store.replaceWaits(run.id, remote.waits);
    const owedRunIds = JSON.stringify(remote.owed);
    const owedChanged = owedRunIds !== (run.owedRunIds ?? "[]");
    if (owedChanged) this.store.updateRun(run.id, { owedRunIds });
    if (!final) {
      if (!isLive(run) || (run.status === remote.status && !waitsChanged && !owedChanged)) return;
      this.store.updateRun(run.id, { status: remote.status });
      this.changed(run.id);
      return;
    }
    // A late result replaces the failure that the offline limit set.
    if (!isLive(run) && run.status === remote.status && run.reply === remote.reply && run.error === remote.error) return;
    if (remote.error === undefined) this.store.clearRunError(run.id);
    this.store.updateRun(run.id, {
      status: remote.status, endedAt: Math.max(run.startedAt, remote.endedAt ?? this.now()),
      reply: remote.reply, error: remote.error, stoppedByLabel: remote.stoppedBy,
    });
    this.finished(run.id);
  }

  /** The gateway of the run was offline too long. The run stays open for a late result. */
  failOffline(runId: string): void {
    const run = this.store.getRun(runId);
    if (!run?.askedPeer || !isLive(run)) return;
    const below = this.store.descendantsOf(runId).filter(isLive);
    for (const target of [...below, run]) {
      // A request must not wait on its computer after the asking agent has the error.
      if (target.asking) this.store.updateRun(target.id, { openRemote: 0, stopPending: run.askedGateway });
      this.settleRun(target.id, { state: "failed", error: `${run.askedGateway} is offline` });
    }
  }

  /** Settles the run when the host reports, with or without a waiting caller. `requestId` is the input that `settled` is about. */
  private follow(runId: string, settled: Promise<AgentChildOutcome>, requestId = this.store.getRun(runId)?.requestId): void {
    this.pending.add(runId);
    const settle = (outcome: AgentChildOutcome) => {
      const run = this.store.getRun(runId);
      if (!run || !isLive(run)) return;
      // The turn that left a withdrawn addition behind decides how the run ends.
      if (unread(outcome)) return;
      if (run.requestId === requestId) return this.settleRun(runId, outcome);
      // A wake-up or an addition gave the run a newer input.
      void this.endOlder(run, requestId!, outcome).catch(() => { /* The store closed before the run settled. */ });
    };
    void settled.then(
      settle,
      (error: unknown) => settle({ state: "failed", error: error instanceof Error ? error.message : String(error) }),
    ).catch(() => { /* The store closed before the run settled. */ });
  }

  /**
   * The end of an input that the run no longer follows. It settles the run in two cases: the host did not admit the newer
   * input, or the turn ended and left the newer addition in the queue.
   */
  private endOlder({ id, sessionKey, askedAgentId }: AgentRunRecord, requestId: string, outcome: AgentChildOutcome): Promise<void> {
    return this.inSession(sessionKey, async () => {
      const run = this.store.getRun(id);
      if (!run || !isLive(run)) return;
      if (run.requestId === requestId) return this.settleRun(id, outcome);
      // A turn that answered takes its queued additions along. Only a stopped or failed one leaves them behind.
      if (outcome.state === "done" || !this.store.addition(run.requestId)) return;
      const host = await this.opts.hostFor(askedAgentId);
      if (await host.withdrawAgentAdditions(sessionKey, run.requestId)) this.settleRun(id, outcome);
    });
  }

  /** Follows a live run that no host promise follows, after a restart. "live": its turn still works. */
  private async rejoin(run: AgentRunRecord): Promise<void> {
    const host = await this.opts.hostFor(run.askedAgentId);
    let requestId = run.requestId;
    let outcome = await host.agentSessionOutcome(run.sessionKey, requestId);
    // An addition that the host never got, or that it withdrew: the turn before it decides.
    for (let addition = this.store.addition(requestId); addition && (outcome === undefined || unread(outcome));
      addition = this.store.addition(requestId)) {
      if (outcome === undefined) this.store.removeAddition(requestId);
      requestId = addition.previousRequestId;
      this.store.updateRun(run.id, { requestId });
      outcome = await host.agentSessionOutcome(run.sessionKey, requestId);
    }
    if (outcome !== "live") return this.settleRun(run.id, outcome ?? { state: "failed", error: INTERRUPTED });
    const watch = (input: string) => this.follow(run.id, host.watchAgentSession(run.sessionKey, input)
      .catch(() => ({ state: "failed" as const, error: INTERRUPTED })), input);
    watch(requestId);
    // The turns before an addition can still fail and leave it in the queue.
    for (let addition = this.store.addition(requestId); addition; addition = this.store.addition(addition.previousRequestId)) {
      watch(addition.previousRequestId);
    }
  }

  private async waitForRun(input: AskToolInput, run: AgentRunRecord, parentRun?: AgentRunRecord) {
    const { signal, waitLimitMs } = input;
    const callerAgent = getAgent(run.callerAgentId);
    const limit = waitLimitMs ?? (callerAgent && !isPiSdk(callerAgent.sdk) ? askAgentWaitMs() : Infinity);
    let waitId: number | undefined;
    if (parentRun && isLive(this.store.getRun(run.id)!)) {
      this.store.updateRun(parentRun.id, { status: "waiting" });
      waitId = this.store.openWait(parentRun.id, this.now(), [run.id]);
      this.changed(parentRun.id);
    }

    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const waiters = this.waiters.get(run.id) ?? new Set();
    this.waiters.set(run.id, waiters.add(finish));
    const timer = limit === Infinity ? undefined : setTimeout(finish, limit);
    signal?.addEventListener("abort", finish);
    let poll: NodeJS.Timeout | undefined;
    const check = async () => {
      // Only one recovery of a run at a time: the one of the restart goes first.
      await this.reconcile();
      if (!this.pending.has(run.id)) await this.recover(run);
      if (isLive(this.store.getRun(run.id)!) && !this.pending.has(run.id)) poll = setTimeout(() => void check().catch(finish), POLL_MS);
    };
    try {
      if (signal?.aborted || !isLive(this.store.getRun(run.id)!)) finish();
      else void check().catch(finish);
      await finished;
    } finally {
      clearTimeout(timer);
      clearTimeout(poll);
      signal?.removeEventListener("abort", finish);
      waiters.delete(finish);
    }

    if (waitId !== undefined) {
      this.store.closeWait(waitId, this.now());
      this.resumeCaller(parentRun!.id);
    }
    const current = this.store.getRun(run.id)!;
    if (!isLive(current)) return this.give(input, run.id);
    const { hint, ...state } = { hint: undefined, ...this.snapshot(current) };
    return { ...state, hint: current.asking ? waitingHint(current) : [hint, STILL_WORKING_HINT].filter(Boolean).join(" ") };
  }

  /** Asks the host about a run that no host promise follows. */
  private async recover(run: AgentRunRecord): Promise<void> {
    // The link follows a run of a linked gateway.
    if (run.askedPeer) return;
    try {
      await this.rejoin(this.store.getRun(run.id)!);
    } catch {
      this.settleRun(run.id, { state: "failed", error: INTERRUPTED });
    }
  }

  private changed(runId: string): void {
    const run = this.store.getRun(runId);
    const conversation = run && this.store.getConversation(run.conversationId);
    if (!run || !conversation) return;
    const origin = conversation.originGateway ? `${conversation.originAgentId}@${conversation.originGateway}` : conversation.originAgentId;
    // A request is not a run. Only the runs above it change, because they now need the OK or no longer need it.
    if (run.asking) this.changedAbove(runId);
    else this.opts.onChanged?.(conversation.actingUser, { ...run, callerAgentId: callerAgentWireId(run) }, origin, conversation.roomId);
    let accepted: AgentRunRecord | undefined = run;
    while (accepted && !(accepted.callerPeer && !accepted.askedPeer)) {
      accepted = accepted.parentRunId ? this.store.getRun(accepted.parentRunId) : undefined;
    }
    if (accepted && !run.asking) this.links?.changed(accepted.callerPeer!, accepted.id);
  }

  private changedAbove(runId: string): void {
    const parentRunId = this.store.getRun(runId)?.parentRunId;
    if (parentRunId) this.changed(parentRunId);
  }

  private resumeCaller(runId: string): void {
    if (this.held.has(runId) || this.store.getRun(runId)?.status !== "waiting" || this.store.waitsFor(runId).some((wait) => wait.endedAt === undefined)) return;
    this.store.updateRun(runId, { status: "working" });
    this.changed(runId);
  }

  /** Closes the waits on a run that reached a terminal status, and wakes its waiters. */
  private finished(runId: string): void {
    this.pending.delete(runId);
    this.store.closeHandoffWait(runId, this.now());
    // A run that ends takes the mark of a waiting addition with it.
    if (this.store.additionsOf(runId).some((addition) => addition.waits)) this.changedAbove(runId);
    for (const wait of this.store.openWaitsContaining(runId)) {
      this.store.closeWait(wait.id, this.now());
      this.resumeCaller(wait.runId);
    }
    this.changed(runId);
    this.links?.ended(runId);
    for (const wake of this.waiters.get(runId) ?? []) wake();
    this.waiters.delete(runId);
    this.held.delete(runId);
    const status = this.store.getRun(runId)?.status;
    if (status === "failed" || status === "stopped") {
      // Nobody can receive the reports of its own runs.
      for (const group of this.store.openGroups().filter((open) => open.parentRunId === runId)) {
        this.store.closeGroup(group.turnKey);
        this.store.collectRequests(group.turnKey);
        for (const child of this.store.groupRuns(group.turnKey)) void this.stopRunTree(child.id, child.callerAgentId);
      }
    }
    this.schedulePump();
  }

  settleRun(runId: string, outcome: AgentChildOutcome): void {
    const run = this.store.getRun(runId);
    if (!run || !isLive(run)) return;
    if (outcome.state === "done" && this.hold(runId)) return;
    this.store.updateRun(runId, {
      status: outcome.state,
      endedAt: this.now(),
      ...(outcome.state === "done" ? { reply: outcome.reply, answerEntry: outcome.answerEntry } : {}),
      ...(outcome.state === "failed" ? { error: outcome.error } : {}),
    });
    this.finished(runId);
  }

  /** An agent run is not done while it has runs that it handed off and did not get. */
  private hold(runId: string): boolean {
    const owed = this.store.openGroups().filter((group) => group.parentRunId === runId &&
      this.store.groupRuns(group.turnKey).some((run) => !run.collected));
    if (!owed.length) return false;
    for (const group of owed) this.store.endTurn(group.turnKey);
    this.held.add(runId);
    this.pending.add(runId);
    this.store.openHandoffWait(runId, this.now(), owed.flatMap((group) => this.store.groupRuns(group.turnKey))
      .filter((run) => !run.collected).map((run) => run.id));
    this.store.updateRun(runId, { status: "waiting" });
    this.changed(runId);
    for (const group of owed) for (const run of this.store.groupRuns(group.turnKey)) this.changed(run.id);
    this.schedulePump();
    return true;
  }

  private schedulePump(): void {
    if (this.pumping) this.pumpAgain = true;
    if (this.closed || this.pumpTimer || this.pumping) return;
    this.pumpTimer = setTimeout(() => {
      this.pumpTimer = undefined;
      void this.pump();
    }, POLL_MS);
    this.pumpTimer.unref?.();
  }

  /** Ends turns and delivers complete groups, one at a time. Polls, so it holds no admission lane. */
  private async pump(): Promise<void> {
    this.pumping = true;
    let again = false;
    try {
      for (const { turnKey } of this.store.openGroups()) {
        if (this.closed) return;
        if (this.undeliverable.has(turnKey)) continue;
        try {
          if (await this.advance(turnKey)) again = true;
          this.deliveryErrors.delete(turnKey);
        } catch {
          again = true;
          await this.countDeliveryError(turnKey).catch(() => {});
        }
      }
    } finally {
      this.pumping = false;
      if (again || this.pumpAgain) {
        this.pumpAgain = false;
        this.schedulePump();
      }
    }
  }

  /** A job or webhook run cannot wait for a delivery that throws each time. */
  private async countDeliveryError(turnKey: string): Promise<void> {
    const errors = (this.deliveryErrors.get(turnKey) ?? 0) + 1;
    this.deliveryErrors.set(turnKey, errors);
    const group = this.store.group(turnKey);
    if (errors < DELIVERY_ERROR_LIMIT || !group || group.delivered) return;
    const conversation = this.store.getConversation(group.conversationId)!;
    if (sourceOf(conversation) || conversation.background) await this.cannotDeliver(conversation, group);
  }

  /** Returns true when the group needs another look. */
  private async advance(turnKey: string): Promise<boolean> {
    const group = this.store.group(turnKey);
    if (!group || group.delivered) return false;
    const conversation = this.store.getConversation(group.conversationId)!;
    const parent = group.parentRunId ? this.store.getRun(group.parentRunId) : undefined;
    if (parent && !isLive(parent)) {
      this.store.closeGroup(turnKey);
      return false;
    }
    const owner = conversation.actingUser;
    const caller = getAgent(group.callerAgentId);
    if (!caller || !(teamRunAgent(owner) !== undefined ? durableAgentEligible(caller)
      : await durableModeFor(owner === "local" ? undefined : owner, caller))) {
      await this.cannotDeliver(conversation, group);
      return false;
    }
    // A team run can lose the use of an agent while the runs below it work. A report must not wake that agent.
    const teamAgent = teamRunAgent(owner);
    if (teamAgent !== undefined && group.callerAgentId !== teamAgent) {
      const { canTeamRunUseAgent } = await import("@mage/extension-multi-user");
      if (!canTeamRunUseAgent(teamAgent, group.callerAgentId)) {
        await this.cannotDeliver(conversation, group);
        return false;
      }
    }
    const host = await this.opts.hostFor(group.callerAgentId);
    if (!group.turnOver) {
      if (await host.agentTurnLive(group.callerRef, conversation.actingUser, turnKey)) return true;
      if (this.closed || this.store.group(turnKey)?.delivered) return false;
      this.store.endTurn(turnKey);
      for (const run of this.store.groupRuns(turnKey)) if (!run.collected) this.changed(run.id);
    }
    const runs = this.store.groupRuns(turnKey).filter((run) => !run.collected);
    if (!runs.length) {
      this.store.closeGroup(turnKey);
      return false;
    }
    // A finished run wakes the pump again.
    if (runs.some(isLive)) return false;
    // An agent run takes the report only after its own turn ended.
    if (parent && !this.held.has(parent.id)) return true;

    const reports = runs.map((run): AgentReport => ({
      run: run.id, agentId: askedAgentWireId(run), name: askedAgentName(run),
      status: run.status as AgentReport["status"], text: run.reply ?? "", endedAt: run.endedAt!,
      ...(run.error === undefined ? {} : { error: run.error }),
      ...(runStoppedBy(run) === undefined ? {} : { stoppedBy: runStoppedBy(run) }),
    }));
    const lists = new Map(runs.map((run) => [run.id, runFileList(replyFilesOf(run))]));
    const undelivered = new Map(runs.map((run) => [run.id, notDelivered(run, this.store.additionsOf(run.id))]));
    const requestId = "agent-report:" + turnKey;
    const deliver = async () => {
      // An addition can start a turn of the agent run while this waits for its lane.
      if (parent && !this.held.has(parent.id)) return true;
      const release = await this.opts.enterIngress?.(owner);
      const result = await host.deliverAgentReport({
        owner: conversation.actingUser, ref: group.callerRef, requestId, reports, conversationId: conversation.id,
        text: reportText(parent ? parent.task : conversation.request,
          parent ? this.store.additionsOf(parent.id).map((addition) => addition.text) : [], reports, lists, undelivered, this.hops(conversation, group.callerAgentId), !parent && !!conversation.source),
        ...(!parent && conversation.requestId && group.callerRef === conversation.originConversation ? { request: { id: conversation.requestId, text: conversation.request } } : {}),
        due: () => !this.closed && !this.store.group(turnKey)?.delivered,
      }).finally(release);
      if (result.state !== "admitted") {
        if (result.state === "unavailable") await this.cannotDeliver(conversation, group);
        return result.state === "busy";
      }
      this.removeFiles(this.store.markDelivered(turnKey, parent?.id, requestId, this.now()));
      if (parent && result.settled) {
        this.held.delete(parent.id);
        this.resumeCaller(parent.id);
        this.follow(parent.id, result.settled);
      }
      return false;
    };
    return parent ? this.inSession(parent.sessionKey, deliver) : deliver();
  }

  /** A chat gets the report at the next start. A job, webhook or agent run below one fails, or it would wait forever. */
  private async cannotDeliver(conversation: AgentConversationRecord, group: AgentRunGroup): Promise<void> {
    const source = sourceOf(conversation);
    if (!source && !conversation.background) {
      this.undeliverable.add(group.turnKey);
      return;
    }
    const failureText = "The reports of the asked agents could not be delivered.";
    // Its failure report goes up, and the end of the run stops the runs below it.
    if (group.parentRunId) return this.settleRun(group.parentRunId, { state: "failed", error: failureText });
    // A linked gateway has only the marker, and each of its groups has a parent run.
    if (source) await this.stopBackground(group.callerAgentId, source.run, "the failure of the run", failureText);
  }

  private inSession<T>(sessionKey: string, operation: () => Promise<T>): Promise<T> {
    const result = (this.sessionQueues.get(sessionKey) ?? Promise.resolve()).then(operation);
    const tail: Promise<void> = result.then(() => {}, () => {}).then(() => {
      if (this.sessionQueues.get(sessionKey) === tail) this.sessionQueues.delete(sessionKey);
    });
    this.sessionQueues.set(sessionKey, tail);
    return result;
  }

  private stopSession({ id, askedAgentId, askedPeer, sessionKey }: AgentRunRecord, after = Promise.resolve()): Promise<void> {
    if (askedPeer) return after.then(() => this.links?.sync(id)).catch(() => {});
    return this.inSession(sessionKey, async () => {
      await after;
      await (await this.opts.hostFor(askedAgentId)).stopAgentSession(sessionKey);
    }).catch(() => {});
  }

  async stopRunTree(runId: string, by: string | { label: string }): Promise<void> {
    const run = this.store.getRun(runId);
    if (!run) return;
    // The run goes first: a linked gateway that stops a child first lets the run above it go on with the child's result.
    await this.stopRuns([run, ...this.store.descendantsOf(runId).reverse()], by);
  }

  /** `beforeWake` runs after the stop is stored and before any caller that waits for these runs goes on. */
  private async stopRuns(runs: AgentRunRecord[], by: string | { label: string }, beforeWake?: () => Promise<void>): Promise<void> {
    // A run that only failed because of the offline limit can still work on its gateway.
    const targets = runs.filter((target) => isLive(target) || (target.status === "failed" && target.openRemote));
    // Mark all runs before a waiter wakes, so that no run of the tree can settle or start another.
    for (const target of targets) {
      const label = typeof by === "string" ? by : by.label;
      this.store.updateRun(target.id, { status: "stopped", endedAt: this.now(),
        ...(typeof by === "string" ? { stoppedBy: by } : { stoppedByLabel: label }),
        // The linked gateway gets the name to show, not the stored form.
        ...(target.askedPeer && { stopPending: typeof by === "string" ? stoppedByName(by) : label }) });
    }
    // All stops register before the first await, so a resume waits for them. They run once `beforeWake` ends.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    // A stop of a linked gateway can wait for the link, so the caller does not wait for it.
    const stops = targets.map((target) => {
      const stopped = this.stopSession(target, gate);
      return target.askedPeer ? undefined : stopped;
    });
    try {
      await beforeWake?.();
      for (const target of targets) this.finished(target.id);
    } finally {
      release();
    }
    await Promise.all(stops);
  }

  /** The request IDs of the turns that count for the first agent: the request, then each report that woke it. */
  private turnRequests(conversation: AgentConversationRecord): string[] {
    const rootGroups = this.store.conversationGroups(conversation.id).filter((group) => !group.parentRunId);
    const source = sourceOf(conversation);
    // A job or webhook run admits its first input with its own key.
    if (source) return [source.run, ...rootGroups.map((group) => "agent-report:" + group.turnKey)];
    return [
      // Old conversations have no request ID: the turn key names their first turn.
      conversation.turnRequest ?? "turn:" + conversation.turnKey,
      ...rootGroups.flatMap((group) => {
        const id = "web:agent-report:" + group.turnKey;
        // The report of a closed thread goes to Main with this suffix.
        return conversation.originConversation === "main" ? [id] : [id, id + ":main"];
      }),
    ];
  }

  private async firstPart(conversation: AgentConversationRecord, runs: AgentRunRecord[], visible: Set<string>): Promise<FirstAgentPart> {
    let turns: ChatTurn[] | undefined;
    if (!conversation.originGateway && visible.has(conversation.originAgentId)) {
      try {
        const host = await this.opts.hostFor(conversation.originAgentId);
        turns = await host.chatTurns(conversation.originConversation, conversation.actingUser, this.turnRequests(conversation));
      } catch {
        // The page stays readable without the chat.
      }
    }
    const stored = new Map(this.store.runsInConversation(conversation.id).map((run) => [run.id, run]));
    const waitingFor = runs.filter((run) => isLive(run) && stored.get(run.id)!.parentRunId === null);
    // A report waits while its group is open and the first agent does not have each result.
    const due = this.store.conversationGroups(conversation.id).some((group) => !group.parentRunId && !group.delivered &&
      this.store.groupRuns(group.turnKey).some((run) => !run.collected));
    const last = turns?.at(-1);
    const writing = turns?.some((turn) => turn.state === "live") ?? false;
    const status: AgentRunStatus = waitingFor.length ? "waiting" : writing ? "working" : due ? "waiting"
      : conversation.stoppedAt !== undefined ? "stopped" : last && last.state !== "live" ? last.state : "done";
    const settled = !writing && !due && !runs.some(isLive);
    const ends = (turns ?? []).flatMap((turn) => turn.endedAt ?? []);
    return {
      status, waitingFor, readable: !!turns, turns: turns ?? [],
      steps: this.visibleSteps(turns?.flatMap((turn) => turn.items) ?? [], conversation.id, null, visible),
      ...(settled && last?.reply !== undefined && { reply: last.reply }),
      ...(ends.length && status !== "working" && status !== "waiting" && { endedAt: Math.max(...ends) }),
    };
  }

  /**
   * The steps of one agent of a conversation without the calls that name a hidden run. `keepUnnamed` also keeps the
   * calls that name no run, for example a refused start.
   */
  private visibleSteps<T extends StepItem>(items: T[], conversationId: string, parentRunId: string | null, visible: Set<string>,
    keepUnnamed = false) {
    const started = new Map(this.store.runsInConversation(conversationId)
      .filter((run) => run.parentRunId === parentRunId).map((run) => [run.toolCallId, run.id]));
    return visibleAskCalls(items, started, (runId) => {
      const run = runId === undefined ? undefined : this.store.getRun(runId);
      return run ? !!run.askedPeer || visible.has(run.askedAgentId) : keepUnnamed;
    });
  }

  /** The local agents that this viewer can use. They decide which past runs the viewer can see. */
  private async visibleAgents(viewerOwner: string): Promise<Set<string>> {
    // No agent has this caller ID, so no agent is left out as the caller.
    return new Set((await this.askable(viewerOwner, "__none__")).map((agent) => agent.id));
  }

  /** A pending label can name an agent that has no call to check yet. So only a viewer of each agent reads it. */
  private canSeePendingActivity(visible: Set<string>): boolean {
    const config = loadConfig();
    return !config.extensions?.multiUser?.enabled || config.agents.every((agent) => visible.has(agent.id));
  }

  /**
   * The visible runs of a conversation, and the steps of one run for this viewer. The steps have no call that names a
   * hidden run, also of a deleted agent. When a configured agent can be hidden from the viewer, the steps also have no
   * pending label and no call that names no run.
   */
  async visibleTree(viewerOwner: string, conversationId: string) {
    const visible = await this.visibleAgents(viewerOwner);
    const pending = this.canSeePendingActivity(visible);
    return {
      runs: this.visibleRuns(conversationId, visible),
      steps: <T extends { items: StepItem[]; live: StepItem | null }>(trace: T, runId: string): T => ({
        ...trace,
        items: this.visibleSteps(trace.items, conversationId, runId, visible, pending),
        live: trace.live && {
          ...this.visibleSteps([trace.live], conversationId, runId, visible, pending)[0],
          ...(!pending && { activity: undefined }),
        },
      }),
    };
  }

  /** One conversation for its own page. Undefined: the viewer may not see it. `endedAt` is absent while it is live. */
  async conversationView(viewerOwner: string, id: string): Promise<AgentConversationView | undefined> {
    const stored = this.store.getConversation(id);
    // A room conversation follows the access to its room: `roomConversationView`.
    if (!stored || stored.roomId !== undefined || !(await this.ownersOf(viewerOwner)).includes(stored.actingUser)) return;
    const visible = await this.visibleAgents(viewerOwner);
    if (!this.visibleRuns(id, visible).length) return;
    // The runs are read after the chat, so that a run that started meanwhile is not missing.
    let first = await this.firstPart(stored, this.visibleRuns(id, visible), visible);
    const runs = this.visibleRuns(id, visible);
    if (runs.some(isLive) && first.status !== "working" && first.status !== "waiting") first = await this.firstPart(stored, runs, visible);
    const live = runs.some(isLive) || first.status === "working" || first.status === "waiting";
    return {
      conversation: this.titled(id, runs), runs, first,
      ...(live ? {} : { endedAt: Math.max(first.endedAt ?? 0, ...runs.map((run) => run.endedAt ?? run.startedAt)) }),
    };
  }

  /** A room conversation for its own page. `rooms` are the rooms that the viewer can open now. */
  roomConversationView(id: string, rooms: string[]): ConversationEntry | undefined {
    const stored = this.store.getConversation(id);
    if (stored?.roomId === undefined || !rooms.includes(stored.roomId)) return;
    const entry = this.conversationEntry(id, new Set());
    return entry.runs.length ? entry : undefined;
  }

  /** The bars of the rows of one conversation page. Waits come from all runs, names only from the visible ones. */
  async timeline(viewerOwner: string, view: AgentConversationView): Promise<AgentConversationTimeline> {
    const { conversation, runs, first } = view;
    const visible = await this.visibleAgents(viewerOwner);
    const templates = await readToolLabels();
    const now = this.now();
    const live = view.endedAt === undefined;
    const from = conversation.startedAt, to = view.endedAt ?? now;
    const shown = new Set(runs.map((run) => run.id));
    const pending = this.canSeePendingActivity(visible);
    const all = this.store.runsInConversation(conversation.id);
    const byId = new Map(all.map((run) => [run.id, run]));
    const awaited = (runId: string) => {
      const run = byId.get(runId);
      return run && !run.asking ? { name: askedAgentName(run), startedAt: run.startedAt, live: isLive(run), shown: shown.has(runId) } : undefined;
    };
    const groups = this.store.conversationGroups(conversation.id);
    const bars: AgentConversationTimeline["bars"] = {};

    for (const run of runs) {
      const running = isLive(run);
      const waits = this.store.waitsFor(run.id);
      // An older run whose turn ended while it waited for a report has no stored wait.
      const unrecorded = !waits.some((wait) => wait.handed_off) && groups.some((group) => group.parentRunId === run.id && group.turnOver &&
        this.store.groupRuns(group.turnKey).some((child) => child.handedOff && !child.collected));
      if (unrecorded) {
        bars[run.id] = unknownBars(from, to, run.startedAt, run.endedAt ?? now, running);
        continue;
      }
      const trace = await this.timelineTrace(run);
      const steps = trace && this.visibleSteps(allItems(trace), conversation.id, run.id, visible);
      bars[run.id] = cutTimelineBars({
        from, to, live: running,
        turns: [{ startedAt: run.startedAt, endedAt: run.endedAt }],
        waits, run: awaited, offline: this.offlineDuring(run),
        steps: timelineSteps(steps ?? [], templates),
        ...(running && trace && { liveLabel: timelineLiveLabel(trace.live ? steps!.at(-1) : undefined, templates, pending) }),
      });
    }

    if (!first.readable) return { now, bars: { ...bars, first: unknownBars(from, to, from, to, live) } };
    const turns = first.turns;
    const steps = this.visibleSteps(turns.flatMap(allItems), conversation.id, null, visible);
    const background = !!conversation.source;
    const liveTurn = turns.find((turn) => turn.state === "live");
    bars.first = cutTimelineBars({
      from, to, live: first.status === "working" || first.status === "waiting",
      ...firstAgentTimes(turns, all.filter((run) => run.parentRunId === null), groups, background),
      run: awaited, steps: timelineSteps(steps, templates),
      // The run detail of the first agent has no live part, so it never shows the label of a pending call.
      ...(liveTurn && { liveLabel: timelineLiveLabel(liveTurn.live ? steps.at(-1) : undefined, templates, false) }),
    });

    let asides: AgentConversationTimeline["asides"];
    if (!background && !conversation.originGateway) {
      const host = await this.opts.hostFor(conversation.originAgentId);
      asides = await host.chatAsides(conversation.originConversation, conversation.actingUser, from, to, this.turnRequests(conversation));
    }
    return { now, bars, ...(asides?.length && { asides }) };
  }

  /**
   * The bars of one room conversation page. The caller checked the access to the room, so names and labels are those
   * of the run detail. The room does not store the run of the first agent: its waits come from the runs that its
   * messages asked for.
   */
  async roomTimeline({ view: { conversation, runs }, endedAt, first, stepsOf }: {
    view: ConversationEntry;
    endedAt?: number;
    /** `complete`: each turn and message of the first agent has its steps. */
    first: Pick<RoomRunTrace, "items" | "live"> & { complete: boolean; status: AgentRunStatus; stoppedByLabel?: string };
    /** The steps that the run detail of the run shows. Undefined: they are not here. */
    stepsOf: (run: AgentRunRecord) => Promise<Pick<RoomRunTrace, "items" | "live"> & { complete: boolean } | undefined>;
  }): Promise<AgentConversationTimeline> {
    const templates = await readToolLabels();
    const now = this.now();
    const from = conversation.startedAt, to = endedAt ?? now;
    const byId = new Map(runs.map((run) => [run.id, run]));
    const awaited = (runId: string) => {
      const run = byId.get(runId);
      return run && { name: askedAgentName(run), startedAt: run.startedAt, live: isLive(run), shown: true };
    };
    const cut = (running: boolean, turns: TimelineSpan[], waits: TimelineWait[], trace?: Pick<RoomRunTrace, "items" | "live">) => {
      const steps = trace ? allItems(trace) : [];
      return cutTimelineBars({
        from, to, live: running, turns, waits, run: awaited, steps: timelineSteps(steps, templates),
        ...(running && trace && { liveLabel: timelineLiveLabel(trace.live ?? undefined, templates, true) }),
      });
    };
    const bars: AgentConversationTimeline["bars"] = {};
    for (const run of runs) {
      const running = isLive(run);
      const waits = this.store.waitsFor(run.id);
      // A run that asked and ended without a stored wait is older than the stored waits.
      const unrecorded = !running && !waits.some((wait) => wait.handed_off) && runs.some((child) => child.parentRunId === run.id);
      const trace = unrecorded ? undefined : await this.keptTrace(run, () => stepsOf(run));
      bars[run.id] = trace
        ? cut(running, [{ startedAt: run.startedAt, endedAt: run.endedAt }], waits, trace)
        : unknownBars(from, to, run.startedAt, run.endedAt ?? now, running);
    }
    const { running, waits, endedAt: firstEndedAt } = roomFirstTimes(first, runs);
    bars.first = !first.complete || (!running && firstEndedAt === undefined) ? unknownBars(from, to, from, to, running)
      : cut(running, [{ startedAt: from, endedAt: firstEndedAt }], waits, first);
    return { now, bars };
  }

  /** The steps of an ended run are read once. Without them the row stays readable, without its labels. */
  private async keptTrace(run: AgentRunRecord,
    load: () => Promise<Pick<RoomRunTrace, "items" | "live"> & { complete?: boolean } | undefined>) {
    const key = `${run.id}:${run.requestId}`;
    const kept = this.endedTraces.get(key);
    if (kept) return kept;
    try {
      const trace = await load();
      // An incomplete trace is not used and not kept, so a later read can have all of it.
      if (trace?.complete === false) return;
      if (trace && !isLive(run)) {
        this.endedTraces.set(key, trace);
        if (this.endedTraces.size > ENDED_TRACE_LIMIT) this.endedTraces.delete(this.endedTraces.keys().next().value!);
      }
      return trace;
    } catch {
      // The row stays readable without its labels.
    }
  }

  /** Undefined: the steps are not here, as for a linked run. */
  private async timelineTrace(run: AgentRunRecord) {
    if (run.askedPeer || !getAgent(run.askedAgentId)) return;
    return this.keptTrace(run, async () => (await this.opts.hostFor(run.askedAgentId))
      .agentRunTrace(run.sessionKey, run.firstEntry, this.lastEntryOf(run), run.requestId));
  }

  /**
   * Stops all of one conversation. The stop, the closed report groups and the stopped runs are stored before any wait,
   * so nothing can start a run or deliver a report after it. The caller checked that the viewer can see it.
   */
  async stopConversation(id: string, by: string): Promise<void> {
    const conversation = this.store.getConversation(id)!;
    this.store.markStopped(id, this.now(), by);
    const requests = this.turnRequests(conversation);
    for (const group of this.store.conversationGroups(id)) {
      this.store.closeGroup(group.turnKey);
      this.store.collectRequests(group.turnKey);
    }
    // The groups are closed, so this only ends the job or webhook run. It is stored before any wait.
    const source = sourceOf(conversation);
    const backgroundEnded = source && this.stopBackground(conversation.originAgentId, source.run, stoppedByName(by));
    const runs = this.store.runsInConversation(id);
    await this.stopRuns(runs, by, async () => {
      // The turn of the first agent stops before its ask_agent call can give it the stopped result.
      try {
        const host = await this.opts.hostFor(conversation.originAgentId);
        await host.stopChatTurn(conversation.originConversation, conversation.actingUser, requests);
      } catch (error) {
        console.warn("[agent-runs] Could not stop the turn of the first agent", error);
      }
    });
    await backgroundEnded;
    this.purgeRequests();
    const last = this.store.runsInConversation(id).filter((run) => !run.asking).at(-1);
    if (last) this.changed(last.id);
  }

  async stopTurn(turnKey: string, stoppedBy = "user"): Promise<void> {
    this.stoppedTurns.add(turnKey);
    this.store.closeGroup(turnKey);
    // A finished run can still have live descendants.
    for (const run of this.store.groupRuns(turnKey)) await this.stopRunTree(run.id, stoppedBy);
    this.store.collectRequests(turnKey);
    this.purgeRequests();
  }

  reconcile(): Promise<void> {
    return this.reconciled ??= (async () => {
      for (const run of this.store.liveRuns()) {
        if (run.askedPeer || this.pending.has(run.id)) continue;
        await this.recover(run);
      }
      this.schedulePump();
    })();
  }

  async listVisible(viewerOwner: string, agentId: string, options: { conversation?: string; limit: number; before?: string; rooms?: string[] }): Promise<AgentRunRecord[]> {
    const visible = await this.visibleAgents(viewerOwner);
    return this.store.listForAgent(agentId, await this.ownersOf(viewerOwner), options).filter((run) => run.messageId || run.askedPeer || visible.has(run.askedAgentId));
  }

  /** The thread of a conversation got a title or a new one. */
  setThreadTitle(owner: string, agentId: string, conversation: string, title: string): void {
    for (const id of this.store.setThreadTitle(owner, agentId, conversation, title)) {
      const last = this.store.runsInConversation(id).filter((run) => !run.asking).at(-1);
      if (last) this.changed(last.id);
    }
  }

  private async pageFilter(owner: string, { agent, q, rooms = [], here }: ConversationPageQuery): Promise<{ filter: PageFilter; visible: Set<string> }> {
    const visible = await this.visibleAgents(owner);
    const needle = q ? fold(q) : null;
    const named = needle === null ? [] : loadConfig().agents.filter((entry) => fold(entry.name).includes(needle)).map((entry) => entry.id);
    return { visible, filter: { users: JSON.stringify(await this.ownersOf(owner)), visible: JSON.stringify([...visible]), rooms: JSON.stringify(rooms), agent: agent ?? null, q: needle, named: JSON.stringify(named), here: Number(!!here) } };
  }

  /** The counts and the agent filter of the pages. Both ignore the filter and the search. */
  private overview(filter: PageFilter): Omit<AgentRunOverview, "next"> {
    const all = { ...filter, agent: null, q: null, named: "[]" };
    const { asked, caller } = this.store.pageAgentRuns(all);
    const agents = new Map<string, AgentRef>();
    for (const run of caller) {
      agents.set(callerAgentWireId(run), { agentId: callerAgentWireId(run), name: callerAgentName(run),
        ...(run.callerPeer ? { gateway: run.callerGateway } : { localId: run.callerAgentId }) });
    }
    // A run that asks an agent also has its avatar.
    for (const run of asked) {
      agents.set(askedAgentWireId(run), { agentId: askedAgentWireId(run), name: askedAgentName(run),
        ...(run.askedPeer ? { avatar: run.askedAvatar, gateway: run.askedGateway } : { localId: run.askedAgentId }) });
    }
    const live = this.store.pageLive(all);
    for (const id of live.agents) agents.set(id, { ...agents.get(id)!, working: true });
    return { counts: { conversations: live.conversations.length, agents: live.agents.length }, live: live.conversations, agents: [...agents.values()].sort((a, b) => a.name.localeCompare(b.name)),
      access: [...JSON.parse(filter.visible) as string[], ...(JSON.parse(filter.users) as string[]).slice(1), ...JSON.parse(filter.rooms) as string[]].sort().join() };
  }

  /** The runs of a conversation that the viewer can see, each under its nearest visible parent. */
  private visibleRuns(conversationId: string, visible: Set<string>): AgentRunRecord[] {
    const all = this.store.runsInConversation(conversationId);
    const byId = new Map(all.map((run) => [run.id, run]));
    const shown = new Set(all.filter((run) => run.messageId ? run.roomRole === "run"
      : !run.asking && (run.askedPeer || visible.has(run.askedAgentId))).map((run) => run.id));
    return all.filter((run) => shown.has(run.id)).map((run) => {
      let parent = run.parentRunId;
      while (parent && !shown.has(parent)) parent = byId.get(parent)?.parentRunId ?? null;
      return { ...run, parentRunId: parent };
    });
  }

  /** `runs` are the visible runs of the conversation, oldest first. */
  private titled(id: string, runs: AgentRunRecord[]): AgentConversationRecord {
    const conversation = this.store.getConversation(id)!;
    return conversation.title ? conversation : { ...conversation, title: conversationTitle(runs[0]?.task ?? "") };
  }

  private conversationEntry(id: string, visible: Set<string>): ConversationEntry {
    const runs = this.visibleRuns(id, visible);
    return {
      conversation: this.titled(id, runs), runs,
      ...(runs.some(isLive) ? {} : { endedAt: Math.max(...runs.map((run) => run.endedAt ?? run.startedAt)) }),
    };
  }

  /** All running conversations on the first page, then one page of ended ones. */
  async conversationPage(owner: string, query: ConversationPageQuery):
    Promise<AgentRunOverview & { running: ConversationEntry[]; items: ConversationEntry[] }> {
    const { filter, visible } = await this.pageFilter(owner, query);
    const entry = ({ id }: PagePosition) => this.conversationEntry(id, visible);
    const running = query.before ? [] : this.store.conversationPositions(filter, true, -1);
    const ended = this.store.conversationPositions(filter, false, query.limit + 1, query.before);
    const page = ended.slice(0, query.limit);
    return {
      ...this.overview(filter), running: running.map(entry), items: page.map(entry),
      ...(ended.length > page.length && { next: pageCursor(page.at(-1)!) }),
    };
  }

  /** All live runs on the first page, then one page of the others. */
  async runPage(owner: string, query: ConversationPageQuery):
    Promise<AgentRunOverview & { items: { run: AgentRunRecord; conversation: AgentConversationRecord; visibleRunIds: Set<string> }[] }> {
    const { filter, visible } = await this.pageFilter(owner, query);
    const live = query.before ? [] : this.store.pageRuns(filter, true, -1);
    const rest = this.store.pageRuns(filter, false, query.limit + 1, query.before);
    const page = rest.slice(0, query.limit);
    const conversations = new Map<string, AgentRunRecord[]>();
    const items = [...live, ...page].map((found) => {
      const runs = conversations.get(found.conversationId) ?? this.visibleRuns(found.conversationId, visible);
      conversations.set(found.conversationId, runs);
      return { run: runs.find((run) => run.id === found.id)!, conversation: this.titled(found.conversationId, runs),
        visibleRunIds: new Set(runs.map((run) => run.id)) };
    });
    const last = page.at(-1);
    return { ...this.overview(filter), items, ...(rest.length > page.length && { next: pageCursor({ time: last!.startedAt, id: last!.id }) }) };
  }

  /** `rooms` are the rooms that the viewer can open. */
  async detailVisible(viewerOwner: string, runId: string, rooms: string[] = []): Promise<{ run: AgentRunRecord; conversation: AgentConversationRecord } | undefined> {
    const run = this.store.getRun(runId);
    const conversation = run && this.store.getConversation(run.conversationId);
    if (!run || !conversation) return undefined;
    if (conversation.roomId !== undefined) {
      return rooms.includes(conversation.roomId) && run.roomRole === "run" ? { run, conversation } : undefined;
    }
    if (!(await this.ownersOf(viewerOwner)).includes(conversation.actingUser)) return undefined;
    const visible = await this.visibleAgents(viewerOwner);
    return !run.asking && (run.askedPeer || visible.has(run.askedAgentId))
      ? { run, conversation: this.titled(conversation.id, this.visibleRuns(conversation.id, visible)) } : undefined;
  }

  /**
   * The conversations of these runs, from one visibility sweep: each with its title and its visible run IDs.
   * `facts` has no entry for a conversation without a visible run.
   */
  async conversationsWithVisibility(viewerOwner: string, runs: AgentRunRecord[]) {
    const visible = await this.visibleAgents(viewerOwner);
    const conversations = new Map<string, AgentConversationRecord>();
    const visibleRunIds = new Map<string, Set<string>>();
    const facts: AgentConversationFacts[] = [];
    for (const id of new Set(runs.map((run) => run.conversationId))) {
      const shown = this.visibleRuns(id, visible);
      // The rows of the caller can belong to a room that was deleted since.
      if (!shown.length && !this.store.getConversation(id)) continue;
      const conversation = this.titled(id, shown);
      conversations.set(id, conversation);
      visibleRunIds.set(id, new Set(shown.map((run) => run.id)));
      if (!shown.length) continue;
      const origin = conversation.originGateway ? `${conversation.originAgentId}@${conversation.originGateway}` : conversation.originAgentId;
      facts.push({
        id, startedAt: conversation.startedAt,
        ...(shown.some(isLive) ? {} : { endedAt: Math.max(...shown.map((run) => run.endedAt ?? run.startedAt)) }),
        agents: new Set([origin, ...shown.flatMap((run) => [callerAgentWireId(run), askedAgentWireId(run)])]).size,
        working: new Set(shown.filter((run) => run.status === "working").map(askedAgentWireId)).size,
        runs: shown.length + 1,
      });
    }
    return { conversations, visibleRunIds, facts };
  }

  /** The last entry that belongs to the run. Undefined for an unanswered run that is the latest in its session. */
  lastEntryOf(run: AgentRunRecord): number | undefined {
    if (run.answerEntry !== undefined) return run.answerEntry;
    const next = this.store.nextFirstEntry(run);
    return next === undefined ? undefined : next - 1;
  }

  /** Runs that an agent run waits for after its turn ended. */
  owedTo(runId: string): string[] {
    const run = this.store.getRun(runId);
    if (run?.askedPeer) {
      return (JSON.parse(run.owedRunIds ?? "[]") as string[]).filter((id) => {
        const owed = this.store.getRun(id);
        return owed && isLive(owed);
      });
    }
    return this.store.openGroups().filter((group) => group.parentRunId === runId)
      .flatMap((group) => this.store.groupRuns(group.turnKey).filter((run) => !run.collected && isLive(run)).map((run) => run.id));
  }

  /** The agents that work below the handed-off runs of a chat, each once, oldest run first. */
  async working(viewerOwner: string, agentId: string, conversation: string): Promise<AgentRunRecord[]> {
    const roots = await this.listVisible(viewerOwner, agentId, { conversation, limit: -1 });
    const visible = await this.visibleAgents(viewerOwner);
    const runs = roots.filter((run) => run.handedOff && isLive(run))
      .flatMap((run) => [run, ...this.store.descendantsOf(run.id)])
      .filter((run) => run.status === "working" && (run.askedPeer ? this.links?.connected(run.askedPeer) : visible.has(run.askedAgentId)))
      .sort((a, b) => a.startedAt - b.startedAt);
    return runs.filter((run, index) => runs.findIndex((other) => askedAgentWireId(other) === askedAgentWireId(run)) === index);
  }

  /** The agents that run for this viewer now, in any chat. */
  workingAgentIds(viewerOwner: string): Set<string> { return this.store.workingAgentIds(viewerOwner); }

  /** The runs from the first agent down to this run. */
  pathOf(run: AgentRunRecord): AgentRunRecord[] {
    const path = [run];
    for (let parent = run.parentRunId; parent; parent = path[0].parentRunId) {
      const above = this.store.getRun(parent);
      if (!above) break;
      path.unshift(above);
    }
    return path;
  }

  /** The runs that this run asked for, oldest first, with the visibility rule of the run list. */
  async childrenOf(viewerOwner: string, run: AgentRunRecord): Promise<AgentRunRecord[]> {
    const visible = await this.visibleAgents(viewerOwner);
    return this.store.runsInConversation(run.conversationId)
      // A request without an answer is not a run.
      .filter((child) => !child.asking && child.parentRunId === run.id &&
        (child.messageId ? child.roomRole === "run" : child.askedPeer || visible.has(child.askedAgentId)));
  }

  runById(runId: string) { return this.store.getRun(runId); }
  conversationById(id: string) { return this.store.getConversation(id); }
  waitsFor(runId: string) { return this.store.waitsFor(runId); }

  close(): void {
    this.closed = true;
    clearTimeout(this.pumpTimer);
    this.store.close();
  }
}
