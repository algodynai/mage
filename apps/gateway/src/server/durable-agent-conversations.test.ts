import fs from "node:fs/promises";
import path from "node:path";
import type { AgentConversationRunsResponse, AgentConversationsResponse, FeedWindow } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = "local" | "alice" | "bob";
type Answer = string | { tool: string; args: Record<string, string> } | { tool: string; args: Record<string, string> }[];

const scout = { id: "scout", model: { provider: "faux", model: "fixture" } };
const bird = { id: "bird", model: { provider: "faux", model: "fixture" } };

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** One answer rule for all conversations: concurrent agents call the model in any order. */
function route(gateway: Gateway, rule: (last: string) => Answer | Promise<Answer>) {
  gateway.script(...Array.from({ length: 60 }, () => (_model: string, _signal: AbortSignal | undefined, request: { messages: { role: string }[] }) =>
    rule(JSON.stringify(request.messages.filter((message) => message.role !== "system").at(-1)))));
}

const ask = (agent: string, message: string, mode = "sync") =>
  ({ tool: "ask_agent", args: { action: "start", agent, message, mode } });

async function list(gateway: Gateway, query = "", user: User = "local") {
  const response = await gateway.request(user, "/api/agent-conversations" + query);
  expect(response.status).toBe(200);
  return await response.json() as AgentConversationsResponse;
}

async function until(check: () => Promise<boolean>) {
  await vi.waitFor(async () => expect(await check()).toBe(true), { timeout: 30_000, interval: 50 });
}

it("lists a nested conversation while it runs and after it ends", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  const release = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Watch the sky.")) { await release.promise; return "Clear sky."; }
      if (last.includes("Clear sky.")) return "Seven crates under a clear sky.";
      if (last.includes("Count the crates.")) return ask("bird", "Watch the sky.");
      if (last.includes("Plan the harvest.")) return ask("scout", "Count the crates.", "async");
      return "Noted.";
    });
    expect((await gateway.send("local", "Plan the harvest. Use the north field.", { clientSendId: "c-1" })).status).toBe(202);
    await until(async () => (await list(gateway)).running[0]?.runs[0]?.status === "waiting");

    const live = await list(gateway);
    expect(live.counts).toEqual({ conversations: 1, agents: 1 });
    expect(live.agents.map((agent) => agent.agentId)).toEqual(["bird", "pilot", "scout"]);
    expect(live.items).toEqual([]);
    const [running] = live.running;
    expect(running).toMatchObject({
      title: "Plan the harvest.", request: "Plan the harvest. Use the north field.", hopLimit: 3,
      origin: { agentId: "pilot", name: "pilot", place: "Main" },
    });
    expect(running.endedAt).toBeUndefined();
    const [first, second] = running.runs;
    expect([first.agentId, first.status, first.parentRunId, first.origin.title]).toEqual(["scout", "waiting", null, "Plan the harvest."]);
    expect([second.agentId, second.status, second.parentRunId]).toEqual(["bird", "working", first.id]);

    release.resolve();
    await until(async () => (await list(gateway)).items.length === 1);
    const ended = await list(gateway);
    expect(ended.running).toEqual([]);
    expect(ended.counts).toEqual({ conversations: 0, agents: 0 });
    expect(ended.items[0].runs.map((run) => run.status)).toEqual(["done", "done"]);
    expect(ended.items[0].endedAt).toBe(Math.max(...ended.items[0].runs.map((run) => run.endedAt!)));
    expect(ended.next).toBeUndefined();
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);

const json = { "Content-Type": "application/json" };

