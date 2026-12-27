import type { AgentRun, ExtensionContext, FeedWindow, JobTickInput } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

const scout = { id: "scout", model: { provider: "faux", model: "fixture" }, extraYaml: "role: Counts garden beds\n" };
const tick = {
  agentId: "pilot", owner: "local", jobId: "orchard", jobName: "Orchard inventory",
  tickTime: 1_790_000_000_000, prompt: "Count the pear crates.",
  schedule: { cron: "15 10 * * 1-5", tz: "Europe/Paris" },
} satisfies Omit<JobTickInput, "signal">;
const key = "job:orchard:1790000000000";

async function jobGateway() {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ additionalAgents: [scout], startChannels(context) { ctx = context; } });
  return { gateway, run: (signal = new AbortController().signal) => ctx.runJobTick!({ ...tick, signal }) };
}

async function agentRuns(gateway: Awaited<ReturnType<typeof startDurableTestGateway>>) {
  const response = await gateway.request("local", `/api/agents/pilot/agent-runs?conversation=${encodeURIComponent(key)}`);
  return (await response.json() as { items: AgentRun[] }).items;
}

async function digests(gateway: Awaited<ReturnType<typeof startDurableTestGateway>>) {
  const window = await (await gateway.request("local", "/api/agents/pilot/feed")).json() as FeedWindow;
  return window.items.filter((item) => item.role === "event" && item.kind === "background");
}

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type Answer = string | { tool: string; args: Record<string, string> };

/** One answer rule for all conversations: concurrent agents call the model in any order. */
function route(gateway: Gateway, rule: (last: string) => Answer | Promise<Answer>) {
  // A shutdown aborts a model call, so a held answer must end then.
  const aborted = (signal?: AbortSignal) => new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
  gateway.script(...Array.from({ length: 30 }, () => (_model: string, signal: AbortSignal | undefined, request: { messages: { role: string }[] }) =>
    Promise.race([Promise.resolve(rule(JSON.stringify(request.messages.filter((message) => message.role !== "system").at(-1)))), aborted(signal)])));
}

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

const ask = (mode: "sync" | "async") =>
  ({ tool: "ask_agent", args: { action: "start", agent: "scout", message: "How many crates?", mode } });

it.each(["sync", "async"] as const)("ends a job after the final answer of a %s ask_agent call, with one digest", async (mode) => {
  const { gateway, run } = await jobGateway();
  const release = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("How many crates?")) { await release.promise; return "Seven pear crates."; }
      if (last.includes("Reports from the agents")) return "Scout counted seven.";
      if (last.includes("Count the pear crates.")) return ask(mode);
      return mode === "sync" ? "Scout counted seven." : "I asked Scout.";
    });
    let ended = false;
    const pending = run().finally(() => { ended = true; });
    await vi.waitFor(async () => expect(await agentRuns(gateway)).toMatchObject([{ status: "working" }]), { timeout: 20_000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(ended).toBe(false);
    expect(await digests(gateway)).toEqual([]);
    release.resolve();
    expect(await pending).toMatchObject({ status: "done", result: { payloads: [{ text: "Scout counted seven." }] } });
    await vi.waitFor(async () => expect(await digests(gateway)).toMatchObject([
      { surface: "job", name: "Orchard inventory", status: "done", run: key, text: "Scout counted seven." },
    ]));
    expect(await agentRuns(gateway)).toMatchObject([{
      agentId: "scout", status: "done",
      origin: { agentId: "pilot", title: "Orchard inventory", source: { run: key, name: "Orchard inventory", kind: "job", schedule: tick.schedule } },
    }]);
  } finally {
    await gateway.close();
  }
}, 40_000);

