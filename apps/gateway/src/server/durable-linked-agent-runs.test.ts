import { randomUUID } from "node:crypto";
import type { AgentRun, AgentRunDetail, Extension, FeedWindow } from "@mage/shared";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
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
    { agents: { id: string; name: string; gateway?: string; working?: true }[]; instructions: string };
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

/** The runs of the pilot of the linked gateway, as the linked account sees them there. */
const hubRuns = async ({ hub }: Linked, agent = "iris") =>
  (await (await hub.request("alice", `/api/agents/${agent}/agent-runs`)).json() as { items: AgentRun[] }).items;

/** The linked agent asks the pilot of its own gateway, which is not the pilot of this computer. */
const weigh = { tool: "ask_agent", args: { action: "start", agent: "pilot", message: "Weigh the crates." } };

const hang = (started: () => void, aborted: () => void) => (_model: string, signal?: AbortSignal) =>
  new Promise<string>((_resolve, reject) => {
    started();
    signal?.addEventListener("abort", () => { aborted(); reject(new Error("aborted")); });
  });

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
  expect(detail).toMatchObject({ reply: "Twelve pear crates.", steps: { live: null } });
  expect(detail).not.toHaveProperty("stepsMissing");

  // The pilot of the linked gateway has the same ID as the caller. The runs are not its runs.
  hub.script({ tool: "ask_agent", args: { action: "list" } },
    { tool: "ask_agent", args: { action: "stop", runId: first!.id } },
    { tool: "ask_agent", args: { action: "resume", runId: first!.id, message: "Count for me." } }, "Nothing of mine.");
  expect((await hub.send("alice", "What did you ask?", { clientSendId: randomUUID() })).status).toBe(202);
  await hub.waitForIdle("alice");
  const own = JSON.stringify(await (await hub.request("alice", "/api/agents/pilot/history?view=full")).json());
  // The stop and the resume.
  expect(own.match(/Run not found\./g)).toHaveLength(2);
  expect(await runs(gateways)).toHaveLength(2);
  expect(own).not.toContain(first!.id + '\\",\\"agent');
  expect((await (await hub.request("alice", "/api/agents/pilot/agent-runs")).json() as { items: AgentRun[] }).items).toEqual([]);
}, 90_000);

