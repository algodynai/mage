import type { AgentConversationDetail, AgentConversationTimelineBar, AgentRunDetail, ExtensionContext } from "@mage/shared";
import Database from "better-sqlite3";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = "local" | "alice" | "bob";
type Answer = string | { tool: string; args: Record<string, string> } | { tool: string; args: Record<string, string> }[] | (string | { tool: string; args: Record<string, string> })[];

const scout = { id: "scout", model: { provider: "faux", model: "fixture" } };
const bird = { id: "bird", model: { provider: "faux", model: "fixture" } };

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** One answer rule for all conversations: concurrent agents call the model in any order. */
function route(gateway: Gateway, rule: (last: string, signal?: AbortSignal) => Answer | Promise<Answer>) {
  gateway.script(...Array.from({ length: 60 }, () => (_model: string, signal: AbortSignal | undefined, request: { messages: { role: string }[] }) =>
    rule(JSON.stringify(request.messages.filter((message) => message.role !== "system").at(-1)), signal)));
}

const ask = (agent: string, message: string, mode = "sync") =>
  ({ tool: "ask_agent", args: { action: "start", agent, message, mode } });

async function until(check: () => Promise<boolean>) {
  await vi.waitFor(async () => expect(await check()).toBe(true), { timeout: 30_000, interval: 50 });
}

async function conversationId(gateway: Gateway, user: User = "local") {
  let id: string | undefined;
  await until(async () => {
    const body = await (await gateway.request(user, "/api/agent-conversations")).json() as { running: { id: string }[]; items: { id: string }[] };
    id = [...body.running, ...body.items][0]?.id;
    return !!id;
  });
  return id!;
}

async function read(gateway: Gateway, id: string, user: User = "local") {
  const response = await gateway.request(user, `/api/agent-conversations/${id}`);
  expect(response.status).toBe(200);
  return await response.json() as AgentConversationDetail;
}

async function readTimeline(gateway: Gateway, id: string, user: User = "local") {
  const response = await gateway.request(user, `/api/agent-conversations/${id}?view=timeline`);
  expect(response.status).toBe(200);
  return await response.json() as AgentConversationDetail;
}

async function firstDetail(gateway: Gateway, id: string) {
  const response = await gateway.request("local", `/api/agent-conversations/${id}/first`);
  expect(response.status).toBe(200);
  return await response.json() as AgentRunDetail;
}

const stop = (gateway: Gateway, id: string, user: User = "local") =>
  gateway.request(user, `/api/agent-conversations/${id}/stop`, { method: "POST" });

it("shows the first agent while a nested run works, while it writes, and after a handoff that reported later", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  const release = latch();
  const write = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Reports from the agents")) { await write.promise; return "Seven crates, **clear** sky."; }
      if (last.includes("Watch the sky.")) { await release.promise; return "Clear sky."; }
      if (last.includes("Clear sky.")) return "Seven crates under a clear sky.";
      if (last.includes("Count the crates.")) return ask("bird", "Watch the sky.");
      if (last.includes("Unrelated question.")) return "Unrelated answer.";
      if (last.includes("Plan the harvest.")) return ask("scout", "Count the crates.", "async");
      return "I asked scout.";
    });
    expect((await gateway.send("local", "Plan the harvest.", { clientSendId: "c-1" })).status).toBe(202);
    const id = await conversationId(gateway);
    await until(async () => (await read(gateway, id)).runs.length === 2);
    const live = await read(gateway, id);
    expect(live.origin).toMatchObject({ agentId: "pilot", conversation: "main", surface: "web", place: "Main" });
    expect(live.endedAt).toBeUndefined();
    expect(live.first).toMatchObject({ id: "first", parentRunId: null, task: "Plan the harvest.", status: "waiting", hop: 0,
      waitingFor: [{ agentId: "scout" }] });
    expect(live.first.replyPreview).toBeUndefined();

    expect((await gateway.send("local", "Unrelated question.", { clientSendId: "c-2" })).status).toBe(202);
    release.resolve();
    await until(async () => (await read(gateway, id)).first.status === "working");
    expect((await read(gateway, id)).endedAt).toBeUndefined();

    write.resolve();
    await until(async () => (await read(gateway, id)).first.status === "done");
    const ended = await read(gateway, id);
    expect(ended.first.replyPreview).toBe("Seven crates, clear sky.");
    expect(ended.runs[0].replyPreview).toBe("Seven crates under a clear sky.");
    expect(ended.endedAt).toBeGreaterThanOrEqual(Math.max(...ended.runs.map((run) => run.endedAt!)));

    const detail = await firstDetail(gateway, id);
    expect(detail.reply).toBe("Seven crates, **clear** sky.");
    expect(detail.path!.map((step) => step.agentId)).toEqual(["pilot"]);
    expect(detail.children!.map((child) => child.agentId)).toEqual(["scout"]);
    const steps = JSON.stringify(detail.steps);
    expect(steps).toContain(ended.runs[0].toolCallId);
    expect(steps).not.toContain("Unrelated");

    const chatRuns = await (await gateway.request("local", "/api/agents/pilot/agent-runs?conversation=main")).json();
    expect(chatRuns.conversations).toEqual([{ id, startedAt: ended.startedAt,
      endedAt: Math.max(...ended.runs.map((run) => run.endedAt!)), agents: 3, working: 0, runs: 3 }]);
    expect((await (await stop(gateway, id)).json())).toEqual({ status: "already_finished" });
  } finally {
    release.resolve();
    write.resolve();
    await gateway.close();
  }
}, 90_000);