// ALG-1158: Testing Decisions of the issue, approved by Pom.
it("gives jobs and webhooks no ask_agent and no agent list while Agent Conversations is off", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ additionalAgents: [scout], startChannels(context) { ctx = context; } });
  try {
    const off = await gateway.request("local", "/api/admin/features/agentConversations", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }),
    });
    expect(off.status).toBe(200);
    gateway.script("Counted alone.", "Noted alone.");
    await ctx.runJobTick!({ ...tick, signal: new AbortController().signal });
    const admission = await ctx.submitWebhookInput!({ agentId: "pilot", owner: "local", name: "deploy-failed", requestId: "one", text: "Deploy failed." });
    if (admission.status !== "admitted" || !admission.settled) throw new Error("The webhook was not admitted.");
    await admission.settled;
    expect(gateway.callCount()).toBe(2);
    for (const call of [0, 1]) {
      expect(gateway.offeredTools(call)).not.toContain("ask_agent");
      expect(gateway.prompt(call)).not.toContain("<available_agents>");
    }
  } finally {
    await gateway.close();
  }
}, 40_000);

it("stops a job that only waits, with the runs two levels down, and wakes nobody", async () => {
  const bird = { id: "bird", model: { provider: "faux", model: "fixture" } };
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird], startChannels(context) { ctx = context; } });
  const release = latch();
  let reports = 0;
  try {
    route(gateway, async (last) => {
      if (last.includes("Watch the sky.")) { await release.promise; return "Clear sky."; }
      if (last.includes("Reports from the agents")) { reports += 1; return "Woken."; }
      if (last.includes("How many crates?")) return { tool: "ask_agent", args: { action: "start", agent: "bird", message: "Watch the sky." } };
      if (last.includes("Count the pear crates.")) return ask("async");
      return "I asked Scout.";
    });
    const controller = new AbortController();
    const pending = ctx.runJobTick!({ ...tick, signal: controller.signal });
    const rejected = expect(pending).rejects.toBeDefined();
    await vi.waitFor(async () => expect((await agentRuns(gateway))[0]).toMatchObject({ status: "waiting" }), { timeout: 20_000 });
    await vi.waitFor(() => expect(gateway.callCount()).toBe(4), { timeout: 20_000 });
    controller.abort("the time limit of the job");
    await rejected;
    release.resolve();
    await vi.waitFor(async () => expect(await digests(gateway)).toMatchObject([{ status: "aborted", run: key }]));
    const response = await gateway.request("local", "/api/agents/bird/agent-runs");
    expect((await response.json() as { items: AgentRun[] }).items).toMatchObject([
      { agentId: "bird", status: "stopped", stoppedBy: "the time limit of the job" },
    ]);
    expect(await agentRuns(gateway)).toMatchObject([{ status: "stopped", stoppedBy: "the time limit of the job" }]);
    expect(reports).toBe(0);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("ends a job that a restart cut while it waited with one digest of the final answer", async () => {
  const { gateway, run } = await jobGateway();
  const release = latch();
  const rule = async (last: string) => {
    if (last.includes("How many crates?")) { await release.promise; return "Seven pear crates."; }
    if (last.includes("Reports from the agents")) return "Scout counted seven.";
    if (last.includes("Count the pear crates.")) return ask("async");
    return "I asked Scout.";
  };
  try {
    route(gateway, rule);
    // The shutdown gives this tick no result.
    void run().catch(() => {});
    await vi.waitFor(() => expect(gateway.callCount()).toBe(3), { timeout: 20_000 });
    await gateway.restart();
    release.resolve();
    route(gateway, rule);
    await vi.waitFor(async () => expect(await digests(gateway)).toMatchObject([
      { status: "done", run: key, text: "Scout counted seven." },
    ]), { timeout: 20_000 });
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("lets a team job ask a public agent, refuses a private one, and shows it to admins only", async () => {
  const bird = { id: "bird", model: { provider: "faux", model: "fixture" } };
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird], startChannels(context) { ctx = context; } });
  const results: string[] = [];
  const release = latch();
  const askAgent = (agent: string) => ({ tool: "ask_agent", args: { action: "start", agent, message: "How many crates?" } });
  try {
    const hidden = await gateway.request("alice", "/api/admin/forks/bird/visibility", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ public: false }),
    });
    expect(hidden.status).toBe(200);
    route(gateway, async (last) => {
      if (last.includes("How many crates?") && !last.includes("toolResult")) { await release.promise; return "Seven pear crates."; }
      if (last.includes("Reports from the agents")) return "Scout counted seven.";
      if (last.includes("Count the pear crates.")) return askAgent("bird");
      results.push(last);
      if (last.includes("No agent")) return { ...askAgent("scout"), args: { ...askAgent("scout").args, mode: "async" } };
      return "I asked Scout.";
    });
    const admin = await gateway.socket("alice");
    const member = await gateway.socket("bob");
    const changes = (client: typeof admin) => client.events.filter((event) => event.type === "agent_run_changed");
    const pending = ctx.runJobTick!({ ...tick, owner: undefined, team: true, signal: new AbortController().signal });
    const teamRunStatuses = async () => (await (await gateway.request("alice", "/api/agents/pilot/team-runs")).json() as
      { parents: { children: { key: string; status: string }[] }[] }).parents.flatMap((parent) => parent.children.map((child) => child.status));
    await vi.waitFor(() => expect(results).toHaveLength(2), { timeout: 20_000 });
    expect(await teamRunStatuses()).toEqual(["running"]);
    const teamFeed = async () => await (await gateway.request("alice", `/api/agents/pilot/team-runs/feed?run=${encodeURIComponent(key)}`)).json() as { run?: { status?: string } };
    expect((await teamFeed()).run).toMatchObject({ name: "Orchard inventory", surface: "job", startedAt: expect.any(Number) });
    expect((await teamFeed()).run).not.toHaveProperty("status");
    release.resolve();
    const result = await pending;
    expect((await teamFeed()).run).toMatchObject({ status: "done" });
    await vi.waitFor(() => expect(changes(admin).length).toBeGreaterThan(0));
    expect(changes(member)).toEqual([]);

    expect(result).toMatchObject({ status: "done", result: { payloads: [{ text: "Scout counted seven." }] } });
    expect(results[0]).toContain('No agent \\"bird\\"');
    const path = `/api/agents/pilot/agent-runs?conversation=${encodeURIComponent(key)}`;
    const listed = await (await gateway.request("alice", path)).json() as { items: AgentRun[] };
    expect(listed.items).toMatchObject([{ agentId: "scout", status: "done", origin: { source: { kind: "job", team: true } } }]);
    expect((await gateway.request("alice", `/api/agents/pilot/agent-runs/${listed.items[0]!.id}`)).status).toBe(200);
    expect(await (await gateway.request("bob", path)).json()).toMatchObject({ items: [] });
    const page = async (user: "alice" | "bob", query = "") => await (await gateway.request(user, "/api/agent-conversations" + query)).json();
    expect(await page("alice")).toMatchObject({ counts: { conversations: 0 }, items: [{ title: "Orchard inventory", origin: { source: { team: true } } }] });
    expect(await page("alice", "?q=orchard")).toMatchObject({ items: [{ title: "Orchard inventory" }] });
    expect(await page("bob")).toMatchObject({ items: [], running: [] });
    expect((await gateway.request("bob", `/api/agents/pilot/agent-runs/${listed.items[0]!.id}`)).status).toBe(404);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("keeps a webhook call running until the final answer", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ additionalAgents: [scout], startChannels(context) { ctx = context; } });
  const release = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("How many crates?")) { await release.promise; return "Seven pear crates."; }
      if (last.includes("Reports from the agents")) return "Scout counted seven.";
      if (last.includes("Deploy failed.")) return ask("async");
      return "I asked Scout.";
    });
    const admission = await ctx.submitWebhookInput!({ agentId: "pilot", owner: "local", name: "deploy-failed", requestId: "one", text: "Deploy failed." });
    if (admission.status !== "admitted" || !admission.settled) throw new Error("The webhook was not admitted.");
    let outcome: string | undefined;
    const settled = admission.settled.then((value) => { outcome = value; });
    await vi.waitFor(() => expect(gateway.callCount()).toBe(3), { timeout: 20_000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(outcome).toBeUndefined();
    const runFeed = async () => await (await gateway.request("local", `/api/agents/pilot/feed?run=${encodeURIComponent(admission.run!)}`)).json() as { run: { name: string; status?: string } };
    expect((await runFeed()).run).not.toHaveProperty("status");
    release.resolve();
    await settled;
    expect(outcome).toBe("done");
    expect((await runFeed()).run).toMatchObject({ name: "deploy-failed", status: "done" });
    await vi.waitFor(async () => expect(await digests(gateway)).toMatchObject([
      { surface: "webhook", name: "deploy-failed", status: "done", text: "Scout counted seven." },
    ]));
    const response = await gateway.request("local", `/api/agents/pilot/agent-runs?conversation=${encodeURIComponent(admission.run!)}`);
    expect((await response.json() as { items: AgentRun[] }).items).toMatchObject([
      { origin: { source: { run: admission.run, name: "deploy-failed", kind: "webhook" }, title: "Deploy failed." } },
    ]);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("fails a job whose report cannot be delivered, and does not leave it running", async () => {
  const { gateway, run } = await jobGateway();
  const release = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("How many crates?")) { await release.promise; return "Seven pear crates."; }
      if (last.includes("Count the pear crates.")) return ask("async");
      return "I asked Scout.";
    });
    const rejected = expect(run()).rejects.toThrow("could not be delivered");
    await vi.waitFor(() => expect(gateway.callCount()).toBe(3), { timeout: 20_000 });
    const off = await gateway.request("local", "/api/me/durable-mode", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }),
    });
    expect(off.status).toBe(200);
    release.resolve();
    await rejected;
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("sends one notification and one digest for a scheduled job with two async calls", async () => {
  const bird = { id: "bird", model: { provider: "faux", model: "fixture" } };
  const posts: string[] = [];
  const gateway = await startDurableTestGateway({
    additionalAgents: [scout, bird],
    extraConfig: { enableCronMonitoring: true },
    async fixtureExtensions() {
      const { schedulerExtension } = await import("@mage/extension-scheduler");
      const { api } = await import("./api.core.js");
      schedulerExtension.registerRoutes(api);
      return [schedulerExtension];
    },
    async startChannels(ctx) {
      const { schedulerExtension } = await import("@mage/extension-scheduler");
      ctx.registerDeliverySink("fixture", async ({ text }) => { posts.push(text); });
      await schedulerExtension.start(ctx);
      return () => schedulerExtension.stop();
    },
  });
  const release = latch();
  const start = (agent: string) => ({ tool: "ask_agent", args: { action: "start", agent, message: "How many crates?", mode: "async" } });
  try {
    route(gateway, async (last) => {
      if (last.includes("How many crates?") && !last.includes("toolResult")) { await release.promise; return "Seven pear crates."; }
      if (last.includes("Reports from the agents")) return "Both counted seven.";
      if (last.includes("Count the pear crates.")) return start("scout");
      // The first tool result names only the first run.
      if (last.includes("scout")) return start("bird");
      return "I asked both.";
    });
    const created = await gateway.request("local", "/api/schedules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: "pilot", name: "Orchard sweep", schedule: { cron: "0 0 * * *", tz: "UTC" },
        payload: { message: "Count the pear crates." }, deliver: [{ target: "fixture", channel: "orchard" }] }),
    });
    const schedule = "/api/schedules/pilot/" + (await created.json()).id;
    expect((await gateway.request("local", schedule + "/run", { method: "POST" })).status).toBe(202);
    await vi.waitFor(() => expect(gateway.callCount()).toBe(5), { timeout: 20_000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(posts).toEqual([]);
    release.resolve();
    await vi.waitFor(() => expect(posts).toEqual(["Both counted seven."]), { timeout: 20_000 });
    await vi.waitFor(async () => expect(await digests(gateway)).toMatchObject([{ status: "done", text: "Both counted seven." }]));
    await gateway.restart();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(posts).toEqual(["Both counted seven."]);
    expect(await digests(gateway)).toHaveLength(1);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("keeps the runs of one team job from another team job of the same agent", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout], startChannels(context) { ctx = context; } });
  const results: string[] = [];
  let firstRun = "";
  try {
    route(gateway, (last) => {
      if (last.includes("How many crates?") && !last.includes("toolResult")) return "Seven pear crates.";
      if (last.includes("Count the pear crates.")) return ask("sync");
      if (last.includes("Spy on the orchard.")) return { tool: "ask_agent", args: { action: "list" } as Record<string, string> };
      results.push(last);
      if (last.includes("items") && firstRun && results.filter((text) => text.includes(firstRun)).length === 0) {
        return { tool: "ask_agent", args: { action: "status", runId: firstRun } };
      }
      return "Done.";
    });
    const job = { ...tick, owner: undefined, team: true as const };
    await ctx.runJobTick!({ ...job, signal: new AbortController().signal });
    firstRun = /runId\\+":\\+"([0-9a-f-]+)/.exec(results[0]!)![1]!;
    results.length = 0;
    await ctx.runJobTick!({ ...job, jobId: "spy", prompt: "Spy on the orchard.", signal: new AbortController().signal });
    expect(results[0]).not.toContain(firstRun);
    expect(results[1]).not.toContain("Seven pear crates.");
  } finally {
    await gateway.close();
  }
}, 40_000);

