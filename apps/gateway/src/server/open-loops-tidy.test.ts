import fs from "node:fs/promises";
import path from "node:path";
import type { ExtensionContext } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createSession } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { MemoryDoc } from "../durable/memory.js";
import { MainMap } from "../durable/state.js";
import { durableStorePath } from "../durable/store-path.js";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];
type Loop = { id: string; status: string; text: string };
type Store = ReturnType<typeof createSession>;

const json = (method: string, body: object) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function call(gateway: Gateway, user: User, pathname: string, method = "GET", body?: object) {
  const response = await gateway.request(user, pathname, body ? json(method, body) : { method });
  expect(response.ok, method + " " + pathname + " " + response.status).toBe(true);
  return response.json();
}
const page = async (gateway: Gateway, user: User = "local") =>
  (await call(gateway, user, "/api/me/open-loops")) as { items: Loop[]; closed: { text: string; closed: { reason?: string } }[] };

const on = { openLoopsTidy: { enabled: true, time: "23:59" } };

/** The real Open loops extension. */
const start = (options: Parameters<typeof startDurableTestGateway>[0] = {}) => startDurableTestGateway({
  async fixtureExtensions() {
    return [(await import("../durable-mode/open-loops-extension.js")).openLoopsExtension];
  },
  async startChannels(ctx) {
    const { openLoopsExtension } = await import("../durable-mode/open-loops-extension.js");
    await openLoopsExtension.start(ctx);
    return () => openLoopsExtension.stop();
  },
  extraConfig: on,
  ...options,
});

/** A time of today, or of a day after it. */
function at(hours: number, minutes: number, days = 0) {
  const time = new Date();
  time.setDate(time.getDate() + days);
  time.setHours(hours, minutes, 0, 0);
  return time;
}
const check = async (now = at(23, 59)) => (await import("../durable-mode/open-loops-tidy.js")).checkOpenLoopsTidy(now);

/** Reads or writes the agent's store while the gateway is stopped. */
async function offline(gateway: Gateway, use: (store: Store) => Promise<void>) {
  await gateway.restart(undefined, async () => {
    const store = createSession(await openNodeSqliteStorage(durableStorePath(path.join(gateway.home, "agents", "pilot"))));
    try {
      await use(store);
    } finally {
      await store.close(BACKGROUND_CONTEXT);
    }
  });
}

const day = 24 * 3_600_000;
const loop = (id: string, title: string, days = 10, more: object = {}) =>
  ({ id, kind: "open" as const, title, note: title + " note.", refs: [], updatedAt: Date.now() - days * day, ...more });

/** Puts open loops into memory documents. */
async function seed(gateway: Gateway, documents: Record<string, object[]>) {
  await offline(gateway, async (store) => {
    await store.commit(async (tx) => {
      for (const [key, topics] of Object.entries(documents)) (await tx.doc(MemoryDoc, key, null)).topics.push(...topics as never[]);
    }, BACKGROUND_CONTEXT);
  });
}

let sent = 0;
/** A first chat, so that the agent has a store and a Main. */
async function chat(gateway: Gateway, user: User = "local") {
  gateway.script("Hello.");
  expect((await gateway.send(user, "Hello.", { clientSendId: "chat-" + ++sent })).status).toBe(202);
}

type Prompt = { loops: Record<string, unknown>[]; waitingQuestions: string[] };
/** The text of the last user message of a model request. */
function lastInput(request: Gateway["requests"][number]) {
  const message = request.messages.filter(({ role }) => role === "user").at(-1)!;
  const content = message.content as string | { text?: string }[];
  return typeof content === "string" ? content : content.map(({ text }) => text ?? "").join("");
}
/** The data of each tidy prompt that reached the model. */
const prompts = (gateway: Gateway) => gateway.requests.map(lastInput)
  .filter((text) => text.startsWith("This is the daily tidy run"))
  .map((text) => ({ text, ...JSON.parse(text.slice(text.indexOf("\n{") + 1)) as Prompt }));
const titles = ({ loops }: Prompt) => loops.map(({ title }) => title).sort();

