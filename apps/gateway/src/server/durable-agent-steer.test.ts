import type { AgentRun, AgentRunDetail, AgentRuntime, FeedWindow } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { runtimeFixture } from "../test-utils/durable-runtime.js";

// ALG-1178, seams from the Testing Decisions of the issue: scripted model answers, the run routes and the feed.
type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type Args = Record<string, string | boolean | string[]>;
type Answer = string | { errorMessage: string } | { tool: string; args?: Args } | { tool: string; args?: Args }[];

const scout = { id: "scout", model: { provider: "faux", model: "fixture" } };
const bird = { id: "bird", model: { provider: "faux", model: "fixture" } };

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** One answer rule for all conversations: concurrent agents call the model in any order. */
function route(gateway: Gateway, rule: (last: string, all: string, signal?: AbortSignal) => Answer | Promise<Answer>) {
  gateway.script(...Array.from({ length: 60 }, () => (_model: string, signal: AbortSignal | undefined, request: { messages: { role: string }[] }) =>
    rule(JSON.stringify(request.messages.filter((message) => message.role !== "system").at(-1)), JSON.stringify(request.messages), signal)));
}

const ask = (args: Args) => ({ tool: "ask_agent", args });
const handOff = (agent: string, message: string) => ask({ action: "start", agent, message, mode: "async" });
const steer = (runId: string, message: string) => ask({ action: "steer", runId, message });

async function feed(gateway: Gateway) {
  return await (await gateway.request("local", "/api/agents/pilot/feed")).json() as FeedWindow;
}

async function runs(gateway: Gateway) {
  return (await (await gateway.request("local", "/api/agents/pilot/agent-runs?conversation=main")).json() as { items: AgentRun[] }).items;
}

async function detail(gateway: Gateway, agentId: string, runId: string) {
  return await (await gateway.request("local", `/api/agents/${agentId}/agent-runs/${runId}`)).json() as AgentRunDetail;
}

const reports = async (gateway: Gateway) => (await feed(gateway)).items.flatMap((item) =>
  item.role === "event" && item.kind === "agent-reports" ? [item] : []);

async function until(check: () => Promise<boolean>) {
  await vi.waitFor(async () => expect(await check()).toBe(true), { timeout: 30_000, interval: 50 });
}

async function send(gateway: Gateway, message: string, clientSendId: string) {
  expect((await gateway.send("local", message, { clientSendId })).status).toBe(202);
}

const replied = (gateway: Gateway, text: string) =>
  until(async () => (await feed(gateway)).items.some((item) => item.text.includes(text)));