it("titles a thread conversation by its thread, also when the title comes or changes later", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const { MaintenanceCompletion } = await import("../maintenance/completion.js");
  const complete = vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue("Orchard crate count");
  const release = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Count the crates.")) { await release.promise; return "Seven crates."; }
      if (last.includes("Recount the crates.")) return "Still seven.";
      if (last.includes("How many crates are there?")) return ask("scout", "Count the crates.", "async");
      if (last.includes("Check again.")) return ask("scout", "Recount the crates.");
      return "Noted.";
    });
    expect((await gateway.send("local", "Seed.", { clientSendId: "t-0" })).status).toBe(202);
    const window: FeedWindow = await (await gateway.request("local", "/api/agents/pilot/feed")).json();
    const anchor = window.items.find((item) => item.role === "assistant")!;
    const created = await gateway.request("local", "/api/agents/pilot/threads", {
      method: "POST", headers: json, body: JSON.stringify({ anchorMessageId: anchor.id }),
    });
    const { id } = await created.json() as { id: string };
    const socket = await gateway.socket("local");
    const sessionId = `thread:${id}`;

    expect((await gateway.send("local", "How many crates are there?", { clientSendId: "t-1", sessionId })).status).toBe(202);
    await until(async () => (await list(gateway, "?q=Orchard")).running.length === 1);
    const [generated] = (await list(gateway)).running;
    expect(generated.title).toBe("Orchard crate count");
    expect(generated.origin.place).toBe("Orchard crate count");
    expect(generated.runs[0].origin.title).toBe("Orchard crate count");

    await socket.flush();
    socket.events.length = 0;
    expect((await gateway.request("local", `/api/agents/pilot/threads/${id}/rename`, {
      method: "POST", headers: json, body: JSON.stringify({ title: "Pear stock" }),
    })).status).toBe(200);
    await socket.flush();
    expect(socket.events).toContainEqual(expect.objectContaining({
      type: "agent_run_changed", agentId: "pilot", runId: generated.runs[0].id,
    }));
    expect((await list(gateway)).running[0]).toMatchObject({ title: "Pear stock", origin: { place: "Pear stock" } });

    // A conversation that starts in a titled thread has that title at once.
    expect((await gateway.send("local", "Check again.", { clientSendId: "t-2", sessionId })).status).toBe(202);
    await until(async () => (await list(gateway)).items.length === 1);
    expect((await list(gateway)).items[0]).toMatchObject({ title: "Pear stock", origin: { place: "Pear stock" } });
  } finally {
    release.resolve();
    complete.mockRestore();
    await gateway.close();
  }
}, 90_000);

it("cuts a long title between characters, and gives the configured hop limit", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout], extraConfig: { agentConversations: { hopLimit: 5 } } });
  try {
    route(gateway, (last) => last.includes("Count the crates.") ? "Seven." : last.includes("aaaa") ? ask("scout", "Count the crates.") : "Noted.");
    // The 79th character is an emoji, which takes two UTF-16 units.
    expect((await gateway.send("local", `${"a".repeat(78)}🍐${"a".repeat(10)}`, { clientSendId: "e-1" })).status).toBe(202);
    await until(async () => (await list(gateway)).items.length === 1);
    expect((await list(gateway)).items[0]!.title).toBe(`${"a".repeat(78)}🍐…`);
    expect((await list(gateway)).items[0]!.hopLimit).toBe(5);
  } finally {
    await gateway.close();
  }
}, 90_000);

async function runList(gateway: Gateway, query = "", user: User = "local") {
  const response = await gateway.request(user, "/api/agent-conversations/runs" + query);
  expect(response.status).toBe(200);
  return await response.json() as AgentConversationRunsResponse;
}

const long = "Compare the harvest numbers of the north field with the numbers of the south field over the last five seasons.";