it("stops two branches and a nested run, wakes nobody, and keeps no run that starts during the stop", async () => {
  const owl = { id: "owl", model: { provider: "faux", model: "fixture" } };
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird, owl] });
  const hold = latch();
  // One gate for each model call that is in progress when the stop starts and answers with an ask.
  const first = { entered: latch(), release: latch() };
  const nested = { entered: latch(), release: latch() };
  try {
    route(gateway, async (last) => {
      if (last.includes("Weigh the pears.")) { await hold.promise; return "Two kilos."; }
      if (last.includes("Watch the sky.") && !last.includes("Count the crates.")) {
        nested.entered.resolve();
        await nested.release.promise;
        return ask("owl", "Too late from a nested agent.", "async");
      }
      if (last.includes("Count the crates.")) return ask("bird", "Watch the sky.");
      if (last.includes("Plan the harvest.")) return [ask("scout", "Count the crates.", "async"), ask("bird", "Weigh the pears.", "async")];
      // The call of the first agent after its two asks.
      first.entered.resolve();
      await first.release.promise;
      return ask("owl", "Too late from the first agent.", "async");
    });
    expect((await gateway.postMessage("local", "Plan the harvest.", { clientSendId: "s-1" })).status).toBe(202);
    const id = await conversationId(gateway);
    await first.entered.promise;
    await nested.entered.promise;
    expect((await read(gateway, id)).runs).toHaveLength(3);

    let answered = false;
    const stopping = stop(gateway, id).then((response) => { answered = true; return response; });
    await until(async () => (await read(gateway, id)).runs.every((run) => run.status === "stopped"));
    // The stop is still in progress when each model call returns. agent-runs.test.ts covers the refused starts.
    expect(answered).toBe(false);
    nested.release.resolve();
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(answered).toBe(false);
    first.release.resolve();
    hold.resolve();
    expect(await (await stopping).json()).toEqual({ status: "stopped" });
    await gateway.waitForIdle("local");
    await new Promise((resolve) => setTimeout(resolve, 800));
    const stopped = await read(gateway, id);
    expect(stopped.runs.map((run) => run.status)).toEqual(["stopped", "stopped", "stopped"]);
    expect(stopped.first.status).toBe("stopped");
    expect(stopped.first.replyPreview).toBeUndefined();
    expect(stopped.endedAt).toBeDefined();

    await gateway.restart();
    await new Promise((resolve) => setTimeout(resolve, 800));
    const restarted = await read(gateway, id);
    expect(restarted.runs).toHaveLength(3);
    expect(restarted.endedAt).toBeDefined();
    const list = await (await gateway.request("local", "/api/agent-conversations")).json() as { running: unknown[]; items: unknown[] };
    expect(list.running).toEqual([]);
    expect(list.items).toHaveLength(1);
    expect(JSON.stringify((await gateway.waitForIdle("local")).items)).not.toContain("Reports from the agents");
    expect(await (await stop(gateway, id)).json()).toEqual({ status: "already_finished" });
  } finally {
    hold.resolve();
    first.release.resolve();
    nested.release.resolve();
    await gateway.close();
  }
}, 90_000);

const json = { "Content-Type": "application/json" };

it("counts a second handoff from the woken turn, stops a first agent that waits in its turn, and leaves a newer request alone", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  const hold = latch();
  const other = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Other request.")) { await other.promise; return "Other answer."; }
      if (last.includes("Watch the sky.")) { await hold.promise; return "Clear sky."; }
      if (last.includes("Reports from the agents")) return ask("bird", "Watch the sky.");
      if (last.includes("Count the crates.")) return "Seven.";
      if (last.includes("Plan the harvest.")) return ask("scout", "Count the crates.", "async");
      return "I asked scout.";
    });
    expect((await gateway.send("local", "Plan the harvest.", { clientSendId: "h-1" })).status).toBe(202);
    const id = await conversationId(gateway);
    await until(async () => (await read(gateway, id)).runs.length === 2);
    expect((await read(gateway, id)).first).toMatchObject({ status: "waiting", waitingFor: [{ agentId: "bird" }] });
    // The woken turn waits in its own ask_agent call. The next request waits behind it.
    expect((await gateway.postMessage("local", "Other request.", { clientSendId: "h-2" })).status).toBe(202);

    const stopping = stop(gateway, id);
    await until(async () => (await read(gateway, id)).runs.at(-1)!.status === "stopped");
    hold.resolve();
    expect(await (await stopping).json()).toEqual({ status: "stopped" });
    other.resolve();
    expect(JSON.stringify((await gateway.waitForIdle("local")).items)).toContain("Other answer.");
    const stopped = await read(gateway, id);
    expect(stopped.first.status).toBe("stopped");
    expect(stopped.runs.map((run) => run.status)).toEqual(["done", "stopped"]);
  } finally {
    hold.resolve();
    other.resolve();
    await gateway.close();
  }
}, 90_000);

