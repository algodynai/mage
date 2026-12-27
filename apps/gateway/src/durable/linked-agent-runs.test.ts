import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DeviceRoom } from "@mage/shared";
import { afterEach, expect, it, vi } from "vitest";
import { RoomPeerHub, type RoomFrame } from "../rooms/peer-hub.js";
import { DeviceApprovals, getDeviceApprovals } from "../relay/device-approvals.js";
import { linkedRoomPeerKey } from "../relay/device-link-client.js";
import { createFileDeviceSettingsStore, deviceAgentKey, deviceChatKey } from "../relay/device-settings.js";
import { getDeviceTurns } from "../relay/device-turns.js";
import type { RemoteGateway } from "../relay/store.js";
import { RelayWsBridge } from "../relay/ws.js";
import { AgentRunsService, type RemoteRun, type RemoteStart } from "./agent-runs.js";
import { LinkedAgentRuns } from "./linked-agent-runs.js";

const agents = [{ id: "pilot", name: "Pilot" }, { id: "iris", name: "Iris" }, { id: "secret", name: "Hidden Planner" }];
/** The setting of the gateway under test. */
const setting = vi.hoisted(() => ({} as { agentConversations?: { enabled: boolean } }));
/** Runs at each access check, which is a wait inside a request. A test changes the switch there. */
const accessCheck = vi.hoisted(() => ({} as { run?: () => void }));
vi.mock("../config/index.js", async (original) => ({
  ...await original<typeof import("../config/index.js")>(),
  loadConfig: () => ({ agents, ...setting }),
  getAgent: (id: string) => agents.find((agent) => agent.id === id),
}));
vi.mock("../durable-mode/resolve.js", () => ({
  durableModeFor: async (_user: unknown, agent: { id: string }) => {
    accessCheck.run?.();
    return agent.id !== "secret";
  },
}));

vi.mock("../relay/state.js", () => ({
  isRelayEnabled: () => true,
  isTrustedRequest: (origin?: string) => origin === undefined,
  getLinkedGateways: () => [{ name: "ridge", url: "http://127.0.0.1:1", token: "key" }],
  resolveRemoteAgent: (agentId: string) => ({ agentId }),
}));

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  delete setting.agentConversations;
  delete accessCheck.run;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A link to a linked gateway that answers each request with `answer`. No answer means a lost frame. */
async function fakePeer(answer: (frame: RoomFrame) => unknown, older = false) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "mage-linked-runs-"));
  const service = new AgentRunsService({ home, hostFor: async () => { throw new Error("No local host"); } });
  const hub = new RoomPeerHub();
  const links = new LinkedAgentRuns(hub, service, () => []);
  const sent: string[] = [];
  const connection = hub.connect({ key: "ridge#1", name: "ridge", userId: "local", ...(!older && { agentRuns: true as const }) }, (text) => {
    const { requestId, payload } = JSON.parse(text) as DeviceRoom;
    if (payload.kind !== "frame") return true;
    sent.push(payload.frame.op);
    void Promise.resolve(answer(payload.frame)).then((value) => {
      if (value !== undefined) connection.receive({ type: "room", requestId, payload: { kind: "result", value } });
    });
    return true;
  });
  cleanups.push(() => fs.rm(home, { recursive: true, force: true }), () => service.close(), () => links.close());
  return { links, sent };
}

const start = (runId: string): RemoteStart => ({
  runId, conversationId: randomUUID(), agent: "iris", message: "Count.", callerId: "pilot", callerName: "Pilot", hop: 1, hopLimit: 3,
});

it("lists no agents of a gateway that does not announce support, and sends it nothing", async () => {
  const { links, sent } = await fakePeer(() => [{ id: "iris", name: "Iris" }], true);
  expect(await links.list("local")).toEqual([]);
  expect(sent).toEqual([]);
});

it("keeps a start with no answer open, and reports a refusal as data", async () => {
  vi.useFakeTimers();
  cleanups.push(() => vi.useRealTimers());
  const { links } = await fakePeer((frame) => frame.runId === "lost" ? undefined : { refused: true });
  const lost = links.start("ridge#1", start("lost"));
  await vi.advanceTimersByTimeAsync(11_000);
  expect(await lost).toEqual({ state: "no-answer" });
  expect(await links.start("ridge#1", start("other"))).toEqual({ state: "refused" });
});

