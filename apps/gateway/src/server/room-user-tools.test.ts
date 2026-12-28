import fs from "node:fs/promises";
import path from "node:path";
import type { AgentRuntime, ChannelMessageInput, ExtensionContext, FeedWindow } from "@mage/shared";
import { expect, it, vi } from "vitest";
import type { ScriptedFunction } from "../durable/faux.js";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { runtimeFixture } from "../test-utils/durable-runtime.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];
type ToolArgs = Extract<Parameters<Gateway["script"]>[number], { tool: string }>["args"];
const TOOLS = ["room_list", "room_read", "room_post", "room_create", "room_archive"];

const yaml = "toolDeferral: { enabled: false }";

async function api(gateway: Gateway, user: User, path: string, body?: object, method = body ? "POST" : "GET") {
  const response = await gateway.request(user, path, {
    method, ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  expect(response.ok).toBe(true);
  return response.json();
}

/** One Main turn that calls one tool. Returns the text of the tool result. */
async function call(gateway: Gateway, user: User, tool: string, args: ToolArgs, sessionId?: string) {
  gateway.script({ tool, args }, "Done.");
  const sent = await gateway.send(user, "Use the tool.", { clientSendId: crypto.randomUUID(), ...(sessionId && { sessionId }) });
  expect(sent.status).toBe(202);
  const result = gateway.requests.at(-1)!.messages.filter(({ role }) => role === "toolResult").at(-1)!;
  return (result.content as { text: string }[])[0]!.text;
}

it("offers the room tools in Main and a private thread, and lists rooms by name", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, extraYaml: yaml });
  try {
    const { id } = await api(gateway, "alice", "/api/rooms", { name: "Orchard plan", agentIds: ["pilot"] }) as { id: string };
    await api(gateway, "bob", "/api/rooms", { name: "Orchard secret" });
    const first = gateway.callCount();
    const listed = JSON.parse(await call(gateway, "alice", "room_list", { name: "ORCH" }));
    expect(listed).toEqual({ rooms: [{ id, name: "Orchard plan", role: "owner", archived: false, agents: [{ id: "pilot", name: "pilot" }] }] });
    expect(gateway.offeredTools(first)).toEqual(expect.arrayContaining(TOOLS));
    const thread = await api(gateway, "alice", "/api/agents/pilot/threads", {}) as { id: string };
    const second = gateway.callCount();
    expect(await call(gateway, "alice", "room_list", { name: "orchard" }, `thread:${thread.id}`)).toContain("Orchard plan");
    expect(gateway.offeredTools(second)).toEqual(expect.arrayContaining(TOOLS));
  } finally {
    await gateway.close();
  }
}, 20_000);

const jony = { id: "jony", name: "Jony", model: { provider: "faux", model: "fixture" } };

async function feed(gateway: Gateway, user: User, roomId: string) {
  return (await api(gateway, user, `/api/rooms/${roomId}/feed`) as FeedWindow).items;
}

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Separate answers for the Main turn and for room turns, which run at the same time. */
function play(gateway: Gateway, tool: { tool: string; args: ToolArgs }, room: (signal?: AbortSignal) => Promise<string>) {
  let called = false;
  const answer: ScriptedFunction = async (_model, signal, request) => {
    if (!JSON.stringify(request.messages).includes("Use the tool.")) return room(signal);
    if (called) return "Done.";
    called = true;
    return tool;
  };
  gateway.script(...Array<ScriptedFunction>(10).fill(answer));
}

