import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { AgentConversationDetail, AgentRun, AgentRunDetail } from "@mage/shared";
import { afterEach, expect, it, vi } from "vitest";
import { deviceKey, json, latch, linkedGateways, roomDevice } from "../test-utils/linked-rooms.js";

type Linked = Awaited<ReturnType<typeof linkedGateways>>;
let linked: Linked | undefined;

afterEach(async () => {
  await linked?.desktop.close();
  linked?.transport?.close();
  await linked?.hub.close();
  linked = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const until = (check: () => Promise<unknown> | unknown) => vi.waitFor(check, { timeout: 20_000, interval: 150 });

async function start(user: "alice" | "bob" = "alice") {
  linked = await linkedGateways({ switchable: true, lends: false, hubAgents: ["scout"], user });
  expect((await linked.desktop.request("/api/me/durable-mode", json("PUT", { enabled: true }))).status).toBe(200);
  await until(async () => expect(JSON.stringify(await (await linked!.desktop.request("/api/agents/pilot/askable-agents")).json())).toContain("iris@ridge"));
  return { ...linked, transport: linked.transport! };
}

const send = async ({ desktop }: Linked, message: string) => expect((await desktop.request("/api/agents/pilot/messages",
  json("POST", { message, clientSendId: randomUUID() }))).status).toBeLessThan(300);
const runs = async ({ desktop }: Linked) =>
  (await (await desktop.request("/api/agents/pilot/agent-runs")).json() as { items: AgentRun[] }).items;
const detail = async ({ desktop }: Linked, run: AgentRun) =>
  await (await desktop.request(`/api/agent-conversations/${run.conversationId}/runs/${run.id}`)).json() as AgentRunDetail;
const calls = (body: AgentRunDetail) => [...body.steps.items, ...(body.steps.live ? [body.steps.live] : [])].flatMap((item) => item.toolCalls);

const askPom = { tool: "ask_agent", args: { action: "start", agent: "iris@ridge", message: "Count.", mode: "async" } };
const askBelow = { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Weigh." } };

it("shows the steps of a linked run and of the run below it, live, offline and ended", async () => {
  vi.stubEnv("MAGE_LINKED_OFFLINE_MIN_MS", "1");
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  const answer = latch<string>();
  hub.script(askBelow, { tool: "bash", args: { command: "echo crate" } }, () => answer.promise, "Twelve crates.");
  await desktop.script(askPom, "I asked Iris.", "Iris is done.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect(await runs(gateways)).toHaveLength(1));
  const [pom] = await runs(gateways);
  let below: AgentRun | undefined;
  await until(async () => {
    const body = await detail(gateways, pom!);
    below = body.children?.[0];
    expect(below).toMatchObject({ agentId: "scout@ridge", gateway: "ridge" });
    expect(calls(body).map((call) => call.id)).toContain(below!.toolCallId);
    expect(body).not.toHaveProperty("stepsMissing");
  });
  await until(async () => expect(calls(await detail(gateways, below!)).map((call) => call.name)).toEqual(["bash"]));
  // Alice is a superadmin on ridge, so she has the Full view there.
  expect(await detail(gateways, pom!)).not.toHaveProperty("fullView");

  transport.setOnline(false);
  await until(async () => expect((await runs(gateways))[0]).toHaveProperty("offlineSince"));
  const offline = await detail(gateways, pom!);
  expect(calls(offline)).toHaveLength(1);
  expect(offline.offline).toEqual([{ startedAt: offline.offlineSince }]);
  // The Timeline shows the offline time on the lane of the run, still open.
  const bars = async (run: AgentRun) => (await (await desktop.request(`/api/agent-conversations/${run.conversationId}?view=timeline`))
    .json() as AgentConversationDetail).timeline!.bars[run.id]!;
  await until(async () => expect((await bars(pom!)).at(-1)).toEqual({ kind: "offline", startedAt: offline.offlineSince }));

  await desktop.stop();
  await desktop.start();
  await desktop.script("Iris is done.");
  expect((await detail(gateways, pom!)).offlineSince).toBe(offline.offlineSince);
  expect(calls(await detail(gateways, pom!))).toHaveLength(1);

  transport.setOnline(true);
  answer.resolve("Nine kilos.");
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "done" }));
  await until(async () => expect((await detail(gateways, pom!)).steps.live).toBeNull());
  const ended = await detail(gateways, pom!);
  expect(calls(ended)).toHaveLength(1);
  expect(ended.offline).toEqual([{ startedAt: offline.offlineSince, endedAt: expect.any(Number) }]);
  // It ends with the run, when the run ended before the reconnection.
  expect((await bars(pom!)).filter((bar) => bar.kind === "offline"))
    .toEqual([{ kind: "offline", startedAt: offline.offlineSince, endedAt: Math.min(ended.offline![0]!.endedAt!, ended.endedAt!) }]);

  // Kept steps stay when the link is removed.
  await desktop.stop();
  gateways.links.remove("ridge");
  await desktop.start();
  expect(calls(await detail(gateways, pom!))).toHaveLength(1);
}, 90_000);

it("keeps steps of a run that nobody opened", async () => {
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  hub.script(askBelow, "Nine kilos.", "Twelve crates.");
  await desktop.script(askPom, "I asked Iris.", "Iris is done.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "done" }));
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  transport.setOnline(false);
  const [pom] = await runs(gateways);
  expect(calls(await detail(gateways, pom!))).toHaveLength(1);
}, 90_000);

it("gives a member no Full view, and deletes the kept steps when the account loses access", async () => {
  const gateways = await start("bob");
  const { hub, desktop } = gateways;
  hub.script(askBelow, "Nine kilos.", "Twelve crates.");
  await desktop.script(askPom, "I asked Iris.", "Iris is done.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "done" }));
  const [pom] = await runs(gateways);
  expect(await detail(gateways, pom!)).toMatchObject({ fullView: false });
  expect(calls(await detail(gateways, pom!))).toHaveLength(1);

  // Another account cannot read the steps of this run.
  const { origin, key } = await deviceKey(hub, "alice");
  const other = await roomDevice(origin, "scout", key);
  try {
    expect(await other.request({ op: "ask_steps", runId: pom!.id })).toMatchObject({ value: { refused: true } });
    expect(await other.request({ op: "ask_steps", runId: randomUUID() })).toMatchObject({ value: { refused: true } });
  } finally {
    other.close();
  }

  expect((await hub.request("bob", "/api/me/durable-mode", json("PUT", { enabled: false }))).status).toBe(200);
  const lost = await detail(gateways, pom!);
  expect(lost).toMatchObject({ stepsMissing: true, reply: "Twelve crates.", steps: { items: [] } });
}, 90_000);

it("keeps the last steps through a late, failed or large answer, and does not delay a stop", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const aborted = latch();
  hub.script(askBelow, "Nine kilos.", (_model: string, signal?: AbortSignal) => new Promise<string>((_resolve, reject) => {
    signal?.addEventListener("abort", () => { aborted.resolve(); reject(new Error("aborted")); });
  }));
  await desktop.script(askPom, "I asked Iris.", "Stopped.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect(await runs(gateways)).toHaveLength(1));
  const [pom] = await runs(gateways);
  await until(async () => expect(calls(await detail(gateways, pom!))).toHaveLength(1));

  // The gateway modules load again for each gateway, so the spy needs the loaded class.
  const { AgentRunsService } = await import("../durable/agent-runs.js");
  const read = vi.spyOn(AgentRunsService.prototype, "stepsForViewer").mockRejectedValue(new Error("broken"));
  expect(calls(await detail(gateways, pom!))).toHaveLength(1);
  const huge = { steps: { live: null, items: [{ reasoning: [], toolCalls: [{ id: "big", name: "read", result: { text: "x".repeat(10 * 1024 * 1024) } }] }] } };
  read.mockResolvedValue(huge as never);
  const fitted = await detail(gateways, pom!);
  expect(calls(fitted)).toEqual([{ id: "big", name: "read" }]);

  const reading = latch();
  read.mockImplementation(() => { reading.resolve(); return new Promise(() => {}); });
  const order: string[] = [];
  const before = Date.now();
  const slow = detail(gateways, pom!).then((body) => { order.push("detail"); return body; });
  await reading.promise;
  await runs(gateways);
  order.push("list");
  expect(calls(await slow)).toEqual([{ id: "big", name: "read" }]);
  expect(Date.now() - before).toBeGreaterThanOrEqual(1_900);
  expect(Date.now() - before).toBeLessThan(3_500);
  expect(order).toEqual(["list", "detail"]);
  expect((await desktop.request(`/api/agent-conversations/${pom!.conversationId}/runs/${pom!.id}/stop`, { method: "POST" })).status).toBe(200);
  await aborted.promise;
}, 90_000);

it("lists a file that Pom gave the agent below, and opens it on the laptop", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  await fs.writeFile(path.join(hub.home, "agents", "iris", "list.md"), "rooms");
  hub.script({ tool: "ask_agent", args: { ...askBelow.args, files: ["list.md"] } }, "Nine kilos.", "Twelve crates.");
  await desktop.script(askPom, "I asked Iris.", "Iris is done.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "done" }));
  const [pom] = await runs(gateways);
  const below = (await detail(gateways, pom!)).children![0]!;
  const body = await detail(gateways, below);
  expect(body.files).toMatchObject([{ name: "list.md", size: 5 }]);
  expect(await (await desktop.request(`/api/media/download/${body.files![0]!.fileId}`)).text()).toBe("rooms");
}, 90_000);

it("stores the tool call of the asking agent with the run", async () => {
  linked = await linkedGateways({ switchable: true, lends: false });
  const { hub } = linked;
  const { origin, key } = await deviceKey(hub, "bob");
  const sender = await roomDevice(origin, "scout", key);
  hub.script("Done.");
  try {
    await sender.request({ op: "ask_start", runId: randomUUID(), conversationId: randomUUID(), agent: "iris", message: "Hi.",
      callerId: "scout", callerName: "scout", hop: 1, hopLimit: 3, toolCallId: "call-7" }).catch(() => {});
    await until(async () => expect((await (await hub.request("bob", "/api/agents/iris/agent-runs")).json() as { items: AgentRun[] }).items)
      .toMatchObject([{ toolCallId: "call-7" }]));
  } finally {
    sender.close();
  }
}, 90_000);

it("never gets the steps of a run on the laptop that opened the link", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  await until(async () => expect(JSON.stringify(await (await hub.request("alice", "/api/agents/iris/askable-agents")).json()))
    .toContain("scout@orchard-desktop"));
  const socket = await desktop.socket();
  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString()) as { type: string; approvalId: string };
    if (message.type === "device_approval_request") {
      socket.send(JSON.stringify({ type: "device_approval_answer", approvalId: message.approvalId, approve: true }));
    }
  });
  socket.send(JSON.stringify({ type: "subscribe", agentId: "pilot", sessionId: "durable-main", sessionKey: "main" }));
  hub.script({ tool: "ask_agent", args: { action: "start", agent: "scout@orchard-desktop", message: "Count." } }, "Pom is done.");
  // Iris waits for Pom, so the next request to the laptop model is from Lode.
  await desktop.script({ tool: "ask_agent", args: { action: "start", agent: "iris@ridge", message: "Count." } }, "Nine loaves.", "Iris is done.");
  await send(gateways, "Ask Pom.");
  const hubRuns = async () => (await (await hub.request("alice", "/api/agents/iris/agent-runs")).json() as { items: AgentRun[] }).items;
  let lode: AgentRun | undefined;
  await until(async () => {
    lode = (await hubRuns()).find((run) => run.agentId === "scout@orchard-desktop");
    expect(lode).toMatchObject({ status: "done" });
  });
  expect(await (await hub.request("alice", `/api/agent-conversations/${lode!.conversationId}/runs/${lode!.id}`)).json())
    .toMatchObject({ stepsMissing: true, reply: "Nine loaves.", steps: { items: [], live: null } });
  // The call in the steps of Pom names the run of Lode, so the laptop can open it.
  const [pom] = await runs(gateways);
  await until(async () => {
    const body = await detail(gateways, pom!);
    expect(body.children).toHaveLength(1);
    expect(calls(body).map((call) => call.id)).toContain(body.children![0]!.toolCallId);
  });
  socket.terminate();
}, 90_000);

