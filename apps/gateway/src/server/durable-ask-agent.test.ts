import fs from "node:fs/promises";
import path from "node:path";
import Database from "better-sqlite3";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { type Context } from "@earendil-works/chord/context";
import type { FeedWindow, AgentRun, AgentRunDetail, AgentRuntime, ChannelMessageInput, Extension, ExtensionContext, RuntimeMcp } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { z } from "zod";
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
    const scoutActivity = async () =>
      (await (await gateway.request("local", "/api/me/agent-activity")).json()).agents.scout;
    const scoutBefore = await scoutActivity();
    expect(scoutBefore).toMatchObject({ unread: false, lastResponseAt: 0 });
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
    // The asked agent did not ask from its own chat, so its list for that chat is empty.
    expect((await runs(gateway, "local", "scout")).body.items).toHaveLength(1);
    expect((await runs(gateway, "local", "scout", "?conversation=main")).body.items).toEqual([]);
    const detail = await runDetail(gateway, "local", "pilot", list.body.items[0].id);
    expect(detail.response.status).toBe(200);
    expect(detail.body.reply).toBe("Seven pear crates.");
    expect(detail.body.steps.items.at(-1)).toMatchObject({ text: expect.stringContaining("Seven pear crates.") });

    const scoutFeed: FeedWindow = await (await gateway.request("local", "/api/agents/scout/feed")).json();
    expect(scoutFeed.items).toEqual([]);
    expect(scoutFeed.live).toBeNull();
    expect(await scoutActivity()).toEqual(scoutBefore);
    // The read works: the same call shows the unread reply of the caller.
    expect((await (await gateway.request("local", "/api/me/agent-activity")).json()).agents.pilot)
      .toMatchObject({ unread: true });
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

// ALG-1158: the seams are in its Testing Decisions (HTTP, files, agent answers), approved by Pom on the issue.
const switchConversations = (gateway: Gateway, enabled: boolean) =>
  gateway.request("local", "/api/admin/features/agentConversations", { ...post({ enabled }), method: "PUT" });

it("takes ask_agent and the agent list away while Agent Conversations is off, and gives them back", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const turn = async (id: string) => {
    const call = gateway.callCount();
    gateway.script("Noted.");
    expect((await gateway.send("local", "Hello " + id, { clientSendId: id })).status).toBe(202);
    await gateway.waitForIdle("local");
    return { prompt: gateway.prompt(call), tools: gateway.offeredTools(call) };
  };
  const askable = async () => (await gateway.request("local", "/api/agents/pilot/askable-agents")).json();
  try {
    expect((await switchConversations(gateway, false)).status).toBe(200);
    const off = await turn("off");
    expect(off.tools).not.toContain("ask_agent");
    expect(off.prompt).not.toContain("<available_agents>");
    expect(await askable()).toEqual({ agents: [], instructions: "", hopLimit: 3 });

    expect((await switchConversations(gateway, true)).status).toBe(200);
    const on = await turn("on");
    expect(on.tools).toContain("ask_agent");
    expect(on.prompt).toContain("- scout: scout, Counts garden beds");
    expect(await askable()).toMatchObject({ agents: [{ id: "scout" }] });
  } finally {
    await gateway.close();
  }
}, 60_000);

