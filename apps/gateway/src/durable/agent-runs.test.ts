import fs from "node:fs/promises";
import Database from "better-sqlite3";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentRunStore, AgentRunsService, localGatewayName, type AgentChildOutcome, type AgentRunRecord, type AgentRunTargetHost, type AskToolInput, type AgentReportDelivery, type LinkedAgentLinks } from "./agent-runs.js";

const agents = vi.hoisted(() => [{ id: "pilot", name: "Pilot" }, { id: "pom", name: "Pom" }, { id: "zed", name: "Zed" }]);
vi.mock("../config/index.js", async (original) => ({
  ...await original<typeof import("../config/index.js")>(),
  loadConfig: () => ({ agents, ...(access.multiUser && { extensions: { multiUser: { enabled: true } } }) }),
  getAgent: (id: string) => agents.find((agent) => agent.id === id),
}));
const access = vi.hoisted(() => ({ gate: undefined as Promise<void> | undefined, removed: new Set<string>(), multiUser: false }));
vi.mock("../durable-mode/resolve.js", () => ({ durableModeFor: async (_user: string | undefined, agent: { id: string }) => {
  await access.gate;
  return !access.removed.has(agent.id);
} }));
vi.mock("../extensions/runtime.js", () => ({ requireActorExecution: async () => {}, userMayReadTeamRuns: async () => false }));
vi.mock("../agent-management/cli-runtimes.js", () => ({ isCliRuntimeAgent: () => false, assertCliRuntimeRun: async () => {} }));

type Message = Parameters<AgentRunTargetHost["runAgentMessage"]>[0];

class FakeHost implements AgentRunTargetHost {
  messages: Message[] = [];
  stopped: string[] = [];
  async replyFilesSession() { return "durable-main"; }
  private settlers: ((outcome: AgentChildOutcome) => void)[] = [];
  /** Set it to answer each message at once. */
  answer?: string;
  onMessage?: (message: Message) => void;

  async runAgentMessage(message: Message) {
    this.messages.push(message);
    const settled = new Promise<AgentChildOutcome>((resolve) => {
      this.settlers.push(resolve);
      if (this.answer !== undefined) resolve({ state: "done", reply: this.answer });
    });
    this.onMessage?.(message);
    return { settled, firstEntry: 1 };
  }
  settle(outcome: AgentChildOutcome) { this.settlers.at(-1)!(outcome); }
  async stopAgentSession(sessionKey: string) { this.stopped.push(sessionKey); }
  /** What the host knows about a run after a restart. */
  outcome: AgentChildOutcome | "live" | undefined = "live";
  agentSessionOutcome: AgentRunTargetHost["agentSessionOutcome"] = async () => this.outcome;
  watchAgentSession() { return new Promise<AgentChildOutcome>(() => {}); }
  additions: string[] = [];
  addAgentMessage: AgentRunTargetHost["addAgentMessage"] = async ({ requestId }) => {
    this.additions.push(requestId);
    return { addition: "next_step" as const, settled: new Promise<AgentChildOutcome>(() => {}) };
  };
  async withdrawAgentAdditions() { return false; }
  async agentAdditionReads() { return {}; }
  agentRunTrace: AgentRunTargetHost["agentRunTrace"] = async () => ({ items: [], live: null });
  async chatTurns() { return []; }
  async stopChatTurn() {}
  async chatAsides() { return []; }
  agentTurnLive: AgentRunTargetHost["agentTurnLive"] = async () => true;
  deliverAgentReport: AgentRunTargetHost["deliverAgentReport"] = async () => ({ state: "busy" });
}

/** A link to another gateway, whose user must allow each request. */
const linkToRidge = (): LinkedAgentLinks => ({
  list: async () => [{ id: "mill@ridge", name: "Mill", gateway: "ridge", rawId: "mill", peer: "peer-ridge", needsApproval: true }],
  gatewayOf: () => ({ gateway: "ridge", connected: true }),
  start: async () => ({ state: "pending" }),
  fits: () => true,
  connected: () => true,
  offlineSince: () => undefined,
  needsOk: () => false,
  additionWaits: () => false,
  chat: () => {},
  changed: () => {},
  ended: () => {},
  readSteps: async () => {},
  sync: async () => {},
  takesAdditions: () => false,
  fitsAddition: () => true,
  add: async () => { throw new Error("Nothing goes to a gateway without support"); },
});

type Result = { runId: string; status: string; reply?: string; error?: string; hint?: string; isError?: boolean };

let home: string;
let service: AgentRunsService;
let hosts: Record<string, FakeHost>;
let changes: AgentRunRecord[];

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "mage-agent-runs-"));
  hosts = { pilot: new FakeHost(), pom: new FakeHost(), zed: new FakeHost() };
  changes = [];
  service = new AgentRunsService({ home, hostFor: async (id) => hosts[id]!, onChanged: (_owner, run) => changes.push(run) });
});

afterEach(async () => {
  access.removed.clear();
  access.multiUser = false;
  service.close();
  await fs.rm(home, { recursive: true, force: true });
});

const chat = { kind: "chat", sessionRef: "durable-main", turnKey: "turn-1", requestText: "Plan the garden" } as const;

async function ask(args: unknown, extra: Partial<AskToolInput> = {}): Promise<Result> {
  return await service.execute({ callerAgentId: "pilot", owner: "local", userName: "Ada", toolCallId: "call-1", args, caller: chat, ...extra }) as Result;
}

const start = (agent: string, extra?: Partial<AskToolInput>) => ask({ action: "start", agent, message: "Which soil?" }, extra);

it("returns the reply of the asked agent and records the run as done", async () => {
  hosts.pom!.answer = "Loam.";
  const result = await start("pom");

  expect(result).toMatchObject({ agent: "pom", status: "done", reply: "Loam." });
  expect(await service.detailVisible("local", result.runId)).toMatchObject({
    run: { status: "done", reply: "Loam.", hop: 1, firstEntry: 1 },
    conversation: { originConversation: "main", request: "Plan the garden" },
  });
  expect(hosts.pom!.messages[0]!.text).toBe(
    "[from Pilot (agent), for Ada, in Main]\nYour final answer goes back to Pilot. The user does not read this conversation. send_file attaches files to your answer.\n\nWhich soil?",
  );
  expect(changes.map((run) => run.status)).toEqual(["working", "done"]);
});

it("refuses the fourth hop between one pair in one conversation", async () => {
  hosts.pom!.answer = "Loam.";
  hosts.zed!.answer = "Sand.";
  for (let hop = 0; hop < 3; hop++) await start("pom");

  const fourth = await start("pom");

  expect(fourth.isError).toBe(true);
  expect(fourth.error).toMatch(/^You and Pom have used all 3 hops in this conversation\./);
  expect(await start("zed")).toMatchObject({ status: "done", reply: "Sand." });
});

