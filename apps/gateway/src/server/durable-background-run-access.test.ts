import type { AgentRun, Extension, ExtensionAgentToolContext, ExtensionContext, FeedWindow, JobTickInput } from "@mage/shared";
import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { linkedGateways } from "../test-utils/linked-rooms.js";

const faux = { provider: "faux", model: "fixture" };
type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type Answer = Extract<Parameters<Gateway["script"]>[number], string | { tool: string }>;

const tick = {
  agentId: "pilot", jobId: "orchard", jobName: "Orchard inventory", tickTime: 1_790_000_000_000,
  prompt: "Count the pear crates.", schedule: { cron: "15 10 * * 1-5", tz: "Europe/Paris" },
} satisfies Omit<JobTickInput, "signal" | "owner" | "team">;
const key = "job:orchard:1790000000000";

const ask = (agent: string, message = "How many crates?", mode = "sync") => ({ tool: "ask_agent", args: { action: "start", agent, message, mode } });

/** One answer rule for all conversations. */
function route(gateway: Pick<Gateway, "script">, rule: (last: string) => Answer | Promise<Answer>) {
  gateway.script(...Array.from({ length: 30 }, () => (_model: string, signal: AbortSignal | undefined, request: { messages: { role: string }[] }) => {
    const aborted = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    return Promise.race([Promise.resolve(rule(JSON.stringify(request.messages.filter((message) => message.role !== "system").at(-1)))), aborted]);
  }));
}

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

const patch = async (gateway: Gateway, method: string, path: string, body: unknown) => {
  const response = await gateway.request("alice", path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(response.status).toBeLessThan(300);
  return response;
};

/** Makes each agent private and gives it the named teams. */
async function teams(gateway: Gateway, agents: Record<string, string[]>) {
  const ids = new Map<string, string>();
  for (const name of new Set(Object.values(agents).flat())) {
    const created = await (await patch(gateway, "POST", "/api/admin/teams", { name })).json() as { id?: string; team?: { id: string } };
    ids.set(name, (created.id ?? created.team?.id)!);
  }
  const assign = (agent: string, names: string[]) =>
    patch(gateway, "PUT", `/api/admin/forks/${agent}/teams`, { mode: "list", teamIds: names.map((name) => ids.get(name)) });
  for (const [agent, names] of Object.entries(agents)) {
    await assign(agent, names);
    await patch(gateway, "PATCH", `/api/admin/forks/${agent}/visibility`, { public: false });
  }
  return assign;
}

it("lets a team job ask a shared-team agent only, also through an asked agent that is in both teams, with team credentials", async () => {
  const uses: { token?: string; context: ExtensionAgentToolContext }[] = [];
  const orchard: Extension = {
    id: "orchard", displayName: "Orchard fixture", description: "", dependencies: [], routePrefixes: [],
    requiredSecrets: ["apiToken"], configSchema: z.object({ apiToken: z.string().optional() }),
    validateConfig: () => ({ valid: true, errors: [] }), registerRoutes() {}, async start() {}, async stop() {}, capabilities: () => [],
    getAgentTools(_agent, hook) {
      const token = (hook?.config.extensions?.orchard as { apiToken?: string } | undefined)?.apiToken;
      return [{ name: "orchard_inventory", description: "Read the shared inventory.", parameters: { type: "object" },
        async execute(_args, context) { uses.push({ token, context }); return "Seven in stock."; } }];
    },
  };
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    multiUser: true, fixtureExtensions: [orchard], startChannels(context) { ctx = context; },
    additionalAgents: [{ id: "scout", model: faux, extraYaml: "toolDeferral: { enabled: false }\nextensions: { orchard: { enabled: true, apiToken: fixture-team } }\n" }, { id: "bird", model: faux }],
  });
  const results: string[] = [];
  try {
    await teams(gateway, { pilot: ["red"], scout: ["red", "blue"], bird: ["blue"] });
    route(gateway, (last) => {
      if (last.includes("Count the pear crates.")) return ask("bird");
      if (last.includes("How many crates?") && !last.includes("toolResult")) return { tool: "orchard_inventory", args: {} };
      if (last.includes("Seven in stock.") && !last.includes("Scout counted")) return ask("bird", "Watch the sky.");
      results.push(last);
      if (results.length === 1) return ask("scout");
      if (results.length === 2) return "Scout counted seven.";
      return "Done.";
    });
    const result = await ctx.runJobTick!({ ...tick, team: true, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: "done" });
    // The job, then the asked agent that is in both teams.
    expect(results[0]).toContain('No agent \\"bird\\"');
    expect(results[1]).toContain('No agent \\"bird\\"');
    expect(results[2]).toContain("Scout counted seven.");
    expect(uses).toHaveLength(1);
    expect(uses[0]!.token).toBe("fixture-team");
    for (const user of ["alice", "bob"] as const) expect(JSON.stringify(uses[0]!.context)).not.toContain(gateway.accountId(user));
  } finally {
    await gateway.close();
  }
}, 40_000);

