import { randomUUID } from "node:crypto";
import type { AgentRuntime, ExtensionContext, FeedWindow } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { runtimeFixture } from "../test-utils/durable-runtime.js";

// ALG-1185: seams from the "Testing Decisions" of the issue, approved by Thinh (moved to Todo).
type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];
type Thread = { id: string; title: string; closed: boolean; generation: number };

const agent = "/api/agents/pilot";

async function post(gateway: Gateway, path: string, body: object, user: User = "local") {
  return gateway.request(user, path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

async function create(gateway: Gateway, title: string, user: User = "local") {
  const response = await post(gateway, agent + "/threads", { title }, user);
  expect(response.status).toBe(201);
  return await response.json() as Thread;
}

async function list(gateway: Gateway, user: User = "local") {
  return await (await gateway.request(user, agent + "/threads")).json() as Thread[];
}

async function feed(gateway: Gateway, id?: string, user: User = "local") {
  const response = await gateway.request(user, agent + "/feed" + (id ? "?thread=" + id : ""));
  return await response.json() as FeedWindow;
}

async function send(gateway: Gateway, text: string, id?: string, user: User = "local") {
  const response = await gateway.send(user, text, { clientSendId: randomUUID(), ...(id && { sessionId: "thread:" + id }) });
  expect(response.status, await response.clone().text()).toBe(202);
}

function result(gateway: Gateway, id: string) {
  const message = gateway.requests.at(-1)?.messages.find((item) => item.role === "toolResult" && item.toolCallId === id);
  if (message?.role !== "toolResult") throw new Error("Missing result for " + id);
  const block = message.content[0];
  return { isError: message.isError, text: block?.type === "text" ? block.text : "" };
}

const threadClose = (id: string, thread?: string) => ({ tool: "thread_close", id, args: { reason: "Settled.", ...(thread !== undefined && { thread }) } as Record<string, string> });

it("closes idle threads from Main, by ID and by reference, with the close note", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const roof = await create(gateway, "Roof");
    const kiln = await create(gateway, "Kiln");
    gateway.script("Seal the west edge.", "Cool it slowly.");
    await send(gateway, "Check the roof.", roof.id);
    await send(gateway, "Check the kiln.", kiln.id);

    gateway.script([threadClose("roof", roof.id), threadClose("kiln", "thread:" + kiln.id)], "Both are closed.");
    await send(gateway, "Close the finished threads.");

    expect(gateway.offeredTools(-1)).toContain("thread_close");
    expect(result(gateway, "roof")).toEqual({ isError: false, text: 'Closed thread "Roof".' });
    expect(result(gateway, "kiln")).toEqual({ isError: false, text: 'Closed thread "Kiln".' });
    expect((await list(gateway)).map(({ title, closed }) => [title, closed]).sort()).toEqual([["Kiln", true], ["Roof", true]]);
    // The two calls run together, so the notes have no fixed order.
    const notes = (await feed(gateway)).items.filter((item) => item.role === "event");
    expect(notes).toHaveLength(2);
    expect(notes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "thread-closed", threadId: roof.id, title: "Roof", text: "Seal the west edge." }),
      expect.objectContaining({ kind: "thread-closed", threadId: kiln.id, title: "Kiln", text: "Cool it slowly." }),
    ]));
  } finally {
    await gateway.close();
  }
}, 30_000);

it("closes another thread from a private thread at once, and keeps a closed one closed", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const roof = await create(gateway, "Roof");
    const kiln = await create(gateway, "Kiln");
    gateway.script("Seal the west edge.");
    await send(gateway, "Check the roof.", roof.id);

    gateway.script(threadClose("first", roof.id), threadClose("again", roof.id), "Done.");
    await send(gateway, "Close the roof thread.", kiln.id);

    expect(result(gateway, "first")).toEqual({ isError: false, text: 'Closed thread "Roof".' });
    expect(result(gateway, "again")).toEqual({ isError: false, text: 'Thread "Roof" is already closed.' });
    expect((await list(gateway)).map(({ title, closed }) => [title, closed]).sort()).toEqual([["Kiln", false], ["Roof", true]]);
  } finally {
    await gateway.close();
  }
}, 30_000);

function latch<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