const ridge: RemoteGateway = { name: "ridge", url: "http://127.0.0.1:1", token: "key" };

/** The service of one gateway. `peer` is the other end of its device link, which answers with `answer`. */
async function linkedService(options: {
  key?: string; userId?: string; answer?: (frame: RoomFrame) => unknown; linked?: boolean; approvals?: DeviceApprovals;
} = {}) {
  const { key = linkedRoomPeerKey(ridge), userId = "local", answer = () => undefined, linked = true } = options;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "mage-linked-runs-"));
  const callers: string[] = [];
  const service = new AgentRunsService({ home, hostFor: async () => ({
    runAgentMessage: async ({ callerAgentId }: { callerAgentId: string }) => {
      callers.push(callerAgentId);
      return { settled: new Promise<never>(() => {}) };
    },
    stopAgentSession: async () => {},
    agentSessionOutcome: async () => "live" as const,
    agentTurnLive: async () => true,
  }) as never });
  const hub = new RoomPeerHub();
  const approvals = options.approvals ?? new DeviceApprovals();
  const settings = createFileDeviceSettingsStore(path.join(home, "device-settings.json"));
  /** The saved links of this gateway. A test replaces one to link again under the same name. */
  const gateways = [ridge];
  const links = new LinkedAgentRuns(hub, service, () => gateways, () => [{ name: "ridge", connected: true }],
    { approvals, settings: () => settings });
  const connect = (peerKey: string) => {
    const results = new Map<string, unknown>();
    const connection = hub.connect({ key: peerKey, name: "ridge", userId, agentRuns: true }, (text) => {
      const { requestId, payload } = JSON.parse(text) as DeviceRoom;
      if (payload.kind === "result") results.set(requestId!, payload.value);
      if (payload.kind === "frame") void Promise.resolve(answer(payload.frame)).then((value) => {
        if (value !== undefined) connection.receive({ type: "room", requestId, payload: { kind: "result", value } });
      });
      return true;
    });
    const send = (frame: RoomFrame) => {
      const requestId = randomUUID();
      connection.receive({ type: "room", requestId, payload: { kind: "frame", frame } });
      return requestId;
    };
    const request = async (frame: RoomFrame) => {
      const requestId = send(frame);
      await vi.waitFor(() => expect(results.has(requestId)).toBe(true), { timeout: 10_000 });
      return results.get(requestId) as { runs?: RemoteRun[] };
    };
    return { send, request, close: () => connection.close() };
  };
  const peer = linked ? connect(key) : undefined;
  cleanups.push(() => fs.rm(home, { recursive: true, force: true }), () => service.close(), () => links.close());
  const ask = (args: Record<string, unknown>, owner = "local") => service.execute({
    callerAgentId: "pilot", owner, userName: "Alice", toolCallId: "call", args,
    caller: { kind: "chat", sessionRef: "main", turnKey: "turn", requestText: "Count." },
  });
  return { service, links, callers, send: (frame: RoomFrame) => peer!.send(frame), request: (frame: RoomFrame) => peer!.request(frame),
    ask, connect, approvals, settings, gateways };
}

const incoming = (message = "Count.") => ({ op: "ask_start", ...start(randomUUID()), message });
const accepting = () => linkedService({ key: "alice", userId: "alice" });

it("never resolves the name that a linked gateway gives for a stop as a local agent", async () => {
  const { request } = await accepting();
  const frame = incoming();
  await request(frame);
  await request({ op: "ask_stop", runId: frame.runId, stoppedBy: "secret" });
  expect((await request({ op: "ask_status", runId: frame.runId })).runs![0]).toMatchObject({ status: "stopped", stoppedBy: "secret" });
});

it("gives the local agent a caller ID with the name of its gateway", async () => {
  const { request, callers } = await accepting();
  await request(incoming());
  await vi.waitFor(() => expect(callers).toEqual(["pilot@ridge"]));
});

