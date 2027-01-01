import type { ChannelMessageInput, ExtensionContext } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { runtimeFixture } from "../test-utils/durable-runtime.js";
import type { RuntimeMcp } from "@mage/shared";
import fs from "node:fs/promises";
import path from "node:path";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];
type Loop = { id: string; type: string; status: string; text: string; at: number; href: string; due?: string;
  agent: { id: string; name: string }; place: { kind: string; room?: { id: string; name: string }; thread?: { title: string } } };
type Result = { items: { type: string; status: string; agent: string; agentId: string; text: string; link: string; since?: string; age?: string;
  place: { kind: string; room?: string; thread?: string } }[]; total: number; remaining: number; note?: string;
  counts: Record<string, number>; missingGateways: string[]; questionCheck: boolean };

const json = (method: string, body: object) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function call(gateway: Gateway, user: User, pathname: string, method = "GET", body?: object) {
  const response = await gateway.request(user, pathname, body ? json(method, body) : { method });
  expect(response.ok, method + " " + pathname + " " + response.status).toBe(true);
  return response.json();
}

const list = async (gateway: Gateway, user: User = "local") =>
  (await call(gateway, user, "/api/me/open-loops")).items as Loop[];
const thread = async (gateway: Gateway, title: string, user: User = "local") =>
  (await call(gateway, user, "/api/agents/pilot/threads", "POST", { title })).id as string;
const post = (gateway: Gateway, key: string, question: string, user: User = "local", more: object = {}) =>
  call(gateway, user, "/api/me/open-loops/posts", "POST", { agent: "pilot", key, question, context: "", ...more });

const openLoops = async () => [(await import("../durable-mode/open-loops-extension.js")).openLoopsExtension];
const start = (options: Parameters<typeof startDurableTestGateway>[0] = {}) =>
  startDurableTestGateway({ fixtureExtensions: openLoops, ...options });

let sent = 0;
async function ask(gateway: Gateway, message: string, reply: string, threadId?: string, user: User = "local") {
  gateway.script(reply);
  const response = await gateway.send(user, message, { clientSendId: "ask-" + ++sent, ...(threadId && { sessionId: "thread:" + threadId }) });
  expect(response.status).toBe(202);
}

/** The last answer of the tool that a model request holds: the list, or the refusal text. */
function toolResult(gateway: Gateway) {
  const results = gateway.requests.at(-1)!.messages.filter(({ role }) => role === "toolResult") as
    { toolName: string; content: { type: string; text?: string }[] }[];
  const result = results.filter(({ toolName }) => toolName === "open_loops_list").at(-1);
  return result?.content.map(({ text }) => text ?? "").join("");
}
const parsed = (gateway: Gateway) => {
  const text = toolResult(gateway)!;
  expect(text.startsWith("{"), text).toBe(true);
  return JSON.parse(text) as Result;
};

/** The person asks in a private chat, and the model calls the tool. */
async function read(gateway: Gateway, args: Record<string, string | number> = {}, user: User = "local", threadId?: string) {
  gateway.script({ tool: "open_loops_list", args }, "Listed.");
  const response = await gateway.send(user, "What is open?", { clientSendId: "read-" + ++sent, ...(threadId && { sessionId: "thread:" + threadId }) });
  expect(response.status).toBe(202);
  return parsed(gateway);
}

const settledTexts = ({ items }: Result) => items.filter(({ type }) => type !== "run").map(({ text }) => text);
const rows = (items: Loop[]) => items.map(({ type, status, text }) => [type, status, text]);
const resultRows = ({ items }: Result) => items.map(({ type, status, text }) => [type, status, text]);