it("filters by agent and searches task, agent names and title, with % as plain text", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  try {
    route(gateway, (last) => {
      if (last.includes("seeds. Then rest.")) return ask("scout", "Check the 100% figure.");
      if (last.includes("Plan the roof.")) return ask("bird", "Count the tiles.");
      if (last.includes("See the picture.")) return ask("bird", long);
      return "Noted.";
    });
    const send = async (message: string, id: string, attachments?: { path: string; mimeType: string }[]) => {
      const sent = await gateway.send("local", message, { clientSendId: id, attachments });
      expect(sent.status, sent.ok ? "" : await sent.text()).toBe(202);
      await gateway.waitForIdle("local");
    };
    await send("Order\nseeds. Then rest.", "f-1");
    await send("Plan the roof.", "f-2");
    const inbound = path.join(gateway.home, "media", "inbound");
    await fs.mkdir(inbound, { recursive: true });
    const picture = path.join(inbound, "leaf.txt");
    await fs.writeFile(picture, "See the picture.");
    await send("", "f-3", [{ path: picture, mimeType: "text/plain" }]);

    const titles = async (query: string) => (await list(gateway, query)).items.map((item) => item.title);
    const tasks = async (query: string) => (await runList(gateway, query)).items.map((run) => run.task);
    const shortened = "Compare the harvest numbers of the north field with the numbers of the south…";
    expect(await titles("")).toEqual([shortened, "Plan the roof.", "Order seeds."]);

    expect(await titles("?agent=scout")).toEqual(["Order seeds."]);
    expect(await tasks("?agent=bird")).toEqual([long, "Count the tiles."]);
    expect(await tasks("?agent=pilot")).toHaveLength(3);
    // Task, asked name, caller name and title, without regard to case.
    expect(await tasks("?q=TILES")).toEqual(["Count the tiles."]);
    expect(await tasks("?q=Scou")).toEqual(["Check the 100% figure."]);
    expect(await tasks("?q=pilot")).toHaveLength(3);
    expect(await titles("?q=order%20seeds")).toEqual(["Order seeds."]);
    expect(await tasks("?q=100%25")).toEqual(["Check the 100% figure."]);
    expect(await tasks("?q=%25")).toEqual(["Check the 100% figure."]);
    expect(await tasks("?q=_")).toEqual([]);
    expect(await titles("?agent=bird&q=roof")).toEqual(["Plan the roof."]);
    expect(await titles("?agent=scout&q=roof")).toEqual([]);

    // The counts and the agent filter ignore both.
    const none = await list(gateway, "?agent=scout&q=roof");
    expect(none.agents.map((agent) => agent.agentId)).toEqual(["bird", "pilot", "scout"]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("returns each entry once across pages, also when a run ends between two pages", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const release = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Task slow.")) { await release.promise; return "Slow done."; }
      const quick = /Request (\w+)\./.exec(last)?.[1];
      if (quick) return ask("scout", `Task ${quick}.`, quick === "slow" ? "async" : "sync");
      return "Noted.";
    });
    for (const name of ["slow", "one", "two", "three"]) {
      expect((await gateway.send("local", `Request ${name}.`, { clientSendId: name })).status).toBe(202);
      await gateway.waitForIdle("local");
    }
    const first = await list(gateway, "?limit=2");
    const firstRuns = await runList(gateway, "?limit=2");
    expect(first.running.map((item) => item.title)).toEqual(["Request slow."]);
    expect(first.items.map((item) => item.title)).toEqual(["Request three.", "Request two."]);
    expect(firstRuns.items.map((run) => run.task)).toEqual(["Task slow.", "Task three.", "Task two."]);

    release.resolve();
    await until(async () => (await list(gateway)).running.length === 0);

    const second = await list(gateway, `?limit=2&before=${first.next}`);
    expect(second.running).toEqual([]);
    expect(second.items.map((item) => item.title)).toEqual(["Request one."]);
    expect(second.next).toBeUndefined();
    // The slow run started first, so it is also on the page after the cursor. The ID joins the two.
    const secondRuns = await runList(gateway, `?limit=2&before=${firstRuns.next}`);
    expect(secondRuns.items.map((run) => run.task)).toEqual(["Task one.", "Task slow."]);
    expect(secondRuns.next).toBeUndefined();
    expect((await list(gateway)).items.map((item) => item.title))
      .toEqual(["Request slow.", "Request three.", "Request two.", "Request one."]);

    for (const route of ["/api/agent-conversations", "/api/agent-conversations/runs"]) {
      expect((await gateway.request("local", `${route}?before=nonsense`)).status).toBe(400);
    }
    await gateway.setDurableMode("local", false);
    expect((await gateway.request("local", "/api/agent-conversations")).status).toBe(404);
    expect((await gateway.request("local", "/api/agent-conversations/runs")).status).toBe(404);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);

/**
 * Alice and Bob share pilot and scout. Each has a live run of scout.
 * Bob also has a live run of bird, which he can no longer use.
 */
async function twoUsers(check: (gateway: Gateway) => Promise<void>) {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird] });
  const release = latch();
  try {
    route(gateway, async (last) => {
      for (const task of ["Count the quinces.", "Count the sheds.", "Watch the nest."]) {
        if (last.includes(task)) { await release.promise; return "Done."; }
      }
      if (last.includes("Alice orchard.")) return ask("scout", "Count the quinces.", "async");
      if (last.includes("Bob sheds.")) return ask("scout", "Count the sheds.", "async");
      if (last.includes("Bob nests.")) return ask("bird", "Watch the nest.", "async");
      return "Noted.";
    });
    for (const [user, message] of [["alice", "Alice orchard."], ["bob", "Bob sheds."], ["bob", "Bob nests."]] as const) {
      expect((await gateway.send(user, message, { clientSendId: message.replace(/\W/g, "-") })).status).toBe(202);
      await gateway.waitForIdle(user);
    }
    const hidden = await gateway.request("alice", "/api/admin/forks/bird/visibility", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ public: false }),
    });
    expect(hidden.status).toBe(200);
    await check(gateway);
  } finally {
    release.resolve();
    await gateway.close();
  }
}

