import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createSession, defineExtension, defineTool } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import fs from "node:fs/promises";
import path from "node:path";
import type { ChannelInput, ExtensionContext } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { durableStorePath } from "../durable/store-path.js";
import { bindExtensionContext } from "../extensions/context.js";
import { MemoryDoc } from "../durable/memory.js";
import { MainMap } from "../durable/state.js";
import { fixtureThreadOwner, startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];
type Loop = { id: string; status: string; text: string; at: number; href: string; place: { kind: string; thread?: { id: string } } };

const json = (method: string, body: object) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function call(gateway: Gateway, user: User, pathname: string, method = "GET", body?: object) {
  const response = await gateway.request(user, pathname, body ? json(method, body) : { method });
  expect(response.ok, method + " " + pathname + " " + response.status).toBe(true);
  return response.json();
}

const loops = async (gateway: Gateway, user: User = "local") => (await call(gateway, user, "/api/me/open-loops")).items as Loop[];
const exchange = (gateway: Gateway, id: string, user: User = "local") =>
  gateway.request(user, "/api/me/open-loops/exchange?id=" + encodeURIComponent(id));
const summary = (items: Loop[]) => items.map(({ status, place, text, href }) => [status, place.kind, text, href]);

async function thread(gateway: Gateway, title: string, user: User = "local") {
  return (await call(gateway, user, "/api/agents/pilot/threads", "POST", { title })).id as string;
}

async function ask(gateway: Gateway, message: string, reply: string, threadId?: string, user: User = "local") {
  gateway.script(reply);
  const response = await gateway.send(user, message, { clientSendId: message.replace(/\W/g, "-"), ...(threadId && { sessionId: "thread:" + threadId }) });
  expect(response.status).toBe(202);
}

const markSeen = (gateway: Gateway, item: Loop, user: User = "local") => call(gateway, user, "/api/me/agent-read", "PUT",
  { agentId: "pilot", seenAt: item.at, thread: item.place.thread?.id ?? null });

it("lists Main and private thread replies, and a read clears only that conversation, also after a restart", async () => {
  const gateway = await startDurableTestGateway();
  try {
    expect(await loops(gateway)).toEqual([]);
    const nursery = await thread(gateway, "Nursery");
    const orchard = await thread(gateway, "Orchard");
    await thread(gateway, "Empty shed");
    await ask(gateway, "Count the beds.", "**Three** beds.", nursery);
    await ask(gateway, "Check the pears.", "The pears are ripe.", orchard);
    await ask(gateway, "Water the herbs.", "Herbs watered.");

    const items = await loops(gateway);
    expect(summary(items)).toEqual([
      ["new", "main", "Herbs watered.", "/chat/pilot"],
      ["new", "thread", "The pears are ripe.", "/chat/pilot?thread=" + orchard],
      ["new", "thread", "Three beds.", "/chat/pilot?thread=" + nursery],
    ]);
    expect(items[0]).toMatchObject({ type: "reply", agent: { id: "pilot" } });
    expect(await (await exchange(gateway, items[2]!.id)).json()).toEqual({
      request: { author: "Local user", self: true, text: "Count the beds.", at: expect.any(Number) },
      reply: { text: "**Three** beds.", at: items[2]!.at, message: expect.any(String) },
      mark: items[2]!.at,
    });

    // The older thread first, while a newer thread stays unread.
    await markSeen(gateway, items[2]!);
    expect((await loops(gateway)).map(({ status, text }) => [status, text])).toEqual([
      ["new", "Herbs watered."], ["new", "The pears are ripe."], ["quiet", "Nursery"],
    ]);
    // A mark without a thread moves the sidebar only.
    await call(gateway, "local", "/api/me/agent-read", "PUT", { agentId: "pilot", seenAt: items[0]!.at });
    expect((await loops(gateway)).filter(({ status }) => status === "new")).toHaveLength(2);
    await markSeen(gateway, items[0]!);
    expect((await loops(gateway)).filter(({ status }) => status === "new").map(({ text }) => text)).toEqual(["The pears are ripe."]);
    await markSeen(gateway, items[1]!);

    await gateway.restart();
    const read = await loops(gateway);
    expect(summary(read)).toEqual([
      ["quiet", "thread", "Nursery", "/chat/pilot?thread=" + nursery],
      ["quiet", "thread", "Orchard", "/chat/pilot?thread=" + orchard],
    ]);
    expect((await (await exchange(gateway, items[2]!.id)).json()).reply.text).toBe("**Three** beds.");
    await call(gateway, "local", `/api/agents/pilot/threads/${orchard}/close`, "POST", { generation: 1 });
    expect((await loops(gateway)).map(({ text }) => text)).toEqual(["Nursery"]);
    expect((await exchange(gateway, "nothing")).status).toBe(404);
  } finally {
    await gateway.close();
  }
}, 40_000);

/** A tool that holds its run until the test releases it. */
function barrier() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const fixture = { extension: defineExtension({
    name: "open-loops-barrier",
    tools: [defineTool({
      name: "hold_orchard", description: "Wait for the orchard check.", parameters: { type: "object" },
      async execute(_args, _api, context) {
        await Promise.race([held, new Promise<void>((resolve) => {
          context.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
        })]);
        return { output: [{ type: "text", text: "Checked." }] };
      },
    })],
  }) };
  return { fixture, release };
}

