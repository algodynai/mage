import { randomUUID } from "node:crypto";
import type { AgentRun, FeedWindow } from "@mage/shared";
import { afterEach, expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { deviceKey, json, latch, linkedGateways, roomDevice } from "../test-utils/linked-rooms.js";

type Linked = Awaited<ReturnType<typeof linkedGateways>>;
let linked: Linked | undefined;

afterEach(async () => {
  await linked?.desktop.close();
  linked?.transport?.close();
  await linked?.hub.close();
  linked = undefined;
});

async function start(options: Parameters<typeof linkedGateways>[0] = {}) {
  linked = await linkedGateways({ switchable: true, lends: false, ...options });
  expect((await linked.desktop.request("/api/me/durable-mode", json("PUT", { enabled: true }))).status).toBe(200);
  await vi.waitFor(async () => expect((await askable(linked!)).agents).toContainEqual(
    expect.objectContaining({ id: "iris@ridge", name: "Iris", gateway: "ridge" }),
  ), { timeout: 15_000, interval: 200 });
  return { ...linked, transport: linked.transport! };
}

async function askable({ desktop }: Linked) {
  return await (await desktop.request("/api/agents/pilot/askable-agents")).json() as
    { agents: { id: string; name: string; gateway?: string }[]; instructions: string };
}

const send = async ({ desktop }: Linked, message: string) => {
  const response = await desktop.request("/api/agents/pilot/messages", json("POST", { message, clientSendId: randomUUID() }));
  expect(response.status).toBe(202);
};

const feedText = async ({ desktop }: Linked) =>
  JSON.stringify((await (await desktop.request("/api/agents/pilot/feed")).json() as FeedWindow).items);

const history = async ({ desktop }: Linked) =>
  JSON.stringify(await (await desktop.request("/api/agents/pilot/history?view=full")).json());

const runs = async ({ desktop }: Linked) =>
  (await (await desktop.request("/api/agents/pilot/agent-runs")).json() as { items: AgentRun[] }).items;

const until = (check: () => Promise<unknown>) => vi.waitFor(check, { timeout: 20_000, interval: 150 });

const ask = (args: Record<string, unknown>) => ({ tool: "ask_agent", args: { action: "start", agent: "iris@ridge", ...args } });

it("waits for a linked agent, resumes it, and leaves the Main of that agent empty", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const block = (await askable(gateways)).instructions;
  expect(block).toContain("run on another computer, ridge");
  expect(block).toContain("- iris@ridge: Iris");

  hub.script("Twelve pear crates.");
  await desktop.script(ask({ message: "Count the pear crates." }), "Iris counted twelve.");
  await send(gateways, "Ask Iris to count.");
  await until(async () => expect(await feedText(gateways)).toContain("Iris counted twelve."));
  expect(await history(gateways)).toContain("Twelve pear crates.");
  const header = JSON.stringify(hub.requests.at(-1)?.messages);
  expect(header).toContain("[from pilot (agent) on orchard-desktop, for alice]");
  expect(header).not.toContain("Ask Iris to count.");
  const [first] = await runs(gateways);
  expect(first).toMatchObject({ agentId: "iris@ridge", name: "Iris", gateway: "ridge", status: "done", hop: 1 });

  hub.script("Still twelve.");
  await desktop.script({ tool: "ask_agent", args: { action: "resume", runId: first!.id, message: "Count again." } }, "Confirmed.");
  await send(gateways, "Ask again.");
  await until(async () => expect(await history(gateways)).toContain("Still twelve."));
  expect(JSON.stringify(hub.requests.at(-1)?.messages)).toContain("Count the pear crates.");

  const main = await (await hub.request("alice", "/api/agents/iris/feed")).json() as FeedWindow;
  expect(main.items).toEqual([]);
  const detail = await (await desktop.request(`/api/agents/pilot/agent-runs/${first!.id}`)).json();
  expect(detail).toMatchObject({ reply: "Twelve pear crates.", steps: { items: [], live: null } });

  // The pilot of the linked gateway has the same ID as the caller. The runs are not its runs.
  hub.script({ tool: "ask_agent", args: { action: "list" } },
    { tool: "ask_agent", args: { action: "stop", runId: first!.id } }, "Nothing of mine.");
  expect((await hub.send("alice", "What did you ask?", { clientSendId: randomUUID() })).status).toBe(202);
  await hub.waitForIdle("alice");
  const own = JSON.stringify(await (await hub.request("alice", "/api/agents/pilot/history?view=full")).json());
  expect(own).toContain("Run not found.");
  expect(own).not.toContain(first!.id + '\\",\\"agent');
  expect((await (await hub.request("alice", "/api/agents/pilot/agent-runs")).json() as { items: AgentRun[] }).items).toEqual([]);
}, 90_000);

