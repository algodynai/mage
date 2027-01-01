import type { FeedWindow } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];

const feedPath = "/api/agents/pilot/feed";
const BLOCK_REPLY = "Pick a glaze.\n\n```openui-lang\nroot = Card([])\n```\n";

async function feed(gateway: Gateway, threadId?: string, user: User = "local") {
  const response = await gateway.request(user, feedPath + (threadId ? "?thread=" + threadId : ""));
  expect(response.status).toBe(200);
  return await response.json() as FeedWindow;
}

const item = async (gateway: Gateway, id: string, threadId?: string) =>
  (await feed(gateway, threadId)).items.find((item) => item.id === id);

function post(gateway: Gateway, body: object, user: User = "local", path = "/api/agents/pilot/messages") {
  return gateway.request(user, path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Sends one typed message and returns the ID of the reply of the agent. */
async function replyWith(gateway: Gateway, reply: string, sendId: string) {
  gateway.script(reply, "Noted.");
  expect((await gateway.send("local", "Show me the glazes " + sendId, { clientSendId: sendId })).status).toBe(202);
  return (await feed(gateway)).items.at(-1)!.id;
}

const answerTo = (message: string, clientSendId: string, extra: object = {}) =>
  ({ message: "I pick celadon.", clientSendId, answer: { to: { message }, values: { glaze: "celadon", coats: 2, food: true, note: null } }, ...extra });

const record = { by: { id: "local" }, at: expect.any(Number), values: { glaze: "celadon", coats: 2, food: true, note: null } };

it("saves an answer with its message, gives the agent the sentence and keeps the record after a restart", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const reply = await replyWith(gateway, BLOCK_REPLY, "glazes");
    expect(await item(gateway, reply)).not.toHaveProperty("answered");
    const response = await post(gateway, answerTo(reply, "pick"));
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ answered: record });
    await gateway.waitForIdle("local");
    expect(JSON.stringify(gateway.requests.at(-1))).toContain("I pick celadon.");
    expect(await item(gateway, reply)).toMatchObject({ answered: record });
    await gateway.restart();
    expect(await item(gateway, reply)).toMatchObject({ answered: record });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses an answer with a wrong form or a stop command, and saves nothing", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const reply = await replyWith(gateway, BLOCK_REPLY, "glazes");
    const before = await feed(gateway);
    const good = answerTo(reply, "bad");
    const wrong = [
      { ...good, answer: "celadon" },
      { ...good, answer: { to: { message: reply } } },
      { ...good, answer: { to: {}, values: {} } },
      { ...good, answer: { to: { message: reply }, values: { glaze: ["celadon"] } } },
      { ...good, answer: { to: { message: reply }, values: { note: "x".repeat(32 * 1024) } } },
      { ...good, message: "/stop" },
      { ...good, message: "/abort" },
      // Only a send to a Durable chat can carry an answer.
      { ...good, clientSendId: undefined, sessionId: "legacy-chat" },
    ];
    for (const body of wrong) expect((await post(gateway, body)).status, JSON.stringify(body).slice(0, 200)).toBe(400);
    // A new thread does not take an answer: it would send the sentence without the record.
    expect((await post(gateway, { ...good, clientSendId: "5b0f2f0e-6a0e-4c55-9d4a-1f6d2a0f2a11" }, "local", "/api/agents/pilot/threads")).status).toBe(400);
    expect(await feed(gateway)).toEqual(before);
    expect((await (await gateway.request("local", "/api/agents/pilot/threads")).json())).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses an answer to anything but a settled reply of the agent with a drawn block", async () => {
  const gateway = await startDurableTestGateway();
  let release!: (reply: string) => void;
  const held = new Promise<string>((resolve) => { release = resolve; });
  try {
    const plain = await replyWith(gateway, "Use `openui-lang` for a drawn block.\n\n```ts\nopenui-lang\n```", "plain");
    const blocked = await replyWith(gateway, BLOCK_REPLY, "glazes");
    const person = (await feed(gateway)).items.find((item) => item.role === "user")!.id;
    const before = await feed(gateway);
    for (const id of ["m_999999", "nonsense", person, plain]) {
      expect((await post(gateway, answerTo(id, "refused-" + id))).status, id).toBe(404);
    }
    expect(await feed(gateway)).toEqual(before);

    gateway.script(() => held);
    expect((await gateway.postMessage("local", "Keep going.", { clientSendId: "busy" })).status).toBe(202);
    // An earlier reply stays open while another run is live.
    expect((await post(gateway, answerTo(blocked, "during-run"))).status).toBe(202);
    release("Done.");
    await gateway.waitForIdle("local");
  } finally {
    release("Done.");
    await gateway.close();
  }
}, 60_000);

