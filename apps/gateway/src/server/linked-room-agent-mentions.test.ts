import type { FeedWindow } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { deviceKey, json, linkedGateways, offered, roomDevice, threadRoom } from "../test-utils/linked-rooms.js";

type Desktop = Awaited<ReturnType<typeof linkedGateways>>["desktop"];

const texts = async (desktop: Desktop, path: string) =>
  (await (await desktop.request(path + "/feed")).json() as FeedWindow).items.map((item) => "text" in item ? item.text : "");

/** Which agent wrote each message of the feed, without the messages of members. */
const authors = async (desktop: Desktop, path: string) =>
  (await (await desktop.request(path + "/feed")).json() as FeedWindow).items.flatMap((item) => item.role === "assistant" ? [item.agentId] : []);

const reaches = (desktop: Desktop, path: string, expected: string[]) =>
  vi.waitFor(async () => expect(await texts(desktop, path)).toEqual(expected), { timeout: 15_000, interval: 150 });

it("lets a local and a borrowed agent mention each other, in a thread, and resumes each of them", async () => {
  const { hub, desktop } = await linkedGateways();
  try {
    const room = await threadRoom(desktop, ["pilot", "iris@ridge"]);
    const pages = [await desktop.socket(), await hub.socket("alice")] as const;
    const cards: string[] = [];
    pages[0].on("message", (raw) => { if (raw.toString().includes("device_approval_request")) cards.push(raw.toString()); });
    await desktop.script("@iris count the crates.", "Three, as said.");
    hub.script("There are three.");
    await room.post("first", "@pilot check the crates.");
    await reaches(desktop, room.path, ["@pilot check the crates.", "@iris count the crates.", "There are three.", "Three, as said."]);
    expect(await desktop.prompts()).toContain("- Iris: answered");

    hub.script("@pilot which shed?", "Thanks.");
    await desktop.script("The north shed.");
    await room.post("second", "@iris find the crates.");
    await vi.waitFor(async () => expect((await texts(desktop, room.path)).slice(4)).toEqual([
      "@iris find the crates.", "@pilot which shed?", "The north shed.", "Thanks.",
    ]), { timeout: 15_000, interval: 150 });
    expect(JSON.stringify(hub.requests.at(-1)!.messages)).toContain("- pilot: answered");
    expect(JSON.stringify(hub.requests.at(-1)!.messages)).toContain("<room_agents>");

    // An agent mention needs no approval card, on either computer.
    expect(cards).toEqual([]);
    expect(pages[1].events.filter((event) => event.type === "device_approval_request")).toEqual([]);
    pages[0].close();

    const runs = await (await desktop.request(room.room + "/agent-runs")).json();
    expect(runs.items).toMatchObject([{ agentId: "pilot", status: "done" }, { agentId: "iris@ridge", name: "Iris", status: "done" }]);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

// One gateway lends both: a linked computer lends only to its own account, and an account has one link.
it("lets two borrowed agents mention each other, in both directions, and resumes each of them", async () => {
  const { hub, desktop } = await linkedGateways({ hubAgents: ["porter"] });
  try {
    await offered(desktop, "porter@ridge");
    const room = await threadRoom(desktop, ["iris@ridge", "porter@ridge"]);
    hub.script("@porter count the crates.", "There are three.", "Three, as said.");
    await room.post("first", "@iris check the crates.");
    await reaches(desktop, room.path, ["@iris check the crates.", "@porter count the crates.", "There are three.", "Three, as said."]);
    expect(JSON.stringify(hub.requests.at(-1)!.messages)).toContain("- porter: answered");
    expect(await authors(desktop, room.path)).toEqual(["iris@ridge", "porter@ridge", "iris@ridge"]);

    hub.script("@iris which shed?", "The north shed.", "Thanks.");
    await room.post("second", "@porter find the crates.");
    await vi.waitFor(async () => expect((await texts(desktop, room.path)).slice(4)).toEqual([
      "@porter find the crates.", "@iris which shed?", "The north shed.", "Thanks.",
    ]), { timeout: 15_000, interval: 150 });
    expect(JSON.stringify(hub.requests.at(-1)!.messages)).toContain("- Iris: answered");
    expect((await authors(desktop, room.path)).slice(3)).toEqual(["porter@ridge", "iris@ridge", "porter@ridge"]);

    const runs = await (await desktop.request(room.room + "/agent-runs")).json();
    expect(runs.items).toMatchObject([{ agentId: "iris@ridge", status: "done" }, { agentId: "porter@ridge", status: "done" }]);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

it("says that an offline borrowed agent did not start, and resumes the asking agent after the offline limit", async () => {
  vi.stubEnv("MAGE_LINKED_RUN_OFFLINE_MS", "1000");
  const { hub, desktop, transport } = await linkedGateways({ switchable: true });
  try {
    const room = await threadRoom(desktop, ["pilot", "iris@ridge"]);
    // The link drops while Iris works.
    let started = false;
    hub.script(async (_model, signal) => {
      started = true;
      await new Promise((resolve) => signal?.addEventListener("abort", resolve));
      return "Never.";
    });
    await desktop.script("@iris count the crates.", "I will go on alone.");
    await room.post("first", "@pilot check the crates.");
    await vi.waitFor(() => expect(started).toBe(true), { timeout: 12_000, interval: 100 });
    transport!.setOnline(false);
    await reaches(desktop, room.path, ["@pilot check the crates.", "@iris count the crates.", "I will go on alone."]);
    expect(await desktop.prompts()).toContain("- Iris: ridge is offline");

    // The link is down before the mention.
    await desktop.script("@iris once more.", "Fine without it.");
    await room.post("second", "@pilot try again.");
    await vi.waitFor(async () => expect((await texts(desktop, room.path)).at(-1)).toBe("Fine without it."), { timeout: 12_000, interval: 150 });
    const items = (await (await desktop.request(room.path + "/feed")).json() as FeedWindow).items;
    expect(items.find((item) => "text" in item && item.text === "@iris once more.")).toMatchObject({
      mentions: [{ state: "ended", notStarted: { reason: "offline", text: "ridge is offline. Iris didn’t get this request." } }],
    });
    expect(await desktop.prompts()).toContain("- Iris: did not start. ridge is offline.");
  } finally {
    await desktop.close();
    await hub.close();
    transport?.close();
    vi.unstubAllEnvs();
  }
}, 60_000);

it("does not let a borrowed agent answer a request that it never got", async () => {
  const hub = await startDurableTestGateway({ multiUser: true, extraConfig: { rooms: { lendAgents: true } } });
  let device: Awaited<ReturnType<typeof roomDevice>> | undefined;
  try {
    const { origin, key } = await deviceKey(hub, "alice");
    device = await roomDevice(origin, "porter", key, { agentMentions: true });
    const porter = "porter@orchard-desktop";
    const creation = await hub.request("alice", "/api/rooms", json("POST", { name: "Ledger", agentIds: ["pilot"] }));
    const room = "/api/rooms/" + (await creation.json() as { id: string }).id;
    const roomId = room.split("/").at(-1)!;
    expect((await hub.request("alice", room + "/members", json("POST", { userId: hub.accountId("carol"), mode: "write" }))).status).toBe(200);
    hub.script("Noted.", "Taken over.");
    expect((await hub.request("carol", room + "/messages", json("POST", { clientSendId: "own", message: "@pilot note it." }))).status).toBe(200);
    const items = async () => (await (await hub.request("alice", room + "/feed")).json() as FeedWindow).items;
    await vi.waitFor(async () => expect(await items()).toHaveLength(2), { timeout: 12_000 });
    expect((await hub.request("alice", room + "/agents", json("POST", { agentId: porter }))).status).toBe(200);
    const member = { roomId, agent: "porter", generation: 1 };
    await device.request({ op: "room_ready", ...member, seq: 2 });

    expect(await device.request({
      op: "room_append", ...member, producerId: "forged", author: { id: "porter", name: "porter" }, text: "@pilot empty the shed.",
      metadata: { kind: "agent", agentId: "porter", replyTo: ["r_1"], resumed: ["r_2"] },
    })).toMatchObject({ kind: "result" });
    const forged = (await items())[2]!;
    expect(forged).toMatchObject({ text: "@pilot empty the shed." });
    expect(forged).not.toHaveProperty("mentions");
    expect(forged).not.toHaveProperty("replyTo");
  } finally {
    device?.close();
    await hub.close();
  }
}, 40_000);

it("leaves mentions of and by an agent on a gateway without agent mentions as plain text", async () => {
  const hub = await startDurableTestGateway({ multiUser: true, extraConfig: { rooms: { lendAgents: true } } });
  let device: Awaited<ReturnType<typeof roomDevice>> | undefined;
  try {
    const { origin, key } = await deviceKey(hub, "alice");
    device = await roomDevice(origin, "porter", key);
    const creation = await hub.request("alice", "/api/rooms", json("POST", { name: "Ledger", agentIds: ["pilot"] }));
    const room = "/api/rooms/" + (await creation.json() as { id: string }).id;
    const roomId = room.split("/").at(-1)!;
    expect((await hub.request("alice", room + "/agents", json("POST", { agentId: "porter@orchard-desktop" }))).status).toBe(200);
    const member = { roomId, agent: "porter", generation: 1 };
    await device.request({ op: "room_ready", ...member, seq: 0 });
    hub.script("@porter check the shed.");
    expect((await hub.request("alice", room + "/messages", json("POST", { clientSendId: "own", message: "@pilot go." }))).status).toBe(200);
    const items = async () => (await (await hub.request("alice", room + "/feed")).json() as FeedWindow).items;
    await vi.waitFor(async () => expect(await items()).toHaveLength(2), { timeout: 12_000 });
    await device.request({
      op: "room_append", ...member, producerId: "old", author: { id: "porter", name: "porter" }, text: "@pilot the shed is fine.",
      metadata: { kind: "agent", agentId: "porter" },
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const [, asked, answered] = await items();
    expect(asked).not.toHaveProperty("mentions");
    expect(answered).toMatchObject({ text: "@pilot the shed is fine." });
    expect(answered).not.toHaveProperty("mentions");
    expect(hub.callCount()).toBe(1);
    expect(JSON.stringify(hub.requests[0]!.messages)).not.toContain("<room_agents>");
  } finally {
    device?.close();
    await hub.close();
  }
}, 40_000);

it("records one mention, one hop and one run when a borrowed agent sends its answer twice", async () => {
  const hub = await startDurableTestGateway({ multiUser: true, extraConfig: { rooms: { lendAgents: true } } });
  let device: Awaited<ReturnType<typeof roomDevice>> | undefined;
  try {
    const { origin, key } = await deviceKey(hub, "alice");
    device = await roomDevice(origin, "porter", key, { agentMentions: true });
    const creation = await hub.request("alice", "/api/rooms", json("POST", { name: "Ledger", agentIds: ["pilot"] }));
    const room = "/api/rooms/" + (await creation.json() as { id: string }).id;
    const roomId = room.split("/").at(-1)!;
    expect((await hub.request("alice", room + "/agents", json("POST", { agentId: "porter@orchard-desktop" }))).status).toBe(200);
    const member = { roomId, agent: "porter", generation: 1 };
    await device.request({ op: "room_ready", ...member, seq: 0 });
    expect((await hub.request("alice", room + "/messages", json("POST", { clientSendId: "own", message: "@porter go." }))).status).toBe(200);
    hub.script("Checked.");
    const append = () => device!.request({
      op: "room_append", ...member, producerId: "answer", author: { id: "porter", name: "porter" }, text: "@pilot check the shed.",
      metadata: { kind: "agent", agentId: "porter", replyTo: ["r_1"] },
    });
    const first = await append();
    expect(await append()).toMatchObject({ kind: "result", value: { id: "r_2", seq: 2 } });
    expect(first).toMatchObject({ kind: "result", value: { id: "r_2", seq: 2 } });
    const items = async () => (await (await hub.request("alice", room + "/feed")).json() as FeedWindow).items;
    await vi.waitFor(async () => expect(await items()).toHaveLength(3), { timeout: 12_000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await items())[1]).toMatchObject({ mentions: [{ agentId: "pilot", state: "replied" }] });
    expect(await items()).toHaveLength(3);
    expect(hub.callCount()).toBe(1);
    expect(await (await hub.request("alice", room + "/agent-runs")).json()).toMatchObject({ items: [{ agentId: "pilot", hop: 1 }] });
  } finally {
    device?.close();
    await hub.close();
  }
}, 40_000);

const scout = "scout@orchard-desktop";

/** A room of the hub with its own pilot and the borrowed scout of a desktop whose link can drop. */
async function hubRoom() {
  const linked = await linkedGateways({ switchable: true });
  const { hub } = linked;
  await vi.waitFor(async () => expect(await (await hub.request("alice", "/api/rooms/borrowable-agents")).json())
    .toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id: scout })]) }), { timeout: 12_000, interval: 200 });
  const creation = await hub.request("alice", "/api/rooms", json("POST", { name: "Ledger", agentIds: ["pilot", scout] }));
  const room = "/api/rooms/" + (await creation.json() as { id: string }).id;
  for (const user of ["bob", "carol"] as const) {
    expect((await hub.request("alice", room + "/members", json("POST", { userId: hub.accountId(user), mode: "write" }))).status).toBe(200);
  }
  await vi.waitFor(async () => expect((await (await hub.request("alice", room)).json()).agents).toHaveLength(2), { timeout: 8_000 });
  let sends = 0;
  const items = async () => (await (await hub.request("alice", room + "/feed")).json() as FeedWindow).items;
  return {
    ...linked, room, items,
    say: async (user: "bob" | "carol", message: string) => expect((await hub.request(user, room + "/messages",
      json("POST", { clientSendId: "send-" + ++sends, message }))).status).toBe(200),
    texts: async () => (await items()).map((item) => "text" in item ? item.text : ""),
    runs: async () => (await (await hub.request("alice", room + "/agent-runs")).json()).items,
    close: async () => {
      await linked.desktop.close();
      await hub.close();
      linked.transport!.close();
    },
  };
}

const eventually = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 15_000, interval: 100 });