it("gives the list of the page, with names, links and ages", async () => {
  const gateway = await start({ extraConfig: { server: { baseUrl: "https://mage.example.test" } } });
  try {
    await list(gateway);
    const nursery = await thread(gateway, "Nursery");
    await ask(gateway, "Count the beds.", "Three beds.", nursery);
    await post(gateway, "gate", "Which gate opens?", "local", { due: "2027-03-01", source: { url: "https://example.test/ORC-1", title: "ORC-1" } });
    await post(gateway, "paint", "Paint is not here.", "local", { waiting: false });
    gateway.script({ tool: "topics_update", args: { action: "save", title: "Fence paint", note: "Paint is late." } }, "Saved.");
    expect((await gateway.send("local", "Note the fence.", { clientSendId: "fence", sessionId: "thread:" + nursery })).status).toBe(202);

    const result = await read(gateway);
    const page = await list(gateway);
    // The asking chat works while the tool reads, and has a new reply after the turn.
    const others = (all: string[][]) => all.filter(([, , text]) => text !== "What is open?" && text !== "Listed.");
    expect(others(resultRows(result))).toEqual(others(rows(page)));
    expect(resultRows(result)).toEqual([
      ["question", "waiting", "Which gate opens?"],
      ["reply", "new", "Saved."],
      ["run", "working", "What is open?"],
      ["loop", "quiet", "Paint is not here."],
      ["loop", "quiet", "Fence paint"],
    ]);
    expect(result.items[0]).toEqual({
      // The agent can withdraw its own question by this ID.
      id: page[0]!.id, type: "question", status: "waiting", agent: "pilot", agentId: "pilot", place: { kind: "none" }, text: "Which gate opens?",
      due: "2027-03-01", since: expect.any(String), age: "0 minutes", link: "https://mage.example.test/chat/pilot",
      source: { url: "https://example.test/ORC-1", title: "ORC-1" },
    });
    expect(result.items[1]).toMatchObject({ place: { kind: "thread", thread: "Nursery" }, link: "https://mage.example.test/chat/pilot?thread=" + nursery });
    expect(result).toMatchObject({ total: 5, remaining: 0, counts: { waiting: 1, new: 1, working: 1, quiet: 2 },
      missingGateways: [], questionCheck: false });
    expect(result.note).toBeUndefined();
  } finally {
    await gateway.close();
  }
}, 60_000);

const noPerson = "No person started this run, so it has no Open loops list. A person can ask again in a chat or a room.";
const listCall = { tool: "open_loops_list", args: {} };
const refused = (gateway: Gateway) => vi.waitFor(() => expect(toolResult(gateway)).toContain(noPerson), { timeout: 15_000 });
const tick = (jobId: string) => ({ agentId: "pilot", jobId, jobName: "Beds", tickTime: Date.now(), prompt: "What is open?" });

/** A gateway with the channel and job inputs of its extensions, and a shared channel that may run. */
async function withInputs(options: Parameters<typeof startDurableTestGateway>[0] = {}) {
  let inputs!: ExtensionContext;
  const gateway = await start({ ...options, startChannels(context) {
    inputs = context;
    context.registerChannelVerifier?.("slack", () => true);
    context.registerChannelPlaceVerifier?.("slack", () => true);
    context.registerChannelOwnerResolver?.("slack", () => "local");
    context.registerDeliverySink("slack", async () => ({ receipt: "receipt" }));
  } });
  return { gateway, inputs };
}

/** A new script also drops the earlier results, so each run proves its own refusal. */
function scriptRead(gateway: Gateway) {
  gateway.requests.length = 0;
  gateway.script(listCall, "Told.");
}