it("gives a retry the saved record and refuses another send of the same reply with it", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const reply = await replyWith(gateway, BLOCK_REPLY, "glazes");
    const first = await post(gateway, answerTo(reply, "pick"));
    const { answered } = await first.json() as { answered: object };
    await gateway.waitForIdle("local");
    const saved = await feed(gateway);

    const retry = await post(gateway, answerTo(reply, "pick"));
    expect(retry.status).toBe(202);
    expect(await retry.json()).toMatchObject({ answered });

    const late = await post(gateway, { ...answerTo(reply, "late"), answer: { to: { message: reply }, values: { glaze: "matte" } } });
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ error: "This block already has an answer", answered });
    expect(await feed(gateway)).toEqual(saved);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("saves one message and one record for two sends at the same time", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const reply = await replyWith(gateway, BLOCK_REPLY, "glazes");
    gateway.script("Noted.", "Noted.");
    const responses = await Promise.all(["left", "right"].map((sendId) => post(gateway, answerTo(reply, sendId))));
    expect(responses.map(({ status }) => status).sort()).toEqual([202, 409]);
    const bodies = await Promise.all(responses.map((response) => response.json() as Promise<{ answered: object }>));
    expect(bodies[0]!.answered).toEqual(bodies[1]!.answered);
    const settled = await gateway.waitForIdle("local");
    expect(settled.items.filter((item) => item.role === "user" && item.text === "I pick celadon.")).toHaveLength(1);
  } finally {
    await gateway.close();
  }
}, 60_000);

async function thread(gateway: Gateway, messageId?: string) {
  const response = await post(gateway, messageId ? { messageId } : {}, "local", "/api/agents/pilot/threads");
  expect(response.status).toBe(201);
  return (await response.json() as { id: string }).id;
}

it("gives a thread the answers that exist where it starts and keeps its own answers", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const reply = await replyWith(gateway, BLOCK_REPLY, "glazes");
    const early = await thread(gateway, reply);

    // An answer in a thread to an inherited reply does not change Main.
    gateway.script("Noted.");
    expect((await post(gateway, answerTo(reply, "in-thread", { sessionId: "thread:" + early }))).status).toBe(202);
    await gateway.waitForIdle("local", "thread:" + early);
    expect(await item(gateway, reply, early)).toMatchObject({ answered: record });
    expect(await item(gateway, reply)).not.toHaveProperty("answered");

    const open = await thread(gateway, reply);
    gateway.script("Noted.");
    expect((await post(gateway, answerTo(reply, "in-main"))).status).toBe(202);
    const main = (await gateway.waitForIdle("local")).items;
    // The page and the reply are before the answer. The sentence of the answer is at the answer.
    const beforeAnswer = await thread(gateway, reply);
    const atAnswer = await thread(gateway, [...main].reverse().find((item) => item.role === "user")!.id);
    const afterAnswer = await thread(gateway, main.at(-1)!.id);
    for (const id of [open, beforeAnswer]) expect(await item(gateway, reply, id), id).not.toHaveProperty("answered");
    for (const id of [atAnswer, afterAnswer]) expect(await item(gateway, reply, id), id).toMatchObject({ answered: record });
    expect((await post(gateway, answerTo(reply, "again", { sessionId: "thread:" + atAnswer }))).status).toBe(409);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses a reply whose run is live and takes an answer to a reply that the person stopped", async () => {
  const gateway = await startDurableTestGateway({ extraYaml: "toolDeferral: { enabled: false }" });
  let release!: (reply: string) => void;
  const held = new Promise<string>((resolve) => { release = resolve; });
  let stopSignal: AbortSignal | undefined;
  try {
    gateway.script([BLOCK_REPLY, { tool: "bash", id: "count", args: { command: "echo 2" } }], (_model, signal) => {
      stopSignal = signal;
      return held;
    });
    expect((await gateway.postMessage("local", "Show me the glazes", { clientSendId: "live" })).status).toBe(202);
    let reply = "";
    await vi.waitFor(async () => {
      expect(gateway.callCount()).toBe(2);
      reply = (await feed(gateway)).items.find((item) => item.role === "assistant")!.id;
    });
    expect((await post(gateway, { ...answerTo(reply, "halt"), message: "/stop" })).status).toBe(400);
    expect(stopSignal?.aborted).toBe(false);
    const running = await post(gateway, answerTo(reply, "too-early"));
    expect(running.status).toBe(409);
    expect(await running.json()).toEqual({ error: "Message is still running" });
    // The refusal stops no run and saves nothing.
    expect((await feed(gateway)).live).not.toBeNull();
    expect((await feed(gateway)).items.filter((item) => item.role === "user")).toHaveLength(1);

    const stopping = post(gateway, {}, "local", "/api/agents/pilot/stop");
    await vi.waitFor(() => expect(stopSignal?.aborted).toBe(true));
    release("Done.");
    expect((await stopping).ok).toBe(true);
    await gateway.waitForIdle("local");
    gateway.script("Noted.");
    expect((await post(gateway, answerTo(reply, "after-stop"))).status).toBe(202);
    await gateway.waitForIdle("local");
    expect(await item(gateway, reply)).toMatchObject({ answered: record });
  } finally {
    release("Done.");
    await gateway.close();
  }
}, 60_000);