it("adds the steps of the drop once, after a restart of each gateway", async () => {
  vi.stubEnv("MAGE_LINKED_OFFLINE_MIN_MS", "1");
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  const dropped = latch();
  const echo = (word: string) => ({ tool: "bash", args: { command: `echo ${word}` } });
  const commands = async () => calls(await detail(gateways, pom!)).map((call) => (call.arguments as { command: string }).command);
  // The last request aborts when the gateway stops, and the run resumes after the restart.
  hub.script(echo("one"), async () => { await dropped.promise; return echo("two"); },
    (_model: string, signal?: AbortSignal) => new Promise<string>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
    }));
  await desktop.script(askPom, "I asked Iris.", "Iris is done.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect(await runs(gateways)).toHaveLength(1));
  const [pom] = await runs(gateways);
  await until(async () => expect(await commands()).toEqual(["echo one"]));

  transport.setOnline(false);
  await until(async () => expect((await runs(gateways))[0]).toHaveProperty("offlineSince"));
  const { offlineSince } = await detail(gateways, pom!);
  // Iris makes a second call while the laptop cannot see it.
  dropped.resolve();
  await until(() => expect(hub.callCount()).toBe(3));
  expect(await commands()).toEqual(["echo one"]);
  await hub.restart();
  hub.script("Twelve crates.", "Twelve crates.", "Twelve crates.");
  transport.setTarget(new URL((await hub.request("alice", "/health")).url));
  expect((await detail(gateways, pom!)).offlineSince).toBe(offlineSince);
  transport.setOnline(true);
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "done" }));
  await until(async () => expect(await commands()).toEqual(["echo one", "echo two"]));
  expect((await detail(gateways, pom!)).offline).toEqual([{ startedAt: offlineSince, endedAt: expect.any(Number) }]);

  // Offline, so only the steps that the laptop kept can answer.
  transport.setOnline(false);
  await desktop.stop();
  await desktop.start();
  expect(await commands()).toEqual(["echo one", "echo two"]);
}, 90_000);