it.each(["start", "resume"] as const)("refuses %s in a turn that was in progress when the switch went off", async (action) => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  try {
    gateway.script({ tool: "ask_agent", args: { action: "start", agent: "scout", message: "Count the pears." } }, "Seven.", "Seven pears.");
    expect((await gateway.send("local", "Ask scout.", { clientSendId: "first" })).status).toBe(202);
    await gateway.waitForIdle("local");
    const [first] = (await runs(gateway, "local", "pilot")).body.items;
    gateway.script(async () => {
      await switchConversations(gateway, false);
      return { tool: "ask_agent", args: { action, message: "Count again.", ...(action === "start" ? { agent: "scout" } : { runId: first!.id }) } };
    }, "I go on alone.");
    expect((await gateway.send("local", "Ask scout again.", { clientSendId: "second" })).status).toBe(202);
    await gateway.waitForIdle("local");

    const results = (await toolResult(gateway, "local")).messages.filter((m) => m.role === "toolResult" && m.toolName === "ask_agent");
    expect(results.at(-1)).toMatchObject({ isError: true });
    // The agent reads why, and goes on alone.
    expect(JSON.stringify(gateway.requests.at(-1)?.messages)).toContain("Tool is no longer available.");
    expect((await runs(gateway, "local", "pilot")).body.items).toHaveLength(1);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("lets a working run finish, report and stop after the switch, and keeps it readable", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  const release = latch();
  const stuck = latch();
  try {
    const asked: string[] = [];
    const ask = (agent: string, message: string) => ({ tool: "ask_agent", args: { action: "start", agent, message, mode: "async" } });
    gateway.script(...Array.from({ length: 12 }, () =>
      async (_model: string, signal: AbortSignal | undefined, request: { messages: { role: string }[] }) => {
        const last = JSON.stringify(request.messages.filter((message) => message.role !== "system").at(-1));
        if (last.includes("Reports from the agents")) return "Scout counted seven.";
        if (last.includes("[from pilot (agent)") && last.includes("How many crates?")) { await release.promise; return "Seven pear crates."; }
        if (last.includes("[from pilot (agent)")) {
          await new Promise<void>((resolve) => { signal?.addEventListener("abort", () => resolve(), { once: true }); void stuck.promise.then(resolve); });
          return "Clear sky.";
        }
        asked.push(last);
        return asked.length === 1 ? ask("scout", "How many crates?") : asked.length === 2 ? ask("bird", "Watch the sky.") : "I asked both.";
      }));
    expect((await gateway.postMessage("local", "Ask both.", { clientSendId: "both" })).status).toBe(202);
    await vi.waitFor(async () => expect((await runs(gateway, "local", "pilot")).body.items.map((run) => run.status)).toEqual(["working", "working"]), { timeout: 20_000 });
    expect((await switchConversations(gateway, false)).status).toBe(200);

    const items = (await runs(gateway, "local", "pilot")).body.items;
    const watching = items.find((run) => run.agentId === "bird")!;
    expect((await gateway.request("local", `/api/agents/pilot/agent-runs/${watching.id}/stop`, post({}))).status).toBe(200);
    release.resolve();
    await vi.waitFor(async () => {
      const feed = await (await gateway.request("local", "/api/agents/pilot/feed")).json() as FeedWindow;
      expect(feed.items.filter((item) => item.role === "assistant").at(-1)).toMatchObject({ text: "Scout counted seven." });
    }, { timeout: 20_000 });

    const after = (await runs(gateway, "local", "pilot")).body.items;
    expect(after.map((run) => [run.agentId, run.status]).sort()).toEqual([["bird", "stopped"], ["scout", "done"]]);
    const counted = after.find((run) => run.agentId === "scout")!;
    expect((await runDetail(gateway, "local", "pilot", counted.id)).body.reply).toBe("Seven pear crates.");
    const page = await (await gateway.request("local", "/api/agent-conversations")).json() as { items: unknown[] };
    expect(page.items).toHaveLength(1);
  } finally {
    release.resolve();
    stuck.resolve();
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
      // One saved step before the restart. The interrupted answer alone is not saved every time.
      { tool: "ask_agent", args: { action: "list" } },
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

/** Reports who the gateway says runs the turn. */
const probe: Extension = {
  id: "probe", displayName: "Probe", description: "Fixture", configSchema: z.object({}).passthrough(),
  factory: true, dependencies: [], routePrefixes: [], validateConfig: () => ({ valid: true, errors: [] }),
  registerRoutes() {}, async start() {}, async stop() {}, capabilities: () => [],
  getAgentTools: () => [{
    name: "who_runs", description: "Report who runs this turn.", core: true, parameters: { type: "object", properties: {} },
    execute: (_args, { run }) => `source=${run?.source} sender=${run?.sender?.kind} background=${run?.background}`,
  }],
};

it("runs the asked agent as a background agent run for the named user", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout], fixtureExtensions: [probe] });
  try {
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Who runs you?" } },
      { tool: "who_runs" },
      "Reported.",
      "Done.",
    );
    expect((await gateway.send("alice", "Ask scout.", { clientSendId: "who-1" })).status).toBe(202);
    const messages = JSON.stringify(gateway.requests.at(-2)?.messages);
    expect(messages).toContain("[from pilot (agent), for alice, in Main]");
    expect(messages).toContain("source=agent sender=agent background=true");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("hides a private agent, and applies removed access on the next call", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird] });
  const setPublic = async (agent: string, isPublic: boolean) => {
    const response = await gateway.request("alice", `/api/admin/forks/${agent}/visibility`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ public: isPublic }),
    });
    expect(response.status).toBe(200);
  };
  const ask = (agent: string) => ({ tool: "ask_agent", args: { action: "start", agent, message: "Count the figs." } });
  try {
    await setPublic("bird", false);
    gateway.script(
      ask("bird"),
      ask("nobody"),
      ask("scout"),
      "Twelve figs.",
      async () => { await setPublic("bird", true); await setPublic("scout", false); return "Access changes now."; },
    );
    expect((await gateway.send("bob", "Ask around.", { clientSendId: "access-1" })).status).toBe(202);
    await gateway.waitForIdle("bob");
    expect(gateway.prompt(0)).toContain("- scout:");
    expect(gateway.prompt(0)).not.toContain("- bird:");

    const [run] = (await runs(gateway, "bob", "pilot")).body.items;
    expect(run).toBeUndefined();
    gateway.script(ask("scout"), "Done.");
    expect((await gateway.send("bob", "Ask scout again.", { clientSendId: "access-2" })).status).toBe(202);
    await gateway.waitForIdle("bob");

    const results = (await toolResult(gateway, "bob")).messages
      .filter((m) => m.role === "toolResult" && m.toolName === "ask_agent")
      .map((m) => ({ isError: m.isError, text: m.content?.map((c) => c.text).join("") ?? "" }));
    expect(results).toHaveLength(4);
    expect(results[0]).toMatchObject({ isError: true, text: expect.stringContaining('No agent \\"bird\\". You can ask: scout.') });
    expect(results[1]).toMatchObject({ isError: true, text: expect.stringContaining('No agent \\"nobody\\". You can ask: scout.') });
    expect(results[2]).toMatchObject({ isError: false, text: expect.stringContaining("Twelve figs.") });
    expect(results[3]).toMatchObject({ isError: true, text: expect.stringContaining('No agent \\"scout\\". You can ask: bird.') });
  } finally {
    await gateway.close();
  }
}, 90_000);