it("refuses a question to the caller and lists the agents for an unknown ID", async () => {
  expect(await start("pilot")).toEqual({ isError: true, error: "You can't ask yourself." });
  expect(await start("nobody")).toEqual({ isError: true, error: 'No agent "nobody". You can ask: pom, zed.' });
});

it("names the busy run on resume, then resumes in the same session", async () => {
  const first = await start("pom", { waitLimitMs: 30 });
  const resume = () => ask({ action: "resume", runId: first.runId, message: "And water?" });

  expect(await resume()).toEqual({
    isError: true,
    error: `That conversation is still working (run ${first.runId}). Call status with wait true to wait for it, or steer to add to it.`,
  });

  hosts.pom!.settle({ state: "done", reply: "Loam." });
  hosts.pom!.answer = "Daily.";
  const second = await resume();

  expect(second).toMatchObject({ status: "done", reply: "Daily." });
  expect(hosts.pom!.messages[1]!.sessionKey).toBe(hosts.pom!.messages[0]!.sessionKey);
  expect((await service.detailVisible("local", second.runId))!.run.resumes).toBe(first.runId);
});

it("stops each run before the runs below it", async () => {
  const stopped: string[] = [];
  for (const [id, host] of Object.entries(hosts)) host.stopAgentSession = async () => { stopped.push(id); };
  const askBelow = (callerAgentId: string, agent: string, sessionKey: string) => ask(
    { action: "start", agent, message: "Soil?", mode: "async" },
    { callerAgentId, caller: { kind: "agent-run", sessionKey } },
  );
  const root = await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
  await askBelow("pom", "zed", hosts.pom!.messages[0]!.sessionKey);
  await askBelow("zed", "pilot", hosts.zed!.messages[0]!.sessionKey);

  await service.stopRunTree(root.runId, "user");

  expect(stopped).toEqual(["pom", "zed", "pilot"]);
});

it("hides a run from a different caller", async () => {
  hosts.pom!.answer = "Loam.";
  const { runId } = await start("pom");

  for (const action of ["status", "stop"]) {
    expect(await ask({ action, runId }, { callerAgentId: "zed" })).toEqual({ isError: true, error: "Run not found." });
  }
});

it("returns the reply to a waiting status call", async () => {
  const { runId } = await start("pom", { waitLimitMs: 30 });
  const status = ask({ action: "status", runId, wait: true });
  hosts.pom!.settle({ state: "done", reply: "Loam." });

  expect(await status).toMatchObject({ runId, status: "done", reply: "Loam." });
});

it("returns a working run after the wait limit and keeps the run", async () => {
  const result = await start("pom", { waitLimitMs: 30 });

  expect(result).toMatchObject({ status: "working", hint: "Still working. Call ask_agent with action status and wait true to wait again, or end your turn and get the report later. To add to the request, call ask_agent with action steer." });
  hosts.pom!.settle({ state: "done", reply: "Loam." });
  await vi.waitFor(async () => expect(await ask({ action: "status", runId: result.runId })).toMatchObject({ status: "done", reply: "Loam." }));
});

it("stops the nested run when the caller stops the root run", async () => {
  let nested!: Promise<Result>;
  hosts.pom!.onMessage = (message) => {
    nested = start("zed", { callerAgentId: "pom", caller: { kind: "agent-run", sessionKey: message.sessionKey } });
  };
  const root = start("pom");
  await vi.waitFor(() => expect(hosts.zed!.messages).toHaveLength(1));
  const rootId = hosts.pom!.messages[0]!.requestId;
  expect((await service.detailVisible("local", rootId))!.run.status).toBe("waiting");

  expect(await ask({ action: "stop", runId: rootId })).toMatchObject({ status: "stopped" });

  expect(await root).toMatchObject({ status: "stopped" });
  expect(await nested).toMatchObject({ status: "stopped" });
  expect((await service.detailVisible("local", (await nested).runId))!.run).toMatchObject({ parentRunId: rootId, stoppedBy: "pilot" });
  expect(hosts.zed!.stopped).toEqual([hosts.zed!.messages[0]!.sessionKey]);
});

it("leaves the run working when the signal of the caller aborts the wait", async () => {
  const controller = new AbortController();
  hosts.pom!.onMessage = () => setTimeout(() => controller.abort(), 10);

  const result = await start("pom", { signal: controller.signal });

  expect(result).toMatchObject({ status: "working", hint: "Still working. Call ask_agent with action status and wait true to wait again, or end your turn and get the report later. To add to the request, call ask_agent with action steer." });
  expect((await service.detailVisible("local", result.runId))!.run.status).toBe("working");
  expect(hosts.pom!.stopped).toEqual([]);
  const status = ask({ action: "status", runId: result.runId, wait: true });
  hosts.pom!.settle({ state: "done", reply: "Loam." });
  expect(await status).toMatchObject({ status: "done", reply: "Loam." });
});

it.each([
  ["stores the answer that the host has", { state: "done", reply: "reconciled", answerEntry: 7 } as const,
    { status: "done", reply: "reconciled", answerEntry: 7 }],
  ["fails a run that the host does not know", undefined, { status: "failed", error: "Interrupted by a gateway restart" }],
])("on reconcile after a restart %s", async (_name, outcome, expected) => {
  const { runId } = await start("pom", { waitLimitMs: 30 });
  hosts.pom!.outcome = outcome;
  const restarted = new AgentRunsService({ home, hostFor: async (id) => hosts[id]! });
  try {
    await restarted.reconcile();

    expect((await restarted.detailVisible("local", runId))!.run).toMatchObject(expected);
  } finally {
    restarted.close();
  }
});

it("refuses an agent name with the suffix of another gateway", async () => {
  const result = await start("pom@OtherGateway");

  expect(result).toMatchObject({ isError: true, error: expect.stringContaining('No agent "pom@OtherGateway"') });
  expect(hosts.pom!.messages).toEqual([]);
});

it("runs the local agent for the suffix of this gateway and records the suffix", async () => {
  vi.spyOn(os, "hostname").mockReturnValue("Orchard-Mac.local");
  hosts.pom!.answer = "Loam.";
  const result = await start("pom@Orchard-Mac");

  expect(localGatewayName()).toBe("Orchard-Mac");
  expect(result).toMatchObject({ agent: "pom", status: "done", reply: "Loam." });
  expect(service.runById(result.runId)).toMatchObject({ askedAgentId: "pom", askedGateway: "Orchard-Mac" });
  vi.restoreAllMocks();
});