it("applies a stop that arrives while the start is still checked", async () => {
  const { send, request } = await accepting();
  const frame = incoming();
  send(frame);
  await request({ op: "ask_stop", runId: frame.runId, stoppedBy: "Pilot" });
  await vi.waitFor(async () => expect((await request({ op: "ask_status", runId: frame.runId })).runs![0]).toMatchObject({ status: "stopped" }));
});

it("answers the status of a run whose message almost fills a frame", async () => {
  const { request } = await accepting();
  const frame = incoming("x".repeat(9 * 1024 * 1024 - 260));
  await request(frame);
  expect((await request({ op: "ask_status", runId: frame.runId })).runs![0]).toMatchObject({ status: "working" });
});

const remoteTop = (id: string, extra: Partial<RemoteRun> = {}): RemoteRun => ({
  id, parentRunId: null, callerAgentId: "pilot", callerName: "Pilot", askedAgentId: "iris", askedName: "Iris", toolCallId: "",
  task: "", status: "working", startedAt: 1, hop: 1, owed: [], waits: [], ...extra,
});
const child = (parentRunId: string, extra: Partial<RemoteRun> = {}) =>
  remoteTop(randomUUID(), { parentRunId, callerAgentId: "iris", askedAgentId: "scout", askedName: "Scout", hop: 1, ...extra });

/** Hands off one run to iris@ridge. The answer to the start is lost. */
async function handedOff(answer: (frame: RoomFrame) => unknown) {
  const gateway = await linkedService({ answer: (frame) => frame.op === "ask_list" ? [
    { id: "pom@loc", name: "Pom" }, { id: "no/path", name: "Broken" }, { id: "iris", name: "Iris" },
  ] : answer(frame) });
  const { runId } = await gateway.ask({ action: "start", agent: "iris@ridge", message: "Count.", mode: "async" }) as { runId: string };
  return { ...gateway, runId };
}

it("lists every agent ID that the relay carries", async () => {
  const { links } = await handedOff(() => ({ ok: true }));
  expect((await links.list("local")).map((agent) => agent.id)).toEqual(["pom@loc@ridge", "iris@ridge"]);
});

it("keeps a run open after a lost answer, applies a repeated status once, and delivers a stop", async () => {
  const stops: unknown[] = [];
  let answerStatus = () => ({} as { runs?: RemoteRun[] });
  const { ask, service, links, runId } = await handedOff((frame) => {
    if (frame.op === "ask_start") return { nonsense: true };
    if (frame.op === "ask_stop") { stops.push(frame.runId); return { ok: true }; }
    return answerStatus();
  });
  expect(service.runById(runId)).toMatchObject({ status: "working", openRemote: 1 });
  answerStatus = () => ({ runs: [remoteTop(runId)] });
  await links.sync(runId);
  await links.sync(runId);
  expect(service.runById(runId)).toMatchObject({ status: "working", acked: 1 });
  await ask({ action: "stop", runId });
  await vi.waitFor(() => expect(stops).toEqual([runId]));
  answerStatus = () => ({ runs: [remoteTop(runId, { status: "done", reply: "Nine." })] });
  await links.sync(runId);
  expect(service.runById(runId)).toMatchObject({ status: "stopped" });
  expect(service.runById(runId)!.reply).toBeUndefined();
});

it("stops a waiting turn at once, and sends one stop after the answer to the start", async () => {
  const toPeer: RoomFrame[] = [];
  let answerStart!: (value: unknown) => void;
  const { ask, service, links } = await linkedService({ answer: (frame) => {
    if (frame.op === "ask_list") return [{ id: "iris", name: "Iris" }];
    toPeer.push(frame);
    if (frame.op === "ask_start") return new Promise((resolve) => { answerStart = resolve; });
    return frame.op === "ask_stop" ? { ok: true } : {};
  } });
  const waiting = ask({ action: "start", agent: "iris@ridge", message: "Count." });
  await vi.waitFor(() => expect(toPeer.map((frame) => frame.op)).toEqual(["ask_start"]));
  const runId = (toPeer[0] as { runId?: string }).runId!;

  await service.stopTurn("turn");
  expect(service.runById(runId)).toMatchObject({ status: "stopped", stoppedBy: "user" });
  await new Promise((resolve) => setImmediate(resolve));
  expect(toPeer.map((frame) => frame.op)).toEqual(["ask_start"]);

  answerStart({ ok: true });
  expect(await waiting).toMatchObject({ runId, status: "stopped" });
  const stops = () => toPeer.filter((frame) => frame.op === "ask_stop");
  const oneStop = [{ op: "ask_stop", runId, stoppedBy: "user" }];
  // The service sends the stop. Only then does the test read the run again, to find a second stop.
  await vi.waitFor(() => expect(stops()).toEqual(oneStop));
  await links.sync(runId);
  expect(stops()).toEqual(oneStop);
});