it("lists only the conversations of the viewer, without runs of agents that the viewer cannot use", () => twoUsers(async (gateway) => {
  expect((await list(gateway, "", "bob")).running.map((item) => item.title)).toEqual(["Bob sheds."]);
  expect((await runList(gateway, "", "bob")).items.map((run) => run.task)).toEqual(["Count the sheds."]);
}), 90_000);

it("counts only the runs that the viewer can see", () => twoUsers(async (gateway) => {
  expect((await list(gateway, "", "bob")).counts).toEqual({ conversations: 1, agents: 1 });
  expect((await runList(gateway, "", "bob")).counts).toEqual({ conversations: 1, agents: 1 });
}), 90_000);

it("offers and applies only the agents of visible runs in the agent filter", () => twoUsers(async (gateway) => {
  expect((await list(gateway, "", "bob")).agents.map((agent) => agent.agentId)).toEqual(["pilot", "scout"]);
  expect((await list(gateway, "?agent=bird", "bob")).running).toEqual([]);
  expect((await runList(gateway, "?agent=bird", "bob")).items).toEqual([]);
  expect((await runList(gateway, "?agent=scout", "bob")).items.map((run) => run.task)).toEqual(["Count the sheds."]);
}), 90_000);

it("finds nothing of another user or of a hidden run in a search", () => twoUsers(async (gateway) => {
  for (const q of ["quinces", "Alice", "nest", "bird"]) {
    expect((await list(gateway, `?q=${q}`, "bob")).running, q).toEqual([]);
    expect((await runList(gateway, `?q=${q}`, "bob")).items, q).toEqual([]);
  }
}), 90_000);

