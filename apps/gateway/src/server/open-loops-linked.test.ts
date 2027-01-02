import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vitest";
import type { ExtensionContext } from "@mage/shared";
import { bindExtensionContext } from "../extensions/context.js";
import { fixtureThreadOwner } from "../test-utils/durable-gateway.js";
import { json, linkedGateways } from "../test-utils/linked-rooms.js";

type Linked = Awaited<ReturnType<typeof linkedGateways>>;
type Hub = Linked["hub"];
type Desktop = Linked["desktop"];
type Loop = { id: string; type: string; status: string; text: string; at: number; href: string; gateway?: string; key?: string;
  agent: { id: string; name: string; avatar?: string };
  place: { kind: string; opens?: string; room?: { id: string; name: string }; thread?: { id: string; title: string; hidden?: boolean } } };

/** The desktop asks `ridge`, a multi-user gateway, as the account of alice. */
const relay = "/api/relay/gateways/ridge";
const origin = { Origin: "http://localhost:3000" };
const write = (method: string, body: object): RequestInit => ({ ...json(method, body), headers: { "Content-Type": "application/json", ...origin } });

async function call(response: Promise<Response>) {
  const answer = await response;
  expect(answer.ok, answer.url + " " + answer.status + " " + (answer.ok ? "" : await answer.clone().text())).toBe(true);
  return answer.json();
}

const linkedLoops = async (desktop: Desktop) => (await call(desktop.request(relay + "/api/me/open-loops"))).items as Loop[];
const hubLoops = async (hub: Hub, user: "alice" | "bob" = "alice") =>
  (await call(hub.request(user, "/api/me/open-loops"))).items as Loop[];

const openLoops = async () => (await import("../durable-mode/open-loops-extension.js")).openLoopsExtension;
const post = (hub: Hub, body: object) => call(hub.request("alice", "/api/me/open-loops/posts", json("POST", body)));

async function hubThread(hub: Hub, title: string) {
  return (await call(hub.request("alice", "/api/agents/pilot/threads", json("POST", { title })))).id as string;
}

async function ask(hub: Hub, message: string, reply: string, threadId?: string) {
  hub.script(reply);
  const response = await hub.send("alice", message, { clientSendId: message.replace(/\W/g, "-"), ...(threadId && { sessionId: "thread:" + threadId }) });
  expect(response.status).toBe(202);
}