it("writes nothing of a status that is not one tree below the requested run", async () => {
  let runs: RemoteRun[] = [];
  const { service, links, runId } = await handedOff((frame) => frame.op === "ask_start" ? { ok: true } : { runs });
  const good = child(runId);
  const stray = child(randomUUID());
  runs = [remoteTop(runId, { status: "done", reply: "Nine." }), good, stray];
  await links.sync(runId);
  expect(service.runById(runId)).toMatchObject({ status: "working" });
  expect(service.runById(good.id)).toBeUndefined();
});

it("waits for the runs that the linked gateway says a run still owes", async () => {
  let runs: RemoteRun[] = [];
  const { service, links, runId } = await handedOff((frame) => frame.op === "ask_start" ? { ok: true } : { runs });
  const owed = child(runId);
  runs = [remoteTop(runId, { status: "waiting", owed: [owed.id] }), owed];
  await links.sync(runId);
  expect(service.owedTo(runId)).toEqual([owed.id]);
  // The copy stays below the run that was asked there.
  expect(service.runById(owed.id)).toMatchObject({ parentRunId: runId });
});

it("answers as for an unknown agent when the connected gateway is too old to have any", async () => {
  const { ask } = await linkedService({ linked: false });
  expect(JSON.stringify(await ask({ action: "start", agent: "iris@ridge", message: "Count." }))).toContain('No agent \\"iris@ridge');
});

it("reads a status with a lower run of an agent ID that the relay does not carry", async () => {
  let runs: RemoteRun[] = [];
  const { service, links, runId } = await handedOff((frame) => frame.op === "ask_start" ? { ok: true } : { runs });
  const lower = { ...child(runId), askedAgentId: "a#b" };
  runs = [remoteTop(runId, { status: "done", reply: "Nine." }), lower];
  await links.sync(runId);
  expect(service.runById(runId)).toMatchObject({ status: "done", reply: "Nine." });
});

/** The ways around the card. Each one proves that no agent ran. The gateway under test opened the link. */
const CHAT = "session:durable-main";

/** A run that this computer asked on the link: its conversation is kept here, in the Main of the pilot. */
async function keptHere(gate: { approvals?: DeviceApprovals } = {}) {
  const gateway = await linkedService({ ...gate, answer: (frame) => frame.op === "ask_list" ? [{ id: "iris", name: "Iris" }]
    : frame.op === "ask_start" ? { ok: true } : frame.op === "ask_status" ? { runs: [remoteTop(String(frame.runId))] } : {} });
  const { runId } = await gateway.ask({ action: "start", agent: "iris@ridge", message: "Count.", mode: "async" }) as { runId: string };
  const { conversationId } = gateway.service.runById(runId)!;
  return { ...gateway, viaRunId: runId, conversationId,
    back: (extra: Record<string, unknown> = {}) => ({ ...incoming(), agent: "iris", callerId: "iris", conversationId, viaRunId: runId, ...extra }),
    cards: (agentId = "pilot", chat = CHAT) => gateway.approvals.pendingFor(agentId, chat) };
}

it("takes no claim of an approval, a chat or a user from a request", async () => {
  const gateway = await keptHere();
  expect(await gateway.request(gateway.back({
    approved: true, allow: true, chat: "session:thread:other", agentId: "iris", userId: "alice", full: true, askAgents: true,
  }))).toEqual({ pending: true });
  expect(gateway.cards()).toHaveLength(1);
  expect(await gateway.request({ ...incoming(), approved: true, chat: CHAT, userId: "local" })).toEqual({ denied: "no_chat" });
  expect(gateway.callers).toEqual([]);
});