it("keeps the row of the first agent without steps and reply when its thread is deleted", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  try {
    route(gateway, (last) => last.includes("Count the crates.") ? "Seven."
      : last.includes("How many crates?") ? ask("scout", "Count the crates.") : "Noted.");
    expect((await gateway.send("local", "Seed.", { clientSendId: "t-0" })).status).toBe(202);
    const window = await (await gateway.request("local", "/api/agents/pilot/feed")).json() as { items: { id: string; role: string }[] };
    const created = await gateway.request("local", "/api/agents/pilot/threads", {
      method: "POST", headers: json, body: JSON.stringify({ anchorMessageId: window.items.find((item) => item.role === "assistant")!.id }),
    });
    const { id: thread, generation } = await created.json() as { id: string; generation: number };
    expect((await gateway.send("local", "How many crates?", { clientSendId: "t-1", sessionId: `thread:${thread}` })).status).toBe(202);
    const id = await conversationId(gateway);
    await until(async () => (await read(gateway, id)).first.status === "done");
    expect((await read(gateway, id)).origin.conversation).toBe(`thread:${thread}`);
    expect((await read(gateway, id)).first.replyPreview).toBe("Noted.");

    expect((await gateway.request("local", `/api/agents/pilot/threads/${thread}/close`, { method: "POST", headers: json, body: JSON.stringify({ generation }) })).status).toBe(200);
    expect((await read(gateway, id)).first.replyPreview).toBe("Noted.");
    expect((await gateway.request("local", `/api/agents/pilot/threads/${thread}`, { method: "DELETE" })).status).toBe(204);
    const gone = await read(gateway, id);
    expect(gone.first).toMatchObject({ status: "done", task: "How many crates?" });
    expect(gone.first.replyPreview).toBeUndefined();
    expect(gone.first.endedAt).toBeUndefined();
    expect((await firstDetail(gateway, id)).steps.items).toEqual([]);
    const { timeline } = await readTimeline(gateway, id);
    expect(timeline!.bars.first.map((bar) => bar.kind)).toEqual(["unknown"]);
    expect(timeline!.asides).toBeUndefined();
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives one answer for a conversation of another user, without a visible run, or unknown, and hides a hidden run", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird] });
  const hide = async (agent: string) => expect((await gateway.request("alice", `/api/admin/forks/${agent}/visibility`, {
    method: "PATCH", headers: json, body: JSON.stringify({ public: false }),
  })).status).toBe(200);
  try {
    route(gateway, (last) => last.includes("Count the crates.") ? "Seven." : last.includes("Watch the sky.") ? "Clear."
      : last.includes("Plan the harvest.") ? [ask("scout", "Count the crates."), ask("bird", "Watch the sky.")] : "Noted.");
    expect((await gateway.send("bob", "Plan the harvest.", { clientSendId: "p-1" })).status).toBe(202);
    const id = await conversationId(gateway, "bob");
    const answers = async (user: User, conversation: string) => Promise.all(([["", "GET"], ["?view=timeline", "GET"], ["/first", "GET"], ["/stop", "POST"]] as const)
      .map(async ([suffix, method]) => {
        const response = await gateway.request(user, `/api/agent-conversations/${conversation}${suffix}`, { method });
        return [response.status, await response.text()];
      }));
    const unknown = await answers("bob", "00000000-0000-4000-8000-000000000000");
    expect(unknown.map(([status]) => status)).toEqual([404, 404, 404, 404]);
    expect(await answers("alice", id)).toEqual(unknown);

    await hide("bird");
    const hidden = await read(gateway, id, "bob");
    expect(hidden.runs.map((run) => run.agentId)).toEqual(["scout"]);
    expect(JSON.stringify(hidden.runs)).not.toContain("Watch the sky.");
    const first = await (await gateway.request("bob", `/api/agent-conversations/${id}/first`)).text();
    // A member has no Full view, so the page shows the simple view also for the first agent.
    expect(JSON.parse(first)).toMatchObject({ fullView: false });
    expect(first).toContain("Count the crates.");
    expect(first).not.toContain("Watch the sky.");

    await hide("scout");
    expect(await answers("bob", id)).toEqual(unknown);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("says that a request came from the channel where it was written", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    additionalAgents: [scout],
    startChannels(context) {
      ctx = context;
      ctx.registerChannelOwnerResolver!("slack", () => "local");
      ctx.registerDeliverySink("slack", async () => ({ receipt: "receipt" }));
    },
  });
  try {
    route(gateway, (last) => last.includes("Count the crates.") ? "Seven."
      : last.includes("How many crates?") ? ask("scout", "Count the crates.") : "Seven crates.");
    expect(await ctx.submitChannelInput!({
      agentId: "pilot", owner: "local", surface: "slack", requestId: "slack:T-garden:D-orchard:Ev-1",
      actor: { surface: "slack", team: "T-garden", id: "U-gardener", name: "Morgan" },
      route: { sink: "slack", destination: { channel: "D-orchard" },
        ingress: { surface: "slack", team: "T-garden", botKey: "pilot", channel: "D-orchard" } },
      text: "How many crates?",
    })).toMatchObject({ status: "admitted" });
    const id = await conversationId(gateway);
    await until(async () => (await read(gateway, id)).first.status === "done");
    expect(await read(gateway, id)).toMatchObject({ origin: { surface: "slack", conversation: "main" },
      first: { task: "How many crates?", replyPreview: "Seven crates." } });
  } finally {
    await gateway.close();
  }
}, 90_000);

it("names no hidden agent between visible ones: not as a caller, in the path, or in a list marker of a reply", async () => {
  const owl = { id: "owl", model: { provider: "faux", model: "fixture" } };
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird, owl] });
  try {
    // scout asks owl, owl asks bird.
    let owlAsked = false;
    route(gateway, (last) => {
      if (last.includes("Watch the sky.")) return "**Clear** sky.\n\n- no clouds";
      if (last.includes("Weigh the pears.")) { if (!owlAsked) { owlAsked = true; return ask("bird", "Watch the sky."); } return "Two kilos."; }
      if (last.includes("Clear** sky")) return "Two kilos.";
      if (last.includes("Count the crates.")) return ask("owl", "Weigh the pears.");
      if (last.includes("Two kilos.")) return "Seven.";
      if (last.includes("Plan the harvest.")) return ask("scout", "Count the crates.");
      return "Noted.";
    });
    expect((await gateway.send("bob", "Plan the harvest.", { clientSendId: "v-1" })).status).toBe(202);
    const id = await conversationId(gateway, "bob");
    await until(async () => (await read(gateway, id, "bob")).first.status === "done");
    expect((await gateway.request("alice", "/api/admin/forks/owl/visibility", {
      method: "PATCH", headers: json, body: JSON.stringify({ public: false }),
    })).status).toBe(200);

    const page = await read(gateway, id, "bob");
    const [asked, below] = page.runs;
    expect(below).toMatchObject({ agentId: "bird", parentRunId: asked.id, callerAgentId: "scout", replyPreview: "Clear sky. no clouds" });
    const detail = await (await gateway.request("bob", `/api/agents/bird/agent-runs/${below.id}?tree=visible`));
    expect(detail.status).toBe(200);
    const body = await detail.json() as AgentRunDetail;
    expect(body).toMatchObject({ callerAgentId: "scout", parentRunId: asked.id });
    expect(body.path!.map((step) => step.agentId)).toEqual(["pilot", "scout", "bird"]);
    const above = await (await gateway.request("bob", `/api/agents/scout/agent-runs/${asked.id}?tree=visible`)).json() as AgentRunDetail;
    expect(above.children!.map((child) => child.agentId)).toEqual(["bird"]);
    const plain = await (await gateway.request("bob", `/api/agents/bird/agent-runs/${below.id}`)).json() as AgentRunDetail;
    expect(plain).toEqual(body);
    expect(JSON.stringify([page, body, above])).not.toMatch(/owl/i);
    const whole = await readTimeline(gateway, id, "bob");
    expect(Object.keys(whole.timeline!.bars).sort()).toEqual(["first", asked.id, below.id].sort());
    // scout waited only for the run of owl, which bob cannot see.
    expect(whole.timeline!.bars[asked.id].filter((bar) => bar.kind === "wait")).toMatchObject([{ kind: "wait" }]);
    expect(whole.timeline!.bars[asked.id].some((bar) => bar.runs)).toBe(false);
    expect(JSON.stringify(whole)).not.toMatch(/owl|Weigh the pears/i);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives no ID and no label of a hidden live run, and no handoff wait in the plain answer", async () => {
  const owl = { id: "owl", model: { provider: "faux", model: "fixture" } };
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, owl] });
  const hold = latch();
  try {
    let asked = false;
    route(gateway, async (last) => {
      if (last.includes("Weigh the pears.") && !last.includes("Count the crates.")) { await hold.promise; return "Two kilos."; }
      if (last.includes("Count the crates.") && !asked) {
        asked = true;
        return ["» Tallying the quince ledger\n", ask("owl", "Weigh the pears.", "async")];
      }
      if (last.includes("Plan the harvest.")) return ask("scout", "Count the crates.");
      return "I asked.";
    });
    expect((await gateway.postMessage("bob", "Plan the harvest.", { clientSendId: "l-1" })).status).toBe(202);
    const id = await conversationId(gateway, "bob");
    await until(async () => (await read(gateway, id, "bob")).runs[0]?.status === "waiting" &&
      (await read(gateway, id, "bob")).runs.length === 2);
    const hidden = (await read(gateway, id, "bob")).runs[1].id;
    expect((await gateway.request("alice", "/api/admin/forks/owl/visibility", {
      method: "PATCH", headers: json, body: JSON.stringify({ public: false }),
    })).status).toBe(200);

    const page = await read(gateway, id, "bob");
    expect(page.runs).toHaveLength(1);
    expect(page.runs[0].waits).toEqual([]);
    const live = await readTimeline(gateway, id, "bob");
    expect(live.timeline!.bars[page.runs[0].id].at(-1)).toMatchObject({ kind: "wait" });
    const whole = JSON.stringify([page, live]);
    expect(whole).not.toContain(hidden);
    expect(whole).not.toMatch(/owl|Weigh the pears|quince/i);
  } finally {
    hold.resolve();
    await gateway.close();
  }
}, 90_000);

