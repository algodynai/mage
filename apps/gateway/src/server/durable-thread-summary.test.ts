import { randomUUID } from "node:crypto";
import path from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createSession, defineExtension, defineTool } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { ExtensionContext, FeedWindow, WsServerMessage } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { ThreadMap } from "../durable/state.js";
import { durableStorePath } from "../durable/store-path.js";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type Thread = { id: string; title: string; preview: string; createdAt: number; lastActivityAt: number; forkedFrom?: string };

const agent = "/api/agents/pilot";
const threads = agent + "/threads";

async function create(gateway: Gateway, body: object = {}) {
  const response = await gateway.request("local", threads, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return await response.json() as Thread;
}

async function list(gateway: Gateway) {
  const response = await gateway.request("local", threads);
  expect(response.status).toBe(200);
  return await response.json() as Thread[];
}

/** Lists the threads and counts the history reads of that request. */
async function countedList(gateway: Gateway) {
  const { DurableFeed } = await import("../durable/feed.js");
  const read = vi.spyOn(DurableFeed.prototype, "read");
  try {
    return { threads: await list(gateway), reads: read.mock.calls.length };
  } finally {
    read.mockRestore();
  }
}

async function post(gateway: Gateway, message: string, id?: string) {
  const response = await gateway.postMessage("local", message, {
    clientSendId: randomUUID(), ...(id !== undefined && { sessionId: "thread:" + id }),
  });
  expect(response.status).toBe(202);
}

/** Sends to a thread, or to Main, and waits for the reply to end. */
async function send(gateway: Gateway, message: string, id?: string) {
  const response = await gateway.send("local", message, {
    clientSendId: randomUUID(), ...(id !== undefined && { sessionId: "thread:" + id }),
  });
  expect(response.status).toBe(202);
}

/** Removes every summary from the store, as for a thread from before the upgrade. Call it offline. */
async function removeSummaries(gateway: Gateway) {
  const storage = await openNodeSqliteStorage(durableStorePath(path.join(gateway.home, "agents", "pilot")));
  const fixture = createSession(storage);
  try {
    await fixture.commit(async (tx) => {
      for (const thread of Object.values((await tx.doc(ThreadMap)).threads)) delete thread.summary;
    }, BACKGROUND_CONTEXT);
  } finally {
    await fixture.close(BACKGROUND_CONTEXT);
  }
}

async function listFromHistory(gateway: Gateway) {
  await gateway.restart(undefined, () => removeSummaries(gateway));
  return list(gateway);
}

/** Lists the threads the moment the client learns of the settled turn. */
async function listOnUpdate(gateway: Gateway, events: WsServerMessage[], id: string) {
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
    type: "history_updated", sessionId: "thread:" + id,
  })), { interval: 1 });
  return countedList(gateway);
}

