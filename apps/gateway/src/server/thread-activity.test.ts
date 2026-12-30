import fs from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];

const send = (method: string, body: object) =>
  ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function call(gateway: Gateway, user: User, pathname: string, method = "GET", body?: object) {
  const response = await gateway.request(user, pathname, method === "GET" ? undefined : send(method, body ?? {}));
  expect(response.ok, pathname + " " + response.status).toBe(true);
  return response.status === 204 ? undefined : response.json();
}

const activity = (gateway: Gateway, user: User = "local") => call(gateway, user, "/api/me/agent-activity");
const listed = async (gateway: Gateway, user: User = "local") => (await activity(gateway, user)).threads;

async function privateThread(gateway: Gateway, user: User, title?: string) {
  return (await call(gateway, user, "/api/agents/pilot/threads", "POST", title ? { title } : {})).id as string;
}

async function room(gateway: Gateway, user: User, name = "Orchard") {
  const { id } = await call(gateway, user, "/api/chat-projects", "POST", { name });
  await call(gateway, user, "/api/rooms/" + id + "/agents", "POST", { agentId: "pilot" });
  return { id: id as string, path: "/api/rooms/" + id };
}

const roomThread = async (gateway: Gateway, user: User, path: string) =>
  (await call(gateway, user, path + "/threads", "POST", {})).id as string;

it("lists each open private and room thread, also an empty, a quiet and a people-only one, and no closed one", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const empty = await privateThread(gateway, "local");
    const named = await privateThread(gateway, "local", "Nursery");
    const closed = await privateThread(gateway, "local", "Shed");
    await call(gateway, "local", "/api/agents/pilot/threads/" + closed + "/close", "POST", { generation: 1 });
    const summarized = await privateThread(gateway, "local");
    gateway.script("Three beds.");
    expect((await gateway.send("local", "Count the beds.", { sessionId: "thread:" + summarized, clientSendId: "beds" })).status).toBe(202);
    const orchard = await room(gateway, "local");
    const people = await roomThread(gateway, "local", orchard.path);
    await call(gateway, "local", orchard.path + "/threads/" + people + "/messages", "POST", { clientSendId: "p1", message: "Pears are ripe." });
    const bare = await roomThread(gateway, "local", orchard.path);
    const done = await roomThread(gateway, "local", orchard.path);
    await call(gateway, "local", orchard.path + "/threads/" + done + "/close", "POST", { generation: 1 });
    const archived = await room(gateway, "local", "Barn");
    await roomThread(gateway, "local", archived.path);
    await call(gateway, "local", archived.path + "/archive", "PUT", {});

    const item = (id: string, title: string, place: object) =>
      ({ id, ...place, title, lastActivityAt: expect.any(Number), unread: expect.any(Boolean), working: false });
    const threads = await listed(gateway);
    expect(threads).toHaveLength(5);
    expect(threads).toEqual(expect.arrayContaining([
      item(empty, "New thread", { agentId: "pilot" }),
      item(named, "Nursery", { agentId: "pilot" }),
      item(summarized, "Count the beds.", { agentId: "pilot", excerpt: "Three beds." }),
      item(people, "Pears are ripe.", { roomId: orchard.id, excerpt: "Pears are ripe.", ownExcerpt: true }),
      item(bare, "New thread", { roomId: orchard.id }),
    ]));
  } finally {
    await gateway.close();
  }
}, 20_000);

const readMark = (gateway: Gateway, user: User, thread: string | null, seenAt = Date.now()) =>
  call(gateway, user, "/api/me/agent-read", "PUT", { agentId: "pilot", thread, seenAt });
const unreadOf = async (gateway: Gateway, user: User = "local") =>
  Object.fromEntries((await listed(gateway, user)).map((thread: { id: string; unread: boolean }) => [thread.id, thread.unread]));
const mainUnread = async (gateway: Gateway, user: User = "local") => (await activity(gateway, user)).agents.pilot.mainUnread;