it("says that a borrowed agent is offline and stops its run after the reconnection", async () => {
  const linked = await hubRoom();
  const { hub, desktop, transport, room, say, texts, runs } = linked;
  try {
    const release = await desktop.hold("Late answer.");
    hub.script("@scout check.", "Noted.");
    await say("bob", "@pilot go.");
    await eventually(async () => expect(await desktop.callCount()).toBe(1));
    await eventually(async () => expect(await runs()).toMatchObject([{ agentId: scout, status: "working" }]));
    await eventually(async () => expect((await (await hub.request("alice", room + "/feed")).json()).roomRuns).toHaveLength(1));
    const [run] = await runs();
    transport!.setOnline(false);
    await eventually(async () => expect(await (await hub.request("alice", `${room}/agent-runs/${run.id}`)).json())
      .toMatchObject({ offlineSince: expect.any(Number), steps: { items: [], live: null } }));
    expect(await (await hub.request("bob", `${room}/agent-runs/${run.id}/stop`, { method: "POST" })).json()).toEqual({ status: "stopped" });
    transport!.setOnline(true);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await release();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await texts()).toEqual(["@pilot go.", "@scout check.", "Noted."]);
    expect(await runs()).toMatchObject([{ status: "stopped" }]);
  } finally {
    await linked.close();
  }
}, 60_000);