it("serves steps to the account of the link only for runs that the link asked for", async () => {
  const gateways = await start("bob");
  const { hub, desktop } = gateways;
  hub.script(askBelow, "Nine kilos.", "Twelve crates.");
  await desktop.script(askPom, "I asked Iris.", "Iris is done.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "done" }));
  const [pom] = await runs(gateways);
  // A run that the same account starts in the web page of ridge.
  const hubRuns = async () => (await (await hub.request("bob", "/api/agents/iris/agent-runs")).json() as { items: AgentRun[] }).items;
  hub.script(askBelow, "Two sacks.", "Done.");
  expect((await hub.request("bob", "/api/agents/iris/messages", json("POST", { message: "Weigh.", clientSendId: randomUUID() }))).status).toBeLessThan(300);
  await until(async () => expect((await hubRuns()).filter((run) => run.id !== pom!.id && run.callerAgentId === "iris"
    && run.status === "done").length).toBeGreaterThanOrEqual(2));
  const web = (await hubRuns()).find((run) => run.task === "Weigh." && run.conversationId !== pom!.conversationId)!;

  // A gateway holds one link for each account, so a second device takes the place of the laptop.
  await desktop.stop();
  const { origin, key } = await deviceKey(hub, "bob");
  const second = await roomDevice(origin, "scout", key);
  try {
    expect(await second.request({ op: "ask_steps", runId: pom!.id })).toMatchObject({ value: { steps: expect.any(Object) } });
    expect(await second.request({ op: "ask_steps", runId: web.id })).toMatchObject({ value: { refused: true } });
  } finally {
    second.close();
  }
}, 90_000);

it.each(["the linked run", "the run below the linked run"])("stops %s while offline and keeps its steps", async (which) => {
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  const aborted = latch();
  const hang = (_model: string, signal?: AbortSignal) => new Promise<string>((_resolve, reject) => {
    signal?.addEventListener("abort", () => { aborted.resolve(); reject(new Error("aborted")); });
  });
  hub.script(askBelow, hang, "Twelve crates.");
  await desktop.script(askPom, "I asked Iris.", "Stopped.", "Stopped.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect(await runs(gateways)).toHaveLength(1));
  const [pom] = await runs(gateways);
  let below: AgentRun | undefined;
  await until(async () => {
    const body = await detail(gateways, pom!);
    expect(calls(body)).toHaveLength(1);
    below = body.children?.[0];
    expect(below).toBeDefined();
  });
  await until(() => expect(hub.callCount()).toBe(2));
  const target = which === "the linked run" ? pom! : below!;

  transport.setOnline(false);
  await until(async () => expect((await runs(gateways))[0]).toHaveProperty("offlineSince"));
  expect((await desktop.request(`/api/agent-conversations/${target.conversationId}/runs/${target.id}/stop`, { method: "POST" })).status).toBe(200);
  expect(await detail(gateways, target)).toMatchObject({ status: "stopped" });
  expect(calls(await detail(gateways, pom!))).toHaveLength(1);
  transport.setOnline(true);
  await aborted.promise;
  await until(async () => expect((await detail(gateways, target)).status).toBe("stopped"));
  expect(calls(await detail(gateways, pom!))).toHaveLength(1);
}, 90_000);

it("names no hidden run below the linked run in its steps", async () => {
  const gateways = await start("bob");
  const { hub, desktop } = gateways;
  hub.script(askBelow, "Nine kilos.", "Twelve crates.");
  await desktop.script(askPom, "I asked Iris.", "Iris is done.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "done" }));
  const [pom] = await runs(gateways);
  expect(calls(await detail(gateways, pom!))).toHaveLength(1);
  expect((await hub.request("alice", "/api/admin/forks/scout/visibility", json("PATCH", { public: false }))).status).toBe(200);
  const body = await detail(gateways, pom!);
  expect(body).not.toHaveProperty("stepsMissing");
  expect(calls(body)).toEqual([]);
}, 90_000);

it("says that the steps are not available when the linked gateway never answers a steps read", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  // An older gateway answers this request with an error. All other requests work.
  const { AgentRunsService } = await import("../durable/agent-runs.js");
  const read = vi.spyOn(AgentRunsService.prototype, "stepsForViewer").mockRejectedValue(new Error("unknown request"));
  hub.script(askBelow, "Nine kilos.", "Twelve crates.");
  await desktop.script(askPom, "I asked Iris.", "Iris is done.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "done" }));
  const [pom] = await runs(gateways);
  expect(await detail(gateways, pom!)).toMatchObject({
    status: "done", stepsMissing: true, reply: "Twelve crates.", steps: { items: [], live: null },
  });
  expect(read).toHaveBeenCalled();
}, 90_000);