it("finds no chat through a run above that is missing, unknown, finished, of another link or of another conversation", async () => {
  const gateway = await keptHere();
  const refused = async (frame: RoomFrame, from = gateway.request) => expect(await from(frame)).toEqual({ refused: true });
  await refused(gateway.back({ viaRunId: undefined }));
  await refused(gateway.back({ viaRunId: randomUUID() }));
  await refused(gateway.back(), gateway.connect("ridge#other").request);
  const other = await gateway.service.execute({
    callerAgentId: "pilot", owner: "local", userName: "Alice", toolCallId: "call",
    args: { action: "start", agent: "iris@ridge", message: "Other.", mode: "async" },
    caller: { kind: "chat", sessionRef: "thread:t1", turnKey: "other-turn", requestText: "Other." },
  }) as { runId: string };
  await refused(gateway.back({ viaRunId: other.runId }));
  await gateway.service.stopTurn("turn");
  await refused(gateway.back());
  expect(gateway.cards()).toEqual([]);
  expect(gateway.callers).toEqual([]);
});

it("links a conversation of the other gateway only with a live token of the same link, and only once", async () => {
  const gateway = await keptHere();
  const issue = (chat: string, extra: Partial<{ gateway: string; generation: string }> = {}) =>
    getDeviceTurns().issue({ gateway: "ridge", generation: undefined, agentId: "iris", chat, page: undefined, ...extra });
  const conversationId = randomUUID();
  const link = async (turnToken: string) => {
    gateway.send({ op: "ask_chat", conversationId, turnToken });
    await new Promise((resolve) => setImmediate(resolve));
  };
  const ended = issue("session:ended");
  getDeviceTurns().end(ended);
  for (const token of ["wrong", ended, issue("session:other", { gateway: "quince" }), issue("session:old", { generation: "1" })]) await link(token);
  expect(await gateway.request({ ...incoming(), conversationId })).toEqual({ denied: "no_chat" });

  await link(issue(CHAT));
  await link(issue("session:thread:second"));
  expect(await gateway.request({ ...incoming(), conversationId })).toEqual({ pending: true });
  expect(gateway.cards("iris@ridge")).toHaveLength(1);
  expect(gateway.cards("iris@ridge", "session:thread:second")).toEqual([]);
  expect(gateway.callers).toEqual([]);
});

/** A page socket of the local gateway, subscribed to one chat. */
function bridgePage(sessionId: string, origin?: string) {
  const bridge = new RelayWsBridge({ readyState: 1, send: () => {}, close: () => {} } as never, { origin }, () => {});
  bridge.handle(JSON.stringify({ type: "subscribe", agentId: "pilot", sessionId }));
  cleanups.push(() => bridge.close());
  return (approvalId: string) => bridge.handle(JSON.stringify({ type: "device_approval_answer", approvalId, approve: true }));
}

it("takes one answer, from a trusted page of the chat of the card", async () => {
  // Pages answer through the approval list of the process, so this gateway uses it.
  const gateway = await keptHere({ approvals: getDeviceApprovals() });
  const frame = gateway.back();
  await gateway.request(frame);
  const [card] = gateway.cards();
  bridgePage("thread:other")(card!.approvalId);
  bridgePage("durable-main", "https://evil.example")(card!.approvalId);
  expect(gateway.cards()).toHaveLength(1);
  expect(gateway.callers).toEqual([]);

  bridgePage("durable-main")(card!.approvalId);
  await vi.waitFor(() => expect(gateway.callers).toEqual(["iris@ridge"]));
  expect(gateway.approvals.answer(card!.approvalId, true)).toBe(false);
  expect(gateway.callers).toEqual(["iris@ridge"]);
});

it("takes no answer after the end of a request", async () => {
  const gateway = await keptHere();
  const frame = gateway.back();
  await gateway.request(frame);
  const [card] = gateway.cards();
  expect(gateway.approvals.answer(card!.approvalId, false)).toBe(true);
  expect(gateway.approvals.answer(card!.approvalId, true)).toBe(false);
  await vi.waitFor(async () => expect(await gateway.request({ op: "ask_status", runId: frame.runId })).toEqual({ denied: "refused" }));
  expect(await gateway.request(frame)).toEqual({ pending: true });
  expect(gateway.cards()).toEqual([]);
  expect(gateway.callers).toEqual([]);
});