async function reply(gateway: Gateway, user: User, thread: string | null, message: string) {
  gateway.script("Done: " + message);
  const response = await gateway.send(user, message, {
    clientSendId: message.replace(/\W/g, "-"), ...(thread && { sessionId: "thread:" + thread }),
  });
  expect(response.status).toBe(202);
}

it("marks a reply unread until its read mark, for one conversation at a time, also at the first mark", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const nursery = await privateThread(gateway, "local", "Nursery");
    const kiln = await privateThread(gateway, "local", "Kiln");
    expect(await mainUnread(gateway)).toBe(false);
    await reply(gateway, "local", nursery, "Count the beds.");
    await reply(gateway, "local", kiln, "Check the heat.");
    await reply(gateway, "local", null, "Check the pears.");
    expect(await unreadOf(gateway)).toEqual({ [nursery]: true, [kiln]: true });
    expect(await mainUnread(gateway)).toBe(true);
    await readMark(gateway, "local", nursery);
    expect(await unreadOf(gateway)).toEqual({ [nursery]: false, [kiln]: true });
    expect(await mainUnread(gateway)).toBe(true);
    await readMark(gateway, "local", null);
    expect(await unreadOf(gateway)).toEqual({ [nursery]: false, [kiln]: true });
    expect(await mainUnread(gateway)).toBe(false);
  } finally {
    await gateway.close();
  }
}, 20_000);

async function say(gateway: Gateway, user: User, path: string, message: string) {
  await call(gateway, user, path + "/messages", "POST", { clientSendId: message.replace(/\W/g, "-"), message });
}

/** A multi-user gateway with a room of alice that bob can write in. */
async function sharedRoom(gateway: Gateway) {
  const orchard = await room(gateway, "alice");
  await call(gateway, "alice", orchard.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
  // The first room list of each person sets their room state, as the sidebar does.
  await call(gateway, "alice", "/api/rooms");
  await call(gateway, "bob", "/api/rooms");
  return orchard;
}

const lastSeq = async (gateway: Gateway, user: User, path: string) =>
  Number((await call(gateway, user, path + "/feed")).items.at(-1).id.split("_")[1]);

it("marks a room thread unread for a message of another person or an agent, until its read mark", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  try {
    const orchard = await sharedRoom(gateway);
    const id = await roomThread(gateway, "alice", orchard.path);
    const thread = orchard.path + "/threads/" + id;
    const read = async () => call(gateway, "alice", thread + "/read", "PUT", { seq: await lastSeq(gateway, "alice", thread) });
    await activity(gateway, "alice");
    await say(gateway, "alice", thread, "Pears are ripe.");
    expect(await unreadOf(gateway, "alice")).toEqual({ [id]: false });
    await say(gateway, "bob", thread, "Pick them.");
    expect(await unreadOf(gateway, "alice")).toEqual({ [id]: true });
    await read();
    expect(await unreadOf(gateway, "alice")).toEqual({ [id]: false });
    gateway.script("The baskets are ready.");
    await say(gateway, "alice", thread, "@pilot Get the baskets.");
    await expect.poll(async () => unreadOf(gateway, "alice")).toEqual({ [id]: true });
    await read();
    expect(await unreadOf(gateway, "alice")).toEqual({ [id]: false });
  } finally {
    await gateway.close();
  }
}, 30_000);