it("titles and searches an attachment-only conversation by its first visible run, below a hidden one", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird] });
  const release = latch();
  const guarding = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Guard the nest.")) { guarding.resolve(); await release.promise; return "Done."; }
      if (last.includes("Count the eggs.")) return ask("bird", "Guard the nest.");
      if (last.includes("Find the secret nest.")) return ask("scout", "Count the eggs.");
      if (last.includes("leaf.txt")) return ask("bird", "Find the secret nest.", "async");
      return "Noted.";
    });
    const inbound = path.join(gateway.home, "media", "inbound");
    await fs.mkdir(inbound, { recursive: true });
    const picture = path.join(inbound, "leaf.txt");
    await fs.writeFile(picture, "A leaf.");
    const sent = await gateway.send("bob", "", { clientSendId: "h-1", attachments: [{ path: picture, mimeType: "text/plain" }] });
    expect(sent.status, sent.ok ? "" : await sent.text()).toBe(202);
    // A run that has not started yet fails when the access goes, and its caller then ends.
    await guarding.promise;
    await until(async () => (await runList(gateway, "", "bob")).items.length === 3);
    const { access } = await list(gateway, "", "bob");
    expect((await gateway.request("alice", "/api/admin/forks/bird/visibility", {
      method: "PATCH", headers: json, body: JSON.stringify({ public: false }),
    })).status).toBe(200);

    const page = await list(gateway, "", "bob");
    const runs = await runList(gateway, "", "bob");
    expect(page.running.map((item) => item.title)).toEqual(["Count the eggs."]);
    // Bird stays in the agent filter, so this tells a client to read its older pages again.
    expect([page.access === access, runs.access === page.access]).toEqual([false, true]);
    expect(runs.items.map((run) => run.origin.title)).toEqual(["Count the eggs."]);
    for (const [run] of [page.running[0]!.runs, runs.items]) {
      expect(run).toMatchObject({ task: "Count the eggs.", parentRunId: null, status: "waiting" });
      expect(run!.waits.map((wait) => wait.runIds)).toEqual([[]]);
      expect(run!.waitingFor).toBeUndefined();
    }
    for (const body of [page, runs]) {
      expect(body.counts).toEqual({ conversations: 1, agents: 0 });
      expect(body.agents.map((agent) => agent.agentId)).toEqual(["bird", "scout"]);
    }
    // "bird" is the caller of the visible run. "pilot" asked only the hidden run.
    for (const [query, found] of [["agent=scout", 1], ["agent=bird", 1], ["agent=pilot", 0], ["q=eggs", 1], ["q=secret", 0], ["q=nest", 0], ["agent=scout&q=eggs", 1]] as const) {
      expect((await list(gateway, `?${query}`, "bob")).running, query).toHaveLength(found);
      expect((await runList(gateway, `?${query}`, "bob")).items, query).toHaveLength(found);
    }
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);

it("drops the runs of an agent from the panel list of several conversations once its access goes", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird] });
  const release = latch();
  const show = async (visible: boolean) => expect((await gateway.request("alice", "/api/admin/forks/bird/visibility", {
    method: "PATCH", headers: json, body: JSON.stringify({ public: visible }),
  })).status).toBe(200);
  try {
    route(gateway, async (last) => {
      if (last.includes("Count the sheds.") || last.includes("Watch the nest.")) { await release.promise; return "Done."; }
      if (last.includes("Plan the sheds.")) return ask("scout", "Count the sheds.", "async");
      if (last.includes("Plan the nests.")) return ask("bird", "Watch the nest.", "async");
      return "Noted.";
    });
    for (const [index, message] of ["Plan the sheds.", "Plan the nests."].entries()) {
      expect((await gateway.send("bob", message, { clientSendId: `n-${index}` })).status).toBe(202);
      await gateway.waitForIdle("bob");
    }
    const panel = async () => {
      const response = await gateway.request("bob", "/api/agents/pilot/agent-runs?conversation=main");
      expect(response.status).toBe(200);
      return await response.json() as { items: { task: string }[]; working: { agentId: string }[]; conversations: { agents: number; runs: number }[] };
    };
    const before = await panel();
    expect(before.items.map((run) => run.task).sort()).toEqual(["Count the sheds.", "Watch the nest."]);
    expect(before.working.map((agent) => agent.agentId).sort()).toEqual(["bird", "scout"]);
    expect(before.conversations).toMatchObject([{ agents: 2, runs: 2 }, { agents: 2, runs: 2 }]);

    await show(false);
    const after = await panel();
    expect(after.items.map((run) => run.task)).toEqual(["Count the sheds."]);
    expect(after.working.map((agent) => agent.agentId)).toEqual(["scout"]);
    expect(after.conversations).toMatchObject([{ agents: 2, runs: 2 }]);
    expect(after.conversations).toHaveLength(1);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 90_000);
