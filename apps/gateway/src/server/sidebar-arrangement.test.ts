import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

const route = "/api/me/sidebar-arrangement";
const json = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

it("saves a mixed order of agents, rooms, threads and groups for each account", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [{ id: "scout" }] });
  const read = async (user: "alice" | "bob") => (await gateway.request(user, route)).json();
  const post = async (user: "alice" | "bob", pathname: string, body: unknown = {}) => {
    const response = await gateway.request(user, pathname, json("POST", body));
    expect(response.status).toBeLessThan(300);
    return response.json() as Promise<{ id: string; generation: number }>;
  };
  try {
    expect((await gateway.request("local", route)).status).toBe(401);
    const room = await post("alice", "/api/rooms", { name: "Greenhouse", agentIds: ["pilot"] });
    expect((await gateway.request("alice", `/api/rooms/${room.id}/pin`, { method: "PUT" })).status).toBe(200);
    const thread = await post("alice", "/api/agents/pilot/threads", { title: "Seeds" });
    const roomThread = await post("alice", `/api/rooms/${room.id}/threads`);
    const roomKey = `room//${room.id}`;
    const threadKey = `thread//agent/pilot/${thread.id}`;
    const roomThreadKey = `thread//room/${room.id}/${roomThread.id}`;

    expect(await read("alice")).toEqual({
      items: [threadKey, roomThreadKey, roomKey, "agent/pilot", "agent/scout"], pinned: [roomKey], groups: [],
    });
    const bobs = await read("bob");
    for (const hidden of [threadKey, roomThreadKey, roomKey]) expect(JSON.stringify(bobs)).not.toContain(hidden);

    const arranged = {
      items: ["agent/scout", "group/garden", roomThreadKey, "agent/pilot", threadKey, roomKey],
      pinned: ["group/garden", threadKey],
      groups: [{ id: "garden", name: "Garden", items: [roomKey, threadKey, roomThreadKey] }],
    };
    expect((await gateway.request("alice", route, json("PUT", arranged))).status).toBe(200);
    // A second account saves the same keys, and gets none that it cannot open.
    const stolen = await gateway.request("bob", route, json("PUT", arranged));
    expect(await stolen.json()).toMatchObject({
      items: ["agent/scout", "group/garden", "agent/pilot"], pinned: ["group/garden"],
      groups: [{ id: "garden", name: "Garden", items: [] }],
    });
    await gateway.restart();
    expect(await read("alice")).toEqual({ ...arranged, updatedAt: expect.any(String) });

    await post("alice", `/api/agents/pilot/threads/${thread.id}/close`, { generation: thread.generation });
    await post("alice", `/api/rooms/${room.id}/threads/${roomThread.id}/close`, { generation: roomThread.generation });
    const closed = {
      items: ["agent/scout", "group/garden", "agent/pilot", roomKey],
      pinned: ["group/garden"],
      groups: [{ id: "garden", name: "Garden", items: [roomKey] }],
    };
    await vi.waitFor(async () => expect(await read("alice")).toEqual({ ...closed, updatedAt: expect.any(String) }));

    // An archived room is hidden and keeps its place.
    expect((await gateway.request("alice", `/api/rooms/${room.id}/archive`, { method: "PUT" })).status).toBe(200);
    expect((await read("alice")).items).toEqual(["agent/scout", "group/garden", "agent/pilot"]);
    expect((await gateway.request("alice", `/api/rooms/${room.id}/archive`, { method: "DELETE" })).status).toBe(200);
    expect(await read("alice")).toMatchObject(closed);
    // The current sidebar gets no thread or group key.
    const old = await (await gateway.request("alice", "/api/me/sidebar-order")).json();
    expect(old.agentIds).toEqual(["scout", "pilot"]);
    expect(old.pinned).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 20_000);

it("serves a single-user gateway, hides threads without Natural conversations and keeps their places", async () => {
  const gateway = await startDurableTestGateway();
  const read = async () => (await gateway.request("local", route)).json();
  try {
    const response = await gateway.request("local", "/api/agents/pilot/threads", json("POST", { title: "Seeds" }));
    const { id } = await response.json() as { id: string };
    const items = [`thread//agent/pilot/${id}`, "agent/pilot"];
    expect((await read()).items).toEqual(items);
    await gateway.setDurableMode("local", false);
    expect((await read()).items).toEqual(["agent/pilot"]);
    await gateway.setDurableMode("local", true);
    expect((await read()).items).toEqual(items);
  } finally {
    await gateway.close();
  }
}, 20_000);