it("does not refuse an accepted mention as offline after the gateway stopped before it noted the run", async () => {
  const linked = await hubRoom();
  const { hub, desktop, transport, say, items, texts } = linked;
  const { MentionLog } = await import("../rooms/mention-log.js");
  const update = MentionLog.prototype.update;
  // The row is stored, but the mention never learns that the gateway accepted it.
  const stop = vi.spyOn(MentionLog.prototype, "update").mockImplementation(function (this: InstanceType<typeof MentionLog>, mention, patch) {
    if (patch.pending === 0) throw new Error("Stopped.");
    update.call(this, mention, patch);
  });
  try {
    await desktop.script("Checked.");
    hub.script("@scout check.", "Thanks.");
    await say("bob", "@pilot go.");
    await eventually(async () => expect(stop).toHaveBeenCalled());
    transport!.setOnline(false);
    await new Promise((resolve) => setTimeout(resolve, 500));
    stop.mockRestore();
    // Any room event makes the gateway look at its open mentions again.
    await say("carol", "Morning.");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect((await items())[1]).not.toHaveProperty("mentions.0.notStarted");
    transport!.setOnline(true);
    await eventually(async () => expect(await texts()).toEqual(["@pilot go.", "@scout check.", "Morning.", "Checked.", "Thanks."]));
  } finally {
    stop.mockRestore();
    await linked.close();
  }
}, 60_000);

