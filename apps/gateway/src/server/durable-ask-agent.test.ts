import fs from "node:fs/promises";
import path from "node:path";
import Database from "better-sqlite3";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { type Context } from "@earendil-works/chord/context";
import type { FeedWindow, AgentRun, AgentRunDetail, AgentRuntime, ChannelMessageInput, ExtensionContext, RuntimeMcp } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { post, restore, takeBackup } from "../test-utils/durable-backup.js";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { runtimeFixture } from "../test-utils/durable-runtime.js";

const launchSandbox = vi.hoisted(() => vi.fn<typeof import("../durable/sandbox/transport.js").dockerEnvPipes>());
vi.mock("../durable/sandbox/transport.js", async (original) => ({
  ...await original<typeof import("../durable/sandbox/transport.js")>(),
  dockerEnvPipes: launchSandbox,
}));
vi.mock("../agents/container.js", async (original) => ({
  ...await original<typeof import("../agents/container.js")>(),
  ensureNetwork: vi.fn(),
  ensureAgentImage: vi.fn(),
  cleanupOrphanContainers: vi.fn(),
}));

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
const scout = { id: "scout", model: { provider: "faux", model: "fixture" }, extraYaml: "role: Counts garden beds\n" };
const bird = { id: "bird", model: { provider: "faux", model: "fixture" }, extraYaml: "role: Watches the sky\n" };

async function runs(gateway: Gateway, user: "local" | "alice" | "bob", agentId: string, query = "") {
  const response = await gateway.request(user, `/api/agents/${agentId}/agent-runs${query}`);
  return { response, body: await response.json() as { items: AgentRun[] } };
}

async function runDetail(gateway: Gateway, user: "local" | "alice" | "bob", agentId: string, runId: string) {
  const response = await gateway.request(user, `/api/agents/${agentId}/agent-runs/${runId}`);
  return { response, body: await response.json() as AgentRunDetail };
}

function toolResult(gateway: Gateway, user: "local" | "alice" | "bob") {
  return gateway.request(user, "/api/agents/pilot/history?view=full").then((r) => r.json()) as Promise<{ messages: Array<{ role: string; toolName?: string; isError?: boolean; content?: Array<{ type: string; text?: string }> }> }>;
}