it("says Failed for a first agent whose turn failed, also without the stored request of its turn", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  try {
    route(gateway, (last) => {
      if (last.includes("Count the crates.")) return "Seven.";
      if (last.includes("How many crates?")) return ask("scout", "Count the crates.");
      throw new Error("The model broke.");
    });
    expect((await gateway.send("local", "How many crates?", { clientSendId: "f-1" })).status).toBe(202);
    const id = await conversationId(gateway);
    await until(async () => (await read(gateway, id)).first.status === "failed");
    // A conversation from before this page has only its turn key.
    const database = new Database(path.join(gateway.home, "agent-runs.sqlite"));
    database.prepare("UPDATE conversations SET turn_request = NULL").run();
    database.close();
    expect((await read(gateway, id)).first.status).toBe("failed");
  } finally {
    await gateway.close();
  }
}, 90_000);

it("keeps the result of a finished run, and drops one that arrives while Stop conversation is in progress", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  const count = latch();
  const sky = latch();
  const asked = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Count the crates.")) { await count.promise; return "Seven."; }
      if (last.includes("Watch the sky.")) { asked.resolve(); await sky.promise; return "Clear sky."; }
      if (last.includes("Plan the harvest.")) return [ask("scout", "Count the crates."), ask("bird", "Watch the sky.")];
      return "Must not be written.";
    });
    expect((await gateway.postMessage("local", "Plan the harvest.", { clientSendId: "e-1" })).status).toBe(202);
    const id = await conversationId(gateway);
    const outcomes = async () => Object.fromEntries((await read(gateway, id)).runs
      .map((run) => [run.agentId, { status: run.status, reply: run.replyPreview }]));
    await until(async () => (await read(gateway, id)).runs.length === 2);
    await asked.promise;
    count.resolve();
    await until(async () => (await outcomes()).scout?.status === "done");
    // bird's model call is in progress, and it answers only after the stop marked its run.
    let answered = false;
    const stopping = stop(gateway, id).then((response) => { answered = true; return response; });
    await until(async () => (await outcomes()).bird?.status === "stopped");
    expect(answered).toBe(false);
    sky.resolve();
    expect((await stopping).status).toBe(200);
    await gateway.waitForIdle("local");
    const stopped = await read(gateway, id);
    expect(await outcomes()).toEqual({ scout: { status: "done", reply: "Seven." }, bird: { status: "stopped", reply: undefined } });
    expect(stopped.first.status).toBe("stopped");
    expect(stopped.endedAt).toBeDefined();
  } finally {
    count.resolve();
    sky.resolve();
    await gateway.close();
  }
}, 90_000);

it("names no hidden agent in the live steps or as the one that stopped a run, and reads a run by its conversation", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird] });
  const sky = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Watch the sky.")) { await sky.promise; return "Clear."; }
      if (last.includes("Count the crates.")) return ask("bird", "Watch the sky.");
      return last.includes("Plan the harvest.") ? ask("scout", "Count the crates.") : "Noted.";
    });
    expect((await gateway.postMessage("bob", "Plan the harvest.", { clientSendId: "h-1" })).status).toBe(202);
    const id = await conversationId(gateway, "bob");
    await until(async () => (await read(gateway, id, "bob")).runs.length === 2);
    const asked = (await read(gateway, id, "bob")).runs[0]!;
    const detail = async () => await (await gateway.request("bob", `/api/agent-conversations/${id}/runs/${asked.id}`)).json() as AgentRunDetail;
    await until(async () => !!(await detail()).steps.live?.toolCalls.length);

    expect((await gateway.request("alice", "/api/admin/forks/bird/visibility", {
      method: "PATCH", headers: json, body: JSON.stringify({ public: false }),
    })).status).toBe(200);
    const hidden = await detail();
    expect(hidden.steps.live).not.toBeNull();
    expect(JSON.stringify(hidden)).not.toMatch(/bird|Watch the sky/i);
    expect((await gateway.request("alice", `/api/agent-conversations/${id}/runs/${asked.id}`)).status).toBe(404);
    // The stop answers after the model call ends, and this fake call ends only on release.
    const stop = gateway.request("bob", `/api/agent-conversations/${id}/runs/${asked.id}/stop`, { method: "POST" });
    await until(async () => (await detail()).status === "stopped");
    sky.resolve();
    expect((await stop).status).toBe(200);
    await until(async () => (await read(gateway, id, "bob")).first.status === "done");
  } finally {
    sky.resolve();
    await gateway.close();
  }
}, 90_000);