async function createRoom(gateway: Gateway, user: User = "local", name = "Orchard") {
  const { id } = await call(gateway, user, "/api/chat-projects", "POST", { name }) as { id: string };
  await call(gateway, user, `/api/rooms/${id}/agents`, "POST", { agentId: "pilot" });
  return { id, path: "/api/rooms/" + id };
}

const say = (gateway: Gateway, path: string, message: string, user: User = "local") =>
  call(gateway, user, path + "/messages", "POST", { clientSendId: message.replace(/\W/g, "-"), message });

const lastText = async (gateway: Gateway, path: string, text: string, user: User = "local") => vi.waitFor(async () => {
  const feed = await call(gateway, user, path + "/feed");
  expect(feed.items.at(-1)).toMatchObject({ text });
  expect(feed.roomRuns).toEqual([]);
});

it("shows a running private conversation as working with its request", async () => {
  const tool = barrier();
  const gateway = await startDurableTestGateway({ fixture: tool.fixture });
  try {
    // The first list read sets the baseline.
    expect(await loops(gateway)).toEqual([]);
    await ask(gateway, "Count the jars.", "Nine jars.");
    const [jars] = await vi.waitFor(async () => {
      const items = await loops(gateway);
      expect(items).toMatchObject([{ status: "new", text: "Nine jars." }]);
      return items;
    });
    gateway.script({ tool: "hold_orchard" }, "The kiln is cold.");
    expect((await gateway.postMessage("local", "Check the kiln.", { clientSendId: "kiln" })).status).toBe(202);
    const [run] = await vi.waitFor(async () => {
      const items = await loops(gateway);
      expect(items).toMatchObject([{ type: "run", status: "working", text: "Check the kiln.", href: "/chat/pilot" }]);
      return items;
    });
    expect(run!.at).toBeGreaterThan(0);
    // A run has no exchange, also while its conversation holds an older reply.
    expect((await exchange(gateway, run!.id)).status).toBe(404);
    // The reply before the live run is still unread, so it is the exchange.
    expect(await (await exchange(gateway, jars!.id)).json()).toMatchObject({
      request: { text: "Count the jars." }, reply: { text: "Nine jars." },
    });
    tool.release();
    const [kiln] = await vi.waitFor(async () => {
      const items = await loops(gateway);
      expect(items).toMatchObject([{ status: "new", text: "The kiln is cold." }]);
      return items;
    });
    // The reply used a tool: the chat finds it by its start time, and marks its finish time.
    const activity = (await call(gateway, "local", "/api/me/agent-activity")).agents.pilot;
    expect(activity.replies.main).toBe(kiln!.at);
    expect(activity.replyStarts.main).toBeLessThanOrEqual(kiln!.at);
  } finally {
    tool.release();
    await gateway.close();
  }
}, 40_000);

it("lists room and room thread replies, runs and quiet threads, and reads each one by itself", async () => {
  const tool = barrier();
  const gateway = await startDurableTestGateway({ fixture: tool.fixture });
  try {
    const room = await createRoom(gateway);
    await call(gateway, "local", "/api/rooms");
    const openThread = async () => (await call(gateway, "local", room.path + "/threads", "POST", {})).id as string;
    const lanterns = await openThread();
    const herbs = await openThread();
    const people = await openThread();
    await openThread();
    await say(gateway, room.path + "/threads/" + people, "Lunch on Friday.");
    gateway.script("**Eight** pears.");
    await say(gateway, room.path, "@pilot Count the pears.");
    await lastText(gateway, room.path, "**Eight** pears.");
    gateway.script("The lanterns are lit.");
    await say(gateway, room.path + "/threads/" + lanterns, "@pilot Check the lanterns.");
    await lastText(gateway, room.path + "/threads/" + lanterns, "The lanterns are lit.");
    gateway.script("The herbs are dry.");
    await say(gateway, room.path + "/threads/" + herbs, "@pilot Check the herbs.");
    await lastText(gateway, room.path + "/threads/" + herbs, "The herbs are dry.");

    const href = "/rooms/" + room.id;
    const items = await loops(gateway);
    expect(summary(items)).toEqual([
      ["new", "room-thread", "The herbs are dry.", href + "?thread=" + herbs],
      ["new", "room-thread", "The lanterns are lit.", href + "?thread=" + lanterns],
      ["new", "room", "Eight pears.", href],
    ]);
    expect(items[2]).toMatchObject({ agent: { id: "pilot", name: "pilot" }, place: { room: { id: room.id, name: "Orchard" } } });
    await call(gateway, "local", `${room.path}/threads/${herbs}/rename`, "POST", { title: "Drying shed" });
    expect((await loops(gateway))[0]).toMatchObject({ place: { thread: { id: herbs, title: "Drying shed" } } });
    await call(gateway, "local", room.path, "PATCH", { name: "Apple orchard" });
    expect((await loops(gateway))[2]).toMatchObject({ place: { room: { id: room.id, name: "Apple orchard" } } });
    expect(await (await exchange(gateway, items[1]!.id)).json()).toMatchObject({
      request: { author: "Local user", self: true, text: "@pilot Check the lanterns." },
      reply: { text: "The lanterns are lit." }, mark: 2,
    });

    await call(gateway, "local", `${room.path}/threads/${lanterns}/read`, "PUT", { seq: 99 });
    expect((await loops(gateway)).map(({ status, text }) => [status, text])).toEqual([
      ["new", "The herbs are dry."], ["new", "Eight pears."], ["quiet", "@pilot Check the lanterns."],
    ]);
    await call(gateway, "local", room.path + "/read", "PUT", { seq: 2 });
    await call(gateway, "local", `${room.path}/threads/${herbs}/read`, "PUT", { seq: 2 });
    await gateway.restart();
    const quiet = await loops(gateway);
    expect(quiet.map(({ status, place }) => [status, place.thread?.id])).toEqual([["quiet", lanterns], ["quiet", herbs]]);

    gateway.script({ tool: "hold_orchard" }, "The gate is shut.");
    await say(gateway, room.path, "@pilot Check the gate.");
    await vi.waitFor(async () => expect((await loops(gateway))[0]).toMatchObject({
      status: "working", text: "@pilot Check the gate.", place: { kind: "room" }, href,
    }));
    tool.release();
    await vi.waitFor(async () => expect((await loops(gateway)).map(({ status }) => status)).toEqual(["new", "quiet", "quiet"]));
    await call(gateway, "local", room.path + "/archive", "PUT", {});
    expect(await loops(gateway)).toEqual([]);
  } finally {
    tool.release();
    await gateway.close();
  }
}, 60_000);