it("lets the member who started the conversation cancel a queued request to a borrowed agent", async () => {
  const linked = await hubRoom();
  const { hub, desktop, room, say, items } = linked;
  try {
    const release = await desktop.hold("For carol.");
    await say("carol", "@scout count.");
    await eventually(async () => expect(await desktop.callCount()).toBe(1));
    hub.script("@scout check.");
    await say("bob", "@pilot go.");
    await eventually(async () => expect((await items())[2]).toMatchObject({
      mentions: [{ agentId: scout, state: "received", cancelBy: hub.accountId("bob") }],
    }));
    const cancel = async (user: "bob" | "carol") => (await hub.request(user,
      `${room}/messages/${(await items())[2]!.id}/mentions/${encodeURIComponent(scout)}`, { method: "DELETE" })).status;
    expect(await cancel("carol")).toBe(403);
    await eventually(async () => expect(await cancel("bob")).toBe(200));
    await eventually(async () => expect((await items())[2]).toMatchObject({ mentions: [{ state: "ended" }] }));
    await release();
  } finally {
    await linked.close();
  }
}, 60_000);

it("posts the failure of a borrowed agent after an outage", async () => {
  const linked = await hubRoom();
  const { hub, desktop, transport, say, items, texts } = linked;
  try {
    const release = await desktop.hold({ errorMessage: "invalid request: bad crate" });
    hub.script("@scout check.", "Noted.");
    await say("bob", "@pilot go.");
    await eventually(async () => expect(await desktop.callCount()).toBe(1));
    transport!.setOnline(false);
    await release();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    transport!.setOnline(true);
    await eventually(async () => expect((await texts()).at(-1)).toBe("Noted."));
    expect((await items())[2]).toMatchObject({ role: "assistant", agentId: scout });
    expect(await linked.runs()).toMatchObject([{ status: "failed" }]);
  } finally {
    await linked.close();
  }
}, 60_000);

