import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];

const json = (body: object) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const start = (gateway: Gateway, body: object, user: User = "local") => gateway.request(user, "/api/agents/pilot/threads", json(body));
const threads = async (gateway: Gateway, user: User = "local") =>
  await (await gateway.request(user, "/api/agents/pilot/threads")).json() as { id: string }[];
const texts = async (gateway: Gateway, id: string, user: User = "local") =>
  ((await (await gateway.request(user, "/api/agents/pilot/feed?thread=" + id)).json()).items as { text?: string }[])
    .flatMap((item) => item.text ?? []);
const sendId = "6f1c3b0a-2f6e-4d7e-9a53-0d4a2c9b7e11";
const first = { message: "Count the pears.", clientSendId: sendId };
const answered = (gateway: Gateway, user: User = "local") => vi.waitFor(async () =>
  expect(await texts(gateway, sendId, user)).toEqual(["Count the pears.", "Eight pears."]), { timeout: 20_000 });

it("starts a thread with its first message, once, also when the answer got lost", async () => {
  const gateway = await startDurableTestGateway();
  try {
    await gateway.request("local", "/api/me/open-loops");
    gateway.script("Eight pears.");
    const response = await start(gateway, first);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ id: sendId });
    await answered(gateway);
    const list = await (await gateway.request("local", "/api/me/open-loops")).json();
    expect(list.items).toMatchObject([{ status: "new", place: { thread: { id: sendId } }, text: "Eight pears." }]);

    const again = await start(gateway, first);
    expect(again.status).toBe(201);
    expect(await again.json()).toMatchObject({ id: sendId });
    expect((await threads(gateway)).map(({ id }) => id)).toEqual([sendId]);
    expect(await texts(gateway, sendId)).toEqual(["Count the pears.", "Eight pears."]);

    // Without a message, the route works as before.
    expect((await start(gateway, {})).status).toBe(201);
    expect(await threads(gateway)).toHaveLength(2);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("leaves no thread after a refused message, and takes the same send ID later", async () => {
  const gateway = await startDurableTestGateway();
  try {
    for (const body of [
      { message: "Count the pears." },
      { clientSendId: sendId },
      { message: "", clientSendId: sendId },
      { message: "/stop", clientSendId: sendId },
      { message: " /abort ", clientSendId: sendId },
      { message: "Count the pears.", clientSendId: "not-a-uuid" },
    ]) expect((await start(gateway, body)).status, JSON.stringify(body)).toBe(400);
    expect(await threads(gateway)).toEqual([]);

    const cli = await import("../agent-management/cli-runtimes.js");
    vi.spyOn(cli, "assertCliRuntimeRun").mockRejectedValueOnce(new Error("Your account can't run this agent."));
    const refused = await start(gateway, first);
    expect(refused.status).toBe(500);
    expect(await refused.json()).toEqual({ error: "Your account can't run this agent." });
    expect(await threads(gateway)).toEqual([]);

    gateway.script("Eight pears.");
    expect((await start(gateway, first)).status).toBe(201);
    await answered(gateway);
  } finally {
    vi.restoreAllMocks();
    await gateway.close();
  }
}, 60_000);

it("gives the files of a first message to the model and the feed, and takes no file from outside", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const inbound = path.join(gateway.home, "media", "inbound");
    await fs.mkdir(inbound, { recursive: true });
    const note = path.join(inbound, "pears.txt");
    const leaf = path.join(inbound, "leaf.png");
    const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpJzQAAAABJRU5ErkJggg==";
    await fs.writeFile(note, "The pear crate holds eight pears.");
    await fs.writeFile(leaf, Buffer.from(pixel, "base64"));
    const attachments = [
      { path: note, mimeType: "text/plain", filename: "pears.txt" },
      { path: leaf, mimeType: "image/png", filename: "leaf.png" },
    ];

    const outside = path.join(gateway.home, "secret.txt");
    await fs.writeFile(outside, "Not for the model.");
    const refused = await start(gateway, { ...first, attachments: [{ path: outside, mimeType: "text/plain" }] });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "Attachment is missing or outside the inbound media directory." });
    expect(await threads(gateway)).toEqual([]);

    // The web app sends a text for files without one.
    expect((await start(gateway, { ...first, message: "", attachments })).status).toBe(400);
    expect(await threads(gateway)).toEqual([]);

    gateway.script("Eight pears.");
    const body = { ...first, attachments };
    expect((await start(gateway, body)).status).toBe(201);
    const shown = ["Count the pears.\n\nAttachments: pears.txt, leaf.png", "Eight pears."];
    await vi.waitFor(async () => expect(await texts(gateway, sendId)).toEqual(shown), { timeout: 20_000 });
    const input = JSON.stringify(gateway.requests.at(-1)!.messages);
    expect(input).toContain("The pear crate holds eight pears.");
    expect(input).toContain(JSON.stringify({ type: "image", mimeType: "image/png", data: pixel }).slice(1, -1));

    expect((await start(gateway, body)).status).toBe(201);
    expect((await threads(gateway)).map(({ id }) => id)).toEqual([sendId]);
    expect(await texts(gateway, sendId)).toEqual(shown);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("never gives or changes the thread of another user for a send ID that is taken", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true });
  try {
    gateway.script("Eight pears.");
    expect((await start(gateway, first, "alice")).status).toBe(201);
    await answered(gateway, "alice");
    const taken = await start(gateway, { message: "Show me the pears.", clientSendId: sendId }, "bob");
    expect(taken.status).toBe(404);
    expect(await taken.json()).toEqual({ error: "Thread not found" });
    expect(await threads(gateway, "bob")).toEqual([]);
    expect((await threads(gateway, "alice")).map(({ id }) => id)).toEqual([sendId]);
    expect(await texts(gateway, sendId, "alice")).toEqual(["Count the pears.", "Eight pears."]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses a send ID of a thread that was not started by it, and keeps that thread", async () => {
  const gateway = await startDurableTestGateway();
  try {
    const { id } = await (await start(gateway, {})).json() as { id: string };
    gateway.script("Eight pears.");
    expect((await gateway.send("local", "Hello.", { clientSendId: "hello", sessionId: "thread:" + id })).status).toBe(202);
    const reuse = { message: "Count the pears.", clientSendId: id };
    expect((await start(gateway, reuse)).status).toBe(409);
    await gateway.request("local", `/api/agents/pilot/threads/${id}/close`, json({ generation: 1 }));
    expect((await start(gateway, reuse)).status).toBe(409);
    expect((await threads(gateway)).map((thread) => thread.id)).toEqual([id]);
    expect(await texts(gateway, id)).toEqual(["Hello.", "Eight pears."]);
    // The checks of a send also hold here.
    expect((await start(gateway, { ...first, projectId: "orchard" })).status).toBe(400);
    const attached = { ...first, attachments: [{ path: "/tmp/pears.txt", mimeType: "text/plain" }] };
    expect((await start(gateway, attached)).status).toBe(400);
    expect(await threads(gateway)).toHaveLength(1);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("answers a posted item without a chat in one thread, which the next item under that key has", async () => {
  const gateway = await startDurableTestGateway({
    fixtureExtensions: async () => [(await import("../durable-mode/open-loops-extension.js")).openLoopsExtension],
  });
  try {
    const items = async () => (await (await gateway.request("local", "/api/me/open-loops")).json()).items as
      { id: string; at: number; place: object }[];
    await items();
    const post = async (question: string) => {
      const { createExtensionContext } = await import("../extensions/context.js");
      const { loadConfig } = await import("../config/index.js");
      const run = { agentId: "pilot", sessionId: "scheduler:beds:1", runId: "1" };
      const { token } = createExtensionContext(loadConfig()).mintToolToken!(run);
      const args = { key: "ORC-1", question, context: "Two gates are built." };
      expect((await gateway.request("local", "/internal/tools",
        json({ tool: "open_loops_post", args, agentToken: token, ...run }))).status).toBe(200);
    };
    await post("Which gate should open?");
    const [item] = await items();
    expect(item).toMatchObject({ place: { kind: "none" } });

    gateway.script("Eight pears.");
    expect((await start(gateway, first)).status).toBe(201);
    expect((await gateway.request("local", "/api/me/open-loops/handled",
      { ...json({ id: item!.id, at: item!.at, handled: true, thread: sendId }), method: "PUT" })).status).toBe(200);
    await answered(gateway);
    expect((await threads(gateway)).map(({ id }) => id)).toEqual([sendId]);

    await post("Which gate opens today?");
    expect(await items()).toContainEqual(expect.objectContaining(
      { key: "ORC-1", place: { kind: "thread", thread: expect.objectContaining({ id: sendId }) } }));
  } finally {
    await gateway.close();
  }
}, 60_000);
