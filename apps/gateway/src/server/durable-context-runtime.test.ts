import type { AgentContextDetails, AgentMemory, AgentRuntime } from "@mage/shared";
import { expect, it } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { runtimeFixture } from "../test-utils/durable-runtime.js";

// ALG-1305 seam (approved with the issue's Testing Decisions): a CLI runtime fixture on the Durable gateway, over HTTP.
type Report = Extract<Parameters<Parameters<AgentRuntime["run"]>[0]["onHistoryEvent"]>[0], { type: "meta" }>;

async function cliGateway(reports: (Partial<Report> | undefined)[]) {
  let turn = 0;
  const run: AgentRuntime["run"] = async ({ onHistoryEvent }) => {
    const report = reports[turn++];
    if (report) onHistoryEvent({ type: "meta", timestamp: Date.now(), ...report });
    return { text: "Answer " + turn + "." };
  };
  const gateway = await startDurableTestGateway({ extraYaml: "sdk: echo", fixtureExtensions: [runtimeFixture(run)] });
  let sent = 0;
  return {
    say: async (text: string) => { await gateway.send("local", text, { clientSendId: "turn-" + ++sent }); },
    details: async () => await (await gateway.request("local", "/api/agents/pilot/context")).json() as AgentContextDetails,
    gauge: async () => (await (await gateway.request("local", "/api/agents/pilot/memory")).json() as AgentMemory).gauge,
    close: gateway.close,
  };
}

it("gives a CLI agent only the numbers that are true for its CLI", async () => {
  const cli = await cliGateway([
    { usage: { input: 900, output: 40, cacheRead: 100, totalTokens: 1040, cost: { input: 0.1, output: 0.2, total: 0.3 } }, contextWindow: 200_000 },
    { usage: { input: 1200, output: 0, totalTokens: 1200 } },
    undefined,
  ]);
  try {
    expect(await cli.details()).toMatchObject({ counted: { unit: "reply", count: 0 }, context: { usedTokens: 0, estimated: true }, cost: null });

    await cli.say("Plan the orchard rows");
    expect(await cli.details()).toEqual({
      refreshedAt: null, counted: { unit: "reply", count: 1 }, runtime: { name: "Echo fixture" },
      model: { id: "fixture", contextWindow: 200_000 },
      context: { usedTokens: 1000, limitTokens: (await cli.gauge()).ceilingTokens, estimated: false, parts: null },
      cache: { lastRequest: { read: 100, write: 0, input: 900 }, all: null },
      cost: { unknown: "partly_reported" },
    });

    // A report with only a size gives no cache rate.
    await cli.say("Now the beehives");
    expect(await cli.details()).toMatchObject({
      counted: { count: 2 }, context: { usedTokens: 1200, estimated: false }, cache: { lastRequest: null, all: null },
    });

    await cli.say("And the pond");
    expect(await cli.details()).toMatchObject({ counted: { count: 3 }, context: { estimated: true }, cache: { lastRequest: null } });
  } finally {
    await cli.close();
  }
}, 30_000);

it("starts the numbers again when the CLI session is renewed, with no reported cost", async () => {
  const cli = await cliGateway([
    { usage: { input: 160_000, output: 1, totalTokens: 160_001 } },
    { usage: { input: 500, output: 5, totalTokens: 505 } },
  ]);
  try {
    await cli.say("Plan the orchard rows");
    const started = Date.now();
    await cli.say("Now the beehives");
    const renewed = await cli.details();
    expect(renewed.refreshedAt).toBeGreaterThanOrEqual(started);
    expect(renewed).toMatchObject({
      counted: { unit: "reply", count: 1 }, model: { contextWindow: null }, context: { usedTokens: 500, limitTokens: 150_000 },
      cost: { unknown: "not_reported" },
    });
  } finally {
    await cli.close();
  }
}, 30_000);

it("takes a report with only zeros as no report, also when it repeats an earlier cost", async () => {
  const cli = await cliGateway([{ usage: { input: 0, output: 0, totalTokens: 0, cost: { input: 0.1, output: 0.2, total: 0.3 } } }]);
  try {
    await cli.say("Plan the orchard rows");
    expect(await cli.details()).toMatchObject({ context: { estimated: true }, cache: { lastRequest: null }, cost: { unknown: "not_reported" } });
  } finally {
    await cli.close();
  }
}, 30_000);