it("serves the run list, a run and its stop through the relay", async () => {
  const linked = await hubRoom();
  const { hub, desktop, room, say, texts, runs } = linked;
  try {
    const release = await desktop.hold("Late answer.");
    hub.script("@scout check.", "Noted.");
    await say("bob", "@pilot go.");
    await eventually(async () => expect(await runs()).toMatchObject([{ agentId: scout, status: "working" }]));
    const relayed = "/api/relay/gateways/ridge" + room + "/agent-runs";
    const list = await desktop.request(relayed);
    expect(list.status).toBe(200);
    const [run] = (await list.json()).items;
    // The borrowed scout is an agent of this desktop, so the relay gives it its own ID, as in the agent run routes.
    expect(run).toMatchObject({ agentId: "scout", callerAgentId: "pilot@ridge", status: "working", origin: { roomId: room.split("/").at(-1) + "@ridge" } });
    const detail = await desktop.request(relayed + "/" + run.id);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ id: run.id, canStop: true });
    const stopped = await desktop.request(relayed + "/" + run.id + "/stop", { method: "POST" });
    expect(await stopped.json()).toEqual({ status: "stopped" });
    await eventually(async () => expect((await texts()).at(-1)).toBe("Noted."));
    await release();
  } finally {
    await linked.close();
  }
}, 60_000);