it("moves nothing when a thread or a room gets a new reply", async () => {
  const gateway = await startDurableTestGateway();
  const read = async () => (await gateway.request("local", route)).json();
  const post = async (pathname: string, body: unknown) => {
    const response = await gateway.request("local", pathname, json("POST", body));
    expect(response.status).toBeLessThan(300);
    return response.json() as Promise<{ id: string }>;
  };
  try {
    const older = await post("/api/agents/pilot/threads", { title: "Seeds" });
    const newer = await post("/api/agents/pilot/threads", { title: "Soil" });
    const room = await post("/api/rooms", { name: "Greenhouse", agentIds: ["pilot"] });
    await read();
    const arranged = {
      items: [`thread//agent/pilot/${newer.id}`, `room//${room.id}`, `thread//agent/pilot/${older.id}`, "agent/pilot"],
      pinned: [], groups: [],
    };
    expect((await gateway.request("local", route, json("PUT", arranged))).status).toBe(200);
    const before = await read();
    expect(before.items).toEqual(arranged.items);

    // Replies count as unread from the first activity read.
    await gateway.request("local", "/api/me/agent-activity");
    gateway.script("Twelve beds.");
    expect((await gateway.send("local", "Count the beds.", { sessionId: "thread:" + older.id, clientSendId: "beds" })).status).toBe(202);
    await post(`/api/rooms/${room.id}/messages`, { clientSendId: "pears", message: "Pears are ripe." });
    await vi.waitFor(async () => {
      const activity = await (await gateway.request("local", "/api/me/agent-activity")).json();
      expect(activity.threads.find((thread: { id: string }) => thread.id === older.id)).toMatchObject({ unread: true, working: false });
    }, { timeout: 10_000 });

    expect(await read()).toEqual(before);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("keeps the places of the threads of a linked gateway until that gateway says they are gone", async () => {
  type State = "list" | "old" | "off" | "unlisted" | "noParent" | "noRooms" | "closed" | "down";
  let state: State = "list";
  const item = (id: string, place: object) => ({ id, ...place, title: id, lastActivityAt: 7, unread: false, working: false });
  const threads = [item("t1", { agentId: "clay" }), item("t2", { roomId: "barn" })];
  const clay = { running: false, lastResponseAt: 0, excerpt: "" };
  const activity: Record<Exclude<State, "down">, object> = {
    list: { agents: { clay }, threads },
    old: { agents: { clay } },
    off: { agents: {} },
    unlisted: { agents: {}, threads: [] },
    // The threads are in the answer, but their agent and room are not listed.
    noParent: { agents: {}, threads },
    noRooms: { agents: {}, threads },
    closed: { agents: { clay }, threads: [] },
  };
  const paths: string[] = [];
  const peer = createServer((request, response) => {
    paths.push(request.url!);
    const path = request.url!.split("?")[0];
    const body = state === "down" || (state === "noRooms" && path === "/api/rooms") ? undefined : path === "/api/agents" ? [{ id: "clay" }]
      : path === "/api/rooms" ? { items: state === "unlisted" || state === "noParent" ? [] : [{ id: "barn" }] }
        : path === "/api/me/agent-activity" ? activity[state] : {};
    response.writeHead(body ? 200 : 503, { "content-type": "application/json" });
    response.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((resolve) => peer.listen(0, "127.0.0.1", resolve));
  const gateway = await startDurableTestGateway();
  const { getRemoteGatewayStore } = await import("../relay/state.js");
  type Arrangement = { items: string[]; pinned: string[]; groups: { id: string; name: string; items: string[] }[] };
  const call = async (body?: Arrangement) => {
    const response = await gateway.request("local", route, body && json("PUT", body));
    expect(response.status).toBe(200);
    return response.json() as Promise<Arrangement>;
  };
  const agentThread = "thread/studio/agent/clay/t1";
  const roomThread = "thread/studio/room/barn/t2";
  const theirs = (keys: string[]) => keys.filter((key) => key.startsWith("thread/"));
  try {
    getRemoteGatewayStore().save({ name: "studio", url: "http://127.0.0.1:" + (peer.address() as AddressInfo).port });
    const first = await call();
    // New threads are at the top.
    expect(first.items.slice(0, 2)).toEqual([agentThread, roomThread]);
    expect(paths).toContain("/api/me/agent-activity?local=1");
    const arranged = {
      items: ["agent/pilot", roomThread, "group/bed", agentThread,
        ...first.items.filter((key) => !key.startsWith("thread/") && key !== "agent/pilot")],
      pinned: [roomThread],
      groups: [{ id: "bed", name: "Bed", items: [agentThread] }],
    };
    expect(await call(arranged)).toMatchObject(arranged);
    await gateway.restart();
    expect(await call()).toMatchObject(arranged);
    for (const hidden of ["down", "old", "off", "unlisted", "noParent", "noRooms"] as const) {
      state = hidden;
      const without = await call();
      expect(theirs(without.items), hidden).toEqual([]);
      expect(without.pinned, hidden).toEqual([]);
      expect(without.groups, hidden).toEqual([{ id: "bed", name: "Bed", items: [] }]);
      await call(without);
      state = "list";
      expect(await call(), hidden).toMatchObject(arranged);
    }
    await gateway.setDurableMode("local", false);
    expect(theirs((await call()).items)).toEqual([]);
    await gateway.setDurableMode("local", true);
    expect(await call()).toMatchObject(arranged);
    // A save only hides the closed threads.
    state = "closed";
    await call({ items: ["agent/pilot", "group/bed"], pinned: [], groups: [{ id: "bed", name: "Bed", items: [] }] });
    state = "list";
    expect(await call()).toMatchObject({ pinned: [roomThread], groups: arranged.groups });
    // A read removes them: they come back as new items.
    state = "closed";
    expect(theirs((await call()).items)).toEqual([]);
    state = "list";
    const again = await call();
    expect(again.items.slice(0, 2)).toEqual([agentThread, roomThread]);
    expect(again.pinned).toEqual([]);
    expect(again.groups).toEqual([{ id: "bed", name: "Bed", items: [] }]);
  } finally {
    getRemoteGatewayStore().remove("studio");
    await gateway.close();
    peer.closeAllConnections();
    await new Promise<void>((resolve) => peer.close(() => resolve()));
  }
}, 40_000);