it("refuses an agent that left the team between two calls of one job", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [{ id: "scout", model: faux }], startChannels(context) { ctx = context; } });
  const release = latch();
  const results: string[] = [];
  try {
    const assign = await teams(gateway, { pilot: ["red"], scout: ["red"] });
    route(gateway, async (last) => {
      if (last.includes("How many crates?") && !last.includes("toolResult")) return "Seven pear crates.";
      if (last.includes("Count the pear crates.")) return ask("scout");
      results.push(last);
      if (results.length > 1) return "Done.";
      await release.promise;
      return ask("scout");
    });
    const pending = ctx.runJobTick!({ ...tick, team: true, signal: new AbortController().signal });
    await vi.waitFor(() => expect(results).toHaveLength(1), { timeout: 20_000 });
    expect(results[0]).toContain("Seven pear crates.");
    await assign("scout", []);
    release.resolve();
    await pending;
    expect(results[1]).toContain('No agent \\"scout\\"');
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("refuses a linked agent to a team job, connected and offline, with the same error", async () => {
  let ctx!: ExtensionContext;
  const linked = await linkedGateways({ switchable: true, lends: false, startChannels(context) { ctx = context; } });
  const { hub, desktop } = linked;
  const results: string[] = [];
  try {
    await vi.waitFor(async () => expect(JSON.stringify(await (await hub.request("alice", "/api/agents/iris/askable-agents")).json()))
      .toContain("scout@orchard-desktop"), { timeout: 20_000 });
    route(hub, (last) => {
      if (last.includes("Count the pear crates.")) return ask("scout@orchard-desktop");
      results.push(last);
      return "Done.";
    });
    const run = (tickTime: number) => ctx.runJobTick!({ ...tick, agentId: "iris", tickTime, team: true, signal: new AbortController().signal });
    await run(1);
    linked.transport!.setOnline(false);
    await run(2);
    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result).toContain('No agent \\"scout@orchard-desktop\\"');
      expect(result).not.toContain("offline");
    }
  } finally {
    await desktop.close();
    linked.transport?.close();
    await hub.close();
  }
}, 90_000);

it("shows a team run to nobody but an admin who can use the job agent: list, counts, search, filter, detail, Stop and events", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [{ id: "scout", model: faux }], startChannels(context) { ctx = context; } });
  const release = latch();
  try {
    await teams(gateway, { pilot: ["red"], scout: ["red"] });
    // Carol is an admin without access to the job agent. Bob is a member, as is a job creator without the admin role.
    const multiUser = await import("@mage/extension-multi-user");
    multiUser.getMultiUserRuntime()!.db.prepare("UPDATE user SET role = 'admin' WHERE email = ?").run("carol@example.test");
    expect((await gateway.request("carol", "/api/me/durable-mode", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true }),
    })).status).toBe(200);
    route(gateway, async (last) => {
      if (last.includes("How many crates?")) { await release.promise; return "Seven pear crates."; }
      if (last.includes("Count the pear crates.")) return ask("scout");
      return "Done.";
    });
    const sockets = { alice: await gateway.socket("alice"), bob: await gateway.socket("bob"), carol: await gateway.socket("carol") };
    const changes = (user: keyof typeof sockets) => sockets[user].events.filter((event) => event.type === "agent_run_changed");
    const pending = ctx.runJobTick!({ ...tick, team: true, signal: new AbortController().signal });
    await vi.waitFor(() => expect(gateway.callCount()).toBe(2), { timeout: 20_000 });
    const get = async (user: keyof typeof sockets, path: string) => await (await gateway.request(user, path)).json() as
      { items: AgentRun[]; counts: { working: number; conversations: number }; running: unknown[] };
    const list = `/api/agents/pilot/agent-runs?conversation=${encodeURIComponent(key)}`;
    const id = (await get("alice", list)).items[0]!.id;
    const views = ["/api/agent-conversations", "/api/agent-conversations?q=orchard", "/api/agent-conversations?agent=scout"];
    for (const view of views) expect((await get("alice", view)).running).toHaveLength(1);
    const [conversation] = (await get("alice", views[0]!)).running as { id: string }[];
    const page = `/api/agent-conversations/${conversation!.id}`;
    const opened = await gateway.request("alice", page);
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({ origin: { source: { team: true } }, first: { status: "waiting" } });
    expect((await (await gateway.request("alice", `${page}/first`)).json() as { steps: { items: unknown[] } }).steps.items).not.toEqual([]);
    for (const user of ["bob", "carol"] as const) {
      expect((await gateway.request(user, page)).status).toBe(404);
      expect((await gateway.request(user, `${page}/stop`, { method: "POST" })).status).toBe(404);
    }
    for (const user of ["bob", "carol"] as const) {
      expect((await get(user, list)).items ?? []).toEqual([]);
      for (const view of views) expect(await get(user, view)).toMatchObject({ counts: { conversations: 0, agents: 0 }, items: [], running: [] });
      expect((await gateway.request(user, `/api/agents/pilot/agent-runs/${id}`)).status).toBeGreaterThanOrEqual(403);
      expect((await gateway.request(user, `/api/agents/pilot/agent-runs/${id}/stop`, { method: "POST" })).status).toBeGreaterThanOrEqual(403);
    }
    await vi.waitFor(() => expect(changes("alice").length).toBeGreaterThan(0));
    expect((await gateway.request("alice", `/api/agents/pilot/agent-runs/${id}`)).status).toBe(200);
    expect((await gateway.request("alice", `/api/agents/pilot/agent-runs/${id}/stop`, { method: "POST" })).status).toBe(200);
    release.resolve();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(changes("bob")).toEqual([]);
    expect(changes("carol")).toEqual([]);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("fails a waiting job and stops the run below when its owner loses access", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [{ id: "scout", model: faux }], startChannels(context) { ctx = context; } });
  const release = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("How many crates?")) { await release.promise; return "Seven pear crates."; }
      if (last.includes("Count the pear crates.")) return ask("scout", "How many crates?", "async");
      return "I asked Scout.";
    });
    const rejected = expect(ctx.runJobTick!({ ...tick, owner: gateway.accountId("bob"), signal: new AbortController().signal }))
      .rejects.toThrow("could not be delivered");
    await vi.waitFor(() => expect(gateway.callCount()).toBe(3), { timeout: 20_000 });
    await patch(gateway, "PATCH", "/api/admin/forks/pilot/visibility", { public: false });
    release.resolve();
    await rejected;
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