it("starts nothing when a stop follows Allow before the run exists", async () => {
  const gateway = await keptHere();
  const frame = gateway.back();
  await gateway.request(frame);
  gateway.approvals.answer(gateway.cards()[0]!.approvalId, true);
  gateway.send({ op: "ask_stop", runId: frame.runId, stoppedBy: "Pilot" });
  await vi.waitFor(async () => expect(await gateway.request({ op: "ask_status", runId: frame.runId })).toEqual({ denied: "cancelled" }));
  expect(gateway.callers).toEqual([]);
});

it("lets a switch that was turned on while the link was down apply only to a request that is still asked", async () => {
  const gateway = await keptHere();
  const stopped = gateway.back();
  const waiting = gateway.back();
  await gateway.request(stopped);
  await gateway.request(waiting);
  gateway.settings.setChat(deviceChatKey(ridge, "pilot", CHAT), { full: false, askAgents: true });
  gateway.connect(linkedRoomPeerKey(ridge)).close();
  const link = gateway.connect(linkedRoomPeerKey(ridge));
  await link.request({ op: "ask_stop", runId: stopped.runId, stoppedBy: "Pilot" });
  expect(gateway.callers).toEqual([]);

  await link.request({ op: "ask_status", runId: waiting.runId });
  await vi.waitFor(() => expect(gateway.callers).toEqual(["iris@ridge"]));
  await new Promise((resolve) => setImmediate(resolve));
  expect(gateway.callers).toHaveLength(1);
});

it("takes no Allow after a reconnection until the other gateway shows that it still asks", async () => {
  const gateway = await keptHere();
  const stopped = gateway.back();
  const waiting = gateway.back();
  await gateway.request(stopped);
  await gateway.request(waiting);
  const [first, second] = gateway.cards();
  gateway.connect(linkedRoomPeerKey(ridge)).close();
  const link = gateway.connect(linkedRoomPeerKey(ridge));
  // The user stopped this request during the outage, and the stop is still on its way.
  gateway.approvals.answer(first!.approvalId, true);
  await link.request({ op: "ask_stop", runId: stopped.runId, stoppedBy: "Pilot" });
  expect(gateway.callers).toEqual([]);

  expect(gateway.approvals.answer(second!.approvalId, true)).toBe(false);
  await link.request({ op: "ask_status", runId: waiting.runId });
  expect(gateway.approvals.answer(second!.approvalId, true)).toBe(true);
  await vi.waitFor(() => expect(gateway.callers).toEqual(["iris@ridge"]));
});

it("gives the asking agent a refusal that comes later as a tool error", async () => {
  let runId = "";
  const { ask, links } = await linkedService({ key: "alice", userId: "alice", answer: (frame) => {
    if (frame.op === "ask_list") return [{ id: "iris", name: "Iris" }];
    if (frame.op !== "ask_start") return { denied: "refused" };
    runId = String(frame.runId);
    return { pending: true };
  } });
  const answer = ask({ action: "start", agent: "iris@ridge", message: "Count." }, "alice");
  await vi.waitFor(() => expect(runId).not.toBe(""));
  await links.sync(runId);
  expect(await answer).toMatchObject({ isError: true, status: "failed", error: expect.stringContaining("refused this request. Iris did not get it.") });
});

it("makes one card and one run for one run ID", async () => {
  const gateway = await keptHere();
  const frame = gateway.back();
  await gateway.request(frame);
  await gateway.request(frame);
  expect(gateway.cards()).toHaveLength(1);
  expect(gateway.callers).toEqual([]);
  gateway.approvals.answer(gateway.cards()[0]!.approvalId, true);
  await vi.waitFor(() => expect(gateway.callers).toEqual(["iris@ridge"]));
  expect(await gateway.request(frame)).toEqual({ ok: true });
  expect(gateway.cards()).toEqual([]);
  expect(gateway.callers).toEqual(["iris@ridge"]);
});

