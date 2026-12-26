import { type FeedWindow, type AgentRun, type AgentRunDetail, type AgentRuntime, type AskableAgentsResponse, type ExtensionContext } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { runtimeFixture } from "../test-utils/durable-runtime.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type Answer = string | { errorMessage: string } | { tool: string; args?: Record<string, string | boolean> } | { tool: string; args?: Record<string, string | boolean> }[];

const scout = { id: "scout", model: { provider: "faux", model: "fixture" } };
const bird = { id: "bird", model: { provider: "faux", model: "fixture" } };

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** One answer rule for all conversations: concurrent agents call the model in any order. */
function route(gateway: Gateway, rule: (last: string, all: string, signal?: AbortSignal) => Answer | Promise<Answer>) {
  gateway.script(...Array.from({ length: 40 }, () => (_model: string, signal: AbortSignal | undefined, request: { messages: { role: string }[] }) =>
    // Durable can put a system update after the input, so the rule reads the last other message.
    rule(JSON.stringify(request.messages.filter((message) => message.role !== "system").at(-1)), JSON.stringify(request.messages), signal)));
}

const handOff = (agent: string, message: string) =>
  ({ tool: "ask_agent", args: { action: "start", agent, message, mode: "async" } });

async function feed(gateway: Gateway, query = "") {
  return await (await gateway.request("local", "/api/agents/pilot/feed" + query)).json() as FeedWindow;
}

async function runs(gateway: Gateway, query = "?conversation=main") {
  return await (await gateway.request("local", "/api/agents/pilot/agent-runs" + query)).json() as
    { items: AgentRun[]; working?: { agentId: string; name: string }[] };
}

const reportItems = (window: FeedWindow) => window.items.flatMap((item) =>
  item.role === "event" && item.kind === "agent-reports" ? [item] : []);

async function until(check: () => Promise<boolean>) {
  await vi.waitFor(async () => expect(await check()).toBe(true), { timeout: 30_000, interval: 50 });
}