const tick = {
  agentId: "pilot", owner: "local", jobId: "brief", jobName: "Morning brief", tickTime: 1_790_000_000_000,
  prompt: "Prepare the brief.", schedule: { cron: "15 10 * * 1-5", tz: "UTC" },
};
const jobKey = "job:brief:1790000000000";

async function backgroundGateway() {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird], startChannels(context) { ctx = context; } });
  return { gateway, ctx };
}

const backgroundDigests = async (gateway: Gateway) =>
  (await (await gateway.request("local", "/api/agents/pilot/feed")).json() as { items: { role: string; kind?: string; status?: string }[] }).items
    .filter((item) => item.role === "event" && item.kind === "background");

it.each(["job", "webhook"] as const)("shows the first agent of a %s conversation, and Stop conversation ends its background run", async (kind) => {
  const { gateway, ctx } = await backgroundGateway();
  let reports = 0;
  try {
    route(gateway, async (last, signal) => {
      // The stop aborts this model call, so the held answer must end then.
      if (last.includes("Watch the sky.")) { await new Promise((resolve) => signal?.addEventListener("abort", resolve)); return "Clear sky."; }
      if (last.includes("Reports from the agents")) { reports += 1; return "Woken."; }
      if (last.includes("Count the crates.")) return ask("bird", "Watch the sky.");
      if (last.includes("Prepare the brief.")) return ask("scout", "Count the crates.", "async");
      return "I asked scout.";
    });
    let outcome: Promise<string>;
    if (kind === "job") {
      outcome = ctx.runJobTick!({ ...tick, signal: new AbortController().signal }).then(() => "done", () => "stopped");
    } else {
      const admitted = await ctx.submitWebhookInput!({ agentId: "pilot", owner: "local", name: "brief", requestId: "main", text: "Prepare the brief." });
      if (admitted.status !== "admitted" || !admitted.settled) throw new Error("The webhook was not admitted.");
      outcome = admitted.settled;
    }
    const id = await conversationId(gateway);
    await until(async () => (await read(gateway, id)).runs.length === 2);
    await until(async () => (await firstDetail(gateway, id)).steps.items.length > 0);
    const live = await read(gateway, id);
    const source = kind === "job" ? { kind, name: "Morning brief", run: jobKey } : { kind, name: "brief", run: "webhook:brief:main" };
    expect(live.origin.source).toMatchObject(source);
    expect(live.first.origin.source).toMatchObject(source);
    expect(live.first.status).toBe("waiting");
    const { timeline } = await readTimeline(gateway, id);
    const waiting = timeline!.bars.first.at(-1)!;
    expect(waiting).toMatchObject({ kind: "wait", runs: [{ name: "scout" }] });
    expect(waiting.endedAt).toBeUndefined();
    expect(waiting.chatFree).toBeUndefined();
    expect(timeline!.asides).toBeUndefined();

    expect(await (await stop(gateway, id)).json()).toEqual({ status: "stopped" });
    expect(await outcome).toBe("stopped");
    await until(async () => (await backgroundDigests(gateway)).length === 1);
    expect(await backgroundDigests(gateway)).toMatchObject([{ status: "aborted" }]);
    const stopped = await read(gateway, id);
    expect(stopped.first.status).toBe("stopped");
    expect(stopped.endedAt).toBeDefined();
    expect(stopped.runs.map((run) => run.status)).toEqual(["stopped", "stopped"]);
    expect(reports).toBe(0);
  } finally {
    await gateway.close();
  }
}, 90_000);

const kinds = (bars: AgentConversationTimelineBar[]) => bars.map((bar) => bar.kind);

it("cuts a sync answer into work and waiting, starts at the request, and changes nothing without view=timeline", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  let sent = 0;
  try {
    route(gateway, async (last) => {
      if (last.includes("Count the crates.")) { await new Promise((resolve) => setTimeout(resolve, 200)); return "Seven."; }
      if (last.includes("Unrelated question.")) return "Unrelated answer.";
      if (last.includes("Plan the harvest.")) {
        // The first agent works before it asks.
        await new Promise((resolve) => setTimeout(resolve, 300));
        return ask("scout", "Count the crates.");
      }
      return "Seven crates.";
    });
    sent = Date.now();
    expect((await gateway.send("local", "Plan the harvest.", { clientSendId: "w-1" })).status).toBe(202);
    const id = await conversationId(gateway);
    await until(async () => (await read(gateway, id)).first.status === "done");
    const plain = await read(gateway, id);
    expect(plain).not.toHaveProperty("timeline");
    expect(plain.startedAt - sent).toBeLessThan(250);
    expect(plain.runs[0].startedAt - plain.startedAt).toBeGreaterThanOrEqual(300);

    const { timeline, ...rest } = await readTimeline(gateway, id);
    expect(rest).toEqual(plain);
    const first = timeline!.bars.first;
    expect(kinds(first)).toEqual(["work", "wait", "work"]);
    expect(first[0].startedAt).toBe(plain.startedAt);
    expect(first[1].runs).toEqual([{ runId: plain.runs[0].id, name: "scout" }]);
    expect(first.at(-1)!.endedAt).toBeLessThanOrEqual(plain.endedAt!);
    expect(timeline!.bars[plain.runs[0].id]).toEqual(
      [{ kind: "work", startedAt: plain.runs[0].startedAt, endedAt: plain.runs[0].endedAt }]);
    expect(timeline!.asides).toBeUndefined();
  } finally {
    await gateway.close();
  }
}, 90_000);