async function webhookGateway() {
  let ctx!: ExtensionContext;
  let secret!: string;
  const gateway = await startDurableTestGateway({
    additionalAgents: [{ id: "scout", model: faux }],
    extraYaml: 'webhooks:\n  deploy-failed:\n    prompt: "Deploy failed."',
    async fixtureExtensions() {
      const { webhooksExtension } = await import("@mage/extension-webhooks");
      const { api } = await import("./api.core.js");
      webhooksExtension.registerRoutes(api);
      return [webhooksExtension];
    },
    async startChannels(context) {
      ctx = context;
      const { webhooksExtension, ensureWebhookSecrets, webhookSecretKey } = await import("@mage/extension-webhooks");
      secret = ensureWebhookSecrets(context.getDataDir(), context.getAgents()).secrets[webhookSecretKey("pilot", "deploy-failed")]!;
      await webhooksExtension.start({ ...context, logger: { ...context.logger, info() {} } });
      return () => webhooksExtension.stop();
    },
  });
  return {
    gateway,
    ctx: () => ctx,
    hook: () => gateway.request("local", `/hooks/pilot/deploy-failed/${secret}`, { method: "POST", body: "red build" }),
    calls: async () => JSON.stringify(await (await gateway.request("local", "/api/agents/pilot/webhooks/deploy-failed/calls")).json()),
    agentRuns: async () => (await (await gateway.request("local", "/api/agents/pilot/agent-runs")).json() as { items: AgentRun[] }).items,
  };
}