it("marks a local and a linked agent with the same base ID as working apart", async () => {
  const gateways = await start({ hubAgents: ["scout"] });
  const { hub, desktop } = gateways;
  const working = async () => Object.fromEntries((await askable(gateways)).agents
    .filter((agent) => agent.id.startsWith("scout")).map((agent) => [agent.id, agent.working ?? false]));
  const answer = latch<string>();
  hub.script(() => answer.promise);
  await desktop.script(ask({ agent: "scout@ridge", message: "Count the figs." }), "Linked count done.");
  await send(gateways, "Ask the linked scout.");
  await until(async () => expect(await working()).toEqual({ scout: false, "scout@ridge": true }));
  answer.resolve("Nine figs.");
  await until(async () => expect(await working()).toEqual({ scout: false, "scout@ridge": false }));
  await until(async () => expect(await feedText(gateways)).toContain("Linked count done."));

  const release = await desktop.pauseAfter(ask({ agent: "scout", message: "Count the dates." }));
  await send(gateways, "Ask the local scout.");
  await until(async () => expect(await working()).toEqual({ scout: true, "scout@ridge": false }));
  await release();
  await until(async () => expect(await working()).toEqual({ scout: false, "scout@ridge": false }));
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

it("counts hops once per pair across several requests, and nests each run below its request", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  hub.script(weigh, "One.", weigh, "Two.", "First.", weigh, "Three.", weigh, "Second.", "Third.");
  await desktop.script(ask({ message: "First." }), ask({ message: "Second." }), ask({ message: "Third." }),
    ask({ message: "Fourth." }), "All asked.");
  await send(gateways, "Ask Iris four times.");
  await until(async () => expect(await feedText(gateways)).toContain("All asked."));

  // Iris and the pilot of this computer: three runs, and the fourth request is refused.
  const direct = await runs(gateways);
  expect(direct.map((run) => run.hop).sort()).toEqual([1, 2, 3]);
  expect(await history(gateways)).toContain("used all 3 hops");
  // Iris and the pilot of her gateway: three runs in two requests, and the fourth is refused there.
  expect(JSON.stringify(hub.requests.map((request) => request.messages))).toContain("used all 3 hops");
  const nested = (await hubRuns(gateways)).filter((run) => run.agentId === "pilot");
  // Its gateway keeps the run IDs of this computer, so each nested run names the request that it serves.
  const parents = [];
  for (const { id } of nested) {
    const detail = await (await hub.request("alice", `/api/agents/pilot/agent-runs/${id}`)).json() as AgentRun;
    parents.push([detail.hop, detail.parentRunId]);
  }
  const byMessage = (task: string) => direct.find((run) => run.task === task)!.id;
  expect(parents.sort()).toEqual([[1, byMessage("First.")], [2, byMessage("First.")], [3, byMessage("Second.")]]);
}, 90_000);

it.each(["the Stop button of the waiting turn", "a stop made while offline"])(
  "stops the linked agent and the agent below it with %s", async (how) => {
    const offline = how.includes("offline");
    const gateways = await start();
    const { hub, desktop, transport } = gateways;
    const started = latch();
    const aborted = latch();
    hub.script(weigh, hang(started.resolve, aborted.resolve));
    await desktop.script(ask({ message: "Weigh them.", ...(offline && { mode: "async" }) }), "I asked Iris.");
    await send(gateways, "Ask Iris to weigh.");
    await started.promise;
    const [run] = await runs(gateways);
    if (offline) {
      transport.setOnline(false);
      await until(async () => expect((await runs(gateways))[0]).toHaveProperty("offlineSince"));
      await desktop.script({ tool: "ask_agent", args: { action: "stop", runId: run!.id } }, "Stopped.");
      await send(gateways, "Stop it.");
      await until(async () => expect((await runs(gateways))[0]).toMatchObject({ status: "stopped" }));
      transport.setOnline(true);
    } else {
      expect((await desktop.request("/api/agents/pilot/messages", json("POST", { message: "/stop", clientSendId: randomUUID() }))).status).toBeLessThan(300);
    }
    await aborted.promise;
    await until(async () => expect((await hubRuns(gateways)).map((item) => [item.agentId, item.status]).sort())
      .toEqual([["iris", "stopped"], ["pilot", "stopped"]]));
    expect(hub.callCount()).toBe(2);
  }, 90_000);

it("uses no hop for a private agent that it refuses", async () => {
  const gateways = await start({ user: "bob" });
  const { hub, desktop } = gateways;
  const visible = (value: boolean, reply: string) => async () => {
    expect((await hub.request("alice", "/api/admin/forks/iris/visibility", json("PATCH", { public: value }))).status).toBe(200);
    return reply;
  };
  hub.script(visible(false, "One."), visible(true, "Open again."), "Two.");
  await desktop.script(ask({ message: "First." }), ask({ message: "Refused." }),
    ask({ agent: "pilot@ridge", message: "Open Iris." }), ask({ message: "Second." }), "Asked.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect(await feedText(gateways)).toContain("Asked."));
  expect(await history(gateways)).toContain('No agent \\\\\\"iris@ridge');
  const iris = (await runs(gateways)).filter((run) => run.agentId === "iris@ridge");
  expect(iris.map((run) => [run.task, run.hop]).sort()).toEqual([["First.", 1], ["Second.", 2]]);
}, 90_000);

it("keeps local and linked agents with the same ID apart, also for a caller with that ID", async () => {
  const gateways = await start({ hubAgents: ["scout"] });
  const { hub, desktop } = gateways;
  hub.script("Linked scout.", "Linked pilot.");
  await desktop.script(ask({ agent: "scout", message: "Local." }), "Local scout.",
    ask({ agent: "scout@ridge", message: "Linked." }), ask({ agent: "pilot@ridge", message: "Namesake." }), "All three.");
  await send(gateways, "Ask them.");
  await until(async () => expect(await feedText(gateways)).toContain("All three."));
  expect((await runs(gateways)).map((run) => [run.agentId, run.status, run.gateway]).sort()).toEqual([
    ["pilot@ridge", "done", "ridge"], ["scout", "done", undefined], ["scout@ridge", "done", "ridge"],
  ]);
  const text = await history(gateways);
  for (const reply of ["Local scout.", "Linked scout.", "Linked pilot."]) expect(text).toContain(reply);
}, 90_000);

it("runs the linked agent with the credentials of the linked account", async () => {
  const used: (string | undefined)[] = [];
  const orchard: Extension = {
    id: "orchard", displayName: "Orchard fixture", description: "", dependencies: [], routePrefixes: [],
    requiredSecrets: ["apiToken"], configSchema: z.object({ apiToken: z.string().optional() }),
    validateConfig: () => ({ valid: true, errors: [] }), registerRoutes() {},
    async start() {}, async stop() {}, capabilities: () => [],
    getAgentTools(_agent, hook) {
      const token = (hook?.config.extensions?.orchard as { apiToken?: string } | undefined)?.apiToken;
      return [{
        name: "orchard_inventory", description: "Read the inventory.", parameters: { type: "object" },
        async execute() { used.push(token); return "Inventory checked."; },
      }];
    },
  };
  // Bob is not the first account, which is the admin of the linked gateway.
  const gateways = await start({ user: "bob", hubExtensions: [orchard], irisYaml: "extensions: { orchard: { enabled: true, apiToken: fixture-team } }" });
  const { hub, desktop } = gateways;
  for (const user of ["alice", "bob"] as const) await hub.seedPersonalToken(user, "orchard", "fixture-personal-" + user);
  hub.script({ tool: "orchard_inventory" }, "Counted.");
  await desktop.script(ask({ message: "Check the inventory." }), "Done.");
  await send(gateways, "Ask Iris.");
  await until(async () => expect(await feedText(gateways)).toContain("Done."));
  expect(used).toEqual(["fixture-personal-bob"]);
}, 90_000);

// Linked seam, listed under Testing Decisions of ALG-1139.
it("uses the hop limit of the home gateway on both gateways, and applies a change to a live linked run", async () => {
  const gateways = await start({ hubConfig: { agentConversations: { hopLimit: 9 } }, desktopConfig: { agentConversations: { hopLimit: 2 } } });
  const { hub, desktop } = gateways;
  const changed = latch<string>();
  // Iris asks the pilot of her gateway. Her third call passes only after the change at home, and her fourth fails.
  hub.script(weigh, "One.", weigh, () => changed.promise, weigh, "Three.", weigh, "Iris is out.");
  await desktop.script(ask({ message: "Weigh them.", mode: "async" }), "I asked Iris.", "Iris is done.");
  await send(gateways, "Ask Iris to weigh.");
  const prompts = () => JSON.stringify(hub.requests.map((request) => request.messages));
  await until(async () => expect(hub.callCount()).toBe(4));
  expect(prompts()).toContain("the same agent 2 times");
  expect(prompts()).not.toContain("the same agent 9 times");
  expect((await desktop.request("/api/admin/agent-conversations", json("PUT", { hopLimit: 3 }))).status).toBe(200);
  await until(async () => {
    const [run] = await runs(gateways);
    const detail = await (await hub.request("alice", `/api/agents/iris/agent-runs/${run!.id}`)).json() as AgentRunDetail;
    expect(detail.hopLimit).toBe(3);
  });
  changed.resolve("");
  await until(async () => expect(await feedText(gateways)).toContain("Iris is done."));
  expect((await hubRuns(gateways)).filter((run) => run.agentId === "pilot")).toHaveLength(3);
  expect(prompts()).toContain("used all 3 hops");
}, 90_000);

// The sender of a request can hold an old limit, so the gateway that keeps the conversation counts again.
it("refuses a request of a linked agent over the limit of the gateway that keeps the conversation", async () => {
  const hub = await startDurableTestGateway({
    multiUser: true, extraConfig: { agentConversations: { hopLimit: 2 } },
    additionalAgents: [{ id: "iris", name: "Iris", model: { provider: "faux", model: "fixture" }, extraYaml: "toolDeferral: { enabled: false }\n" }],
  });
  const { origin, key } = await deviceKey(hub, "alice");
  const device = await roomDevice(origin, "helper", key, { agentRuns: true });
  try {
    await hub.script({ tool: "ask_agent", args: { action: "start", agent: "helper@orchard-desktop", message: "Hop 1.", mode: "async" } },
      "I asked.", "Back answered.");
    expect((await hub.request("alice", "/api/agents/iris/messages",
      json("POST", { message: "Ask the helper.", clientSendId: randomUUID() }))).status).toBeLessThan(300);
    const asked = await device.waitForFrame("ask_start");
    if (asked.payload.kind !== "frame") throw new Error("Missing request");
    const { runId: viaRunId, conversationId } = asked.payload.frame as { op: string; runId: string; conversationId: string };
    const askBack = () => device.request({
      op: "ask_start", runId: randomUUID(), conversationId, agent: "iris", message: "Back.", callerId: "helper", callerName: "Helper",
      hop: 2, hopLimit: 9, viaRunId,
    });
    expect(await askBack()).toEqual({ kind: "result", value: { ok: true } });
    expect(await askBack()).toEqual({ kind: "result", value: { error: "You and Iris have used all 2 hops in this conversation." } });
  } finally {
    device.close();
    await hub.close();
  }
}, 90_000);

// ALG-1158: each gateway has its own switch, and it stops asks in both directions.
it.each(["this gateway", "the other gateway"])("lists no linked agent while Agent Conversations is off on %s", async (side) => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const flip = async (enabled: boolean) => expect((await (side === "this gateway"
    ? desktop.request("/api/admin/features/agentConversations", json("PUT", { enabled }))
    : hub.request("alice", "/api/admin/features/agentConversations", json("PUT", { enabled })))).status).toBe(200);
  const ids = async (response: Promise<Response>) => (await (await response).json() as { agents: { id: string }[] }).agents.map((agent) => agent.id);
  const here = () => ids(desktop.request("/api/agents/pilot/askable-agents"));
  const there = () => ids(hub.request("alice", "/api/agents/iris/askable-agents"));

  await flip(false);
  if (side === "this gateway") {
    expect(await here()).toEqual([]);
    // The other gateway has its own switch on: its agents still have each other, and none of this gateway.
    await until(async () => expect(await there()).toEqual(["pilot"]));
  } else {
    expect(await there()).toEqual([]);
    await until(async () => expect((await here()).filter((id) => id.endsWith("@ridge"))).toEqual([]));
    expect(await here()).toContain("scout");
  }
  await desktop.script(ask({ message: "Count the pear crates." }), "I go on alone.");
  await send(gateways, "Ask Iris to count.");
  await until(async () => expect(await feedText(gateways)).toContain("I go on alone."));
  // With this gateway off, the call has no tool. With the other one off, its agent is not there.
  if (side === "this gateway") expect(await history(gateways)).toContain('"isError":true');
  else expect(await desktop.prompts()).toContain("You can ask: Iris, scout.");
  expect(await hubRuns(gateways)).toEqual([]);

  await flip(true);
  await until(async () => expect(await here()).toContain("iris@ridge"));
}, 90_000);

it("keeps the display name of a first agent on a linked gateway in the path of a run", async () => {
  const gateways = await start({ pilotName: "Orchard Pilot" });
  const { hub, desktop } = gateways;
  hub.script("Twelve pear crates.");
  await desktop.script(ask({ message: "Count the pear crates." }), "Iris counted twelve.");
  await send(gateways, "Ask Iris to count.");
  await until(async () => expect(await feedText(gateways)).toContain("Iris counted twelve."));

  const [run] = await hubRuns(gateways);
  for (const query of ["", "?tree=visible"]) {
    const detail = await (await hub.request("alice", `/api/agents/iris/agent-runs/${run!.id}${query}`)).json() as AgentRunDetail;
    expect(detail.path!.map((step) => step.name)).toEqual(["Orchard Pilot", "Iris"]);
  }
}, 90_000);

it("keeps that name when the viewer cannot use the agent that the first agent asked", async () => {
  const gateways = await start({ user: "bob", pilotName: "Orchard Pilot", hubAgents: ["scout"] });
  const { hub, desktop } = gateways;
  hub.script({ tool: "ask_agent", args: { action: "start", agent: "scout", message: "Weigh the crates." } }, "Two kilos.", "Twelve.");
  await desktop.script(ask({ message: "Count the pear crates." }), "Iris counted twelve.");
  await send(gateways, "Ask Iris to count.");
  await until(async () => expect(await feedText(gateways)).toContain("Iris counted twelve."));
  const list = async () => (await (await hub.request("bob", "/api/agents/scout/agent-runs")).json() as { items: AgentRun[] }).items;
  const [below] = await list();
  expect((await hub.request("alice", "/api/admin/forks/iris/visibility", json("PATCH", { public: false }))).status).toBe(200);

  const detail = await (await hub.request("bob", `/api/agents/scout/agent-runs/${below!.id}`)).json() as AgentRunDetail;
  expect(detail.path!.map((step) => step.name)).toEqual(["Orchard Pilot", "scout"]);
}, 90_000);