it("asks another agent, uses its answer in the same reply, and leaves its Main untouched", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  try {
    gateway.script("Noted.");
    expect((await gateway.send("local", "The orchard gate code is 42.", { clientSendId: "seed" })).status).toBe(202);
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Count the pear crates." } },
      "Seven pear crates.",
      "Scout counted seven pear crates.",
    );
    expect((await gateway.send("local", "Ask scout to count the pear crates.", { clientSendId: "ask-1" })).status).toBe(202);
    await gateway.waitForIdle("local");

    const history = await toolResult(gateway, "local");
    const askResults = history.messages.filter((m) => m.role === "toolResult" && m.toolName === "ask_agent");
    expect(askResults).toHaveLength(1);
    expect(askResults[0].isError).toBe(false);
    expect(JSON.stringify(askResults[0].content)).toContain("Seven pear crates.");
    const feed: FeedWindow = await (await gateway.request("local", "/api/agents/pilot/feed")).json();
    expect(feed.items.filter((i) => i.role === "assistant").at(-1)).toMatchObject({ text: expect.stringContaining("Scout counted seven") });

    // The caller sees both other agents, with roles, and not itself.
    expect(gateway.prompt(1)).toContain("<available_agents>");
    expect(gateway.prompt(1)).toContain("- scout: scout, Counts garden beds");
    expect(gateway.prompt(1)).toContain("- bird: bird, Watches the sky");
    expect(gateway.prompt(1)).not.toContain("- pilot:");
    expect(gateway.offeredTools(1)).toContain("ask_agent");
    // The asked agent can ask others too.
    expect(gateway.offeredTools(2)).toContain("ask_agent");

    // The asked agent got a header, no seed from pilot Main, and its own prompt.
    const scoutMessages = JSON.stringify(gateway.requests[2]?.messages);
    expect(scoutMessages).toContain("[from pilot (agent), for");
    expect(scoutMessages).toContain("Count the pear crates.");
    expect(scoutMessages).not.toContain("gate code is 42");
    expect(scoutMessages).not.toContain("Ask scout to count the pear crates.");
    expect(gateway.prompt(2)).toContain("<available_agents>");
    expect(gateway.prompt(2)).toContain("- pilot: pilot");

    const list = await runs(gateway, "local", "pilot", "?conversation=main");
    expect(list.response.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({
      task: "Count the pear crates.", status: "done", agentId: "scout", callerAgentId: "pilot", hop: 1,
      origin: { kind: "chat", agentId: "pilot", conversation: "main" },
    });
    const detail = await runDetail(gateway, "local", "pilot", list.body.items[0].id);
    expect(detail.response.status).toBe(200);
    expect(detail.body.reply).toBe("Seven pear crates.");
    expect(detail.body.steps.items.at(-1)).toMatchObject({ text: expect.stringContaining("Seven pear crates.") });

    const scoutFeed: FeedWindow = await (await gateway.request("local", "/api/agents/scout/feed")).json();
    expect(scoutFeed.items).toEqual([]);
    expect(scoutFeed.live).toBeNull();
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives the asked agent none of the memory of the user", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout], keeper: { turns: 1 } });
  const { MaintenanceCompletion } = await import("../maintenance/completion.js");
  const complete = vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue(
    '{"topics":[{"kind":"open","title":"Lantern inspection","note":"The vault word is marigold."}]}',
  );
  try {
    // The asked agent keeps its own Memory about this user.
    gateway.script("Noted.");
    expect((await gateway.request("local", "/api/agents/scout/messages", post({
      message: "Remember the lantern inspection.", clientSendId: "seed",
    }))).status).toBe(202);
    await vi.waitFor(async () => expect(await (await gateway.request("local", "/api/agents/scout/memory")).json())
      .toMatchObject({ topics: [{ title: "Lantern inspection" }] }));

    // A compaction is the path that puts Memory into the context of an agent run.
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Read the schedule." } },
      "Schedule reviewed. " + "calendar ".repeat(650),
      "Scout read it.",
    );
    expect((await gateway.send("local", "Ask scout to read the schedule.", { clientSendId: "ask-schedule" })).status).toBe(202);
    await gateway.waitForIdle("local");
    const run = (await runs(gateway, "local", "pilot")).body.items[0]!;
    const before = gateway.requests.length;
    gateway.script(
      { tool: "ask_agent", args: { action: "resume", runId: run.id, message: "Check it again." } },
      { content: { tool: "tool_search", args: { query: "orchard", limit: 1 } }, usage: { input: 5300 } },
      "Checked again.",
      "Scout checked it.",
    );
    expect((await gateway.send("local", "Ask scout to check again.", { clientSendId: "ask-again" })).status).toBe(202);
    await gateway.waitForIdle("local");

    // The third request is the scout call after the cut.
    const afterCut = JSON.stringify(gateway.requests[before + 2]?.messages);
    expect(afterCut).toContain("Answer the latest request");
    expect(afterCut).toContain("[from pilot (agent), for");
    expect(afterCut).not.toContain("marigold");
  } finally {
    await gateway.close();
    complete.mockRestore();
  }
}, 60_000);

