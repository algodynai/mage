import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { ChannelMessageInput, FeedWindow } from "@mage/shared";
import type { ScriptedFunction } from "../durable/faux.js";
import { call, startGateway, type Gateway, type User } from "../test-utils/projects-gateway.js";

// ALG-1271: the room seam of the issue's "Testing Decisions", with the setup of the open_loops_list and mention tests.
const model = { provider: "faux", model: "fixture" };
const start = (options: Parameters<typeof startGateway>[0] = {}) =>
  startGateway({ additionalAgents: [{ id: "scout", name: "Scout", model, extraYaml: "toolDeferral: { enabled: false }" }], ...options });

async function api(gateway: Gateway, user: User, pathname: string, method = "GET", body?: object) {
  const response = await gateway.request(user, pathname, body ? { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { method });
  expect(response.ok, method + " " + pathname + " " + response.status).toBe(true);
  return response.json();
}

async function createRoom(gateway: Gateway, user: User = "local", agents = ["pilot"]) {
  const { id } = await api(gateway, user, "/api/chat-projects", "POST", { name: "Orchard room" }) as { id: string };
  for (const agentId of agents) await api(gateway, user, `/api/rooms/${id}/agents`, "POST", { agentId });
  return { id, path: "/api/rooms/" + id };
}

let sent = 0;
const post = (gateway: Gateway, user: User, path: string, message: string) =>
  api(gateway, user, path + "/messages", "POST", { clientSendId: "say-" + ++sent, message });

const settled = (gateway: Gateway, user: User, path: string) => vi.waitFor(async () => {
  const feed = await api(gateway, user, path + "/feed") as FeedWindow & { roomRuns: unknown[] };
  expect(feed.roomRuns).toEqual([]);
}, { timeout: 20_000 });

type Result = { isError: boolean; text: string };
/** The result of one tool call that any conversation got. */
const resultOf = (gateway: Gateway, id: string): Promise<Result> => vi.waitFor(() => {
  const message = gateway.requests.flatMap((request) => request.messages).find((item) => item.role === "toolResult" && item.toolCallId === id);
  if (message?.role !== "toolResult") throw new Error("Missing result " + id);
  return { isError: message.isError, text: message.content[0]?.type === "text" ? message.content[0].text : "" };
}, { timeout: 15_000 });

type Reply = Exclude<Awaited<ReturnType<ScriptedFunction>>, ScriptedFunction>;
/**
 * Answers each model request by a rule: the first rule whose `when` is part of the last message gives its next
 * answer. A tool answer gets `id`. Any other request, such as the turn of a woken Lead, gets "NO_REPLY".
 * Returns the tool names that each rule was offered.
 */
function play(gateway: Gateway, rules: { when: string; answers: (Reply | (() => Promise<Reply>))[] }[]) {
  const offered: Record<string, string[]> = {};
  const answer: ScriptedFunction = async (_model, _signal, request) => {
    const last = request.messages.at(-1)!;
    const key = JSON.stringify(last.role === "toolResult" ? [last.toolCallId, ...request.messages.filter(({ role }) => role === "user").slice(-1)] : last);
    const rule = rules.find(({ when, answers }) => answers.length && key.includes(when));
    if (!rule) return "NO_REPLY";
    offered[rule.when] ??= gateway.offeredTools(gateway.requests.indexOf(request)).filter((name) => name.startsWith("project_"));
    const next = rule.answers.shift()!;
    return typeof next === "function" ? next() : next;
  };
  gateway.script(...Array<ScriptedFunction>(30).fill(answer));
  return offered;
}

const send = (id: string, project: string, message: string) => ({ tool: "project_send", id, args: { project, message } });

/** One message of a person to pilot in a room, in which pilot makes these sends. Returns their results. */
async function roomTurn(gateway: Gateway, user: User, path: string, sends: ReturnType<typeof send>[]) {
  const word = "turn-" + ++sent;
  const offered = play(gateway, [{ when: word, answers: [...sends, "Done."] }]);
  await post(gateway, user, path, "@pilot " + word);
  const results = [] as Result[];
  for (const { id } of sends) results.push(await resultOf(gateway, id));
  await settled(gateway, user, path);
  return { results, offered: offered[word]! };
}

const createProject = async (gateway: Gateway, title: string, user: User = "local") =>
  (await call(gateway, "project_create", { title, lead: "pilot" }, { user })).json();

/** The messages of others in a project's chat, when its Lead is done. */
async function received(gateway: Gateway, project: { threadId: string }, user: User = "local") {
  return vi.waitFor(async () => {
    const feed = await (await gateway.request(user, `/api/agents/pilot/feed?thread=${project.threadId}`)).json() as FeedWindow;
    expect(feed.live).toBeFalsy();
    return feed.items.flatMap((item) => item.role === "user" ? [item.text] : []);
  }, { timeout: 10_000 });
}

const admins = async (gateway: Gateway) => {
  const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
  for (const user of ["alice", "bob"] as const) {
    getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run("admin", gateway.accountId(user));
  }
};

it("lets a room turn send to a project of the member who started it, and to no other, with no project text", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await admins(gateway);
    const orchard = await createProject(gateway, "Orchard", "alice");
    const kiln = await createProject(gateway, "Kiln", "bob");
    const room = await createRoom(gateway, "alice");

    // Only its owner can read this room, and project_history is not offered all the same.
    const alone = await roomTurn(gateway, "alice", room.path, [send("alone", "orchard", "Pick the pears.")]);
    expect(alone.offered).toEqual(["project_send"]);
    expect(JSON.parse(alone.results[0]!.text)).toEqual({
      status: "sent", project: { id: orchard.id, title: "Orchard" }, summary: "Pick the pears", link: orchard.link,
    });
    await vi.waitFor(async () => expect(await received(gateway, orchard, "alice")).toEqual(["Pick the pears."]));
    const chat = await (await gateway.request("alice", `/api/agents/pilot/feed?thread=${orchard.threadId}`)).json() as FeedWindow;
    expect(chat.items[0]).toMatchObject({ agent: { id: "pilot", for: "alice" } });

    await api(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    const bobs = await roomTurn(gateway, "bob", room.path, [send("bob-reaches", orchard.id, "Burn the pears."), send("bob-own", "Kiln", "Fire the pots.")]);
    expect(bobs.offered).toEqual(["project_send"]);
    expect(bobs.results[0]).toMatchObject({ isError: true, text: expect.stringContaining("Project not found") });
    expect(bobs.results[1]!.isError).toBe(false);
    const alices = await roomTurn(gateway, "alice", room.path, [send("alice-reaches", "Kiln", "Break the pots."), send("alice-still", "Orchard", "Trim the pears.")]);
    expect(alices.results[0]).toMatchObject({ isError: true, text: expect.stringContaining("Project not found") });
    // Bob in the room does not take away Alice's own send.
    expect(alices.results[1]!.isError, alices.results[1]!.text).toBe(false);
    await vi.waitFor(async () => expect(await received(gateway, orchard, "alice")).toEqual(["Pick the pears.", "Trim the pears."]));
    expect(await received(gateway, kiln, "bob")).toEqual(["Fire the pots."]);
  } finally {
    await gateway.close();
  }
}, 90_000);