it("shows one wait for two sync questions at once", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  try {
    route(gateway, async (last) => {
      if (last.includes("Count the crates.") || last.includes("Watch the sky.")) {
        if (!last.includes("Plan the harvest.")) { await new Promise((resolve) => setTimeout(resolve, 200)); return "Done."; }
      }
      if (last.includes("Plan the harvest.")) return [ask("scout", "Count the crates."), ask("bird", "Watch the sky.")];
      return "Noted.";
    });
    expect((await gateway.send("local", "Plan the harvest.", { clientSendId: "b-1" })).status).toBe(202);
    const id = await conversationId(gateway);
    await until(async () => (await read(gateway, id)).first.status === "done");
    const { timeline } = await readTimeline(gateway, id);
    const waits = timeline!.bars.first.filter((bar) => bar.kind === "wait");
    expect(waits).toHaveLength(1);
    expect(waits[0].runs!.map((run) => run.name).sort()).toEqual(["bird", "scout"]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("shows a free chat between handoffs, an aside, and the live label of the woken turn", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [scout, bird] });
  const count = latch();
  const watch = latch();
  const write = latch();
  try {
    route(gateway, async (last) => {
      if (last.includes("Watch the sky.")) { await watch.promise; return "Clear sky."; }
      if (last.includes("Clear sky.")) { await write.promise; return "Seven crates, clear sky."; }
      if (last.includes("Reports from the agents")) return ask("bird", "Watch the sky.", "async");
      if (last.includes("Count the crates.")) { await count.promise; return "Seven."; }
      if (last.includes("Unrelated question.")) return "Unrelated answer.";
      if (last.includes("Plan the harvest.")) return ask("scout", "Count the crates.", "async");
      return "I asked.";
    });
    expect((await gateway.send("local", "Plan the harvest.", { clientSendId: "a-1" })).status).toBe(202);
    const id = await conversationId(gateway);
    await gateway.waitForIdle("local").catch(() => {});
    expect((await gateway.send("local", "Unrelated question.", { clientSendId: "a-2" })).status).toBe(202);
    await until(async () => !!(await readTimeline(gateway, id)).timeline!.asides?.[0]?.endedAt);
    const handed = (await readTimeline(gateway, id)).timeline!;
    expect(handed.asides).toHaveLength(1);
    expect(handed.bars.first.at(-1)).toMatchObject({ kind: "wait", chatFree: true, runs: [{ name: "scout" }] });
    expect(handed.bars.first.at(-1)!.endedAt).toBeUndefined();

    count.resolve();
    await until(async () => (await read(gateway, id)).runs.length === 2 &&
      !!(await readTimeline(gateway, id)).timeline!.bars.first.at(-1)!.runs?.some((run) => run.name === "bird"));
    watch.resolve();
    await until(async () => (await read(gateway, id)).first.status === "working");
    const live = (await readTimeline(gateway, id)).timeline!.bars.first.at(-1)!;
    expect(live).toMatchObject({ kind: "work", label: "Thinking…" });
    expect(live.endedAt).toBeUndefined();

    write.resolve();
    await until(async () => (await read(gateway, id)).first.status === "done");
    const ended = (await readTimeline(gateway, id)).timeline!;
    expect(kinds(ended.bars.first)).toEqual(["work", "wait", "work", "wait", "work"]);
    expect(ended.bars.first.filter((bar) => bar.kind === "wait").map((bar) => bar.runs!.map((run) => run.name))).toEqual([["scout"], ["bird"]]);
    expect(ended.asides).toHaveLength(1);
  } finally {
    count.resolve();
    watch.resolve();
    write.resolve();
    await gateway.close();
  }
}, 90_000);

it("answers 404 for a run of another conversation and for a hidden run, and lets both go on", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird] });
  const hold = latch();
  const show = async (visible: boolean) => expect((await gateway.request("alice", "/api/admin/forks/bird/visibility", {
    method: "PATCH", headers: json, body: JSON.stringify({ public: visible }),
  })).status).toBe(200);
  try {
    route(gateway, async (last) => {
      if (last.includes("Count the crates.") || last.includes("Count the tiles.")) { await hold.promise; return "Done."; }
      if (last.includes("Plan the harvest.")) return ask("scout", "Count the crates.", "async");
      if (last.includes("Plan the roof.")) return ask("bird", "Count the tiles.", "async");
      return "I asked.";
    });
    for (const [index, message] of ["Plan the harvest.", "Plan the roof."].entries()) {
      expect((await gateway.send("bob", message, { clientSendId: `w-${index}` })).status).toBe(202);
      await gateway.waitForIdle("bob");
    }
    const rows = async () => (await (await gateway.request("bob", "/api/agent-conversations")).json() as
      { running: { id: string; title: string; runs: { id: string; status: string }[] }[] }).running;
    const all = await rows();
    const harvest = all.find((row) => row.title === "Plan the harvest.")!;
    const roof = all.find((row) => row.title === "Plan the roof.")!;
    const tiles = roof.runs[0]!.id;
    const answers = async (conversation: string, run: string) => Promise.all(([["", "GET"], ["/stop", "POST"]] as const)
      .map(async ([suffix, method]) => {
        const response = await gateway.request("bob", `/api/agent-conversations/${conversation}/runs/${run}${suffix}`, { method });
        return [response.status, await response.json()];
      }));
    const notFound = [[404, { error: "Not found" }], [404, { error: "Not found" }]];

    expect(await answers(harvest.id, tiles)).toEqual(notFound);
    expect(await answers(harvest.id, "00000000-0000-4000-8000-000000000000")).toEqual(notFound);
    expect((await answers(roof.id, harvest.runs[0]!.id))).toEqual(notFound);
    expect((await gateway.request("bob", `/api/agent-conversations/${roof.id}/runs/${tiles}`)).status).toBe(200);

    await show(false);
    expect(await answers(roof.id, tiles)).toEqual(notFound);
    expect(await answers(harvest.id, tiles)).toEqual(notFound);
    await show(true);
    expect((await rows()).flatMap((row) => row.runs.map((run) => run.status))).toEqual(["working", "working"]);
  } finally {
    hold.resolve();
    await gateway.close();
  }
}, 90_000);

