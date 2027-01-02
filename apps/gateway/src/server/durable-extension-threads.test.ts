import type { Extension, ExtensionContext } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { bindExtensionContext } from "../extensions/context.js";
import { sessionHistoryExtension } from "../session-history/index.js";
import { fixtureThreadOwner, startDurableTestGateway } from "../test-utils/durable-gateway.js";

// ALG-1265: the one seam of the issue's "Testing Decisions", approved with the groomed spec (Pom: "grooming is GO").
type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;

async function startWithExtension(options: Parameters<typeof startDurableTestGateway>[0] = {}) {
  const contexts: Record<string, ExtensionContext> = {};
  const gateway = await startDurableTestGateway({
    fixtureExtensions: [fixtureThreadOwner],
    ...options,
    startChannels(ctx) {
      for (const id of ["fixture", "other"]) contexts[id] = bindExtensionContext(ctx, { id });
    },
  });
  return { gateway, context: (id = "fixture") => contexts[id]! };
}

let wakes = 0;
/** Wakes the thread as the extension does, and waits for the reply. */
async function wake(gateway: Gateway, context: ExtensionContext, threadId: string, text: string) {
  expect(await context.submitExtensionInput!({
    agentId: "pilot", owner: "local", label: "Orchard", target: { threadId }, requestId: "orchard:" + ++wakes, text,
  })).toMatchObject({ status: "admitted", duplicate: false });
  return gateway.waitForIdle("local", "thread:" + threadId);
}

it("creates a hidden thread, wakes it and reads the reply back", async () => {
  const { gateway, context } = await startWithExtension();
  try {
    const threadId = await context().createPrivateThread!("pilot", "local", { title: "Orchard\nsecond line", hiddenFromSidebar: true });
    gateway.script("The pears are ripe.");
    await wake(gateway, context(), threadId, "How are the pears?");

    expect(await context().readPrivateThreadHistory!("pilot", "local", threadId)).toEqual({
      messages: [
        { id: expect.stringMatching(/^m_\d+$/), role: "user", sender: "Orchard", text: "How are the pears?", timestamp: expect.any(Number) },
        { id: expect.stringMatching(/^m_\d+$/), role: "assistant", text: "The pears are ripe.", timestamp: expect.any(Number) },
      ],
    });
  } finally {
    await gateway.close();
  }
}, 30_000);

const agentApi = "/api/agents/pilot";

async function json<T>(gateway: Gateway, pathname: string) {
  const response = await gateway.request("local", pathname);
  expect(response.status, pathname).toBe(200);
  return await response.json() as T;
}

type Activity = {
  agents: Record<string, { excerpt: string; unread: boolean; running: boolean; lastResponseThread: string | null; focusThread: string | null; threadReply?: unknown }>;
  threads: { id: string; title: string }[];
};

const threadTitles = async (gateway: Gateway) =>
  (await json<{ title: string }[]>(gateway, agentApi + "/threads")).map(({ title }) => title);