it("does not offer the room tools in a room, a room-bound channel thread, a job or an ask_agent run", async () => {
  let ctx!: ExtensionContext;
  let replies = 0;
  const posts: string[] = [];
  const gateway = await startDurableTestGateway({
    additionalAgents: [jony], extraYaml: yaml, extraConfig: { enableCronMonitoring: true },
    async fixtureExtensions() {
      const { schedulerExtension } = await import("@mage/extension-scheduler");
      const { api: routes } = await import("./api.core.js");
      schedulerExtension.registerRoutes(routes);
      return [schedulerExtension];
    },
    async startChannels(context) {
      ctx = context;
      context.registerChannelVerifier?.("slack", () => true);
      context.registerDeliverySink("slack", async () => ({ receipt: String(++replies) }));
      context.registerDeliverySink("fixture", async ({ text }) => { posts.push(text); });
      const { schedulerExtension } = await import("@mage/extension-scheduler");
      await schedulerExtension.start(context);
      return () => schedulerExtension.stop();
    },
  });
  const offersNone = (index: number) => {
    expect(gateway.offeredTools(index)).toContain("read");
    for (const tool of TOOLS) expect(gateway.offeredTools(index)).not.toContain(tool);
  };
  try {
    const { id } = await api(gateway, "local", "/api/rooms", { name: "Orchard", agentIds: ["pilot"] }) as { id: string };
    let index = gateway.callCount();
    gateway.script("Room answer.");
    await api(gateway, "local", `/api/rooms/${id}/messages`, { clientSendId: "a", message: "@pilot hi" });
    await vi.waitFor(async () => expect((await feed(gateway, "local", id)).at(-1)).toMatchObject({ text: "Room answer." }));
    offersNone(index);

    await api(gateway, "local", `/api/rooms/${id}/channels`, { surface: "slack", workspace: "T1", channelId: "C1" }, "PUT");
    index = gateway.callCount();
    gateway.script("Channel answer.");
    const input: ChannelMessageInput = {
      agentId: "pilot", surface: "slack", requestId: "m1", text: "Hello.", mentioned: true,
      message: { id: "m1", timestamp: Date.now() + 1000 }, actor: { surface: "slack", team: "T1", id: "U1", name: "Morgan" },
      route: { sink: "slack", destination: { channel: "C1" }, ingress: { surface: "slack", team: "T1", channel: "C1", thread: "topic", botKey: "pilot" } },
    };
    await ctx.submitChannelInput!(input);
    await vi.waitFor(() => expect(replies).toBe(1));
    offersNone(index);

    index = gateway.callCount();
    gateway.script("Job answer.");
    const job = await api(gateway, "local", "/api/schedules", {
      agentId: "pilot", name: "Sweep", schedule: { cron: "0 0 * * *", tz: "UTC" },
      payload: { message: "Count the pears." }, deliver: [{ target: "fixture", channel: "orchard" }],
    }) as { id: string };
    await api(gateway, "local", `/api/schedules/pilot/${job.id}/run`, {});
    await vi.waitFor(() => expect(posts).toEqual(["Job answer."]));
    offersNone(index);

    index = gateway.callCount();
    gateway.script({ tool: "ask_agent", args: { action: "start", agent: "jony", message: "Count." } }, "Seven.", "Done.");
    expect((await gateway.send("local", "Ask Jony.", { clientSendId: "ask" })).status).toBe(202);
    await vi.waitFor(() => expect(gateway.callCount()).toBe(index + 3));
    expect(gateway.offeredTools(index)).toContain("room_list");
    offersNone(index + 1);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("reads, posts and archives with the rules of the app for each role", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, extraYaml: yaml });
  try {
    const { id } = await api(gateway, "alice", "/api/rooms", { name: "Orchard" }) as { id: string };
    await api(gateway, "alice", `/api/rooms/${id}/messages`, { clientSendId: "a", message: "The Lapis marker is in the shed." });
    const { id: threadId } = await api(gateway, "alice", `/api/rooms/${id}/threads`, {}) as { id: string };
    await api(gateway, "alice", `/api/rooms/${id}/threads/${threadId}/messages`, { clientSendId: "t", message: "The Citrine clock." });
    const read = (user: User, args: Record<string, string> = {}) => call(gateway, user, "room_read", { room_id: id, action: "read", ...args });
    const post = (user: User) => call(gateway, user, "room_post", { room_id: id, text: "A note." });
    const archive = (user: User) => call(gateway, user, "room_archive", { room_id: id });
    for (const attempt of [read, post, archive]) expect(await attempt("bob")).toContain("Room not found");

    for (const mode of ["read", "write"]) {
      await api(gateway, "alice", `/api/rooms/${id}/members`, { userId: gateway.accountId("bob"), mode });
      await api(gateway, "bob", "/api/rooms");
      await api(gateway, "alice", `/api/rooms/${id}/messages`, { clientSendId: mode, message: "News for " + mode });
      const unread = async () => (await api(gateway, "bob", "/api/rooms") as { items: { unread: boolean }[] }).items[0]!.unread;
      expect(await unread()).toBe(true);
      expect(await read("bob")).toContain("The Lapis marker is in the shed.");
      expect(await unread()).toBe(true);
      expect(await post("bob")).toContain("message_id");
      expect(await archive("bob")).toContain("Insufficient room access");
    }
    expect(await read("bob", { thread_id: threadId })).toContain("The Citrine clock.");
    expect(await call(gateway, "bob", "room_read", { room_id: id, action: "list" })).toContain("thread:" + threadId);
    expect(await call(gateway, "bob", "room_read", { room_id: id, action: "search", query: "citrine" })).toContain("[t_1]");

    expect(await archive("alice")).toContain('"archived":true');
    expect(await post("alice")).toContain("Room is archived");
    expect(JSON.parse(await call(gateway, "alice", "room_list", { archived: true })).rooms).toMatchObject([{ id, archived: true }]);
    expect(await feed(gateway, "alice", id)).toHaveLength(5);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("creates a room with agents and refuses an agent that the user cannot use", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, extraYaml: yaml, additionalAgents: [jony] });
  try {
    expect(await call(gateway, "alice", "room_create", { name: "Orchard", agent_ids: ["ghost"] }))
      .toMatch(/cannot use agent \\?"ghost.*Agents you can use: .*jony \(Jony\)/);
    const created = JSON.parse(await call(gateway, "alice", "room_create", { name: "Orchard", agent_ids: ["jony"] }));
    expect(created).toEqual({ room_id: expect.any(String), name: "Orchard" });
    expect(await api(gateway, "alice", `/api/rooms/${created.room_id}`)).toMatchObject({ agents: [{ id: "jony" }] });
  } finally {
    await gateway.close();
  }
}, 20_000);

it("posts as the agent, starts the mentioned room agent, and lets the user stop it", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [jony], extraYaml: yaml });
  const started = latch();
  try {
    const { id } = await api(gateway, "local", "/api/rooms", { name: "Orchard", agentIds: ["jony"] }) as { id: string };
    play(gateway, { tool: "room_post", args: { room_id: id, text: "@jony check the pears." } }, async (signal) => {
      started.resolve();
      await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
      return "Stopped.";
    });
    expect((await gateway.send("local", "Use the tool.", { clientSendId: "p" })).status).toBe(202);
    await started.promise;
    expect((await feed(gateway, "local", id))[0]).toMatchObject({
      role: "assistant", sender: "pilot", agentId: "pilot", toolCallCount: 0,
      mentions: [{ agentId: "jony", state: "working", live: { startedBy: { id: "local" } } }],
    });
    expect((await feed(gateway, "local", id))[0]).not.toHaveProperty("hasTrace");
    await api(gateway, "local", `/api/rooms/${id}/agents/jony/stop`, {});
    await vi.waitFor(async () => expect((await feed(gateway, "local", id))[0])
      .toMatchObject({ mentions: [{ agentId: "jony", state: "ended" }] }));
  } finally {
    await gateway.close();
  }
}, 20_000);

