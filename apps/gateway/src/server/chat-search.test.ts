import { expect, it } from "vitest";
import type { ChatSearchResult, FeedWindow } from "@mage/shared";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];

const agent = "/api/agents/pilot";
let sends = 0;

async function post(gateway: Gateway, user: User, pathname: string, body: object = {}) {
  const response = await gateway.request(user, pathname, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
}

async function search(gateway: Gateway, query: string, user: User = "local") {
  const response = await gateway.request(user, "/api/chat-search?q=" + encodeURIComponent(query));
  expect(response.status).toBe(200);
  return await response.json() as ChatSearchResult;
}

async function feed(gateway: Gateway, path: string, user: User = "local") {
  return await (await gateway.request(user, path)).json() as FeedWindow;
}

/** Sends a message to the Main chat or a thread and waits for the reply to settle. */
async function send(gateway: Gateway, message: string, reply: string, threadId?: string, user: User = "local") {
  gateway.script(reply);
  const response = await gateway.send(user, message, { clientSendId: "s" + ++sends, ...(threadId && { sessionId: "thread:" + threadId }) });
  expect(response.status, await response.clone().text()).toBe(202);
  const path = agent + "/feed" + (threadId ? "?thread=" + threadId : "");
  await expect.poll(async () => {
    const window = await feed(gateway, path, user);
    return window.live === null && window.items.at(-1)?.text;
  }, { timeout: 10_000 }).toBe(reply);
}

it("finds Main chat and thread messages, also in closed threads, with one hit for an inherited message", async () => {
  const gateway = await startDurableTestGateway();
  try {
    await send(gateway, "Where is the lantern?", "The LANTERN is in the shed.");
    const main = await feed(gateway, agent + "/feed");
    const fork = await post(gateway, "local", agent + "/threads", { messageId: main.items.at(-1)!.id, title: "Wiring" });
    await send(gateway, "Fix the lantern wiring.", "Done.", fork.id);
    const closed = await post(gateway, "local", agent + "/threads", { title: "Paint" });
    await send(gateway, "Paint it blue.", "The lantern is blue now.", closed.id);
    await post(gateway, "local", agent + "/threads/" + closed.id + "/close", { generation: closed.generation });

    const found = await search(gateway, "lantern");
    expect(found.capped).toBe(false);
    const chat = { kind: "chat", agentId: "pilot", agentName: expect.any(String), id: expect.any(String), timestamp: expect.any(Number) };
    // Newest first.
    expect(found.items).toEqual([
      { ...chat, role: "assistant", snippet: "The lantern is blue now.", threadId: closed.id, threadTitle: "Paint" },
      { ...chat, role: "user", snippet: "Fix the lantern wiring.", threadId: fork.id, threadTitle: "Wiring" },
      { ...chat, role: "assistant", snippet: "The LANTERN is in the shed." },
      { ...chat, role: "user", snippet: "Where is the lantern?" },
    ]);
    expect(found.items[2]!.id).toBe(main.items.at(-1)!.id);
    expect((await search(gateway, "  ")).items).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("finds room and room thread messages, also in closed threads, and leaves read marks and threads as they are", async () => {
  const gateway = await startDurableTestGateway({ enableDurableMode: true });
  try {
    const { id } = await post(gateway, "local", "/api/chat-projects", { name: "Orchard" });
    const room = "/api/rooms/" + id;
    await post(gateway, "local", room + "/messages", { clientSendId: "r1", message: "The lantern order arrived." });
    const thread = await post(gateway, "local", room + "/threads", {});
    await post(gateway, "local", room + "/threads/" + thread.id + "/messages", { clientSendId: "t1", message: "Hang each lantern high." });
    await post(gateway, "local", room + "/threads/" + thread.id + "/close", { generation: 1 });

    const hit = { kind: "room", roomId: id, roomName: "Orchard", role: "user", sender: "Local user", timestamp: expect.any(Number) };
    const found = await search(gateway, "lantern");
    // The thread title comes from its first message. The digest row of the closed thread is a room message too.
    expect(found.items).toEqual([
      { ...hit, id: "r_2", sender: "Thread digest", snippet: '[thread "Hang each lantern high." closed] no conclusion' },
      { ...hit, id: "t_1", snippet: "Hang each lantern high.", threadId: thread.id, threadTitle: "Hang each lantern high." },
      { ...hit, id: "r_1", snippet: "The lantern order arrived." },
    ]);
    expect((await (await gateway.request("local", room + "/threads")).json()).items).toMatchObject([{ id: thread.id, closed: true }]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("finds a closed thread of an agent by its own name, and it stays closed", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const close = (thread: { id: string; generation: number }) =>
      post(gateway, "local", agent + "/threads/" + thread.id + "/close", { generation: thread.generation });
    const thread = (title: string) => post(gateway, "local", agent + "/threads", { title });
    const older = await thread("Lantern paint");
    await send(gateway, "Paint it.", "Painted.", older.id);
    await close(older);
    const newer = await thread("Lantern wiring");
    await send(gateway, "Fix it.", "Fixed.", newer.id);
    await close(newer);
    const open = await thread("Lantern shelf");
    await send(gateway, "Build it.", "Built.", open.id);
    await close(await thread("Lantern without a message"));

    const closed = { kind: "chat", agentId: "pilot", agentName: expect.any(String), lastMessageAt: expect.any(Number) };
    expect((await search(gateway, "lant")).closedChats).toEqual([
      { ...closed, threadId: newer.id, title: "Lantern wiring" },
      { ...closed, threadId: older.id, title: "Lantern paint" },
    ]);
    // The name of the agent does not bring its closed threads, and a word of a message is not a name.
    expect((await search(gateway, "pilot")).closedChats).toEqual([]);
    expect((await search(gateway, "painted")).closedChats).toEqual([]);
    expect(await search(gateway, "  ")).toEqual({ items: [], capped: false, closedChats: [] });
    const threads = await (await gateway.request("local", agent + "/threads")).json() as { id: string; closed: boolean }[];
    expect(threads.find(({ id }) => id === newer.id)!.closed).toBe(true);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("finds a closed thread of a room by its own name, with its newest message", async () => {
  const gateway = await startDurableTestGateway({ enableDurableMode: true });
  try {
    const { id } = await post(gateway, "local", "/api/chat-projects", { name: "Orchard" });
    const room = "/api/rooms/" + id;
    const thread = await post(gateway, "local", room + "/threads", {});
    const say = (message: string, clientSendId: string) =>
      post(gateway, "local", room + "/threads/" + thread.id + "/messages", { clientSendId, message });
    await say("Hang each lantern high.", "t1");
    await say("Use brass hooks.", "t2");
    const empty = await post(gateway, "local", room + "/threads", {});
    await post(gateway, "local", room + "/threads/" + empty.id + "/close", { generation: 1 });
    expect((await search(gateway, "lantern")).closedChats).toEqual([]);
    await post(gateway, "local", room + "/threads/" + thread.id + "/close", { generation: 1 });

    expect((await search(gateway, "lantern")).closedChats).toEqual([{
      kind: "room", roomId: id, roomName: "Orchard", threadId: thread.id, title: "Hang each lantern high.",
      messageId: "t_2", lastMessageAt: expect.any(Number),
    }]);
    // The name of the room does not bring its closed threads, and a thread with no message gives no entry.
    expect((await search(gateway, "orchard")).closedChats).toEqual([]);
    expect((await search(gateway, "new thread")).closedChats).toEqual([]);
    expect((await (await gateway.request("local", room + "/threads")).json()).items)
      .toMatchObject([{ closed: true }, { closed: true }]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("answers the 50 newest hits and says that more exist", async () => {
  const gateway = await startDurableTestGateway({ enableDurableMode: true });
  try {
    const { id } = await post(gateway, "local", "/api/chat-projects", { name: "Orchard" });
    for (let index = 1; index <= 51; index++) {
      await post(gateway, "local", "/api/rooms/" + id + "/messages", { clientSendId: "r" + index, message: "Pear number " + index });
      if (index === 50) expect((await search(gateway, "pear")).capped).toBe(false);
    }
    const found = await search(gateway, "pear");
    expect(found.capped).toBe(true);
    expect(found.items).toHaveLength(50);
    expect([found.items[0]!.snippet, found.items.at(-1)!.snippet]).toEqual(["Pear number 51", "Pear number 2"]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("never gives a user the private chats of another user or a room that they cannot open", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, enableDurableMode: true });
  try {
    await send(gateway, "Alice keeps a secret lantern.", "Noted.", undefined, "alice");
    const thread = await post(gateway, "alice", agent + "/threads", {});
    await send(gateway, "The lantern is in the thread.", "Noted too.", thread.id, "alice");
    const { id } = await post(gateway, "alice", "/api/chat-projects", { name: "Orchard" });
    await post(gateway, "alice", "/api/rooms/" + id + "/messages", { clientSendId: "r1", message: "Room lantern." });

    expect((await search(gateway, "lantern", "alice")).items.map(({ snippet }) => snippet))
      .toEqual(["Room lantern.", "The lantern is in the thread.", "Alice keeps a secret lantern."]);
    expect((await search(gateway, "lantern", "bob")).items).toEqual([]);

    const closed = await post(gateway, "alice", agent + "/threads", { title: "Quiet orchard" });
    await send(gateway, "Prune.", "Pruned.", closed.id, "alice");
    await post(gateway, "alice", agent + "/threads/" + closed.id + "/close", { generation: closed.generation });
    const aside = await post(gateway, "alice", "/api/rooms/" + id + "/threads", {});
    await post(gateway, "alice", "/api/rooms/" + id + "/threads/" + aside.id + "/messages", { clientSendId: "q1", message: "Quiet aside." });
    await post(gateway, "alice", "/api/rooms/" + id + "/threads/" + aside.id + "/close", { generation: 1 });
    const closedNames = async (user: User) => (await search(gateway, "quiet", user)).closedChats!.map(({ title }) => title).sort();
    expect(await closedNames("alice")).toEqual(["Quiet aside.", "Quiet orchard"]);
    expect(await closedNames("bob")).toEqual([]);

    await post(gateway, "alice", "/api/rooms/" + id + "/members", { userId: gateway.accountId("bob"), mode: "read" });
    const bobUnread = async () => (await (await gateway.request("bob", "/api/rooms")).json()).items[0].unread;
    // The first list sets the read position. A later message of Alice lights the unread mark.
    expect(await bobUnread()).toBe(false);
    await post(gateway, "alice", "/api/rooms/" + id + "/messages", { clientSendId: "r2", message: "Second lantern." });
    expect((await search(gateway, "lantern", "bob")).items.map(({ snippet }) => snippet)).toEqual(["Second lantern.", "Room lantern."]);
    expect(await bobUnread()).toBe(true);
    // With Natural conversations off, a user gets no hits at all.
    await gateway.request("bob", "/api/me/durable-mode", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }),
    });
    expect((await search(gateway, "lantern", "bob")).items).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 30_000);

const drawn = 'The plan is ready.\n\n```openui-lang\nroot = Stack([steps])\nsteps = Timeline([{title: "Prune the quince", state: "done"}])\n```';
const readable = "The plan is ready.\n\n1. **Prune the quince** (done)";

it("finds the words of a drawn block in Main, a thread and a room, and no source", async () => {
  const gateway = await startDurableTestGateway({ enableDurableMode: true });
  try {
    await send(gateway, "Plan the orchard.", drawn);
    const thread = await post(gateway, "local", agent + "/threads", { title: "Quince" });
    await send(gateway, "Plan again.", drawn, thread.id);
    const { id } = await post(gateway, "local", "/api/chat-projects", { name: "Orchard" });
    const room = "/api/rooms/" + id;
    await post(gateway, "local", room + "/agents", { agentId: "pilot" });
    gateway.script(drawn);
    await post(gateway, "local", room + "/messages", { clientSendId: "ask", message: "@pilot Plan the orchard." });
    await expect.poll(async () => (await feed(gateway, room + "/feed")).items.at(-1)?.text, { timeout: 10_000 }).toBe(drawn);

    const found = (await search(gateway, "quince")).items.filter(({ role }) => role === "assistant");
    expect(found.map((hit) => [hit.kind, hit.kind === "chat" ? hit.threadId : undefined, hit.snippet]))
      .toEqual([["room", undefined, readable], ["chat", thread.id, readable], ["chat", undefined, readable]]);
    expect((await search(gateway, "Stack(")).items).toEqual([]);
    expect((await search(gateway, "openui-lang")).items).toEqual([]);
    // A fence of a person is shown as code, so its source is what search finds.
    await send(gateway, drawn.replace("quince", "medlar"), "Noted.");
    expect((await search(gateway, "Stack(")).items.map(({ role }) => role)).toEqual(["user"]);
  } finally {
    await gateway.close();
  }
}, 30_000);
