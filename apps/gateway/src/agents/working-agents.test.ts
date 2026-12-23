import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { Harness } from "@earendil-works/pi-durable";
import { GatewayConfigSchema, type AgentRuntime, type ExtensionContext } from "@mage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { runtimeFixture } from "../test-utils/durable-runtime.js";

let home: string;
const original = process.env.MAGE_HOME;

const testConfig = () =>
  GatewayConfigSchema.parse({
    version: 3,
    agents: [
      { id: "pif", name: "Pif", workspace: home, model: { provider: "openai", model: "gpt-4o" } },
      { id: "ray", name: "Ray", workspace: home, model: { provider: "openai", model: "gpt-4o" } },
    ],
  });

async function load() {
  vi.resetModules();
  const turns = await import("./active-turns.js");
  const sessions = await import("./sessions.js");
  const working = await import("./working-agents.js");
  return { turns, sessions, working };
}

describe("working agents", () => {
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "mage-working-"));
    process.env.MAGE_HOME = home;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (original === undefined) delete process.env.MAGE_HOME;
    else process.env.MAGE_HOME = original;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("reports a background legacy session and deduplicates active entries by agent", async () => {
    const { sessions, turns, working } = await load();
    sessions.setSessionStreaming("pif", "cron-1", true, undefined, true);
    turns.reportExtensionWork("subagents", [
      { kind: "subagent", agentId: "pif", id: "run-1", startedAt: "2026-12-23T00:00:00.000Z" },
      { kind: "subagent", agentId: "ray", id: "run-2", startedAt: "2026-12-23T00:00:01.000Z" },
    ]);
    const endInstall = turns.beginActiveWork({
      kind: "extensionInstall",
      id: "mcp",
      agentId: "mcp-owner",
      startedAt: "2026-12-23T00:00:02.000Z",
    });

    expect(working.getWorkingAgents(testConfig())).toEqual([
      { id: "pif", name: "Pif" },
      { id: "ray", name: "Ray" },
    ]);

    sessions.setSessionStreaming("pif", "cron-1", false);
    turns.reportExtensionWork("subagents", [
      { kind: "subagent", agentId: "ray", id: "run-2", startedAt: "2026-12-23T00:00:01.000Z" },
    ]);
    expect(working.getWorkingAgents(testConfig())).toEqual([{ id: "ray", name: "Ray" }]);

    turns.reportExtensionWork("subagents", []);
    expect(working.getWorkingAgents(testConfig())).toEqual([]);
    endInstall();
  });

  it("counts a live Durable job child and excludes queued submissions from active work", async () => {
    const open = vi.spyOn(Harness, "open");
    let releaseRun!: () => void;
    const runGate = new Promise<void>((resolve) => { releaseRun = resolve; });
    const run = vi.fn<AgentRuntime["run"]>(async ({ onEvent }) => {
      onEvent({ type: "text", data: "working" });
      await runGate;
      return { text: "done" };
    });
    const gateway = await startDurableTestGateway({
      extraYaml: "sdk: echo",
      fixtureExtensions: [runtimeFixture(run)],
    });
    try {
      const { getActiveTurns } = await import("./active-turns.js");
      const { getWorkingAgents } = await import("./working-agents.js");
      const { loadConfig } = await import("../config/index.js");
      const host = await gateway.host();
      const store: Harness = await open.mock.results[0]!.value;

      const controller = new AbortController();
      const job = host.runJobTick({
        agentId: "pilot",
        jobId: "nightly",
        jobName: "Nightly",
        tickTime: Date.parse("2026-12-23T01:00:00.000Z"),
        prompt: "run report",
        owner: "local",
        signal: controller.signal,
      });
      await vi.waitFor(() => expect(getWorkingAgents(loadConfig())).toEqual([{ id: "pilot", name: "pilot" }]));

      // Submit a second input to the same busy conversation so it is strictly queued.
      const inspectionBefore = await store.inspect(context);
      const placed = inspectionBefore.submissions.find((s) => s.status === "placed")!;
      expect(placed).toBeTruthy();
      const conv = (await store.conversation(placed.conversationId, context))!;
      const queued = await conv.submit({
        type: "input",
        requestId: "queued-1",
        whenBusy: "followUp",
        content: "follow-up while busy",
      }, context);
      expect((await queued.status(context)).status).toBe("queued");

      // Wait briefly so active-work sync runs again with the queued submission present.
      await new Promise((r) => setTimeout(r, 1_100));
      const durableIds = getActiveTurns()
        .filter((item) => item.kind === "durable")
        .map((item) => item.id);
      expect(durableIds).not.toContain(`submission:${queued.id}`);

      // Clean up the queued submission before releasing the live run.
      await store.abortSubmission(queued.id, context, placed.conversationId);
      releaseRun();
      await job;
      await vi.waitFor(() => expect(getWorkingAgents(loadConfig())).toEqual([]));
    } finally {
      releaseRun();
      open.mockRestore();
      await gateway.close();
    }
  });

  it("counts a live Durable webhook child", async () => {
    let ctx!: ExtensionContext;
    let releaseRun!: () => void;
    const runGate = new Promise<void>((resolve) => { releaseRun = resolve; });
    const run = vi.fn<AgentRuntime["run"]>(async ({ onEvent }) => {
      onEvent({ type: "text", data: "webhook running" });
      await runGate;
      return { text: "webhook done" };
    });
    const gateway = await startDurableTestGateway({
      extraYaml: "sdk: echo",
      fixtureExtensions: [runtimeFixture(run)],
      startChannels(context) { ctx = context; },
    });
    try {
      const { getWorkingAgents } = await import("./working-agents.js");
      const { loadConfig } = await import("../config/index.js");

      const admitted = await ctx.submitWebhookInput!({
        agentId: "pilot",
        owner: "local",
        name: "dispatch",
        text: "Check the webhook payload",
        requestId: "wh-live-1",
      });
      expect(admitted.status).toBe("admitted");
      if (admitted.status !== "admitted") throw new Error("Webhook was not admitted");

      await vi.waitFor(() => expect(getWorkingAgents(loadConfig())).toEqual([{ id: "pilot", name: "pilot" }]));
      releaseRun();
      await expect(admitted.settled).resolves.toBe("done");
      await vi.waitFor(() => expect(getWorkingAgents(loadConfig())).toEqual([]));
    } finally {
      releaseRun();
      await gateway.close();
    }
  });

  it("counts a live chat with Natural conversations on (Durable)", async () => {
    let releaseRun!: () => void;
    const runGate = new Promise<void>((resolve) => { releaseRun = resolve; });
    const run = vi.fn<AgentRuntime["run"]>(async ({ onEvent }) => {
      onEvent({ type: "text", data: "thinking" });
      await runGate;
      return { text: "durable reply" };
    });
    const gateway = await startDurableTestGateway({
      enableDurableMode: true,
      extraYaml: "sdk: echo",
      fixtureExtensions: [runtimeFixture(run)],
    });
    try {
      const { getWorkingAgents } = await import("./working-agents.js");
      const { loadConfig } = await import("../config/index.js");

      const res = await gateway.postMessage("local", "hello durable chat", { clientSendId: "durable-chat-1" });
      expect(res.status).toBe(202);
      await vi.waitFor(() => expect(getWorkingAgents(loadConfig())).toEqual([{ id: "pilot", name: "pilot" }]));

      releaseRun();
      await gateway.waitForIdle("local");
      await vi.waitFor(() => expect(getWorkingAgents(loadConfig())).toEqual([]));
    } finally {
      releaseRun();
      await gateway.close();
    }
  });

  it("counts a live chat with Natural conversations off (legacy)", async () => {
    let releaseRun!: () => void;
    const runGate = new Promise<void>((resolve) => { releaseRun = resolve; });
    const gateway = await startDurableTestGateway({
      enableDurableMode: false,
      legacyAnswer: "legacy reply",
      legacyGate: () => runGate,
    });
    try {
      const { getWorkingAgents } = await import("./working-agents.js");
      const { loadConfig } = await import("../config/index.js");

      const sending = gateway.postMessage("local", "hello legacy chat");
      await vi.waitFor(() => expect(getWorkingAgents(loadConfig())).toEqual([{ id: "pilot", name: "pilot" }]));

      releaseRun();
      const res = await sending;
      expect(res.ok).toBe(true);
      await vi.waitFor(() => expect(getWorkingAgents(loadConfig())).toEqual([]));
    } finally {
      releaseRun();
      await gateway.close();
    }
  });
});