it("gives no list to a run that no person started", async () => {
  const { gateway, inputs } = await withInputs();
  try {
    await list(gateway);

    scriptRead(gateway);
    await inputs.submitWebhookInput!({ agentId: "pilot", owner: "local", name: "brief", requestId: "own", text: "What is open?" });
    await refused(gateway);

    scriptRead(gateway);
    await inputs.submitSubagentReport!({ agentId: "pilot", owner: "local", target: "main", requestId: "survey", label: "Survey",
      runId: "sar_survey", status: "done", output: "Four trees.", text: "The survey is ready." });
    await refused(gateway);

    const place = { surface: "slack", team: "T-orchard", botKey: "pilot", channel: "C-planning" } as const;
    const mention: ChannelMessageInput = {
      kind: "channel", agentId: "pilot", surface: "slack", requestId: "shared", mentioned: true, text: "What is open?",
      actor: { surface: "slack", team: "T-orchard", id: "U-morgan", name: "Morgan" },
      message: { id: "1700000000.000100", timestamp: Date.now() },
      route: { sink: "slack", destination: { channel: "C-planning" }, ingress: place },
    };
    scriptRead(gateway);
    expect(await inputs.submitChannelInput!(mention)).toMatchObject({ status: "admitted" });
    await refused(gateway);
    scriptRead(gateway);
    expect(await inputs.submitChannelInput!({ ...mention, kind: "dm", mentioned: false, requestId: "unpaired",
      message: { id: "1700000000.000200", timestamp: Date.now() },
      route: { ...mention.route, destination: { channel: "D-morgan" }, ingress: { ...place, channel: "D-morgan" } } })).toMatchObject({ status: "admitted" });
    await refused(gateway);

    const { createExtensionContext } = await import("../extensions/context.js");
    const { loadConfig } = await import("../config/index.js");
    const { token } = createExtensionContext(loadConfig()).mintToolToken!({ agentId: "pilot", sessionId: "scheduler:beds:1", runId: "1" });
    const script = await gateway.request("local", "/internal/tools", json("POST",
      { tool: "open_loops_list", args: {}, agentId: "pilot", agentToken: token, sessionId: "scheduler:beds:1", runId: "1" }));
    expect(JSON.stringify(await script.json())).toContain(noPerson);

    const { createPiExtensionTools } = await import("../sdk/pi/adapter.js");
    const { getAgent } = await import("../config/index.js");
    const { getExtensionRuntime } = await import("../extensions/registry.js");
    const { tools } = await createPiExtensionTools(getAgent("pilot")!, new Set(), {
      sessionId: "legacy", extensionRuntime: getExtensionRuntime(), abortSignal: new AbortController().signal, onEvent() {},
    } as never);
    await expect(tools.find(({ name }) => name === "open_loops_list")!.execute("call", {}, undefined)).rejects.toThrow(noPerson);
  } finally {
    await gateway.close();
  }
}, 60_000);

/** The asked run is not the last one to call the model. */
const refusedInAny = (gateway: Gateway) => vi.waitFor(() => expect(gateway.requests.flatMap(({ messages }) => messages)
  .filter((message) => message.role === "toolResult" && message.toolName === "open_loops_list")
  .map((message) => JSON.stringify(message.content)).join("")).toContain(noPerson), { timeout: 15_000 });