it("leaves no run of a stopped tree live, also while the hosts still stop", async () => {
  let nested!: Promise<Result>;
  let late!: Result;
  let pomSession = "";
  const fromPom = () => ({ callerAgentId: "pom", caller: { kind: "agent-run", sessionKey: pomSession } as const });
  hosts.pom!.onMessage = (message) => {
    pomSession = message.sessionKey;
    nested = start("zed", fromPom());
  };
  const root = start("pom");
  await vi.waitFor(() => expect(hosts.zed!.messages).toHaveLength(1));
  const rootId = hosts.pom!.messages[0]!.requestId;
  // The nested run stops first. The root turn continues in this window.
  hosts.zed!.stopAgentSession = async () => {
    hosts.pom!.settle({ state: "done", reply: "Too late." });
    late = await start("zed", { ...fromPom(), waitLimitMs: 30 });
  };

  await ask({ action: "stop", runId: rootId });

  expect(late).toEqual({ isError: true, error: "Run not found." });
  expect(await root).toMatchObject({ status: "stopped" });
  expect(await nested).toMatchObject({ status: "stopped" });
  expect(hosts.zed!.messages).toHaveLength(1);
});

it("refuses a question from a turn that was stopped", async () => {
  hosts.pom!.answer = "Loam.";
  await start("pom");

  await service.stopTurn(chat.turnKey);

  expect(await start("zed")).toEqual({ isError: true, error: "This turn was stopped." });
  expect(hosts.zed!.messages).toEqual([]);
});