it("saves agent runs in a backup, restores them, and accepts a backup without them", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const tasks = async () => (await runs(gateway, "local", "pilot")).body.items.map((r) => r.task);
  const askScout = async (message: string) => {
    gateway.script({ tool: "ask_agent", args: { action: "start", agent: "scout", message } }, "Counted.", "Done.");
    expect((await gateway.send("local", "Ask scout.", { clientSendId: message.replace(/\W/g, "-") })).status).toBe(202);
    await gateway.waitForIdle("local");
  };
  try {
    await askScout("Saved question.");
    const { root, manifest } = await takeBackup(gateway);
    expect(manifest.agentRuns).toBe("agent-runs.sqlite");
    expect((await fs.stat(path.join(root, "agent-runs.sqlite"))).size).toBeGreaterThan(0);

    await askScout("Later question.");
    await gateway.restart(undefined, async () => { await restore(gateway.home, root); });
    expect(await tasks()).toEqual(["Saved question."]);

    // A backup from before agent runs has no database and no manifest field.
    await fs.rm(path.join(root, "agent-runs.sqlite"));
    // JSON.stringify leaves out an undefined field.
    await fs.writeFile(path.join(root, "manifest.json"), JSON.stringify({ ...manifest, agentRuns: undefined }));
    await gateway.restart(undefined, async () => { await restore(gateway.home, root); });
    expect(await tasks()).toEqual([]);
    await askScout("Fresh question.");
    expect(await tasks()).toEqual(["Fresh question."]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("resumes a run by id and keeps the asked agent context", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  try {
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "First question." } },
      "Answer one.",
      "First reply done.",
    );
    expect((await gateway.send("local", "Ask scout first.", { clientSendId: "r-1" })).status).toBe(202);
    const first = (await runs(gateway, "local", "pilot")).body.items[0];
    expect(first).toMatchObject({ status: "done", task: "First question." });

    gateway.script(
      { tool: "ask_agent", args: { action: "resume", runId: first.id, message: "Follow up on that." } },
      "Answer two.",
      "Second reply done.",
    );
    expect((await gateway.send("local", "Resume the scout run.", { clientSendId: "r-2" })).status).toBe(202);
    await gateway.waitForIdle("local");
    const scoutSecondRequest = JSON.stringify(gateway.requests.at(-2)?.messages);
    expect(scoutSecondRequest).toContain("First question.");
    expect(scoutSecondRequest).toContain("Answer one.");
    expect(scoutSecondRequest).toContain("Follow up on that.");

    const list = (await runs(gateway, "local", "pilot")).body.items;
    expect(list).toHaveLength(2);
    const resumed = list.find((r) => r.task === "Follow up on that.")!;
    expect(resumed.resumes).toBe(first.id);
    expect(resumed.status).toBe("done");
    const resumedDetail = (await runDetail(gateway, "local", "pilot", resumed.id)).body;
    expect(resumedDetail.reply).toBe("Answer two.");
    // Each run shows only its own steps of the shared conversation.
    expect(JSON.stringify(resumedDetail.steps.items)).toContain("Answer two.");
    const firstSteps = JSON.stringify((await runDetail(gateway, "local", "pilot", first.id)).body.steps.items);
    expect(firstSteps).toContain("Answer one.");
    expect(firstSteps).not.toContain("Answer two.");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("enforces the hop limit from both sides in one conversation", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  try {
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "q1" } },
      { tool: "ask_agent", args: { action: "start", agent: "pilot", message: "q2" } },
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "q3" } },
      "a3",
      "a2",
      { tool: "ask_agent", args: { action: "start", agent: "pilot", message: "q4" } },
      "a1 done",
      "main done",
    );
    expect((await gateway.send("local", "Start a chain.", { clientSendId: "hop-1" })).status).toBe(202);
    await gateway.waitForIdle("local");

    const items = (await runs(gateway, "local", "pilot")).body.items;
    expect(items.map((r) => [r.task, r.hop, r.status])).toEqual([
      ["q3", 3, "done"],
      ["q2", 2, "done"],
      ["q1", 1, "done"],
    ]);
    const first = items.find((r) => r.task === "q1")!;
    const detail = (await runDetail(gateway, "local", "pilot", first.id)).body;
    expect(JSON.stringify(detail.steps)).toContain("used all 3 hops in this conversation");
    const feed: FeedWindow = await (await gateway.request("local", "/api/agents/pilot/feed")).json();
    expect(feed.items.filter((i) => i.role === "assistant").at(-1)).toMatchObject({ text: expect.stringContaining("main done") });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("stops runs below a stopped turn", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const entered = latch();
  try {
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "q1" } },
      { tool: "ask_agent", args: { action: "start", agent: "pilot", message: "q2" } },
      (_model: string, signal: AbortSignal | undefined) => new Promise<string>((resolve) => {
        entered.resolve();
        signal?.addEventListener("abort", () => resolve("interrupted"), { once: true });
      }),
      "a1",
      "main final",
    );
    const posted = await gateway.postMessage("local", "Ask scout and block.", { clientSendId: "stop-1" });
    expect(posted.status).toBe(202);
    await entered.promise;
    const stopped = await gateway.request("local", "/api/agents/pilot/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(stopped.status).toBe(200);
    // The stop call returns only after the runs below the turn stopped.
    expect((await runs(gateway, "local", "pilot")).body.items.map((r) => r.status)).toEqual(["stopped", "stopped"]);
    await gateway.waitForIdle("local");

    const items = (await runs(gateway, "local", "pilot")).body.items;
    expect(items.map((r) => r.status).sort()).toEqual(["stopped", "stopped"]);
    expect(items.every((r) => r.endedAt !== undefined)).toBe(true);
  } finally {
    entered.resolve();
    await gateway.close();
  }
}, 60_000);