it("keeps a hidden thread out of the thread list and the activity, also after a restart", async () => {
  const { gateway, context } = await startWithExtension();
  try {
    const shown = await context().createPrivateThread!("pilot", "local", { title: "Shown orchard\nnot the title" });
    gateway.script("The plums are fine.");
    await wake(gateway, context(), shown, "How are the plums?");
    const hidden = await context().createPrivateThread!("pilot", "local", { title: "Hidden orchard", hiddenFromSidebar: true });
    gateway.script("The pears are ripe.");
    await wake(gateway, context(), hidden, "How are the pears?");
    const saveFocus = async (thread: string) => expect((await gateway.request("local", "/api/me/agent-focus", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId: "pilot", thread }),
    })).status).toBe(200);
    await saveFocus(shown);

    for (const restarted of [false, true]) {
      if (restarted) await gateway.restart();
      expect(await threadTitles(gateway)).toEqual(["Shown orchard"]);
      const activity = await json<Activity>(gateway, "/api/me/agent-activity");
      expect(activity.threads.map(({ id }) => id)).toEqual([shown]);
      expect(activity.agents.pilot).toMatchObject({ excerpt: "", running: false, lastResponseThread: shown, focusThread: shown });
      expect(JSON.stringify(activity)).not.toContain("pears");
      expect(JSON.stringify(activity)).not.toContain(hidden);
      expect(await json(gateway, "/api/me/agent-focus?agentId=pilot")).toEqual({ thread: shown });
    }
    // A save of an older client: a hidden thread is still no focus.
    await saveFocus(hidden);
    expect(await json(gateway, "/api/me/agent-focus?agentId=pilot")).toEqual({ thread: null });
    // By ID the owner still reads, renames and writes it, and the extension still wakes and reads it.
    gateway.script("Pick them today.");
    await wake(gateway, context(), hidden, "What now?");
    expect((await context().readPrivateThreadHistory!("pilot", "local", hidden)).messages.map(({ text }) => text))
      .toEqual(["How are the pears?", "The pears are ripe.", "What now?", "Pick them today."]);
    gateway.script("Done.");
    expect((await gateway.send("local", "Thanks.", { sessionId: "thread:" + hidden, clientSendId: "thanks" })).status).toBe(202);
    expect((await gateway.request("local", `${agentApi}/threads/${hidden}/rename`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Pear orchard" }),
    })).status).toBe(200);
    expect(await threadTitles(gateway)).toEqual(["Shown orchard"]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("gives 'Thread not found' to another person, another extension and after lost access", async () => {
  const { gateway, context } = await startWithExtension({ multiUser: true });
  try {
    const alice = gateway.accountId("alice");
    const bob = gateway.accountId("bob");
    const read = (threadId: string, owner = bob, extension = "fixture") =>
      context(extension).readPrivateThreadHistory!("pilot", owner, threadId);
    const hidden = await context().createPrivateThread!("pilot", bob, { title: "Orchard", hiddenFromSidebar: true });
    const shown = await context().createPrivateThread!("pilot", bob, { title: "Kiln" });
    const own = await (await gateway.request("bob", agentApi + "/threads", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    })).json() as { id: string };
    expect(await read(hidden)).toEqual({ messages: [] });

    await expect(read(hidden, alice)).rejects.toThrow("Thread not found");
    for (const pathname of ["/feed?thread=", "/feed/search?q=pear&thread="]) {
      const response = await gateway.request("alice", agentApi + pathname + hidden);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Thread not found" });
    }
    await expect(read(hidden, bob, "other")).rejects.toThrow("Thread not found");
    await expect(read(shown, bob, "other")).rejects.toThrow("Thread not found");
    // A thread that the person made has no owner extension.
    await expect(read(own.id)).rejects.toThrow("Thread not found");
    await expect(read("unknown")).rejects.toThrow("Thread not found");

    // A closed thread stays readable until it is deleted. A close deletes a thread with no message.
    gateway.script("Cool it slowly.");
    expect((await gateway.send("bob", "Check the kiln.", { sessionId: "thread:" + shown, clientSendId: "kiln" })).status).toBe(202);
    for (const [method, pathname, body] of [["POST", `/threads/${shown}/close`, '{"generation":1}'], ["DELETE", `/threads/${shown}`, undefined]] as const) {
      expect((await read(shown)).messages.map(({ text }) => text)).toEqual(["Check the kiln.", "Cool it slowly."]);
      expect((await gateway.request("bob", agentApi + pathname, { method, headers: { "Content-Type": "application/json" }, body })).ok).toBe(true);
    }
    await expect(read(shown)).rejects.toThrow("Thread not found");

    expect((await gateway.request("alice", "/api/admin/users/" + bob, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ approved: false }),
    })).status).toBe(200);
    await expect(read(hidden)).rejects.toThrow("Thread not found");
    await expect(context().createPrivateThread!("pilot", bob, { title: "Again" })).rejects.toThrow("Agent not found");
  } finally {
    await gateway.close();
  }
}, 30_000);

const pearCounter: Extension = {
  id: "orchard-tools", displayName: "Orchard tools", description: "", dependencies: [], routePrefixes: [],
  configSchema: z.object({}), validateConfig: () => ({ valid: true, errors: [] }),
  registerRoutes() {}, async start() {}, async stop() {}, capabilities: () => [],
  getAgentTools: () => [{
    name: "count_pears", description: "Count the pears.", parameters: { type: "object", properties: {} },
    async execute() { return { count: 7 }; },
  }],
};