it("gives an admin without access to the asked agent no event and no trace of it", async () => {
  let ctx!: ExtensionContext;
  const bird = { id: "bird", model: { provider: "faux", model: "fixture" } };
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird], startChannels(context) { ctx = context; } });
  const release = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Watch the sky.")) { await release.promise; return "Clear sky."; }
      if (last.includes("How many crates?") && !last.includes("toolResult")) {
        return { tool: "ask_agent", args: { action: "start", agent: "bird", message: "Watch the sky." } };
      }
      if (last.includes("Count the pear crates.")) return ask("sync");
      return "Seven pear crates.";
    });
    const admin = await gateway.socket("alice");
    const changes = () => admin.events.filter((event) => event.type === "agent_run_changed") as { agentId: string; runId: string }[];
    const pending = ctx.runJobTick!({ ...tick, owner: undefined, team: true, signal: new AbortController().signal });
    await vi.waitFor(() => expect(changes().some((event) => event.agentId === "bird")).toBe(true), { timeout: 20_000 });
    const hiddenRun = changes().find((event) => event.agentId === "bird")!.runId;
    await vi.waitFor(() => expect(gateway.callCount()).toBe(3), { timeout: 20_000 });
    const hidden = await gateway.request("alice", "/api/admin/forks/bird/visibility", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ public: false }),
    });
    expect(hidden.status).toBe(200);
    // The first account is a superadmin, who can use each agent.
    const multiUser = await import("@mage/extension-multi-user");
    multiUser.getMultiUserRuntime()!.db.prepare("UPDATE user SET role = 'admin' WHERE email = ?").run("alice@example.test");
    await new Promise((resolve) => setTimeout(resolve, 200));
    const seen = changes().length;
    release.resolve();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(changes().slice(seen).map((event) => event.runId)).not.toContain(hiddenRun);
    const path = `/api/agents/pilot/agent-runs?conversation=${encodeURIComponent(key)}`;
    const listed = await (await gateway.request("alice", path)).json() as { items: AgentRun[] };
    expect(listed.items).toMatchObject([{ agentId: "scout" }]);
    expect(JSON.stringify(listed)).not.toContain(hiddenRun);
    const detail = await (await gateway.request("alice", `/api/agents/pilot/agent-runs/${listed.items[0]!.id}`)).json() as AgentRun;
    expect(detail.waits.flatMap((wait) => wait.runIds)).toEqual([]);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("fails a run whose report from below cannot be delivered, and tells the job", async () => {
  const bird = { id: "bird", model: { provider: "faux", model: "fixture" } };
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird], startChannels(context) { ctx = context; } });
  const release = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Watch the sky.")) { await release.promise; return "Clear sky."; }
      if (last.includes("How many crates?")) return { tool: "ask_agent", args: { action: "start", agent: "bird", message: "Watch the sky.", mode: "async" } };
      if (last.includes("Reports from the agents")) return "Scout could not count.";
      if (last.includes("Count the pear crates.")) return ask("async");
      return "I asked.";
    });
    const pending = ctx.runJobTick!({ ...tick, owner: gateway.accountId("bob"), signal: new AbortController().signal });
    await vi.waitFor(() => expect(gateway.callCount()).toBe(5), { timeout: 20_000 });
    const hidden = await gateway.request("alice", "/api/admin/forks/scout/visibility", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ public: false }),
    });
    expect(hidden.status).toBe(200);
    release.resolve();
    expect(await pending).toMatchObject({ result: { payloads: [{ text: "Scout could not count." }] } });
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 15_000);

