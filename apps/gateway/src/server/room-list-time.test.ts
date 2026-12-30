import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { json, linkedGateways } from "../test-utils/linked-rooms.js";

// ALG-1242 and ALG-1229: the seam is GET /api/rooms, from "Testing Decisions" of the issues.

it("gives a room the time of the newest message of a person or an agent", async () => {
  const gateway = await startDurableTestGateway({ enableDurableMode: false });
  const post = async (path: string, body: object) => {
    const response = await gateway.request("local", path, json("POST", body));
    expect(response.ok, await response.clone().text()).toBe(true);
    return response.json();
  };
  const listed = async () => (await (await gateway.request("local", "/api/rooms")).json()).items[0];
  const feed = async (path: string) => (await (await gateway.request("local", path + "/feed")).json()).items;
  try {
    const { id } = await post("/api/chat-projects", { name: "Orchard" });
    const room = "/api/rooms/" + id;
    await post("/api/rooms/" + id + "/agents", { agentId: "pilot" });
    expect(await listed()).not.toHaveProperty("lastMessageAt");
    expect(await listed()).toHaveProperty("lastMessage", null);

    await post(room + "/messages", { clientSendId: "r1", message: "Pear trees are ready." });
    const asked = (await feed(room))[0].timestamp;
    expect((await listed()).lastMessageAt).toBe(asked);
    expect((await listed()).lastMessage).toEqual({ author: "Local user", text: "Pear trees are ready.", own: true });

    gateway.script("Picking starts on Monday.");
    await post(room + "/messages", { clientSendId: "r2", message: "@pilot when do we pick?" });
    const answer = await vi.waitFor(async () => {
      const found = (await feed(room)).find((item: { text: string }) => item.text === "Picking starts on Monday.");
      expect(found).toBeTruthy();
      return found;
    }, { timeout: 10_000 });
    expect((await listed()).lastMessageAt).toBe(answer.timestamp);
    expect((await listed()).lastMessage).toEqual({ author: "pilot", text: "Picking starts on Monday." });

    // A thread is another log, and its close adds only a summary to the room.
    const thread = await post(room + "/threads", {});
    await post(room + "/threads/" + thread.id + "/messages", { clientSendId: "t1", message: "Crate seven." });
    await post(room + "/threads/" + thread.id + "/close", { generation: thread.generation });
    await vi.waitFor(async () => expect((await feed(room)).at(-1).text).toContain("closed]"), { timeout: 10_000 });
    expect((await listed()).lastMessageAt).toBe(answer.timestamp);
    expect((await listed()).lastMessage).toEqual({ author: "pilot", text: "Picking starts on Monday." });

    // A message with only files.
    const form = new FormData();
    form.append("file", new File(["rain"], "forecast.txt", { type: "text/plain" }));
    const upload = await gateway.request("local", room + "/files", { method: "POST", body: form });
    expect(upload.ok, await upload.clone().text()).toBe(true);
    const { id: fileId } = await upload.json();
    await post(room + "/messages", { clientSendId: "f1", message: "", attachments: [{ fileId }] });
    expect((await listed()).lastMessage).toEqual({ author: "Local user", text: "Sent forecast.txt", own: true });
  } finally {
    await gateway.close();
  }
}, 40_000);

it("says who wrote the last message, to each person", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, enableDurableMode: false });
  try {
    const { id } = await (await gateway.request("alice", "/api/chat-projects", json("POST", { name: "Orchard" }))).json();
    const shared = await gateway.request("alice", `/api/rooms/${id}/members`, json("POST", { userId: gateway.accountId("bob") }));
    expect(shared.ok, await shared.clone().text()).toBe(true);
    const sent = await gateway.request("alice", `/api/rooms/${id}/messages`, json("POST", { clientSendId: "r1", message: "**Pears** are `ready`." }));
    expect(sent.ok).toBe(true);
    const listed = async (user: "alice" | "bob") => (await (await gateway.request(user, "/api/rooms")).json()).items[0].lastMessage;
    expect(await listed("alice")).toEqual({ author: "alice", text: "Pears are ready.", own: true });
    expect(await listed("bob")).toEqual({ author: "alice", text: "Pears are ready." });
  } finally {
    await gateway.close();
  }
}, 40_000);

it("passes the time of a room of a linked gateway", async () => {
  const { hub, desktop } = await linkedGateways({ lends: false });
  try {
    const created = await hub.request("alice", "/api/rooms", json("POST", { name: "Ridge" }));
    expect(created.status).toBe(201);
    const room = "/api/rooms/" + (await created.json()).id;
    expect((await hub.request("alice", room + "/messages", json("POST", { clientSendId: "r1", message: "Hello." }))).ok).toBe(true);
    const { items: [sent] } = await (await hub.request("alice", room + "/feed")).json();
    const relayed = await desktop.request("/api/relay/gateways/ridge/api/rooms");
    expect(await relayed.json()).toMatchObject({ items: [{ lastMessageAt: sent.timestamp, lastMessage: { author: "alice", text: "Hello.", own: true } }] });
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 40_000);