it("does not count replies from before the first list as new", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const nursery = await thread(gateway, "Nursery");
    await ask(gateway, "Count the beds.", "Three beds.", nursery);
    await ask(gateway, "Water the herbs.", "Herbs watered.");
    const room = await createRoom(gateway);
    const { id } = await call(gateway, "local", room.path + "/threads", "POST", {});
    gateway.script("The lanterns are lit.");
    await say(gateway, room.path + "/threads/" + id, "@pilot Check the lanterns.");
    await lastText(gateway, room.path + "/threads/" + id, "The lanterns are lit.");

    expect((await loops(gateway)).map(({ status, place }) => [status, place.kind])).toEqual([
      ["quiet", "thread"], ["quiet", "room-thread"],
    ]);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("never gives a user the private chats of another user or a room that they are not in", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  try {
    const nursery = await thread(gateway, "Nursery", "alice");
    await loops(gateway, "alice");
    await ask(gateway, "Count the beds.", "Three beds.", nursery, "alice");
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", "/api/rooms");
    gateway.script("Eight pears.");
    await say(gateway, room.path, "@pilot Count the pears.", "alice");
    await lastText(gateway, room.path, "Eight pears.", "alice");
    const mine = await loops(gateway, "alice");
    expect(mine.map(({ text }) => text)).toEqual(["Eight pears.", "Three beds."]);

    // "local" holds no cookie, so it is a request without an account.
    expect((await gateway.request("local", "/api/me/open-loops")).status).toBe(401);
    expect(await loops(gateway, "bob")).toEqual([]);
    for (const { id } of mine) expect((await exchange(gateway, id, "bob")).status).toBe(404);

    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob") });
    await call(gateway, "bob", "/api/rooms");
    expect((await exchange(gateway, mine[0]!.id, "bob")).status).toBe(200);
    await call(gateway, "alice", `${room.path}/members/${gateway.accountId("bob")}`, "DELETE");
    expect(await loops(gateway, "bob")).toEqual([]);
    expect((await exchange(gateway, mine[0]!.id, "bob")).status).toBe(404);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("keeps a handled quiet thread away, private and room, until it gets a new message", async () => {
  const gateway = await startDurableTestGateway();
  try {
    expect(await loops(gateway)).toEqual([]);
    const nursery = await thread(gateway, "Nursery");
    await ask(gateway, "Count the beds.", "Three beds.", nursery);
    const room = await createRoom(gateway);
    await call(gateway, "local", "/api/rooms");
    const lanterns = (await call(gateway, "local", room.path + "/threads", "POST", {})).id as string;
    const path = room.path + "/threads/" + lanterns;
    gateway.script("The lanterns are lit.");
    await say(gateway, path, "@pilot Check the lanterns.");
    await lastText(gateway, path, "The lanterns are lit.");
    const handle = (item: Loop) => call(gateway, "local", "/api/me/open-loops/handled", "PUT",
      { id: item.id, at: item.at, handled: true });
    const statuses = async () => (await loops(gateway)).map(({ status, place }) => [status, place.kind]);

    // The handled reply leaves no quiet thread behind.
    const replies = await loops(gateway);
    expect(replies.map(({ status }) => status)).toEqual(["new", "new"]);
    await handle(replies.find(({ place }) => place.kind === "thread")!);
    await call(gateway, "local", path + "/read", "PUT", { seq: 99 });
    expect(await statuses()).toEqual([["quiet", "room-thread"]]);
    await handle((await loops(gateway))[0]!);
    expect(await loops(gateway)).toEqual([]);

    await gateway.restart();
    expect(await loops(gateway)).toEqual([]);

    // A new message brings each thread back.
    await ask(gateway, "Count again.", "Still three.", nursery);
    gateway.script("Still lit.");
    await say(gateway, path, "@pilot Check again.");
    await lastText(gateway, path, "Still lit.");
    for (const item of await loops(gateway)) {
      if (item.place.kind === "thread") await markSeen(gateway, item);
    }
    await call(gateway, "local", path + "/read", "PUT", { seq: 99 });
    expect((await statuses()).sort()).toEqual([["quiet", "room-thread"], ["quiet", "thread"]]);
  } finally {
    await gateway.close();
  }
}, 60_000);

type MemoryLoop = Loop & { type: string; due?: string; agent: { id: string; name: string } };

/** The agent saves a loop with its memory tool, in Main or where `send` puts the message. */
async function save(gateway: Gateway, loop: object, message: string, send?: () => Promise<unknown>) {
  gateway.script({ tool: "topics_update", args: { action: "save", ...loop } }, "Saved " + message);
  if (send) return send();
  expect((await gateway.send("local", message, { clientSendId: message })).status).toBe(202);
}

const memoryLoops = async (gateway: Gateway, user: User = "local") =>
  (await loops(gateway, user) as MemoryLoop[]).filter(({ place }) => place.kind === "memory");
const waits = async (gateway: Gateway, user: User = "local") =>
  (await call(gateway, user, "/api/me/agent-activity")).waiting as boolean;
const setHandled = (gateway: Gateway, id: string, handled = true, user: User = "local") =>
  gateway.request(user, "/api/me/open-loops/handled", json("PUT", { id, at: 0, handled }));

it("lists a memory loop that waits for me with its question, and the other loops as quiet", async () => {
  const gateway = await startDurableTestGateway();
  try {
    expect(await waits(gateway)).toBe(false);
    await save(gateway, { title: "Gate choice", note: "Two gates are built.", waitsOn: "user", question: "Which gate opens?" }, "gate");
    await save(gateway, { title: "Seed order", note: "Order is on hold.", waitsOn: "user", question: "Order seeds?", due: "2027-01-08" }, "seeds");
    await save(gateway, { title: "Fence paint", note: "Paint is not here." }, "fence");
    await save(gateway, { title: "Roof check", note: "Robin will look.", waitsOn: "Robin", question: "Is the roof dry?" }, "roof");

    const items = await memoryLoops(gateway);
    expect(items.map(({ type, status, text, due, href }) => [type, status, text, due, href])).toEqual([
      ["loop", "waiting", "Order seeds?", "2027-01-08", "/chat/pilot"],
      ["loop", "waiting", "Which gate opens?", undefined, "/chat/pilot"],
      ["loop", "quiet", "Fence paint", undefined, "/chat/pilot"],
      ["loop", "quiet", "Roof check", undefined, "/chat/pilot"],
    ]);
    expect(items[0]).toMatchObject({ agent: { id: "pilot" }, place: { kind: "memory", opens: "chat" }, at: expect.any(Number) });
    expect(items[0]!.place).toEqual({ kind: "memory", opens: "chat" });
    expect(await waits(gateway)).toBe(true);
    const read = await (await exchange(gateway, items[0]!.id)).json();
    expect(read).toEqual({ reply: { text: "Order is on hold.", at: items[0]!.at } });
  } finally {
    await gateway.close();
  }
}, 60_000);

type Store = ReturnType<typeof createSession>;

/** Reads or writes the agent's store while the gateway is stopped. */
async function offline(gateway: Gateway, use: (store: Store) => Promise<void>) {
  await gateway.restart(undefined, async () => {
    const store = createSession(await openNodeSqliteStorage(durableStorePath(path.join(gateway.home, "agents", "pilot"))));
    try {
      await use(store);
    } finally {
      await store.close(BACKGROUND_CONTEXT);
    }
  });
}

const openTopic = (id: string, title: string, more: object = {}) =>
  ({ id, kind: "open" as const, title, note: title + " note.", refs: [], ...more });

async function storedTopics(gateway: Gateway, key = "user:local") {
  let topics: object[] = [];
  await offline(gateway, async (store) => {
    await store.commit(async (tx) => {
      topics = JSON.parse(JSON.stringify((await tx.doc(MemoryDoc, key, null)).topics));
    }, BACKGROUND_CONTEXT);
  });
  return topics;
}

const memoryTopics = async (gateway: Gateway) =>
  (await call(gateway, "local", "/api/agents/pilot/memory")).topics as { id: string; kind: string }[];

const waitingFields = { waitsOn: "user", question: "Which gate opens?", due: "2027-01-08" };

it("closes a memory loop and undoes the close with the same ID, fields and dates, also after a restart", async () => {
  let now = Date.UTC(2026, 11, 29);
  const gateway = await startDurableTestGateway({ now: () => now });
  try {
    await save(gateway, { title: "Gate choice", note: "Two gates are built.", ...waitingFields }, "gate");
    const [item] = await memoryLoops(gateway);
    const before = await storedTopics(gateway);
    const events = await gateway.socket();
    events.send({ type: "subscribeStatus" });
    await events.flush();

    expect((await setHandled(gateway, item!.id)).status).toBe(200);
    await vi.waitFor(() => expect(events.events.map(({ type }) => type)).toContain("agent_activity"));
    expect(await memoryLoops(gateway)).toEqual([]);
    expect(await waits(gateway)).toBe(false);
    expect((await exchange(gateway, item!.id)).status).toBe(404);
    // A second close succeeds and changes nothing.
    expect((await setHandled(gateway, item!.id)).status).toBe(200);
    // The agent no longer gets the loop.
    gateway.script({ tool: "topics_get", args: {} }, "Read.");
    expect((await gateway.send("local", "What is open?", { clientSendId: "read" })).status).toBe(202);
    const results = gateway.requests.at(-1)!.messages.filter(({ role }) => role === "toolResult");
    expect(JSON.stringify(results.at(-1))).not.toContain("Gate choice");

    await gateway.restart();
    expect(await memoryLoops(gateway)).toEqual([]);
    expect((await setHandled(gateway, item!.id, false)).status).toBe(200);
    expect((await setHandled(gateway, item!.id, false)).status).toBe(200);
    expect(await memoryLoops(gateway)).toEqual([item]);
    expect(await storedTopics(gateway)).toEqual(before);

    // The store drops a record only at the next close, so the Undo has its own limit of 7 days.
    expect((await setHandled(gateway, item!.id)).status).toBe(200);
    now += 7 * 24 * 3_600_000 + 1;
    expect((await setHandled(gateway, item!.id, false)).status).toBe(404);
    expect((await setHandled(gateway, item!.id)).status).toBe(404);
    expect(await memoryLoops(gateway)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("undoes a close when the loop became a decision, and when the store is full", async () => {
  const gateway = await startDurableTestGateway();
  try {
    await save(gateway, { title: "Gate choice", note: "Two gates are built.", ...waitingFields }, "gate");
    const [item] = await memoryLoops(gateway);
    gateway.script({ tool: "topics_update", args: { action: "resolve", id: "t_1", note: "North gate." } }, "Resolved.");
    expect((await gateway.send("local", "North gate.", { clientSendId: "north" })).status).toBe(202);
    expect(await memoryLoops(gateway)).toEqual([]);
    expect((await setHandled(gateway, item!.id, false)).status).toBe(200);
    expect((await memoryTopics(gateway)).map(({ id, kind }) => [id, kind])).toEqual([["t_1", "open"]]);
    expect((await memoryLoops(gateway)).map(({ id }) => id)).toEqual([item!.id]);

    expect((await setHandled(gateway, item!.id)).status).toBe(200);
    // The cap is 12 open loops that wait for nobody: the old loop has no person now.
    await offline(gateway, async (store) => {
      await store.commit(async (tx) => {
        const doc = await tx.doc(MemoryDoc, "user:local", null);
        const { id, title, note, createdAt, updatedAt } = doc.closed![0]!;
        doc.closed = [{ id, kind: "open", title, note, refs: [], createdAt, updatedAt, closed: { by: "user:local", at: Date.now() } }];
        doc.topics = Array.from({ length: 12 }, (_, index) => openTopic("t_" + (index + 10), "Bed " + index));
      }, BACKGROUND_CONTEXT);
    });
    expect((await setHandled(gateway, item!.id, false)).status).toBe(200);
    expect(await memoryLoops(gateway)).toHaveLength(13);
    expect((await memoryLoops(gateway)).map(({ id }) => id)).toContain(item!.id);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("lists loops from before the waiting fields, and puts a loop with no date last with no `at`", async () => {
  const gateway = await startDurableTestGateway({ extraConfig: { maintenance: { provider: "anthropic", model: "claude-sonnet-5-5" } } });
  try {
    const { MaintenanceCompletion } = await import("../maintenance/completion.js");
    vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue(null);
    const quietThread = await thread(gateway, "Nursery");
    await ask(gateway, "Count the beds.", "Three beds.", quietThread);
    const [reply] = await loops(gateway);
    await markSeen(gateway, reply!);
    await offline(gateway, async (store) => {
      await store.commit(async (tx) => {
        (await tx.doc(MemoryDoc, "user:local", null)).topics = [
          openTopic("t_1", "Undated loop"),
          openTopic("t_2", "Old loop", { updatedAt: 222 }),
          openTopic("t_3", "Undated question", { waitsOn: "user", question: "Undated?" }),
          openTopic("t_4", "Dated question", { waitsOn: "user", question: "Dated?", updatedAt: 333 }),
          { ...openTopic("t_5", "A decision"), kind: "decision" },
        ];
      }, BACKGROUND_CONTEXT);
    });
    const items = await loops(gateway) as MemoryLoop[];
    expect(items.map(({ status, text, at }) => [status, text, at && (at > 1_000 ? "now" : at)])).toEqual([
      ["waiting", "Dated?", 333], ["waiting", "Undated?", undefined],
      ["quiet", "Old loop", 222], ["quiet", "Nursery", "now"], ["quiet", "Undated loop", undefined],
    ]);
    for (const item of [items[1]!, items[4]!]) {
      expect(item).not.toHaveProperty("at");
      const read = await (await exchange(gateway, item.id)).json();
      expect(read.reply).toEqual({ text: expect.stringContaining("note.") });
      expect(read).not.toHaveProperty("mark");
    }
    expect((await setHandled(gateway, items[4]!.id)).status).toBe(200);
  } finally {
    await gateway.close();
    vi.restoreAllMocks();
  }
}, 60_000);

const savedInRoom = async (gateway: Gateway, path: string, loop: object, message: string, user: User = "local") =>
  save(gateway, loop, message, async () => {
    await say(gateway, path, "@pilot " + message, user);
    await lastText(gateway, path, "Saved " + message, user);
  });

const statuses = async (gateway: Gateway, user: User = "local") =>
  (await memoryLoops(gateway, user)).map(({ text, status }) => [text, status]).sort();

const question = (title: string, waitsOn: string) => ({ title, note: title + " note.", waitsOn, question: title + "?" });

it("waits for me by \"user\", full name or first name on a gateway with one user, also in a room", async () => {
  const gateway = await startDurableTestGateway();
  try {
    await call(gateway, "local", "/api/me/profile", "PATCH", { name: "Robin Orchard" });
    const room = await createRoom(gateway);
    await save(gateway, question("Private full", "Robin Orchard"), "full");
    await save(gateway, question("Private other", "Sam"), "other");
    await savedInRoom(gateway, room.path, question("Room user", "user"), "user");
    await savedInRoom(gateway, room.path, question("Room first", "Robin and Sam"), "first");
    await savedInRoom(gateway, room.path, question("Room other", "Robinson"), "robinson");

    expect(await statuses(gateway)).toEqual([
      ["Private full?", "waiting"], ["Private other", "quiet"],
      ["Room first?", "waiting"], ["Room other", "quiet"], ["Room user?", "waiting"],
    ]);
    const roomItem = (await memoryLoops(gateway)).find(({ text }) => text === "Room user?")!;
    expect(roomItem).toMatchObject({ place: { kind: "memory", opens: "room" }, href: "/rooms/" + room.id });
    expect(roomItem.place).not.toHaveProperty("room");
    expect((await setHandled(gateway, roomItem.id)).status).toBe(200);
    expect(await statuses(gateway)).toHaveLength(4);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("never gives a memory loop to a person who cannot open its conversation", async () => {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    multiUser: true,
    extraYaml: 'webhooks:\n  dispatch:\n    credentialMode: team\n    prompt: "Body=$WEBHOOK_PAYLOAD"',
    startChannels(context) {
      ctx = context;
      context.registerChannelPlaceVerifier?.("slack", () => true);
      context.registerDeliverySink("slack", async () => ({ receipt: "1" }));
    },
  });
  try {
    for (const [user, name] of [["alice", "Alice Orchard"], ["bob", "Bob Meadow"]] as const) {
      await call(gateway, user, "/api/auth/update-user", "POST", { name });
    }
    // Alice owns the room. Bob joins it later.
    const room = await createRoom(gateway, "alice");
    await savedInRoom(gateway, room.path, question("Room user", "user"), "user", "alice");
    await savedInRoom(gateway, room.path, question("Room Alice", "Alice"), "alice", "alice");
    await savedInRoom(gateway, room.path, question("Room Bob", "Bob Meadow"), "bob", "alice");
    gateway.script({ tool: "topics_update", args: { action: "save", ...question("Alice private", "user") } }, "Saved.");
    expect((await gateway.send("alice", "Note it.", { clientSendId: "private" })).status).toBe(202);

    // A team job, a team webhook and a Slack channel without a room.
    gateway.script("Crates counted.", "Gate checked.", "In the shed.");
    expect(await ctx.runJobTick!({
      agentId: "pilot", team: true, jobId: "orchard", jobName: "Orchard inventory", tickTime: 1_790_000_000_000,
      prompt: "Count the pear crates.", signal: new AbortController().signal,
    })).toMatchObject({ status: "done" });
    const hook = await ctx.submitWebhookInput!({ agentId: "pilot", team: true, name: "dispatch", text: "Check the gate.", requestId: "gate" });
    if (hook.status !== "admitted") throw new Error("Webhook was not admitted");
    await hook.settled;
    const actor = { surface: "slack" as const, team: "T-garden", id: "U-iris", name: "Iris" };
    const ingress = { surface: "slack" as const, team: "T-garden", botKey: "garden-bot", channel: "C-garden" };
    const calls = gateway.callCount();
    expect(await ctx.submitChannelInput!({
      kind: "channel", agentId: "pilot", surface: "slack", requestId: "slack:garden:1", actor,
      route: { sink: "slack", destination: { channel: "C-garden" }, ingress },
      message: { id: "100.000001", timestamp: 100_000 }, mentioned: true, text: "Where is the hose?",
    } as ChannelInput)).toMatchObject({ status: "admitted" });
    await vi.waitFor(() => expect(gateway.callCount()).toBeGreaterThan(calls));
    let keys: string[] = [];
    await offline(gateway, async (store) => {
      await store.commit(async (tx) => {
        const map = await tx.doc(MainMap);
        const teams = Object.entries(map.teamParents ?? {});
        const places = Object.values(map.parents ?? {});
        expect([teams.map(([key]) => key).sort(), places.length]).toEqual([["hook:dispatch", "teamjob:orchard"], 1]);
        keys = [...teams.map(([, { id }]) => "shared:" + id), "shared:" + places[0]!.id];
        const titles = [...teams.map(([key]) => key), "Slack place"];
        for (const [index, key] of keys.entries()) {
          const memory = await tx.doc(MemoryDoc, key, null);
          memory.topics = [openTopic("t_1", titles[index]!)];
          // An older close of the same topic: Undo must give back the newest one.
          memory.closed = [{ ...openTopic("t_1", "Old title"), closed: { by: "agent:pilot", at: Date.now() - 1000 } }];
        }
      }, BACKGROUND_CONTEXT);
    });

    // Alice is an admin: her own loops, those of the room and those of the team.
    expect(await statuses(gateway, "alice")).toEqual([
      ["Alice private?", "waiting"], ["Room Alice?", "waiting"], ["Room Bob", "quiet"], ["Room user", "quiet"],
      ["hook:dispatch", "quiet"], ["teamjob:orchard", "quiet"],
    ]);
    const all = await memoryLoops(gateway, "alice");
    const byText = (text: string) => all.find((item) => item.text === text)!;
    expect([byText("teamjob:orchard"), byText("hook:dispatch")].map(({ place, href }) => [place, href])).toEqual([
      [{ kind: "memory", opens: "runs" }, "/agents/pilot/schedules/orchard/runs"],
      [{ kind: "memory", opens: "runs" }, "/agents/pilot/webhooks/dispatch/runs"],
    ]);

    // Every item that Bob must not get, and a changed ID, give 404 and change nothing.
    const refused = async (items: MemoryLoop[]) => {
      for (const { id } of items) {
        expect((await exchange(gateway, id, "bob")).status).toBe(404);
        expect((await setHandled(gateway, id, true, "bob")).status).toBe(404);
        expect((await setHandled(gateway, id, false, "bob")).status).toBe(404);
      }
    };
    expect(await memoryLoops(gateway, "bob")).toEqual([]);
    expect(await waits(gateway, "bob")).toBe(false);
    await refused(all);
    const forged = (...parts: string[]) => ({ id: Buffer.from(JSON.stringify(parts)).toString("base64url") }) as MemoryLoop;
    const slack = forged("m", "pilot", keys[2]!, "t_1");
    await refused([slack]);
    // A changed ID is not the item.
    const changed = { ...byText("teamjob:orchard"), id: byText("teamjob:orchard").id + "!" };
    expect((await exchange(gateway, changed.id, "alice")).status).toBe(404);
    expect((await setHandled(gateway, changed.id, true, "alice")).status).toBe(404);
    // Bob cannot undo a close, and the loop stays closed.
    const team = byText("teamjob:orchard");
    expect((await setHandled(gateway, team.id, true, "alice")).status).toBe(200);
    expect((await setHandled(gateway, team.id, false, "bob")).status).toBe(404);
    expect(await statuses(gateway, "alice")).toHaveLength(5);
    expect((await setHandled(gateway, team.id, false, "alice")).status).toBe(200);
    expect((await memoryLoops(gateway, "alice")).map(({ text }) => text)).toContain("teamjob:orchard");
    expect((await exchange(gateway, slack.id, "alice")).status).toBe(404);
    expect((await setHandled(gateway, slack.id, true, "alice")).status).toBe(404);
    expect((await setHandled(gateway, forged("m", "pilot", "user:" + gateway.accountId("alice"), "t_99").id, true, "alice")).status).toBe(404);
    expect(await statuses(gateway, "alice")).toHaveLength(6);

    // Bob joins the room: the shared loops count for both, and his name makes one wait for him.
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob") });
    expect(await statuses(gateway, "bob")).toEqual([
      ["Room Alice", "quiet"], ["Room Bob?", "waiting"], ["Room user", "quiet"],
    ]);
    const shared = byText("Room user");
    expect((await setHandled(gateway, shared.id, true, "bob")).status).toBe(200);
    expect(await statuses(gateway, "alice")).toHaveLength(5);
    expect((await setHandled(gateway, shared.id, false, "bob")).status).toBe(200);
    expect(await statuses(gateway, "alice")).toHaveLength(6);

    const roomItems = all.filter(({ place }) => (place as { opens?: string }).opens === "room");
    await call(gateway, "alice", room.path + "/members/" + gateway.accountId("bob"), "DELETE" as "PUT");
    expect(await memoryLoops(gateway, "bob")).toEqual([]);
    await refused(roomItems);

    await call(gateway, "alice", room.path + "/archive", "PUT", {});
    expect(await statuses(gateway, "alice")).toHaveLength(3);
    for (const { id } of roomItems) {
      expect((await exchange(gateway, id, "alice")).status).toBe(404);
      expect((await setHandled(gateway, id, true, "alice")).status).toBe(404);
    }
  } finally {
    await gateway.close();
  }
}, 90_000);

it("lists no reply, run or quiet item for a hidden thread of an extension", async () => {
  const tool = barrier();
  let context!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    fixture: tool.fixture, fixtureExtensions: [fixtureThreadOwner],
    startChannels(ctx) { context = bindExtensionContext(ctx, { id: "fixture" }); },
  });
  try {
    // The first list read sets the baseline.
    expect(await loops(gateway)).toEqual([]);
    const shown = await context.createPrivateThread!("pilot", "local", { title: "Nursery" });
    await ask(gateway, "Count the beds.", "Three beds.", shown);
    const hidden = await context.createPrivateThread!("pilot", "local", { title: "Orchard", hiddenFromSidebar: true });
    await ask(gateway, "Check the pears.", "The pears are ripe.", hidden);

    const items = await vi.waitFor(async () => {
      const items = await loops(gateway);
      expect(summary(items)).toEqual([["new", "thread", "Three beds.", "/chat/pilot?thread=" + shown]]);
      return items;
    });
    // Read, both threads are quiet. Only the listed one is an item.
    await markSeen(gateway, items[0]!);
    expect(summary(await loops(gateway))).toEqual([["quiet", "thread", "Nursery", "/chat/pilot?thread=" + shown]]);

    gateway.script({ tool: "hold_orchard" }, "The kiln is cold.");
    expect((await gateway.postMessage("local", "Check the kiln.", { clientSendId: "kiln", sessionId: "thread:" + hidden })).status).toBe(202);
    await vi.waitFor(async () => expect((await call(gateway, "local", "/api/agents/pilot/feed?thread=" + hidden)).live).not.toBeNull());
    expect(summary(await loops(gateway))).toEqual([["quiet", "thread", "Nursery", "/chat/pilot?thread=" + shown]]);
    expect((await call(gateway, "local", "/api/me/agent-activity")).agents.pilot).toMatchObject({ running: false, working: { main: false, threads: [] } });
    tool.release();
    await vi.waitFor(async () => expect((await call(gateway, "local", "/api/agents/pilot/feed?thread=" + hidden)).live).toBeNull());
    await gateway.restart();
    expect(summary(await loops(gateway))).toEqual([["quiet", "thread", "Nursery", "/chat/pilot?thread=" + shown]]);
  } finally {
    tool.release();
    await gateway.close();
  }
}, 40_000);

const markRead = (gateway: Gateway, item: Pick<Loop, "id" | "text">, user: User = "local") =>
  gateway.request(user, "/api/me/open-loops/read", json("PUT", { id: item.id, text: item.text, read: true }));
const readStates = async (gateway: Gateway, user: User = "local") =>
  (await memoryLoops(gateway, user) as (MemoryLoop & { read?: boolean })[]).filter(({ status }) => status === "waiting")
    .map(({ text, read }) => [text, read]).sort();

it("keeps my read mark on a memory loop through a note change and a restart, and for me only", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  try {
    for (const [user, name] of [["alice", "Alice Orchard"], ["bob", "Bob Meadow"]] as const) {
      await call(gateway, user, "/api/auth/update-user", "POST", { name });
    }
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob") });
    await savedInRoom(gateway, room.path, question("Both", "Alice and Bob"), "both", "alice");
    gateway.script({ tool: "topics_update", args: { action: "save", ...question("Alice private", "user") } }, "Saved.");
    expect((await gateway.send("alice", "Note it.", { clientSendId: "private" })).status).toBe(202);
    const items = await vi.waitFor(async () => {
      const items = (await memoryLoops(gateway, "alice")).filter(({ status }) => status === "waiting");
      expect(items).toHaveLength(2);
      return items;
    });
    const [mine, both] = ["Alice private?", "Both?"].map((text) => items.find((item) => item.text === text)!);
    for (const item of [mine!, both!]) expect((await markRead(gateway, item, "alice")).status).toBe(200);
    const unmark = { id: mine!.id, text: mine!.text, read: false };
    expect((await gateway.request("alice", "/api/me/open-loops/read", json("PUT", unmark))).status).toBe(200);
    expect(await readStates(gateway, "alice")).toEqual([["Alice private?", false], ["Both?", true]]);
    expect(await waits(gateway, "alice")).toBe(true);
    expect((await markRead(gateway, mine!, "alice")).status).toBe(200);
    expect(await waits(gateway, "alice")).toBe(false);
    expect(await readStates(gateway, "bob")).toEqual([["Both?", false]]);
    expect(await waits(gateway, "bob")).toBe(true);
    expect((await markRead(gateway, mine!, "bob")).status).toBe(404);
    expect((await markRead(gateway, mine!, "local")).status).toBe(401);

    // The keeper or an agent writes a new note: only the date of the loop changes.
    let stored: { at: number } | undefined;
    await offline(gateway, async (store) => {
      await store.commit(async (tx) => {
        const memory = await tx.doc(MemoryDoc, "user:" + gateway.accountId("alice"), null);
        const topic = memory.topics.find(({ title }) => title === "Alice private")!;
        topic.note = "A newer note.";
        topic.updatedAt = mine!.at + 60_000;
        stored = { at: topic.updatedAt };
      }, BACKGROUND_CONTEXT);
    });
    const after = (await memoryLoops(gateway, "alice")).find(({ text }) => text === "Alice private?")!;
    expect(after.at).toBe(stored!.at);
    expect(await readStates(gateway, "alice")).toEqual([["Alice private?", true], ["Both?", true]]);
    expect(await waits(gateway, "alice")).toBe(false);
    expect(await readStates(gateway, "bob")).toEqual([["Both?", false]]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("leaves out a room loop when the agent loses the room while the read marks are read", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const room = await createRoom(gateway);
    await savedInRoom(gateway, room.path, question("Room shed", "user"), "shed");
    await vi.waitFor(async () => expect(await statuses(gateway)).toEqual([["Room shed?", "waiting"]]));
    const readFile = fs.readFile;
    let removed = false;
    vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof readFile>) => {
      if (!removed && String(args[0]).endsWith("agent-loop-marks.json")) {
        removed = true;
        await call(gateway, "local", room.path + "/agents/pilot", "DELETE" as "PUT");
      }
      return readFile(...args);
    }) as typeof readFile);
    expect(await memoryLoops(gateway)).toEqual([]);
    expect(removed).toBe(true);
  } finally {
    vi.restoreAllMocks();
    await gateway.close();
  }
}, 60_000);