it("starts one run with the loops of a person who has open loops, after the time, once a day", async () => {
  const gateway = await start();
  try {
    await chat(gateway);
    await seed(gateway, { "user:local": [
      loop("t_1", "Order the seeds", 10, { waitsOn: "user", question: "Which seeds?", due: "2027-03-01" }),
      { id: "t_2", kind: "open", title: "Paint the fence", note: "Paint the fence note.", refs: [] },
    ] });
    await call(gateway, "local", "/api/me/open-loops/posts", "POST", { agent: "pilot", key: "gate", question: "Which gate opens?", context: "" });
    gateway.requests.length = 0;

    await check(at(23, 58));
    expect(gateway.requests).toEqual([]);

    gateway.script("Tidied.");
    await check();
    const [prompt, ...rest] = prompts(gateway);
    expect(rest).toEqual([]);
    const ids = Object.fromEntries((await page(gateway)).items.map(({ text, id }) => [text, id]));
    expect(prompt!.loops).toEqual([
      { id: ids["Which seeds?"], title: "Order the seeds", note: "Order the seeds note.", daysSinceUpdate: 10,
        place: "private chat", waitsOn: "user", question: "Which seeds?", due: "2027-03-01" },
      { id: ids["Paint the fence"], title: "Paint the fence", note: "Paint the fence note.", daysSinceUpdate: "no date",
        place: "private chat" },
    ]);
    expect(prompt!.waitingQuestions).toEqual(["Which gate opens?"]);

    const calls = gateway.requests.length;
    await check();
    await gateway.restart();
    await check();
    expect(gateway.requests).toHaveLength(calls);

    gateway.script("Tidied.");
    await check(at(23, 59, 1));
    expect(prompts(gateway)).toHaveLength(2);
  } finally {
    await gateway.close();
  }
}, 90_000);

/** Changes the setting as the hot reload of a running gateway does. */
async function setting(value: object) {
  const file = path.join(process.env.MAGE_HOME!, "mage.json");
  const config = JSON.parse(await fs.readFile(file, "utf8")) as object;
  await fs.writeFile(file, JSON.stringify({ ...config, openLoopsTidy: value }));
  const { reloadConfig, setLoadedConfig } = await import("../config/index.js");
  setLoadedConfig(reloadConfig());
}