it("shows an offline gateway, keeps the run, and reports once after the link returns", async () => {
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  const answer = latch<string>();
  hub.script(() => answer.promise);
  await desktop.script(ask({ message: "Count the plum crates.", mode: "async" }), "I asked Iris.", "Iris found nine plum crates.");
  await send(gateways, "Hand off the plums.");
  await until(async () => expect(hub.callCount()).toBe(1));

  transport.setOnline(false);
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "working", offlineSince: expect.any(Number) }));
  answer.resolve("Nine plum crates.");
  await until(async () => expect(JSON.stringify(await (await hub.request("alice", "/api/agents/iris/agent-runs")).json())).toContain('"status":"done"'));
  await desktop.script(ask({ message: "Are you there?" }), "Iris is away.", "Iris found nine plum crates.");
  await send(gateways, "Ask while offline.");
  await until(async () => expect(await history(gateways)).toContain("ridge is offline"));
  expect(await runs(gateways)).toHaveLength(1);

  await desktop.stop();
  await hub.restart();
  transport.setTarget(new URL((await hub.request("alice", "/health")).url));
  await desktop.start();
  transport.setOnline(true);
  await desktop.script("Iris found nine plum crates.");
  await until(async () => expect(await feedText(gateways)).toContain("Iris found nine plum crates."));
  expect((await runs(gateways))[0]).toMatchObject({ status: "done" });
  expect((await runs(gateways))[0]).not.toHaveProperty("offlineSince");
  const items = (await (await desktop.request("/api/agents/pilot/feed")).json() as FeedWindow).items;
  expect(items.filter((item) => JSON.stringify(item).includes("Nine plum crates."))).toHaveLength(1);
}, 90_000);

it("fails a run after the offline limit, stores the late reply, and does not wake again", async () => {
  vi.stubEnv("MAGE_LINKED_RUN_OFFLINE_MS", "1500");
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  const answer = latch<string>();
  hub.script(() => answer.promise);
  await desktop.script(ask({ message: "Count the figs.", mode: "async" }), "I asked Iris.", "Iris is not reachable.");
  await send(gateways, "Hand off the figs.");
  await until(async () => expect(hub.callCount()).toBe(1));
  transport.setOnline(false);
  await until(async () => expect(await feedText(gateways)).toContain("Iris is not reachable."));
  expect((await runs(gateways))[0]).toMatchObject({ status: "failed", error: "ridge is offline" });
  const calls = await desktop.callCount();

  answer.resolve("Three figs.");
  transport.setOnline(true);
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "done" }));
  expect(await desktop.callCount()).toBe(calls);
}, 90_000);

it("delivers a stop that was made while the gateway was offline", async () => {
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  const aborted = latch();
  hub.script((_model: string, signal?: AbortSignal) => new Promise<string>((_resolve, reject) => {
    signal?.addEventListener("abort", () => { aborted.resolve(); reject(new Error("aborted")); });
  }));
  await desktop.script(ask({ message: "Count the quinces.", mode: "async" }), "I asked Iris.");
  await send(gateways, "Hand off the quinces.");
  await until(async () => expect(hub.callCount()).toBe(1));
  const [run] = await runs(gateways);
  transport.setOnline(false);
  await until(async () => expect((await runs(gateways))[0]).toHaveProperty("offlineSince"));
  await desktop.script({ tool: "ask_agent", args: { action: "stop", runId: run!.id } }, "Stopped.");
  await send(gateways, "Stop it.");
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "stopped" }));
  transport.setOnline(true);
  await aborted.promise;
}, 90_000);