it("keeps a webhook call with a sync ask_agent running until the final answer, and keeps its source label", async () => {
  const hooks = await webhookGateway();
  const { gateway } = hooks;
  const release = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("How many crates?") && !last.includes("toolResult")) { await release.promise; return "Seven pear crates."; }
      if (last.includes("Deploy failed.")) return ask("scout");
      return "Scout counted seven.";
    });
    expect((await hooks.hook()).status).toBeLessThan(300);
    await vi.waitFor(() => expect(gateway.callCount()).toBe(2), { timeout: 20_000 });
    expect(await hooks.calls()).toContain('"outcome":"running"');
    release.resolve();
    await vi.waitFor(async () => expect(await hooks.calls()).toContain('"outcome":"done"'), { timeout: 20_000 });
    await gateway.configure("fixture", "");
    expect(await hooks.agentRuns()).toMatchObject([{ origin: { source: { kind: "webhook", name: "deploy-failed" } } }]);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("leaves no webhook call running after a restart during the wait", async () => {
  const hooks = await webhookGateway();
  const { gateway } = hooks;
  const release = latch();
  const rule = async (last: string) => {
    if (last.includes("How many crates?") && !last.includes("toolResult")) { await release.promise; return "Seven pear crates."; }
    if (last.includes("Deploy failed.")) return ask("scout", "How many crates?", "async");
    return "Scout counted seven.";
  };
  try {
    route(gateway, rule);
    expect((await hooks.hook()).status).toBeLessThan(300);
    await vi.waitFor(() => expect(gateway.callCount()).toBe(3), { timeout: 20_000 });
    await gateway.restart();
    release.resolve();
    route(gateway, rule);
    expect(await hooks.calls()).not.toContain('"outcome":"running"');
    await vi.waitFor(async () => expect((await (await gateway.request("local", "/api/agents/pilot/feed")).json() as FeedWindow).items
      .filter((item) => item.role === "event" && item.kind === "background")).toMatchObject([{ surface: "webhook", status: "done" }]), { timeout: 20_000 });
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it.each(["during a sync wait", "between the report and the final answer"])("marks a job interrupted after a restart %s, with one digest and one final answer", async (moment) => {
  const posts: string[] = [];
  const gateway = await startDurableTestGateway({
    additionalAgents: [{ id: "scout", model: faux }], extraConfig: { enableCronMonitoring: true },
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
  const sync = moment === "during a sync wait";
  const release = latch();
  let restarted = false;
  let held = false;
  const rule = async (last: string) => {
    if (!sync && last.includes("Reports from the agents")) {
      held = true;
      if (!restarted) await release.promise;
      return "Scout counted seven.";
    }
    if (last.includes("How many crates?") && !last.includes("toolResult")) {
      if (sync) await release.promise;
      return "Seven pear crates.";
    }
    if (last.includes("Count the pear crates.")) return ask("scout", "How many crates?", sync ? "sync" : "async");
    return sync ? "Scout counted seven." : "I asked Scout.";
  };
  try {
    route(gateway, rule);
    const created = await gateway.request("local", "/api/schedules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: "pilot", name: "Orchard sweep", schedule: { cron: "0 0 * * *", tz: "UTC" },
        payload: { message: "Count the pear crates." }, deliver: [{ target: "fixture", channel: "orchard" }] }),
    });
    const path = "/api/schedules/pilot/" + (await created.json() as { id: string }).id;
    expect((await gateway.request("local", path + "/run", { method: "POST" })).status).toBe(202);
    await vi.waitFor(() => expect(sync ? gateway.callCount() === 2 : held).toBe(true), { timeout: 20_000 });
    restarted = true;
    await gateway.restart();
    release.resolve();
    route(gateway, rule);
    const digests = async () => (await (await gateway.request("local", "/api/agents/pilot/feed")).json() as FeedWindow).items
      .filter((item) => item.role === "event" && item.kind === "background");
    await vi.waitFor(async () => expect(await digests()).toMatchObject([{ status: "done", text: "Scout counted seven." }]), { timeout: 25_000 });
    const history = await (await gateway.request("local", path + "/runs")).json() as { runs: { status: string; error?: string }[] };
    expect(posts).toEqual([]);
    expect(history.runs).toHaveLength(1);
    expect(JSON.stringify(history.runs)).toContain("nterrupted");
    await gateway.request("local", path, { method: "DELETE" });
    const runs = await (await gateway.request("local", "/api/agents/pilot/agent-runs")).json() as { items: AgentRun[] };
    expect(runs.items.length).toBeGreaterThan(0);
    for (const run of runs.items) expect(run).toMatchObject({ status: "done", origin: { source: { kind: "job", name: "Orchard sweep" } } });
    expect(posts).toEqual([]);
    expect(await digests()).toHaveLength(1);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 60_000);

it("sends no file from or to a team run, and says so", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [{ id: "scout", model: faux }], startChannels(context) { ctx = context; } });
  const results: string[] = [];
  try {
    await teams(gateway, { pilot: ["red"], scout: ["red"] });
    await fs.writeFile(path.join(gateway.home, "agents", "pilot", "list.md"), "rooms");
    route(gateway, (last): Answer => {
      if (last.includes("Count the pear crates.")) return { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Check the list.", files: ["list.md"] } };
      if (last.includes("Check the list.") && !last.includes("toolResult")) return { tool: "send_file", args: { path: "result.md" } };
      results.push(last);
      return results.length === 1 ? ask("scout", "Check the list.") : "Done.";
    });
    await ctx.runJobTick!({ ...tick, team: true, signal: new AbortController().signal });
    expect(results[0]).toContain("Files can't be attached here.");
    expect(results[1]).toContain("Files can't be attached here.");
  } finally {
    await gateway.close();
  }
}, 40_000);
