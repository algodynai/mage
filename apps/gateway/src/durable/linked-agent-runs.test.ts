import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DeviceRoom } from "@mage/shared";
import { afterEach, expect, it, vi } from "vitest";
import { RoomPeerHub, type RoomFrame } from "../rooms/peer-hub.js";
import { linkedRoomPeerKey } from "../relay/device-link-client.js";
import { AgentRunsService, type RemoteRun, type RemoteStart } from "./agent-runs.js";
import { LinkedAgentRuns } from "./linked-agent-runs.js";

const agents = [{ id: "pilot", name: "Pilot" }, { id: "iris", name: "Iris" }, { id: "secret", name: "Hidden Planner" }];
vi.mock("../config/index.js", async (original) => ({
  ...await original<typeof import("../config/index.js")>(),
  loadConfig: () => ({ agents }),
  getAgent: (id: string) => agents.find((agent) => agent.id === id),
}));
vi.mock("../durable-mode/resolve.js", () => ({
  durableModeFor: async (_user: unknown, agent: { id: string }) => agent.id !== "secret",
}));

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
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
  expect(await links.list()).toEqual([]);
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

const ridge = { name: "ridge", url: "http://127.0.0.1:1", token: "key" };

/** The service of one gateway. `peer` is the other end of its device link, which answers with `answer`. */
async function linkedService(options: {
  key?: string; userId?: string; answer?: (frame: RoomFrame) => unknown; linked?: boolean;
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
  const links = new LinkedAgentRuns(hub, service, () => [ridge], () => [{ name: "ridge", connected: true }]);
  const results = new Map<string, unknown>();
  const connection = linked ? hub.connect({ key, name: "ridge", userId, agentRuns: true }, (text) => {
    const { requestId, payload } = JSON.parse(text) as DeviceRoom;
    if (payload.kind === "result") results.set(requestId!, payload.value);
    if (payload.kind === "frame") void Promise.resolve(answer(payload.frame)).then((value) => {
      if (value !== undefined) connection!.receive({ type: "room", requestId, payload: { kind: "result", value } });
    });
    return true;
  }) : undefined;
  cleanups.push(() => fs.rm(home, { recursive: true, force: true }), () => service.close(), () => links.close());
  const send = (frame: RoomFrame) => {
    const requestId = randomUUID();
    connection!.receive({ type: "room", requestId, payload: { kind: "frame", frame } });
    return requestId;
  };
  const request = async (frame: RoomFrame) => {
    const requestId = send(frame);
    await vi.waitFor(() => expect(results.has(requestId)).toBe(true), { timeout: 10_000 });
    return results.get(requestId) as { runs?: RemoteRun[] };
  };
  const ask = (args: Record<string, unknown>) => service.execute({
    callerAgentId: "pilot", owner: "local", userName: "Alice", toolCallId: "call", args,
    caller: { kind: "chat", sessionRef: "main", turnKey: "turn", requestText: "Count." },
  });
  return { service, links, callers, send, request, ask };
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
  expect((await links.list()).map((agent) => agent.id)).toEqual(["pom@loc@ridge", "iris@ridge"]);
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