const nothingNew = "An earlier call already sent this. Nothing new was sent.";
/** A project that scout leads, so that its Lead can mention pilot, the agent of the room. */
const scoutsProject = async (gateway: Gateway, title: string) =>
  (await call(gateway, "project_create", { title, lead: "scout" })).json();
const scoutReceived = async (gateway: Gateway, project: { threadId: string }) => {
  const feed = await (await gateway.request("local", `/api/agents/scout/feed?thread=${project.threadId}`)).json() as FeedWindow;
  return feed.items.flatMap((item) => item.role === "user" ? [item.text] : []);
};

it("stores one send for each message of a person, also when a post of the Lead joins the turn", async () => {
  const gateway = await start();
  try {
    const orchard = await scoutsProject(gateway, "Orchard");
    const room = await createRoom(gateway);
    play(gateway, [
      { when: "Relay it.", answers: [send("first", "Orchard", "Pick the pears."), async () => {
        await resultOf(gateway, "post");
        return send("second", "Orchard", "Pick the plums too.");
      }, "Done."] },
      { when: "Pick the pears.", answers: [{ tool: "room_post", id: "post", args: { room_id: room.id, text: "@pilot also the plums?" } }, "Posted."] },
    ]);
    await post(gateway, "local", room.path, "@pilot Relay it.");
    expect((await resultOf(gateway, "first")).isError).toBe(false);
    expect(JSON.parse((await resultOf(gateway, "second")).text)).toEqual({
      project: { id: orchard.id, title: "Orchard" }, link: orchard.link, duplicate: true, note: nothingNew,
    });
    await settled(gateway, "local", room.path);
    expect(await scoutReceived(gateway, orchard)).toEqual(["Pick the pears."]);

    // The next message of the person starts a new send.
    const next = await roomTurn(gateway, "local", room.path, [send("next", "Orchard", "Pick the plums too.")]);
    expect(JSON.parse(next.results[0]!.text)).toMatchObject({ status: "sent" });
  } finally {
    await gateway.close();
  }
}, 90_000);

const noPerson = "In a room, project_send works only in a turn that a message of a person started.";