const porter = "porter@orchard-desktop";

/** A room of the hub with its pilot and a borrowed porter whose frames the test writes and answers. */
async function porterRoom(answer?: (frame: { op: string; [key: string]: unknown }) => unknown) {
  const hub = await startDurableTestGateway({ multiUser: true, extraConfig: { rooms: { lendAgents: true } } });
  const { origin, key } = await deviceKey(hub, "alice");
  const connect = () => roomDevice(origin, "porter", key, { agentMentions: true, answer });
  let device = await connect();
  const creation = await hub.request("alice", "/api/rooms", json("POST", { name: "Ledger", agentIds: ["pilot"] }));
  const room = "/api/rooms/" + (await creation.json() as { id: string }).id;
  const roomId = room.split("/").at(-1)!;
  for (const user of ["bob", "carol"] as const) {
    expect((await hub.request("alice", room + "/members", json("POST", { userId: hub.accountId(user), mode: "write" }))).status).toBe(200);
  }
  expect((await hub.request("alice", room + "/agents", json("POST", { agentId: porter }))).status).toBe(200);
  const member = { roomId, agent: "porter", generation: 1 };
  await device.request({ op: "room_ready", ...member, seq: 0 });
  let sends = 0;
  const items = async () => (await (await hub.request("alice", room + "/feed")).json() as FeedWindow).items;
  return {
    hub, room, roomId, member, items,
    say: async (user: "alice" | "bob" | "carol", message: string) => expect((await hub.request(user, room + "/messages",
      json("POST", { clientSendId: "send-" + ++sends, message }))).status).toBe(200),
    runs: async () => (await (await hub.request("alice", room + "/agent-runs")).json()).items,
    request: (frame: { op: string; [key: string]: unknown }) => device.request({ ...member, ...frame }),
    disconnect: () => device.close(),
    async reconnect() {
      device = await connect();
      await device.request({ op: "room_ready", ...member, seq: (await items()).length });
    },
    close: async () => { device.close(); await hub.close(); },
  };
}

it("takes the starter of a borrowed agent's turn from the room log, not from the order that its gateway sends", async () => {
  const linked = await porterRoom();
  const { hub, request, say, runs } = linked;
  try {
    await say("bob", "@porter one.");
    await say("carol", "@porter two.");
    await request({ op: "room_status", mentions: [{ messageId: "r_1", state: "working" }, { messageId: "r_2", state: "working" }] });
    hub.script("Checked.");
    await request({
      op: "room_append", producerId: "answer", author: { id: "porter", name: "porter" }, text: "@pilot check the shed.",
      metadata: { kind: "agent", agentId: "porter", replyTo: ["r_2", "r_1"] },
    });
    await eventually(async () => expect(await runs()).toMatchObject([{ agentId: "pilot", origin: { user: { name: "bob" } } }]));
  } finally {
    await linked.close();
  }
}, 40_000);