it("shows a thread with a live run as working and not unread", async () => {
  let answer!: (text: string) => void;
  const held = new Promise<string>((resolve) => { answer = resolve; });
  const gateway = await startDurableTestGateway({ multiUser: true });
  try {
    const orchard = await sharedRoom(gateway);
    const roomId = await roomThread(gateway, "alice", orchard.path);
    const nursery = await privateThread(gateway, "alice", "Nursery");
    await activity(gateway, "alice");
    const states = async () => Object.fromEntries((await listed(gateway, "alice"))
      .map(({ id, working, unread }: { id: string; working: boolean; unread: boolean }) => [id, { working, unread }]));
    await reply(gateway, "alice", nursery, "Count the beds.");
    await say(gateway, "bob", orchard.path + "/threads/" + roomId, "Pick them.");
    expect(await states()).toEqual({ [nursery]: { working: false, unread: true }, [roomId]: { working: false, unread: true } });
    gateway.script(() => held);
    const sent = gateway.send("alice", "Count again.", { sessionId: "thread:" + nursery, clientSendId: "again" });
    await expect.poll(async () => (await states())[nursery]).toEqual({ working: true, unread: false });
    answer("Three beds.");
    await sent;
    await expect.poll(async () => (await states())[nursery]).toEqual({ working: false, unread: true });
    let finish!: (text: string) => void;
    gateway.script(() => new Promise<string>((resolve) => { finish = resolve; }));
    await say(gateway, "bob", orchard.path + "/threads/" + roomId, "@pilot Get the baskets.");
    await expect.poll(async () => (await states())[roomId]).toEqual({ working: true, unread: false });
    await expect.poll(() => typeof finish).toBe("function");
    finish("The baskets are ready.");
    await expect.poll(async () => (await states())[roomId]).toEqual({ working: false, unread: true });
  } finally {
    answer("Released.");
    await gateway.close();
  }
}, 30_000);

