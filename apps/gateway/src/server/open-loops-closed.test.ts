import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { ExtensionContext } from "@mage/shared";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

// ALG-1195: the seams of the "Testing Decisions" of the issue, approved by Pom on the issue.
type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];
type Item = { id: string; type: string; text: string; at?: number; due?: string };
type Closed = { id: string; type: string; text: string; agent: { id: string }; closed: { at: number; by: string; reason?: string; unanswered: boolean } };

const json = (method: string, body: object) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function call(gateway: Gateway, user: User, pathname: string, method = "GET", body?: object) {
  const response = await gateway.request(user, pathname, body ? json(method, body) : { method });
  expect(response.ok, method + " " + pathname + " " + response.status).toBe(true);
  return response.json();
}
const loops = async (gateway: Gateway, user: User = "local") =>
  await call(gateway, user, "/api/me/open-loops") as { items: Item[]; closed: Closed[] };
const post = (gateway: Gateway, key: string, question: string, user: User = "local", more: object = {}) =>
  call(gateway, user, "/api/me/open-loops/posts", "POST", { agent: "pilot", key, question, context: "", ...more });
const handle = (gateway: Gateway, id: string, handled: boolean, user: User = "local") =>
  gateway.request(user, "/api/me/open-loops/handled", json("PUT", { id, at: 0, handled }));
const openLoops = async () => [(await import("../durable-mode/open-loops-extension.js")).openLoopsExtension];
const start = (options: Parameters<typeof startDurableTestGateway>[0] = {}) =>
  startDurableTestGateway({ fixtureExtensions: openLoops, ...options });

let sent = 0;
/** A person asks in a private chat, and the model calls one tool. Returns the text of its result. */
async function tool(gateway: Gateway, name: string, args: Record<string, string | boolean | null>, user: User = "local", threadId?: string) {
  const id = "call-" + ++sent;
  // Each call starts in a new thread: the small context of the test model then never compacts a loaded tool away.
  threadId ??= (await call(gateway, user, "/api/agents/pilot/threads", "POST", { title: id }) as { id: string }).id;
  // Some tools are loaded only on demand.
  gateway.script({ tool: "tool_search", args: { query: name, limit: 1 } }, { tool: name, args, id }, "Done " + sent);
  const response = await gateway.send(user, "Tidy up " + sent, { clientSendId: id, sessionId: "thread:" + threadId });
  expect(response.status).toBe(202);
  const message = gateway.requests.at(-1)!.messages.find((item) => item.role === "toolResult" && item.toolCallId === id) as
    { content: { text?: string }[] } | undefined;
  return message?.content.map(({ text }) => text ?? "").join("") ?? "";
}
const withdraw = (gateway: Gateway, args: Record<string, string | boolean>, user: User = "local", threadId?: string) =>
  tool(gateway, "open_loops_withdraw", args, user, threadId);
const items = async (gateway: Gateway, user: User = "local") =>
  (await loops(gateway, user)).items.filter(({ type }) => type === "question" || type === "loop");