it("starts no run while the setting is absent or off, and applies a change without a restart", async () => {
  const gateway = await start({ extraConfig: {} });
  try {
    await chat(gateway);
    await seed(gateway, { "user:local": [loop("t_1", "Order the seeds")] });
    gateway.requests.length = 0;
    await check();
    await setting({ enabled: false, time: "23:59" });
    await check();
    expect(gateway.requests).toEqual([]);

    await setting({ enabled: true, time: "23:59" });
    gateway.script("Tidied.");
    await check();
    expect(prompts(gateway)).toHaveLength(1);

    await setting({ enabled: false });
    await check(at(23, 59, 1));
    expect(prompts(gateway)).toHaveLength(1);

    // The default time is 04:00.
    await setting({ enabled: true });
    await check(at(3, 59, 2));
    expect(prompts(gateway)).toHaveLength(1);
    gateway.script("Tidied.");
    await check(at(4, 0, 2));
    expect(prompts(gateway)).toHaveLength(2);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("makes no model call for an agent without open loops", async () => {
  const gateway = await start();
  try {
    await chat(gateway);
    await call(gateway, "local", "/api/me/open-loops/posts", "POST", { agent: "pilot", key: "gate", question: "Which gate opens?", context: "" });
    gateway.requests.length = 0;
    await check();
    expect(gateway.requests).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 90_000);

/** Several users, the real scheduler, and the channel and job inputs of the extensions. */
async function shared(options: Parameters<typeof startDurableTestGateway>[0] = {}) {
  let inputs!: ExtensionContext;
  const gateway = await start({
    multiUser: true,
    async fixtureExtensions() {
      const { schedulerExtension } = await import("@mage/extension-scheduler");
      const { openLoopsExtension } = await import("../durable-mode/open-loops-extension.js");
      const { api } = await import("./api.core.js");
      schedulerExtension.registerRoutes(api);
      return [schedulerExtension, openLoopsExtension];
    },
    async startChannels(ctx) {
      inputs = ctx;
      const { schedulerExtension } = await import("@mage/extension-scheduler");
      const { openLoopsExtension } = await import("../durable-mode/open-loops-extension.js");
      await openLoopsExtension.start(ctx);
      await schedulerExtension.start(ctx);
      return async () => {
        await schedulerExtension.stop();
        await openLoopsExtension.stop();
      };
    },
    ...options,
  });
  return { gateway, inputs: () => inputs };
}

/** A team job that ran once, so that it has a memory. */
async function teamJob(gateway: Gateway, name: string) {
  const { id } = await call(gateway, "alice", "/api/schedules", "POST", {
    agentId: "pilot", name, credentialMode: "team", schedule: { cron: "0 0 1 1 *", tz: "Europe/Paris" },
    payload: { message: "Count the beds." }, deliver: [],
  }) as { id: string };
  gateway.script("Counted.");
  expect((await gateway.request("alice", `/api/schedules/pilot/${id}/run`, { method: "POST" })).status).toBe(202);
  await vi.waitFor(async () => {
    const jobs = await call(gateway, "alice", "/api/schedules?agent=pilot") as { id: string; state?: { lastRunAtMs?: number; runningForMs?: number } }[];
    const { state } = jobs.find((job) => job.id === id)!;
    expect(state?.lastRunAtMs).toBeDefined();
    expect(state?.runningForMs).toBeUndefined();
  }, { timeout: 15_000 });
  return id;
}

it("gives each person their own private loops, each room loop once, and team job loops to an admin", async () => {
  const { gateway } = await shared();
  try {
    await chat(gateway, "alice");
    await chat(gateway, "bob");
    const active = await teamJob(gateway, "Water beds");
    const gone = await teamJob(gateway, "Weed beds");
    expect((await gateway.request("alice", "/api/schedules/pilot/" + gone, { method: "DELETE" })).ok).toBe(true);
    const room = await call(gateway, "alice", "/api/chat-projects", "POST", { name: "Orchard" }) as { id: string };
    await call(gateway, "alice", `/api/rooms/${room.id}/agents`, "POST", { agentId: "pilot" });
    await call(gateway, "alice", `/api/rooms/${room.id}/members`, "POST", { userId: gateway.accountId("bob"), mode: "write" });
    // Carol does not use continuous sessions.
    const teamMemory: Record<string, object[]> = {};
    await offline(gateway, async (store) => {
      await store.commit(async (tx) => {
        const parents = (await tx.doc(MainMap)).teamParents!;
        teamMemory["shared:" + parents["teamjob:" + active]!.id] = [loop("t_1", "Active job loop")];
        teamMemory["shared:" + parents["teamjob:" + gone]!.id] = [loop("t_1", "Gone job loop")];
      }, BACKGROUND_CONTEXT);
    });
    await seed(gateway, {
      ["user:" + gateway.accountId("alice")]: [loop("t_1", "Alice fence")],
      ["user:" + gateway.accountId("bob")]: [loop("t_1", "Bob roof")],
      ["user:" + gateway.accountId("carol")]: [loop("t_1", "Carol gate")],
      ["room:" + room.id]: [loop("t_1", "Room shed")],
      ...teamMemory,
    });
    gateway.requests.length = 0;

    gateway.script("Tidied.", "Tidied.");
    await check();
    const found = prompts(gateway);
    expect(found.map(titles)).toEqual(expect.arrayContaining([
      ["Active job loop", "Alice fence", "Gone job loop", "Room shed"],
      ["Bob roof"],
    ]));
    expect(found).toHaveLength(2);
    const alice = found.find((prompt) => titles(prompt).includes("Alice fence"))!;
    expect(Object.fromEntries(alice.loops.map(({ title, place, job }) => [title, [place, job ?? "none"]]))).toEqual({
      "Alice fence": ["private chat", "none"],
      "Room shed": ["room \"Orchard\"", "none"],
      "Active job loop": ["team job \"Water beds\"", "none"],
      "Gone job loop": ["team job \"Weed beds\"", "deleted"],
    });
  } finally {
    await gateway.close();
  }
}, 180_000);

/** The number of conversations that the memory keeper reads for this memory. */
async function sources(gateway: Gateway) {
  let found = 0;
  await offline(gateway, async (store) => {
    await store.commit(async (tx) => {
      found = Object.keys((await tx.doc(MemoryDoc, "user:local", null)).sources ?? {}).length;
    }, BACKGROUND_CONTEXT);
  });
  return found;
}

/** What Main holds after the run, as the model reads it in the next turn of Main. */
async function main(gateway: Gateway) {
  await chat(gateway);
  return JSON.stringify(gateway.requests.at(-1)!.messages);
}

it("writes nothing in Main and adds no memory source, also after a restart during the run", async () => {
  const gateway = await start();
  try {
    await chat(gateway);
    await seed(gateway, { "user:local": [loop("t_1", "Order the seeds")] });
    const before = await sources(gateway);

    gateway.script("Tidied the first day.");
    await check();
    expect(await sources(gateway)).toBe(before);
    expect(await main(gateway)).not.toContain("Open loops tidy");

    // The model does not answer before the gateway stops.
    const held = (_model: string, signal?: AbortSignal) => new Promise<{ errorMessage: string }>((resolve) => {
      signal?.addEventListener("abort", () => resolve({ errorMessage: "stopped" }));
    });
    gateway.script(held, "Tidied the second day.");
    const pending = check(at(23, 59, 1));
    await vi.waitFor(() => expect(prompts(gateway)).toHaveLength(2));
    await gateway.restart();
    await pending;
    // The next check finds the run of the day by its key, and waits for it.
    await check(at(23, 59, 1));
    await vi.waitFor(() => expect(prompts(gateway)).toHaveLength(3));
    expect(await main(gateway)).not.toContain("Open loops tidy");
    expect(await sources(gateway)).toBe(before);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives one log line for each run, with no loop text, and no retry of a failed run on that day", async () => {
  let lines: string[] = [];
  const gateway = await start({
    async startChannels(ctx) {
      const { openLoopsExtension } = await import("../durable-mode/open-loops-extension.js");
      const log = (message: string) => { lines.push(message); };
      await openLoopsExtension.start({ ...ctx, logger: { info: log, warn: log, error: log } });
      return () => openLoopsExtension.stop();
    },
  });
  try {
    await chat(gateway);
    await seed(gateway, { "user:local": [loop("t_1", "Order the seeds"), loop("t_2", "Paint the fence")] });
    lines = [];

    gateway.script("Tidied.");
    await check();
    expect(lines).toEqual([expect.stringMatching(/^\[openLoops\] tidy agent=pilot loops=2 result=done duration=\d+ms$/)]);

    lines = [];
    gateway.script({ errorMessage: "invalid request: fixture" });
    await check(at(23, 59, 1));
    const calls = gateway.requests.length;
    await check(at(23, 59, 1));
    expect(gateway.requests).toHaveLength(calls);
    expect(lines).toEqual([expect.stringMatching(/^\[openLoops\] tidy agent=pilot loops=2 result=failed duration=\d+ms$/)]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("starts no further run of the day when the setting goes off during a pass", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await chat(gateway, "alice");
    await chat(gateway, "bob");
    await seed(gateway, {
      ["user:" + gateway.accountId("alice")]: [loop("t_1", "Alice fence")],
      ["user:" + gateway.accountId("bob")]: [loop("t_1", "Bob roof")],
    });
    gateway.requests.length = 0;
    gateway.script(async () => {
      await setting({ enabled: false });
      return "Tidied.";
    }, "Tidied.");
    await check();
    expect(prompts(gateway)).toHaveLength(1);
  } finally {
    await gateway.close();
  }
}, 90_000);

// A large context: the test model otherwise compacts the loaded tools away between two calls of one run.
const roomy = { fauxLimits: { contextWindow: 200_000, maxTokens: 8_000 } };
const loadTools = { tool: "tool_search", args: { query: "open_loops_withdraw open_loops_tag", limit: 5 } };
let runs = 0;
/** One tidy run with these tool calls, on a new day. Returns the text of each result. */
async function tidy(gateway: Gateway, days: number, ...calls: { tool: string; args: object }[]) {
  const steps = calls.map((step, index) => ({ ...step, args: step.args as Record<string, string>, id: `tidy-${++runs}-${index}` }));
  gateway.script(...(steps.length ? [loadTools, ...steps] : []), "Tidied.");
  await check(at(23, 59, days));
  return steps.map(({ id }) => {
    const message = gateway.requests.flatMap(({ messages }) => messages)
      .find((item) => item.role === "toolResult" && item.toolCallId === id) as { content: { text?: string }[] };
    return message.content.map(({ text }) => text ?? "").join("");
  });
}
const lastPrompt = (gateway: Gateway) => prompts(gateway).at(-1)!;
const idOf = (gateway: Gateway, title: string) => lastPrompt(gateway).loops.find((found) => found.title === title)!.id as string;
const rows = async (gateway: Gateway) => (await page(gateway)).items
  .filter(({ id }) => id.length > 0).map(({ status, text }) => [status, text]);
const ask = (id: string, question: string) =>
  ({ tool: "open_loops_tag", args: { id, waitsOn: "user", question, closeOrKeep: true } });

it("asks once: a second close-or-keep question for a loop is refused and changes nothing", async () => {
  const gateway = await start(roomy);
  try {
    await chat(gateway);
    await seed(gateway, { "user:local": [loop("t_1", "Order the seeds")] });
    await tidy(gateway, 0);
    const id = idOf(gateway, "Order the seeds");

    const [asked] = await tidy(gateway, 1, ask(id, "Close or keep the seeds?"));
    expect(asked).toBe('{"status":"tagged"}');
    expect(await rows(gateway)).toContainEqual(["waiting", "Close or keep the seeds?"]);

    const [again, cleared] = await tidy(gateway, 2, ask(id, "Seeds: close or keep?"),
      { tool: "open_loops_tag", args: { id, waitsOn: null, closeOrKeep: true } });
    expect(again).toContain("This loop already had a close-or-keep question. Never ask it again.");
    expect(cleared).toContain("closeOrKeep needs a waitsOn");
    expect(await rows(gateway)).toContainEqual(["waiting", "Close or keep the seeds?"]);

    // Without a person to wait for, the loop is kept.
    await tidy(gateway, 3, { tool: "open_loops_tag", args: { id, waitsOn: null } });
    await tidy(gateway, 4);
    expect(lastPrompt(gateway).loops).toEqual([expect.objectContaining({ id, kept: true })]);
  } finally {
    await gateway.close();
  }
}, 120_000);

const handled = (gateway: Gateway, id: string, more: object = {}) =>
  call(gateway, "local", "/api/me/open-loops/handled", "PUT", { id, at: 0, handled: true, ...more });

it("keeps a loop open after a reply to its close-or-keep question, and closes another one as before", async () => {
  const gateway = await start(roomy);
  try {
    await chat(gateway);
    await seed(gateway, { "user:local": [
      loop("t_1", "Order the seeds"),
      loop("t_2", "Paint the fence", 10, { waitsOn: "user", question: "Which paint?" }),
      loop("t_3", "Fix the gate"),
    ] });
    await tidy(gateway, 0);
    const [seeds, fence, gate] = ["Order the seeds", "Paint the fence", "Fix the gate"].map((title) => idOf(gateway, title));
    await tidy(gateway, 1, ask(seeds!, "Close or keep the seeds?"), ask(gate!, "Close or keep the gate?"));

    await handled(gateway, seeds!, { reply: true });
    await handled(gateway, fence!, { reply: true });
    expect(await rows(gateway)).toEqual(expect.arrayContaining([["quiet", "Order the seeds"], ["waiting", "Close or keep the gate?"]]));
    expect((await page(gateway)).closed.map(({ text }) => text)).toEqual([]);
    await tidy(gateway, 2);
    expect(titles(lastPrompt(gateway))).toEqual(["Fix the gate", "Order the seeds"]);
    const kept = lastPrompt(gateway).loops.find(({ title }) => title === "Order the seeds")!;
    expect(kept.kept).toBe(true);
    // The reply set the update date: 10 days before it, now the run of 2 days later.
    expect(kept.daysSinceUpdate).toBeLessThan(4);

    // A later ordinary question: a reply leaves the kept loop open too.
    await tidy(gateway, 3, { tool: "open_loops_tag", args: { id: seeds, waitsOn: "user", question: "Which seeds?" } });
    await handled(gateway, seeds!, { reply: true });
    expect(await rows(gateway)).toContainEqual(["quiet", "Order the seeds"]);

    // Close loop sends no reply. Reopen keeps the mark, so the question stays asked.
    await handled(gateway, seeds!);
    expect(await rows(gateway)).not.toContainEqual(["quiet", "Order the seeds"]);
    await handled(gateway, seeds!, { handled: false, reply: true });
    const [again] = await tidy(gateway, 4, ask(seeds!, "Close or keep the seeds now?"));
    expect(again).toContain("Never ask it again.");
  } finally {
    await gateway.close();
  }
}, 120_000);

it("leaves out a room loop when the agent loses the room while the loops are read", async () => {
  const { gateway } = await shared();
  try {
    await chat(gateway, "alice");
    const room = await call(gateway, "alice", "/api/chat-projects", "POST", { name: "Orchard" }) as { id: string };
    await call(gateway, "alice", `/api/rooms/${room.id}/agents`, "POST", { agentId: "pilot" });
    await seed(gateway, {
      ["user:" + gateway.accountId("alice")]: [loop("t_1", "Alice fence")],
      ["room:" + room.id]: [loop("t_1", "Room shed")],
    });
    // The job read follows the memory read: the agent leaves the room between them.
    const { getScheduler } = await import("@mage/extension-scheduler");
    const scheduler = getScheduler();
    const list = scheduler.list.bind(scheduler);
    const spy = vi.spyOn(scheduler, "list").mockImplementationOnce(async (...args) => {
      expect((await gateway.request("alice", `/api/rooms/${room.id}/agents/pilot`, { method: "DELETE" })).ok).toBe(true);
      return list(...args);
    });
    gateway.requests.length = 0;
    gateway.script("Tidied.");
    await check();
    expect(spy).toHaveBeenCalled();
    expect(prompts(gateway).map(titles)).toEqual([["Alice fence"]]);
  } finally {
    await gateway.close();
  }
}, 120_000);

it("runs the agents at the same time", async () => {
  const gateway = await start({ additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" } }] });
  try {
    await chat(gateway);
    gateway.script("Hello.");
    expect((await gateway.request("local", "/api/agents/scout/messages", json("POST", { message: "Hello.", clientSendId: "scout-hello" }))).status).toBe(202);
    await vi.waitFor(() => expect(gateway.requests).toHaveLength(2));
    await seed(gateway, { "user:local": [loop("t_1", "Order the seeds")] });
    await gateway.restart(undefined, async () => {
      const store = createSession(await openNodeSqliteStorage(durableStorePath(path.join(gateway.home, "agents", "scout"))));
      await store.commit(async (tx) => {
        (await tx.doc(MemoryDoc, "user:local", null)).topics.push(loop("t_1", "Scout the gate"));
      }, BACKGROUND_CONTEXT);
      await store.close(BACKGROUND_CONTEXT);
    });
    gateway.requests.length = 0;
    // Each model answer waits until both runs have asked the model.
    const together: boolean[] = [];
    const both = async () => {
      together.push(await vi.waitFor(() => expect(prompts(gateway)).toHaveLength(2), { timeout: 5_000 }).then(() => true, () => false));
      return "Tidied.";
    };
    gateway.script(both, both);
    await check();
    expect(together).toEqual([true, true]);
    expect(prompts(gateway).map(titles).sort()).toEqual([["Order the seeds"], ["Scout the gate"]]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("keeps the close-or-keep mark when the loop is saved again, and a reply sets the update date", async () => {
  const gateway = await start(roomy);
  try {
    await chat(gateway);
    await seed(gateway, { "user:local": [
      loop("t_1", "Order the seeds", 30, { closeOrKeep: true, waitsOn: "user", question: "Close or keep the seeds?" }),
    ] });
    const before = Date.now();
    const waiting = (await page(gateway)).items.find(({ status }) => status === "waiting")!.id;
    await handled(gateway, waiting, { reply: true });
    // A second send of the same mark, for example from another tab that still shows the question.
    await handled(gateway, waiting, { reply: true });
    const kept = (await page(gateway)).items.find(({ text }) => text === "Order the seeds") as Loop & { at: number };
    expect(kept.status).toBe("quiet");
    expect(kept.at).toBeGreaterThanOrEqual(before);

    gateway.script({ tool: "topics_update", args: { id: "t_1", action: "save", title: "Order the seeds", note: "Still wanted." } }, "Saved.");
    expect((await gateway.send("local", "Note it again.", { clientSendId: "save-again" })).status).toBe(202);
    await tidy(gateway, 0);
    expect(lastPrompt(gateway).loops).toEqual([expect.objectContaining({ note: "Still wanted.", kept: true })]);
  } finally {
    await gateway.close();
  }
}, 120_000);

it("leaves out a room question when the person loses the room while the loops are read", async () => {
  const { gateway } = await shared();
  try {
    await chat(gateway, "alice");
    await chat(gateway, "bob");
    const room = await call(gateway, "alice", "/api/chat-projects", "POST", { name: "Orchard" }) as { id: string };
    await call(gateway, "alice", `/api/rooms/${room.id}/agents`, "POST", { agentId: "pilot" });
    await call(gateway, "alice", `/api/rooms/${room.id}/members`, "POST", { userId: gateway.accountId("bob"), mode: "write" });
    gateway.script({ tool: "open_loops_post", args: { key: "shed", question: "Which shed key?", context: "" } }, "Asked.");
    await call(gateway, "bob", `/api/rooms/${room.id}/messages`, "POST", { clientSendId: "shed-ask", message: "@pilot Ask me." });
    await vi.waitFor(async () => expect((await page(gateway, "bob")).items.map(({ text }) => text)).toContain("Which shed key?"), { timeout: 15_000 });
    await seed(gateway, { ["user:" + gateway.accountId("bob")]: [loop("t_1", "Bob roof")] });

    const { getScheduler } = await import("@mage/extension-scheduler");
    const scheduler = getScheduler();
    const list = scheduler.list.bind(scheduler);
    // The first read is for alice, who has no loop. The second one is for bob.
    vi.spyOn(scheduler, "list").mockImplementationOnce(list).mockImplementationOnce(async (...args) => {
      const path = `/api/rooms/${room.id}/members/${gateway.accountId("bob")}`;
      expect((await gateway.request("alice", path, { method: "DELETE" })).ok).toBe(true);
      return list(...args);
    });
    gateway.requests.length = 0;
    gateway.script("Tidied.");
    await check();
    expect(prompts(gateway).map((prompt) => [titles(prompt), prompt.waitingQuestions])).toEqual([[["Bob roof"], []]]);
  } finally {
    await gateway.close();
  }
}, 120_000);

it("keeps a read mark through a close and its Undo, and drops it with a reply to the question", async () => {
  const gateway = await start(roomy);
  try {
    await chat(gateway);
    await seed(gateway, { "user:local": [loop("t_1", "Order the seeds")] });
    await tidy(gateway, 0);
    const id = idOf(gateway, "Order the seeds");
    const text = "Close or keep the seeds?";
    await tidy(gateway, 1, ask(id, text));
    const flags = async () => [
      ((await page(gateway)).items as { id: string; read?: boolean }[]).find((item) => item.id === id)?.read,
      (await call(gateway, "local", "/api/me/agent-activity")).waiting,
    ];
    await call(gateway, "local", "/api/me/open-loops/read", "PUT", { id, text, read: true });
    expect(await flags()).toEqual([true, false]);

    await handled(gateway, id);
    await handled(gateway, id, { handled: false });
    expect(await flags()).toEqual([true, false]);

    await handled(gateway, id, { reply: true });
    await tidy(gateway, 2, { tool: "open_loops_tag", args: { id, waitsOn: "user", question: text } });
    expect(await flags()).toEqual([false, true]);
  } finally {
    await gateway.close();
  }
}, 120_000);
