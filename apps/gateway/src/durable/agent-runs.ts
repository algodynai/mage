import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { isPiSdk, type AgentConfig, type RoomRunTrace } from "@mage/shared";
import { assertCliRuntimeRun, isCliRuntimeAgent } from "../agent-management/cli-runtimes.js";
import { envLimit } from "../config/limits.js";
import { getAgent, loadConfig } from "../config/index.js";
import { durableModeFor } from "../durable-mode/resolve.js";
import { requireActorExecution } from "../extensions/runtime.js";

export type AgentRunStatus = "working" | "waiting" | "done" | "failed" | "stopped";

export type AgentRunRecord = {
  id: string; conversationId: string; parentRunId: string | null; resumes?: string;
  callerAgentId: string; callerGateway?: string; askedAgentId: string; askedGateway?: string;
  sessionKey: string; requestId: string; toolCallId: string; task: string; status: AgentRunStatus;
  startedAt: number; endedAt?: number; reply?: string; error?: string; stoppedBy?: string;
  hop: number; firstEntry?: number; answerEntry?: number;
};

export type AgentConversationRecord = {
  id: string; actingUser: string; firstAgentId: string; originAgentId: string; originGateway?: string;
  /** "main" or "thread:<id>". */
  originConversation: string;
  request: string; startedAt: number; turnKey: string;
};

export type AskableAgent = { id: string; name: string; role?: string };

export type AgentChildOutcome =
  | { state: "done"; reply: string; answerEntry?: number }
  | { state: "failed"; error: string }
  | { state: "stopped" };

export interface AgentRunTargetHost {
  runAgentMessage(input: { sessionKey: string; owner: string; callerAgentId: string; name: string; text: string; requestId: string }):
    Promise<{ settled: Promise<AgentChildOutcome>; firstEntry?: number }>;
  stopAgentSession(sessionKey: string): Promise<void>;
  agentSessionOutcome(sessionKey: string, requestId: string): Promise<AgentChildOutcome | "live" | undefined>;
  watchAgentSession(sessionKey: string, requestId: string): Promise<AgentChildOutcome>;
  /** `requestId` finds the first entry when `firstEntry` is absent. */
  agentRunTrace(sessionKey: string, firstEntry?: number, throughEntry?: number, requestId?: string):
    Promise<{ items: RoomRunTrace["items"]; live: RoomRunTrace["live"] }>;
}

export const ASK_AGENT_HOP_LIMIT = 3;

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

