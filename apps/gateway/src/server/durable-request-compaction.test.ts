import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;

const settings = "toolDeferral: { enabled: false }";
const scout = { id: "scout", model: { provider: "faux", model: "fixture" }, extraYaml: settings };
const rest = "Plant the beds. ".repeat(230);
const request = "Design the garden.\n" + rest + "Keep the pond.";

function start(options: Parameters<typeof startDurableTestGateway>[0] = {}) {
  return startDurableTestGateway({
    additionalAgents: [scout],
    extraYaml: settings,
    async fixtureExtensions() { return [(await import("../session-history/index.js")).sessionHistoryExtension]; },
    fixture: { extension: defineExtension({
      name: "shipments-fixture",
      tools: [defineTool({
        name: "record_shipment", description: "Record a shipment", parameters: { type: "object" },
        async execute() { return { output: [{ type: "text", text: "crate ".repeat(950) }] }; },
      })],
    }) },
    ...options,
  });
}

/** The text of every message the model got in its latest request. */
function texts(gateway: Gateway) {
  return (gateway.requests.at(-1)?.messages ?? []).map((message) => {
    const content = "content" in message ? message.content : "";
    return {
      role: message.role,
      text: typeof content === "string" ? content
        : content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n"),
    };
  });
}

/** Three tool rounds, each over the input ceiling, then a lookup of the cut request by the id in its mark. */
function longRun(gateway: Gateway) {
  const seen = { summaries: [] as string[], results: [] as string[] };
  const summary = () => texts(gateway).find(({ text }) => text.includes("Running turn"))?.text ?? "";
  const lastResult = () => texts(gateway).filter(({ role }) => role === "toolResult").at(-1)?.text ?? "";
  const round = { content: { tool: "record_shipment" }, usage: { input: 5300 } };
  const lookup = (args: () => Record<string, string>) => () => {
    seen.results.push(lastResult());
    return { tool: "session_history", args: args() };
  };
  return {
    seen,
    steps: [
      round,
      round,
      () => {
        seen.summaries.push(summary());
        return { tool: "session_history", args: { action: "read", full: /read full=(m_\d+)\]/.exec(summary())?.[1] ?? "none" } };
      },
      lookup(() => ({ action: "list" })),
      lookup(() => ({ action: "search", query: "Keep the pond" })),
      lookup(() => ({ action: "read" })),
      () => { seen.results.push(lastResult()); return "Garden designed."; },
    ],
  };
}

function expectFullRequestReadBack(seen: ReturnType<typeof longRun>["seen"], ref: RegExp) {
  expect(seen.summaries[0]).toMatch(/- .*Design the garden\. .*… \[\+\d+ chars · read full=m_\d+\]/);
  expect(seen.summaries[0]).not.toContain("Keep the pond.");
  const [full, list, search, read] = seen.results;
  expect(full).toContain(rest + "Keep the pond.");
  for (const result of [list, search, read]) expect(result).toMatch(ref);
  expect(list).toContain("★ CURRENT CONVERSATION");
  expect(search).toContain("★ CURRENT CONVERSATION");
  expect(read).toContain("[current conversation");
  expect(search).toContain("Keep the pond");
  expect(read).toContain("Design the garden.");
}

it("lets a user request over the limit be read back in full after a cut in Main", async () => {
  const gateway = await start();
  try {
    const run = longRun(gateway);
    gateway.script(...run.steps);
    expect((await gateway.send("local", request, { clientSendId: "garden" })).status).toBe(202);
    expectFullRequestReadBack(run.seen, /durable-main/);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("lets an asked agent read its own cut request back from its agent run", async () => {
  const gateway = await start();
  try {
    const run = longRun(gateway);
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: request } },
      ...run.steps,
      "Scout designed it.",
    );
    expect((await gateway.send("local", "Ask scout.", { clientSendId: "ask-garden" })).status).toBe(202);
    await gateway.waitForIdle("local");
    expect(run.seen.summaries[0]).toContain("[from pilot (agent), for");
    expectFullRequestReadBack(run.seen, /agent:[0-9a-f-]{36}/);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps an agent run closed to another user, to Main and to a second agent run", async () => {
  const gateway = await start({ multiUser: true });
  try {
    let key = "";
    const results: string[] = [];
    const keep = (answer: string) => () => { results.push(texts(gateway).at(-1)!.text); return answer; };
    const ask = { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Count the figs." } };
    const read = () => ({ tool: "session_history", args: { action: "read", session: key } });
    gateway.script(
      ask,
      { tool: "session_history", args: { action: "list" } },
      () => { key = /agent:[0-9a-f-]{36}/.exec(texts(gateway).at(-1)!.text)![0]; return "Nine figs."; },
      "Scout counted.",
    );
    expect((await gateway.send("alice", "Ask scout.", { clientSendId: "figs-1" })).status).toBe(202);
    await gateway.waitForIdle("alice");

    gateway.script(read, keep("Main checked."), ask, read, keep("Second run checked."), "Done.");
    expect((await gateway.send("alice", "Read that run.", { clientSendId: "figs-2" })).status).toBe(202);
    await gateway.waitForIdle("alice");
    expect((await gateway.send("alice", "Ask scout again.", { clientSendId: "figs-3" })).status).toBe(202);
    await gateway.waitForIdle("alice");

    gateway.script(read, keep("Bob checked."), ask, read, keep("Bob run checked."), "Done.");
    expect((await gateway.send("bob", "Read that run.", { clientSendId: "figs-4" })).status).toBe(202);
    await gateway.waitForIdle("bob");
    expect((await gateway.send("bob", "Ask scout.", { clientSendId: "figs-5" })).status).toBe(202);
    await gateway.waitForIdle("bob");

    expect(results).toEqual(Array(4).fill("no such session: " + key));
  } finally {
    await gateway.close();
  }
}, 90_000);