it("starts a resumed run only after the stop of its session ends", async () => {
  const events: string[] = [];
  let release!: () => void;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  hosts.pom!.onMessage = (message) => {
    events.push("message");
    if (events.length === 1) void start("zed", { callerAgentId: "pom", caller: { kind: "agent-run", sessionKey: message.sessionKey } });
  };
  hosts.pom!.stopAgentSession = async () => { events.push("stop"); };
  // The nested run is slow to stop. The root host stop comes after it.
  hosts.zed!.stopAgentSession = () => slow;
  const root = start("pom", { waitLimitMs: 30 });
  await vi.waitFor(() => expect(hosts.zed!.messages).toHaveLength(1));
  const { runId } = await root;

  const stopped = ask({ action: "stop", runId });
  const resumed = ask({ action: "resume", runId, message: "And water?" }, { waitLimitMs: 30 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();
  await stopped;

  expect(await resumed).toMatchObject({ status: "working" });
  expect(events).toEqual(["message", "stop", "message"]);
});

it("refuses a call that is in progress when its run stops and resumes", async () => {
  let session = "";
  hosts.pom!.onMessage = (message) => { session = message.sessionKey; };
  const root = await start("pom", { waitLimitMs: 30 });
  let open!: () => void;
  access.gate = new Promise<void>((resolve) => { open = resolve; });
  const late = start("zed", { callerAgentId: "pom", caller: { kind: "agent-run", sessionKey: session } });
  // Only the late call waits at the gate.
  access.gate = undefined;
  const stopped = ask({ action: "stop", runId: root.runId });
  const resumed = ask({ action: "resume", runId: root.runId, message: "And water?" }, { waitLimitMs: 30 });
  await stopped;
  await resumed;
  open();

  expect(await late).toEqual({ isError: true, error: "Run not found." });
  expect(hosts.zed!.messages).toEqual([]);
});

it("does not stop a resumed run when the first admission ends late", async () => {
  const events: string[] = [];
  let release!: () => void;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  const admit = hosts.pom!.runAgentMessage.bind(hosts.pom);
  hosts.pom!.runAgentMessage = async (message) => {
    if (!events.length) { events.push("admitting"); await slow; }
    events.push("message");
    return admit(message);
  };
  hosts.pom!.stopAgentSession = async () => { events.push("stop"); };
  const root = start("pom", { waitLimitMs: 30 });
  await vi.waitFor(() => expect(events).toEqual(["admitting"]));
  const runId = changes[0]!.id;

  const stopped = ask({ action: "stop", runId });
  const resumed = ask({ action: "resume", runId, message: "And water?" }, { waitLimitMs: 30 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();
  await Promise.all([root, stopped, resumed]);

  expect(events).toEqual(["admitting", "message", "stop", "message"]);
});

it("refuses a call of a stopped turn while the resumed run waits for the stop", async () => {
  let session = "";
  let release!: () => void;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  hosts.pom!.onMessage = (message) => { session = message.sessionKey; };
  hosts.pom!.stopAgentSession = () => slow;
  const root = await start("pom", { waitLimitMs: 30 });
  const stopped = ask({ action: "stop", runId: root.runId });
  const resumed = ask({ action: "resume", runId: root.runId, message: "And water?" }, { waitLimitMs: 30 });
  await new Promise((resolve) => setTimeout(resolve, 50));

  const late = await start("zed", { callerAgentId: "pom", caller: { kind: "agent-run", sessionKey: session } });
  release();
  await Promise.all([stopped, resumed]);

  expect(late).toEqual({ isError: true, error: "Run not found." });
  expect(hosts.zed!.messages).toEqual([]);
});

describe("handoff reports", () => {
  const idle = () => {
    const delivered: AgentReportDelivery[] = [];
    hosts.pilot!.agentTurnLive = async () => false;
    hosts.pilot!.deliverAgentReport = async (delivery) => { delivered.push(delivery); return { state: "admitted" }; };
    return delivered;
  };

  it("does not report a run whose result the caller got by polling", async () => {
    const delivered = idle();
    hosts.pilot!.agentTurnLive = async () => true;
    const first = await start("pom", { waitLimitMs: 1 });
    expect(first.status).toBe("working");
    hosts.pom!.settle({ state: "done", reply: "Loam." });
    expect((await ask({ action: "status", runId: first.runId, wait: true })).reply).toBe("Loam.");
    hosts.pilot!.agentTurnLive = async () => false;
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(delivered).toEqual([]);
  });

  it("reports a wait that hit its limit once, also when the service restarts before the delivery", async () => {
    const first = await start("pom", { waitLimitMs: 1 });
    hosts.pom!.settle({ state: "done", reply: "Loam." });
    await new Promise((resolve) => setTimeout(resolve, 0));
    service.close();
    service = new AgentRunsService({ home, hostFor: async (id) => hosts[id]! });
    const delivered = idle();
    await service.reconcile();
    await vi.waitFor(() => expect(delivered).toHaveLength(1), { timeout: 3000 });
    expect(delivered[0]!.reports).toMatchObject([{ run: first.runId, status: "done", text: "Loam." }]);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(delivered).toHaveLength(1);
  });

  it("keeps the report of an asked agent when a restart comes before its wake-up", async () => {
    service.close();
    service = new AgentRunsService({ home, hostFor: async (id) => hosts[id]!, enterIngress: () => new Promise(() => {}) });
    idle();
    const manager = await start("pom", { waitLimitMs: 1 });
    await ask({ action: "start", agent: "zed", message: "Dig." }, { callerAgentId: "pom", waitLimitMs: 1,
      caller: { kind: "agent-run", sessionKey: hosts.pom!.messages[0]!.sessionKey, turnKey: "pom-turn" } });
    hosts.pom!.settle({ state: "done", reply: "Interim." });
    hosts.zed!.settle({ state: "done", reply: "Dug." });
    await new Promise((resolve) => setTimeout(resolve, 700));
    service.close();

    const woken: AgentReportDelivery[] = [];
    hosts.pom!.agentTurnLive = async () => false;
    // The host knows only the request that it admitted.
    hosts.pom!.agentSessionOutcome = async (_session?: string, requestId?: string) =>
      requestId === manager.runId ? { state: "done", reply: "Interim." } : undefined;
    hosts.pom!.deliverAgentReport = async (delivery) => {
      woken.push(delivery);
      return { state: "admitted", settled: Promise.resolve({ state: "done", reply: "Final." }) };
    };
    service = new AgentRunsService({ home, hostFor: async (id) => hosts[id]! });
    await service.reconcile();
    await vi.waitFor(() => expect(woken).toHaveLength(1), { timeout: 3000 });
    await vi.waitFor(async () => expect((await ask({ action: "status", runId: manager.runId })).reply).toBe("Final."));
  });

  it("finishes a woken run from the report turn after a restart that follows the delivery", async () => {
    idle();
    await start("pom", { waitLimitMs: 1 });
    const pom = hosts.pom!.messages[0]!;
    await ask({ action: "start", agent: "zed", message: "Dig." }, { callerAgentId: "pom", waitLimitMs: 1,
      caller: { kind: "agent-run", sessionKey: pom.sessionKey, turnKey: "pom-turn" } });
    const woken: AgentReportDelivery[] = [];
    hosts.pom!.agentTurnLive = async () => false;
    hosts.pom!.deliverAgentReport = async (delivery) => {
      woken.push(delivery);
      return { state: "admitted", settled: new Promise<AgentChildOutcome>(() => {}) };
    };
    hosts.pom!.settle({ state: "done", reply: "Interim." });
    hosts.zed!.settle({ state: "done", reply: "Dug." });
    await vi.waitFor(() => expect(woken).toHaveLength(1), { timeout: 3000 });
    service.close();

    // The host knows the turn of the report, not the first request.
    hosts.pom!.agentSessionOutcome = async (_session, requestId) =>
      requestId === woken[0]!.requestId ? { state: "done", reply: "Final." } : undefined;
    service = new AgentRunsService({ home, hostFor: async (id) => hosts[id]! });
    await service.reconcile();

    expect(await ask({ action: "status", runId: pom.requestId })).toMatchObject({ status: "done", reply: "Final." });
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(woken).toHaveLength(1);
  });

  it("holds a done run only for its own runs that it did not get", async () => {
    await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
    const pom = hosts.pom!.messages[0]!;
    // Another run with its own open group.
    await ask({ action: "start", agent: "zed", message: "Water?", mode: "async" });
    const zed = hosts.zed!.messages[0]!;
    await ask({ action: "start", agent: "pilot", message: "Rake?", mode: "async" },
      { callerAgentId: "zed", caller: { kind: "agent-run", sessionKey: zed.sessionKey, turnKey: "zed-turn" } });

    const below = { callerAgentId: "pom", caller: { kind: "agent-run", sessionKey: pom.sessionKey, turnKey: "pom-turn" } } as const;
    hosts.pilot!.answer = "Sand.";
    expect(await ask({ action: "start", agent: "pilot", message: "Sand?" }, below)).toMatchObject({ reply: "Sand." });
    const { runId } = await ask({ action: "start", agent: "zed", message: "Dig.", mode: "async" }, below);

    service.settleRun(pom.requestId, { state: "done", reply: "Interim." });

    expect(service.runById(pom.requestId)!.status).toBe("waiting");
    expect(service.waitsFor(pom.requestId)).toMatchObject([{ runIds: [runId], handed_off: true }]);
    expect(service.owedTo(pom.requestId)).toEqual([runId]);
    expect(service.owedTo(zed.requestId)).toHaveLength(1);
  });

  it("wakes once when one run settles before the turn ends and another after it", async () => {
    const delivered = idle();
    let turnLive = true;
    const seen: boolean[] = [];
    hosts.pilot!.agentTurnLive = async () => { seen.push(turnLive); return turnLive; };
    await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
    await ask({ action: "start", agent: "zed", message: "Water?", mode: "async" });
    hosts.pom!.settle({ state: "done", reply: "Loam." });
    await vi.waitFor(() => expect(seen).toContain(true), { timeout: 3000 });
    turnLive = false;
    await vi.waitFor(() => expect(seen).toContain(false), { timeout: 3000 });
    expect(delivered).toEqual([]);
    hosts.zed!.settle({ state: "done", reply: "Daily." });
    await vi.waitFor(() => expect(delivered).toHaveLength(1), { timeout: 3000 });
    expect(delivered[0]!.reports.map((report) => report.text)).toEqual(["Loam.", "Daily."]);
  });

  it("reports a stopped run, and one that a restart interrupted", async () => {
    const stopped = await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
    const lost = await ask({ action: "start", agent: "zed", message: "Water?", mode: "async" });
    await service.stopRunTree(stopped.runId, "user");
    service.close();
    hosts.zed!.outcome = undefined;
    service = new AgentRunsService({ home, hostFor: async (id) => hosts[id]! });
    const delivered = idle();
    await service.reconcile();
    await vi.waitFor(() => expect(delivered).toHaveLength(1), { timeout: 3000 });
    expect(delivered[0]!.reports).toMatchObject([
      { run: stopped.runId, status: "stopped", stoppedBy: "user" },
      { run: lost.runId, status: "failed", error: "Interrupted by a gateway restart" },
    ]);
    expect(delivered[0]!.text).toContain("Stopped by user.");
    expect(delivered[0]!.text).toContain("Interrupted by a gateway restart");
  });

  it("never reports a run that was stored before handoffs existed", async () => {
    await start("pom", { waitLimitMs: 1 });
    service.close();
    // Make the store look like one from the earlier release.
    const db = new Database(path.join(home, "agent-runs.sqlite"));
    db.exec("DROP TABLE report_groups; ALTER TABLE runs DROP COLUMN turn_key; ALTER TABLE runs DROP COLUMN handed_off; ALTER TABLE runs DROP COLUMN collected; ALTER TABLE conversations DROP COLUMN request_id");
    db.close();
    hosts.pom!.outcome = { state: "done", reply: "Old." };
    service = new AgentRunsService({ home, hostFor: async (id) => hosts[id]! });
    const delivered = idle();
    await service.reconcile();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(delivered).toEqual([]);
    expect((await ask({ action: "list" }) as unknown as { items: unknown[] }).items).toHaveLength(1);
  });
});

it("moves a run under its nearest visible parent, and drops waits on hidden runs", async () => {
  const asPom = { callerAgentId: "pom", caller: { kind: "agent-run", sessionKey: "", turnKey: "turn-pom" } } as const;
  hosts.pom!.onMessage = (message) => {
    void ask({ action: "start", agent: "zed", message: "Which seed?" }, { ...asPom, caller: { ...asPom.caller, sessionKey: message.sessionKey } });
  };
  await start("pom", { waitLimitMs: 1 });
  await vi.waitFor(() => expect(hosts.zed!.messages).toHaveLength(1));
  access.removed.add("pom");

  const [entry] = (await service.conversationPage("local", { limit: 30 })).running;
  expect(entry!.runs.map((run) => [run.task, run.parentRunId])).toEqual([["Which seed?", null]]);
});

it("leaves the label of a pending call out of the live steps only when an agent is hidden from the viewer", async () => {
  hosts.pom!.answer = "Loam.";
  const { runId } = await start("pom");
  const live = { id: "1", role: "assistant" as const, text: "", timestamp: 1, reasoning: [], toolCalls: [], toolCallCount: 0,
    activity: "» Asking Zed..." };
  const liveStep = async () => (await service.visibleTree("local", service.runById(runId)!.conversationId))
    .steps({ items: [], live }, runId).live;
  access.multiUser = true;

  expect(await liveStep()).toMatchObject({ activity: "» Asking Zed..." });
  access.removed.add("zed");
  expect(await liveStep()).not.toHaveProperty("activity", expect.anything());
});

it("titles, filters and counts the conversations of a list of runs by what the viewer can see", async () => {
  const clocked = new AgentRunsService({ home, hostFor: async (id) => hosts[id]!, now: () => 1_000 });
  service.close();
  service = clocked;
  hosts.pom!.answer = "Loam.";
  hosts.zed!.answer = "Sand.";
  const hidden = await ask({ action: "start", agent: "pom", message: "Which soil?" }, { caller: { ...chat, requestText: "" } });
  const shown = await ask({ action: "start", agent: "zed", message: "Which seed?" }, { caller: { ...chat, requestText: "" } });
  const runs = [service.runById(hidden.runId)!, service.runById(shown.runId)!];
  const id = runs[0]!.conversationId;
  access.removed.add("pom");

  const seen = await service.conversationsWithVisibility("local", runs);
  expect([...seen.conversations.values()]).toMatchObject([{ id, title: "Which seed?" }]);
  expect(seen.visibleRunIds).toEqual(new Map([[id, new Set([shown.runId])]]));
  expect(seen.facts).toEqual([{ id, startedAt: 1_000, endedAt: 1_000, agents: 2, working: 0, runs: 2 }]);

  access.removed.add("zed");
  const unseen = await service.conversationsWithVisibility("local", runs);
  expect([...unseen.conversations.values()]).toMatchObject([{ id, title: "" }]);
  expect(unseen.facts).toEqual([]);
});

it("has no facts for the rows of a deleted room", async () => {
  const { id: conversationId } = service.roomConversation({ key: "room-turn", actingUser: "local", firstAgentId: "pom", roomId: "room-1",
    request: "Which seed?", requestId: "room-turn", requestedAt: 1_000, userName: "Sam" });
  service.insertRoomRun({ id: "room-run", conversationId, parentRunId: null, callerAgentId: "pom", askedAgentId: "zed",
    askedName: "Zed", toolCallId: "", sessionKey: "room:room-1", requestId: "room-run", task: "Which seed?",
    roomRole: "run", messageId: "r_1" });
  const rows = service.roomRuns("room-1");
  expect(rows).toHaveLength(1);
  service.deleteRoom("room-1");

  expect((await service.conversationsWithVisibility("local", rows)).facts).toEqual([]);
});

describe("Stop conversation and the page of a conversation", () => {
  const latch = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
  };
  const conversationOfRun = (runId: string) => service.runById(runId)!.conversationId;

  async function copies(directory: string): Promise<string[]> {
    const entries = await fs.readdir(directory, { withFileTypes: true, recursive: true });
    const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
    const found = await Promise.all(files.map(async (file) => (await fs.readFile(file, "utf8")) === "Seed list" ? file : undefined));
    return found.flatMap((file) => file && !file.includes(`${path.sep}workspace${path.sep}`) ? [file] : []);
  }

  async function fileAccess() {
    const workspace = path.join(home, "workspace");
    await fs.mkdir(workspace, { recursive: true });
    await fs.writeFile(path.join(workspace, "seeds.txt"), "Seed list");
    return { workspace, conversationFiles: workspace, sandboxRequired: false };
  }

  it("shows no call of the first agent that names a run of a hidden agent", async () => {
    hosts.pom!.answer = "Loam.";
    hosts.zed!.answer = "Sand.";
    const shown = await ask({ action: "start", agent: "pom", message: "Which soil?" }, { toolCallId: "start-pom" });
    const hidden = await ask({ action: "start", agent: "zed", message: "Which sand?" }, { toolCallId: "start-zed" });
    const call = async (id: string, args: unknown) => ({ id, name: "ask_agent", arguments: args, status: "done" as const, isError: false,
      result: { text: JSON.stringify(await ask(args)) } });
    const toolCalls = [await call("list", { action: "list" }), await call("status-zed", { action: "status", runId: hidden.runId }),
      await call("status-pom", { action: "status", runId: shown.runId })];
    const host: AgentRunTargetHost = hosts.pilot!;
    host.chatTurns = async () => [{ requestId: "turn:turn-1", startedAt: 0, state: "done", items: [{ id: "1", role: "assistant", text: "", timestamp: 1,
      reasoning: [], toolCalls, toolCallCount: 3, parts: toolCalls.map((item) => ({ type: "tool" as const, call: item })) }] }];
    access.removed.add("zed");

    const view = await service.conversationView("local", conversationOfRun(shown.runId));

    const steps = JSON.stringify(view!.first.steps);
    expect(steps).toContain(shown.runId);
    expect(steps).toContain("status-pom");
    expect(steps).not.toContain(hidden.runId);
    expect(steps).not.toContain("zed");
    expect(steps).not.toContain("Which sand?");
    expect(steps).not.toContain("Sand.");
  });

  it("stops a session before another chat can resume it", async () => {
    const run = await start("pom", { waitLimitMs: 30 });
    const turn = latch();
    const events: string[] = [];
    hosts.pilot!.stopChatTurn = () => turn.promise;
    hosts.pom!.onMessage = () => events.push("message");
    hosts.pom!.stopAgentSession = async () => { events.push("stop"); };

    const stopping = service.stopConversation(conversationOfRun(run.runId), "user");
    const resumed = ask({ action: "resume", runId: run.runId, message: "And water?" },
      { caller: { ...chat, turnKey: "turn-2" }, toolCallId: "call-2", waitLimitMs: 30 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    turn.resolve();
    await stopping;
    await resumed;

    expect(events).toEqual(["stop", "message"]);
  });

  it("refuses a start of the first agent and of a nested agent while the stop is in progress", async () => {
    const run = await start("pom", { waitLimitMs: 30 });
    const turn = latch();
    hosts.pilot!.stopChatTurn = () => turn.promise;

    const stopping = service.stopConversation(conversationOfRun(run.runId), "user");
    const fromFirst = await start("zed", { waitLimitMs: 30 });
    const fromNested = await start("zed", { callerAgentId: "pom", waitLimitMs: 30,
      caller: { kind: "agent-run", sessionKey: hosts.pom!.messages[0]!.sessionKey } });
    turn.resolve();
    await stopping;

    expect(fromFirst).toEqual({ isError: true, error: "This conversation was stopped." });
    expect(fromNested).toEqual({ isError: true, error: "Run not found." });
    expect(hosts.zed!.messages).toEqual([]);
    expect((await service.conversationView("local", conversationOfRun(run.runId)))!.runs).toHaveLength(1);
  });

  it("keeps no file copy of a call that a stopped conversation refuses", async () => {
    vi.stubEnv("MAGE_HOME", home);
    try {
      hosts.pom!.answer = "Loam.";
      const run = await start("pom");
      const conversationId = conversationOfRun(run.runId);
      await service.stopConversation(conversationId, "user");

      const late = await ask({ action: "start", agent: "pom", message: "Read it.", files: ["seeds.txt"] },
        { caller: { ...chat, turnKey: "turn-2", conversationId }, fileAccess: await fileAccess() });

      expect(late).toEqual({ isError: true, error: "This conversation was stopped." });
      expect(await copies(home)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("removes the file copies of a request that Stop ends before the OK", async () => {
    vi.stubEnv("MAGE_HOME", home);
    try {
      const lode = { id: "lode@studio", rawId: "lode", name: "Lode", peer: "studio-peer", gateway: "studio", needsApproval: true, files: true };
      const links: Record<string, unknown> = { gatewayOf: () => ({ gateway: "studio", connected: true }), list: async () => [lode],
        connected: () => true, fits: () => true, start: async () => ({ state: "waiting" }), sync: async () => {}, offlineSince: () => undefined };
      service.links = new Proxy(links, { get: (target, key: string) => target[key] ?? (() => undefined) }) as unknown as NonNullable<AgentRunsService["links"]>;
      const request = await ask({ action: "start", agent: "lode@studio", message: "Read it.", files: ["seeds.txt"] },
        { fileAccess: await fileAccess(), waitLimitMs: 30 });
      expect(await copies(home)).toHaveLength(1);
      // The other computer said no, and nobody has read that answer yet.
      service.denyRequest(request.runId, "Not allowed.");

      await service.stopConversation(conversationOfRun(request.runId), "user");

      await vi.waitFor(async () => expect(await copies(home)).toEqual([]));
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("timeline", () => {
  const second = 1_000, hour = 3_600_000;
  let clock: number;
  const open = () => new AgentRunsService({ home, hostFor: async (id) => hosts[id]!, now: () => clock });

  beforeEach(() => {
    clock = 100 * hour;
    service.close();
    service = open();
  });

  async function timeline() {
    const { conversation } = (await service.detailVisible("local", hosts.pom!.messages[0]!.requestId))!;
    return service.timeline("local", (await service.conversationView("local", conversation.id))!);
  }
  const rowOf = async (agent: string) => (await timeline()).bars[hosts[agent]!.messages[0]!.requestId];
  const askBelow = (agent: string, extra: object = {}) => ask({ action: "start", agent, message: "Soil?", mode: "async", ...extra }, {
    callerAgentId: "pom", caller: { kind: "agent-run", sessionKey: hosts.pom!.messages[0]!.sessionKey, turnKey: "pom-turn" },
  });
  /** Pom hands off to Zed and ends its turn. */
  async function handOff() {
    const startedAt = clock;
    await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
    await askBelow("zed");
    clock += 5 * second;
    hosts.pom!.settle({ state: "done", reply: "I asked Zed." });
    await vi.waitFor(async () => expect((await rowOf("pom")).at(-1)!.kind).toBe("wait"));
    return startedAt;
  }

  it.each([["10 seconds", 10 * second], ["several hours", 5 * hour]])("shows a run of %s as one bar of work", async (_name, time) => {
    const startedAt = clock;
    await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
    clock += time;
    expect(await rowOf("pom")).toEqual([{ kind: "work", startedAt, label: "Thinking…" }]);
    hosts.pom!.settle({ state: "done", reply: "Loam." });
    await vi.waitFor(async () => expect(await rowOf("pom")).toEqual([{ kind: "work", startedAt, endedAt: startedAt + time }]));
  });

  it("shows an open wait without an end, and the same wait after its end", async () => {
    const startedAt = await handOff();
    const zed = hosts.zed!.messages[0]!.requestId;
    clock += 20 * second;
    expect(await rowOf("pom")).toEqual([
      { kind: "work", startedAt, endedAt: startedAt + 5 * second },
      { kind: "wait", startedAt: startedAt + 5 * second, runs: [{ runId: zed, name: "Zed" }] },
    ]);

    hosts.zed!.settle({ state: "stopped" });
    await service.stopRunTree(hosts.pom!.messages[0]!.requestId, "user");

    expect((await rowOf("pom"))[1]).toEqual(
      { kind: "wait", startedAt: startedAt + 5 * second, endedAt: startedAt + 25 * second, runs: [{ runId: zed, name: "Zed" }] });
  });

  it("keeps a handoff to two agents open after the first one ends, and names only the live one", async () => {
    await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
    await askBelow("zed");
    await askBelow("pilot");
    clock += 5 * second;
    hosts.pom!.settle({ state: "done", reply: "I asked." });
    await vi.waitFor(async () => expect((await rowOf("pom")).at(-1)!.kind).toBe("wait"));
    clock += 5 * second;
    hosts.zed!.settle({ state: "done", reply: "Sand." });
    await vi.waitFor(async () => expect((await rowOf("zed"))[0]!.endedAt).toBeDefined());
    clock += 5 * second;

    const wait = (await rowOf("pom")).at(-1)!;

    expect(wait.endedAt).toBeUndefined();
    expect(wait.runs).toEqual([{ runId: hosts.pilot!.messages[0]!.requestId, name: "Pilot" }]);
  });

  it("shows one wait for a CLI agent that hits its wait limit twice", async () => {
    await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
    const caller = { kind: "agent-run", sessionKey: hosts.pom!.messages[0]!.sessionKey, turnKey: "pom-turn" } as const;
    const below = (args: object) => ask(args, { callerAgentId: "pom", caller, waitLimitMs: 30 });
    const startedAt = clock;
    /** The CLI call hits its limit 45 s after it started. */
    const toTheLimit = async (args: object) => {
      const pom = hosts.pom!.messages[0]!.requestId;
      const before = service.waitsFor(pom).length;
      const call = below(args);
      await vi.waitFor(() => expect(service.waitsFor(pom)).toHaveLength(before + 1), { interval: 1 });
      clock += 45 * second;
      return call;
    };
    const { runId } = await toTheLimit({ action: "start", agent: "zed", message: "Soil?" });
    await toTheLimit({ action: "status", runId, wait: true });
    clock += 5 * second;

    expect((await rowOf("pom")).filter((bar) => bar.kind === "wait")).toEqual([
      { kind: "wait", startedAt, endedAt: startedAt + 90 * second, runs: [{ runId, name: "Zed" }] },
    ]);
  }, 10_000);

  it.each(["stopped", "failed"] as const)("ends the wait of a %s run with the run", async (state) => {
    const startedAt = await handOff();
    clock += 5 * second;

    if (state === "stopped") await service.stopRunTree(hosts.pom!.messages[0]!.requestId, "user");
    else service.settleRun(hosts.pom!.messages[0]!.requestId, { state: "failed", error: "Broken." });

    expect((await rowOf("pom")).at(-1)).toMatchObject({ kind: "wait", endedAt: startedAt + 10 * second });
  });

  it("keeps one wait over a restart after a handoff", async () => {
    const startedAt = await handOff();
    service.close();
    service = open();
    hosts.pom!.outcome = { state: "done", reply: "I asked Zed." };
    await service.reconcile();
    await new Promise((resolve) => setTimeout(resolve, 600));
    clock += 5 * second;

    expect(service.waitsFor(hosts.pom!.messages[0]!.requestId)).toHaveLength(1);
    expect((await rowOf("pom")).map((bar) => [bar.kind, bar.startedAt])).toEqual([["work", startedAt], ["wait", startedAt + 5 * second]]);
  });

  it("says that an older run with a handoff and no stored wait was not recorded", async () => {
    const startedAt = await handOff();
    const db = new Database(path.join(home, "agent-runs.sqlite"));
    db.prepare("DELETE FROM waits").run();
    db.close();

    expect(await rowOf("pom")).toEqual([{ kind: "unknown", startedAt }]);
  });
  const tool = (name: string, label: string, startedAt: number, endedAt: number) =>
    ({ id: label, name, label, startedAt, endedAt, status: "done" as const, isError: false });

  /** Pom works 30 s. It asks Zed, which the viewer sees, and then does the other calls. */
  async function labelled(others: ReturnType<typeof tool>[]) {
    const startedAt = clock;
    const asked = { ...tool("ask_agent", "Asking Zed", startedAt, startedAt + 20 * second),
      id: "call-1", arguments: { action: "start" }, result: { text: "{}" } };
    hosts.pom!.agentRunTrace = async () => ({ live: null, items: [
      { id: "1", role: "assistant", text: "", timestamp: startedAt, reasoning: [], toolCalls: [asked, ...others], toolCallCount: 1 + others.length },
    ] });
    await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
    await askBelow("zed");
    clock += 30 * second;
    hosts.zed!.settle({ state: "done", reply: "Sand." });
    return startedAt;
  }
  /** Pom ends its turn. It then waits for the report of Zed, so its work bar is finished. */
  async function finish() {
    hosts.pom!.settle({ state: "done", reply: "Loam." });
    await vi.waitFor(async () => expect((await rowOf("pom")).at(-1)!.kind).toBe("wait"));
  }

  it("labels a finished bar with its longest tool step, and not with a longer ask_agent step", async () => {
    const startedAt = clock;
    await labelled([tool("read", "Reading the plan", startedAt, startedAt + second),
      tool("bash", "Running the checks", startedAt + second, startedAt + 4 * second)]);
    await finish();

    expect((await rowOf("pom"))[0]).toMatchObject({ kind: "work", label: "Running the checks" });
  });

  it("labels a bar with an ask_agent step when it is the only step", async () => {
    await labelled([]);
    await finish();

    expect((await rowOf("pom"))[0]).toMatchObject({ kind: "work", label: "Asking Zed" });
  });

  const pendingCall = async () => ({ items: [], live: {
    id: "1", role: "assistant" as const, text: "", timestamp: clock, reasoning: [], toolCalls: [], toolCallCount: 0, activity: "Asking Zed about pears",
  } });

  it("says the label of a pending call, as the run detail does", async () => {
    hosts.pom!.agentRunTrace = pendingCall;
    await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
    clock += second;

    expect((await rowOf("pom"))[0]!.label).toBe("Asking Zed about pears…");
  });

  it("hides the label of a pending call from a viewer who cannot use each agent", async () => {
    access.multiUser = true;
    access.removed.add("zed");
    hosts.pom!.agentRunTrace = pendingCall;
    await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
    clock += second;

    expect((await rowOf("pom"))[0]!.label).toBe("Thinking…");
  });

  it("does not say the label of a pending call of the first agent, which its run detail does not show", async () => {
    const startedAt = clock;
    const pilot: AgentRunTargetHost = hosts.pilot!;
    pilot.chatTurns = async () => [{ requestId: "turn:turn-1", startedAt, state: "live", items: [], live: (await pendingCall()).live }];
    const { runId } = await ask({ action: "start", agent: "pom", message: "Soil?", mode: "async" });
    const { conversation } = (await service.detailVisible("local", runId))!;
    clock += second;

    const { bars } = await service.timeline("local", (await service.conversationView("local", conversation.id))!);

    expect(bars.first!.at(-1)!.label).toBe("Thinking…");
  });

  it("does not end a stopped room agent at a stop that is older than its last wait", async () => {
    // Ada stops Pom at 5 s. Zed finishes at 9 s. Ada then stops the first agent, and no run has that time.
    const run = (id: string, status: "stopped" | "done", endedAt: number) => ({
      id, askedAgentId: id, requestId: id, parentRunId: null, messageId: "m1", status, startedAt: 2_000, endedAt,
      ...(status === "stopped" && { stoppedByLabel: "Ada" }),
    }) as AgentRunRecord;

    const { bars } = await service.roomTimeline({
      view: { conversation: { id: "c1", startedAt: 1_000 }, runs: [run("pom", "stopped", 5_000), run("zed", "done", 9_000)] } as never,
      endedAt: 12_000,
      first: { items: [{ id: "m1", role: "assistant", text: "", timestamp: 2_000, reasoning: [], toolCalls: [], toolCallCount: 0 }],
        live: null, complete: true, status: "stopped", stoppedByLabel: "Ada" },
      stepsOf: async () => undefined,
    });

    expect(bars.first).toEqual([{ kind: "unknown", startedAt: 1_000, endedAt: 12_000 }]);
  });

  it("keeps the wait of the first agent for a run that got its OK after the turn ended", async () => {
    const startedAt = clock;
    const call = { id: "call-1", name: "ask_agent", arguments: { action: "start", mode: "async" }, startedAt, endedAt: startedAt, status: "done" as const, isError: false };
    const pilot: AgentRunTargetHost = hosts.pilot!;
    pilot.chatTurns = async () => [{ requestId: "turn:turn-1", startedAt, endedAt: startedAt + 5 * second, state: "done",
      items: [{ id: "1", role: "assistant", text: "", timestamp: startedAt, reasoning: [], toolCalls: [call], toolCallCount: 1 }] }];
    hosts.zed!.answer = "Sand.";
    await ask({ action: "start", agent: "zed", message: "Soil?" }, { toolCallId: "call-0" });
    service.links = linkToRidge();
    const { runId } = await ask({ action: "start", agent: "mill@ridge", message: "Soil?", mode: "async" });
    const conversation = { id: service.runById(runId)!.conversationId };
    clock += 20 * second;
    const first = async () => (await service.timeline("local", (await service.conversationView("local", conversation.id))!)).bars.first;
    expect((await first()).at(-1)).toEqual({ kind: "wait", startedAt: startedAt + 5 * second, chatFree: true });

    service.approveRequest(runId);
    clock += second;

    expect((await first()).slice(1)).toMatchObject([
      { kind: "wait", startedAt: startedAt + 5 * second, endedAt: startedAt + 20 * second, beforeStart: true },
      { kind: "wait", startedAt: startedAt + 20 * second, runs: [{ runId, name: "Mill" }] },
    ]);
  });

  it("ends the handoff wait when the gateway stops just after it delivers the report", async () => {
    await handOff();
    const markDelivered = AgentRunStore.prototype.markDelivered;
    const spy = vi.spyOn(AgentRunStore.prototype, "markDelivered").mockImplementation(function (this: AgentRunStore, ...args) {
      markDelivered.apply(this, args);
      throw new Error("The gateway stopped.");
    });
    hosts.pom!.deliverAgentReport = async () => ({ state: "admitted" }) as never;
    hosts.zed!.settle({ state: "done", reply: "Sand." });
    await vi.waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 3_000 });
    spy.mockRestore();

    expect(service.waitsFor(hosts.pom!.messages[0]!.requestId)).toMatchObject([{ endedAt: clock }]);
  });

});

it("refuses an addition to a run on a linked gateway, also while it waits for the OK, and sends nothing", async () => {
  service.links = linkToRidge();
  const asked = await start("mill@ridge", { waitLimitMs: 1 });
  const refused = await ask({ action: "steer", runId: asked.runId, message: "Also sow." });
  expect(refused).toMatchObject({ isError: true });
  expect(refused.error).toContain("ridge can't receive additions. Nothing was sent.");
});

it("lets only the asking agent, for the same user, add to a run", async () => {
  const first = await start("pom", { waitLimitMs: 1 });
  const addition = { action: "steer", runId: first.runId, message: "Also sow." };
  const notFound = { isError: true, error: "Run not found." };
  expect(await ask(addition, { callerAgentId: "zed" })).toEqual(notFound);
  expect(await ask(addition, { owner: "bob" })).toEqual(notFound);
  expect(hosts.pom!.additions).toEqual([]);
  expect(await ask(addition)).toMatchObject({ runId: first.runId, status: "working", addition: "next_step" });
});

it("ends a run whose turn fails after an addition that came before the restart recovery", async () => {
  const first = await start("pom", { waitLimitMs: 1 });
  service.close();
  let fail!: (outcome: AgentChildOutcome) => void;
  hosts.pom!.watchAgentSession = () => new Promise<AgentChildOutcome>((resolve) => { fail = resolve; });
  hosts.pom!.withdrawAgentAdditions = async () => true;
  service = new AgentRunsService({ home, hostFor: async (id) => hosts[id]! });
  await ask({ action: "steer", runId: first.runId, message: "Also sow." });
  fail({ state: "failed", error: "The branch broke." });
  await vi.waitFor(async () => expect(await ask({ action: "status", runId: first.runId }))
    .toMatchObject({ status: "failed", error: "The branch broke." }));
});

it("ends with the failure of the last turn, not the answer of an earlier one, after a restart", async () => {
  const first = await start("pom", { waitLimitMs: 1 });
  await ask({ action: "steer", runId: first.runId, message: "Also sow." });
  await ask({ action: "steer", runId: first.runId, message: "Also water." });
  const [sow, water] = hosts.pom!.additions;
  service.close();
  const settle = new Map<string, (outcome: AgentChildOutcome) => void>();
  hosts.pom!.watchAgentSession = (_session?: string, requestId?: string) =>
    new Promise<AgentChildOutcome>((resolve) => { settle.set(requestId!, resolve); });
  hosts.pom!.withdrawAgentAdditions = async () => true;
  service = new AgentRunsService({ home, hostFor: async (id) => hosts[id]! });
  await service.reconcile();
  expect([...settle.keys()].sort()).toEqual([first.runId, sow, water].sort());
  settle.get(first.runId!)!({ state: "done", reply: "Rebased." });
  await new Promise((resolve) => setTimeout(resolve, 0));
  settle.get(sow!)!({ state: "failed", error: "The branch broke." });
  await vi.waitFor(async () => expect(await ask({ action: "status", runId: first.runId }))
    .toMatchObject({ status: "failed", error: "The branch broke." }));
});