export const ASK_AGENT_TOOL = {
  name: "ask_agent",
  core: true,
  description:
    "Ask another agent for help and wait for its answer. Actions: start (agent, message), resume (runId, message), " +
    "status (runId, wait), stop (runId), list. start and resume wait for the answer. " +
    "If the result says the run is still working, call status with wait true to wait again.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["start", "resume", "status", "stop", "list"] },
      agent: { type: "string", description: "ID of the agent to ask (start)." },
      runId: { type: "string", description: "Run ID (resume, status, stop)." },
      message: { type: "string", description: "Request for the agent (start, resume)." },
      wait: { type: "boolean", description: "Wait for the answer (status)." },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

const LIVE = "status IN ('working','waiting')";
const INTERRUPTED = "Interrupted by a gateway restart";
const POLL_MS = 250;

function isLive(run: AgentRunRecord): boolean {
  return run.status === "working" || run.status === "waiting";
}

const RUN_COLUMNS: Record<keyof AgentRunRecord, string> = {
  id: "id", conversationId: "conversation_id", parentRunId: "parent_run_id", resumes: "resumes",
  callerAgentId: "caller_agent", callerGateway: "caller_gateway", askedAgentId: "asked_agent", askedGateway: "asked_gateway",
  sessionKey: "session_key", requestId: "request_id", toolCallId: "tool_call_id", task: "task", status: "status",
  startedAt: "started_at", endedAt: "ended_at", reply: "reply", error: "error", stoppedBy: "stopped_by",
  hop: "hop", firstEntry: "first_entry", answerEntry: "answer_entry",
};
const CONVERSATION_COLUMNS: Record<keyof AgentConversationRecord, string> = {
  id: "id", actingUser: "acting_user", firstAgentId: "first_agent", originAgentId: "origin_agent",
  originGateway: "origin_gateway", originConversation: "origin_conversation", request: "request",
  startedAt: "started_at", turnKey: "turn_key",
};

const select = (columns: Record<string, string>, table: string) =>
  Object.entries(columns).map(([key, column]) => `${table}.${column} AS ${key}`).join(", ");
const RUN_SELECT = `SELECT ${select(RUN_COLUMNS, "runs")} FROM runs`;
const CONVERSATION_SELECT = `SELECT ${select(CONVERSATION_COLUMNS, "conversations")} FROM conversations`;

/** SQLite NULL means "absent" for every optional field. parentRunId stays null. */
function record<T>(row: unknown): T {
  return Object.fromEntries(Object.entries(row as Record<string, unknown>)
    .filter(([key, value]) => value !== null || key === "parentRunId")) as T;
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
      CREATE TABLE IF NOT EXISTS waits (
        id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER,
        run_ids TEXT NOT NULL
      );
    `);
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

  conversationByTurnKey(turnKey: string) { return this.conversation("turn_key", turnKey); }
  getConversation(id: string) { return this.conversation("id", id); }
  createConversation(conversation: AgentConversationRecord): AgentConversationRecord {
    this.insert("conversations", CONVERSATION_COLUMNS, conversation);
    return conversation;
  }

  getRun(id: string): AgentRunRecord | undefined { return this.runs("WHERE id = ?", id)[0]; }

  /** Counts the runs between the pair, in both directions, and inserts in one transaction. */
  insertRunWithHop(run: Omit<AgentRunRecord, "hop">, pair: [string, string]): { ok: true; hop: number } | { ok: false } {
    return this.db.transaction((): { ok: true; hop: number } | { ok: false } => {
      const { count } = this.db.prepare(`SELECT COUNT(*) AS count FROM runs WHERE conversation_id = ?
        AND ((caller_agent = ? AND asked_agent = ?) OR (caller_agent = ? AND asked_agent = ?))`)
        .get(run.conversationId, pair[0], pair[1], pair[1], pair[0]) as { count: number };
      if (count >= ASK_AGENT_HOP_LIMIT) return { ok: false };
      this.insert("runs", RUN_COLUMNS, { ...run, hop: count + 1 });
      return { ok: true, hop: count + 1 };
    }).immediate();
  }

  updateRun(id: string, patch: Partial<Omit<AgentRunRecord, "id">>): void {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
    if (!entries.length) return;
    // A terminal run never goes back to a live status.
    const guard = patch.status === "working" || patch.status === "waiting" ? ` AND ${LIVE}` : "";
    this.db.prepare(`UPDATE runs SET ${entries.map(([key]) => `${RUN_COLUMNS[key as keyof AgentRunRecord]} = ?`).join(", ")} WHERE id = ?${guard}`)
      .run(...entries.map(([, value]) => value), id);
  }

  openWait(runId: string, startedAt: number, runIds: string[]): number {
    return Number(this.db.prepare("INSERT INTO waits (run_id, started_at, run_ids) VALUES (?,?,?)")
      .run(runId, startedAt, JSON.stringify(runIds)).lastInsertRowid);
  }

  closeWait(id: number, endedAt: number): void {
    this.db.prepare("UPDATE waits SET ended_at = ? WHERE id = ? AND ended_at IS NULL").run(endedAt, id);
  }

  waitsFor(runId: string): { id: number; runId: string; startedAt: number; endedAt?: number; runIds: string[] }[] {
    return (this.db.prepare("SELECT id, run_id AS runId, started_at AS startedAt, ended_at AS endedAt, run_ids AS runIds FROM waits WHERE run_id = ? ORDER BY id")
      .all(runId) as { id: number; runId: string; startedAt: number; endedAt: number | null; runIds: string }[])
      .map(({ endedAt, runIds, ...wait }) => ({ ...wait, ...(endedAt === null ? {} : { endedAt }), runIds: JSON.parse(runIds) as string[] }));
  }

  openWaitsContaining(runId: string): { id: number; runId: string }[] {
    return this.db.prepare(`SELECT id, run_id AS runId FROM waits WHERE ended_at IS NULL
      AND EXISTS (SELECT 1 FROM json_each(waits.run_ids) WHERE value = ?)`).all(runId) as { id: number; runId: string }[];
  }

  findOwnRun(runId: string, callerAgentId: string, actingUser: string): AgentRunRecord | undefined {
    return this.runs(`JOIN conversations ON conversations.id = runs.conversation_id
      WHERE runs.id = ? AND runs.caller_agent = ? AND conversations.acting_user = ?`, runId, callerAgentId, actingUser)[0];
  }

  liveRunInSession(sessionKey: string, askedAgentId: string): AgentRunRecord | undefined {
    return this.runs(`WHERE session_key = ? AND asked_agent = ? AND ${LIVE} ORDER BY started_at DESC, rowid DESC LIMIT 1`, sessionKey, askedAgentId)[0];
  }

  latestSessionRun(sessionKey: string, askedAgentId: string): AgentRunRecord | undefined {
    return this.runs("WHERE session_key = ? AND asked_agent = ? ORDER BY started_at DESC, rowid DESC LIMIT 1", sessionKey, askedAgentId)[0];
  }

  /** The first entry of the run that comes after this one in the same session. */
  nextFirstEntry({ sessionKey, firstEntry }: AgentRunRecord): number | undefined {
    if (firstEntry === undefined) return;
    return this.runs("WHERE session_key = ? AND first_entry > ? ORDER BY first_entry LIMIT 1", sessionKey, firstEntry)[0]?.firstEntry;
  }

  liveRuns(): AgentRunRecord[] { return this.runs(`WHERE ${LIVE}`); }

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

  listForCaller(caller: string, actingUser: string, limit: number): AgentRunRecord[] {
    return this.runs(`JOIN conversations ON conversations.id = runs.conversation_id
      WHERE runs.caller_agent = ? AND conversations.acting_user = ?
      ORDER BY runs.started_at DESC, runs.id DESC LIMIT ?`, caller, actingUser, limit);
  }

  /** `conversation` selects only the runs that the agent asked directly from that chat. */
  listForAgent(agentId: string, actingUser: string, options: { conversation?: string; limit: number; before?: string }): AgentRunRecord[] {
    const where = ["(runs.asked_agent = ? OR runs.caller_agent = ?)", "conversations.acting_user = ?"];
    const args: unknown[] = [agentId, agentId, actingUser];
    if (options.conversation !== undefined) {
      where.push("conversations.origin_agent = ?", "conversations.origin_conversation = ?", "runs.parent_run_id IS NULL");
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

export type AskToolInput = {
  callerAgentId: string;
  owner: string;
  userName: string;
  toolCallId: string;
  args: unknown;
  caller:
    | { kind: "chat"; sessionRef: string; turnKey: string; requestText: string }
    | { kind: "agent-run"; sessionKey: string };
  waitLimitMs?: number;
  signal?: AbortSignal;
};

type AskArgs =
  | { action: "start"; agent: string; message: string }
  | { action: "resume"; runId: string; message: string }
  | { action: "status"; runId: string; wait: boolean }
  | { action: "stop"; runId: string }
  | { action: "list" };

function parseAskArgs(value: unknown): AskArgs | string {
  const args = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const text = (key: string) => typeof args[key] === "string" && (args[key] as string).trim() ? args[key] as string : undefined;
  const agent = text("agent")?.trim(), runId = text("runId")?.trim(), message = text("message");
  switch (args.action) {
    case "start": return agent && message ? { action: "start", agent, message } : "start needs agent and message.";
    case "resume": return runId && message ? { action: "resume", runId, message } : "resume needs runId and message.";
    case "status": return runId ? { action: "status", runId, wait: args.wait === true } : "status needs runId.";
    case "stop": return runId ? { action: "stop", runId } : "stop needs runId.";
    case "list": return { action: "list" };
    default: return "action must be start, resume, status, stop or list.";
  }
}

const failure = (error: string) => ({ isError: true as const, error });
const RUN_NOT_FOUND = "Run not found.";

function snapshot(run: AgentRunRecord) {
  return {
    runId: run.id, agent: run.askedAgentId, status: run.status,
    ...(run.reply === undefined ? {} : { reply: run.reply }),
    ...(run.error === undefined ? {} : { error: run.error }),
  };
}

export class AgentRunsService {
  private readonly store: AgentRunStore;
  private readonly now: () => number;
  /** Runs that have a host promise attached, so no poll is necessary. */
  private readonly pending = new Set<string>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private reconciled?: Promise<void>;
  /** A call that is in progress when its turn stops must not start a run. */
  private readonly stoppedTurns = new Set<string>();
  /**
   * The last host operation of each session. Admissions and stops run one at a time,
   * because a host stop aborts all work of its session.
   */
  private readonly sessionQueues = new Map<string, Promise<unknown>>();
  /** The run that the host got last in each session. Its turn makes the calls of that session. */
  private readonly admitted = new Map<string, string>();

  constructor(private readonly opts: {
    home: string;
    hostFor: (id: string) => Promise<AgentRunTargetHost>;
    onChanged?: (owner: string, run: AgentRunRecord) => void;
    now?: () => number;
  }) {
    this.store = new AgentRunStore(opts.home);
    this.now = opts.now ?? Date.now;
  }

  async askable(owner: string, callerAgentId: string): Promise<AskableAgent[]> {
    const config = loadConfig();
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

  async execute(input: AskToolInput): Promise<unknown> {
    const args = parseAskArgs(input.args);
    if (typeof args === "string") return failure(args);
    const { callerAgentId, owner } = input;
    if (args.action === "list") {
      return {
        items: this.store.listForCaller(callerAgentId, owner, 20).map((run) => ({
          runId: run.id, agent: run.askedAgentId, status: run.status, task: run.task, startedAt: run.startedAt,
          ...(run.endedAt === undefined ? {} : { endedAt: run.endedAt }),
        })),
      };
    }
    if (args.action === "start") return this.start(input, args.agent, args.message);
    const own = this.store.findOwnRun(args.runId, callerAgentId, owner);
    if (!own) return failure(RUN_NOT_FOUND);
    if (args.action === "resume") return this.start(input, own.askedAgentId, args.message, own);
    if (args.action === "stop") {
      await this.stopRunTree(own.id, callerAgentId);
      return snapshot(this.store.getRun(own.id)!);
    }
    if (!args.wait || !isLive(own)) return snapshot(own);
    return this.waitForRun(own, { parentRun: this.callerRun(input), signal: input.signal, waitLimitMs: input.waitLimitMs });
  }

  /** The live run of an agent that calls from its own agent run. A stopped turn has none. */
  private callerRun({ caller, callerAgentId }: AskToolInput): AgentRunRecord | undefined {
    if (caller.kind !== "agent-run") return undefined;
    const id = this.admitted.get(caller.sessionKey);
    // After a restart, the host continues the live run that it had.
    const run = id === undefined ? this.store.liveRunInSession(caller.sessionKey, callerAgentId) : this.store.getRun(id);
    return run && isLive(run) ? run : undefined;
  }

  private async start(input: AskToolInput, agent: string, message: string, resumed?: AgentRunRecord): Promise<unknown> {
    const { callerAgentId, owner, caller } = input;
    const { targetId, askedGateway } = resumed
      ? { targetId: resumed.askedAgentId, askedGateway: resumed.askedGateway }
      : resolveAskedAgent(agent);
    if (!resumed && targetId === callerAgentId) return failure("You can't ask yourself.");
    // Read it before any await: after a stop and a resume, the session has a different live run.
    const parentRun = this.callerRun(input);
    const askable = await this.askable(owner, callerAgentId);
    const target = askable.find((candidate) => candidate.id === targetId);
    if (!target) return failure(`No agent "${agent}". You can ask: ${askable.map((candidate) => candidate.id).join(", ") || "none"}.`);

    // No await from here to the insert, so the busy check and the hop count stay true.
    if (resumed) {
      const busy = this.store.liveRunInSession(resumed.sessionKey, resumed.askedAgentId);
      if (busy) return failure(`That conversation is still working (run ${busy.id}). Call status with wait true to wait for it.`);
    }
    if (caller.kind === "agent-run" && (!parentRun || !isLive(this.store.getRun(parentRun.id)!))) return failure(RUN_NOT_FOUND);
    if (caller.kind === "chat" && this.stoppedTurns.has(caller.turnKey)) return failure("This turn was stopped.");
    const conversation = caller.kind === "agent-run"
      ? this.store.getConversation(parentRun!.conversationId)!
      : this.store.conversationByTurnKey(caller.turnKey) ?? this.store.createConversation({
        id: randomUUID(), actingUser: owner, firstAgentId: callerAgentId, originAgentId: callerAgentId,
        originConversation: caller.sessionRef === "durable-main" ? "main" : caller.sessionRef,
        request: caller.requestText, startedAt: this.now(), turnKey: caller.turnKey,
      });

    const runId = randomUUID();
    const sessionKey = resumed?.sessionKey ?? `agent:${randomUUID()}`;
    const inserted = this.store.insertRunWithHop({
      id: runId, conversationId: conversation.id, parentRunId: parentRun?.id ?? null, resumes: resumed?.id,
      callerAgentId, askedAgentId: targetId, askedGateway, sessionKey, requestId: runId,
      toolCallId: input.toolCallId, task: message, status: "working", startedAt: this.now(),
    }, [callerAgentId, targetId]);
    if (!inserted.ok) {
      return failure(`You and ${target.name} have used all ${ASK_AGENT_HOP_LIMIT} hops in this conversation. Answer with what you have and say what is missing.`);
    }
    this.pending.add(runId);
    this.changed(runId);

    const callerName = getAgent(callerAgentId)?.name ?? callerAgentId;
    const origin = conversation.originConversation === "main" ? "Main" : "a thread";
    const text = `[from ${callerName} (agent), for ${input.userName}, in ${origin}]\n` +
      `Your final answer goes back to ${callerName}. The user does not read this conversation.\n\n${message}`;
    try {
      const host = await this.opts.hostFor(targetId);
      const admitted = await this.inSession(sessionKey, async () => {
        // A stop can arrive before the host admits the message.
        if (!isLive(this.store.getRun(runId)!)) return false;
        this.admitted.set(sessionKey, runId);
        const { settled, firstEntry } = await host.runAgentMessage({ sessionKey, owner, callerAgentId, name: callerName, text, requestId: runId });
        if (firstEntry !== undefined) this.store.updateRun(runId, { firstEntry });
        this.follow(runId, settled);
        return true;
      });
      if (!admitted) return snapshot(this.store.getRun(runId)!);
    } catch (error) {
      this.settleRun(runId, { state: "failed", error: error instanceof Error ? error.message : String(error) });
      return snapshot(this.store.getRun(runId)!);
    }
    return this.waitForRun(this.store.getRun(runId)!, { parentRun, signal: input.signal, waitLimitMs: input.waitLimitMs });
  }

  /** Settles the run when the host reports, with or without a waiting caller. */
  private follow(runId: string, settled: Promise<AgentChildOutcome>): void {
    this.pending.add(runId);
    void settled.then(
      (outcome) => this.settleRun(runId, outcome),
      (error: unknown) => this.settleRun(runId, { state: "failed", error: error instanceof Error ? error.message : String(error) }),
    ).catch(() => { /* The store closed before the run settled. */ });
  }

  private async waitForRun(
    run: AgentRunRecord,
    { parentRun, signal, waitLimitMs }: { parentRun?: AgentRunRecord; signal?: AbortSignal; waitLimitMs?: number },
  ) {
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
    return isLive(current)
      ? { ...snapshot(current), hint: "Still working. Call ask_agent with action status and wait true to wait again." }
      : snapshot(current);
  }

  /** Asks the host about a run that no host promise follows. */
  private async recover(run: AgentRunRecord): Promise<void> {
    let outcome: AgentChildOutcome | "live" | undefined;
    try {
      outcome = await (await this.opts.hostFor(run.askedAgentId)).agentSessionOutcome(run.sessionKey, run.requestId);
    } catch {
      outcome = undefined;
    }
    if (outcome !== "live") this.settleRun(run.id, outcome ?? { state: "failed", error: INTERRUPTED });
  }

  private changed(runId: string): void {
    const run = this.store.getRun(runId);
    const conversation = run && this.store.getConversation(run.conversationId);
    if (run && conversation) this.opts.onChanged?.(conversation.actingUser, run);
  }

  private resumeCaller(runId: string): void {
    if (this.store.getRun(runId)?.status !== "waiting" || this.store.waitsFor(runId).some((wait) => wait.endedAt === undefined)) return;
    this.store.updateRun(runId, { status: "working" });
    this.changed(runId);
  }

  /** Closes the waits on a run that reached a terminal status, and wakes its waiters. */
  private finished(runId: string): void {
    this.pending.delete(runId);
    for (const wait of this.store.openWaitsContaining(runId)) {
      this.store.closeWait(wait.id, this.now());
      this.resumeCaller(wait.runId);
    }
    this.changed(runId);
    for (const wake of this.waiters.get(runId) ?? []) wake();
    this.waiters.delete(runId);
  }

  settleRun(runId: string, outcome: AgentChildOutcome): void {
    const run = this.store.getRun(runId);
    if (!run || !isLive(run)) return;
    this.store.updateRun(runId, {
      status: outcome.state,
      endedAt: this.now(),
      ...(outcome.state === "done" ? { reply: outcome.reply, answerEntry: outcome.answerEntry } : {}),
      ...(outcome.state === "failed" ? { error: outcome.error } : {}),
    });
    this.finished(runId);
  }

  private inSession<T>(sessionKey: string, operation: () => Promise<T>): Promise<T> {
    const result = (this.sessionQueues.get(sessionKey) ?? Promise.resolve()).then(operation);
    const tail: Promise<void> = result.then(() => {}, () => {}).then(() => {
      if (this.sessionQueues.get(sessionKey) === tail) this.sessionQueues.delete(sessionKey);
    });
    this.sessionQueues.set(sessionKey, tail);
    return result;
  }

  private stopSession({ askedAgentId, sessionKey }: AgentRunRecord): Promise<void> {
    return this.inSession(sessionKey, async () => (await this.opts.hostFor(askedAgentId)).stopAgentSession(sessionKey))
      .catch(() => {});
  }

  async stopRunTree(runId: string, stoppedBy: string): Promise<void> {
    const run = this.store.getRun(runId);
    if (!run) return;
    const targets = [...this.store.descendantsOf(runId), run].filter(isLive);
    // Mark all runs before a waiter wakes, so that no run of the tree can settle or start another.
    for (const target of targets) this.store.updateRun(target.id, { status: "stopped", stoppedBy, endedAt: this.now() });
    for (const target of targets) this.finished(target.id);
    // All stops register before the first await, so a resume waits for them.
    await Promise.all(targets.map((target) => this.stopSession(target)));
  }

  async stopTurn(turnKey: string, stoppedBy = "user"): Promise<void> {
    this.stoppedTurns.add(turnKey);
    const conversation = this.store.conversationByTurnKey(turnKey);
    if (!conversation) return;
    // A finished root can still have live descendants.
    for (const root of this.store.runsInConversation(conversation.id).filter((run) => run.parentRunId === null)) {
      await this.stopRunTree(root.id, stoppedBy);
    }
  }

  reconcile(): Promise<void> {
    return this.reconciled ??= (async () => {
      for (const run of this.store.liveRuns()) {
        if (this.pending.has(run.id)) continue;
        try {
          const host = await this.opts.hostFor(run.askedAgentId);
          const outcome = await host.agentSessionOutcome(run.sessionKey, run.requestId);
          if (outcome === "live") {
            this.follow(run.id, host.watchAgentSession(run.sessionKey, run.requestId).catch(() => ({ state: "failed", error: INTERRUPTED })));
          } else {
            this.settleRun(run.id, outcome ?? { state: "failed", error: INTERRUPTED });
          }
        } catch {
          this.settleRun(run.id, { state: "failed", error: INTERRUPTED });
        }
      }
    })();
  }

  async listVisible(viewerOwner: string, agentId: string, options: { conversation?: string; limit: number; before?: string }): Promise<AgentRunRecord[]> {
    const visible = new Set((await this.askable(viewerOwner, "__none__")).map((agent) => agent.id));
    return this.store.listForAgent(agentId, viewerOwner, options).filter((run) => visible.has(run.askedAgentId));
  }

  async detailVisible(viewerOwner: string, runId: string): Promise<{ run: AgentRunRecord; conversation: AgentConversationRecord } | undefined> {
    const run = this.store.getRun(runId);
    const conversation = run && this.store.getConversation(run.conversationId);
    if (!run || !conversation || conversation.actingUser !== viewerOwner) return undefined;
    const visible = await this.askable(viewerOwner, "__none__");
    return visible.some((agent) => agent.id === run.askedAgentId) ? { run, conversation } : undefined;
  }

  /** The last entry that belongs to the run. Undefined for an unanswered run that is the latest in its session. */
  lastEntryOf(run: AgentRunRecord): number | undefined {
    if (run.answerEntry !== undefined) return run.answerEntry;
    const next = this.store.nextFirstEntry(run);
    return next === undefined ? undefined : next - 1;
  }

  runById(runId: string) { return this.store.getRun(runId); }
  conversationById(id: string) { return this.store.getConversation(id); }
  waitsFor(runId: string) { return this.store.waitsFor(runId); }

  close(): void { this.store.close(); }
}