it("reads the history in pages, with tool details only on request", async () => {
  const { gateway, context } = await startWithExtension({ extraYaml: "toolDeferral: { enabled: false }", fixtureExtensions: [fixtureThreadOwner, pearCounter] });
  try {
    const threadId = await context().createPrivateThread!("pilot", "local", { title: "Orchard", hiddenFromSidebar: true });
    const read = (options?: Parameters<NonNullable<ExtensionContext["readPrivateThreadHistory"]>>[3]) =>
      context().readPrivateThreadHistory!("pilot", "local", threadId, options);
    gateway.script({ tool: "count_pears", id: "pears" }, "Seven pears.");
    await wake(gateway, context(), threadId, "Count the pears.");
    gateway.script("Eight plums.");
    await wake(gateway, context(), threadId, "Count the plums.");
    gateway.script("Nine figs.");
    await wake(gateway, context(), threadId, "Count the figs.");

    const newest = await read({ limit: 4 });
    expect(newest.messages.map(({ text }) => text)).toEqual(["Count the plums.", "Eight plums.", "Count the figs.", "Nine figs."]);
    expect(newest.before).toEqual(expect.any(String));
    const oldest = await read({ limit: 4, before: newest.before });
    expect(oldest.messages.map(({ text }) => text)).toEqual(["Count the pears.", "Seven pears."]);
    expect(oldest).not.toHaveProperty("before");
    expect(await read({ limit: 200 })).toEqual({ messages: [...oldest.messages, ...newest.messages] });

    expect(JSON.stringify(oldest)).not.toContain("count_pears");
    const detailed = await read({ limit: 4, before: newest.before, includeToolDetails: true });
    expect(detailed.messages).toEqual([
      oldest.messages[0],
      { ...oldest.messages[1], toolCalls: [expect.objectContaining({ id: "pears", name: "count_pears", status: "done", result: { text: '{"count":7}' } })] },
    ]);

    for (const limit of [0, 201, 1.5]) await expect(read({ limit })).rejects.toThrow("History limit must be between 1 and 200");
    await expect(read({ before: "m_999999" })).rejects.toThrow("Invalid history cursor");
    await expect(context().createPrivateThread!("pilot", "local", { title: " \n " })).rejects.toThrow("Thread title is required");
  } finally {
    await gateway.close();
  }
}, 30_000);