it("hands off two runs, keeps the chat free, and wakes the caller once with both reports", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  const release = latch();
  let wakeUps = 0;
  try {
    route(gateway, async (last) => {
      if (last.includes("Count the crates.")) { await release.promise; return "Seven crates."; }
      if (last.includes("Watch the sky.")) { await release.promise; return "Clear sky."; }
      if (last.includes("Reports from the agents")) { wakeUps += 1; return "All reports are in."; }
      if (last.includes("Plan the harvest.")) return [handOff("scout", "Count the crates."), handOff("bird", "Watch the sky.")];
      if (last.includes("Unrelated question.")) return "Unrelated answer.";
      return "I asked Scout and Bird.";
    });
    expect((await gateway.send("local", "Plan the harvest.", { clientSendId: "h-1" })).status).toBe(202);
    const working = await runs(gateway);
    expect(working.items.map((run) => [run.status, run.handedOff])).toEqual([["working", true], ["working", true]]);
    expect(working.working?.map((agent) => agent.agentId).sort()).toEqual(["bird", "scout"]);

    // The chat is free while both runs are live.
    expect((await gateway.send("local", "Unrelated question.", { clientSendId: "h-2" })).status).toBe(202);
    expect(reportItems(await feed(gateway))).toEqual([]);

    const activity = async () => (await (await gateway.request("local", "/api/me/agent-activity")).json() as
      { agents: { pilot: { unread: boolean; excerpt: string } } }).agents.pilot;
    // The first read sets what the user has seen.
    expect(await activity()).toMatchObject({ unread: false });
    release.resolve();
    await until(async () => (await feed(gateway)).items.some((item) => item.text.includes("All reports are in.")));
    const window = await feed(gateway);
    const [report, ...others] = reportItems(window);
    expect(others).toEqual([]);
    expect(wakeUps).toBe(1);
    expect(report.reports.map((entry) => [entry.agentId, entry.status, entry.text]).sort())
      .toEqual([["bird", "done", "Clear sky."], ["scout", "done", "Seven crates."]]);
    const request = window.items.find((item) => item.text === "Plan the harvest.")!;
    expect(report.request).toEqual({ id: request.id, text: "Plan the harvest.", later: true });
    expect((await runs(gateway)).working).toEqual([]);
    // The wake-up reply sets the unread mark and the preview, as each finished reply does.
    await until(async () => (await activity()).unread);
    expect(await activity()).toMatchObject({ excerpt: "All reports are in." });
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);

it("reports a failed run in the thread of the request, or in Main when that thread is closed", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  let release = latch();
  try {
    route(gateway, () => "Noted.");
    expect((await gateway.send("local", "Seed.", { clientSendId: "t-0" })).status).toBe(202);
    const anchor = (await feed(gateway)).items.find((item) => item.role === "assistant")!;
    const json = { "Content-Type": "application/json" };
    const created = await gateway.request("local", "/api/agents/pilot/threads", {
      method: "POST", headers: json, body: JSON.stringify({ anchorMessageId: anchor.id }),
    });
    const body = await created.json() as { id?: string; thread?: { id: string } };
    const threadId = body.id ?? body.thread!.id;
    const wakes: string[] = [];
    let again = false;
    route(gateway, async (last) => {
      if (last.includes("Reports from the agents")) {
        wakes.push(last);
        if (wakes.length === 2 && !again) { again = true; return handOff("scout", "Count again."); }
        return `Summary ${wakes.length}.`;
      }
      if (last.includes("Count again.")) return "Eight crates.";
      if (last.includes("Count the crates.")) { await release.promise; return { errorMessage: "The crate scale broke." }; }
      if (last.includes("Ask in the thread.")) return handOff("scout", "Count the crates.");
      return "I asked Scout.";
    });
    const inThread = (clientSendId: string) =>
      gateway.send("local", "Ask in the thread.", { clientSendId, sessionId: "thread:" + threadId });
    expect((await inThread("t-1")).status).toBe(202);
    release.resolve();
    await until(async () => (await feed(gateway, "?thread=" + threadId)).items.some((item) => item.text.includes("Summary 1.")));
    expect(reportItems(await feed(gateway, "?thread=" + threadId))[0].reports).toMatchObject([{ agentId: "scout", status: "failed", error: expect.any(String) }]);
    expect(reportItems(await feed(gateway))).toEqual([]);
    expect(wakes[0]).toContain("failed");

    release = latch();
    expect((await inThread("t-2")).status).toBe(202);
    const closed = await gateway.request("local", `/api/agents/pilot/threads/${threadId}/close`, { method: "POST", headers: json, body: JSON.stringify({ generation: 1 }) });
    expect(closed.status).toBe(200);
    release.resolve();
    await until(async () => (await feed(gateway)).items.some((item) => item.text.includes("Summary 3.")));
    const reports = reportItems(await feed(gateway));
    expect(reports.map((report) => report.request)).toEqual([undefined, undefined]);
    // A run that Main asked belongs to Main, although the request came from the thread.
    expect((await runs(gateway)).items.map((run) => run.task)).toEqual(["Count again."]);
    expect(wakes[1]).toContain("Thread " + threadId);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);

it("lets an asked agent hand off, and gives its caller only the final answer", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  const release = latch();
  try {
    let wake = "";
    route(gateway, async (last) => {
      if (last.includes("Watch the sky.")) { await release.promise; return "Clear sky."; }
      if (last.includes("Reports from the agents")) {
        if (last.includes("Final from scout")) { wake = last; return "Done for you."; }
        return "Final from scout: clear.";
      }
      if (last.includes("Manage the sky.")) return handOff("bird", "Watch the sky.");
      if (last.includes("Start the chain.")) return handOff("scout", "Manage the sky.");
      return "Interim answer.";
    });
    expect((await gateway.send("local", "Start the chain.", { clientSendId: "n-1" })).status).toBe(202);
    await until(async () => (await runs(gateway)).items[0]?.status === "waiting");
    expect((await runs(gateway)).items[0]).toMatchObject({ waitingFor: [{ agentId: "bird" }] });
    expect((await runs(gateway)).working?.map((agent) => agent.agentId)).toEqual(["bird"]);
    release.resolve();
    await until(async () => (await feed(gateway)).items.some((item) => item.text.includes("Done for you.")));
    expect(wake).toContain("Final from scout: clear.");
    expect(wake).not.toContain("Interim answer.");
    expect(reportItems(await feed(gateway))).toHaveLength(1);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);

it("stops only the runs of the stopped turn, and reports a run that a restart continued", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  const entered = latch();
  let restarted = false;
  const block = (signal?: AbortSignal) => new Promise<string>((resolve) => {
    signal?.addEventListener("abort", () => resolve("interrupted"), { once: true });
  });
  try {
    route(gateway, (last, _all, signal) => {
      if (last.includes("Count the crates.")) return restarted ? "Seven crates." : block(signal);
      if (last.includes("Watch the sky.")) return block(signal);
      if (last.includes("Reports from the agents")) return "Woken.";
      if (last.includes("First turn.")) return handOff("scout", "Count the crates.");
      if (last.includes("Second turn.")) return handOff("bird", "Watch the sky.");
      if (last.includes('\\"agent\\":\\"bird\\"')) { entered.resolve(); return block(signal); }
      return "I asked.";
    });
    expect((await gateway.send("local", "First turn.", { clientSendId: "s-1" })).status).toBe(202);
    expect((await gateway.postMessage("local", "Second turn.", { clientSendId: "s-2" })).status).toBe(202);
    await entered.promise;
    expect((await gateway.request("local", "/api/agents/pilot/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(200);
    const states = async () => Object.fromEntries((await runs(gateway)).items.map((run) => [run.agentId, run.status]));
    expect(await states()).toEqual({ scout: "working", bird: "stopped" });
    expect(reportItems(await feed(gateway))).toEqual([]);

    restarted = true;
    await gateway.restart();
    await until(async () => (await feed(gateway)).items.some((item) => item.text === "Woken."));
    const [report, ...others] = reportItems(await feed(gateway));
    expect(others).toEqual([]);
    expect(report.reports).toHaveLength(1);
    expect(report.reports[0].agentId).toBe("scout");
  } finally {
    await gateway.close();
  }
}, 120_000);

it("turns a CLI wait that hit its limit into one report after the turn", async () => {
  vi.stubEnv("MAGE_ASK_AGENT_WAIT_MS", "100");
  const release = latch();
  const prompts: string[] = [];
  const run = vi.fn<AgentRuntime["run"]>(async ({ host, onEvent, ...input }) => {
    prompts.push(JSON.stringify(input));
    if (prompts.length === 1) {
      const mcp = (await host.mcp?.())!;
      await fetch(mcp.url, {
        method: "POST", headers: { authorization: `Bearer ${mcp.token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "ask_agent", arguments: { action: "start", agent: "scout", message: "Slow question." } } }),
      }).then((response) => response.text());
    }
    const text = prompts.length === 1 ? "CLI asked." : "CLI woken.";
    onEvent({ type: "text", data: text });
    return { text };
  });
  const gateway = await startDurableTestGateway({
    extraYaml: "sdk: echo\ntoolDeferral: { enabled: false }", additionalAgents: [scout], fixtureExtensions: [runtimeFixture(run)],
  });
  try {
    gateway.script(async () => { await release.promise; return "Slow answer."; });
    expect((await gateway.send("local", "Ask scout slowly.", { clientSendId: "cli-limit" })).status).toBe(202);
    await until(async () => (await runs(gateway)).items[0]?.handedOff === true);
    expect((await runs(gateway)).items[0]).toMatchObject({ status: "working" });
    release.resolve();
    await until(async () => (await feed(gateway)).items.some((item) => item.text.includes("CLI woken.")));
    expect(reportItems(await feed(gateway))).toHaveLength(1);
    expect(prompts[1]).toContain("Slow answer.");
  } finally {
    release.resolve();
    vi.unstubAllEnvs();
    await gateway.close();
  }
}, 60_000);

it("wakes once per turn when two groups finish while the caller works", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  const release = latch(), busy = latch(), busyEntered = latch();
  const wakes: string[] = [];
  try {
    route(gateway, async (last) => {
      if (last.includes("Reports from the agents")) { wakes.push(last); return `Wake ${wakes.length}.`; }
      if (last.includes("Count the crates.")) { await release.promise; return "Seven crates."; }
      if (last.includes("Watch the sky.")) { await release.promise; return "Clear sky."; }
      if (last.includes("First ask.")) return handOff("scout", "Count the crates.");
      if (last.includes("Second ask.")) return handOff("bird", "Watch the sky.");
      if (last.includes("Keep busy.")) { busyEntered.resolve(); await busy.promise; return "Busy done."; }
      return "Asked.";
    });
    await gateway.send("local", "First ask.", { clientSendId: "g-1" });
    await gateway.send("local", "Second ask.", { clientSendId: "g-2" });
    expect((await gateway.postMessage("local", "Keep busy.", { clientSendId: "g-3" })).status).toBe(202);
    await busyEntered.promise;
    release.resolve();
    await until(async () => (await runs(gateway)).items.every((run) => run.status === "done"));
    expect(wakes).toEqual([]);
    busy.resolve();
    await until(async () => (await feed(gateway)).items.some((item) => item.text.includes("Wake 2.")));
    expect(wakes).toHaveLength(2);
    expect(reportItems(await feed(gateway)).map((item) => item.reports.map((report) => report.agentId)))
      .toEqual([["scout"], ["bird"]]);
  } finally {
    release.resolve();
    busy.resolve();
    await gateway.close();
  }
}, 90_000);

it("counts the calls of wake-up turns in the hop limit of the request", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  let asked = 0, refused = "";
  try {
    route(gateway, (last) => {
      if (last.includes("used all 3 hops")) { refused = last; return "No hops left."; }
      if (last.includes("Reports from the agents") || last.includes("Go.")) return handOff("scout", `Again ${++asked}.`);
      if (last.includes("Again ")) return "Answer.";
      return "Asked.";
    });
    await gateway.send("local", "Go.", { clientSendId: "hop-wake" });
    await until(async () => (await feed(gateway)).items.some((item) => item.text.includes("No hops left.")));
    expect(refused).toContain("used all 3 hops");
    expect((await runs(gateway)).items.map((run) => run.hop)).toEqual([3, 2, 1]);
  } finally {
    await gateway.close();
  }
}, 90_000);

async function detail(gateway: Gateway, agentId: string, runId: string) {
  return await (await gateway.request("local", `/api/agents/${agentId}/agent-runs/${runId}`)).json() as AgentRunDetail;
}

const stepCalls = (run: AgentRunDetail) =>
  [...run.steps.items, ...(run.steps.live ? [run.steps.live] : [])].flatMap((item) => item.toolCalls.map((call) => call.name));

it("shows a nested run with its path and children, and keeps all steps while it is woken", async () => {
  const pictured = { ...scout, extraYaml: "avatar: 🌱\n" };
  const gateway = await startDurableTestGateway({ additionalAgents: [pictured, bird], extraConfig: { localUser: { name: "Thinh" } } });
  const release = latch(), woken = latch(), finish = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Watch the sky.")) { await release.promise; return "Clear sky."; }
      if (last.includes("Reports from the agents")) {
        if (last.includes("Final from scout")) return "Done for you.";
        woken.resolve();
        await finish.promise;
        return "Final from scout: clear.";
      }
      if (last.includes("Manage the sky.")) return handOff("bird", "Watch the sky.");
      if (last.includes("Start the chain.")) return handOff("scout", "Manage the sky.");
      return "Interim answer.";
    });
    expect((await gateway.send("local", "Start the chain.", { clientSendId: "d-1" })).status).toBe(202);
    await until(async () => (await runs(gateway)).items[0]?.status === "waiting");
    const root = (await runs(gateway)).items[0];
    const waiting = await detail(gateway, "scout", root.id);
    expect(stepCalls(waiting)).toEqual(["ask_agent"]);
    expect(waiting).toMatchObject({ hopLimit: 3, user: { name: "Thinh" }, path: [{ agentId: "pilot" }, { agentId: "scout", avatar: "🌱" }] });
    expect(waiting.children).toMatchObject([{ agentId: "bird", parentRunId: root.id, callerAgentId: "scout", callerAvatar: "🌱" }]);

    const child = await detail(gateway, "bird", waiting.children![0].id);
    expect(child.path!.map((step) => step.agentId)).toEqual(["pilot", "scout", "bird"]);
    expect(child.children).toEqual([]);

    release.resolve();
    await woken.promise;
    expect(stepCalls(await detail(gateway, "scout", root.id))).toEqual(["ask_agent"]);
    finish.resolve();
    await until(async () => (await runs(gateway)).items[0]?.status === "done");
    expect(stepCalls(await detail(gateway, "scout", root.id))).toEqual(["ask_agent"]);
  } finally {
    release.resolve();
    finish.resolve();
    await gateway.close();
  }
}, 90_000);

const stop = async (gateway: Gateway, user: "local" | "alice" | "bob", agentId: string, runId: string) => {
  const response = await gateway.request(user, `/api/agents/${agentId}/agent-runs/${runId}/stop`, { method: "POST" });
  return { status: response.status, body: await response.json() };
};

const untilAborted = (signal?: AbortSignal) => new Promise<string>((resolve) => {
  signal?.addEventListener("abort", () => resolve("interrupted"), { once: true });
});

it.each(["Thinh", "pom"])("stops a handed-off run with the run below it, and tells the caller that %s stopped it", async (userName) => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird, { id: "pom", name: "Gordon", model: scout.model }], extraConfig: { localUser: { name: userName } } });
  try {
    let wake = "";
    route(gateway, (last, _all, signal) => {
      if (last.includes("Reports from the agents")) { wake = last; return "Noted the stop."; }
      if (last.includes("Watch the sky.")) return untilAborted(signal);
      if (last.includes("Manage the sky.")) return handOff("bird", "Watch the sky.");
      if (last.includes("Start the chain.")) return handOff("scout", "Manage the sky.");
      return "Interim answer.";
    });
    const socket = await gateway.socket("local");
    expect((await gateway.send("local", "Start the chain.", { clientSendId: "x-1" })).status).toBe(202);
    await until(async () => (await runs(gateway)).items[0]?.status === "waiting");
    const root = (await runs(gateway)).items[0];
    const childId = (await detail(gateway, "scout", root.id)).children![0].id;
    // The chat of the asked agent learns about a run that another agent asks of it.
    expect(socket.events).toContainEqual(expect.objectContaining({ type: "agent_run_changed", agentId: "bird", runId: childId }));

    expect(await stop(gateway, "local", "scout", root.id)).toEqual({ status: 200, body: { status: "stopped" } });
    expect(await detail(gateway, "scout", root.id)).toMatchObject({ status: "stopped", stoppedBy: userName });
    expect(await detail(gateway, "bird", childId)).toMatchObject({ status: "stopped", stoppedBy: userName });
    await until(async () => wake !== "");
    expect(wake).toContain(`Stopped by ${userName}.`);
    expect(await stop(gateway, "local", "scout", root.id)).toEqual({ status: 200, body: { status: "already_finished" } });
    expect((await stop(gateway, "local", "scout", "unknown")).status).toBe(404);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives a waiting caller the name of the user who stopped its run", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout] });
  const entered = latch();
  try {
    let result = "";
    route(gateway, (last, _all, signal) => {
      if (last.includes("toolResult")) { result = last; return "He was stopped."; }
      if (last.includes("Count the crates.") && !last.includes("Ask scout.")) { entered.resolve(); return untilAborted(signal); }
      return { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Count the crates." } };
    });
    expect((await gateway.postMessage("alice", "Ask scout.", { clientSendId: "w-1" })).status).toBe(202);
    await entered.promise;
    const [run] = ((await (await gateway.request("alice", "/api/agents/pilot/agent-runs")).json()) as { items: AgentRun[] }).items;

    expect(await stop(gateway, "bob", "scout", run.id)).toEqual({ status: 404, body: { error: "Run not found" } });
    expect(await stop(gateway, "alice", "scout", run.id)).toEqual({ status: 200, body: { status: "stopped" } });
    await gateway.waitForIdle("alice");
    expect(result).toContain('\\"stoppedBy\\":\\"alice\\"');
  } finally {
    await gateway.close();
  }
}, 90_000);

it("lists the agents that an agent can ask, with the text of its prompt", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [{ ...scout, extraYaml: "role: Counts crates\navatar: 🌱\n" }, bird] });
  const askable = async (user: "local" | "alice" | "bob") => {
    const response = await gateway.request(user, "/api/agents/pilot/askable-agents");
    return { status: response.status, body: await response.json() as AskableAgentsResponse };
  };
  try {
    const hidden = await gateway.request("alice", "/api/admin/forks/bird/visibility", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ public: false }),
    });
    expect(hidden.status).toBe(200);
    gateway.script("Hello.");
    expect((await gateway.send("bob", "Hello.", { clientSendId: "l-1" })).status).toBe(202);
    const { body } = await askable("bob");
    expect(body.agents).toEqual([{ id: "scout", name: "scout", role: "Counts crates", avatar: "🌱" }]);
    expect(body.instructions).toContain("- scout: scout, Counts crates");
    expect(body.instructions).not.toContain("bird");
    expect(gateway.prompt(0).match(/<available_agents>[\s\S]*<\/agent_hops>/)?.[0]).toBe(body.instructions);

    await gateway.setDurableMode("bob", false);
    expect((await askable("bob")).status).toBe(404);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("stops the run a caller waits for in its turn, with the live run below it", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird], extraConfig: { localUser: { name: "Thinh" } } });
  const entered = latch();
  try {
    let result = "";
    route(gateway, (last, _all, signal) => {
      if (last.includes("toolResult")) {
        if (_all.includes("Start the chain.")) result = last;
        return "He was stopped.";
      }
      if (last.includes("Watch the sky.") && !last.includes("Manage the sky.")) { entered.resolve(); return untilAborted(signal); }
      if (last.includes("Manage the sky.") && !last.includes("Start the chain.")) {
        return { tool: "ask_agent", args: { action: "start", agent: "bird", message: "Watch the sky." } };
      }
      return { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Manage the sky." } };
    });
    expect((await gateway.postMessage("local", "Start the chain.", { clientSendId: "s-1" })).status).toBe(202);
    await entered.promise;
    const [root] = (await runs(gateway)).items.filter((run) => run.agentId === "scout");
    const childId = (await detail(gateway, "scout", root.id)).children![0].id;

    expect(await stop(gateway, "local", "scout", root.id)).toEqual({ status: 200, body: { status: "stopped" } });
    await gateway.waitForIdle("local");
    expect(result).toContain(root.id);
    expect(result).not.toContain(childId);
    expect(result).toContain('\\"stoppedBy\\":\\"Thinh\\"');
    expect(await detail(gateway, "scout", root.id)).toMatchObject({ status: "stopped", stoppedBy: "Thinh" });
    expect(await detail(gateway, "bird", childId)).toMatchObject({ status: "stopped", stoppedBy: "Thinh" });
  } finally {
    await gateway.close();
  }
}, 90_000);

it("keeps a job of a CLI agent running after its wait reaches the limit", async () => {
  vi.stubEnv("MAGE_ASK_AGENT_WAIT_MS", "100");
  const release = latch();
  const prompts: string[] = [];
  const run = vi.fn<AgentRuntime["run"]>(async ({ host, onEvent, ...input }) => {
    prompts.push(JSON.stringify(input));
    if (prompts.length === 1) {
      const mcp = (await host.mcp?.())!;
      await fetch(mcp.url, {
        method: "POST", headers: { authorization: `Bearer ${mcp.token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "ask_agent", arguments: { action: "start", agent: "scout", message: "Slow question." } } }),
      }).then((response) => response.text());
    }
    const text = prompts.length === 1 ? "CLI asked." : "CLI woken.";
    onEvent({ type: "text", data: text });
    return { text };
  });
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    startChannels(context) { ctx = context; },
    extraYaml: "sdk: echo\ntoolDeferral: { enabled: false }", additionalAgents: [scout], fixtureExtensions: [runtimeFixture(run)],
  });
  try {
    gateway.script(async () => { await release.promise; return "Slow answer."; });
    let ended = false;
    const pending = ctx.runJobTick!({ agentId: "pilot", owner: "local", jobId: "orchard", jobName: "Orchard inventory", tickTime: 1_790_000_000_000,
      prompt: "Ask scout slowly.", schedule: { cron: "15 10 * * 1-5", tz: "UTC" }, signal: new AbortController().signal }).finally(() => { ended = true; });
    const jobRun = async () => (await (await gateway.request("local", "/api/agents/pilot/agent-runs?conversation=job%3Aorchard%3A1790000000000")).json() as { items: AgentRun[] }).items[0];
    await until(async () => (await jobRun())?.handedOff === true);
    expect(ended).toBe(false);
    release.resolve();
    expect(await pending).toMatchObject({ status: "done", result: { payloads: [{ text: "CLI woken." }] } });
    expect(prompts[1]).toContain("Slow answer.");
  } finally {
    release.resolve();
    vi.unstubAllEnvs();
    await gateway.close();
  }
}, 60_000);