it("gives the same row of a run below a hidden agent in the outline, the first agent and the run detail", async () => {
  const owl = { id: "owl", model: { provider: "faux", model: "fixture" } };
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird, owl] });
  try {
    // pilot asks scout, scout asks owl, owl asks bird.
    let owlAsked = false;
    route(gateway, (last) => {
      if (last.includes("Watch the sky.")) return "Clear.";
      if (last.includes("Weigh the pears.")) { if (!owlAsked) { owlAsked = true; return ask("bird", "Watch the sky."); } return "Two kilos."; }
      if (last.includes("Clear.")) return "Two kilos.";
      if (last.includes("Count the crates.")) return ask("owl", "Weigh the pears.");
      if (last.includes("Two kilos.")) return "Seven.";
      if (last.includes("Plan the harvest.")) return ask("scout", "Count the crates.");
      return "Noted.";
    });
    expect((await gateway.send("bob", "Plan the harvest.", { clientSendId: "r-1" })).status).toBe(202);
    const id = await conversationId(gateway, "bob");
    await until(async () => (await read(gateway, id, "bob")).first.status === "done");
    expect((await gateway.request("alice", "/api/admin/forks/owl/visibility", {
      method: "PATCH", headers: json, body: JSON.stringify({ public: false }),
    })).status).toBe(200);
    const get = async <T>(at: string) => {
      const response = await gateway.request("bob", "/api/agent-conversations" + at);
      expect(response.status).toBe(200);
      return await response.json() as T;
    };

    const outline = await read(gateway, id, "bob");
    const [asked, below] = outline.runs;
    const listed = (await get<{ items: { runs: AgentConversationDetail["runs"] }[] }>("")).items[0]!.runs;
    const flat = (await get<{ items: AgentConversationDetail["runs"] }>("/runs")).items;
    // Only the outline and the run detail move the run to the caller that the viewer can see.
    expect([asked!.callerAgentId, below!.callerAgentId, below!.parentRunId]).toEqual(["pilot", "scout", asked!.id]);
    for (const rows of [listed, flat]) {
      expect(rows.map((run) => [run.id, run.callerAgentId, run.parentRunId]).sort())
        .toEqual([[asked!.id, "pilot", null], [below!.id, "owl", asked!.id]].sort());
    }
    const first = await get<AgentRunDetail>(`/${id}/first`);
    expect(first.children).toEqual([asked]);
    for (const { replyPreview, ...row } of [asked!, below!]) {
      expect(replyPreview).toBeDefined();
      expect(await get<AgentRunDetail>(`/${id}/runs/${row.id}`)).toMatchObject(row);
    }
    const detail = await get<AgentRunDetail>(`/${id}/runs/${below!.id}`);
    expect(detail.path!.map((step) => step.agentId)).toEqual(["pilot", "scout", "bird"]);
    expect(detail.origin).toEqual(below!.origin);
    expect(JSON.stringify([outline, first, detail])).not.toMatch(/owl/i);
  } finally {
    await gateway.close();
  }
}, 90_000);

const owl = { id: "owl", model: { provider: "faux", model: "fixture" } };

/** The three requests that give the detail of a run of `scout`. */
async function runDetails(gateway: Gateway, id: string, runId: string) {
  return await Promise.all([
    `/api/agent-conversations/${id}/runs/${runId}`,
    `/api/agents/scout/agent-runs/${runId}`,
    `/api/agents/scout/agent-runs/${runId}?tree=visible`,
  ].map(async (at) => {
    const response = await gateway.request("bob", at);
    expect(response.status).toBe(200);
    return await response.json() as AgentRunDetail;
  }));
}

async function hideOwl(gateway: Gateway) {
  expect((await gateway.request("alice", "/api/admin/forks/owl/visibility", {
    method: "PATCH", headers: json, body: JSON.stringify({ public: false }),
  })).status).toBe(200);
}

it("gives no name, task or reply of an agent that the viewer cannot use after a finished sync ask", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, owl] });
  try {
    route(gateway, (last) => {
      if (last.includes("Two kilos.")) return "Counted.";
      if (last.includes("Weigh the pears.") && !last.includes("Count the crates.")) return "Two kilos.";
      if (last.includes("Count the crates.")) return ask("owl", "Weigh the pears.");
      return last.includes("Plan the harvest.") ? ask("scout", "Count the crates.") : "Noted.";
    });
    expect((await gateway.send("bob", "Plan the harvest.", { clientSendId: "s-1" })).status).toBe(202);
    const id = await conversationId(gateway, "bob");
    await until(async () => (await read(gateway, id, "bob")).first.status === "done");
    const asked = (await read(gateway, id, "bob")).runs[0]!;
    for (const detail of await runDetails(gateway, id, asked.id)) {
      expect(JSON.stringify(detail.steps)).toContain("Weigh the pears.");
      expect(JSON.stringify(detail.steps)).toContain("Two kilos.");
      expect(detail.children!.map((child) => child.agentId)).toEqual(["owl"]);
    }

    await hideOwl(gateway);
    for (const detail of await runDetails(gateway, id, asked.id)) {
      expect(detail.reply).toBe("Counted.");
      expect(JSON.stringify(detail)).not.toMatch(/owl|Weigh the pears|Two kilos/i);
    }
  } finally {
    await gateway.close();
  }
}, 90_000);

it("keeps a refused ask_agent call for a viewer who can use each agent", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, owl] });
  try {
    route(gateway, (last) => {
      // The result of the refused call.
      if (last.includes("walrus")) return "Nobody to ask.";
      if (last.includes("Count the crates.")) return ask("walrus", "Weigh the pears.");
      return last.includes("Plan the harvest.") ? ask("scout", "Count the crates.") : "Noted.";
    });
    expect((await gateway.send("bob", "Plan the harvest.", { clientSendId: "u-1" })).status).toBe(202);
    const id = await conversationId(gateway, "bob");
    await until(async () => (await read(gateway, id, "bob")).first.status === "done");
    const asked = (await read(gateway, id, "bob")).runs[0]!;
    for (const detail of await runDetails(gateway, id, asked.id)) {
      expect(detail.steps.items.flatMap((item) => item.toolCalls)).toMatchObject([
        { name: "ask_agent", arguments: { agent: "walrus" }, isError: true },
      ]);
    }
  } finally {
    await gateway.close();
  }
}, 90_000);