it("refuses Main, unknown and foreign threads, and a working thread, without ending the turn", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  const busy = latch();
  const release = latch<string>();
  try {
    const foreign = await create(gateway, "Bob's", "bob");
    const working = await create(gateway, "Working", "alice");
    gateway.script(() => { busy.resolve(); return release.promise; });
    await gateway.postMessage("alice", "Count the pears.", { sessionId: "thread:" + working.id, clientSendId: "busy" });
    await busy.promise;

    gateway.script([
      threadClose("implicit"), threadClose("named", "main"), threadClose("unknown", "no-such-thread"),
      threadClose("foreign", foreign.id), threadClose("working", working.id), threadClose("empty", "thread:"),
    ], "None of them closed.");
    await send(gateway, "Close things.", undefined, "alice");

    expect(["implicit", "named", "unknown", "foreign", "working", "empty"].map((id) => result(gateway, id))).toEqual([
      "Main cannot be closed", "Main cannot be closed", "Thread not found", "Thread not found",
      "Stop the thread before closing it", "Thread not found",
    ].map((text) => ({ isError: true, text: expect.stringContaining(text) })));
    expect((await feed(gateway, undefined, "alice")).items.at(-1)).toMatchObject({ role: "assistant", text: "None of them closed." });
    expect(await list(gateway, "alice")).toMatchObject([{ id: working.id, closed: false }]);
    expect(await list(gateway, "bob")).toMatchObject([{ id: foreign.id, closed: false }]);
  } finally {
    release.resolve("Seven pears.");
    await gateway.close();
  }
}, 30_000);

it("closes the current thread after its reply, and tells only the owner", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  const answering = latch();
  const release = latch<string>();
  try {
    const thread = await create(gateway, "Roof", "alice");
    const alice = await gateway.subscribe("alice");
    const bob = await gateway.subscribe("bob");
    gateway.script(threadClose("self"), () => { answering.resolve(); return release.promise; });
    await gateway.postMessage("alice", "We are done. Close this thread.", { sessionId: "thread:" + thread.id, clientSendId: "done" });
    await answering.promise;

    expect(result(gateway, "self")).toEqual({ isError: false, text: "This thread closes after your reply." });
    expect(await list(gateway, "alice")).toMatchObject([{ id: thread.id, closed: false }]);
    await alice.flush();
    alice.events.length = 0;
    release.resolve("Goodbye.");

    await vi.waitFor(async () => expect(await list(gateway, "alice")).toMatchObject([{ id: thread.id, closed: true }]));
    expect((await feed(gateway, thread.id, "alice")).items.at(-1)).toMatchObject({ role: "assistant", text: "Goodbye." });
    await vi.waitFor(async () => expect((await feed(gateway, undefined, "alice")).items).toMatchObject([
      { role: "event", kind: "thread-closed", threadId: thread.id, title: "Roof", text: "Goodbye." },
    ]));
    // One event for the settled turn and one for the close.
    const updated = { type: "history_updated", agentId: "pilot", sessionId: "thread:" + thread.id };
    await vi.waitFor(() => expect(alice.events.filter((event) => event.type === "history_updated")).toEqual([updated, updated]));
    await bob.flush();
    expect(bob.events.filter((event) => event.type === "history_updated")).toEqual([]);
  } finally {
    release.resolve("Goodbye.");
    await gateway.close();
  }
}, 30_000);

