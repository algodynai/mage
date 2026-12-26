import fs from "node:fs/promises";
import path from "node:path";
import type { AgentRun, AgentRunDetail } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

// Gateway seam, listed under Testing Decisions of ALG-1139.
type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
const scout = { id: "scout", model: { provider: "faux", model: "fixture" } };
const ask = (message: string, agent = "scout") => ({ tool: "ask_agent", args: { action: "start", agent, message } });

async function runs(gateway: Gateway) {
  return (await (await gateway.request("local", "/api/agents/pilot/agent-runs")).json() as { items: AgentRun[] }).items;
}

async function detail(gateway: Gateway, runId: string) {
  return await (await gateway.request("local", `/api/agents/pilot/agent-runs/${runId}`)).json() as AgentRunDetail;
}

async function send(gateway: Gateway, message: string) {
  expect((await gateway.send("local", message, { clientSendId: message.replace(/\W/g, "-") })).status).toBe(202);
  await gateway.waitForIdle("local");
}

const toolResults = async (gateway: Gateway) => {
  const history = await (await gateway.request("local", "/api/agents/pilot/history?view=full")).json() as
    { messages: { role: string; toolName?: string; content?: { text?: string }[] }[] };
  return history.messages.filter((message) => message.role === "toolResult" && message.toolName === "ask_agent")
    .map((message) => message.content?.map((part) => part.text ?? "").join("") ?? "");
};

it("applies the configured limit to calls, results, the error and the run detail", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout], extraConfig: { agentConversations: { hopLimit: 1 } } });
  try {
    gateway.script(ask("First."), "One.", ask("Second."), "Done.");
    await send(gateway, "Ask scout twice.");
    const [first, refused] = await toolResults(gateway);
    expect(JSON.parse(first!)).toMatchObject({ status: "done", hop: 1, hopLimit: 1 });
    expect(refused).toContain("You and scout have used all 1 hops in this conversation.");
    const [run] = await runs(gateway);
    expect(await detail(gateway, run!.id)).toMatchObject({ hop: 1, hopLimit: 1 });
  } finally {
    await gateway.close();
  }
}, 90_000);

const put = (body: unknown) => ({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function setLimit(gateway: Gateway, hopLimit: number, user: "local" | "alice" | "bob" = "local") {
  return gateway.request(user, "/api/admin/subagents/hop-limit", put({ hopLimit }));
}

it("saves without the subagents extension, and applies the change to the next call of a running conversation", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const config = async () => JSON.parse(await fs.readFile(path.join(gateway.home, "mage.json"), "utf8"));
  const save = (hopLimit: number, reply: string) => async () => {
    expect((await setLimit(gateway, hopLimit)).status).toBe(200);
    return reply;
  };
  try {
    // Raised while the first run is live: the run finishes, and a fourth hop passes. Lowered: the fifth is refused.
    gateway.script(
      ask("First."), save(5, "One."), ask("Second."), "Two.", ask("Third."), "Three.", ask("Fourth."),
      save(2, "Four."), ask("Fifth."), "Done.",
    );
    await send(gateway, "Ask scout five times.");
    const items = await runs(gateway);
    expect(items.map((run) => [run.task, run.hop, run.status]).sort()).toEqual([
      ["First.", 1, "done"], ["Fourth.", 4, "done"], ["Second.", 2, "done"], ["Third.", 3, "done"],
    ]);
    expect((await toolResults(gateway)).at(-1)).toContain("used all 2 hops");
    // A run past a lowered limit sends its own hop as the limit.
    const fourth = items.find((run) => run.task === "Fourth.")!;
    expect(await detail(gateway, fourth.id)).toMatchObject({ hop: 4, hopLimit: 4 });
    expect((await config()).agentConversations).toEqual({ hopLimit: 2 });
    expect((await config()).extensions?.subagents).toBeUndefined();
  } finally {
    await gateway.close();
  }
}, 90_000);

it("refuses a change from anyone but a superadmin", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  try {
    expect((await setLimit(gateway, 5, "bob")).status).toBe(403);
    expect(await fs.readFile(path.join(gateway.home, "mage.json"), "utf8")).not.toContain("agentConversations");
    expect((await setLimit(gateway, 5, "alice")).status).toBe(200);
  } finally {
    await gateway.close();
  }
}, 90_000);

const hopsBlock = (limit: string, ...lines: string[]) => [
  "<agent_hops>",
  "A hop is one message to another agent and its reply.",
  `You can go back and forth with the same agent ${limit} in one conversation.`,
  ...lines,
  "After the last hop, don't ask that agent again. Answer with what you have and say what is missing.",
  "</agent_hops>",
].join("\n");

const agentBlocks = (prompt: string) => prompt.slice(prompt.indexOf("<available_agents>"), prompt.indexOf("</agent_hops>") + "</agent_hops>".length);

it("tells Main the limit and an agent run its hops, and shows the panel the text of a new chat", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout], extraConfig: { agentConversations: { hopLimit: 1 } } });
  try {
    gateway.script("Noted.");
    await send(gateway, "Hello.");
    expect(gateway.prompt(0)).toContain("</available_agents>\n\n" + hopsBlock("1 time"));
    const panel = await (await gateway.request("local", "/api/agents/pilot/askable-agents")).json() as
      { instructions: string; hopLimit: number };
    expect(panel.hopLimit).toBe(1);
    expect(panel.instructions).toBe(agentBlocks(gateway.prompt(0)));

    expect((await setLimit(gateway, 4)).status).toBe(200);
    // Main asks scout, scout asks pilot back, and Main asks scout again.
    gateway.script(ask("Count."), ask("Which crates?", "pilot"), "Pears.", "Seven.", ask("Again."), "Still seven.", "Done.");
    await send(gateway, "Ask scout.");
    // Requests 1 and 2: Main and the first run of scout.
    expect(gateway.prompt(1)).toContain(hopsBlock("4 times"));
    expect(gateway.prompt(2)).toContain(hopsBlock("4 times", "You and pilot: hop 1 of 4."));
    expect(gateway.prompt(3)).toContain(hopsBlock("4 times", "You and scout: hop 2 of 4."));
    expect(gateway.prompt(6)).toContain(hopsBlock("4 times", "You and pilot: hop 3 of 4."));
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives the hops in the report that wakes Main", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  try {
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Count.", mode: "async" } },
      "I asked scout.", "Seven.", "Scout counted seven.",
    );
    await send(gateway, "Hand it off.");
    await vi.waitFor(() => expect(JSON.stringify(gateway.requests.map((request) => request.messages)))
      .toContain("You and scout: hop 1 of 3."), { timeout: 20_000 });
  } finally {
    await gateway.close();
  }
}, 90_000);