it("stops a member's run of a borrowed agent while its gateway is offline, and tells it after the reconnection", async () => {
  const stops: unknown[] = [];
  const linked = await porterRoom((frame) => {
    if (frame.op === "room_run") return { runId: "1-1", items: [], live: null };
    if (frame.op === "room_stop") { stops.push(frame.runId); return { status: "stopped" }; }
  });
  const { hub, room, request, say, items } = linked;
  try {
    await say("bob", "@porter count.");
    await request({ op: "room_status", run: { runId: "1-1", messageId: "r_1", startedBy: { id: "porter", name: "porter" } },
      mentions: [{ messageId: "r_1", state: "working" }] });
    await eventually(async () => expect((await items())[0]).toMatchObject({ mentions: [{ live: { runId: "1-1" } }] }));
    linked.disconnect();
    await eventually(async () => expect((await items())[0]).toMatchObject({ mentions: [{ live: { offline: true } }] }));
    const stopped = await hub.request("bob", `${room}/agents/${encodeURIComponent(porter)}/stop`, json("POST", { runId: "1-1" }));
    expect([stopped.status, await stopped.json()]).toEqual([200, { status: "stopped" }]);
    expect((await items())[0]).toMatchObject({ mentions: [{ state: "ended" }] });
    await linked.reconnect();
    await eventually(async () => expect(stops).toEqual(["1-1"]));
  } finally {
    await linked.close();
  }
}, 40_000);

it("stops a borrowed turn that started while its link was down, and asks again until the stop is taken", async () => {
  vi.stubEnv("MAGE_LINKED_RUN_OFFLINE_MS", "8000");
  const stops: unknown[] = [];
  const linked = await porterRoom((frame) => {
    // The turn is live over there, and its ID and message never reached the host.
    if (frame.op === "room_run") return { runId: "7-7", items: [], live: null };
    if (frame.op === "room_cancel_mention") return "conflict";
    if (frame.op === "room_stop") return { status: stops.push(frame.runId) === 1 ? "already_finished" : "stopped" };
  });
  const { hub, room, request, say, runs } = linked;
  try {
    hub.script("@porter check.");
    await say("bob", "@pilot go.");
    await eventually(async () => expect((await linked.items())[1]).toMatchObject({ mentions: [{ agentId: porter }] }));
    await request({ op: "room_status", mentions: [{ messageId: "r_2", state: "working" }] });
    await eventually(async () => expect(await runs()).toMatchObject([{ agentId: porter, status: "working" }]));
    const [run] = await runs();
    linked.disconnect();
    await eventually(async () => expect(await runs()).toMatchObject([{ offlineSince: expect.any(Number) }]));
    expect(await (await hub.request("bob", `${room}/agent-runs/${run.id}/stop`, { method: "POST" })).json()).toEqual({ status: "stopped" });
    await linked.reconnect();
    await eventually(async () => expect(stops).toEqual(["7-7", "7-7"]));
  } finally {
    await linked.close();
    vi.unstubAllEnvs();
  }
}, 40_000);

it.each([
  ["the room", (room: string) => room + "/agent-runs/"],
  ["the agent", () => "/api/agents/pilot/agent-runs/"],
])("does not send a run of %s route to a member who is removed while its steps load", async (_route, detailPath) => {
  let asked: (() => void) | undefined;
  let release!: () => void;
  const loading = new Promise<void>((resolve) => { asked = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  const linked = await porterRoom(async (frame) => {
    if (frame.op !== "room_detail") return;
    asked!();
    await released;
    return { reasoning: [], toolCalls: [] };
  });
  const { hub, room, request, say, items, runs } = linked;
  try {
    hub.script("@porter check.", "Noted.");
    await say("bob", "@pilot go.");
    await eventually(async () => expect((await items())[1]).toMatchObject({ mentions: [{ agentId: porter }] }));
    await request({
      op: "room_append", producerId: "answer", author: { id: "porter", name: "porter" }, text: "Checked.",
      metadata: { kind: "agent", agentId: "porter", replyTo: ["r_2"], ref: { conversationId: 1, answerId: 2 } },
    });
    await eventually(async () => expect(await runs()).toMatchObject([{ status: "done" }]));
    const [run] = await runs();
    const detail = hub.request("bob", detailPath(room) + run.id);
    await loading;
    expect((await hub.request("alice", `${room}/members/${hub.accountId("bob")}`, { method: "DELETE" })).ok).toBe(true);
    release();
    expect((await detail).status).toBe(404);
  } finally {
    release();
    await linked.close();
  }
}, 40_000);

it("keeps a mention that reached a connected borrowed agent when the gateway stops before its run is stored", async () => {
  const linked = await porterRoom();
  const { hub, say, items, runs } = linked;
  const { AgentRunsService } = await import("../durable/agent-runs.js");
  const stop = vi.spyOn(AgentRunsService.prototype, "insertRoomRun").mockImplementation(() => { throw new Error("Stopped."); });
  try {
    hub.script("@porter check.");
    await say("bob", "@pilot go.");
    await eventually(async () => expect(stop).toHaveBeenCalled());
    linked.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 500));
    stop.mockRestore();
    // Any room event makes the gateway look at its open mentions again.
    await say("carol", "Morning.");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await items())[1]).toMatchObject({ mentions: [{ agentId: porter, state: "received" }] });
    await linked.reconnect();
    await linked.request({ op: "room_status", mentions: [{ messageId: "r_2", state: "working" }] });
    await eventually(async () => expect(await runs()).toMatchObject([{ agentId: porter, status: "working" }]));
  } finally {
    stop.mockRestore();
    await linked.close();
  }
}, 40_000);