it("sends the answered reply to an open feed", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const reply = await replyWith(gateway, BLOCK_REPLY, "glazes");
    const socket = await gateway.socket();
    socket.send({ type: "subscribeFeed", agentId: "pilot", limit: 20 });
    await vi.waitFor(() => expect(socket.events[0]).toMatchObject({ type: "feed_snapshot" }));
    gateway.script("Noted.");
    expect((await post(gateway, answerTo(reply, "pick"))).status).toBe(202);
    await vi.waitFor(() => expect(socket.events).toContainEqual(expect.objectContaining({
      type: "feed_delta",
      upsert: expect.arrayContaining([expect.objectContaining({ id: reply, answered: expect.objectContaining({ values: record.values }) })]),
    })));
  } finally {
    await gateway.close();
  }
}, 60_000);

it("saves neither the message nor the record when the commit fails", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const reply = await replyWith(gateway, BLOCK_REPLY, "glazes");
    const before = await feed(gateway);
    const conversation = await (await gateway.host() as unknown as { openMain(owner: string): Promise<object> }).openMain("local");
    // A fault of the storage layer, inside the commit that admits the message.
    const admit = vi.spyOn(Object.getPrototypeOf(conversation) as { admit(): Promise<never> }, "admit")
      .mockRejectedValueOnce(new Error("Fixture commit failure"));
    expect((await post(gateway, answerTo(reply, "fails"))).status).toBe(500);
    admit.mockRestore();
    expect(await feed(gateway)).toEqual(before);
    gateway.script("Noted.");
    expect((await post(gateway, answerTo(reply, "works"))).status).toBe(202);
    await gateway.waitForIdle("local");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("does not take the send ID of another message as a retry of an answer", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const reply = await replyWith(gateway, BLOCK_REPLY, "glazes");
    const open = await post(gateway, answerTo(reply, "glazes"));
    expect(open.status).toBe(409);
    expect(await open.json()).not.toHaveProperty("answered");
    expect(await item(gateway, reply)).not.toHaveProperty("answered");
    expect((await post(gateway, answerTo(reply, "pick"))).status).toBe(202);
    await gateway.waitForIdle("local");
    const before = await feed(gateway);
    const used = await post(gateway, answerTo(reply, "glazes"));
    expect(used.status).toBe(409);
    expect(await used.json()).toMatchObject({ answered: record });
    expect(await feed(gateway)).toEqual(before);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("does not answer a block that the reply only quotes", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const reply = await replyWith(gateway, "Quoted:\n\n> ```openui-lang\n> root = Card([])\n> ```\n", "quote");
    const before = await feed(gateway);
    expect((await post(gateway, answerTo(reply, "pick"))).status).toBe(404);
    expect(await feed(gateway)).toEqual(before);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives the agent a typed message and leaves the page open", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const reply = await replyWith(gateway, BLOCK_REPLY, "glazes");
    gateway.script("Noted.");
    expect((await gateway.send("local", "Make it tenmoku.", { clientSendId: "typed" })).status).toBe(202);
    expect(JSON.stringify(gateway.requests.at(-1))).toContain("Make it tenmoku.");
    expect(await item(gateway, reply)).not.toHaveProperty("answered");
  } finally {
    await gateway.close();
  }
}, 60_000);
