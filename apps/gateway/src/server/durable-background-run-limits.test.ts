import type { AgentRun, FeedWindow } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

const faux = { provider: "faux", model: "fixture" };
type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type Answer = string | { tool: string; args: Record<string, string> };

const ask = (agent: string, message: string, mode: "sync" | "async") => ({ tool: "ask_agent", args: { action: "start", agent, message, mode } });

/** One answer rule for all conversations. An answer of `null` stays open until the caller aborts it. */
function route(gateway: Gateway, rule: (last: string) => Answer | null | Promise<Answer | null>) {
  gateway.script(...Array.from({ length: 30 }, () => (_model: string, signal: AbortSignal | undefined, request: { messages: { role: string }[] }) => {
    const aborted = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const answer = Promise.resolve(rule(JSON.stringify(request.messages.filter((message) => message.role !== "system").at(-1))));
    return Promise.race([answer.then((value) => value ?? aborted), aborted]);
  }));
}

async function scheduledJob(timeoutMs?: number) {
  const gateway = await startDurableTestGateway({
    additionalAgents: [{ id: "scout", model: faux }, { id: "bird", model: faux }],
    extraConfig: { enableCronMonitoring: true, localUser: { name: "Sam" } },
    async fixtureExtensions() {
      const { schedulerExtension } = await import("@mage/extension-scheduler");
      const { api } = await import("./api.core.js");
      schedulerExtension.registerRoutes(api);
      return [schedulerExtension];
    },
    async startChannels(ctx) {
      const { schedulerExtension } = await import("@mage/extension-scheduler");
      await schedulerExtension.start(ctx);
      return () => schedulerExtension.stop();
    },
  });
  const created = await gateway.request("local", "/api/schedules", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentId: "pilot", name: "Orchard sweep", schedule: { cron: "0 0 * * *", tz: "UTC" },
      payload: { message: "Count the pear crates." }, ...(timeoutMs && { timeoutMs }) }),
  });
  const path = "/api/schedules/pilot/" + (await created.json() as { id: string }).id;
  const json = async <T>(url: string) => await (await gateway.request("local", url)).json() as T;
  return {
    gateway,
    start: async () => expect((await gateway.request("local", path + "/run", { method: "POST" })).status).toBe(202),
    stop: async () => await (await gateway.request("local", path + "/stop", { method: "POST" })).json() as { status: string },
    history: async () => (await json<{ runs: { status: string; error?: string }[] }>(path + "/runs")).runs,
    agentRuns: async (agent: string) => (await json<{ items: AgentRun[] }>(`/api/agents/${agent}/agent-runs`)).items.filter((run) => run.agentId === agent),
    digests: async () => (await json<FeedWindow>("/api/agents/pilot/feed")).items.filter((item) => item.role === "event" && item.kind === "background"),
  };
}

const cases = [
  { end: "limit", moment: "waits" }, { end: "limit", moment: "has a live turn" },
  { end: "stop", moment: "waits" }, { end: "stop", moment: "has a live turn" },
] as const;

it.each(cases)("ends a job by $end while it $moment, with all runs two levels down", async ({ end, moment }) => {
  const job = await scheduledJob(end === "limit" ? 6_000 : undefined);
  const { gateway } = job;
  let reports = 0;
  let turnIsLive = false;
  try {
    route(gateway, (last) => {
      if (last.includes("Watch the sky.")) return null;
      if (last.includes("Reports from the agents")) { reports += 1; return "Woken."; }
      if (last.includes("How many crates?")) return ask("bird", "Watch the sky.", "sync");
      if (last.includes("Count the pear crates.")) return ask("scout", "How many crates?", "async");
      if (moment === "waits") return "I asked Scout.";
      turnIsLive = true;
      return null;
    });
    await job.start();
    await vi.waitFor(() => expect(gateway.callCount()).toBe(4), { timeout: 5_000 });
    expect(turnIsLive).toBe(moment === "has a live turn");
    expect(await job.agentRuns("bird")).toMatchObject([{ status: "working" }]);
    if (end === "stop") expect(await job.stop()).toEqual({ status: "stopped" });

    const error = end === "limit" ? "Job timed out after 6000ms" : "Stopped by Sam";
    const stoppedBy = end === "limit" ? "the time limit of the job" : "Sam";
    await vi.waitFor(async () => expect(await job.history()).toMatchObject([{ status: "error", error }]), { timeout: 15_000 });
    await vi.waitFor(async () => {
      expect(await job.agentRuns("scout")).toMatchObject([{ status: "stopped", stoppedBy }]);
      expect(await job.agentRuns("bird")).toMatchObject([{ status: "stopped", stoppedBy }]);
    });
    await vi.waitFor(async () => expect(await job.digests()).toMatchObject([{ status: "aborted" }]));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(reports).toBe(0);
    expect(gateway.callCount()).toBe(4);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("starts no turn when Stop comes at the same moment as the last report", async () => {
  const job = await scheduledJob();
  const { gateway } = job;
  let reports = 0;
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  try {
    route(gateway, async (last) => {
      if (last.includes("How many crates?")) { await released; return "Seven pear crates."; }
      if (last.includes("Reports from the agents")) { reports += 1; return "Woken."; }
      if (last.includes("Count the pear crates.")) return ask("scout", "How many crates?", "async");
      return "I asked Scout.";
    });
    await job.start();
    await vi.waitFor(() => expect(gateway.callCount()).toBe(3), { timeout: 10_000 });
    release();
    expect(await job.stop()).toEqual({ status: "stopped" });
    await vi.waitFor(async () => expect(await job.history()).toMatchObject([{ status: "error", error: "Stopped by Sam" }]));
    await vi.waitFor(async () => expect(await job.digests()).toMatchObject([{ status: "aborted" }]));
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(reports).toBe(0);
    expect(await job.digests()).toHaveLength(1);
  } finally {
    release();
    await gateway.close();
  }
}, 40_000);