it("ignores a repeated silent answer of a borrowed agent, so that it cannot finish a later run", async () => {
  const linked = await porterRoom();
  const { request, say, items } = linked;
  const silent = () => request({
    op: "room_append", producerId: "quiet", author: { id: "porter", name: "porter" }, text: "NO_REPLY",
    metadata: { kind: "agent", agentId: "porter", replyTo: ["r_1"] },
  });
  try {
    await say("bob", "@porter one.");
    await request({ op: "room_status", mentions: [{ messageId: "r_1", state: "working" }] });
    await silent();
    await eventually(async () => expect((await items())[0]).toMatchObject({ mentions: [{ state: "replied" }] }));
    await say("bob", "@porter two.");
    await request({ op: "room_status", mentions: [{ messageId: "r_2", state: "working" }] });
    // The acknowledgment was lost, so the gateway of the agent sends the same answer again.
    expect(await silent()).toMatchObject({ kind: "result" });
    expect((await items())[1]).toMatchObject({ mentions: [{ agentId: porter, state: "working" }] });
  } finally {
    await linked.close();
  }
}, 40_000);

it("tells an agent that joined a borrowed turn who stopped it, while the gateway of that turn is offline", async () => {
  const linked = await porterRoom((frame) => {
    if (frame.op === "room_run") return { runId: "1-1", items: [], live: null };
    if (frame.op === "room_stop") return { status: "stopped" };
  });
  const { hub, room, request, say, items } = linked;
  try {
    await say("bob", "@porter count.");
    const run = { runId: "1-1", messageId: "r_1", startedBy: { id: "porter", name: "porter" } };
    await request({ op: "room_status", run, mentions: [{ messageId: "r_1", state: "working" }] });
    hub.script("@porter which shed?", "Noted.");
    await say("bob", "@pilot go.");
    await eventually(async () => expect((await items())[2]).toMatchObject({ mentions: [{ agentId: porter }] }));
    await request({ op: "room_status", run, mentions: [{ messageId: "r_3", state: "working" }] });
    await eventually(async () => expect((await items())[2]).toMatchObject({ mentions: [{ state: "working" }] }));
    linked.disconnect();
    await eventually(async () => expect((await items())[0]).toMatchObject({ mentions: [{ live: { offline: true } }] }));
    const stopped = await hub.request("bob", `${room}/agents/${encodeURIComponent(porter)}/stop`, json("POST", { runId: "1-1" }));
    expect(await stopped.json()).toEqual({ status: "stopped" });
    await eventually(async () => expect((await items())[2]).toMatchObject({ mentions: [{ state: "ended" }] }));
    await eventually(async () => expect(JSON.stringify(hub.requests.at(-1)!.messages)).toContain("- porter: stopped by bob"));
  } finally {
    await linked.close();
  }
}, 40_000);