it("refuses a resume of a run that another agent or link asked for", async () => {
  const gateway = await linkedService();
  gateway.settings.setAgentFullBackground(deviceAgentKey(ridge, "pilot@ridge"), true);
  gateway.settings.setAgentFullBackground(deviceAgentKey(ridge, "scout@ridge"), true);
  const first = incoming();
  expect(await gateway.request(first)).toEqual({ ok: true });
  await vi.waitFor(() => expect(gateway.callers).toHaveLength(1));
  const resume = { ...incoming(), conversationId: first.conversationId, resumes: first.runId };
  expect(await gateway.request({ ...resume, callerId: "scout" })).toEqual({ refused: true });
  expect(await gateway.connect("ridge#other").request(resume)).toEqual({ refused: true });
  expect(gateway.callers).toHaveLength(1);
});

it("gives a second user of the accepting gateway no agent of the linked computer", async () => {
  const gateway = await linkedService({ key: "alice", userId: "alice", answer: (frame) =>
    frame.op === "ask_list" ? [{ id: "iris", name: "Iris" }] : frame.op === "ask_start" ? { pending: true } : {} });
  const { runId } = await gateway.ask({ action: "start", agent: "iris@ridge", message: "Count.", mode: "async" }, "alice") as { runId: string };
  expect((await gateway.service.askableAll("bob", "pilot")).map((agent) => agent.id)).not.toContain("iris@ridge");
  expect(JSON.stringify(await gateway.ask({ action: "start", agent: "iris@ridge", message: "Count." }, "bob"))).toContain('No agent \\"iris@ridge');
  for (const action of ["status", "stop"]) {
    expect(await gateway.ask({ action, runId }, "bob")).toEqual({ isError: true, error: "Run not found." });
  }
  expect(gateway.service.runById(runId)).toMatchObject({ status: "waiting" });
  expect(gateway.callers).toEqual([]);
});

it("starts with the switch off for a new link that has the same name", async () => {
  const gateway = await linkedService();
  gateway.settings.setChat(deviceChatKey(ridge, "iris@ridge", CHAT), { full: true, askAgents: true });
  const renewed = { ...ridge, generation: "2" };
  gateway.gateways[0] = renewed;
  const link = gateway.connect(linkedRoomPeerKey(renewed));
  const conversationId = randomUUID();
  link.send({ op: "ask_chat", conversationId, turnToken: getDeviceTurns().issue({
    gateway: "ridge", generation: "2", agentId: "iris", chat: CHAT, page: undefined }) });
  expect(await link.request({ ...incoming(), conversationId })).toEqual({ pending: true });
  expect(gateway.approvals.pendingFor("iris@ridge", CHAT)).toHaveLength(1);
  expect(gateway.callers).toEqual([]);
});

it("ends a device call after 120 s while a request to ask an agent waits", async () => {
  const gateway = await keptHere();
  vi.useFakeTimers();
  cleanups.push(() => vi.useRealTimers());
  await gateway.request(gateway.back());
  const call = gateway.approvals.request({ gateway: "ridge", agentId: "iris@ridge", chat: CHAT, page: undefined, toolCallId: "call",
    tool: "device_bash", cwd: "/tmp", arguments: { command: "ls" }, signal: new AbortController().signal });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(await call).toBe("timeout");
  expect(gateway.cards()).toHaveLength(1);
});

it("lets 20 requests wait for one link, and gives one more an error", async () => {
  const gateway = await keptHere();
  for (let count = 0; count < 20; count++) expect(await gateway.request(gateway.back())).toEqual({ pending: true });
  expect(await gateway.request(gateway.back())).toEqual({ denied: "busy" });
  expect(gateway.cards()).toHaveLength(20);
});

const pageQuery = { limit: 30 };

it("lists a conversation with linked runs, and finds them by their names", async () => {
  const { service, runId } = await handedOff((frame) => frame.op === "ask_start" ? { ok: true } : undefined);
  const below = child(runId, { callerName: "Iris", startedAt: Date.now() + 1000 });
  service.applyRemote(runId, [remoteTop(runId), below]);

  const page = await service.conversationPage("local", { ...pageQuery, agent: "scout@ridge", q: "iris" });
  expect(page.running).toHaveLength(1);
  expect(page.running[0]!.runs.map((run) => [run.id, run.parentRunId])).toEqual([[runId, null], [below.id, runId]]);
  expect(page.running[0]!.conversation.title).toBe("Count.");
  expect(page.counts).toEqual({ conversations: 1, agents: 2 });
  expect(page.agents.map((agent) => agent.agentId)).toEqual(["iris@ridge", "pilot", "scout@ridge"]);
  expect((await service.runPage("local", { ...pageQuery, q: "scout" })).items.map((item) => item.run.id)).toEqual([below.id]);
});