it("sends no label of a pending ask to a viewer who cannot use each agent", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, owl],
    tokensPerSecond: 200, fauxTokenSize: { min: 4, max: 4 } });
  try {
    route(gateway, (last) => {
      // About 8 seconds of streamed arguments: the call is not stored before the checks end.
      if (last.includes("Count the crates.")) return ["» Asking owl about pears\n", ask("owl", "Weigh the pears. ".repeat(400))];
      return last.includes("Plan the harvest.") ? ask("scout", "Count the crates.") : "Noted.";
    });
    expect((await gateway.postMessage("bob", "Plan the harvest.", { clientSendId: "n-1" })).status).toBe(202);
    const id = await conversationId(gateway, "bob");
    await until(async () => (await read(gateway, id, "bob")).runs.length === 1);
    const asked = (await read(gateway, id, "bob")).runs[0]!;
    let details: AgentRunDetail[] = [];
    await until(async () => {
      details = await runDetails(gateway, id, asked.id);
      return details.every((detail) => !!detail.steps.live?.activity);
    });
    expect(details.map((detail) => detail.steps.live!.activity)).toEqual(Array(3).fill("Asking owl about pears"));

    await hideOwl(gateway);
    for (const detail of await runDetails(gateway, id, asked.id)) {
      expect(detail.status).toBe("working");
      expect(detail.steps.live).not.toBeNull();
      expect(detail.steps.live!.activity).toBeUndefined();
    }
    // The call is still not stored.
    expect((await read(gateway, id, "bob")).runs).toHaveLength(1);
    expect((await gateway.request("bob", `/api/agent-conversations/${id}/stop`, { method: "POST" })).status).toBe(200);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("keeps the calls to a deleted agent out of a run detail, and the label and refused call of an unrelated run", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, owl], extraConfig: { agentManagement: "admin" },
    tokensPerSecond: 200, fauxTokenSize: { min: 4, max: 4 } });
  try {
    route(gateway, (last) => {
      // The result of the refused call. The next call streams long enough for the checks.
      if (last.includes("walrus")) return ["» Asking walrus about plums\n", ask("walrus", "Weigh the plums. ".repeat(400))];
      if (last.includes("Check the plums.")) return ask("walrus", "Weigh once.");
      if (last.includes("Sort the plums.")) return ask("scout", "Check the plums.");
      // The result of the list call. The reply of scout must not repeat it.
      if (last.includes("items")) return "Listed.";
      if (last.includes("Two kilos.")) return "Counted.";
      if (last.includes("List the runs.")) return { tool: "ask_agent", args: { action: "list" } };
      if (last.includes("Review the ledger.")) return ask("scout", "List the runs.");
      if (last.includes("Weigh the pears.") && !last.includes("Count the crates.")) return "Two kilos.";
      if (last.includes("Count the crates.")) return ask("owl", "Weigh the pears.");
      return last.includes("Plan the harvest.") ? ask("scout", "Count the crates.") : "Noted.";
    });
    expect((await gateway.send("bob", "Plan the harvest.", { clientSendId: "d-1" })).status).toBe(202);
    const id = await conversationId(gateway, "bob");
    await until(async () => (await read(gateway, id, "bob")).first.status === "done");
    const asked = (await read(gateway, id, "bob")).runs[0]!;
    // A later conversation, where scout lists the run that it asked owl for.
    expect((await gateway.send("bob", "Review the ledger.", { clientSendId: "d-2" })).status).toBe(202);
    let later: { id: string; title: string; runs: { id: string }[] } | undefined;
    await until(async () => {
      const list = await (await gateway.request("bob", "/api/agent-conversations")).json() as { items: NonNullable<typeof later>[] };
      later = list.items.find((item) => item.title === "Review the ledger.");
      return !!later;
    });
    const listing = later!.runs[0]!.id;
    expect(JSON.stringify((await runDetails(gateway, later!.id, listing))[0]!.steps)).toContain("Weigh the pears.");
    expect((await gateway.request("alice", "/api/agents/owl", { method: "DELETE" })).status).toBe(200);
    for (const detail of await runDetails(gateway, id, asked.id)) {
      expect(detail.reply).toBe("Counted.");
      expect(JSON.stringify(detail)).not.toMatch(/owl|Weigh the pears|Two kilos/i);
    }
    for (const detail of await runDetails(gateway, later!.id, listing)) {
      expect(JSON.stringify(detail.steps)).not.toMatch(/owl|Weigh the pears|Two kilos/i);
    }

    // bob can use each agent that is left, so an unrelated run keeps its refused call and its pending label.
    expect((await gateway.postMessage("bob", "Sort the plums.", { clientSendId: "d-3" })).status).toBe(202);
    let plums: typeof later;
    await until(async () => {
      const list = await (await gateway.request("bob", "/api/agent-conversations")).json() as Record<"running" | "items", NonNullable<typeof later>[]>;
      plums = [...list.running, ...list.items].find((item) => item.title === "Sort the plums.");
      return !!plums?.runs.length;
    });
    let details: AgentRunDetail[] = [];
    await until(async () => {
      details = await runDetails(gateway, plums!.id, plums!.runs[0]!.id);
      return details.every((detail) => detail.steps.items.length > 0);
    });
    for (const detail of details) {
      expect(detail.steps.items.flatMap((item) => item.toolCalls)).toMatchObject([
        { name: "ask_agent", arguments: { agent: "walrus" }, isError: true },
      ]);
    }
    await until(async () => {
      details = await runDetails(gateway, plums!.id, plums!.runs[0]!.id);
      return details.every((detail) => !!detail.steps.live?.activity);
    });
    expect(details.map((detail) => detail.steps.live!.activity)).toEqual(Array(3).fill("Asking walrus about plums"));
    expect((await gateway.request("bob", `/api/agent-conversations/${plums!.id}/stop`, { method: "POST" })).status).toBe(200);
  } finally {
    await gateway.close();
  }
}, 90_000);