it("does not leave a run working after a gateway restart", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const entered = latch();
  try {
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "q1" } },
      (_model: string, signal: AbortSignal | undefined) => new Promise<string>((resolve) => {
        entered.resolve();
        signal?.addEventListener("abort", () => resolve("interrupted"), { once: true });
      }),
      "main final",
    );
    expect((await gateway.postMessage("local", "Ask scout and block.", { clientSendId: "restart-1" })).status).toBe(202);
    await entered.promise;
    await gateway.restart();
    await gateway.waitForIdle("local");
    const items = (await runs(gateway, "local", "pilot")).body.items;
    expect(items).toHaveLength(1);
    expect(items[0].status).not.toBe("working");
    expect(items[0].status).not.toBe("waiting");
    expect(items[0].endedAt).toBeTypeOf("number");
    const detail = (await runDetail(gateway, "local", "pilot", items[0].id)).body;
    expect(detail.steps.items.length).toBeGreaterThan(0);
  } finally {
    entered.resolve();
    await gateway.close();
  }
}, 90_000);

it("keeps runs private to their user and hides them with Natural conversations off", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout] });
  try {
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Alice question." } },
      "Alice answer.",
      "Alice final.",
    );
    expect((await gateway.send("alice", "Ask scout.", { clientSendId: "alice-1" })).status).toBe(202);
    const aliceRun = (await runs(gateway, "alice", "pilot")).body.items[0];
    expect(aliceRun).toMatchObject({ status: "done", task: "Alice question." });

    expect((await runs(gateway, "bob", "pilot")).body.items).toEqual([]);
    expect((await runDetail(gateway, "bob", "pilot", aliceRun.id)).response.status).toBe(404);

    gateway.script(
      { tool: "ask_agent", args: { action: "resume", runId: aliceRun.id, message: "Bob follow up." } },
      "Bob final.",
    );
    expect((await gateway.send("bob", "Resume that run.", { clientSendId: "bob-1" })).status).toBe(202);
    const bobHistory = await toolResult(gateway, "bob");
    const bobAsk = bobHistory.messages.filter((m) => m.role === "toolResult" && m.toolName === "ask_agent");
    expect(bobAsk).toHaveLength(1);
    expect(bobAsk[0].isError).toBe(true);
    expect(JSON.stringify(bobAsk[0].content)).toContain("Run not found.");
    expect((await runs(gateway, "alice", "pilot")).body.items).toHaveLength(1);

    await gateway.setDurableMode("alice", false);
    expect((await runs(gateway, "alice", "pilot")).response.status).toBe(404);
    expect((await runDetail(gateway, "alice", "pilot", aliceRun.id)).response.status).toBe(404);
    await gateway.setDurableMode("alice", true);
    expect((await runs(gateway, "alice", "pilot")).response.status).toBe(200);
  } finally {
    await gateway.close();
  }
}, 90_000);