it("gives a person no thread of the private chats of another person or of a room that they cannot open", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  try {
    const orchard = await sharedRoom(gateway);
    const shared = await roomThread(gateway, "alice", orchard.path);
    const secret = await privateThread(gateway, "alice", "Secret");
    const of = async (user: User) => (await listed(gateway, user)).map(({ id }: { id: string }) => id).sort();
    expect(await of("alice")).toEqual([secret, shared].sort());
    expect(await of("bob")).toEqual([shared]);
    expect(await of("carol")).toEqual([]);
    await call(gateway, "alice", orchard.path + "/members/" + gateway.accountId("bob"), "DELETE");
    expect(await of("bob")).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it.each([["without", false], ["with", true]])(
  "shows no reply from before the update as unread, for a person %s conversation marks", async (_name, marked) => {
    const gateway = await startDurableTestGateway({ multiUser: true });
    try {
      const orchard = await sharedRoom(gateway);
      const roomId = await roomThread(gateway, "alice", orchard.path);
      const nursery = await privateThread(gateway, "alice", "Nursery");
      await reply(gateway, "alice", nursery, "Count the beds.");
      await reply(gateway, "alice", null, "Check the pears.");
      await say(gateway, "bob", orchard.path + "/threads/" + roomId, "Pick them.");
      // The read-mark file of the version before the update: no baseline of this list.
      const users = path.join(gateway.home, ".mage", "sessions", "users", gateway.accountId("alice"));
      await fs.mkdir(users, { recursive: true });
      await fs.writeFile(path.join(users, "agent-read.json"), JSON.stringify({
        baselineAt: 1, seenAt: {}, ...(marked && { conversations: { baselineAt: 1, seenAt: { pilot: { other: 1 } } } }),
      }));
      expect(await unreadOf(gateway, "alice")).toEqual({ [nursery]: false, [roomId]: false });
      expect(await mainUnread(gateway, "alice")).toBe(false);
      await reply(gateway, "alice", nursery, "Count again.");
      await reply(gateway, "alice", null, "Check the plums.");
      await say(gateway, "bob", orchard.path + "/threads/" + roomId, "Wash them.");
      expect(await unreadOf(gateway, "alice")).toEqual({ [nursery]: true, [roomId]: true });
      expect(await mainUnread(gateway, "alice")).toBe(true);
    } finally {
      await gateway.close();
    }
  }, 30_000);

it("leaves the first use of a room to the Rooms list and Open loops", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  try {
    const orchard = await room(gateway, "alice");
    await call(gateway, "alice", orchard.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    const id = await roomThread(gateway, "alice", orchard.path);
    await activity(gateway, "bob");
    await say(gateway, "alice", orchard.path, "The gate is open.");
    await say(gateway, "alice", orchard.path + "/threads/" + id, "Pick them.");
    expect(await unreadOf(gateway, "bob")).toEqual({ [id]: false });
    // As without an activity read: the first list sets the read position, so nothing older is new.
    expect((await call(gateway, "bob", "/api/rooms")).items).toMatchObject([{ unread: false }]);
    expect((await call(gateway, "bob", "/api/me/open-loops")).items).toEqual([]);
    await say(gateway, "alice", orchard.path + "/threads/" + id, "Wash them.");
    expect(await unreadOf(gateway, "bob")).toEqual({ [id]: true });
  } finally {
    await gateway.close();
  }
}, 30_000);

async function statusSocket(gateway: Gateway, user: User) {
  const socket = await gateway.socket(user);
  socket.send({ type: "subscribeStatus" });
  await socket.flush();
  /** The activity frames since the last call, after all frames that are on the way. */
  return async () => {
    await socket.flush();
    return socket.events.splice(0).filter(({ type }) => type === "agent_activity" || type === "room_activity");
  };
}

it("sends a frame to the sockets of that person only when a read mark moves", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  try {
    const orchard = await sharedRoom(gateway);
    const id = await roomThread(gateway, "alice", orchard.path);
    const thread = orchard.path + "/threads/" + id;
    const nursery = await privateThread(gateway, "alice", "Nursery");
    await say(gateway, "bob", thread, "Pick them.");
    const [first, second, other] = [await statusSocket(gateway, "alice"), await statusSocket(gateway, "alice"),
      await statusSocket(gateway, "bob")];
    const mark = () => readMark(gateway, "alice", nursery, 5_000);
    await mark();
    for (const frames of [first, second]) expect(await frames()).toEqual([{ type: "agent_activity", agentId: "pilot" }]);
    await mark();
    await readMark(gateway, "alice", nursery, 4_000);
    expect(await first()).toEqual([]);
    const read = (seq: number) => call(gateway, "alice", thread + "/read", "PUT", { seq });
    await read(1);
    await second();
    expect(await first()).toEqual([{ type: "room_activity" }]);
    await read(1);
    await read(0);
    await read(99);
    expect(await first()).toEqual([]);
    expect(await other()).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("sends room_activity for a new thread message to the people who can open the room", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  try {
    const orchard = await sharedRoom(gateway);
    const thread = orchard.path + "/threads/" + await roomThread(gateway, "alice", orchard.path);
    const [owner, member, outsider] = [await statusSocket(gateway, "alice"), await statusSocket(gateway, "bob"),
      await statusSocket(gateway, "carol")];
    await say(gateway, "bob", thread, "Pick them.");
    expect(await owner()).toEqual([{ type: "room_activity" }]);
    expect(await member()).toEqual([{ type: "room_activity" }]);
    expect(await outsider()).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 30_000);

/** A linked gateway that answers its activity with `body`, or never answers without one. */
async function peer(body?: object) {
  const server = createServer((request, response) => {
    if (request.url !== "/api/me/agent-activity?local=1") return void response.writeHead(404).end();
    if (body) response.setHeader("content-type", "application/json").end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

const close = (server: Server) => new Promise<void>((resolve) => {
  server.closeAllConnections();
  server.close(() => resolve());
});

it("adds the threads of linked gateways with qualified IDs, and an old or silent one changes nothing else", async () => {
  vi.stubEnv("MAGE_RELAY_LIST_TIMEOUT_MS", "500");
  const gateway = await startDurableTestGateway({
    additionalAgents: [{ id: "twin@studio", model: { provider: "faux", model: "fixture" } }],
  });
  const entry = { running: false, lastResponseAt: 1, excerpt: "", unread: false, mainUnread: true };
  const theirs = { title: "Kiln", lastActivityAt: 7, unread: true, working: false };
  const peers = {
    studio: await peer({ agents: { clay: entry }, threads: [
      { id: "a", agentId: "clay", ...theirs, excerpt: "Fire it.", ownExcerpt: true },
      // A bad value drops the field, not the thread.
      { id: "d", agentId: "clay", ...theirs, excerpt: "x".repeat(121), ownExcerpt: "yes" },
      { id: "broken", agentId: "clay", ...theirs, unread: "yes" },
      { id: "nowhere", ...theirs },
      null,
      // A local agent has this qualified ID.
      { id: "c", agentId: "twin", ...theirs },
      { id: "b", roomId: "barn", ...theirs, working: true, unread: false },
    ] }),
    older: await peer({ agents: { clay: entry } }),
    // What a gateway with Natural conversations off answers.
    off: await peer({ agents: {}, waiting: false }),
    silent: await peer(),
  };
  const { getRemoteGatewayStore } = await import("../relay/state.js");
  const links = getRemoteGatewayStore();
  try {
    const nursery = await privateThread(gateway, "local", "Nursery");
    for (const [name, server] of Object.entries(peers)) {
      links.save({ name, url: "http://127.0.0.1:" + (server.address() as AddressInfo).port });
    }
    const { agents, threads, threadGateways } = await activity(gateway);
    expect(threadGateways).toEqual({ studio: true, older: false, off: false });
    expect(threads).toEqual([
      { id: nursery, agentId: "pilot", title: "Nursery", lastActivityAt: expect.any(Number), unread: false, working: false },
      { id: "a", agentId: "clay@studio", gateway: "studio", ...theirs, excerpt: "Fire it.", ownExcerpt: true },
      { id: "d", agentId: "clay@studio", gateway: "studio", ...theirs },
      { id: "b", roomId: "barn@studio", gateway: "studio", ...theirs, working: true, unread: false },
    ]);
    expect(agents["clay@studio"].mainUnread).toBe(true);
    expect(agents["clay@older"]).toEqual({ running: false, lastResponseAt: 1, excerpt: "", unread: false });
    // The answer to a linked gateway has the items of this gateway only.
    const local = await call(gateway, "local", "/api/me/agent-activity?local=1");
    expect(local.threads.map(({ id }: { id: string }) => id)).toEqual([nursery]);
    expect(local.agents.pilot.mainUnread).toBe(false);
    expect(local).not.toHaveProperty("threadGateways");
  } finally {
    for (const name of Object.keys(peers)) links.remove(name);
    await Promise.all(Object.values(peers).map(close));
    await gateway.close();
    vi.unstubAllEnvs();
  }
}, 30_000);

it("keeps the unread state of a handled item and a handled quiet thread, and lists no deleted thread", async () => {
  const gateway = await startDurableTestGateway();
  try {
    await activity(gateway);
    // The first Open loops read sets its baseline.
    await call(gateway, "local", "/api/me/open-loops");
    const nursery = await privateThread(gateway, "local", "Nursery");
    const kiln = await privateThread(gateway, "local", "Kiln");
    const shed = await privateThread(gateway, "local", "Shed");
    await reply(gateway, "local", nursery, "Count the beds.");
    await reply(gateway, "local", kiln, "Check the heat.");
    await readMark(gateway, "local", kiln);
    const { items } = await call(gateway, "local", "/api/me/open-loops");
    expect(items.map(({ status }: { status: string }) => status).sort()).toEqual(["new", "quiet"]);
    for (const { id, at } of items) await call(gateway, "local", "/api/me/open-loops/handled", "PUT", { id, at, handled: true });
    expect((await call(gateway, "local", "/api/me/open-loops")).items).toEqual([]);
    // The gateway deletes only a closed thread with a message.
    await reply(gateway, "local", shed, "Lock the shed.");
    await call(gateway, "local", "/api/agents/pilot/threads/" + shed + "/close", "POST", { generation: 1 });
    await call(gateway, "local", "/api/agents/pilot/threads/" + shed, "DELETE");
    expect(await unreadOf(gateway)).toEqual({ [nursery]: true, [kiln]: false });
  } finally {
    await gateway.close();
  }
}, 20_000);

it("lists no thread while Natural conversations are off", async () => {
  const gateway = await startDurableTestGateway({ enableDurableMode: false });
  try {
    const orchard = await room(gateway, "local");
    await roomThread(gateway, "local", orchard.path);
    expect(await activity(gateway)).toEqual({ agents: {}, waiting: false, threads: [], threadGateways: {} });
    // Over a link, an empty list would say that all threads are closed.
    expect(await call(gateway, "local", "/api/me/agent-activity?local=1")).toEqual({ agents: {}, waiting: false });
  } finally {
    await gateway.close();
  }
}, 20_000);

const lastMessages = async (gateway: Gateway, user: User = "local") => Object.fromEntries((await listed(gateway, user))
  .map(({ id, excerpt, ownExcerpt }: { id: string; excerpt?: string; ownExcerpt?: true }) => [id, { excerpt, ownExcerpt }]));

it("gives the last message of each private thread, says if the caller wrote it, and nothing for an empty one", async () => {
  let answer!: (text: string) => void;
  const held = new Promise<string>((resolve) => { answer = resolve; });
  const gateway = await startDurableTestGateway();
  try {
    const empty = await privateThread(gateway, "local");
    const nursery = await privateThread(gateway, "local", "Nursery");
    const kiln = await privateThread(gateway, "local", "Kiln");
    await activity(gateway);
    gateway.script("**Three** beds.\nAll are dry.");
    expect((await gateway.send("local", "Count the beds.", { sessionId: "thread:" + nursery, clientSendId: "beds" })).status).toBe(202);
    await expect.poll(async () => (await lastMessages(gateway))[nursery]).toEqual({ excerpt: "Three beds. All are dry." });
    gateway.script(() => held);
    const sent = gateway.send("local", "Check the [heat](https://example.test).", { sessionId: "thread:" + kiln, clientSendId: "heat" });
    await expect.poll(async () => (await lastMessages(gateway))[kiln]).toEqual({ excerpt: "Check the heat.", ownExcerpt: true });
    expect((await lastMessages(gateway))[empty]).toEqual({});
    answer("It is warm.");
    await sent;
    const file = path.join(gateway.home, "media", "inbound", "beds.csv");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "bed,plants\n1,3\n");
    gateway.script({ errorMessage: "Provider is not configured: faux" });
    expect((await gateway.send("local", "", {
      sessionId: "thread:" + empty, clientSendId: "bed-file",
      attachments: [{ path: file, mimeType: "text/csv", filename: "beds.csv" }],
    })).status).toBe(202);
    await expect.poll(async () => (await lastMessages(gateway))[empty]).toEqual({ excerpt: "Sent beds.csv", ownExcerpt: true });
  } finally {
    answer("Released.");
    await gateway.close();
  }
}, 30_000);

it("gives the last message of each room thread as the room feed shows it, and says if the caller wrote it", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  try {
    const orchard = await sharedRoom(gateway);
    const id = await roomThread(gateway, "alice", orchard.path);
    const empty = await roomThread(gateway, "alice", orchard.path);
    const thread = orchard.path + "/threads/" + id;
    const of = async (user: User) => (await lastMessages(gateway, user))[id];
    expect((await lastMessages(gateway, "alice"))[empty]).toEqual({});
    await call(gateway, "bob", thread + "/messages", "POST",
      { clientSendId: "long", message: "# Pick the **ripe** pears.\n" + "Then sort them. ".repeat(12) });
    const long = ("Pick the ripe pears. " + "Then sort them. ".repeat(12)).slice(0, 120);
    expect(await of("alice")).toEqual({ excerpt: long });
    expect(await of("bob")).toEqual({ excerpt: long, ownExcerpt: true });
    gateway.script("The baskets are ready.");
    await say(gateway, "alice", thread, "@pilot Get the baskets.");
    await expect.poll(async () => of("alice")).toEqual({ excerpt: "The baskets are ready." });
    const body = new FormData();
    body.set("file", new File(["Pear forecast"], "forecast.txt", { type: "text/plain" }));
    const upload = await gateway.request("alice", orchard.path + "/files", { method: "POST", body });
    expect(upload.status).toBe(201);
    const { id: fileId } = await upload.json() as { id: string };
    await call(gateway, "alice", thread + "/messages", "POST", { clientSendId: "files", message: "", attachments: [{ fileId }] });
    expect(await of("alice")).toEqual({ excerpt: "Sent forecast.txt", ownExcerpt: true });
    expect(await of("bob")).toEqual({ excerpt: "Sent forecast.txt" });
  } finally {
    await gateway.close();
  }
}, 30_000);