it("has the reply in the list when the client gets history_updated", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const thread = await create(gateway);
    await list(gateway);
    gateway.script("The crates are sorted.\nSix in total.");
    const observer = await gateway.subscribe("local");
    await post(gateway, "Sort the crates.", thread.id);
    const { threads: updated, reads } = await listOnUpdate(gateway, observer.events, thread.id);
    expect(updated[0]).toMatchObject({ title: "Sort the crates.", preview: "The crates are sorted." });
    expect(reads).toBe(0);
    expect(await listFromHistory(gateway)).toEqual(updated);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("has the partial text of a stopped turn", async () => {
  const gateway = await startDurableTestGateway({
    extraYaml: "toolDeferral: { enabled: false }",
    fixture: { extension: defineExtension({
      name: "stop-barrier",
      tools: [defineTool({
        name: "hold", description: "Hold the turn until it is stopped.", parameters: { type: "object" },
        async execute(_args, _api, context) {
          await new Promise<void>((done) => context.abortSignal?.addEventListener("abort", () => done(), { once: true }));
          return { output: [{ type: "text", text: "Released." }] };
        },
      })],
    }) },
  });
  try {
    const thread = await create(gateway);
    await list(gateway);
    gateway.script(["Counting the crates.", { tool: "hold", id: "count" }]);
    const observer = await gateway.subscribe("local");
    await post(gateway, "Count the crates.", thread.id);
    await vi.waitFor(async () => {
      const feed = await (await gateway.request("local", agent + "/feed?thread=" + thread.id)).json() as FeedWindow;
      expect(feed.live?.toolCalls).toMatchObject([{ id: "count", status: "running" }]);
    });
    observer.events.length = 0;
    const stopped = await gateway.request("local", agent + "/stop?thread=" + thread.id, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ threadId: thread.id }),
    });
    expect(await stopped.json()).toEqual({ status: "stopped" });
    const { threads: updated, reads } = await listOnUpdate(gateway, observer.events, thread.id);
    expect(updated[0]).toMatchObject({ title: "Count the crates.", preview: "Counting the crates." });
    expect(reads).toBe(0);
    expect(await listFromHistory(gateway)).toEqual(updated);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("reads no thread history on a second list, also after a restart", async () => {
  const gateway = await startDurableTestGateway();
  try {
    gateway.script("The kiln is cold.", "The glaze is dry.");
    await send(gateway, "Check the kiln.");
    const main = await (await gateway.request("local", agent + "/feed")).json() as { items: { id: string; role: string }[] };
    const fork = await create(gateway, { messageId: main.items.at(-1)!.id });
    const empty = await create(gateway);
    const used = await create(gateway);
    await send(gateway, "Check the glaze.", used.id);

    const first = await list(gateway);
    const byId = Object.fromEntries(first.map((thread) => [thread.id, thread]));
    expect(byId[empty.id]).toMatchObject({ title: "New thread", preview: "" });
    expect(byId[fork.id]).toMatchObject({ title: "New thread", preview: "The kiln is cold." });
    expect(byId[used.id]).toMatchObject({ preview: "The glaze is dry." });
    expect(await countedList(gateway)).toEqual({ threads: first, reads: 0 });

    await gateway.restart();
    expect(await countedList(gateway)).toEqual({ threads: first, reads: 0 });

    // An upgraded gateway: the first list reads the history, the next one does not.
    expect(await listFromHistory(gateway)).toEqual(first);
    expect(await countedList(gateway)).toEqual({ threads: first, reads: 0 });
  } finally {
    await gateway.close();
  }
}, 30_000);

it("shows a sent message while its turn runs and keeps the first line as the title", async () => {
  const gateway = await startDurableTestGateway();
  let release!: (text: string) => void;
  const held = new Promise<string>((done) => { release = done; });
  try {
    const thread = await create(gateway);
    await list(gateway);
    gateway.script(() => held);
    await post(gateway, "Sort the crates.\nStart with apples.", thread.id);
    const { threads: [running], reads } = await countedList(gateway);
    expect(running).toMatchObject({ title: "Sort the crates.", preview: "Sort the crates." });
    expect(running!.lastActivityAt).toBeGreaterThan(thread.createdAt);
    expect(reads).toBe(0);
    release("Sorted.");
    await gateway.waitForIdle("local", "thread:" + thread.id);
    await post(gateway, "Now count them.", thread.id);
    await gateway.waitForIdle("local", "thread:" + thread.id);
    expect((await list(gateway))[0]).toMatchObject({ title: "Sort the crates." });
  } finally {
    release("Released.");
    await gateway.close();
  }
}, 30_000);

it("lists new threads of each kind without a history read", async () => {
  let channels!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    startChannels(context) {
      channels = context;
      context.registerChannelOwnerResolver!("slack", () => "local");
      context.registerDeliverySink("slack", async () => ({ receipt: "123.456" }));
    },
  });
  try {
    gateway.script("The kiln is cold.\nLight it.", "Start with two beds.");
    await send(gateway, "Check the kiln.");
    const main = (await gateway.waitForIdle("local")).items;
    const empty = await create(gateway);
    const fork = await create(gateway, { messageId: main.at(-1)!.id });
    expect(fork).toMatchObject({ title: "New thread", preview: "The kiln is cold." });
    const continued = await (await gateway.host()).continueLegacySession("local", {
      sessionId: "s-garden", title: "Old garden chat", archived: false, messages: [],
    });
    const observer = await gateway.subscribe("local");
    await channels.submitChannelInput!({
      agentId: "pilot", owner: "local", surface: "slack", requestId: "slack:beds",
      actor: { surface: "slack", team: "T-garden", id: "U-gardener", name: "Morgan" },
      route: { sink: "slack", destination: { channel: "D-orchard" }, ingress: {
        surface: "slack", team: "T-garden", botKey: "pilot", channel: "D-orchard", thread: "287.123",
      } },
      text: "Plan the planting beds.",
    });
    // Wait on the event, not on the list, so the counted list is the first one.
    await vi.waitFor(() => expect(observer.events).toContainEqual(expect.objectContaining({
      type: "history_updated", sessionId: expect.stringMatching(/^thread:/),
    })), { timeout: 10_000 });
    const { threads: all, reads } = await countedList(gateway);
    expect(reads).toBe(0);
    expect(all).toEqual(expect.arrayContaining([
      empty, fork, continued,
      expect.objectContaining({ title: "Plan the planting beds.", preview: "Start with two beds." }),
    ]));
    expect(await listFromHistory(gateway)).toEqual(all);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("shows the first user line, then the automatic title, and keeps a subagent report out", async () => {
  let channels!: ExtensionContext;
  const gateway = await startDurableTestGateway({ startChannels(context) { channels = context; } });
  const { resetSessionAutoTitleDepsForTests, setSessionAutoTitleDepsForTests } = await import("../maintenance/session-auto-title.js");
  let name!: (title: string) => void;
  const generated = new Promise<string>((done) => { name = done; });
  setSessionAutoTitleDepsForTests({ complete: () => generated });
  try {
    const thread = await create(gateway);
    await list(gateway);
    gateway.script("Six crates.", "The survey is in.");
    await post(gateway, "Count the crates.\nUse the east shelf.", thread.id);
    await vi.waitFor(async () => expect((await list(gateway))[0]).toMatchObject({
      title: "Count the crates.", preview: "Six crates.",
    }));
    name("Crate Count");
    await vi.waitFor(async () => expect((await list(gateway))[0]).toMatchObject({ title: "Crate Count" }));

    const reported = await create(gateway);
    await list(gateway);
    const observer = await gateway.subscribe("local");
    await channels.submitSubagentReport!({
      agentId: "pilot", owner: "local", target: { threadId: reported.id }, label: "Survey", runId: "sar_sort",
      status: "done", requestId: "subagent:sort:1", output: "Report body.",
      text: "Subagent Survey (sar_sort) finished with status done.\n\nReport body.",
    });
    const { threads: all, reads } = await listOnUpdate(gateway, observer.events, reported.id);
    expect(reads).toBe(0);
    expect(all.find(({ id }) => id === reported.id)).toMatchObject({ title: "New thread", preview: "The survey is in." });
  } finally {
    name("");
    resetSessionAutoTitleDepsForTests();
    await gateway.close();
  }
}, 30_000);

it("shows the attachment line of a message with only an attachment", async () => {
  const gateway = await startDurableTestGateway();
  let release!: (text: string) => void;
  const held = new Promise<string>((done) => { release = done; });
  try {
    const thread = await create(gateway);
    await list(gateway);
    gateway.script(() => held);
    const upload = new FormData();
    upload.set("file", new Blob(["Six apple crates."], { type: "text/plain" }), "crates.txt");
    const uploaded = await gateway.request("local", "/api/media/upload", { method: "POST", body: upload });
    expect(uploaded.status).toBe(200);
    const file = await uploaded.json() as { path: string };
    const response = await gateway.postMessage("local", "", {
      clientSendId: randomUUID(), sessionId: "thread:" + thread.id,
      attachments: [{ path: file.path, mimeType: "text/plain", filename: "crates.txt" }],
    });
    expect(response.status, await response.clone().text()).toBe(202);
    const { threads: [running], reads } = await countedList(gateway);
    expect(running).toMatchObject({ title: "Attachments: crates.txt", preview: "Attachments: crates.txt" });
    expect(reads).toBe(0);
  } finally {
    release("Released.");
    await gateway.close();
  }
}, 30_000);

it("takes the title from a first message that waited in the queue during the backfill", async () => {
  let channels!: ExtensionContext;
  const gateway = await startDurableTestGateway({ startChannels(context) { channels = context; } });
  let release!: (text: string) => void;
  const held = new Promise<string>((done) => { release = done; });
  try {
    const thread = await create(gateway);
    // The thread is one from before the upgrade.
    await gateway.restart(undefined, () => removeSummaries(gateway));
    gateway.script(() => held, "Six crates.");
    await channels.submitSubagentReport!({
      agentId: "pilot", owner: "local", target: { threadId: thread.id }, label: "Survey", runId: "sar_queue",
      status: "done", requestId: "subagent:queue:1", output: "Report body.",
      text: "Subagent Survey (sar_queue) finished with status done.\n\nReport body.",
    });
    await vi.waitFor(() => expect(gateway.callCount()).toBe(1));
    await post(gateway, "Count the crates.", thread.id);
    await list(gateway);
    release("The survey is in.");
    await vi.waitFor(async () => expect((await list(gateway))[0]).toMatchObject({ preview: "Six crates." }), { timeout: 5_000 });
    expect((await list(gateway))[0]).toMatchObject({ title: "Count the crates." });
  } finally {
    release("Released.");
    await gateway.close();
  }
}, 30_000);

it("previews a thread whose reply is only a block with its plain text", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const { id } = await create(gateway, { title: "Beds" });
    gateway.script('```openui-lang\nroot = Compare([{name: "Raised bed"}], [{point: "Drainage", values: ["good: fast"]}])\n```');
    await send(gateway, "Compare the beds.", id);
    await vi.waitFor(async () => expect((await list(gateway))[0]!.preview).toBe("**Raised bed**"));
  } finally {
    await gateway.close();
  }
}, 20_000);