it("refuses an agent that a post of a woken Lead started, and allows it after a message of a person", async () => {
  const gateway = await start();
  try {
    await scoutsProject(gateway, "Orchard");
    const kiln = await createProject(gateway, "Kiln");
    const room = await createRoom(gateway);
    play(gateway, [
      { when: "Start the relay.", answers: [{ tool: "project_send", id: "from-main", args: { project: "Orchard", message: "Tell the room." } }, "Done."] },
      { when: "Tell the room.", answers: [
        { tool: "project_send", id: "from-lead", args: { project: "Kiln", message: "Fire the pots." } },
        { tool: "room_post", id: "post", args: { room_id: room.id, text: "@pilot pass it to the kiln." } }, "Posted.",
      ] },
      { when: "pass it to the kiln.", answers: [send("from-post", "Kiln", "Fire the pots."), "Refused."] },
    ]);
    expect((await gateway.send("local", "Start the relay.", { clientSendId: "relay" })).status).toBe(202);
    expect(await resultOf(gateway, "from-lead")).toMatchObject({ isError: true, text: expect.stringContaining("This turn has automatic input") });
    expect(await resultOf(gateway, "from-post")).toMatchObject({ isError: true, text: expect.stringContaining(noPerson) });
    await settled(gateway, "local", room.path);
    expect(await received(gateway, kiln)).toEqual([]);

    const own = await roomTurn(gateway, "local", room.path, [send("own", "Kiln", "Fire the pots.")]);
    expect(own.results[0]!.isError).toBe(false);
    await vi.waitFor(async () => expect(await received(gateway, kiln)).toEqual(["Fire the pots."]));
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives no second send in the automatic turn after the answer of a second agent", async () => {
  const gateway = await start();
  try {
    const orchard = await createProject(gateway, "Orchard");
    const room = await createRoom(gateway, "local", ["pilot", "scout"]);
    play(gateway, [
      { when: "are done.", answers: [send("resumed", "Orchard", "Pick the plums."), "Finished."] },
      { when: "what grows?", answers: ["Plums."] },
      { when: "Ask around.", answers: [send("first", "Orchard", "Pick the pears."), "@scout what grows?"] },
    ]);
    await post(gateway, "local", room.path, "@pilot Ask around.");
    expect((await resultOf(gateway, "first")).isError).toBe(false);
    expect(JSON.parse((await resultOf(gateway, "resumed")).text)).toMatchObject({ duplicate: true, note: nothingNew });
    await settled(gateway, "local", room.path);
    expect(await received(gateway, orchard)).toEqual(["Pick the pears."]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("sends each first message of two rooms and of two threads", async () => {
  const gateway = await start();
  try {
    const orchard = await createProject(gateway, "Orchard");
    const rooms = [await createRoom(gateway), await createRoom(gateway)];
    const places = rooms.map(({ path }) => path);
    for (let index = 0; index < 2; index++) {
      const { id } = await api(gateway, "local", rooms[0]!.path + "/threads", "POST", {}) as { id: string };
      places.push(rooms[0]!.path + "/threads/" + id);
    }
    for (const [index, path] of places.entries()) {
      const { results } = await roomTurn(gateway, "local", path, [send("place-" + index, "Orchard", `Row ${index}.`)]);
      expect(JSON.parse(results[0]!.text)).toMatchObject({ status: "sent" });
    }
    await vi.waitFor(async () => expect(await received(gateway, orchard)).toEqual(["Row 0.", "Row 1.", "Row 2.", "Row 3."]));
  } finally {
    await gateway.close();
  }
}, 90_000);

it("refuses a room turn that a channel started", async () => {
  let inputs!: import("@mage/shared").ExtensionContext;
  const gateway = await start({ startChannels(context) {
    inputs = context;
    context.registerChannelVerifier?.("slack", () => true);
    context.registerChannelPlaceVerifier?.("slack", () => true);
    context.registerChannelOwnerResolver?.("slack", () => "local");
    context.registerDeliverySink("slack", async () => ({ receipt: "receipt" }));
  } });
  try {
    const orchard = await createProject(gateway, "Orchard");
    const room = await createRoom(gateway);
    await api(gateway, "local", room.path + "/channels", "PUT", { surface: "slack", workspace: "T-orchard", channelId: "C-planning" });
    play(gateway, [{ when: "From the channel.", answers: [send("channel", "Orchard", "Pick the pears."), "Done."] }]);
    const mention: ChannelMessageInput = {
      kind: "channel", agentId: "pilot", surface: "slack", requestId: "in-room", mentioned: true, text: "From the channel.",
      actor: { surface: "slack", team: "T-orchard", id: "U-morgan", name: "Morgan" },
      message: { id: "1700000000.000300", timestamp: Date.now() + 1000 },
      route: { sink: "slack", destination: { channel: "C-planning" }, ingress: { surface: "slack", team: "T-orchard", botKey: "pilot", channel: "C-planning" } },
    };
    expect(await inputs.submitChannelInput!(mention)).toMatchObject({ status: "admitted" });
    expect(await resultOf(gateway, "channel")).toMatchObject({ isError: true, text: expect.stringContaining(noPerson) });
    expect(await received(gateway, orchard)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("refuses a room turn that a subagent report joined", async () => {
  const gateway = await start();
  try {
    const orchard = await createProject(gateway, "Orchard");
    const room = await createRoom(gateway);
    const inputs = gateway.contexts[0]!;
    play(gateway, [{ when: "Count the trees.", answers: [async () => {
      const target = inputs.resolveRoomReportTarget!("pilot", "local", { roomId: room.id });
      expect(await inputs.submitSubagentReport!({ agentId: "pilot", owner: "local", target, requestId: "tally", label: "Tally",
        runId: "sar_tally", status: "done", output: "Four trees.", text: "The tally is ready." })).toMatchObject({ status: "admitted" });
      return { tool: "session_history", id: "wait", args: { action: "list" } };
    }] }, { when: "The tally is ready.", answers: [send("after-report", "Orchard", "Pick the pears."), "Done."] },
    { when: "after-report", answers: ["Done."] }]);
    await post(gateway, "local", room.path, "@pilot Count the trees.");
    expect(await resultOf(gateway, "after-report")).toMatchObject({ isError: true, text: expect.stringContaining("This turn has automatic input") });
    expect(await received(gateway, orchard)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("offers neither tool to a job, an agent run or a shared channel", async () => {
  let inputs!: import("@mage/shared").ExtensionContext;
  const gateway = await start({ startChannels(context) {
    inputs = context;
    context.registerChannelVerifier?.("slack", () => true);
    context.registerChannelPlaceVerifier?.("slack", () => true);
    context.registerChannelOwnerResolver?.("slack", () => "local");
    context.registerDeliverySink("slack", async () => ({ receipt: "receipt" }));
  } });
  try {
    await createProject(gateway, "Orchard");
    /** The project tools of each model request that this input leads to. */
    const offeredTo = async (start: () => Promise<unknown>, marker: string) => {
      gateway.requests.length = 0;
      gateway.script(...Array<ScriptedFunction>(6).fill(async (_model, _signal, request) => {
        const last = request.messages.at(-1)!;
        return last.role !== "toolResult" && JSON.stringify(last).includes("Ask the scout.")
          ? { tool: "ask_agent", args: { action: "start", agent: "scout", message: "What grows?", mode: "sync" } } : "Done.";
      }));
      await start();
      return vi.waitFor(() => {
        const index = gateway.requests.findIndex((request) => JSON.stringify(request.messages.at(-1)).includes(marker));
        expect(index).toBeGreaterThanOrEqual(0);
        return gateway.offeredTools(index).filter((name) => name.startsWith("project_"));
      }, { timeout: 15_000 });
    };
    // The same request list shows the tools of a private chat.
    expect(await offeredTo(() => gateway.send("local", "Hello.", { clientSendId: "hello" }), "Hello.")).toEqual(expect.arrayContaining(["project_history", "project_send"]));
    expect(await offeredTo(() => inputs.runJobTick!({ agentId: "pilot", owner: "local", jobId: "beds", jobName: "Beds", tickTime: Date.now(), prompt: "Check the beds.", signal: new AbortController().signal }), "Check the beds.")).toEqual([]);
    expect(await offeredTo(() => gateway.send("local", "Ask the scout.", { clientSendId: "ask" }), "What grows?")).toEqual([]);
    expect(await offeredTo(() => inputs.submitChannelInput!({
      kind: "channel", agentId: "pilot", surface: "slack", requestId: "shared", mentioned: true, text: "In the channel.",
      actor: { surface: "slack", team: "T-orchard", id: "U-morgan", name: "Morgan" },
      message: { id: "1700000000.000100", timestamp: Date.now() },
      route: { sink: "slack", destination: { channel: "C-planning" }, ingress: { surface: "slack", team: "T-orchard", botKey: "pilot", channel: "C-planning" } },
    }), "In the channel.")).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives no server path in an error to a room, also when the member who started the turn can choose a folder", async () => {
  const gateway = await start();
  try {
    await createProject(gateway, "Orchard");
    const room = await createRoom(gateway);
    const registry = path.join(gateway.home, "extensions", "projects", "registry.json");
    await fs.rename(registry, registry + ".real");
    await fs.symlink(registry + ".real", registry);
    const { results } = await roomTurn(gateway, "local", room.path, [send("broken", "Orchard", "Pick the pears.")]);
    expect(results[0]!.isError).toBe(true);
    expect(results[0]!.text).toContain("Projects cannot do this now. Ask a superadmin for help.");
    expect(results[0]!.text).not.toContain(gateway.home);
  } finally {
    await gateway.close();
  }
}, 90_000);
