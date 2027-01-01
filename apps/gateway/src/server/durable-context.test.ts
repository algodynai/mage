import type { AgentContextDetails, AgentMemory, FeedWindow } from "@mage/shared";
import { expect, it } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

// ALG-1305 seam (approved with the issue's Testing Decisions): the Durable gateway with Faux, over HTTP.
type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
const agent = "/api/agents/pilot";

async function details(gateway: Gateway, query = "") {
  const response = await gateway.request("local", agent + "/context" + query);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return await response.json() as AgentContextDetails;
}
const gauge = async (gateway: Gateway) => (await (await gateway.request("local", agent + "/memory")).json() as AgentMemory).gauge;
const partsTotal = (result: AgentContextDetails) => Object.values(result.context.parts!).reduce((total, tokens) => total + tokens, 0);

it("gives Main and a thread their own numbers", async () => {
  const gateway = await startDurableTestGateway();
  try {
    expect(await details(gateway)).toMatchObject({
      refreshedAt: null, counted: { unit: "request", count: 0 }, context: { usedTokens: 0, estimated: true }, cost: null,
    });

    gateway.script({ content: "The plan is ready.", usage: { input: 100, cacheWrite: 50, output: 5 } });
    await gateway.send("local", "Plan the orchard rows.", { clientSendId: "orchard" });
    const main = await details(gateway);
    expect(main).toMatchObject({
      refreshedAt: null, counted: { unit: "request", count: 1 }, model: { id: "fixture", contextWindow: 7000 },
      context: { usedTokens: 150, estimated: false, limitTokens: (await gauge(gateway)).ceilingTokens },
      cache: { lastRequest: { read: 0, write: 50, input: 100 }, all: { read: 0, write: 50, input: 100 } },
      // The Faux model has no list price.
      cost: { unknown: "no_price" },
    });
    expect(partsTotal(main)).toBe(150);

    const window = await (await gateway.request("local", agent + "/feed")).json() as FeedWindow;
    const created = await gateway.request("local", agent + "/threads", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messageId: window.items.at(-1)!.id }),
    });
    const { id } = await created.json() as { id: string };
    expect(await details(gateway, "?thread=" + id)).toMatchObject({
      counted: { count: 0 }, context: { estimated: true }, cache: { lastRequest: null, all: null }, cost: null,
    });

    gateway.script({ content: "The beehives are placed.", usage: { input: 20, cacheRead: 150, output: 9 } });
    await gateway.send("local", "Now the beehives.", { clientSendId: "beehives", sessionId: "thread:" + id });
    expect(await details(gateway, "?thread=" + id)).toMatchObject({
      counted: { count: 1 }, context: { usedTokens: 170, limitTokens: main.context.limitTokens },
      cache: { all: { read: 150, write: 0, input: 20 } },
    });
    expect(await details(gateway)).toMatchObject({ counted: { count: 1 }, context: { usedTokens: 150 } });
    expect((await gateway.request("local", agent + "/context?thread=missing")).status).toBe(404);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("starts cache and cost again after a memory refresh, and still counts the kept messages", async () => {
  const gateway = await startDurableTestGateway();
  try {
    gateway.script(
      { content: "The first row is checked. " + "apple ".repeat(900), usage: { input: 100 } },
      { content: "The second row is checked. " + "pear ".repeat(100), usage: { input: 6000, cacheWrite: 300 } },
    );
    await gateway.send("local", "Check the first row.", { clientSendId: "first" });
    await gateway.send("local", "Check the second row.", { clientSendId: "second" });
    const before = await details(gateway);
    expect(before).toMatchObject({ refreshedAt: null, counted: { count: 2 }, context: { usedTokens: 6300 } });

    // The next request is above the limit, so the memory refreshes first.
    gateway.script({ content: "The third row is checked.", usage: { input: 400, cacheRead: 100 } });
    const started = Date.now();
    await gateway.send("local", "Check the third row.", { clientSendId: "third" });
    const after = await details(gateway);
    expect(after.refreshedAt).toBeGreaterThanOrEqual(started);
    expect(after).toMatchObject({
      counted: { count: 1 }, context: { usedTokens: 500, estimated: false },
      cache: { lastRequest: { read: 100, write: 0, input: 400 }, all: { read: 100, write: 0, input: 400 } },
    });
    expect(after.context.parts!.assistant).toBeGreaterThan(0);
    expect(after.context.parts!.summary).toBeGreaterThan(0);
    expect(partsTotal(after)).toBe(500);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("gives no cost in the full history", async () => {
  const gateway = await startDurableTestGateway();
  try {
    gateway.script({ content: "The plan is ready.", usage: { input: 100, output: 5 } });
    await gateway.send("local", "Plan the orchard rows.", { clientSendId: "orchard" });
    const history = await gateway.history("local", "?view=full") as { messages: { role: string; meta?: { usage?: object } }[] };
    const usage = history.messages.find(({ role }) => role === "assistant")!.meta!.usage;
    expect(usage).toMatchObject({ input: 100, output: 5, totalTokens: 105 });
    expect(usage).not.toHaveProperty("cost");
  } finally {
    await gateway.close();
  }
}, 30_000);