it("records a withdrawn posted item with its reason, and reopens it as it was", async () => {
  const gateway = await start();
  try {
    await loops(gateway);
    await post(gateway, "gate", "Which gate opens?", "local", { due: "2027-03-01" });
    const [item] = await items(gateway);

    expect(await withdraw(gateway, { key: "gate" })).toContain("reason");
    expect(await withdraw(gateway, { key: "gate", reason: "  " })).toContain("reason");
    expect(await items(gateway)).toEqual([item]);
    expect((await loops(gateway)).closed).toEqual([]);

    const before = Date.now();
    expect(await withdraw(gateway, { key: "gate", reason: "The east gate\nis chosen." })).toContain("withdrawn");
    expect(await items(gateway)).toEqual([]);
    const [closed] = (await loops(gateway)).closed;
    expect(closed).toEqual({
      id: item!.id, type: "question", agent: { id: "pilot", name: "pilot" }, place: { kind: "none" }, text: "Which gate opens?",
      href: "/chat/pilot", closed: { at: expect.any(Number), by: "agent", reason: "The east gate is chosen.", unanswered: true },
    });
    expect(closed!.closed.at).toBeGreaterThanOrEqual(before);

    await gateway.restart();
    expect((await loops(gateway)).closed).toEqual([closed]);
    expect((await handle(gateway, item!.id, false)).status).toBe(200);
    expect(await items(gateway)).toEqual([item]);
    expect((await loops(gateway)).closed).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

const scout = { id: "scout", model: { provider: "faux", model: "fixture" }, extraYaml: "role: Counts garden beds\n" };
const listed = async (gateway: Gateway, user: User = "local") =>
  JSON.parse(await tool(gateway, "open_loops_list", {}, user)) as { items: { id?: string; text: string }[] };
const texts = (all: { text: string }[]) => all.map(({ text }) => text).sort();

/** A real run of the other agent: one tool call, and the text of its result. */
async function scoutTool(gateway: Gateway, args: Record<string, string | boolean | null>, name = "open_loops_withdraw") {
  const id = "scout-" + ++sent;
  const reply = sent;
  const from = gateway.requests.length;
  // Each call starts in a new thread, so no call reaches the turn or the loaded tools of an earlier one.
  const thread = await call(gateway, "local", "/api/agents/scout/threads", "POST", { title: id }) as { id: string };
  gateway.script({ tool: "tool_search", args: { query: name, limit: 1 } }, { tool: name, args, id }, "Told " + reply);
  await call(gateway, "local", "/api/agents/scout/messages", "POST",
    { message: "Tidy up " + reply, clientSendId: id, sessionId: "thread:" + thread.id });
  const result = await vi.waitFor(() => {
    const message = gateway.requests.slice(from).flatMap(({ messages }) => messages)
      .find((item) => item.role === "toolResult" && item.toolCallId === id) as { content: { text?: string }[] } | undefined;
    expect(message).toBeDefined();
    return message!.content.map(({ text }) => text ?? "").join("");
  }, { timeout: 15_000 });
  // The turn must take its last scripted reply before the next script.
  await vi.waitFor(async () => expect((await call(gateway, "local", "/api/agents/scout/feed?thread=" + thread.id))
    .items.at(-1)).toMatchObject({ text: "Told " + reply }), { timeout: 15_000 });
  return result;
}

/** A call from a job script: a run of the agent with no person. */
async function script(gateway: Gateway, args: object, sessionId = "scheduler:beds:1", name = "open_loops_withdraw") {
  const { createExtensionContext } = await import("../extensions/context.js");
  const { loadConfig } = await import("../config/index.js");
  const { token } = createExtensionContext(loadConfig()).mintToolToken!({ agentId: "pilot", sessionId, runId: "1" });
  const response = await gateway.request("local", "/internal/tools",
    json("POST", { tool: name, args, agentId: "pilot", agentToken: token, sessionId, runId: "1" }));
  return JSON.stringify(await response.json());
}

it("withdraws by id only the agent's own item that the list of the run shows", async () => {
  const gateway = await start({ additionalAgents: [scout] });
  try {
    await loops(gateway);
    await post(gateway, "gate", "Which gate opens?");
    await post(gateway, "paint", "Paint is not here.", "local", { waiting: false });
    const [gate, paint] = await items(gateway);
    const result = await listed(gateway);
    expect(result.items.filter(({ id }) => id).map(({ id, text }) => [id, text]).sort()).toEqual([
      [gate!.id, "Which gate opens?"], [paint!.id, "Paint is not here."],
    ].sort());

    const noId = "No item has this id.";
    // Another agent, also with a forged agent ID.
    expect(await scoutTool(gateway, { id: gate!.id, reason: "Mine now.", agent: "pilot" })).not.toContain("withdrawn");
    expect(await scoutTool(gateway, { key: "gate", reason: "Mine now.", agent: "pilot" })).not.toContain("withdrawn");
    expect(await scoutTool(gateway, { id: gate!.id, reason: "Mine now." })).toContain(noId);
    expect(await withdraw(gateway, { id: "q_unknown", reason: "Settled." })).toContain(noId);
    expect(await withdraw(gateway, { id: gate!.id, key: "gate", reason: "Settled." })).toContain("exactly one");
    // A run without a person has no list.
    expect(await script(gateway, { id: gate!.id, reason: "Settled." })).toContain(noId);
    expect(await items(gateway)).toHaveLength(2);

    expect(await withdraw(gateway, { id: gate!.id, reason: "Gate 2 opens.", answered: true })).toContain("withdrawn");
    expect(await script(gateway, { key: "paint", reason: "The paint came." })).toContain("withdrawn");
    expect(await items(gateway)).toEqual([]);
    const { closed } = await loops(gateway);
    expect(closed.map(({ text, type, closed: { reason, unanswered } }) => [text, type, reason, unanswered])).toEqual([
      ["Paint is not here.", "loop", "The paint came.", false],
      ["Which gate opens?", "question", "Gate 2 opens.", false],
    ]);
  } finally {
    await gateway.close();
  }
}, 90_000);

/** One message to the agent of a room, with one tool call. Returns the text of its result. */
async function inRoom(gateway: Gateway, path: string, name: string, args: Record<string, string | boolean | null>, user: User) {
  const id = "room-" + ++sent;
  const from = gateway.requests.length;
  const reply = "Done " + sent;
  gateway.script({ tool: "tool_search", args: { query: name, limit: 1 } }, { tool: name, args, id }, reply);
  await call(gateway, user, path + "/messages", "POST", { clientSendId: id, message: "@pilot Tidy up." });
  await vi.waitFor(async () => {
    const feed = await call(gateway, user, path + "/feed");
    expect(feed.items.at(-1)).toMatchObject({ text: reply });
    expect(feed.roomRuns).toEqual([]);
  }, { timeout: 15_000 });
  const message = gateway.requests.slice(from).flatMap(({ messages }) => messages)
    .find((item) => item.role === "toolResult" && item.toolCallId === id) as { content: { text?: string }[] };
  return message.content.map(({ text }) => text ?? "").join("");
}

async function createRoom(gateway: Gateway, user: User = "local") {
  const { id } = await call(gateway, user, "/api/chat-projects", "POST", { name: "Orchard" }) as { id: string };
  await call(gateway, user, `/api/rooms/${id}/agents`, "POST", { agentId: "pilot" });
  return { id, path: "/api/rooms/" + id };
}

it("in a room that others read, withdraws only what the list of that run shows", async () => {
  // The 7,000 tokens of the test model compact the loaded tool away in this long room.
  const gateway = await start({ multiUser: true, fauxLimits: { contextWindow: 32_000 } });
  try {
    await loops(gateway, "bob");
    await loops(gateway, "alice");
    const room = await createRoom(gateway, "alice");
    // While nobody else reads the room, a key works as from any run, also for a named person.
    await post(gateway, "paint", "Which paint?", "bob");
    expect(await inRoom(gateway, room.path, "open_loops_withdraw",
      { key: "paint", person: gateway.accountId("bob"), reason: "Green." }, "alice")).toContain("withdrawn");
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    await post(gateway, "private", "Which gate opens?", "alice");
    const [hidden] = await items(gateway, "alice");
    const item = (key: string, question: string) => ({ key, question, context: "" });
    await inRoom(gateway, room.path, "open_loops_post", item("shed", "Which shed?"), "alice");
    await inRoom(gateway, room.path, "open_loops_post", item("roof", "Is the roof dry?"), "bob");

    const noKey = "No item has this key.";
    expect(await inRoom(gateway, room.path, "open_loops_withdraw", { id: hidden!.id, reason: "Settled." }, "alice")).toContain("No item has this id.");
    expect(await inRoom(gateway, room.path, "open_loops_withdraw", { key: "private", reason: "Settled." }, "alice")).toContain(noKey);
    expect(await inRoom(gateway, room.path, "open_loops_withdraw", { key: "roof", reason: "Settled." }, "alice")).toContain(noKey);
    expect(await inRoom(gateway, room.path, "open_loops_withdraw",
      { key: "roof", person: gateway.accountId("bob"), reason: "Settled." }, "alice")).toContain(noKey);
    // A room run with no person withdraws nothing.
    expect(await script(gateway, { key: "shed", person: gateway.accountId("alice"), reason: "Settled." }, "room:" + room.id)).toContain(noKey);
    expect(texts(await items(gateway, "alice"))).toEqual(["Which gate opens?", "Which shed?"]);

    expect(await inRoom(gateway, room.path, "open_loops_withdraw", { key: "shed", reason: "The red one." }, "alice")).toContain("withdrawn");
    expect(texts((await loops(gateway, "alice")).closed)).toEqual(["Which shed?"]);
    // Another user sees nothing of it and cannot reopen it.
    expect(texts((await loops(gateway, "bob")).closed)).toEqual(["Which paint?"]);
    expect((await handle(gateway, (await loops(gateway, "alice")).closed[0]!.id, false, "bob")).status).toBe(404);
    expect(texts(await items(gateway, "bob"))).toEqual(["Is the roof dry?"]);
  } finally {
    await gateway.close();
  }
}, 90_000);

const update = (gateway: Gateway, args: Record<string, string | boolean>) => tool(gateway, "topics_update", args);
const memory = async (gateway: Gateway, user: User = "local") =>
  (await loops(gateway, user)).items.filter(({ id }) => !id.startsWith("q_")).filter(({ type }) => type === "loop");

it("needs a note to close a memory loop, records it for each reader, and reopens it", async () => {
  let now = Date.now();
  const gateway = await start({ now: () => now });
  try {
    await loops(gateway);
    await update(gateway, { action: "save", title: "Gate choice", note: "Two gates.", waitsOn: "user", question: "Which gate?", due: "2027-01-08" });
    await update(gateway, { action: "save", title: "Seed order", note: "On hold.", waitsOn: "user", question: "Order seeds?" });
    await update(gateway, { action: "save", title: "Fence paint", note: "Paint is late." });
    const open = await memory(gateway);
    const loop = (text: string) => open.find((item) => item.text === text)!;
    const topics = (await call(gateway, "local", "/api/agents/pilot/memory")).topics as { id: string; title: string }[];
    const topic = (title: string) => topics.find((item) => item.title === title)!.id;

    for (const action of ["resolve", "drop"]) {
      expect(await update(gateway, { id: topic("Gate choice"), action })).toContain("note");
      expect(await update(gateway, { id: topic("Gate choice"), action, note: " " })).toContain("note");
    }
    expect(await memory(gateway)).toHaveLength(3);

    await update(gateway, { id: topic("Gate choice"), action: "resolve", note: "The east gate." });
    await update(gateway, { id: topic("Seed order"), action: "resolve", note: "You said yes.", answered: true });
    await update(gateway, { id: topic("Fence paint"), action: "drop", note: "Painted." });
    expect(await memory(gateway)).toEqual([]);
    const { closed } = await loops(gateway);
    expect(closed.map(({ id, type, text, closed }) => [id, type, text, closed])).toEqual([
      [loop("Fence paint").id, "loop", "Fence paint", { at: expect.any(Number), by: "agent", reason: "Painted.", unanswered: false }],
      [loop("Order seeds?").id, "loop", "Order seeds?", { at: expect.any(Number), by: "agent", reason: "You said yes.", unanswered: false }],
      [loop("Which gate?").id, "loop", "Which gate?", { at: expect.any(Number), by: "agent", reason: "The east gate.", unanswered: true }],
    ]);
    // A decision needs no note to go.
    expect(await update(gateway, { id: topic("Gate choice"), action: "drop" })).toContain(topic("Gate choice"));

    for (const item of open) expect((await handle(gateway, item.id, false)).status).toBe(200);
    expect(await memory(gateway)).toEqual(open);
    expect((await loops(gateway)).closed).toEqual([]);

    // My close writes no record for this list.
    expect((await handle(gateway, loop("Fence paint").id, true)).status).toBe(200);
    expect((await loops(gateway)).closed).toEqual([]);

    await update(gateway, { id: topic("Seed order"), action: "drop", note: "Seeds came." });
    // The store keeps the record until the next close: the list checks the age itself.
    now += 8 * 24 * 3_600_000;
    expect((await loops(gateway)).closed).toEqual([]);
    expect((await handle(gateway, loop("Order seeds?").id, false)).status).toBe(404);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("shows a room loop that another member closed to each member", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await loops(gateway, "bob");
    await loops(gateway, "alice");
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    await inRoom(gateway, room.path, "topics_update", { action: "save", title: "Shed roof", note: "It leaks." }, "alice");
    // The first topic of a new memory.
    await inRoom(gateway, room.path, "topics_update", { action: "drop", id: "t_1", note: "Fixed." }, "bob");
    for (const user of ["alice", "bob"] as const) {
      expect((await loops(gateway, user)).closed).toMatchObject([{ text: "Shed roof", closed: { by: "agent", reason: "Fixed." } }]);
    }
  } finally {
    await gateway.close();
  }
}, 90_000);

const thread = async (gateway: Gateway, title: string) => {
  const { id } = await call(gateway, "local", "/api/agents/pilot/threads", "POST", { title }) as { id: string };
  gateway.script("Noted " + title + ".");
  await gateway.send("local", "Check " + title + ".", { clientSendId: "seed-" + ++sent, sessionId: "thread:" + id });
  return id;
};
const threadsOf = async (gateway: Gateway) =>
  await call(gateway, "local", "/api/agents/pilot/threads") as { id: string; closed: boolean }[];
const closedThreads = async (gateway: Gateway) => (await loops(gateway)).closed.filter(({ type }) => type === "thread");

it("records a thread that its agent closed, and none for my close", async () => {
  const gateway = await start({ threadSweepIntervalMs: 50 });
  try {
    await loops(gateway);
    const roof = await thread(gateway, "Roof");
    const kiln = await thread(gateway, "Kiln");
    const mine = await thread(gateway, "Gate");
    await call(gateway, "local", "/api/agents/pilot/threads/" + mine + "/close", "POST", { generation: 1 });
    const itemOf = async (title: string) => (await loops(gateway)).items.find(({ type, text }) => type !== "question" && text.includes(title));
    const open = await itemOf("Noted Roof.");

    expect(await tool(gateway, "thread_close", { thread: roof })).toContain("reason");
    expect(await tool(gateway, "thread_close", { thread: roof, reason: "  " })).toContain("reason");
    expect((await threadsOf(gateway)).find(({ id }) => id === roof)?.closed).toBe(false);

    expect(await tool(gateway, "thread_close", { thread: roof, reason: "The roof is sealed." })).toBe('Closed thread "Roof".');
    expect(await tool(gateway, "thread_close", { reason: "The kiln is cool." }, "local", kiln)).toBe("This thread closes after your reply.");
    await vi.waitFor(async () => expect(await closedThreads(gateway)).toHaveLength(2));
    const closed = await closedThreads(gateway);
    expect(closed.map(({ text, closed }) => [text, closed])).toEqual([
      ["Kiln", { at: expect.any(Number), by: "agent", reason: "The kiln is cool.", unanswered: false }],
      ["Roof", { at: expect.any(Number), by: "agent", reason: "The roof is sealed.", unanswered: false }],
    ]);
    expect(closed[1]).toMatchObject({ id: open!.id, agent: { id: "pilot" }, place: { kind: "thread", thread: { id: roof, title: "Roof" } },
      href: "/chat/pilot?thread=" + roof });

    await gateway.restart();
    expect(await closedThreads(gateway)).toEqual(closed);
    await call(gateway, "local", "/api/agents/pilot/threads/" + roof + "/reopen", "POST", {});
    expect((await threadsOf(gateway)).find(({ id }) => id === roof)?.closed).toBe(false);
    expect((await closedThreads(gateway)).map(({ text }) => text)).toEqual(["Kiln"]);
    // My close after a reopen does not bring the old record back.
    await call(gateway, "local", "/api/agents/pilot/threads/" + roof + "/close", "POST", { generation: 2 });
    expect((await closedThreads(gateway)).map(({ text }) => text)).toEqual(["Kiln"]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("records no close that my next message cancels", async () => {
  const gateway = await start();
  let release!: (reply: string) => void;
  let asked!: () => void;
  const held = new Promise<string>((resolve) => { release = resolve; });
  const answering = new Promise<void>((resolve) => { asked = resolve; });
  try {
    await loops(gateway);
    const roof = await thread(gateway, "Roof");
    const sessionId = "thread:" + roof;
    gateway.script({ tool: "thread_close", args: { reason: "Done." } }, () => { asked(); return held; }, "I stay open.");
    await gateway.postMessage("local", "Close this thread.", { sessionId, clientSendId: "done" });
    await answering;
    expect((await gateway.postMessage("local", "Wait.", { sessionId, clientSendId: "wait" })).status).toBe(202);
    release("Goodbye.");
    await vi.waitFor(async () => expect((await loops(gateway)).items.map(({ text }) => text)).toContain("I stay open."), { timeout: 15_000 });
    expect((await threadsOf(gateway))[0]?.closed).toBe(false);
    expect(await closedThreads(gateway)).toEqual([]);
  } finally {
    release("Goodbye.");
    await gateway.close();
  }
}, 60_000);

const eightDays = 8 * 24 * 3_600_000;

it("drops an item 7 days after its close, and keeps the thread and the stored item", async () => {
  const gateway = await start();
  try {
    await loops(gateway);
    await post(gateway, "gate", "Which gate opens?");
    const [item] = await items(gateway);
    const roof = await thread(gateway, "Roof");
    await withdraw(gateway, { key: "gate", reason: "Gate 2." });
    await tool(gateway, "thread_close", { thread: roof, reason: "Sealed." });
    expect((await loops(gateway)).closed).toHaveLength(2);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + eightDays);
    expect((await loops(gateway)).closed).toEqual([]);
    expect((await handle(gateway, item!.id, false)).status).toBe(404);
    expect((await threadsOf(gateway)).find(({ id }) => id === roof)?.closed).toBe(true);
    // The posted item keeps its key for 30 days: a new post opens it again, with the same ID.
    await post(gateway, "gate", "Which gate opens now?");
    expect((await items(gateway)).map(({ id }) => id)).toEqual([item!.id]);
    expect((await loops(gateway)).closed).toEqual([]);
  } finally {
    vi.useRealTimers();
    await gateway.close();
  }
}, 90_000);

it("keeps the question of a thread that its agent closes, and loads data from before the records", async () => {
  const gateway = await start();
  try {
    await loops(gateway);
    const roof = await thread(gateway, "Roof");
    await post(gateway, "gate", "Which gate opens?");
    const [item] = await items(gateway);
    // Answering a posted item in a thread gives it that thread.
    await call(gateway, "local", "/api/me/open-loops/handled", "PUT", { id: item!.id, at: 0, handled: true, thread: roof });
    await handle(gateway, item!.id, false);
    await tool(gateway, "thread_close", { thread: roof, reason: "Sealed." });
    expect(await items(gateway)).toMatchObject([{ id: item!.id, text: "Which gate opens?" }]);

    // A question file from before this change: a handled item has no record.
    const file = path.join(gateway.home, "agent-questions.json");
    const [stored] = JSON.parse(await fs.readFile(file, "utf8"));
    await fs.writeFile(file, JSON.stringify([stored, { ...stored, id: "q_old", key: "old", handled: Date.now() }]));
    expect((await items(gateway)).map(({ id }) => id)).toEqual([item!.id]);
    expect((await loops(gateway)).closed.map(({ type }) => type)).toEqual(["thread"]);
    expect((await handle(gateway, "q_old", false)).status).toBe(200);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("lists a loop that the memory keeper closed, never as unanswered", async () => {
  const onBatch = vi.fn();
  const gateway = await start({ keeper: { turns: 1, onBatch } });
  const { MaintenanceCompletion } = await import("../maintenance/completion.js");
  const complete = vi.spyOn(MaintenanceCompletion, "complete")
    .mockResolvedValueOnce(JSON.stringify({ topics: [{ kind: "open", title: "Gate choice", note: "Two gates.", waitsOn: "user", question: "Which gate?" }] }))
    .mockResolvedValueOnce(JSON.stringify({ topics: [{ id: "t_1", dropped: true, note: "The east gate is in use." }] }))
    .mockResolvedValue('{"topics":[]}');
  try {
    await loops(gateway);
    for (const [index, message] of ["Two gates are built.", "We use the east gate."].entries()) {
      gateway.script("Noted.");
      expect((await gateway.send("local", message, { clientSendId: "keep-" + index })).status).toBe(202);
      await vi.waitFor(() => expect(onBatch).toHaveBeenCalledTimes(index + 1), { timeout: 15_000 });
    }
    expect((await loops(gateway)).closed).toMatchObject([
      { type: "loop", text: "Which gate?", closed: { by: "keeper", reason: "The east gate is in use.", unanswered: false } },
    ]);
  } finally {
    await gateway.close();
    complete.mockRestore();
  }
}, 90_000);

it("shows a memory record from before this change without a reason line", async () => {
  const gateway = await start();
  try {
    await loops(gateway);
    await update(gateway, { action: "save", title: "Fence paint", note: "Paint is late." });
    const [open] = await memory(gateway);
    const { createSession } = await import("@earendil-works/pi-durable");
    const { openNodeSqliteStorage } = await import("@earendil-works/pi-durable/storage/sqlite/node");
    const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
    const { durableStorePath } = await import("../durable/store-path.js");
    const { MemoryDoc } = await import("../durable/memory.js");
    await gateway.restart(undefined, async () => {
      const store = createSession(await openNodeSqliteStorage(durableStorePath(path.join(gateway.home, "agents", "pilot"))));
      await store.commit(async (tx) => {
        const doc = await tx.doc(MemoryDoc, "user:local", null);
        const [topic] = JSON.parse(JSON.stringify(doc.topics));
        doc.topics = [];
        doc.closed = [{ ...topic, closed: { by: "agent", at: Date.now() } }];
      }, BACKGROUND_CONTEXT);
      await store.close(BACKGROUND_CONTEXT);
    });
    const [closed] = (await loops(gateway)).closed;
    expect(closed).toMatchObject({ id: open!.id, text: "Fence paint" });
    expect(closed!.closed).toEqual({ at: expect.any(Number), by: "agent", unanswered: false });
    expect((await handle(gateway, open!.id, false)).status).toBe(200);
    expect(await memory(gateway)).toEqual([open]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("leaves the item of a scheduled job to its job, also by ID", async () => {
  const gateway = await start();
  try {
    await loops(gateway);
    await post(gateway, "job:beds", "Which bed first?");
    // What the scheduler stores on the item of a job.
    const file = path.join(gateway.home, "agent-questions.json");
    const [stored] = JSON.parse(await fs.readFile(file, "utf8"));
    await fs.writeFile(file, JSON.stringify([{ ...stored, count: 1, failed: true }]));
    const [item] = await items(gateway);
    expect(await withdraw(gateway, { id: item!.id, reason: "Settled." })).toContain("No item has this id.");
    expect(await withdraw(gateway, { key: "job:beds", reason: "Settled." })).toContain("No item has this key.");
    expect(await items(gateway)).toEqual([item]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps a question that its agent withdrew for 7 days, and reopens it as it was", async () => {
  const maintenance = { provider: "anthropic", model: "claude-sonnet-5-5" };
  const gateway = await start({ extraConfig: { maintenance } });
  const { MaintenanceCompletion } = await import("../maintenance/completion.js");
  const complete = vi.spyOn(MaintenanceCompletion, "complete").mockImplementation(async ({ system, prompt }) =>
    system.startsWith("You read the last turn of a chat") && prompt.includes("Shall I order seeds?")
      && !prompt.includes("Tidy up")
      ? JSON.stringify({ kind: "question", question: "Should the agent order seeds?", due: "2999-03-01", answered: [] }) : null);
  try {
    await loops(gateway);
    gateway.script("Shall I order seeds?");
    expect((await gateway.send("local", "Restock the nursery.", { clientSendId: "seeds" })).status).toBe(202);
    const question = await vi.waitFor(async () => {
      const [found] = (await items(gateway)).filter(({ type }) => type === "question");
      expect(found).toBeDefined();
      return found!;
    });
    expect(await withdraw(gateway, { id: question.id, reason: "Seeds are ordered." })).toContain("withdrawn");
    expect((await loops(gateway)).closed).toMatchObject([{ id: question.id, type: "question", text: "Should the agent order seeds?",
      closed: { unanswered: true } }]);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 6 * 24 * 3_600_000);
    expect((await loops(gateway)).closed).toHaveLength(1);
    expect((await handle(gateway, question.id, false)).status).toBe(200);
    expect((await items(gateway)).filter(({ type }) => type === "question")).toEqual([question]);
  } finally {
    vi.useRealTimers();
    await gateway.close();
    complete.mockRestore();
  }
}, 60_000);

it("lets a room run with no person close the loops of the room, and withdraw nothing", async () => {
  let inputs!: ExtensionContext;
  const gateway = await start({ startChannels(context) {
    inputs = context;
    context.registerChannelVerifier?.("slack", () => true);
    context.registerChannelPlaceVerifier?.("slack", () => true);
    context.registerChannelOwnerResolver?.("slack", () => "local");
    context.registerDeliverySink("slack", async () => ({ receipt: "receipt" }));
  } });
  try {
    await loops(gateway);
    const room = await createRoom(gateway);
    await call(gateway, "local", room.path + "/channels", "PUT", { surface: "slack", workspace: "T-orchard", channelId: "C-planning" });
    await inRoom(gateway, room.path, "topics_update", { action: "save", title: "Shed roof", note: "It leaks." }, "local");
    await inRoom(gateway, room.path, "open_loops_post", { key: "shed", question: "Which shed?", context: "" }, "local");

    const roof = (await loopRows(gateway)).find(({ text }) => text === "Shed roof")!;
    const from = gateway.requests.length;
    gateway.script({ tool: "tool_search", args: { query: "open_loops_withdraw open_loops_tag", limit: 5 } },
      { tool: "open_loops_withdraw", id: "close-id", args: { id: roof.id, reason: "Settled." } },
      { tool: "open_loops_tag", id: "tag-id", args: { id: roof.id, waitsOn: "user", question: "Mine?" } },
      { tool: "topics_update", id: "drop", args: { id: "t_1", action: "drop", note: "Fixed." } },
      { tool: "tool_search", args: { query: "open_loops_withdraw", limit: 1 } },
      { tool: "open_loops_withdraw", id: "take", args: { key: "shed", reason: "Settled." } }, "Told the channel.");
    const place = { surface: "slack", team: "T-orchard", botKey: "pilot", channel: "C-planning" } as const;
    expect(await inputs.submitChannelInput!({
      kind: "channel", agentId: "pilot", surface: "slack", requestId: "no-person", mentioned: true, text: "Tidy up.",
      actor: { surface: "slack", team: "T-orchard", id: "U-morgan", name: "Morgan" },
      message: { id: "1700000000.000900", timestamp: Date.now() + 1000 },
      route: { sink: "slack", destination: { channel: "C-planning" }, ingress: place },
    })).toMatchObject({ status: "admitted" });
    const refusal = await vi.waitFor(() => {
      const found = gateway.requests.slice(from).flatMap(({ messages }) => messages)
        .find((item) => item.role === "toolResult" && item.toolCallId === "take");
      expect(found).toBeDefined();
      return JSON.stringify(found);
    }, { timeout: 15_000 });
    expect(refusal).toContain("No item has this key.");
    for (const callId of ["close-id", "tag-id"]) {
      const result = gateway.requests.slice(from).flatMap(({ messages }) => messages)
        .find((item) => item.role === "toolResult" && item.toolCallId === callId);
      expect(JSON.stringify(result)).toContain("No item has this id.");
    }
    await vi.waitFor(async () => expect((await loops(gateway)).closed).toMatchObject([{ text: "Shed roof", closed: { reason: "Fixed." } }]));
    expect((await items(gateway)).map(({ text }) => text)).toContain("Which shed?");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("does not withdraw an item that a private run moves while the room run reads the list", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await loops(gateway, "bob");
    await loops(gateway, "alice");
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    await inRoom(gateway, room.path, "open_loops_post", { key: "shed", question: "Which shed?", context: "" }, "alice");

    // A post of a private chat lands between the two reads of the list: the memory is read after the questions.
    const { DurableWeb } = await import("../durable/web.js");
    const { postOpenLoop } = await import("../durable-mode/open-loop-post.js");
    const { getAgent, loadConfig } = await import("../config/index.js");
    const read = DurableWeb.prototype.loopMemory;
    const alice = gateway.accountId("alice");
    let moved = false;
    const spy = vi.spyOn(DurableWeb.prototype, "loopMemory").mockImplementation(async function (this: InstanceType<typeof DurableWeb>, ...args) {
      if (!moved) {
        moved = true;
        await postOpenLoop({ agent: getAgent("pilot")!, config: loadConfig(), userId: alice, chatOwnerId: alice, chatRef: "main" },
          { key: "shed", question: "Which private shed?", context: "" });
      }
      return read.apply(this, args);
    });
    expect(await inRoom(gateway, room.path, "open_loops_withdraw", { key: "shed", reason: "Settled." }, "alice")).toContain("No item has this key.");
    spy.mockRestore();
    expect(moved).toBe(true);
    expect((await items(gateway, "alice")).map(({ text }) => text)).toEqual(["Which private shed?"]);
  } finally {
    vi.restoreAllMocks();
    await gateway.close();
  }
}, 60_000);

// ALG-1248: the seams of the "Testing Decisions" of the issue.
const listedId = async (gateway: Gateway, text: string, user: User = "local") =>
  (await listed(gateway, user)).items.find((item) => item.text === text)!.id!;

it("closes its own memory loop by ID with a reason, from a chat that did not save it, and reopens it", async () => {
  const gateway = await start();
  try {
    await loops(gateway);
    await update(gateway, { action: "save", title: "Gate choice", note: "Two gates.", waitsOn: "user", question: "Which gate?", due: "2027-01-08" });
    const [loop] = await memory(gateway);
    const id = await listedId(gateway, "Which gate?");
    expect(id).toBe(loop!.id);
    const stored = async () => (await call(gateway, "local", "/api/agents/pilot/memory")).topics;
    const before = await stored();
    expect(before).toEqual([expect.objectContaining({ title: "Gate choice", note: "Two gates.", waitsOn: "user",
      question: "Which gate?", due: "2027-01-08" })]);

    expect(await withdraw(gateway, { id })).toContain("reason");
    expect(await withdraw(gateway, { id, reason: "  " })).toContain("reason");
    expect(await memory(gateway)).toEqual([loop]);

    expect(await withdraw(gateway, { id, reason: "The east gate\nis chosen." })).toContain('{"status":"withdrawn"}');
    expect(await memory(gateway)).toEqual([]);
    expect((await loops(gateway)).closed).toEqual([expect.objectContaining({
      id, type: "loop", agent: { id: "pilot", name: "pilot" }, text: "Which gate?",
      closed: { at: expect.any(Number), by: "agent", reason: "The east gate is chosen.", unanswered: true },
    })]);
    expect(await withdraw(gateway, { id, reason: "Again." })).toContain("No item has this id.");

    expect((await handle(gateway, id, false)).status).toBe(200);
    expect(await memory(gateway)).toEqual([loop]);
    expect(await stored()).toEqual(before);
  } finally {
    await gateway.close();
  }
}, 90_000);

const tag = (gateway: Gateway, args: Record<string, string | boolean | null>, user: User = "local") =>
  tool(gateway, "open_loops_tag", args, user);
const loopRows = async (gateway: Gateway, user: User = "local") =>
  (await loops(gateway, user)).items.filter(({ id }) => !id.startsWith("q_")).filter(({ type }) => type === "loop") as
    (Item & { status: string })[];
const row = ({ id, text, status, due }: Item & { status: string }) => ({ id, text, status, due });

it("tags its own memory loop as waiting, keeps a stored date, clears the tag, and refuses bad arguments", async () => {
  const gateway = await start();
  try {
    await loops(gateway);
    await update(gateway, { action: "save", title: "Gate choice", note: "Two gates." });
    await post(gateway, "paint", "Which paint?");
    const id = await listedId(gateway, "Gate choice");
    const [question] = (await items(gateway)).filter(({ id }) => id.startsWith("q_"));
    const quiet = { id, text: "Gate choice", status: "quiet", due: undefined };

    const ask = { id, waitsOn: "user", question: "Which gate opens?", due: "2027-01-08" };
    for (const [bad, reason] of [
      [{ id, question: "Which gate?" }, "waitsOn"],
      [{ id, waitsOn: "user" }, "question"],
      [{ ...ask, waitsOn: "a".repeat(101) }, "waitsOn"],
      [{ ...ask, question: "a".repeat(241) }, "question"],
      [{ ...ask, due: "2027-02-30" }, "due"],
    ] as const) expect(await tag(gateway, bad)).toContain(reason);
    expect(await tag(gateway, { ...ask, id: question!.id })).toContain("No item has this id.");
    expect((await loopRows(gateway)).map(row)).toEqual([quiet]);

    expect(await tag(gateway, ask)).toContain('{"status":"tagged"}');
    const waiting = { id, text: "Which gate opens?", status: "waiting", due: "2027-01-08" };
    expect((await loopRows(gateway)).map(row)).toEqual([waiting]);

    await tag(gateway, { id, waitsOn: "user", question: "Which gate now?" });
    expect((await loopRows(gateway)).map(row)).toEqual([{ ...waiting, text: "Which gate now?" }]);

    expect(await tag(gateway, { id, waitsOn: null })).toContain('{"status":"tagged"}');
    expect((await loopRows(gateway)).map(row)).toEqual([quiet]);
    const stored = (await call(gateway, "local", "/api/agents/pilot/memory")).topics as Record<string, unknown>[];
    expect(stored).toEqual([expect.objectContaining({ title: "Gate choice", note: "Two gates." })]);
    expect(Object.keys(stored[0]!)).not.toEqual(expect.arrayContaining(["waitsOn"]));
    expect(Object.keys(stored[0]!)).not.toEqual(expect.arrayContaining(["question"]));
    expect(Object.keys(stored[0]!)).not.toEqual(expect.arrayContaining(["due"]));
  } finally {
    await gateway.close();
  }
}, 120_000);

it("refuses a memory loop of another agent with the text of an unknown ID", async () => {
  const gateway = await start({ additionalAgents: [scout] });
  try {
    await loops(gateway);
    await update(gateway, { action: "save", title: "Gate choice", note: "Two gates." });
    const id = await listedId(gateway, "Gate choice");
    const forged = Buffer.from(JSON.stringify(["m", "scout", "user:local", "t_1"])).toString("base64url");
    const other = Buffer.from(JSON.stringify(["m", "pilot", "user:other", "t_1"])).toString("base64url");
    const noId = "<harness>\n[error] No item has this id.\n</harness>";
    const tagged = { waitsOn: "user", question: "Mine now?" };

    expect(await scoutTool(gateway, { id, reason: "Mine now." })).toBe(noId);
    expect(await scoutTool(gateway, { id, ...tagged }, "open_loops_tag")).toBe(noId);
    // The tool takes no agent argument: the refusal is the same for this loop and for an unknown ID.
    for (const [name, args] of [["open_loops_withdraw", { reason: "Mine now." }], ["open_loops_tag", tagged]] as const) {
      const foreign = await scoutTool(gateway, { ...args, id, agentId: "pilot" }, name);
      expect(foreign).toContain("agentId: unknown field");
      expect((await scoutTool(gateway, { ...args, id: "unknown", agentId: "pilot" }, name)).replace('"unknown"', `"${id}"`))
        .toBe(foreign);
    }
    for (const unknown of [forged, other, "unknown"]) {
      expect(await withdraw(gateway, { id: unknown, reason: "Settled." })).toBe(noId);
      expect(await tag(gateway, { id: unknown, ...tagged })).toBe(noId);
    }
    // A run without a person has no list.
    expect(await script(gateway, { id, reason: "Settled." })).toContain("No item has this id.");
    expect(await script(gateway, { id, ...tagged }, "scheduler:beds:1", "open_loops_tag")).toContain("No item has this id.");
    expect((await loopRows(gateway)).map(row)).toEqual([{ id, text: "Gate choice", status: "quiet", due: undefined }]);
    expect((await loops(gateway)).closed).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 120_000);

it("tags a room loop for the person of the run, and keeps a shared room run to the loops of its room", async () => {
  // All room calls share one session: a small context compacts a loaded tool away.
  const gateway = await start({ multiUser: true, fauxLimits: { contextWindow: 32_000 } });
  try {
    await loops(gateway, "bob");
    await loops(gateway, "alice");
    const orchard = await createRoom(gateway, "alice");
    const shed = await createRoom(gateway, "alice");
    const save = (title: string) => ({ action: "save", title, note: title + " note." });
    await tool(gateway, "topics_update", save("Private loop"), "alice");
    await inRoom(gateway, orchard.path, "topics_update", save("Orchard loop"), "alice");
    await inRoom(gateway, shed.path, "topics_update", save("Shed loop"), "alice");
    const [mine, here, there] = (await loopRows(gateway, "alice")).sort((a, b) => "POS".indexOf(a.text[0]!) - "POS".indexOf(b.text[0]!))
      .map(({ id }) => id);

    // From a private chat: the list reads a name in a room memory, so "user" becomes the name of the person.
    expect(await tag(gateway, { id: there!, waitsOn: "user", question: "Which shed?", due: "2027-01-08" }, "alice")).toContain("tagged");
    expect((await loopRows(gateway, "alice")).find(({ id }) => id === there))
      .toMatchObject({ status: "waiting", text: "Which shed?", due: "2027-01-08" });

    await call(gateway, "alice", orchard.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    const list = JSON.parse(await inRoom(gateway, orchard.path, "open_loops_list", {}, "alice")) as
      { items: { id?: string; type: string; text: string }[] };
    expect(list.items.filter(({ type }) => type === "loop").map(({ id, text }) => [id, text])).toEqual([[here, "Orchard loop"]]);
    for (const id of [mine!, there!]) {
      expect(await inRoom(gateway, orchard.path, "open_loops_withdraw", { id, reason: "Settled." }, "alice")).toContain("No item has this id.");
      expect(await inRoom(gateway, orchard.path, "open_loops_tag", { id, waitsOn: null }, "alice")).toContain("No item has this id.");
    }
    expect((await loops(gateway, "alice")).closed).toEqual([]);
    expect((await loopRows(gateway, "alice")).find(({ id }) => id === there)).toMatchObject({ status: "waiting" });

    expect(await inRoom(gateway, orchard.path, "open_loops_tag", { id: here!, waitsOn: "user", question: "Which tree?" }, "alice"))
      .toContain("tagged");
    expect((await loopRows(gateway, "alice")).find(({ id }) => id === here)).toMatchObject({ status: "waiting", text: "Which tree?" });
    // The loop waits for the person of the run, not for each reader.
    expect((await loopRows(gateway, "bob")).find(({ id }) => id === here)).toMatchObject({ status: "quiet", text: "Orchard loop" });
    expect(await inRoom(gateway, orchard.path, "open_loops_withdraw", { id: here!, reason: "The pear tree." }, "alice")).toContain("withdrawn");
    for (const user of ["alice", "bob"] as const) {
      expect((await loops(gateway, user)).closed.map(({ id, closed }) => [id, closed.by, closed.reason]))
        .toEqual([[here, "agent", "The pear tree."]]);
    }
  } finally {
    await gateway.close();
  }
}, 180_000);

it("shows a long close reason in the list cut after a whole word", async () => {
  const gateway = await start();
  try {
    await loops(gateway);
    await update(gateway, { action: "save", title: "Gate choice", note: "Two gates." });
    const [topic] = (await call(gateway, "local", "/api/agents/pilot/memory")).topics as { id: string }[];
    // 80 words of 5 characters: longer than the 240 of the list, shorter than the 600 of a note.
    await update(gateway, { id: topic!.id, action: "resolve", note: "gate ".repeat(80).trim() });
    expect((await loops(gateway)).closed[0]!.closed.reason).toBe("gate ".repeat(48).trim() + "…");
  } finally {
    await gateway.close();
  }
}, 90_000);