/** Calls ask_agent through the MCP bridge, as a CLI runtime does. */
async function bridgeAsk(mcp: RuntimeMcp, args: Record<string, unknown>, signal?: AbortSignal) {
  const response = await fetch(mcp.url, {
    method: "POST", signal, headers: { authorization: `Bearer ${mcp.token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_agent", arguments: args } }),
  });
  const payload = await response.json() as { result?: { content?: Array<{ text?: string }> } };
  return JSON.parse(payload.result?.content?.map((c) => c.text ?? "").join("") ?? "") as { runId: string; status: string; reply?: string };
}

async function cliCaller(script: (mcp: RuntimeMcp) => Promise<void>) {
  const run = vi.fn<AgentRuntime["run"]>(async ({ host, onEvent }) => {
    const mcp = await host.mcp?.();
    if (!mcp) throw new Error("Missing runtime tools");
    await script(mcp);
    onEvent({ type: "text", data: "CLI final." });
    return { text: "CLI final." };
  });
  return startDurableTestGateway({
    extraYaml: "sdk: echo\ntoolDeferral: { enabled: false }",
    additionalAgents: [scout],
    fixtureExtensions: [runtimeFixture(run)],
  });
}

it("gives a run that resumes right after a stop its own answer", async () => {
  vi.stubEnv("MAGE_ASK_AGENT_WAIT_MS", "250");
  const release = latch();
  const seen: string[] = [];
  const gateway = await cliCaller(async (mcp) => {
    const first = await bridgeAsk(mcp, { action: "start", agent: "scout", message: "Slow question." });
    const stopped = bridgeAsk(mcp, { action: "stop", runId: first.runId });
    await vi.waitFor(async () => expect((await bridgeAsk(mcp, { action: "status", runId: first.runId })).status).toBe("stopped"));
    const resumed = bridgeAsk(mcp, { action: "resume", runId: first.runId, message: "New question." });
    setTimeout(release.resolve, 100);
    await stopped;
    let second = await resumed;
    while (second.status === "working") second = await bridgeAsk(mcp, { action: "status", runId: second.runId, wait: true });
    seen.push(`${second.status}:${second.reply ?? ""}`);
  });
  try {
    // The first answer ignores the abort, so the stopped turn settles late.
    gateway.script(async () => { await release.promise; return "Old answer."; }, "New answer.");
    expect((await gateway.postMessage("local", "Ask scout.", { clientSendId: "resume-stop" })).status).toBe(202);
    await gateway.waitForIdle("local");
    expect(seen).toEqual(["done:New answer."]);
  } finally {
    release.resolve();
    vi.unstubAllEnvs();
    await gateway.close();
  }
}, 30_000);

it("keeps the run when a CLI client closes its call", async () => {
  const entered = latch();
  const release = latch();
  const seen: string[] = [];
  const gateway = await cliCaller(async (mcp) => {
    const client = new AbortController();
    const call = bridgeAsk(mcp, { action: "start", agent: "scout", message: "Slow question." }, client.signal).catch(() => "closed");
    await entered.promise;
    client.abort();
    seen.push(String(await call));
    const list = await bridgeAsk(mcp, { action: "list" }) as unknown as { items: { runId: string; status: string }[] };
    seen.push(list.items[0]!.status);
    release.resolve();
    const done = await bridgeAsk(mcp, { action: "status", runId: list.items[0]!.runId, wait: true });
    seen.push(`${done.status}:${done.reply ?? ""}`);
  });
  try {
    gateway.script(async () => { entered.resolve(); await release.promise; return "Slow answer."; });
    expect((await gateway.postMessage("local", "Ask scout.", { clientSendId: "closed-call" })).status).toBe(202);
    await gateway.waitForIdle("local");
    expect(seen).toEqual(["closed", "working", "done:Slow answer."]);
  } finally {
    release.resolve();
    vi.unstubAllEnvs();
    await gateway.close();
  }
}, 30_000);

it("answers as a CLI runtime agent that is asked", async () => {
  const run = vi.fn<AgentRuntime["run"]>(async ({ onEvent }) => {
    onEvent({ type: "text", data: "Echo counted nine." });
    return { text: "Echo counted nine." };
  });
  const gateway = await startDurableTestGateway({
    additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" }, extraYaml: "sdk: echo\n" }],
    fixtureExtensions: [runtimeFixture(run)],
  });
  try {
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Count the plums." } },
      "Scout counted nine.",
    );
    expect((await gateway.send("local", "Ask scout.", { clientSendId: "cli-asked" })).status).toBe(202);
    await gateway.waitForIdle("local");
    expect((await runs(gateway, "local", "pilot")).body.items).toMatchObject([{ status: "done", agentId: "scout" }]);
    const [id] = (await runs(gateway, "local", "pilot")).body.items.map((item) => item.id);
    expect((await runDetail(gateway, "local", "pilot", id!)).body.reply).toBe("Echo counted nine.");
    expect(run.mock.calls[0]![0].message).toContain("Count the plums.");
  } finally {
    await gateway.close();
  }
}, 30_000);

it("lets only hops under the limit pass when the calls are parallel", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  try {
    const ask = (message: string) => ({ tool: "ask_agent", args: { action: "start", agent: "scout", message } });
    gateway.script([ask("q1"), ask("q2"), ask("q3"), ask("q4")], "a", "b", "c", "Done.");
    expect((await gateway.send("local", "Ask four times at once.", { clientSendId: "parallel-1" })).status).toBe(202);
    await gateway.waitForIdle("local");
    const items = (await runs(gateway, "local", "pilot")).body.items;
    expect(items.map((item) => item.hop).sort()).toEqual([1, 2, 3]);
    const results = (await toolResult(gateway, "local")).messages.filter((m) => m.role === "toolResult" && m.toolName === "ask_agent");
    expect(results).toHaveLength(4);
    expect(results.filter((m) => m.isError)).toHaveLength(1);
    expect(JSON.stringify(results.find((m) => m.isError)!.content)).toContain("used all 3 hops");
  } finally {
    await gateway.close();
  }
}, 60_000);

it.each([true, false])("offers ask_agent and the agent list only with Natural conversations on (%s)", async (enableDurableMode) => {
  let tools: string[] = [];
  let prompt = "";
  const run = vi.fn<AgentRuntime["run"]>(async ({ host, onEvent }) => {
    const mcp = await host.mcp?.();
    if (!mcp) throw new Error("Missing runtime tools");
    const listed = await (await runtimeMcpRequest(mcp, "tools/list")).json() as { result: { tools: Array<{ name: string }> } };
    tools = listed.result.tools.map((tool) => tool.name);
    // A legacy CLI run has no host prompt, so it gets no instruction block at all.
    prompt = (await host.systemPrompt?.())?.text ?? "";
    onEvent({ type: "text", data: "CLI reply." });
    return { text: "CLI reply." };
  });
  const gateway = await startDurableTestGateway({
    extraYaml: "sdk: echo\ntoolDeferral: { enabled: false }", additionalAgents: [scout],
    fixtureExtensions: [runtimeFixture(run)], enableDurableMode,
  });
  try {
    expect((await gateway.postMessage("local", "Hello.", { clientSendId: "mode-1" })).status).toBeLessThan(300);
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    await vi.waitFor(() => expect(tools).not.toEqual([]));
    expect(tools.includes("ask_agent")).toBe(enableDurableMode);
    expect(prompt.includes("<available_agents>")).toBe(enableDurableMode);
  } finally {
    await gateway.close();
  }
}, 60_000);
