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