it("gives no list to a run that another agent asked for", async () => {
  const gateway = await start({ additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" } }] });
  try {
    await list(gateway);
    gateway.script({ tool: "ask_agent", args: { action: "start", agent: "scout", message: "What is open?", mode: "sync" } },
      listCall, "Scout told.", "Pilot told.");
    expect((await gateway.send("local", "Ask scout what is open.", { clientSendId: "ask-scout" })).status).toBe(202);
    await refusedInAny(gateway);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives no list to a team job, but the owner's list to a private job", async () => {
  const { gateway, inputs } = await withInputs({ multiUser: true });
  try {
    await list(gateway, "alice");
    await list(gateway, "bob");
    await post(gateway, "gate", "Which gate opens?", "alice");
    await post(gateway, "roof", "Is the roof dry?", "bob");

    scriptRead(gateway);
    await inputs.runJobTick!({ ...tick("team"), team: true, signal: new AbortController().signal });
    await refused(gateway);

    scriptRead(gateway);
    await inputs.submitWebhookInput!({ agentId: "pilot", team: true, name: "brief", requestId: "team", text: "What is open?" });
    await refused(gateway);

    scriptRead(gateway);
    await inputs.runJobTick!({ ...tick("mine"), owner: gateway.accountId("alice"), signal: new AbortController().signal });
    expect(settledTexts(parsed(gateway))).toEqual(["Which gate opens?"]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives the list to the private job of a single-user gateway", async () => {
  const { gateway, inputs } = await withInputs();
  try {
    await list(gateway);
    await post(gateway, "gate", "Which gate opens?");
    scriptRead(gateway);
    await inputs.runJobTick!({ ...tick("mine"), owner: "local", signal: new AbortController().signal });
    expect(settledTexts(parsed(gateway))).toEqual(["Which gate opens?"]);
  } finally {
    await gateway.close();
  }
}, 60_000);

async function createRoom(gateway: Gateway, user: User = "local") {
  const { id } = await call(gateway, user, "/api/chat-projects", "POST", { name: "Orchard" }) as { id: string };
  await call(gateway, user, `/api/rooms/${id}/agents`, "POST", { agentId: "pilot" });
  return { id, path: "/api/rooms/" + id };
}

async function say(gateway: Gateway, path: string, message: string, user: User) {
  await call(gateway, user, path + "/messages", "POST", { clientSendId: "say-" + ++sent, message });
}

/** One message to the agent of a room, and its reply. */
async function turn(gateway: Gateway, path: string, reply: string, user: User, ...before: Parameters<Gateway["script"]>) {
  gateway.requests.length = 0;
  gateway.script(...before, reply);
  await say(gateway, path, "@pilot Go on.", user);
  await vi.waitFor(async () => {
    const feed = await call(gateway, user, path + "/feed");
    expect(feed.items.at(-1)).toMatchObject({ text: reply });
    expect(feed.roomRuns).toEqual([]);
  }, { timeout: 15_000 });
}

/** A member asks in the room, and the model calls the tool. */
async function readInRoom(gateway: Gateway, path: string, user: User, args: Record<string, string | number> = {}) {
  await turn(gateway, path, "Listed " + ++sent + ".", user, { tool: "open_loops_list", args });
  return parsed(gateway);
}

const sharedNote = "Other people can read this room, so this list holds only the items of this room. Private items are left out.";
const sorted = (texts: string[]) => [...texts].sort();

/** A private posted item and memory loop, then a memory loop of the room. */
async function privateAndRoomItems(gateway: Gateway, user: User) {
  await list(gateway, user);
  await post(gateway, "gate", "Which gate opens?", user);
  gateway.script({ tool: "topics_update", args: { action: "save", title: "Private fence", note: "Paint is late." } }, "Saved.");
  expect((await gateway.send(user, "Note the fence.", { clientSendId: "fence-" + ++sent })).status).toBe(202);
  const room = await createRoom(gateway, user);
  await turn(gateway, room.path, "Noted the shed.", user,
    { tool: "topics_update", args: { action: "save", title: "Shed roof", note: "The roof leaks." } });
  return room;
}

const everything = ["Noted the shed.", "Private fence", "Saved.", "Shed roof", "Which gate opens?"];
const roomOnly = ["Shed roof"];
const listed = (result: Result) => sorted(result.items.filter(({ type }) => type !== "run").map(({ text }) => text));

it("gives the full list in a room with one person, and only the room once others can read it", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await list(gateway, "bob");
    const room = await privateAndRoomItems(gateway, "alice");
    await call(gateway, "alice", room.path + "/read", "PUT", { seq: 0 });

    const alone = await readInRoom(gateway, room.path, "alice", { person: gateway.accountId("bob"), agent: "scout" });
    expect(listed(alone)).toEqual(sorted(everything));
    expect(alone.note).toBeUndefined();

    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    await post(gateway, "roof", "Is the roof dry?", "bob");
    const shared = await readInRoom(gateway, room.path, "alice");
    // The reply of the last turn in the room is an item of the room too.
    expect(listed(shared)).toEqual([expect.stringMatching(/^Listed /), ...roomOnly]);
    expect(shared).toMatchObject({ note: sharedNote, total: shared.items.length, missingGateways: [] });
    expect(shared.items.every(({ place }) => place.kind === "room" || place.kind === "memory")).toBe(true);

    // Bob starts the run: his own list, cut to the room.
    const bobs = await readInRoom(gateway, room.path, "bob");
    expect(listed(bobs)).toContain("Shed roof");
    expect(listed(bobs)).not.toContain("Is the roof dry?");

    // In his private chat, an argument cannot choose another person.
    const own = await read(gateway, { person: gateway.accountId("alice"), agent: "pilot" }, "bob");
    expect(listed(own)).toContain("Is the roof dry?");
    expect(listed(own)).not.toContain("Which gate opens?");
  } finally {
    await gateway.close();
  }
}, 90_000);

it("counts a room that is shared with everyone as read by others", async () => {
  const gateway = await start({ multiUser: true });
  try {
    const room = await privateAndRoomItems(gateway, "alice");
    await call(gateway, "alice", room.path + "/sharing", "PATCH", { shares: [{ kind: "all", mode: "read" }] });
    const result = await readInRoom(gateway, room.path, "alice");
    expect(listed(result)).not.toContain("Which gate opens?");
    expect(listed(result)).not.toContain("Private fence");
    expect(listed(result)).toContain("Shed roof");
    expect(result.note).toBe(sharedNote);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("counts a connected channel as other people, also on a single-user gateway", async () => {
  const { gateway } = await withInputs();
  try {
    const room = await privateAndRoomItems(gateway, "local");
    expect(listed(await readInRoom(gateway, room.path, "local"))).toContain("Which gate opens?");
    await call(gateway, "local", room.path + "/channels", "PUT", { surface: "slack", workspace: "T-orchard", channelId: "C-planning" });
    const result = await readInRoom(gateway, room.path, "local");
    expect(listed(result)).not.toContain("Which gate opens?");
    expect(listed(result)).not.toContain("Private fence");
    expect(listed(result)).toContain("Shed roof");
    expect(result.note).toBe(sharedNote);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("cuts a long list, and gives the rest with offset", async () => {
  const gateway = await start();
  try {
    await list(gateway);
    for (let number = 1; number <= 52; number++) await post(gateway, "bed-" + number, "Is bed " + number + " dry?");
    const first = await read(gateway);
    expect(first.items).toHaveLength(50);
    // The asking chat is one item more.
    expect(first).toMatchObject({ total: 53, remaining: 3, counts: { waiting: 52, new: 0, working: 1, quiet: 0 },
      note: "3 more items remain. Call open_loops_list with offset 50 to read them." });
    const rest = await read(gateway, { offset: 50 });
    expect(rest.items.map(({ text }) => text)).toEqual(["Is bed 51 dry?", "Is bed 52 dry?", "What is open?"]);
    expect(rest).toMatchObject({ total: 53, remaining: 0 });
    expect(rest.note).toBeUndefined();
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives a person below the CLI runtime level the same agents as the page", async () => {
  const gateway = await start({
    multiUser: true,
    fixtureExtensions: async () => [...await openLoops(),
      runtimeFixture(async () => ({ text: "Fixture reply" }), { singleUserOnly: true })],
    additionalAgents: [{ id: "crane", model: { provider: "faux", model: "fixture" }, extraYaml: "sdk: echo\n" }],
  });
  const level = (value: string) =>
    fs.writeFile(path.join(gateway.home, "cli-runtimes.json"), JSON.stringify({ level: value, acceptances: [] }));
  try {
    await level("anyone");
    await list(gateway, "bob");
    await call(gateway, "bob", "/api/me/open-loops/posts", "POST", { agent: "crane", key: "roof", question: "Is the roof dry?", context: "" });
    await post(gateway, "gate", "Which gate opens?", "bob");
    expect(settledTexts(await read(gateway, {}, "bob"))).toEqual(["Is the roof dry?", "Which gate opens?"]);
    await level("superadmin");
    expect((await list(gateway, "bob")).map(({ text }) => text)).not.toContain("Is the roof dry?");
    expect((await read(gateway, {}, "bob")).items.map(({ agent }) => agent)).not.toContain("crane");
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives a person who does not use continuous sessions the message of the post tool", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await list(gateway, "alice");
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("carol"), mode: "write" });
    await turn(gateway, room.path, "Told.", "carol", listCall);
    expect(toolResult(gateway)).toContain("This person does not use Open loops.");
  } finally {
    await gateway.close();
  }
}, 90_000);

it("reads the list from a CLI runtime through the runtime tool server", async () => {
  let answer = "";
  const gateway = await start({ extraYaml: "sdk: echo", fixtureExtensions: async () => [...await openLoops(),
    runtimeFixture(async ({ host, onEvent, onHistoryEvent }) => {
      const mcp: RuntimeMcp = (await host.mcp!())!;
      const response = await fetch(mcp.url, {
        method: "POST", headers: { authorization: `Bearer ${mcp.token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "open_loops_list", arguments: {} } }),
      });
      answer = (await response.json() as { result: { content: { text: string }[] } }).result.content[0]!.text;
      onEvent({ type: "text", data: "Listed." });
      onHistoryEvent({ type: "assistant_text", text: "Listed.", timestamp: Date.now() });
      return { text: "Listed." };
    })] });
  try {
    await list(gateway);
    await post(gateway, "gate", "Which gate opens?");
    expect((await gateway.send("local", "What is open?", { clientSendId: "cli" })).status).toBe(202);
    await vi.waitFor(() => expect(answer).toContain("Which gate opens?"));
    expect(settledTexts(JSON.parse(answer) as Result)).toEqual(["Which gate opens?"]);
  } finally {
    await gateway.close();
  }
}, 60_000);

const place = { surface: "slack", team: "T-orchard", botKey: "pilot", channel: "C-planning" } as const;
const channelMessage = (requestId: string) => ({
  agentId: "pilot", surface: "slack" as const, requestId, text: "What is open?",
  actor: { surface: "slack" as const, team: "T-orchard", id: "U-morgan", name: "Morgan" },
  route: { sink: "slack", destination: { channel: "C-planning" }, ingress: place },
});

it("gives the list of the owner to a paired direct message, and none to a room run from a channel or to an extension input", async () => {
  const { gateway, inputs } = await withInputs();
  try {
    await list(gateway);
    await post(gateway, "gate", "Which gate opens?");

    scriptRead(gateway);
    expect(await inputs.submitChannelInput!({ ...channelMessage("direct"), owner: "local" })).toMatchObject({ status: "admitted" });
    await vi.waitFor(() => expect(settledTexts(parsed(gateway))).toEqual(["Which gate opens?"]));

    scriptRead(gateway);
    await inputs.submitExtensionInput!({ agentId: "pilot", owner: "local", target: "main", requestId: "survey", label: "Survey", text: "The survey is ready." });
    await refused(gateway);

    const room = await createRoom(gateway);
    await call(gateway, "local", room.path + "/channels", "PUT", { surface: "slack", workspace: "T-orchard", channelId: "C-planning" });
    scriptRead(gateway);
    expect(await inputs.submitChannelInput!({ ...channelMessage("in-room"), kind: "channel", mentioned: true,
      message: { id: "1700000000.000300", timestamp: Date.now() + 1000 } })).toMatchObject({ status: "admitted" });
    await refused(gateway);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives the list of the member who started a chain of agent mentions, also in a room thread", async () => {
  const gateway = await start({ multiUser: true, additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" } }] });
  try {
    await list(gateway, "alice");
    await post(gateway, "gate", "Which gate opens?", "alice");
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", room.path + "/agents", "POST", { agentId: "scout" });
    const thread = (await call(gateway, "alice", room.path + "/threads", "POST", {})).id as string;
    gateway.requests.length = 0;
    gateway.script("@scout What is open?", listCall, "Scout told.");
    await say(gateway, room.path + "/threads/" + thread, "@pilot Ask scout.", "alice");
    await vi.waitFor(() => expect(settledTexts(parsed(gateway))).toContain("Which gate opens?"), { timeout: 15_000 });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives no list to a room turn that includes a subagent report", async () => {
  const { gateway, inputs } = await withInputs();
  try {
    await list(gateway);
    await post(gateway, "gate", "Which gate opens?");
    const room = await createRoom(gateway);
    await turn(gateway, room.path, "Ready.", "local");
    scriptRead(gateway);
    const target = inputs.resolveRoomReportTarget!("pilot", "local", { roomId: room.id });
    expect(await inputs.submitSubagentReport!({ agentId: "pilot", owner: "local", target, requestId: "tally", label: "Tally",
      runId: "sar_tally", status: "done", output: "Four trees.", text: "The tally is ready." })).toMatchObject({ status: "admitted" });
    await refused(gateway);
  } finally {
    await gateway.close();
  }
}, 60_000);

// ALG-1248: the seams of the "Testing Decisions" of the issue.
type MemoryItem = { id?: string; note?: string; waitsOn?: string; job?: string; agentId: string; text: string; status: string };

it("gives the ID and the note of each own memory loop, and neither for a loop of another agent", async () => {
  const gateway = await start({ additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" } }] });
  try {
    await list(gateway);
    const save = (title: string, note: string, more: object = {}) =>
      ({ tool: "topics_update", args: { action: "save", title, note, ...more } });
    gateway.script(save("Gate choice", "Two gates.", { waitsOn: "user", question: "Which gate?" }),
      save("Fence paint", "Paint is late."), "Saved.");
    expect((await gateway.send("local", "Note these.", { clientSendId: "note-own" })).status).toBe(202);
    gateway.script(save("Bed count", "Three beds."), "Counted.");
    await call(gateway, "local", "/api/agents/scout/messages", "POST", { message: "Note the beds.", clientSendId: "note-scout" });
    await vi.waitFor(async () => expect((await list(gateway)).map(({ text }) => text)).toContain("Bed count"), { timeout: 15_000 });

    const page = await list(gateway);
    const id = (text: string) => page.find((item) => item.text === text)!.id;
    const result = await read(gateway) as unknown as { items: MemoryItem[] };
    const fields = (text: string) => {
      const item = result.items.find((item) => item.text === text)!;
      return { id: item.id, note: item.note, waitsOn: item.waitsOn, job: item.job };
    };
    expect(fields("Which gate?")).toEqual({ id: id("Which gate?"), note: "Two gates.", waitsOn: "user", job: undefined });
    expect(fields("Fence paint")).toEqual({ id: id("Fence paint"), note: "Paint is late.", waitsOn: undefined, job: undefined });
    expect(fields("Bed count")).toEqual({ id: undefined, note: undefined, waitsOn: undefined, job: undefined });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("closes and tags in a private scheduled job, and refuses both in a team job", async () => {
  const { gateway, inputs } = await withInputs({ multiUser: true, fauxLimits: { contextWindow: 200_000, maxTokens: 8_000 } });
  try {
    await list(gateway, "alice");
    const save = (title: string) => ({ tool: "topics_update", args: { action: "save", title, note: title + " note." } });
    gateway.script(save("Gate choice"), save("Fence paint"), "Saved.");
    expect((await gateway.send("alice", "Note these.", { clientSendId: "note-job" })).status).toBe(202);
    const page = await list(gateway, "alice");
    const id = (text: string) => page.find((item) => item.text === text)!.id;

    /** One job run with a tag and a close. Returns the text of both results. */
    const jobRun = async (jobId: string, more: { team: true } | { owner: string }) => {
      gateway.requests.length = 0;
      gateway.script({ tool: "tool_search", args: { query: "open_loops_withdraw open_loops_tag", limit: 5 } },
        { tool: "open_loops_tag", args: { id: id("Gate choice"), waitsOn: "user", question: "Which gate?" }, id: jobId + "-tag" },
        { tool: "open_loops_withdraw", args: { id: id("Fence paint"), reason: "Painted." }, id: jobId + "-close" }, "Told.");
      await inputs.runJobTick!({ ...tick(jobId), ...more, signal: new AbortController().signal });
      return vi.waitFor(() => [jobId + "-tag", jobId + "-close"].map((callId) => {
        const message = gateway.requests.flatMap(({ messages }) => messages)
          .find((item) => item.role === "toolResult" && item.toolCallId === callId) as { content: { text?: string }[] } | undefined;
        expect(message).toBeDefined();
        return message!.content.map(({ text }) => text ?? "").join("");
      }), { timeout: 15_000 });
    };

    const refusal = "<harness>\n[error] No item has this id.\n</harness>";
    expect(await jobRun("team", { team: true })).toEqual([refusal, refusal]);
    expect(rows(await list(gateway, "alice")).filter(([type]) => type === "loop"))
      .toEqual([["loop", "quiet", "Gate choice"], ["loop", "quiet", "Fence paint"]]);

    expect(await jobRun("mine", { owner: gateway.accountId("alice") })).toEqual(['{"status":"tagged"}', '{"status":"withdrawn"}']);
    expect(rows(await list(gateway, "alice")).filter(([type]) => type === "loop"))
      .toEqual([["loop", "waiting", "Which gate?"]]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("shows a posted question that holds a block as text in its row", async () => {
  const gateway = await start();
  try {
    await post(gateway, "beds", 'Which bed?\n\n```openui-lang\nroot = Compare([{name: "Raised bed"}], [{point: "Drainage", values: ["good: fast"]}])\n```');
    expect((await list(gateway)).map(({ text }) => text)).toEqual(["Which bed?"]);
  } finally {
    await gateway.close();
  }
}, 30_000);