it("leaves a mention in an indented code block as plain text", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [jony], extraYaml: yaml });
  try {
    const { id } = await api(gateway, "local", "/api/rooms", { name: "Orchard", agentIds: ["jony"] }) as { id: string };
    await call(gateway, "local", "room_post", { room_id: id, text: "    @jony sample" });
    const [row] = await feed(gateway, "local", id);
    expect(row).toMatchObject({ text: "    @jony sample" });
    expect(row).not.toHaveProperty("mentions");
  } finally {
    await gateway.close();
  }
}, 20_000);

it("does not settle the live run of the agent that posts", async () => {
  const gateway = await startDurableTestGateway({ extraYaml: yaml });
  const started = latch();
  const release = latch();
  try {
    const { id } = await api(gateway, "local", "/api/rooms", { name: "Orchard", agentIds: ["pilot"] }) as { id: string };
    play(gateway, { tool: "room_post", args: { room_id: id, text: "A side note." } }, async () => {
      started.resolve();
      await release.promise;
      return "Pears counted.";
    });
    await api(gateway, "local", `/api/rooms/${id}/messages`, { clientSendId: "a", message: "@pilot count." });
    await started.promise;
    expect((await gateway.send("local", "Use the tool.", { clientSendId: "p" })).status).toBe(202);
    expect((await feed(gateway, "local", id))[0]).toMatchObject({ mentions: [{ agentId: "pilot", state: "working" }] });
    release.resolve();
    await vi.waitFor(async () => {
      const items = await feed(gateway, "local", id);
      const answer = items.find((item) => "text" in item && item.text === "Pears counted.");
      expect(items[0]).toMatchObject({ mentions: [{ agentId: "pilot", state: "replied", replyId: answer?.id }] });
    });
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 20_000);

it("starts nobody from a post while Agent Conversations is off", async () => {
  const gateway = await startDurableTestGateway({
    additionalAgents: [jony], extraYaml: yaml, extraConfig: { agentConversations: { enabled: false } },
  });
  try {
    const { id } = await api(gateway, "local", "/api/rooms", { name: "Orchard", agentIds: ["jony"] }) as { id: string };
    await call(gateway, "local", "room_post", { room_id: id, text: "@jony check the pears." });
    const items = await feed(gateway, "local", id);
    expect(items).toMatchObject([{ role: "assistant", text: "@jony check the pears." }]);
    expect(items[0]).not.toHaveProperty("mentions");
    // A room member that posts reads its own post as room context later.
    await api(gateway, "local", `/api/rooms/${id}/agents`, { agentId: "pilot" });
    await call(gateway, "local", "room_post", { room_id: id, text: "The plums are ripe." });
    const request = gateway.callCount();
    gateway.script("Read.");
    await api(gateway, "local", `/api/rooms/${id}/messages`, { clientSendId: "after", message: "@pilot what is new?" });
    await vi.waitFor(async () => expect((await feed(gateway, "local", id)).at(-1)).toMatchObject({ text: "Read." }));
    expect(JSON.stringify(gateway.requests[request]?.messages)).toContain("The plums are ripe.");
  } finally {
    await gateway.close();
  }
}, 20_000);

it("calls a room tool from a CLI runtime turn through the runtime tool server", async () => {
  const run: AgentRuntime["run"] = async ({ host }) => {
    const mcp = await host.mcp!();
    const response = await fetch(mcp!.url, {
      method: "POST", headers: { authorization: `Bearer ${mcp!.token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "room_create", arguments: { name: "From the CLI" }, _meta: { "claudecode/toolUseId": "create" },
      } }),
    });
    expect((await response.json()).result?.isError).toBeFalsy();
    return { text: "Created." };
  };
  const gateway = await startDurableTestGateway({ extraYaml: "sdk: echo", fixtureExtensions: [runtimeFixture(run)] });
  try {
    expect((await gateway.send("local", "Create a room.", { clientSendId: "cli" })).status).toBe(202);
    expect(await api(gateway, "local", "/api/rooms")).toMatchObject({ items: [{ name: "From the CLI", role: "owner" }] });
  } finally {
    await gateway.close();
  }
}, 20_000);

it("keeps the room tools out of the prompt until the agent loads them", async () => {
  const gateway = await startDurableTestGateway();
  try {
    gateway.script("Ready.");
    expect((await gateway.send("local", "Hello.", { clientSendId: "deferred" })).status).toBe(202);
    expect(gateway.offeredTools(0)).toContain("tool_search");
    for (const tool of TOOLS) expect(gateway.offeredTools(0)).not.toContain(tool);
    expect(gateway.prompt(0)).toContain("room_post");
  } finally {
    await gateway.close();
  }
}, 20_000);

it("stores nothing when the user may not use a mentioned CLI runtime agent", async () => {
  const gateway = await startDurableTestGateway({
    multiUser: true, extraYaml: yaml, fixtureExtensions: [runtimeFixture(async () => ({ text: "Never." }), { singleUserOnly: true })],
    additionalAgents: [{ id: "lode", extraYaml: "sdk: echo", model: { provider: "faux", model: "fixture" } }],
  });
  try {
    await fs.writeFile(path.join(gateway.home, "cli-runtimes.json"), JSON.stringify({ level: "superadmin", acceptances: [] }));
    const { id } = await api(gateway, "alice", "/api/rooms", { name: "Orchard", agentIds: ["lode"] }) as { id: string };
    await api(gateway, "alice", `/api/rooms/${id}/members`, { userId: gateway.accountId("bob"), mode: "read" });
    expect(await call(gateway, "bob", "room_post", { room_id: id, text: "@lode check." })).toMatch(/error/i);
    expect(await feed(gateway, "alice", id)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 20_000);