it("keeps the thread open when the user writes again before the close", async () => {
  const gateway = await startDurableTestGateway();
  const answering = latch();
  const release = latch<string>();
  try {
    const thread = await create(gateway, "Roof");
    const sessionId = "thread:" + thread.id;
    gateway.script(threadClose("self"), () => { answering.resolve(); return release.promise; }, "I stay open.");
    await gateway.postMessage("local", "Close this thread.", { sessionId, clientSendId: "done" });
    await answering.promise;
    expect((await gateway.postMessage("local", "Wait.", { sessionId, clientSendId: "wait" })).status).toBe(202);
    release.resolve("Goodbye.");

    await vi.waitFor(async () => {
      const page = await feed(gateway, thread.id);
      expect(page.live).toBeNull();
      expect(page.items.at(-1)).toMatchObject({ role: "assistant", text: "I stay open." });
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await list(gateway)).toMatchObject([{ id: thread.id, closed: false }]);
  } finally {
    release.resolve("Goodbye.");
    await gateway.close();
  }
}, 30_000);

it("keeps a reopened thread open after its next turn", async () => {
  const gateway = await startDurableTestGateway({ threadSweepIntervalMs: 50 });
  try {
    const thread = await create(gateway, "Roof");
    gateway.script(threadClose("self"), "Goodbye.", "Welcome back.");
    await send(gateway, "Close this thread.", thread.id);
    await vi.waitFor(async () => expect(await list(gateway)).toMatchObject([{ closed: true }]));
    expect((await post(gateway, agent + "/threads/" + thread.id + "/reopen", {})).status).toBe(200);

    await send(gateway, "One more thing.", thread.id);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await list(gateway)).toMatchObject([{ closed: false, generation: 2 }]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("closes the thread after a restart between the request and the close", async () => {
  const gateway = await startDurableTestGateway({ threadSweepIntervalMs: 50 });
  const answering = latch();
  try {
    const thread = await create(gateway, "Roof");
    gateway.script(threadClose("self"), (_model, signal) => new Promise<string>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
      answering.resolve();
    }), "Goodbye.");
    await gateway.postMessage("local", "Close this thread.", { sessionId: "thread:" + thread.id, clientSendId: "done" });
    await answering.promise;
    await gateway.restart();

    await vi.waitFor(async () => expect(await list(gateway)).toMatchObject([{ closed: true }]), { timeout: 10_000 });
    expect((await feed(gateway, thread.id)).items.at(-1)).toMatchObject({ role: "assistant", text: "Goodbye." });
  } finally {
    await gateway.close();
  }
}, 30_000);

it("finishes a close that a restart cut after the archive", async () => {
  const archived = latch();
  let interrupt = true;
  const gateway = await startDurableTestGateway({
    threadSweepIntervalMs: 50,
    afterThreadArchive() {
      if (!interrupt) return;
      interrupt = false;
      archived.resolve();
      // The process stops here: the first close never continues.
      return new Promise<void>(() => {});
    },
  });
  try {
    const thread = await create(gateway, "Roof");
    gateway.script(threadClose("self"), "Goodbye.");
    await send(gateway, "Close this thread.", thread.id);
    await archived.promise;
    expect((await feed(gateway)).items).toEqual([]);
    await gateway.restart();

    await vi.waitFor(async () => expect((await feed(gateway)).items).toMatchObject([
      { role: "event", kind: "thread-closed", threadId: thread.id, text: "Goodbye." },
    ]), { timeout: 10_000 });
  } finally {
    await gateway.close();
  }
}, 30_000);

it("closes the current thread of a CLI runtime through the runtime tool server", async () => {
  let listed: string[] = [];
  const run = vi.fn<AgentRuntime["run"]>(async ({ host }) => {
    const mcp = await host.mcp?.();
    if (!mcp) throw new Error("Missing runtime tools");
    const call = async (method: string, params = {}) => (await fetch(mcp.url, {
      method: "POST", headers: { authorization: `Bearer ${mcp.token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })).json();
    listed = (await call("tools/list")).result.tools.map(({ name }: { name: string }) => name);
    const { result } = await call("tools/call", { name: "thread_close", arguments: { reason: "Settled." } });
    return { text: result.content[0].text };
  });
  const gateway = await startDurableTestGateway({ extraYaml: "sdk: echo", fixtureExtensions: [runtimeFixture(run)] });
  try {
    const thread = await create(gateway, "Roof");
    await send(gateway, "Close this thread.", thread.id);

    expect(listed).toContain("thread_close");
    await vi.waitFor(async () => expect(await list(gateway)).toMatchObject([{ closed: true }]));
    expect((await feed(gateway, thread.id)).items.at(-1)).toMatchObject({ role: "assistant", text: "This thread closes after your reply." });
  } finally {
    await gateway.close();
  }
}, 30_000);

const scout = { id: "scout", model: { provider: "faux", model: "fixture" }, extraYaml: "role: Counts garden beds\n" };

it("offers no thread_close in a room, a room-bound channel thread, a job or an ask_agent run", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    multiUser: true, additionalAgents: [scout],
    startChannels(context) {
      ctx = context;
      ctx.registerChannelVerifier?.("slack", () => true);
      ctx.registerChannelPlaceVerifier?.("slack", () => true);
      ctx.registerDeliverySink("slack", async () => ({ receipt: "receipt" }));
    },
  });
  /** Waits for `calls` model calls and tells whether any of them offered the tool. */
  const offers = async (from: number, calls = 1) => {
    await vi.waitFor(() => expect(gateway.callCount()).toBeGreaterThanOrEqual(from + calls), { timeout: 10_000 });
    return Array.from({ length: calls }, (_, index) => gateway.offeredTools(from + index).includes("thread_close"));
  };
  try {
    gateway.script("Noted.");
    await send(gateway, "Check the pears.", undefined, "alice");
    expect(await offers(0)).toEqual([true]);

    const project = await post(gateway, "/api/chat-projects", { name: "Orchard" }, "alice");
    const { id } = await project.json() as { id: string };
    const room = "/api/rooms/" + id;
    expect((await post(gateway, room + "/agents", { agentId: "pilot" }, "alice")).ok).toBe(true);
    gateway.script("Plant plums.");
    expect((await post(gateway, room + "/messages", { message: "@pilot What should we plant?", clientSendId: "plant" }, "alice")).ok).toBe(true);
    expect(await offers(1)).toEqual([false]);

    const channel = { surface: "slack", workspace: "T-orchard", channelId: "C-planning" };
    expect((await gateway.request("alice", room + "/channels", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(channel),
    })).ok).toBe(true);
    gateway.script("The pears look fine.");
    const timestamp = Date.now() + 1000;
    expect(await ctx.submitChannelInput!({
      agentId: "pilot", surface: "slack", requestId: "event-1", message: { id: "1700000000.000200", timestamp }, mentioned: true,
      pairedUserId: gateway.accountId("alice"),
      actor: { surface: "slack", team: "T-orchard", id: "U-morgan", name: "Morgan" },
      route: { sink: "slack", destination: { channel: "C-planning" }, ingress: {
        surface: "slack", team: "T-orchard", botKey: "pilot", channel: "C-planning", thread: "1700000000.000100",
      } },
      text: "Check the pear trees.",
    })).toMatchObject({ status: "admitted" });
    expect(await offers(2)).toEqual([false]);

    gateway.script("Counted.");
    await ctx.runJobTick!({
      agentId: "pilot", owner: gateway.accountId("alice"), jobId: "orchard", jobName: "Orchard inventory",
      tickTime: 1_790_000_000_000, prompt: "Count the pear crates.",
      schedule: { cron: "15 10 * * 1-5", tz: "Europe/Paris" }, signal: new AbortController().signal,
    });
    expect(await offers(3)).toEqual([false]);

    const before = gateway.callCount();
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "How many crates?" } },
      "Seven crates.",
      "Scout counted seven.",
    );
    await send(gateway, "Ask Scout.", undefined, "alice");
    // Only the ask_agent run is without the tool: the calls before and after it are in Main.
    expect(await offers(before, 3)).toEqual([true, false, true]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("completes an unfinished close of another thread when the agent closes it again", async () => {
  let interrupt = true;
  const gateway = await startDurableTestGateway({
    afterThreadArchive() {
      if (!interrupt) return;
      interrupt = false;
      throw new Error("Fixture stopped after archiving.");
    },
  });
  try {
    const roof = await create(gateway, "Roof");
    gateway.script("Seal the west edge.");
    await send(gateway, "Check the roof.", roof.id);
    expect((await post(gateway, agent + "/threads/" + roof.id + "/close", { generation: 1 })).status).toBe(500);

    gateway.script(threadClose("again", roof.id), "Done.");
    await send(gateway, "Close the roof thread.");

    expect(result(gateway, "again")).toEqual({ isError: false, text: 'Thread "Roof" is already closed.' });
    expect((await feed(gateway)).items.filter((item) => item.role === "event")).toMatchObject([
      { kind: "thread-closed", threadId: roof.id, text: "Seal the west edge." },
    ]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("leaves a plain text line in Main when a thread with a block reply closes", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const beds = await create(gateway, "Beds");
    gateway.script('```openui-lang\nroot = Compare([{name: "Raised bed"}], [{point: "Drainage", values: ["good: fast"]}])\n```');
    await send(gateway, "Compare the beds.", beds.id);
    gateway.script([threadClose("beds", beds.id)], "Closed.");
    await send(gateway, "Close the finished thread.");
    expect((await feed(gateway)).items.filter((item) => item.role === "event")).toEqual([
      expect.objectContaining({ kind: "thread-closed", title: "Beds", text: "**Raised bed**" }),
    ]);
  } finally {
    await gateway.close();
  }
}, 20_000);