it("does not wake an asked agent that the team lost while it waited", async () => {
  const bird = { id: "bird", model: { provider: "faux", model: "fixture" } };
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird], startChannels(context) { ctx = context; } });
  const release = latch();
  let woken = 0;
  try {
    route(gateway, async (last) => {
      if (last.includes("Watch the sky.")) { await release.promise; return "Clear sky."; }
      if (last.includes("Reports from the agents")) { if (last.includes("How many crates?")) woken += 1; return "Scout could not count."; }
      if (last.includes("How many crates?")) return { tool: "ask_agent", args: { action: "start", agent: "bird", message: "Watch the sky.", mode: "async" } };
      if (last.includes("Count the pear crates.")) return ask("async");
      return "I asked.";
    });
    const pending = ctx.runJobTick!({ ...tick, owner: undefined, team: true, signal: new AbortController().signal });
    await vi.waitFor(() => expect(gateway.callCount()).toBe(5), { timeout: 20_000 });
    const hidden = await gateway.request("alice", "/api/admin/forks/scout/visibility", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ public: false }),
    });
    expect(hidden.status).toBe(200);
    release.resolve();
    expect(await pending).toMatchObject({ result: { payloads: [{ text: "Scout could not count." }] } });
    expect(woken).toBe(0);
    // The first account is a superadmin, who can use each agent. An admin without one sees no hidden report.
    const reports = async () => (await (await gateway.request("alice", `/api/agents/pilot/team-runs/feed?run=${encodeURIComponent(key)}`))
      .json() as FeedWindow).items.filter((item) => item.role === "event" && item.kind === "agent-reports");
    expect(await reports()).toHaveLength(1);
    const multiUser = await import("@mage/extension-multi-user");
    multiUser.getMultiUserRuntime()!.db.prepare("UPDATE user SET role = 'admin' WHERE email = ?").run("alice@example.test");
    expect(await reports()).toEqual([]);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 15_000);

it("keeps a stop that a restart follows at once: one digest says stopped", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ additionalAgents: [scout], startChannels(context) { ctx = context; } });
  const release = latch();
  const rule = async (last: string) => {
    if (last.includes("How many crates?")) { await release.promise; return "Seven pear crates."; }
    if (last.includes("Count the pear crates.")) return ask("async");
    return "I asked Scout.";
  };
  try {
    route(gateway, rule);
    const controller = new AbortController();
    void ctx.runJobTick!({ ...tick, signal: controller.signal }).catch(() => {});
    await vi.waitFor(() => expect(gateway.callCount()).toBe(3), { timeout: 20_000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    controller.abort("Thinh");
    await gateway.restart();
    release.resolve();
    route(gateway, rule);
    await vi.waitFor(async () => expect(await digests(gateway)).toMatchObject([{ status: "aborted", run: key }]), { timeout: 10_000 });
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 30_000);