function runtimeMcpRequest(mcp: RuntimeMcp, method: string, params = {}) {
  return fetch(mcp.url, {
    method: "POST", headers: { authorization: `Bearer ${mcp.token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

it("returns the run id at the CLI wait limit and waits again with status", async () => {
  vi.stubEnv("MAGE_ASK_AGENT_WAIT_MS", "250");
  const scoutEntered = latch();
  const releaseScout = latch();
  const seen: string[] = [];
  const run = vi.fn<AgentRuntime["run"]>(async ({ host, onEvent }) => {
    const mcp = await host.mcp?.();
    if (!mcp) throw new Error("Missing runtime tools");
    const call = async (args: Record<string, unknown>) => {
      const payload = await (await runtimeMcpRequest(mcp, "tools/call", { name: "ask_agent", arguments: args })).json() as { result?: { content?: Array<{ text?: string }>; isError?: boolean } };
      return payload.result?.content?.map((c) => c.text ?? "").join("") ?? "";
    };
    const first = JSON.parse(await call({ action: "start", agent: "scout", message: "Slow question." })) as { status: string; runId: string; hint?: string };
    seen.push(`first:${first.status}:${first.hint ? "hint" : "nohint"}`);
    releaseScout.resolve();
    const second = JSON.parse(await call({ action: "status", runId: first.runId, wait: true })) as { status: string; reply?: string };
    seen.push(`second:${second.status}:${second.reply ?? ""}`);
    onEvent({ type: "text", data: "CLI final." });
    return { text: "CLI final." };
  });
  const gateway = await startDurableTestGateway({
    extraYaml: "sdk: echo\ntoolDeferral: { enabled: false }",
    additionalAgents: [scout],
    fixtureExtensions: [runtimeFixture(run)],
  });
  try {
    gateway.script(
      async () => { scoutEntered.resolve(); await releaseScout.promise; return "Slow answer."; },
    );
    expect((await gateway.postMessage("local", "Ask scout slowly.", { clientSendId: "cli-1" })).status).toBe(202);
    await gateway.waitForIdle("local");
    expect(seen).toEqual(["first:working:hint", "second:done:Slow answer."]);
    const items = (await runs(gateway, "local", "pilot")).body.items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ status: "done", task: "Slow question." });
  } finally {
    releaseScout.resolve();
    vi.unstubAllEnvs();
    await gateway.close();
  }
}, 90_000);

async function fakeContainer(cwd: string) {
  const serverPath = new URL("../../../../container/agent-runner/src/env-server.ts", import.meta.url).pathname;
  const { serveExecutionEnv }: { serveExecutionEnv(env: ExecutionEnv, input: Readable, output: Writable): Promise<void> } =
    await import(serverPath);
  await fs.mkdir(cwd, { recursive: true });
  const input = new PassThrough();
  const output = new PassThrough();
  class FixtureEnv extends NodeExecutionEnv {
    override openBinaryReader(...[filepath, options, context]: Parameters<ExecutionEnv["openBinaryReader"]>) {
      const file = filepath.startsWith("/workspace/") ? path.join(cwd, filepath.slice("/workspace/".length)) : filepath;
      return super.openBinaryReader(file, options, context);
    }
    override writeFile(filepath: string, content: string | Uint8Array, context: Context) {
      return super.writeFile(filepath.startsWith("/workspace/") ? path.join(cwd, filepath.slice("/workspace/".length)) : filepath, content, context);
    }
    override exec(...[command, options, context]: Parameters<ExecutionEnv["exec"]>) {
      return super.exec(command, options?.cwd === "/workspace" ? { ...options, cwd } : options, context);
    }
  }
  const done = serveExecutionEnv(new FixtureEnv({ cwd }), input, output).finally(() => output.end());
  return { input, output, async close() { input.end(); await done; } };
}

it("asks from a sandboxed caller to a sandboxed agent", async () => {
  const enabled = "sandbox: { enabled: true, durable: true }\n";
  const gateway = await startDurableTestGateway({
    extraYaml: enabled + "toolDeferral: { enabled: false }\n",
    additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" }, extraYaml: enabled }],
  });
  const containers: Array<Awaited<ReturnType<typeof fakeContainer>>> = [];
  try {
    for (let i = 0; i < 3; i++) {
      const pipes = await fakeContainer(path.join(gateway.home, "fake-container-" + i));
      containers.push(pipes);
      launchSandbox.mockImplementationOnce(() => pipes);
    }
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Sandbox question." } },
      "Sandbox answer.",
      "Sandbox final.",
    );
    expect((await gateway.send("local", "Ask scout from the sandbox.", { clientSendId: "sandbox-1" })).status).toBe(202);
    await gateway.waitForIdle("local");
    const history = await toolResult(gateway, "local");
    const askResults = history.messages.filter((m) => m.role === "toolResult" && m.toolName === "ask_agent");
    expect(askResults).toHaveLength(1);
    expect(askResults[0].isError).toBe(false);
    expect(JSON.stringify(askResults[0].content)).toContain("Sandbox answer.");
    expect((await runs(gateway, "local", "pilot")).body.items).toMatchObject([{ status: "done", task: "Sandbox question." }]);
  } finally {
    launchSandbox.mockReset();
    await Promise.all(containers.map((c) => c.close().catch(() => undefined)));
    await gateway.close();
  }
}, 90_000);

it("does not offer ask_agent to a room thread that a bound channel opens", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    additionalAgents: [scout],
    startChannels(context) {
      ctx = context;
      ctx.registerChannelVerifier?.("slack", () => true);
      ctx.registerDeliverySink("slack", async () => ({ receipt: "receipt" }));
    },
  });
  try {
    const { id } = await (await gateway.request("local", "/api/chat-projects", post({ name: "Orchard" }))).json() as { id: string };
    const room = "/api/rooms/" + id;
    expect((await gateway.request("local", room + "/agents", post({ agentId: "pilot" }))).ok).toBe(true);
    const channel = { surface: "slack", workspace: "T-orchard", channelId: "C-planning" };
    const binding = await gateway.request("local", room + "/channels", { ...post(channel), method: "PUT" });
    const { createdAt } = await binding.json() as { createdAt: number };
    const input: ChannelMessageInput = {
      agentId: "pilot", surface: "slack", requestId: "orchard-thread", text: "Ask scout about the pears.",
      message: { id: "orchard-thread", timestamp: createdAt + 1000 }, mentioned: true,
      actor: { surface: "slack", team: "T-orchard", id: "U-morgan", name: "Morgan" },
      route: {
        sink: "slack", destination: { channel: "C-planning" },
        ingress: { surface: "slack", team: "T-orchard", channel: "C-planning", thread: "pear-topic", botKey: "pilot" },
      },
    };
    gateway.script("Pears noted.");
    expect(await ctx.submitChannelInput!(input)).toMatchObject({ status: "admitted" });
    await vi.waitFor(() => expect(gateway.callCount()).toBe(1));
    expect(gateway.offeredTools(0)).toContain("read");
    expect(gateway.offeredTools(0)).not.toContain("ask_agent");
    expect(gateway.prompt(0)).not.toContain("<available_agents>");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses an agent on another gateway and does not run the local agent", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  try {
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout@OtherGateway", message: "q1" } },
      "No such agent.",
    );
    expect((await gateway.send("local", "Ask the other scout.", { clientSendId: "foreign-1" })).status).toBe(202);
    await gateway.waitForIdle("local");
    const history = await toolResult(gateway, "local");
    const askResult = history.messages.find((m) => m.role === "toolResult" && m.toolName === "ask_agent")!;
    expect(askResult.isError).toBe(true);
    expect(askResult.content?.map((c) => c.text).join("")).toContain('No agent \\"scout@OtherGateway\\"');
    expect((await runs(gateway, "local", "pilot")).body.items).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("shows the steps of a run that lost its first entry in a crash", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  try {
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Count the plum crates." } },
      "Nine plum crates.",
      "Scout counted.",
    );
    expect((await gateway.send("local", "Ask scout.", { clientSendId: "crash-1" })).status).toBe(202);
    await gateway.waitForIdle("local");
    const run = (await runs(gateway, "local", "pilot")).body.items[0]!;
    // The state after a crash between the admission and the store of the first entry.
    const db = new Database(path.join(gateway.home, "agent-runs.sqlite"));
    expect(db.prepare("UPDATE runs SET first_entry = NULL WHERE id = ?").run(run.id).changes).toBe(1);
    db.close();
    const detail = await runDetail(gateway, "local", "pilot", run.id);
    expect(JSON.stringify(detail.body.steps.items)).toContain("Nine plum crates.");
  } finally {
    await gateway.close();
  }
}, 60_000);
