import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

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
      reply: { text: "**Three** beds.", at: items[2]!.at },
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