it("lists a conversation that a linked gateway started, titled by the message of its first run", async () => {
  const { service, request } = await accepting();
  await request(incoming("Count the plums. Then report."));

  const page = await service.conversationPage("alice", { ...pageQuery, q: "plums" });
  expect(page.running).toHaveLength(1);
  expect(page.running[0]!.conversation).toMatchObject({ title: "Count the plums.", originGateway: "ridge", request: "" });
  expect(page.agents.map((agent) => agent.agentId)).toContain("pilot@ridge");
  expect((await service.conversationPage("local", pageQuery)).running).toEqual([]);
});

it("leaves a request that waits for the user's OK out of the lists, the counts, the agent filter and the search", async () => {
  const gateway = await linkedService({ key: "alice", userId: "alice", answer: (frame) =>
    frame.op === "ask_list" ? [{ id: "iris", name: "Iris" }] : frame.op === "ask_start" ? { pending: true } : {} });
  const { runId } = await gateway.ask({ action: "start", agent: "iris@ridge", message: "Count.", mode: "async" }, "alice") as { runId: string };

  for (const query of [pageQuery, { ...pageQuery, q: "count" }, { ...pageQuery, agent: "iris@ridge" }]) {
    expect(await gateway.service.conversationPage("alice", query)).toMatchObject({
      counts: { conversations: 0, agents: 0 }, agents: [], running: [], items: [],
    });
    expect((await gateway.service.runPage("alice", query)).items).toEqual([]);
  }

  // After the OK it is a run.
  gateway.service.approveRequest(runId);
  expect((await gateway.service.conversationPage("alice", pageQuery)).running.map((entry) => entry.runs.map((run) => run.id))).toEqual([[runId]]);
  expect((await gateway.service.runPage("alice", pageQuery)).items.map((item) => item.run.id)).toEqual([runId]);
});

// ALG-1158: the other gateway can read its list before the switch, so its request still arrives.
it.each([["opened the link", undefined], ["accepted the link", "alice"]])(
  "lists no agent and refuses a request with the reason while Agent Conversations is off, on the gateway that %s", async (_side, account) => {
    const gateway = await linkedService(account ? { key: account, userId: account } : {});
    setting.agentConversations = { enabled: false };
    expect(await gateway.request({ op: "ask_list" })).toEqual([]);
    expect(await gateway.request(incoming())).toEqual({ error: "Agent Conversations is off on the other gateway. Go on without this agent." });
    expect(gateway.callers).toEqual([]);
  });

/** Turns the switch off during the access check with this number. */
function offAtAccessCheck(number: number) {
  let checks = 0;
  accessCheck.run = () => { if (++checks === number) setting.agentConversations = { enabled: false }; };
}

it("starts nothing when the switch goes off while a start waits", async () => {
  const gateway = await linkedService();
  offAtAccessCheck(1);
  expect(await gateway.ask({ action: "start", agent: "iris", message: "Count." }))
    .toEqual({ isError: true, error: "Agent Conversations is off on this gateway. Answer without the other agent." });
  expect(gateway.callers).toEqual([]);
});

// The rules of a request are read twice. Each read waits for one access check per agent.
it.each([["first", 1], ["second", agents.length + 1]])(
  "starts no run of a linked request when the switch goes off during the %s read of the rules", async (_read, number) => {
    const gateway = await accepting();
    offAtAccessCheck(number);
    expect(await gateway.request(incoming())).toEqual({ error: "Agent Conversations is off on the other gateway. Go on without this agent." });
    expect(gateway.callers).toEqual([]);
  });

it("shows no card when the switch goes off while a linked request is checked", async () => {
  const gateway = await keptHere();
  offAtAccessCheck(1);
  expect(await gateway.request(gateway.back())).toEqual({ error: "Agent Conversations is off on the other gateway. Go on without this agent." });
  expect(gateway.cards()).toEqual([]);
});