it("copies the runs that the linked agent starts, and counts hops per pair on its gateway", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  // The pilot of the linked gateway is not the pilot of this computer.
  const weigh = { tool: "ask_agent", args: { action: "start", agent: "pilot", message: "Weigh the crates." } };
  const release = latch<string>();
  hub.script(weigh, () => release.promise, weigh, "Two.", weigh, "Three.", weigh, "Iris used all hops.");
  await desktop.script(ask({ message: "Weigh them.", mode: "async" }), "I asked Iris.", "Iris is done.");
  await send(gateways, "Ask Iris to weigh.");
  const list = async () => await (await desktop.request("/api/agents/pilot/agent-runs?conversation=main")).json() as
    { items: AgentRun[]; working: { agentId: string }[] };
  await until(async () => {
    const { items, working } = await list();
    expect(working.map((agent) => agent.agentId)).toContain("pilot@ridge");
    expect(items[0]!.waitingFor).toEqual([expect.objectContaining({ agentId: "pilot@ridge" })]);
  });
  release.resolve("One.");
  await until(async () => expect(await feedText(gateways)).toContain("Iris is done."));
  expect(JSON.stringify(hub.requests.at(-1)?.messages)).toContain("used all 3 hops");
}, 90_000);

it("does not list an agent that the linked account can't use, and answers as for an unknown ID", async () => {
  linked = await linkedGateways({ switchable: true, lends: false, user: "bob" });
  const { hub, desktop } = linked;
  expect((await desktop.request("/api/me/durable-mode", json("PUT", { enabled: true }))).status).toBe(200);
  await until(async () => expect((await askable(linked!)).agents).toContainEqual(expect.objectContaining({ id: "iris@ridge" })));
  expect((await hub.request("alice", "/api/admin/forks/iris/visibility", json("PATCH", { public: false }))).status).toBe(200);
  expect((await askable(linked)).agents.map((agent) => agent.id)).not.toContain("iris@ridge");
  await desktop.script(ask({ message: "Hello." }), "No such agent.");
  await send(linked, "Ask Iris.");
  await until(async () => expect(await feedText(linked!)).toContain("No such agent."));
  expect(await history(linked)).toContain('No agent \\\\\\"iris@ridge');
  expect(await runs(linked)).toEqual([]);
}, 90_000);

it("stops the linked agent when the turn that waits for it stops", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const aborted = latch();
  hub.script((_model: string, signal?: AbortSignal) => new Promise<string>((_resolve, reject) => {
    signal?.addEventListener("abort", () => { aborted.resolve(); reject(new Error("aborted")); });
  }));
  await desktop.script(ask({ message: "Count the dates." }));
  await send(gateways, "Ask and wait.");
  await until(async () => expect(hub.callCount()).toBe(1));
  expect((await desktop.request("/api/agents/pilot/messages", json("POST", { message: "/stop", clientSendId: randomUUID() }))).status).toBeLessThan(300);
  await aborted.promise;
  await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "stopped" }));
}, 90_000);

it("keeps the link of an older gateway that announces no support, and lists none of its agents", async () => {
  const hub = await startDurableTestGateway({ multiUser: true, extraConfig: { rooms: { lendAgents: true } } });
  try {
    const { origin, key } = await deviceKey(hub, "alice");
    const device = await roomDevice(origin, "quince", key);
    try {
      await until(async () => expect(JSON.stringify(await (await hub.request("alice", "/api/rooms/borrowable-agents")).json()))
        .toContain("quince"));
      const askable = await (await hub.request("alice", "/api/agents/pilot/askable-agents")).json() as { agents: { id: string }[] };
      expect(JSON.stringify(askable.agents)).not.toContain("quince");
    } finally {
      device.close();
    }
  } finally {
    await hub.close();
  }
}, 90_000);