it("adds to a live run of a Pi SDK agent at its next step, with one run and one report", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const release = latch(), entered = latch();
  let runId = "", result = "", received = "";
  try {
    route(gateway, async (last) => {
      if (last.includes("Also update the changelog.") && last.includes("from pilot")) {
        received = last;
        return "Rebased and updated.";
      }
      if (last.includes("Rebase the PR.") && last.includes("from pilot")) {
        entered.resolve();
        await release.promise;
        return ask({ action: "list" });
      }
      if (last.includes("Reports from the agents")) return "All done.";
      if (last.includes("Ship it.")) return handOff("scout", "Rebase the PR.");
      if (last.includes("Tell Scout too.")) return steer(runId, "Also update the changelog.");
      if (last.includes('\\"addition\\"')) { result = last; return "Added."; }
      return "I asked Scout.";
    });
    await send(gateway, "Ship it.", "a-1");
    await entered.promise;
    runId = (await runs(gateway))[0].id;
    await send(gateway, "Tell Scout too.", "a-2");
    expect(result).toContain('\\"addition\\":\\"next_step\\"');
    expect((await runs(gateway)).map((run) => [run.id, run.status])).toEqual([[runId, "working"]]);
    release.resolve();
    await replied(gateway, "All done.");
    expect(received).toContain("adds to the request that is in progress");
    expect((await runs(gateway)).map((run) => [run.id, run.status, run.hop])).toEqual([[runId, "done", 1]]);
    const all = await reports(gateway);
    expect(all.map((report) => report.reports.map((entry) => entry.text))).toEqual([["Rebased and updated."]]);
    const { additions } = await detail(gateway, "scout", runId);
    expect(additions).toEqual([{ id: expect.any(String), text: "Also update the changelog.", sentAt: expect.any(Number), readAt: expect.any(Number) }]);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);

it.each([true, false])("adds to a live run of a CLI runtime (steering: %s)", async (steering) => {
  const release = latch(), entered = latch();
  const steered: string[] = [];
  const inputs: string[] = [];
  const run = vi.fn<AgentRuntime["run"]>(async ({ message, onSessionHandle }) => {
    inputs.push(message);
    if (inputs.length > 1) return { text: "Changelog updated too." };
    onSessionHandle?.({});
    entered.resolve();
    await release.promise;
    return { text: "Rebased." };
  });
  const gateway = await startDurableTestGateway({
    additionalAgents: [{ ...scout, extraYaml: "sdk: echo\n" }],
    fixtureExtensions: [runtimeFixture(run, steering ? {
      capabilities: { queueWhileStreaming: false, interrupt: true, toolEvents: true, fullHistory: false, steering: true },
      steer: async (_handle, text) => { steered.push(text); return "accepted"; },
    } : {})],
  });
  let runId = "", result = "";
  try {
    route(gateway, (last) => {
      if (last.includes("Reports from the agents")) return "All done.";
      if (last.includes("Ship it.")) return handOff("scout", "Rebase the PR.");
      if (last.includes("Tell Scout too.")) return steer(runId, "Also update the changelog.");
      if (last.includes('\\"addition\\"')) { result = last; return "Added."; }
      return "I asked Scout.";
    });
    await send(gateway, "Ship it.", "c-1");
    await entered.promise;
    runId = (await runs(gateway))[0].id;
    await send(gateway, "Tell Scout too.", "c-2");
    expect(result).toContain(`\\"addition\\":\\"${steering ? "next_step" : "after_turn"}\\"`);
    if (steering) await until(async () => steered.length === 1);
    release.resolve();
    await replied(gateway, "All done.");
    if (steering) expect(steered[0]).toContain("Also update the changelog.");
    expect(inputs).toHaveLength(steering ? 1 : 2);
    if (!steering) expect(inputs[1]).toContain("Also update the changelog.");
    expect((await runs(gateway)).map((item) => [item.id, item.status])).toEqual([[runId, "done"]]);
    expect((await reports(gateway)).map((report) => report.reports.map((entry) => entry.text)))
      .toEqual([[steering ? "Rebased." : "Changelog updated too."]]);
    expect((await detail(gateway, "scout", runId)).additions).toMatchObject([{ readAt: expect.any(Number) }]);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);

it("handles an addition that arrives as the turn ends, once", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const release = latch(), entered = latch();
  let runId = "", result = "";
  let handled = 0;
  try {
    route(gateway, async (last) => {
      if (last.includes("Also update the changelog.") && last.includes("from pilot")) { handled += 1; return "Changelog updated too."; }
      if (last.includes("Rebase the PR.") && last.includes("from pilot")) { entered.resolve(); await release.promise; return "Rebased."; }
      if (last.includes("Reports from the agents")) return "All done.";
      if (last.includes("Ship it.")) return handOff("scout", "Rebase the PR.");
      if (last.includes("Tell Scout too.")) { release.resolve(); return steer(runId, "Also update the changelog."); }
      if (last.includes('\\"addition\\"') || last.includes("Nothing was sent")) { result = last; return "Noted."; }
      return "I asked Scout.";
    });
    await send(gateway, "Ship it.", "r-1");
    await entered.promise;
    runId = (await runs(gateway))[0].id;
    await send(gateway, "Tell Scout too.", "r-2");
    await replied(gateway, "All done.");
    const accepted = result.includes('\\"addition\\"');
    expect(handled).toBe(accepted ? 1 : 0);
    expect((await reports(gateway)).map((report) => report.reports.map((entry) => entry.text)))
      .toEqual([[accepted ? "Changelog updated too." : "Rebased."]]);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);

it("refuses an ended run, and adds nothing", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  let runId = "", result = "";
  try {
    route(gateway, (last) => {
      if (last.includes("Rebase the PR.") && last.includes("from pilot")) return "Rebased.";
      if (last.includes("Reports from the agents")) return "All done.";
      if (last.includes("Ship it.")) return handOff("scout", "Rebase the PR.");
      if (last.includes("Tell Scout too.")) return steer(runId, "Also update the changelog.");
      if (last.includes("That run ended")) { result = last; return "Noted."; }
      return "I asked Scout.";
    });
    await send(gateway, "Ship it.", "e-1");
    await replied(gateway, "All done.");
    runId = (await runs(gateway))[0].id;
    await send(gateway, "Tell Scout too.", "e-2");
    expect(result).toContain(`call ask_agent with action resume and runId ${runId}`);
    expect((await detail(gateway, "scout", runId)).additions).toBeUndefined();
  } finally {
    await gateway.close();
  }
}, 90_000);

it("does not let an agent that is asked back add to the run that asked for it", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const release = latch(), ready = latch();
  let scoutRun = "", result = "";
  try {
    route(gateway, async (last) => {
      if (last.includes("run did not start that run")) { result = last; return "Refused."; }
      if (last.includes("Manage the sky.") && last.includes("from pilot")) {
        await ready.promise;
        return ask({ action: "start", agent: "pilot", message: "Lend a lens." });
      }
      if (last.includes("Lend a lens.") && last.includes("from scout")) return steer(scoutRun, "Never mind.");
      if (last.includes("Plan the night.")) return handOff("scout", "Manage the sky.");
      if (last.includes("Reports from the agents")) return "All done.";
      if (last.includes('\\"reply\\"')) { await release.promise; return "Sky managed."; }
      return "I asked Scout.";
    });
    await send(gateway, "Plan the night.", "t-1");
    scoutRun = (await runs(gateway))[0].id;
    ready.resolve();
    await until(async () => result !== "");
    expect((await detail(gateway, "scout", scoutRun)).additions).toBeUndefined();
  } finally {
    ready.resolve();
    release.resolve();
    await gateway.close();
  }
}, 90_000);

it.each(["stop", "failure"])("drops a queued addition after a %s, so a resume does not have it", async (end) => {
  // One attempt, so that the model error ends the turn.
  const gateway = await startDurableTestGateway({ additionalAgents: [{ ...scout, extraYaml: "retryMaxAttempts: 1\n" }] });
  const release = latch(), entered = latch();
  let runId = "", resumed = "";
  try {
    route(gateway, async (last, all, signal) => {
      if (last.includes("Try again.") && last.includes("from pilot")) { resumed = all; return "Second try."; }
      if (last.includes("Rebase the PR.") && last.includes("from pilot")) {
        entered.resolve();
        signal?.addEventListener("abort", release.resolve, { once: true });
        await release.promise;
        return { errorMessage: "The branch broke." };
      }
      if (last.includes("Reports from the agents")) return "Reported.";
      if (last.includes("Ship it.")) return handOff("scout", "Rebase the PR.");
      if (last.includes("Tell Scout too.")) return steer(runId, "Also update the changelog.");
      if (last.includes("Resume now.")) return ask({ action: "resume", runId, message: "Try again." });
      return "Noted.";
    });
    await send(gateway, "Ship it.", "s-1");
    await entered.promise;
    runId = (await runs(gateway))[0].id;
    await send(gateway, "Tell Scout too.", "s-2");
    if (end === "stop") {
      expect((await gateway.request("local", `/api/agents/scout/agent-runs/${runId}/stop`, { method: "POST" })).status).toBe(200);
    } else release.resolve();
    await until(async () => (await runs(gateway))[0]!.status === (end === "stop" ? "stopped" : "failed"));
    await replied(gateway, "Reported.");
    const { additions } = await detail(gateway, "scout", runId);
    expect(additions).toMatchObject([{ text: "Also update the changelog." }]);
    expect(additions![0]).not.toHaveProperty("readAt");
    await send(gateway, "Resume now.", "s-3");
    expect(resumed).toContain("Try again.");
    expect(resumed).not.toContain("Also update the changelog.");
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);

it("handles an addition to a run that waits for its own runs, and reports once", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  const release = latch();
  let runId = "", result = "", wake = "";
  try {
    route(gateway, async (last) => {
      if (last.includes("Watch the sky.") && last.includes("from scout")) { await release.promise; return "Clear sky."; }
      if (last.includes("Also count the stars.") && last.includes("from pilot")) return "Nine stars so far.";
      if (last.includes("Reports from the agents")) {
        if (last.includes("Sky and stars.")) return "All done.";
        wake = last;
        return "Sky and stars.";
      }
      if (last.includes("Manage the sky.") && last.includes("from pilot")) return handOff("bird", "Watch the sky.");
      if (last.includes("Plan the night.")) return handOff("scout", "Manage the sky.");
      if (last.includes("Tell Scout too.")) return steer(runId, "Also count the stars.");
      if (last.includes('\\"addition\\"')) { result = last; return "Added."; }
      return "Interim answer.";
    });
    await send(gateway, "Plan the night.", "h-1");
    await until(async () => (await runs(gateway))[0]?.status === "waiting");
    runId = (await runs(gateway))[0].id;
    await send(gateway, "Tell Scout too.", "h-2");
    expect(result).toContain('\\"addition\\":\\"next_step\\"');
    await until(async () => (await detail(gateway, "scout", runId)).status === "waiting");
    expect(await reports(gateway)).toEqual([]);
    release.resolve();
    await replied(gateway, "All done.");
    expect(wake).toContain("Also count the stars.");
    expect((await reports(gateway)).map((report) => report.reports.map((entry) => entry.text))).toEqual([["Sky and stars."]]);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);

it("settles a run with a queued addition once after a restart, with the answer to it", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const entered = latch();
  let runId = "", restarted = false;
  try {
    route(gateway, (last, _all, signal) => {
      if (last.includes("Also update the changelog.") && last.includes("from pilot")) return "Rebased and updated.";
      if (last.includes("Rebase the PR.") && last.includes("from pilot")) {
        if (restarted) return "Rebased only.";
        entered.resolve();
        return new Promise<string>((resolve) => signal?.addEventListener("abort", () => resolve("interrupted"), { once: true }));
      }
      if (last.includes("Reports from the agents")) return "All done.";
      if (last.includes("Ship it.")) return handOff("scout", "Rebase the PR.");
      if (last.includes("Tell Scout too.")) return steer(runId, "Also update the changelog.");
      return "Noted.";
    });
    await send(gateway, "Ship it.", "b-1");
    await entered.promise;
    runId = (await runs(gateway))[0].id;
    await send(gateway, "Tell Scout too.", "b-2");
    restarted = true;
    await gateway.restart();
    await replied(gateway, "All done.");
    expect((await runs(gateway)).map((run) => [run.id, run.status])).toEqual([[runId, "done"]]);
    expect((await reports(gateway)).map((report) => report.reports.map((entry) => entry.text))).toEqual([["Rebased and updated."]]);
  } finally {
    await gateway.close();
  }
}, 120_000);