it("reads the list of a linked gateway with the names that this gateway knows", async () => {
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const linked = await linkedGateways({ irisYaml: "avatar: face.png", irisFiles: { "face.png": pixel } });
  const { hub, desktop } = linked;
  try {
    await hubLoops(hub);
    const nursery = await hubThread(hub, "Nursery");
    await ask(hub, "Count the beds.", "Three beds.", nursery);
    await ask(hub, "Check the pears.", "The pears are ripe.");
    await post(hub, { agent: "iris", key: "gate", question: "Which gate opens?", context: "Two gates are built." });
    hub.script({ tool: "topics_update", args: { action: "save", title: "Fence paint", note: "Paint is not here." } }, "Saved.");
    expect((await hub.send("alice", "Note the fence.", { clientSendId: "fence", sessionId: "thread:" + nursery })).status).toBe(202);

    const items = await linkedLoops(desktop);
    const own = await hubLoops(hub);
    expect(items.map(({ id }) => id)).toEqual(own.map(({ id }) => id + "@ridge"));
    expect(items.map(({ type, gateway, agent, href }) => [type, gateway, agent.id, href])).toEqual([
      ["question", "ridge", "iris@ridge", "/chat/iris%40ridge"],
      // The nursery thread has the newer reply.
      ["reply", "ridge", "pilot@ridge", "/chat/pilot%40ridge?thread=" + nursery],
      ["reply", "ridge", "pilot@ridge", "/chat/pilot%40ridge"],
      ["loop", "ridge", "pilot@ridge", "/chat/pilot%40ridge"],
    ]);
    const image = await desktop.request(items[0]!.agent.avatar!);
    expect([image.status, image.headers.get("content-type")]).toEqual([200, "image/png"]);
    expect(Buffer.from(await image.arrayBuffer()).equals(pixel)).toBe(true);
    // The list without the prefix holds only the items of the gateway that answers.
    expect((await call(desktop.request("/api/me/open-loops"))).items).toEqual([]);
    expect(own.map((item) => [item.gateway, item.agent.id])).toContainEqual([undefined, "pilot"]);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

const exchange = (desktop: Desktop, id: string) =>
  desktop.request(relay + "/api/me/open-loops/exchange?id=" + encodeURIComponent(id));
/** The page sends the ID that the linked gateway knows: without the suffix. */
const raw = (item: Loop) => item.id.replace(/@ridge$/, "");
const setHandled = (desktop: Desktop, id: string, at: number, handled: boolean) =>
  desktop.request(relay + "/api/me/open-loops/handled", write("PUT", { id, at, handled }));

it("opens, handles and undoes a question, a quiet thread and a memory loop on their gateway", async () => {
  const { hub, desktop } = await linkedGateways();
  try {
    await hubLoops(hub);
    const nursery = await hubThread(hub, "Nursery");
    await ask(hub, "Count the beds.", "Three beds.", nursery);
    const [reply] = await hubLoops(hub);
    await call(hub.request("alice", "/api/me/agent-read", json("PUT", { agentId: "pilot", seenAt: reply!.at, thread: nursery })));
    await post(hub, { agent: "pilot", key: "gate", question: "Which gate opens?", context: "Two gates are built." });
    hub.script({ tool: "topics_update", args: { action: "save", title: "Fence paint", note: "Paint is not here." } }, "Saved.");
    expect((await hub.send("alice", "Note the fence.", { clientSendId: "fence" })).status).toBe(202);
    const [main] = (await hubLoops(hub)).filter((item) => item.type === "reply");
    await call(hub.request("alice", "/api/me/agent-read", json("PUT", { agentId: "pilot", seenAt: main!.at, thread: null })));

    const items = await linkedLoops(desktop);
    expect(items.map(({ type, status }) => [type, status])).toEqual([["question", "waiting"], ["thread", "quiet"], ["loop", "quiet"]]);
    const [question, quiet, loop] = items as [Loop, Loop, Loop];
    expect(await (await exchange(desktop, raw(question))).json()).toEqual({ reply: { text: "Two gates are built.", at: question.at }, place: { kind: "none" } });
    expect(await (await exchange(desktop, raw(quiet))).json()).toMatchObject({ request: { text: "Count the beds." }, reply: { text: "Three beds." } });
    expect(await (await exchange(desktop, raw(loop))).json()).toEqual({ reply: { text: "Paint is not here.", at: loop.at } });
    expect((await exchange(desktop, "nothing")).status).toBe(404);

    const texts = async () => (await hubLoops(hub)).map(({ text }) => text);
    for (const item of items) expect(await call(setHandled(desktop, raw(item), item.at, true))).toEqual({ ok: true });
    expect(await texts()).toEqual([]);
    for (const item of items) expect(await call(setHandled(desktop, raw(item), item.at, false))).toEqual({ ok: true });
    expect(await texts()).toEqual(["Which gate opens?", "Nursery", "Fence paint"]);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

const readHere = (desktop: Desktop, body: object) => desktop.request("/api/me/agent-read", write("PUT", body));
const news = async (hub: Hub) => (await hubLoops(hub)).filter(({ status }) => status === "new").map(({ text }) => text);

it("reads a linked reply on its gateway when I read it here, and fails no read while that gateway is down", async () => {
  const { hub, desktop, transport } = await linkedGateways({ switchable: true });
  try {
    await hubLoops(hub);
    const nursery = await hubThread(hub, "Nursery");
    await ask(hub, "Count the beds.", "Three beds.", nursery);
    await ask(hub, "Check the pears.", "The pears are ripe.");
    const [main, thread] = await linkedLoops(desktop);

    // A mark without a thread moves only the sidebar here.
    await call(readHere(desktop, { agentId: "pilot@ridge", seenAt: main!.at }));
    expect(await news(hub)).toEqual(["The pears are ripe.", "Three beds."]);
    await call(readHere(desktop, { agentId: "pilot@ridge", seenAt: thread!.at, thread: nursery }));
    expect(await news(hub)).toEqual(["The pears are ripe."]);
    await call(readHere(desktop, { agentId: "pilot@ridge", seenAt: main!.at, thread: null }));
    expect(await news(hub)).toEqual([]);

    transport!.setOnline(false);
    expect(await call(readHere(desktop, { agentId: "pilot@ridge", seenAt: main!.at + 1, thread: null }))).toEqual({ ok: true });
    const list = await desktop.request(relay + "/api/me/open-loops");
    expect([list.status, await list.json()]).toEqual([502, { error: "gateway_offline", gateway: "ridge" }]);
  } finally {
    await desktop.close();
    await hub.close();
    transport?.close();
  }
}, 60_000);

/** A room of alice on the linked gateway, with its own agent. */
async function hubRoom(hub: Hub, name: string, agentId = "pilot") {
  const { id } = await call(hub.request("alice", "/api/chat-projects", json("POST", { name }))) as { id: string };
  await call(hub.request("alice", `/api/rooms/${id}/agents`, json("POST", { agentId })));
  return { id, path: "/api/rooms/" + id };
}

const lastText = (hub: Hub, path: string, text: string) => vi.waitFor(async () => {
  const feed = await call(hub.request("alice", path + "/feed"));
  expect(feed.items.at(-1)).toMatchObject({ text });
  expect(feed.roomRuns).toEqual([]);
}, { timeout: 12_000, interval: 100 });

it("lists linked rooms with their room and link, and a thread that I read here is read on the host", async () => {
  const { hub, desktop } = await linkedGateways();
  try {
    await hubLoops(hub);
    const orchard = await hubRoom(hub, "Orchard");
    await call(hub.request("alice", "/api/rooms"));
    const thread = (await call(hub.request("alice", orchard.path + "/threads", json("POST", {})))).id as string;
    const threadPath = orchard.path + "/threads/" + thread;
    hub.script("The lanterns are lit.");
    await call(hub.request("alice", threadPath + "/messages", json("POST", { clientSendId: "lanterns", message: "@pilot Check the lanterns." })));
    await lastText(hub, threadPath, "The lanterns are lit.");

    const [item] = await linkedLoops(desktop);
    expect(item).toMatchObject({
      type: "reply", gateway: "ridge", agent: { id: "pilot@ridge" }, href: `/rooms/ridge/${orchard.id}?thread=${thread}`,
      place: { kind: "room-thread", room: { id: orchard.id + "@ridge", name: "Orchard" }, thread: { id: thread } },
    });
    const { mark } = await (await exchange(desktop, raw(item!))).json() as { mark: number };
    const room = relay + "/api/rooms/" + encodeURIComponent(item!.place.room!.id);
    await call(desktop.request(room + "/threads/" + thread + "/read", write("PUT", { seq: mark })));
    expect(await news(hub)).toEqual([]);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

const offeredTo = (request: () => Promise<Response>, id: string) => vi.waitFor(async () => {
  expect(await (await request()).json()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id })]) });
}, { timeout: 12_000, interval: 200 });

it("lists a room that both gateways know only on its host, on each side in turn", async () => {
  const { hub, desktop } = await linkedGateways();
  try {
    await call(desktop.request("/api/me/durable-mode", write("PUT", { enabled: true })));
    const localLoops = async () => (await call(desktop.request("/api/me/open-loops"))).items as Loop[];
    await localLoops();
    await hubLoops(hub);
    await offeredTo(() => desktop.request("/api/rooms/borrowable-agents"), "iris@ridge");
    await offeredTo(() => hub.request("alice", "/api/rooms/borrowable-agents"), "pilot@orchard-desktop");

    // Hosted here, with an agent that the linked gateway lends.
    const { id: shed } = await call(desktop.request("/api/rooms", write("POST", { name: "Shed", agentIds: ["iris@ridge"] }))) as { id: string };
    await call(desktop.request("/api/rooms"));
    hub.script("The shed is dry.");
    await vi.waitFor(async () => expect((await (await desktop.request("/api/rooms/" + shed)).json()).agents).toHaveLength(1));
    await call(desktop.request(`/api/rooms/${shed}/messages`, write("POST", { clientSendId: "shed", message: "@iris Check the shed." })));
    await vi.waitFor(async () => expect((await localLoops()).map(({ text }) => text)).toEqual(["The shed is dry."]), { timeout: 12_000 });
    expect(await linkedLoops(desktop)).toEqual([]);

    // Hosted on the linked gateway, with an agent that this computer lends.
    const { id: barn } = await call(hub.request("alice", "/api/rooms", json("POST", { name: "Barn", agentIds: ["pilot@orchard-desktop"] }))) as { id: string };
    await call(hub.request("alice", "/api/rooms"));
    await vi.waitFor(async () => expect((await (await hub.request("alice", "/api/rooms/" + barn)).json()).agents).toHaveLength(1));
    await call(hub.request("alice", `/api/rooms/${barn}/messages`, json("POST", { clientSendId: "barn", message: "@pilot Check the barn." })));
    await lastText(hub, "/api/rooms/" + barn, "Checked by the local pilot.");

    const linked = await linkedLoops(desktop);
    expect(linked.map(({ text, agent, href }) => [text, agent.id, href])).toEqual([
      // The agent of this computer is the local agent again.
      ["Checked by the local pilot.", "pilot", "/rooms/ridge/" + barn],
    ]);
    expect((await localLoops()).map(({ text }) => text)).toEqual(["The shed is dry."]);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 90_000);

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

it("gives only the items of the linked account, also a run and a posted loop, and changes nothing of another person", async () => {
  const tool = barrier();
  const { hub, desktop } = await linkedGateways({ fixture: tool.fixture });
  try {
    await hubLoops(hub);
    await hubLoops(hub, "bob");
    await call(hub.request("bob", "/api/me/open-loops/posts", json("POST",
      { agent: "pilot", key: "roof", question: "Is the roof dry?", context: "Rain came." })));
    await post(hub, { agent: "pilot", key: "paint", question: "Paint is not here.", context: "Ordered.", waiting: false });
    hub.script({ tool: "hold_orchard", args: {} }, "Orchard checked.");
    expect((await hub.postMessage("alice", "Check the orchard.", { clientSendId: "orchard" })).status).toBe(202);
    await vi.waitFor(async () => expect((await hubLoops(hub)).map(({ type }) => type)).toContain("run"), { timeout: 12_000 });

    const items = await linkedLoops(desktop);
    expect(items.map(({ type, status, text, agent }) => [type, status, text, agent.id])).toEqual([
      ["run", "working", "Check the orchard.", "pilot@ridge"],
      ["loop", "quiet", "Paint is not here.", "pilot@ridge"],
    ]);

    const [roof] = await hubLoops(hub, "bob");
    expect(roof).toMatchObject({ text: "Is the roof dry?" });
    expect((await exchange(desktop, roof!.id)).status).toBe(404);
    expect((await setHandled(desktop, roof!.id, roof!.at, true)).status).toBe(404);
    expect((await hubLoops(hub, "bob")).map(({ text }) => text)).toEqual(["Is the roof dry?"]);
    // Posting stays on the gateway of the agent.
    expect((await desktop.request(relay + "/api/me/open-loops/posts", write("POST", { agent: "pilot" }))).status).toBe(405);
    expect((await desktop.request(relay + "/api/me/open-loops/posts", write("DELETE", { agent: "pilot", key: "paint" }))).status).toBe(405);
    // A page of another site gets no linked list and changes nothing.
    const site = { Origin: "https://untrusted.example.test" };
    expect((await desktop.request(relay + "/api/me/open-loops", { headers: site })).status).toBe(403);
    expect((await desktop.request(relay + "/api/me/open-loops/handled", {
      ...json("PUT", { id: raw(items[1]!), at: 0, handled: true }), headers: { "Content-Type": "application/json", ...site },
    })).status).toBe(403);
    expect((await hubLoops(hub)).map(({ text }) => text)).toContain("Paint is not here.");
    // A multi-user gateway has no linked lists of its own.
    expect((await hub.request("alice", relay + "/api/me/open-loops")).status).toBe(404);
    tool.release();
  } finally {
    tool.release();
    await desktop.close();
    await hub.close();
  }
}, 90_000);

type Listed = { items: { text: string; agentId: string; gateway?: string; link: string; status: string }[];
  total: number; missingGateways: string[]; note?: string };

/** The results of the list tool in the model requests of the desktop. */
async function toolResults(desktop: Desktop) {
  const requests = JSON.parse(await desktop.prompts()) as { role: string; toolName?: string; content: { text?: string }[] }[][];
  const results = requests.at(-1)?.filter(({ role, toolName }) => role === "toolResult" && toolName === "open_loops_list") ?? [];
  return results.map(({ content }) => content.map(({ text }) => text).join(""));
}

let reads = 0;
/** The person asks in a chat or a room of the desktop, and the model calls the tool. */
async function readTool(desktop: Desktop, path = "/api/agents/pilot/messages") {
  const reply = "Listed " + ++reads + ".";
  await desktop.script({ tool: "open_loops_list", args: {} }, reply);
  await call(desktop.request(path, write("POST", { clientSendId: "read-" + reads, message: "@pilot What is open?" })));
  return await vi.waitFor(async () => {
    expect(await desktop.prompts()).toContain("What is open?");
    const feed = await call(desktop.request(path.replace(/messages$/, "feed")));
    expect(JSON.stringify(feed)).toContain(reply);
    return JSON.parse((await toolResults(desktop)).at(-1)!) as Listed;
  }, { timeout: 12_000, interval: 100 });
}

it("gives the tool the items of both gateways, names a gateway that is down, and asks none in a shared room", async () => {
  vi.stubEnv("FIXTURE_OPEN_LOOPS", "1");
  const { hub, desktop, transport } = await linkedGateways({ switchable: true });
  try {
    await call(desktop.request("/api/me/durable-mode", write("PUT", { enabled: true })));
    await call(desktop.request("/api/me/open-loops"));
    await hubLoops(hub);
    await call(desktop.request("/api/me/open-loops/posts", write("POST",
      { agent: "pilot", key: "shed", question: "Is the shed dry?", context: "" })));
    await post(hub, { agent: "pilot", key: "gate", question: "Which gate opens?", context: "", due: "2027-03-01" });
    await post(hub, { agent: "pilot", key: "paint", question: "Paint is not here.", context: "", waiting: false });

    const all = await readTool(desktop);
    // One order for both: the due date first, then the longest wait.
    expect(all.items.filter(({ status }) => status !== "working").map(({ text, agentId, gateway, link }) => [text, agentId, gateway, link])).toEqual([
      ["Which gate opens?", "pilot@ridge", "ridge", expect.stringMatching(/\/chat\/pilot%40ridge$/)],
      ["Is the shed dry?", "pilot", undefined, expect.stringMatching(/\/chat\/pilot$/)],
      ["Paint is not here.", "pilot@ridge", "ridge", expect.stringMatching(/\/chat\/pilot%40ridge$/)],
    ]);
    expect(all).toMatchObject({ total: 4, missingGateways: [] });
    expect(all.note).toBeUndefined();

    const { id } = await call(desktop.request("/api/chat-projects", write("POST", { name: "Barn" }))) as { id: string };
    await call(desktop.request(`/api/rooms/${id}/agents`, write("POST", { agentId: "pilot" })));
    await call(desktop.request(`/api/rooms/${id}/channels`, write("PUT", { surface: "slack", workspace: "T-orchard", channelId: "C-planning" })));
    const asked = () => transport!.requests.filter((line) => line.includes("/api/me/open-loops?")).length;
    const before = asked();
    expect(before).toBeGreaterThan(0);
    const room = await readTool(desktop, `/api/rooms/${id}/messages`);
    expect(room.items.map(({ gateway }) => gateway)).not.toContain("ridge");
    expect(room.missingGateways).toEqual([]);
    expect(asked()).toBe(before);

    transport!.setOnline(false);
    const down = await readTool(desktop);
    expect(down.items.filter(({ status }) => status === "waiting").map(({ text }) => text)).toEqual(["Is the shed dry?"]);
    expect(down.missingGateways).toEqual(["ridge"]);
    expect(down.note).toBe("No answer from the linked gateway ridge, so this list is not complete.");
  } finally {
    await desktop.close();
    await hub.close();
    transport?.close();
  }
}, 90_000);

/** A linked gateway that answers with what the test gives it, when the test lets it. */
async function fakeGateway(items: object[]) {
  let held: Promise<void> | undefined;
  let asked = () => {};
  const server = createServer((request, response) => {
    if (!request.url?.startsWith("/api/me/open-loops")) { response.writeHead(404).end(); return; }
    asked();
    void Promise.resolve(held).then(() => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ items })));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    /** Holds the next answer. `reached` resolves when the request is there. */
    hold() {
      let release!: () => void;
      held = new Promise((resolve) => { release = resolve; });
      const reached = new Promise<void>((resolve) => { asked = resolve; });
      return { reached, release };
    },
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

const sound = { id: "x", type: "loop", status: "quiet", agent: { id: "crane", name: "Crane" }, place: { kind: "main" }, text: "Count.", href: "/chat/crane" };

it("names a linked gateway with a broken list, and answers with what the person can see at that time", async () => {
  vi.stubEnv("FIXTURE_OPEN_LOOPS", "1");
  const { hub, desktop, links } = await linkedGateways();
  const broken = await fakeGateway([{ ...sound, at: "yesterday" }]);
  const badLink = await fakeGateway([{ ...sound, href: "/chat/%E0%A4%A" }]);
  const slow = await fakeGateway([sound]);
  try {
    await call(desktop.request("/api/me/durable-mode", write("PUT", { enabled: true })));
    await call(desktop.request("/api/me/open-loops"));
    await call(desktop.request("/api/me/open-loops/posts", write("POST",
      { agent: "pilot", key: "shed", question: "Is the shed dry?", context: "" })));
    const { id } = await call(desktop.request("/api/chat-projects", write("POST", { name: "Barn" }))) as { id: string };
    await call(desktop.request(`/api/rooms/${id}/agents`, write("POST", { agentId: "pilot" })));
    await desktop.script({ tool: "topics_update", args: { action: "save", title: "Barn door", note: "It sticks." } }, "Noted the barn.");
    await call(desktop.request(`/api/rooms/${id}/messages`, write("POST", { clientSendId: "barn", message: "@pilot Note the door." })));
    const page = async () => ((await call(desktop.request("/api/me/open-loops"))).items as { text: string }[]).map(({ text }) => text);
    await vi.waitFor(async () => expect(await page()).toContain("Barn door"), { timeout: 12_000 });
    links.save({ name: "broken", url: broken.url });
    links.save({ name: "badlink", url: badLink.url });

    const first = await readTool(desktop);
    expect(first.items.map(({ text }) => text)).toContain("Is the shed dry?");
    expect([...first.missingGateways].sort()).toEqual(["badlink", "broken"]);

    // The agent leaves the room while a linked gateway still answers: its memory is closed to the person then.
    links.save({ name: "slow", url: slow.url });
    const { reached, release } = slow.hold();
    const reading = readTool(desktop);
    await reached;
    await call(desktop.request(`/api/rooms/${id}/agents/pilot`, write("DELETE", {})));
    release();
    const second = await reading;
    expect(second.items.map(({ text }) => text)).toContain("Count.");
    expect(second.items.map(({ text }) => text)).not.toContain("Barn door");

    // A channel is connected while the list of a room is read: the answer holds only the room.
    const room = await call(desktop.request("/api/chat-projects", write("POST", { name: "Loft" }))) as { id: string };
    await call(desktop.request(`/api/rooms/${room.id}/agents`, write("POST", { agentId: "pilot" })));
    const held = slow.hold();
    const inRoom = readTool(desktop, `/api/rooms/${room.id}/messages`);
    await held.reached;
    await call(desktop.request(`/api/rooms/${room.id}/channels`,
      write("PUT", { surface: "slack", workspace: "T-orchard", channelId: "C-loft" })));
    held.release();
    const third = await inRoom;
    expect(third.items.map(({ text }) => text)).not.toContain("Is the shed dry?");
    expect(third.items.map(({ text }) => text)).not.toContain("Count.");
    expect(third.note).toContain("Private items are left out.");
    expect(third.missingGateways).toEqual([]);
  } finally {
    broken.close();
    badLink.close();
    slow.close();
    await desktop.close();
    await hub.close();
  }
}, 90_000);

type Closed = { id: string; text: string; href: string; gateway?: string; agent: { id: string }; closed: { reason?: string } };
const linkedClosed = async (desktop: Desktop) => (await call(desktop.request(relay + "/api/me/open-loops"))).closed as Closed[];

it("lists a closed item of a linked gateway with the names of this gateway, and reopens it", async () => {
  const { hub, desktop } = await linkedGateways();
  try {
    await hubLoops(hub);
    await post(hub, { agent: "pilot", key: "gate", question: "Which gate opens?", context: "Two gates are built." });
    await call(hub.request("alice", "/api/me/open-loops/posts",
      json("DELETE", { agent: "pilot", key: "gate", reason: "The east gate." })));

    const [closed] = await linkedClosed(desktop);
    expect(closed).toMatchObject({ text: "Which gate opens?", gateway: "ridge", agent: { id: "pilot@ridge" }, href: "/chat/pilot%40ridge",
      closed: { reason: "The east gate." } });
    expect(closed!.id.endsWith("@ridge")).toBe(true);

    expect(await call(setHandled(desktop, closed!.id.replace(/@ridge$/, ""), 0, false))).toEqual({ ok: true });
    expect(await linkedClosed(desktop)).toEqual([]);
    expect((await linkedLoops(desktop)).map(({ id }) => id)).toEqual([closed!.id]);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

it("reads a linked list from before the closed items as one with none", async () => {
  const { suffixOpenLoops } = await import("../relay/open-loops.js");
  expect(suffixOpenLoops({ items: [], questionCheck: true }, "ridge")).toEqual({ items: [], closed: [], questionCheck: true });
});

it("shows, answers and handles the question of a hidden thread of a linked gateway", async () => {
  let context!: ExtensionContext;
  const { hub, desktop } = await linkedGateways({
    hubExtensions: [fixtureThreadOwner],
    startChannels(ctx) { context = bindExtensionContext(ctx, { id: "fixture" }); },
  });
  try {
    await hubLoops(hub);
    const owner = hub.accountId("alice");
    const threadId = await context.createPrivateThread!("pilot", owner, { title: "Orchard", hiddenFromSidebar: true });
    await context.postThreadQuestion!("pilot", owner, threadId, { key: "gate", question: "Which gate opens?", context: "Two gates." });

    const [question] = await linkedLoops(desktop);
    expect(question).toMatchObject({
      text: "Which gate opens?", gateway: "ridge", place: { kind: "thread", thread: { id: threadId, title: "Orchard", hidden: true } },
    });
    hub.script("The north gate it is.");
    await call(desktop.request("/api/agents/pilot%40ridge/messages",
      write("POST", { message: "The north gate.", sessionId: "thread:" + threadId, clientSendId: "north" })));
    await vi.waitFor(async () => expect((await context.readPrivateThreadHistory!("pilot", owner, threadId)).messages.map(({ text }) => text))
      .toEqual(["The north gate.", "The north gate it is."]), { timeout: 10_000 });
    expect(await call(setHandled(desktop, raw(question!), question!.at, true))).toEqual({ ok: true });
    expect(await linkedLoops(desktop)).toEqual([]);
    expect(await context.waitingThreadQuestions!("pilot", owner)).toEqual([]);
    expect(await call(setHandled(desktop, raw(question!), question!.at, false))).toEqual({ ok: true });
    expect((await linkedLoops(desktop)).map(({ text }) => text)).toEqual(["Which gate opens?"]);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

it("marks a linked loop as read on its gateway, and the flag follows here", async () => {
  const { hub, desktop } = await linkedGateways();
  try {
    await hubLoops(hub);
    await post(hub, { agent: "pilot", key: "gate", question: "Which gate opens?", context: "" });
    const flag = async (response: Promise<Response>) => (await call(response)).waiting as boolean;
    const here = () => flag(desktop.request("/api/me/agent-activity"));
    const there = () => flag(hub.request("alice", "/api/me/agent-activity"));
    const [item] = await linkedLoops(desktop) as (Loop & { read?: boolean })[];
    expect(item!.read).toBe(false);
    await vi.waitFor(async () => expect(await here()).toBe(true), { timeout: 12_000, interval: 200 });

    const put = desktop.request(relay + "/api/me/open-loops/read", write("PUT", { id: raw(item!), text: item!.text, read: true }));
    expect(await call(put)).toEqual({ ok: true });
    expect((await hubLoops(hub) as (Loop & { read?: boolean })[]).map(({ read }) => read)).toEqual([true]);
    expect((await linkedLoops(desktop) as (Loop & { read?: boolean })[]).map(({ read }) => read)).toEqual([true]);
    expect(await there()).toBe(false);
    await vi.waitFor(async () => expect(await here()).toBe(false), { timeout: 12_000, interval: 200 });
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

it("knows the page of a linked question, and an answer through the relay takes it out of the list", async () => {
  const { hub, desktop } = await linkedGateways({ hubConfig: { maintenance: { provider: "anthropic", model: "claude-sonnet-5-5" } } });
  const { MaintenanceCompletion } = await import("../maintenance/completion.js");
  vi.spyOn(MaintenanceCompletion, "complete").mockImplementation(async ({ system, prompt }) =>
    system.startsWith("You read the last turn of a chat") && (JSON.parse(prompt) as { agentReply: string }).agentReply.startsWith("Two gates")
      ? JSON.stringify({ kind: "question", question: "Which gate should open?", repeats: null, due: null, answered: [] }) : null);
  try {
    await hubLoops(hub);
    await ask(hub, "Look at the gates.",
      "Two gates are built.\n\n```openui-lang\nroot = Button(\"Open the north gate\")\n```\n\nWhich gate should open?");
    const item = await vi.waitFor(async () => {
      const [found] = (await linkedLoops(desktop)).filter(({ status }) => status === "waiting");
      expect(found).toMatchObject({ page: true, gateway: "ridge" });
      return found!;
    }, { timeout: 12_000 });
    const { reply } = await (await exchange(desktop, raw(item))).json() as { reply: { message: string } };
    expect(reply.message).toMatch(/^m_\d+$/);
    hub.script("Opened.");
    const sent = await desktop.request("/api/agents/pilot%40ridge/messages", write("POST",
      { message: "Open the north gate", clientSendId: "north", answer: { to: { message: reply.message }, values: {} } }));
    expect([sent.status, await sent.json()]).toMatchObject([202, { status: "accepted" }]);
    expect((await linkedLoops(desktop)).filter(({ status }) => status === "waiting")).toEqual([]);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

it("does the same for the page of a linked room, and gives the place of a posted item there", async () => {
  const { hub, desktop } = await linkedGateways({
    hubConfig: { maintenance: { provider: "anthropic", model: "claude-sonnet-5-5" } }, hubExtensions: [await openLoops()],
  });
  const { MaintenanceCompletion } = await import("../maintenance/completion.js");
  vi.spyOn(MaintenanceCompletion, "complete").mockImplementation(async ({ system, prompt }) =>
    system.startsWith("You read the last turn of a chat") && (JSON.parse(prompt) as { agentReply: string }).agentReply.startsWith("Two gates")
      ? JSON.stringify({ kind: "question", question: "Which gate should open?", repeats: null, due: null, answered: [] }) : null);
  const page = "Two gates are built.\n\n```openui-lang\nroot = Button(\"Open the north gate\")\n```\n\nWhich gate should open?";
  try {
    await hubLoops(hub);
    const orchard = await hubRoom(hub, "Orchard");
    hub.script(page);
    await call(hub.request("alice", orchard.path + "/messages", json("POST", { clientSendId: "gates", message: "@pilot Look at the gates." })));
    await lastText(hub, orchard.path, page);
    const item = await vi.waitFor(async () => {
      const [found] = (await linkedLoops(desktop)).filter(({ status }) => status === "waiting");
      expect(found).toMatchObject({ page: true, gateway: "ridge", place: { kind: "room" } });
      return found!;
    }, { timeout: 12_000 });
    const { reply } = await (await exchange(desktop, raw(item))).json() as { reply: { message: string } };
    expect(reply.message).toMatch(/^r_\d+$/);

    await post(hub, { agent: "pilot", key: "shed", question: "Which shed?", context: page });
    const posted = (await linkedLoops(desktop)).find(({ key }) => key === "shed")!;
    expect(await (await exchange(desktop, raw(posted))).json()).toMatchObject({ place: { kind: "none" } });

    hub.script("Opened.");
    await call(desktop.request(relay + orchard.path + "/messages",
      write("POST", { clientSendId: "north", message: "Open the north gate", answer: { to: { message: reply.message }, values: {} } })));
    await vi.waitFor(async () => expect((await linkedLoops(desktop)).filter(({ status }) => status === "waiting").map(({ key }) => key))
      .toEqual(["shed"]), { timeout: 12_000 });
    await lastText(hub, orchard.path, "Opened.");
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);