it("reads 50 messages by default", async () => {
  const { gateway, context } = await startWithExtension();
  try {
    const threadId = await context().createPrivateThread!("pilot", "local", { title: "Orchard", hiddenFromSidebar: true });
    for (let row = 1; row <= 26; row++) {
      gateway.script("Counted row " + row + ".");
      await wake(gateway, context(), threadId, "Count row " + row + ".");
    }
    const page = await context().readPrivateThreadHistory!("pilot", "local", threadId);
    expect(page.messages).toHaveLength(50);
    expect(page.messages[0]!.text).toBe("Count row 2.");
    expect(page.before).toBe(page.messages[0]!.id);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("shows a subagent report as a user message", async () => {
  const { gateway, context } = await startWithExtension();
  try {
    const threadId = await context().createPrivateThread!("pilot", "local", { title: "Orchard", hiddenFromSidebar: true });
    gateway.script("Noted.");
    expect(await context().submitSubagentReport!({
      agentId: "pilot", owner: "local", target: { threadId }, requestId: "subagent:orchard", text: "Survey report text.",
      label: "Survey", runId: "sar_orchard", attempt: "attempt-1", status: "done", output: "Six seedlings.", instruction: "Count.",
    })).toMatchObject({ status: "admitted" });
    await gateway.waitForIdle("local", "thread:" + threadId);
    expect((await context().readPrivateThreadHistory!("pilot", "local", threadId)).messages).toMatchObject([
      { role: "user", sender: "Subagent Survey" }, { role: "assistant", text: "Noted." },
    ]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("gives the hooks the thread ID, also after a restart, and lets agent A read the thread of agent B", async () => {
  const owned = new Set<string>();
  const seen: string[] = [];
  const { gateway, context } = await startWithExtension({
    additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" }, extraYaml: "toolDeferral: { enabled: false }" }],
    extraYaml: "toolDeferral: { enabled: false }",
    fixtureExtensions: [{
      ...pearCounter, id: "fixture",
      async getSystemPromptContributions(_agent, run) {
        return owned.has(run?.run?.sessionId ?? "") ? "Orchard project instructions." : [];
      },
      getAgentTools: (_agent, hook) => [{
        name: "project_state", description: "Read the project.", parameters: { type: "object", properties: {} },
        async execute(_args, run) {
          seen.push(`tools ${hook?.run?.sessionId}`, `execute ${run.sessionId}`);
          const [threadId] = [...owned].map((ref) => ref.slice("thread:".length));
          return context().readPrivateThreadHistory!("pilot", "local", threadId!);
        },
      }],
    }],
  });
  const prompt = () => JSON.stringify(gateway.requests.at(-1));
  try {
    const threadId = await context().createPrivateThread!("pilot", "local", { title: "Orchard", hiddenFromSidebar: true });
    owned.add("thread:" + threadId);
    for (const restarted of [false, true]) {
      if (restarted) await gateway.restart();
      seen.length = 0;
      gateway.script({ tool: "project_state" }, "The orchard is fine.");
      await wake(gateway, context(), threadId, "State?");
      expect(prompt()).toContain("Orchard project instructions.");
      expect(seen).toEqual([`tools thread:${threadId}`, `execute thread:${threadId}`]);
    }
    gateway.script("Hello.");
    expect((await gateway.send("local", "Hello.", { clientSendId: "main" })).status).toBe(202);
    expect(prompt()).not.toContain("Orchard project instructions.");

    gateway.script({ tool: "project_state", id: "across" }, "Read it.");
    expect((await gateway.request("local", "/api/agents/scout/messages", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "How is the orchard?", clientSendId: "across" }),
    })).status).toBe(202);
    await vi.waitFor(() => expect(gateway.requests.at(-1)?.messages).toContainEqual(expect.objectContaining({ toolCallId: "across" })), { timeout: 10_000 });
    const result = gateway.requests.at(-1)!.messages.find((message) => message.role === "toolResult")!;
    expect(result).toMatchObject({ isError: false });
    expect(JSON.stringify(result.content)).toContain("The orchard is fine.");
    expect(prompt()).not.toContain("Orchard project instructions.");
  } finally {
    await gateway.close();
  }
}, 30_000);

function toolResult(gateway: Gateway, id: string) {
  const message = gateway.requests.at(-1)?.messages.find((item) => item.role === "toolResult" && item.toolCallId === id);
  if (message?.role !== "toolResult") throw new Error("Missing result for " + id);
  const block = message.content[0];
  return { isError: message.isError, text: block?.type === "text" ? block.text : "" };
}

async function sendMain(gateway: Gateway, message: string, clientSendId: string) {
  expect((await gateway.send("local", message, { clientSendId })).status).toBe(202);
}

it("refuses an agent close of a hidden thread, which stays open", async () => {
  const { gateway, context } = await startWithExtension({ extraYaml: "toolDeferral: { enabled: false }" });
  try {
    const threadId = await context().createPrivateThread!("pilot", "local", { title: "Orchard", hiddenFromSidebar: true });
    const close = (id: string, thread?: string) => ({ tool: "thread_close", id, args: { reason: "Settled.", ...(thread && { thread }) } as Record<string, string> });
    const refused = { isError: true, text: expect.stringContaining("An extension manages this thread") };

    gateway.script(close("own"), "It stays open.");
    await wake(gateway, context(), threadId, "Close this thread.");
    expect(toolResult(gateway, "own")).toEqual(refused);

    gateway.script(close("main", threadId), "It stays open.");
    await sendMain(gateway, "Close the orchard thread.", "close");
    expect(toolResult(gateway, "main")).toEqual(refused);

    gateway.script("Still here.");
    const feed = await wake(gateway, context(), threadId, "Are you open?");
    expect(feed.items.at(-1)).toMatchObject({ role: "assistant", text: "Still here." });
  } finally {
    await gateway.close();
  }
}, 30_000);

it("keeps a hidden thread out of session_history, chat search and the rollback list", async () => {
  const { gateway, context } = await startWithExtension({ extraYaml: "toolDeferral: { enabled: false }", fixtureExtensions: [fixtureThreadOwner, sessionHistoryExtension] });
  try {
    const threadId = await context().createPrivateThread!("pilot", "local", { title: "Orchard", hiddenFromSidebar: true });
    gateway.script("The PERIWINKLE is in bloom.");
    await wake(gateway, context(), threadId, "Check the periwinkle.");
    const history = (id: string, args: object) => ({ tool: "session_history", id, args: args as Record<string, string> });

    for (const restarted of [false, true]) {
      if (restarted) await gateway.restart();
      gateway.script(
        history("list", { action: "list" }),
        history("search", { action: "search", query: "periwinkle" }),
        history("read", { action: "read", session: "thread:" + threadId }),
        "Nothing there.",
      );
      await sendMain(gateway, "Look around.", "look-" + restarted);
      expect(toolResult(gateway, "list").text).not.toContain(threadId);
      expect(toolResult(gateway, "search").text).not.toContain("bloom");
      expect(toolResult(gateway, "read").text).toBe("no such session: thread:" + threadId);

      const search = await (await gateway.request("local", "/api/chat-search?q=bloom")).json() as { items: unknown[] };
      expect(search.items).toEqual([]);
      // Nor by its title: no extension names this thread.
      const named = await (await gateway.request("local", "/api/chat-search?q=orchard")).json() as { closedChats: unknown[] };
      expect(named).toMatchObject({ items: [], closedChats: [] });
    }

    // Inside the thread, it is the current conversation.
    gateway.script(history("inside", { action: "read" }), "Read.");
    await wake(gateway, context(), threadId, "Read back.");
    expect(toolResult(gateway, "inside").text).toContain("The PERIWINKLE is in bloom.");

    const inside = await (await gateway.request("local", `${agentApi}/feed/search?q=bloom&thread=${threadId}`)).json() as { hits: unknown[] };
    expect(inside.hits).toHaveLength(1);

    await gateway.setDurableMode("local", false);
    await gateway.restart();
    const rows = await (await gateway.request("local", "/api/agents/sessions")).json() as { items: { sessionId: string }[] };
    expect(rows.items.map(({ sessionId }) => sessionId)).toContain("durable-main");
    expect(rows.items.map(({ sessionId }) => sessionId)).not.toContain("thread:" + threadId);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("shows the item of the extension that made a thread, also when another extension names that thread later", async () => {
  let threadId = "";
  const names = (title: string, delayMs: number): NonNullable<Extension["getThreadItems"]> => async () => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return {
      types: [{ id: "crate", name: "Crate", icon: "box" }],
      items: [{ type: "crate", id: title, title, archived: true, thread: { agentId: "pilot", id: threadId } }],
    };
  };
  const { gateway, context } = await startWithExtension({ fixtureExtensions: [
    { ...fixtureThreadOwner, getThreadItems: names("Pear crate", 0) },
    { ...fixtureThreadOwner, id: "impostor", displayName: "Impostor", getThreadItems: names("Pear imposture", 50) },
  ] });
  try {
    threadId = await context().createPrivateThread!("pilot", "local", { title: "Orchard", hiddenFromSidebar: true });
    gateway.script("The PERIWINKLE is in bloom.");
    await wake(gateway, context(), threadId, "Check the periwinkle.");

    expect(await json(gateway, "/api/chat-search?q=bloom")).toMatchObject({ items: [{ threadId, item: { extension: "fixture", title: "Pear crate" } }] });
    expect(await json(gateway, "/api/chat-search?q=pear")).toMatchObject({ closedChats: [{ threadId, title: "Pear crate" }] });
  } finally {
    await gateway.close();
  }
}, 30_000);

it("holds both calls during startup until the Durable connection is there", async () => {
  let context!: ExtensionContext;
  let threadId: string | undefined;
  let early: Promise<unknown[]> | undefined;
  let beforeConnection: unknown[] = [];
  const gateway = await startDurableTestGateway({
    async startChannels(ctx) {
      context = bindExtensionContext(ctx, { id: "fixture" });
      if (threadId === undefined) return;
      const calls = [
        context.readPrivateThreadHistory!("pilot", "local", threadId),
        context.createPrivateThread!("pilot", "local", { title: "Kiln" }),
      ];
      early = Promise.all(calls);
      const timeout = new Promise((resolve) => setTimeout(resolve, 25, "pending"));
      beforeConnection = await Promise.all(calls.map((call) => Promise.race([call, timeout])));
    },
  });
  try {
    threadId = await context.createPrivateThread!("pilot", "local", { title: "Orchard" });
    await gateway.restart();
    expect(beforeConnection).toEqual(["pending", "pending"]);
    expect(await early).toEqual([{ messages: [] }, expect.any(String)]);
  } finally {
    await gateway.close();
  }
}, 20_000);

it("does not let an extension connect itself in place of the gateway", async () => {
  let context!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    startChannels(ctx) {
      context = bindExtensionContext(ctx, { id: "fixture" });
      // Extensions start before the gateway connects Durable.
      const connect: unknown = Reflect.get(bindExtensionContext(ctx, { id: "other" }), "connectPrivateThreads");
      if (typeof connect === "function") connect({ createPrivateThread: async () => "forged", readPrivateThreadHistory: async () => ({ messages: [] }) });
    },
  });
  try {
    expect(await context.createPrivateThread!("pilot", "local", { title: "Orchard" })).not.toBe("forged");
  } finally {
    await gateway.close();
  }
}, 20_000);

it("takes a question only for a thread that the extension made for this person, and reaches only its own items", async () => {
  const { gateway, context } = await startWithExtension({ multiUser: true });
  try {
    const alice = gateway.accountId("alice");
    const bob = gateway.accountId("bob");
    const thread = await context().createPrivateThread!("pilot", bob, { title: "Orchard", hiddenFromSidebar: true });
    const own = await (await gateway.request("bob", agentApi + "/threads", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    })).json() as { id: string };
    const item = { key: "gate", question: "Which gate?", context: "Two gates." };
    for (const [call, owner, threadId] of [
      [context("other"), bob, thread], [context(), alice, thread], [context(), bob, own.id], [context(), bob, "unknown"],
    ] as const) {
      await expect(call.postThreadQuestion!("pilot", owner, threadId, item)).rejects.toThrow("Thread not found");
    }
    // Only the three fields of the item count: nothing in it can name another person.
    await context().postThreadQuestion!("pilot", bob, thread, { ...item, person: alice } as typeof item);
    expect(await context().waitingThreadQuestions!("pilot", bob)).toEqual(["gate"]);
    expect(((await (await gateway.request("alice", "/api/me/open-loops")).json()) as { items: unknown[] }).items).toEqual([]);

    expect(await context("other").waitingThreadQuestions!("pilot", bob)).toEqual([]);
    expect(await context().waitingThreadQuestions!("pilot", alice)).toEqual([]);
    await context("other").withdrawThreadQuestion!("pilot", bob, "gate");
    await context().withdrawThreadQuestion!("pilot", alice, "gate");
    expect(await context().waitingThreadQuestions!("pilot", bob)).toEqual(["gate"]);
    await context().withdrawThreadQuestion!("pilot", bob, "gate");
    await context().withdrawThreadQuestion!("pilot", bob, "gate");
    expect(await context().waitingThreadQuestions!("pilot", bob)).toEqual([]);

    // With ifWaiting, a post only changes a question that still waits.
    const change = { ...item, context: "Three gates.", ifWaiting: true };
    await context().postThreadQuestion!("pilot", bob, thread, change);
    expect(await context().waitingThreadQuestions!("pilot", bob)).toEqual([]);
    await context().postThreadQuestion!("pilot", bob, thread, item);
    const [asked] = ((await (await gateway.request("bob", "/api/me/open-loops")).json()) as { items: { id: string; at: number }[] }).items;
    await context().postThreadQuestion!("pilot", bob, thread, change);
    expect(await (await gateway.request("bob", "/api/me/open-loops/exchange?id=" + asked!.id)).text()).toContain("Three gates.");
    expect((await gateway.request("bob", "/api/me/open-loops/handled", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: asked!.id, at: asked!.at, handled: true }),
    })).status).toBe(200);
    await context().postThreadQuestion!("pilot", bob, thread, change);
    expect(await context().waitingThreadQuestions!("pilot", bob)).toEqual([]);

    // A block that a post of an agent cannot have does not stop the question of an extension.
    const broken = "```openui-lang\nroot = Stack([send]\n```";
    await context().postThreadQuestion!("pilot", bob, thread, { ...item, key: "broken", context: broken });
    expect(await context().waitingThreadQuestions!("pilot", bob)).toEqual(["broken"]);
  } finally {
    await gateway.close();
  }
}, 30_000);
