import fs from "node:fs/promises";
import path from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai-durable";
import { expect, it, vi } from "vitest";
import { fixtureThreadOwner, startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { runtimeFixture } from "../test-utils/durable-runtime.js";
import type { ExtensionContext, RuntimeMcp } from "@mage/shared";
import { bindExtensionContext } from "../extensions/context.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];
type Loop = { id: string; type: string; status: string; text: string; at: number; due?: string; href: string;
  source?: { url: string; title?: string }; key?: string; read?: boolean; agent: { id: string; name: string }; place: { kind: string; room?: { id: string }; thread?: { id: string; title: string } } };
type CheckInput = { agent: string; person: string; today: string; openQuestions: { id: string; question: string }[];
  messagesBeforeReply: string; agentReply: string };
/** What the model says about one reply. `answers` names open questions by their text. */
type Verdict = { kind?: "question" | "offer" | "none"; question?: string; due?: string; answers?: string[];
  /** Names an open question by its text. Another value goes to the gateway as an ID. */
  repeats?: string | null };

const maintenance = { provider: "anthropic", model: "claude-sonnet-5-5" };

const json = (method: string, body: object) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function call(gateway: Gateway, user: User, pathname: string, method = "GET", body?: object) {
  const response = await gateway.request(user, pathname, body ? json(method, body) : { method });
  expect(response.ok, method + " " + pathname + " " + response.status).toBe(true);
  return response.json();
}

const list = async (gateway: Gateway, user: User = "local") =>
  await call(gateway, user, "/api/me/open-loops") as { items: Loop[]; questionCheck: boolean };
const waiting = async (gateway: Gateway, user: User = "local") =>
  (await list(gateway, user)).items.filter(({ status }) => status === "waiting");
const texts = async (gateway: Gateway, user: User = "local") => (await waiting(gateway, user)).map(({ text }) => text);
const activity = async (gateway: Gateway, user: User = "local") =>
  (await call(gateway, user, "/api/me/agent-activity")).waiting as boolean;
const exchange = (gateway: Gateway, id: string, user: User = "local") =>
  gateway.request(user, "/api/me/open-loops/exchange?id=" + encodeURIComponent(id));

/** A model that answers the question check, and no other maintenance call. */
async function stubCheck(verdict: (input: CheckInput) => Verdict | string | null | Promise<Verdict | string | null>) {
  const { MaintenanceCompletion } = await import("../maintenance/completion.js");
  const inputs: CheckInput[] = [];
  vi.spyOn(MaintenanceCompletion, "complete").mockImplementation(async ({ system, prompt }) => {
    if (!system.startsWith("You read the last turn of a chat")) return null;
    const input = JSON.parse(prompt) as CheckInput;
    inputs.push(input);
    const result = await verdict(input);
    if (result === null || typeof result === "string") return result;
    const { kind = "none", question = null, due = null, answers = [] } = result;
    const repeats = input.openQuestions.find((open) => open.question === result.repeats)?.id ?? result.repeats ?? null;
    const answered = input.openQuestions.filter((open) => answers.includes(open.question)).map(({ id }) => id);
    return "```json\n" + JSON.stringify({ kind, question, repeats, due, answered }) + "\n```";
  });
  const checked = (reply: string, count = 1) => vi.waitFor(() =>
    expect(inputs.filter(({ agentReply }) => agentReply === reply).length).toBeGreaterThanOrEqual(count));
  return { inputs, checked };
}

async function thread(gateway: Gateway, title: string, user: User = "local") {
  return (await call(gateway, user, "/api/agents/pilot/threads", "POST", { title })).id as string;
}

async function ask(gateway: Gateway, message: string, reply: string, threadId?: string, user: User = "local") {
  gateway.script(reply);
  const response = await gateway.send(user, message, { clientSendId: message.replace(/\W/g, "-"), ...(threadId && { sessionId: "thread:" + threadId }) });
  expect(response.status).toBe(202);
}

const start = (options: Parameters<typeof startDurableTestGateway>[0] = {}) =>
  startDurableTestGateway({ extraConfig: { maintenance }, ...options });

it("lists a question of Main and of a private thread, with the exchange that asked it", async () => {
  const gateway = await start();
  try {
    const nursery = await thread(gateway, "Nursery");
    const check = await stubCheck(({ agentReply }) =>
      agentReply.startsWith("Which colour") ? { kind: "question", question: "Which colour should the shed get?" }
        : agentReply.startsWith("Shall I order") ? { kind: "question", question: "Should the agent order seeds?", due: "2999-03-01" }
          : agentReply.startsWith("Done") ? { kind: "offer", question: "Do you want more detail?" }
            : {});
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await ask(gateway, "Restock the nursery.", "Shall I order seeds by 1 March 2999?", nursery);
    await ask(gateway, "Count the jars.", "Done. Want more detail?");

    const items = await vi.waitFor(async () => {
      const items = await waiting(gateway);
      expect(items).toHaveLength(2);
      return items;
    });
    await check.checked("Done. Want more detail?");
    expect(items.map(({ type, text, due, place, href }) => [type, text, due, place.kind, href])).toEqual([
      ["question", "Should the agent order seeds?", "2999-03-01", "thread", "/chat/pilot?thread=" + nursery],
      ["question", "Which colour should the shed get?", undefined, "main", "/chat/pilot"],
    ]);
    expect(items[0]).toMatchObject({ agent: { id: "pilot" }, place: { thread: { id: nursery, title: "Nursery" } } });
    expect(check.inputs[0]).toMatchObject({ agent: "pilot", openQuestions: [], messagesBeforeReply: "Paint the shed.",
      agentReply: "Which colour do you want?" });
    expect((await list(gateway)).questionCheck).toBe(true);
    expect(await activity(gateway)).toBe(true);

    // The question is not the newest exchange any more.
    await ask(gateway, "Water the herbs.", "Herbs watered.");
    expect(await (await exchange(gateway, items[1]!.id)).json()).toEqual({
      request: { author: "Local user", self: true, text: "Paint the shed.", at: expect.any(Number) },
      reply: { text: "Which colour do you want?", at: items[1]!.at, message: expect.stringMatching(/^m_\d+$/) },
      mark: items[1]!.at,
    });
    await call(gateway, "local", "/api/me/agent-read", "PUT", { agentId: "pilot", seenAt: items[1]!.at, thread: null });
    expect((await list(gateway)).items.filter(({ status }) => status === "new").map(({ text }) => text)).toContain("Herbs watered.");
  } finally {
    await gateway.close();
  }
}, 40_000);

it("lists a question when the maintenance model is an OpenCode model", async () => {
  const gateway = await start({ extraConfig: { maintenance: { provider: "opencode-go", model: "claude-haiku-5-5" } } });
  const { setMaintenanceCompletionDepsForTests, resetMaintenanceCompletionDepsForTests } = await import("../maintenance/completion.js");
  const model = { ...fauxProvider({ models: [{ id: "claude-haiku-5-5" }] }).getModel(), provider: "opencode-go" };
  setMaintenanceCompletionDepsForTests({
    createRuntime: async () => ({ getModel: () => model }) as never,
    // OpenCode refuses a request that has no session ID.
    completeSimple: async (_model, _context, options) => options?.headers?.["x-opencode-session"]
      ? fauxAssistantMessage(JSON.stringify({ kind: "question", question: colour, due: null, answered: [] }))
      : fauxAssistantMessage([], { stopReason: "error", errorMessage: "400 MissingSessionID" }),
  });
  try {
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await settled(gateway, [colour]);
  } finally {
    await gateway.close();
    resetMaintenanceCompletionDepsForTests();
  }
}, 40_000);

/** A shed assistant: each reply asks, offers, reports or notes an answer. */
function shed({ messagesBeforeReply, agentReply, openQuestions }: CheckInput): Verdict {
  const answers = openQuestions.map(({ question }) => question).filter((question) =>
    (question.includes("colour") && messagesBeforeReply.includes("Green")) ||
    (question.includes("seeds") && messagesBeforeReply.includes("Order them")));
  if (agentReply.includes("Which colour")) return { kind: "question", question: "Which colour should the shed get?", answers };
  if (agentReply.includes("order seeds")) return { kind: "question", question: "Should the agent order seeds?", answers };
  if (agentReply.includes("more detail")) return { kind: "offer", question: "Do you want more detail?", answers };
  return { answers };
}

const colour = "Which colour should the shed get?";
const seeds = "Should the agent order seeds?";
const settled = (gateway: Gateway, expected: string[], user: User = "local") =>
  vi.waitFor(async () => expect(await texts(gateway, user)).toEqual(expected));

it("keeps a question through a change of subject and a restart, and removes only the answered one", async () => {
  const gateway = await start();
  try {
    let check = await stubCheck(shed);
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?");
    await settled(gateway, [colour, seeds]);
    const [first] = await waiting(gateway);

    await ask(gateway, "What is the weather?", "It rains. Want more detail?");
    await check.checked("It rains. Want more detail?");
    await settled(gateway, [colour, seeds]);
    // The same question again is not a second item: it keeps its first time and takes the new exchange.
    await ask(gateway, "And the shed?", "Which colour, then?");
    await vi.waitFor(async () => expect(await (await exchange(gateway, first!.id)).json()).toMatchObject({
      request: { text: "And the shed?" }, reply: { text: "Which colour, then?" },
    }));
    expect((await waiting(gateway)).map(({ id, at }) => [id, at])).toContainEqual([first!.id, first!.at]);
    expect(await texts(gateway)).toHaveLength(2);

    await gateway.restart();
    check = await stubCheck(shed);
    expect(await texts(gateway)).toEqual([colour, seeds]);
    await ask(gateway, "Green, please.", "Noted.");
    await settled(gateway, [seeds]);
    expect(await activity(gateway)).toBe(true);
    await ask(gateway, "Order them.", "Ordered.");
    await settled(gateway, []);
    expect(await activity(gateway)).toBe(false);
    // No agent closed an answered question.
    expect((await call(gateway, "local", "/api/me/open-loops")).closed).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

const greener = "Which colour should the shed and the gate get?";

it("updates the item of a question that its agent asks again with other words", async () => {
  const gateway = await start();
  try {
    await stubCheck(({ agentReply }) =>
      agentReply.startsWith("Which colour do") ? { kind: "question", question: colour, due: "2999-03-01" }
        : agentReply.startsWith("And the gate") ? { kind: "question", question: greener, repeats: colour }
          : agentReply === "Noted." ? { answers: [greener] } : {});
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await settled(gateway, [colour]);
    const [first] = await waiting(gateway);
    expect(first!.due).toBe("2999-03-01");

    await ask(gateway, "Check the gate first.", "And the gate: which colour for both?");
    await settled(gateway, [greener]);
    const [updated] = await waiting(gateway);
    expect([updated!.id, updated!.at, updated!.due]).toEqual([first!.id, first!.at, undefined]);
    expect(await (await exchange(gateway, first!.id)).json()).toMatchObject({
      request: { text: "Check the gate first." }, reply: { text: "And the gate: which colour for both?" },
    });

    await ask(gateway, "Green.", "Noted.");
    await settled(gateway, []);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps a second item when the check names no open question as repeated", async () => {
  const gateway = await start();
  try {
    await stubCheck(({ agentReply }) =>
      agentReply.startsWith("Which colour") ? { kind: "question", question: colour }
        : agentReply.startsWith("And the gate") ? { kind: "question", question: greener, repeats: null }
          : { kind: "question", question: seeds, repeats: "q_unknown" });
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await settled(gateway, [colour]);
    await ask(gateway, "Check the gate first.", "And the gate: which colour for both?");
    await settled(gateway, [colour, greener]);
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?");
    await settled(gateway, [colour, greener, seeds]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps the question of each agent of a room, also when the check names the other one as repeated", async () => {
  const gateway = await start({ additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" } }] });
  try {
    await stubCheck(({ agentReply }) => agentReply.startsWith("Which colour")
      ? { kind: "question", question: colour } : { kind: "question", question: greener, repeats: colour });
    const room = await createRoom(gateway);
    await call(gateway, "local", room.path + "/agents", "POST", { agentId: "scout" });
    await turn(gateway, room.path, "@pilot Paint the shed.", "Which colour do you want?");
    await settled(gateway, [colour]);
    await turn(gateway, room.path, "@scout And the gate?", "And the gate: which colour for both?");
    await settled(gateway, [colour, greener]);
    expect((await waiting(gateway)).map(({ agent }) => agent.id)).toEqual(["pilot", "scout"]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("drops a due date before the day of the check, and keeps one of that day", async () => {
  const gateway = await start();
  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 31, 12, 0));
    await stubCheck(({ agentReply }) => agentReply.startsWith("Which colour")
      ? { kind: "question", question: colour, due: "2026-12-30" } : { kind: "question", question: seeds, due: "2026-12-31" });
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await settled(gateway, [colour]);
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?");
    await vi.waitFor(async () => expect((await waiting(gateway)).map(({ text, due }) => [text, due]).sort())
      .toEqual([[seeds, "2026-12-31"], [colour, undefined]]));
  } finally {
    vi.useRealTimers();
    await gateway.close();
  }
}, 60_000);

it("removes the questions of a private thread that the person closes", async () => {
  const gateway = await start();
  try {
    const nursery = await thread(gateway, "Nursery");
    await stubCheck(shed);
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?", nursery);
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await settled(gateway, [seeds, colour]);

    await call(gateway, "local", `/api/agents/pilot/threads/${nursery}/close`, "POST", { generation: 1 });
    expect(await texts(gateway)).toEqual([colour]);
    // It does not come back with the thread.
    await call(gateway, "local", `/api/agents/pilot/threads/${nursery}/reopen`, "POST");
    expect(await texts(gateway)).toEqual([colour]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("changes nothing after a failed check, and does not wait for a slow one", async () => {
  const gateway = await start();
  try {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const check = await stubCheck(async (input) => {
      if (input.agentReply.includes("nothing")) return null;
      if (input.agentReply.includes("garbage")) return "I think {\"kind\": \"maybe\"}";
      if (input.agentReply.includes("slow")) await held;
      return shed(input);
    });
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await settled(gateway, [colour]);
    expect((await list(gateway)).items.map(({ status }) => status)).toEqual(["waiting"]);

    // Both runs answer the open question, but a failed check changes nothing.
    await ask(gateway, "Green.", "A nothing reply.");
    await ask(gateway, "Green again.", "A garbage reply.");
    await check.checked("A garbage reply.");
    expect(await texts(gateway)).toEqual([colour]);

    // `ask` returns only when the reply is complete, while the check still runs.
    await ask(gateway, "Restock slowly.", "A slow one. Shall I order seeds?");
    await check.checked("A slow one. Shall I order seeds?");
    expect(await texts(gateway)).toEqual([colour]);
    release();
    await settled(gateway, [colour, seeds]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("runs no check without a maintenance model, and shows the stored questions when one is set again", async () => {
  const gateway = await start();
  try {
    const check = await stubCheck(shed);
    const { reloadConfig } = await import("../config/index.js");
    const file = path.join(gateway.home, "mage.json");
    const setModel = (model?: typeof maintenance) => gateway.restart(undefined, async () => {
      await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, "utf8")), maintenance: model }));
      reloadConfig();
    });
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await settled(gateway, [colour]);

    await setModel();
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?");
    expect(await list(gateway)).toMatchObject({ questionCheck: false });
    expect(await waiting(gateway)).toEqual([]);
    expect(await activity(gateway)).toBe(false);
    expect(check.inputs).toHaveLength(1);

    await setModel(maintenance);
    expect(await list(gateway)).toMatchObject({ questionCheck: true });
    expect(await texts(gateway)).toEqual([colour]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("stores nothing for a reply that still waited for its check when the person closed the thread", async () => {
  const gateway = await start();
  try {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const check = await stubCheck(async (input) => {
      if (input.agentReply === "Which colour do you want?") await held;
      return shed(input);
    });
    const nursery = await thread(gateway, "Nursery");
    await ask(gateway, "Paint the shed.", "Which colour do you want?", nursery);
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?", nursery);
    await call(gateway, "local", `/api/agents/pilot/threads/${nursery}/close`, "POST", { generation: 1 });
    release();
    // A later reply of another chat shows that the gateway still checks.
    await ask(gateway, "Water the herbs.", "Which colour for the gate?");
    await settled(gateway, [colour]);
    await check.checked("Shall I order seeds?");
    expect((await waiting(gateway)).map(({ place }) => place.kind)).toEqual(["main"]);
    expect(await texts(gateway)).toEqual([colour]);
  } finally {
    await gateway.close();
  }
}, 60_000);

const say = (gateway: Gateway, path: string, message: string, user: User = "local") =>
  call(gateway, user, path + "/messages", "POST", { clientSendId: message.replace(/\W/g, "-"), message });

const lastText = (gateway: Gateway, path: string, text: string, user: User = "local") => vi.waitFor(async () => {
  const feed = await call(gateway, user, path + "/feed");
  expect(feed.items.at(-1)).toMatchObject({ text });
  expect(feed.roomRuns).toEqual([]);
});

async function createRoom(gateway: Gateway, user: User = "local", name = "Orchard") {
  const { id } = await call(gateway, user, "/api/chat-projects", "POST", { name }) as { id: string };
  await call(gateway, user, `/api/rooms/${id}/agents`, "POST", { agentId: "pilot" });
  return { id, path: "/api/rooms/" + id };
}

/** One message to the agent of a room or room thread, and its reply. */
async function turn(gateway: Gateway, path: string, message: string, reply: string, user: User = "local") {
  gateway.script(reply);
  await say(gateway, path, message, user);
  await lastText(gateway, path, reply, user);
}

it("lists the questions of a room and a room thread until they are answered, closed or deleted", async () => {
  let later = 0;
  const gateway = await start({ now: () => Date.now() + later, threadSweepIntervalMs: 20 });
  try {
    const check = await stubCheck(shed);
    const room = await createRoom(gateway);
    const threadId = (await call(gateway, "local", room.path + "/threads", "POST", {})).id as string;
    const side = room.path + "/threads/" + threadId;
    await turn(gateway, room.path, "@pilot Paint the shed.", "Which colour do you want?");
    await settled(gateway, [colour]);
    await turn(gateway, side, "@pilot Restock the nursery.", "Shall I order seeds?");
    await settled(gateway, [colour, seeds]);

    const [inRoom, inThread] = await waiting(gateway);
    expect(inRoom).toMatchObject({ agent: { id: "pilot", name: "pilot" }, href: "/rooms/" + room.id,
      place: { kind: "room", room: { id: room.id, name: "Orchard" } } });
    expect(inThread).toMatchObject({ href: `/rooms/${room.id}?thread=${threadId}`, place: { kind: "room-thread", thread: { id: threadId } } });
    expect(await (await exchange(gateway, inRoom!.id)).json()).toMatchObject({
      request: { author: "Local user", self: true, text: "@pilot Paint the shed." },
      reply: { text: "Which colour do you want?" }, mark: 2,
    });
    expect(check.inputs[0]!.messagesBeforeReply).toBe("[Local user] @pilot Paint the shed.");

    // The thread closes by itself after 24 idle hours.
    later = 25 * 60 * 60 * 1000;
    await vi.waitFor(async () => expect(await call(gateway, "local", room.path + "/feed")).toSatisfy(
      (feed) => JSON.stringify(feed).includes("closed]")));
    expect(await texts(gateway)).toEqual([colour, seeds]);

    // An answer without a mention wakes nobody. The next reply of the agent sees it.
    await say(gateway, room.path, "Green, please.");
    await turn(gateway, room.path, "@pilot Water the herbs.", "Herbs watered.");
    await settled(gateway, [seeds]);
    expect(check.inputs.at(-1)!.messagesBeforeReply).toBe(
      "[pilot] Which colour do you want?\n[Thread digest] [thread \"@pilot Restock the nursery.\" closed] Shall I order seeds?\n" +
      "[Local user] Green, please.\n[Local user] @pilot Water the herbs.");

    await turn(gateway, side, "@pilot Still there?", "Yes.");
    await call(gateway, "local", side + "/close", "POST", { generation: 2 });
    expect(await texts(gateway)).toEqual([]);

    await turn(gateway, room.path, "@pilot Paint the gate.", "Which colour for the gate?");
    await settled(gateway, [colour]);
    await call(gateway, "local", "/api/chat-projects/" + room.id, "DELETE");
    expect(await texts(gateway)).toEqual([]);
    expect(await activity(gateway)).toBe(false);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives a room question only to the person it is for, also when another person starts the next run", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await stubCheck((input) => {
      // The reply names bob: the model finds the question in his inbox.
      if (input.agentReply.startsWith("bob,")) {
        return input.person === "bob" ? { kind: "question", question: "Should the agent order seeds?" }
          : { kind: "question", question: "This question is for bob." };
      }
      return shed(input);
    });
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    const events = { alice: await gateway.socket("alice"), bob: await gateway.socket("bob") };
    for (const socket of Object.values(events)) {
      socket.send({ type: "subscribeStatus" });
      await socket.flush();
    }
    const frames = (user: "alice" | "bob") => events[user].events.filter(({ type }) => type === "agent_activity").length;

    await turn(gateway, room.path, "@pilot Paint the shed.", "Which colour do you want?", "alice");
    await settled(gateway, [colour], "alice");
    expect(await texts(gateway, "bob")).toEqual([]);
    expect(await activity(gateway, "bob")).toBe(false);
    const [mine] = await waiting(gateway, "alice");
    expect((await exchange(gateway, mine!.id, "bob")).status).toBe(404);
    await vi.waitFor(() => expect(frames("alice")).toBeGreaterThan(0));
    expect(frames("bob")).toBe(0);

    // alice answers without a mention, and bob starts the next run.
    await say(gateway, room.path, "Green, please.", "alice");
    await turn(gateway, room.path, "@pilot Water the herbs.", "Herbs watered.", "bob");
    await settled(gateway, [], "alice");

    // alice starts a run whose reply asks bob, who wrote here before.
    await turn(gateway, room.path, "@pilot Ask about the seeds.", "bob, shall I order seeds?", "alice");
    await settled(gateway, [seeds], "bob");
    expect(await texts(gateway, "alice")).toEqual([]);
    expect(await activity(gateway, "bob")).toBe(true);
    await vi.waitFor(() => expect(frames("bob")).toBeGreaterThan(0));

    await call(gateway, "alice", `${room.path}/members/${gateway.accountId("bob")}`, "DELETE");
    expect(await texts(gateway, "bob")).toEqual([]);
    expect(await activity(gateway, "bob")).toBe(false);
  } finally {
    await gateway.close();
  }
}, 90_000);

const places = async (gateway: Gateway) =>
  (await list(gateway)).items.map(({ status, place, text }) => [status, place.kind, text]);

it("shows a private conversation with a question only as that question, and a later plain reply beside it", async () => {
  const gateway = await start();
  try {
    await stubCheck(shed);
    // The first list read sets the read baseline.
    await list(gateway);
    const nursery = await thread(gateway, "Nursery");
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?", nursery);
    await settled(gateway, [colour, seeds]);
    expect(await places(gateway)).toEqual([["waiting", "main", colour], ["waiting", "thread", seeds]]);

    // Reading the question does not give the thread a quiet item.
    const [, inThread] = await waiting(gateway);
    await call(gateway, "local", "/api/me/agent-read", "PUT", { agentId: "pilot", seenAt: inThread!.at, thread: nursery });
    expect(await places(gateway)).toEqual([["waiting", "main", colour], ["waiting", "thread", seeds]]);

    await ask(gateway, "What is the weather?", "It rains.");
    await vi.waitFor(async () => expect(await places(gateway)).toEqual(
      [["waiting", "main", colour], ["waiting", "thread", seeds], ["new", "main", "It rains."]]));
  } finally {
    await gateway.close();
  }
}, 60_000);

it("shows a room and a room thread with a question only as that question, and a later plain reply beside it", async () => {
  const gateway = await start();
  try {
    await stubCheck(shed);
    await list(gateway);
    const room = await createRoom(gateway);
    const threadId = (await call(gateway, "local", room.path + "/threads", "POST", {})).id as string;
    const side = room.path + "/threads/" + threadId;
    await turn(gateway, room.path, "@pilot Paint the shed.", "Which colour do you want?");
    await turn(gateway, side, "@pilot Restock the nursery.", "Shall I order seeds?");
    await settled(gateway, [colour, seeds]);
    expect(await places(gateway)).toEqual([["waiting", "room", colour], ["waiting", "room-thread", seeds]]);

    await call(gateway, "local", side + "/read", "PUT", { seq: (await (await exchange(gateway, (await waiting(gateway))[1]!.id)).json()).mark });
    expect(await places(gateway)).toEqual([["waiting", "room", colour], ["waiting", "room-thread", seeds]]);

    await turn(gateway, room.path, "@pilot Water the herbs.", "Herbs watered.");
    await vi.waitFor(async () => expect(await places(gateway)).toEqual(
      [["waiting", "room", colour], ["waiting", "room-thread", seeds], ["new", "room", "Herbs watered."]]));
  } finally {
    await gateway.close();
  }
}, 60_000);

it("starts the agent of a room thread on a reply from the list, and lists its next question as a new item", async () => {
  const gateway = await start();
  try {
    await stubCheck(shed);
    const room = await createRoom(gateway);
    const threadId = (await call(gateway, "local", room.path + "/threads", "POST", {})).id as string;
    const side = room.path + "/threads/" + threadId;
    await turn(gateway, side, "@pilot Paint the shed.", "Which colour do you want?");
    await settled(gateway, [colour]);
    const [asked] = await waiting(gateway);

    // What the list sends: the mention in front, then the handled mark of the item.
    gateway.script("Shall I order seeds?");
    await say(gateway, side, "@pilot Green.");
    await call(gateway, "local", "/api/me/open-loops/handled", "PUT", { id: asked!.id, at: asked!.at, handled: true });
    await lastText(gateway, side, "Shall I order seeds?");
    await settled(gateway, [seeds]);
    const [next] = await waiting(gateway);
    expect(next).toMatchObject({ place: { kind: "room-thread", thread: { id: threadId } } });
    expect(next!.id).not.toBe(asked!.id);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("removes the questions of a deleted room also with a stray file in the users folder", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await stubCheck(shed);
    const room = await createRoom(gateway, "alice");
    await turn(gateway, room.path, "@pilot Paint the shed.", "Which colour do you want?", "alice");
    await settled(gateway, [colour], "alice");
    // One name is not a user ID, the other one looks like a user ID. Both sort before the users.
    for (const name of [".DS_Store", "-backup"]) await fs.writeFile(path.join(gateway.home, "sessions", "users", name), "");
    const file = path.join(gateway.home, "sessions", "users", gateway.accountId("alice"), "agent-questions.json");
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toHaveLength(1);

    await call(gateway, "alice", "/api/chat-projects/" + room.id, "DELETE");
    await vi.waitFor(async () => expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual([]));
  } finally {
    await gateway.close();
  }
}, 60_000);

it("makes no model call for a queued check after the maintenance model is removed", async () => {
  const gateway = await start();
  try {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const check = await stubCheck(async (input) => {
      if (input.agentReply === "Which colour do you want?") await held;
      return shed(input);
    });
    const { reloadConfig } = await import("../config/index.js");
    const file = path.join(gateway.home, "mage.json");
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await check.checked("Which colour do you want?");
    // This check waits behind the first one.
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?");
    await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, "utf8")), maintenance: undefined }));
    reloadConfig();
    release();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(check.inputs.map(({ agentReply }) => agentReply)).toEqual(["Which colour do you want?"]);
  } finally {
    await gateway.close();
  }
}, 60_000);

const handled = (gateway: Gateway, item: Pick<Loop, "id" | "at">, done = true, user: User = "local") =>
  gateway.request(user, "/api/me/open-loops/handled", json("PUT", { id: item.id, at: item.at, handled: done }));
const rowsOf = async (gateway: Gateway, user: User = "local") =>
  (await list(gateway, user)).items.map(({ status, place, text }) => [status, place.kind, text]);

it("keeps a handled question and reply of Main and of a room away, also after a restart, until Undo", async () => {
  const gateway = await start();
  try {
    let check = await stubCheck(shed);
    await list(gateway);
    const room = await createRoom(gateway);
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await turn(gateway, room.path, "@pilot Restock the nursery.", "Shall I order seeds?");
    await settled(gateway, [colour, seeds]);
    const questions = await waiting(gateway);
    for (const item of questions) expect(await (await handled(gateway, item)).json()).toEqual({ ok: true });
    // The reply that asked a handled question does not come back as new.
    expect(await rowsOf(gateway)).toEqual([]);
    expect(await activity(gateway)).toBe(false);

    await ask(gateway, "Water the herbs.", "Herbs watered.");
    await turn(gateway, room.path, "@pilot Count the pears.", "Eight pears.");
    await check.checked("Eight pears.");
    const replies = (await list(gateway)).items;
    expect(replies.map(({ text }) => text).sort()).toEqual(["Eight pears.", "Herbs watered."]);
    for (const item of replies) expect((await handled(gateway, item)).status).toBe(200);
    expect(await rowsOf(gateway)).toEqual([]);

    await gateway.restart();
    check = await stubCheck(shed);
    expect(await rowsOf(gateway)).toEqual([]);

    for (const item of [...questions, ...replies]) expect((await handled(gateway, item, false)).status).toBe(200);
    expect((await rowsOf(gateway)).sort()).toEqual([
      ["new", "main", "Herbs watered."], ["new", "room", "Eight pears."],
      ["waiting", "main", colour], ["waiting", "room", seeds],
    ]);
    expect(await activity(gateway)).toBe(true);

    // A newer reply gives a new item, and the same words give a new question.
    for (const item of (await list(gateway)).items) await handled(gateway, item);
    await ask(gateway, "And the shed?", "Which colour, then?");
    await settled(gateway, [colour]);
    const [again] = await waiting(gateway);
    expect(again!.id).not.toBe(questions[0]!.id);
    expect(again!.at).toBeGreaterThan(questions[0]!.at);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("stores no question from a check that ends after its reply was handled, but removes the answered ones", async () => {
  const gateway = await start();
  try {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const check = await stubCheck(async (input) => {
      if (input.agentReply.startsWith("Ordered.")) {
        await held;
        return { kind: "question", question: "Should the agent order pots?", answers: [seeds] };
      }
      return shed(input);
    });
    await list(gateway);
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?");
    await settled(gateway, [seeds]);
    await ask(gateway, "Yes.", "Ordered. Pots too?");
    await check.checked("Ordered. Pots too?");
    const [reply] = (await list(gateway)).items.filter(({ status }) => status === "new");
    expect((await handled(gateway, reply!)).status).toBe(200);
    release();
    await settled(gateway, []);
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await settled(gateway, [colour]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("closes the questions of a private thread and of a room thread so that Undo puts them back, and a delete removes them", async () => {
  const gateway = await start();
  try {
    await stubCheck(shed);
    await list(gateway);
    const nursery = await thread(gateway, "Nursery");
    const room = await createRoom(gateway);
    const threadId = (await call(gateway, "local", room.path + "/threads", "POST", {})).id as string;
    const side = room.path + "/threads/" + threadId;
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?", nursery);
    await turn(gateway, side, "@pilot Paint the shed.", "Which colour do you want?");
    await settled(gateway, [seeds, colour]);
    const [inThread, inRoomThread] = await waiting(gateway);
    const own = `/api/agents/pilot/threads/${nursery}`;

    await call(gateway, "local", own + "/close", "POST", { generation: 1 });
    await call(gateway, "local", side + "/close", "POST", { generation: 1 });
    expect((await list(gateway)).items).toEqual([]);
    expect(await activity(gateway)).toBe(false);

    await call(gateway, "local", own + "/reopen", "POST");
    await call(gateway, "local", side + "/reopen", "POST");
    for (const item of [inThread!, inRoomThread!]) expect((await handled(gateway, item, false)).status).toBe(200);
    expect(await texts(gateway)).toEqual([seeds, colour]);
    expect(await activity(gateway)).toBe(true);

    // A question of a closed thread can be handled by itself, and the thread stays closed.
    await call(gateway, "local", own + "/close", "POST", { generation: 2 });
    expect((await handled(gateway, inThread!, false)).status).toBe(200);
    expect((await handled(gateway, inThread!)).status).toBe(200);
    expect(await texts(gateway)).toEqual([colour]);

    expect((await gateway.request("local", own, { method: "DELETE" })).status).toBe(204);
    expect((await handled(gateway, inThread!, false)).status).toBe(404);
    expect((await handled(gateway, { id: "q_unknown", at: 1 })).status).toBe(404);
    expect((await handled(gateway, { id: "nonsense", at: 1 })).status).toBe(404);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives another user 404 for an item, also for a handled question", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await stubCheck(shed);
    await list(gateway, "alice");
    const nursery = await thread(gateway, "Nursery", "alice");
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?", nursery, "alice");
    // Bob is not in the room.
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", "/api/rooms");
    await turn(gateway, room.path, "@pilot Count the pears.", "Eight pears.", "alice");
    await settled(gateway, [seeds], "alice");
    const items = await vi.waitFor(async () => {
      const { items } = await list(gateway, "alice");
      expect(items).toHaveLength(2);
      return items;
    });
    for (const item of items) expect((await handled(gateway, item, true, "bob")).status).toBe(404);
    for (const item of items) expect((await handled(gateway, item, true, "alice")).status).toBe(200);
    for (const item of items) expect((await handled(gateway, item, false, "bob")).status).toBe(404);
    expect((await handled(gateway, items[0]!, false, "local")).status).toBe(401);
    // The thread of a handled question is not quiet.
    expect((await list(gateway, "alice")).items).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("reads a question file that was written before questions could be handled", async () => {
  const gateway = await start();
  try {
    await list(gateway);
    const { getUserSessionsPath } = await import("@mage/extension-multi-user/isolation");
    const file = path.join(path.dirname(getUserSessionsPath(undefined, gateway.home)), "agent-questions.json");
    await gateway.restart(undefined, () => fs.writeFile(file, JSON.stringify([{
      id: "q_old", where: ["a", "pilot", null], agentId: "pilot", agentName: "pilot", question: colour, at: 1_700_000_000_000,
      replyKey: "old", exchange: { reply: { text: "Which colour do you want?", at: 1_700_000_000_000 }, mark: 1_700_000_000_000 },
    }])));
    expect((await waiting(gateway)).map(({ id, text }) => [id, text])).toEqual([["q_old", colour]]);
    const [old] = await waiting(gateway);
    expect((await handled(gateway, old!)).status).toBe(200);
    expect(await texts(gateway)).toEqual([]);
    expect((await handled(gateway, old!, false)).status).toBe(200);
    expect(await texts(gateway)).toEqual([colour]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps a newer handled reply when an older one is undone", async () => {
  const gateway = await start();
  try {
    await stubCheck(shed);
    await list(gateway);
    const newest = () => vi.waitFor(async () => {
      const [item] = (await list(gateway)).items;
      expect(item).toBeTruthy();
      return item!;
    });
    await ask(gateway, "Water the herbs.", "Herbs watered.");
    const first = await newest();
    await handled(gateway, first);
    await ask(gateway, "Count the jars.", "Twelve jars.");
    await handled(gateway, await newest());
    // As from a second tab that still offers the older Undo.
    expect((await handled(gateway, first, false)).status).toBe(200);
    expect(await rowsOf(gateway)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps a handled question for Undo when a later check reports it answered, for one day", async () => {
  const gateway = await start();
  try {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const check = await stubCheck(async (input) => {
      if (input.agentReply !== "Noted.") return shed(input);
      await held;
      return { answers: [seeds] };
    });
    await ask(gateway, "Restock the nursery.", "Shall I order seeds?");
    await settled(gateway, [seeds]);
    const [item] = await waiting(gateway);
    await ask(gateway, "Order them.", "Noted.");
    await check.checked("Noted.");
    expect((await handled(gateway, item!)).status).toBe(200);
    release();
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await settled(gateway, [colour]);
    expect((await handled(gateway, item!, false)).status).toBe(200);
    expect(await texts(gateway)).toEqual([seeds, colour]);

    expect((await handled(gateway, item!)).status).toBe(200);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    expect((await handled(gateway, item!, false)).status).toBe(404);
  } finally {
    vi.useRealTimers();
    await gateway.close();
  }
}, 60_000);

const openLoops = async () => [(await import("../durable-mode/open-loops-extension.js")).openLoopsExtension];
const posting = (options: Parameters<typeof startDurableTestGateway>[0] = {}) => start({ fixtureExtensions: openLoops, ...options });

const gate = { key: "ORC-1", question: "Which gate should open?", context: "Two gates are built." };
const source = { url: "https://linear.example/ORC-1", title: "ORC-1" };

/** A job script: the token of its run, and the internal tool route. A team job has no user. */
async function script(gateway: Gateway, userId: string | undefined, agentId = "pilot") {
  const { createExtensionContext } = await import("../extensions/context.js");
  const { loadConfig } = await import("../config/index.js");
  const { token } = createExtensionContext(loadConfig()).mintToolToken!({ agentId, userId, sessionId: "scheduler:beds:1", runId: "1" });
  return async (args: object, tool = "open_loops_post", claimed = agentId) => {
    const response = await gateway.request("local", "/internal/tools",
      json("POST", { tool, args, agentId: claimed, agentToken: token, sessionId: "scheduler:beds:1", runId: "1" }));
    return { status: response.status, body: await response.json() as { error?: string; status?: string; person?: { name: string } } };
  };
}

const items = async (gateway: Gateway, user: User = "local") => (await list(gateway, user)).items;
const read = async (gateway: Gateway, id: string, user: User = "local") => (await exchange(gateway, id, user)).json();
const close = (gateway: Gateway, item: Loop, done = true, user: User = "local", threadId?: string) =>
  gateway.request(user, "/api/me/open-loops/handled",
    json("PUT", { id: item.id, at: item.at, handled: done, ...(threadId && { thread: threadId }) }));

it("lists what a job script posts, updates it by its key, and closes it with Undo, also after a restart", async () => {
  const gateway = await posting({ extraConfig: {} });
  try {
    await list(gateway);
    const post = await script(gateway, undefined);
    expect((await post({ ...gate, source, suggestedAnswer: "The north one." })).body).toMatchObject({ status: "new" });
    const [first] = await items(gateway);
    expect(first).toMatchObject({ type: "question", status: "waiting", text: gate.question, source, key: "ORC-1",
      place: { kind: "none" }, href: "/chat/pilot", agent: { id: "pilot" } });
    expect(await activity(gateway)).toBe(true);
    expect((await list(gateway)).questionCheck).toBe(false);
    expect(await read(gateway, first!.id)).toEqual({
      reply: { text: "Two gates are built.\n\n**Suggested answer:** The north one.", at: first!.at },
      place: { kind: "none" },
    });

    expect((await post({ ...gate, question: "Which gate opens today?" })).body).toMatchObject({ status: "updated" });
    expect((await items(gateway)).map(({ id, at, text }) => [id, at, text]))
      .toEqual([[first!.id, first!.at, "Which gate opens today?"]]);

    await post({ key: "ORC-2", question: "Seeds are not here yet.", context: "", waiting: false });
    await post({ key: "ORC-3", question: "Which day do we pick?", context: "", due: "2027-03-01" });
    expect((await items(gateway)).map(({ type, status, key }) => [type, status, key])).toEqual([
      ["question", "waiting", "ORC-3"], ["question", "waiting", "ORC-1"], ["loop", "quiet", "ORC-2"],
    ]);

    await gateway.restart();
    const again = await script(gateway, undefined);
    const posted = await items(gateway);
    const loop = posted.find(({ key }) => key === "ORC-2")!;
    for (const item of posted) expect((await close(gateway, item)).status).toBe(200);
    expect(await items(gateway)).toEqual([]);
    expect(await activity(gateway)).toBe(false);
    for (const item of [first!, loop]) expect((await close(gateway, item, false)).status).toBe(200);
    expect((await items(gateway)).map(({ id, type, status, key }) => [id, type, status, key])).toEqual([
      [first!.id, "question", "waiting", "ORC-1"], [loop.id, "loop", "quiet", "ORC-2"],
    ]);
    expect((await close(gateway, loop)).status).toBe(200);
    expect((await again({ key: "ORC-1", reason: "Settled." }, "open_loops_withdraw")).body).toEqual({ status: "withdrawn" });
    expect(await items(gateway)).toEqual([]);
    await again(gate);
    const [reopened] = await items(gateway);
    expect(reopened!.id).toBe(first!.id);
    expect(reopened!.at).toBeGreaterThan(first!.at);
    expect((await again({ key: "ORC-9", reason: "Settled." }, "open_loops_withdraw")).body.error).toBe("No item has this key.");
    expect((await again({ ...gate, source: { url: "file:///etc/hosts" } })).status).toBe(400);
    expect((await again({ ...gate, due: "2027-02-30" })).status).toBe(400);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("saves the thread of the answer as the place of the next item under the key", async () => {
  const gateway = await posting();
  try {
    await list(gateway);
    const answer = await thread(gateway, "Gate answer");
    const post = await script(gateway, undefined);
    await post(gate);
    const [item] = await items(gateway);
    expect((await close(gateway, item!, true, "local", "no-such-thread")).status).toBe(404);
    expect((await close(gateway, item!, true, "local", answer)).status).toBe(200);
    await post(gate);
    const [next] = (await items(gateway)).filter(({ type }) => type === "question");
    expect(next).toMatchObject({ id: item!.id, place: { kind: "thread", thread: { id: answer } }, href: "/chat/pilot?thread=" + answer });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("shows a question that is asked in a chat and also posted once, and clears it with an answer", async () => {
  const gateway = await posting();
  try {
    await stubCheck(({ agentReply, messagesBeforeReply, openQuestions }) =>
      agentReply.startsWith("Which gate") ? { kind: "question", question: "Which gate do you want open?" }
        : messagesBeforeReply.includes("North") ? { answers: openQuestions.map(({ question }) => question) } : {});
    await list(gateway);
    gateway.script({ tool: "open_loops_post", args: { ...gate, key: "older" } }, { tool: "open_loops_post", args: gate },
      "Which gate do you want?");
    expect((await gateway.send("local", "Open a gate.", { clientSendId: "open" })).status).toBe(202);
    await vi.waitFor(async () => expect((await items(gateway)).map(({ key, status, place }) => [key, status, place.kind])).toEqual([
      ["older", "waiting", "main"], ["ORC-1", "waiting", "main"],
    ]));
    await ask(gateway, "North, please.", "Done.");
    await vi.waitFor(async () => expect((await items(gateway)).filter(({ status }) => status === "waiting")).toEqual([]));
    // The key stays known.
    const post = await script(gateway, undefined);
    expect((await post(gate)).body).toMatchObject({ status: "updated" });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives a posted item only to the named person who may use the agent", async () => {
  const gateway = await posting({ multiUser: true });
  try {
    await stubCheck(() => ({ kind: "none" }));
    for (const user of ["alice", "bob"] as const) await list(gateway, user);
    const alice = await script(gateway, gateway.accountId("alice"));
    const team = await script(gateway, undefined);
    expect((await team(gate)).body.error).toBe("Name the person this is for.");
    expect((await team({ ...gate, person: "nobody@example.test" })).body.error).toBe("This person cannot use this agent.");
    expect((await team({ ...gate, person: "carol@example.test" })).body.error).toBe("This person does not use Open loops.");
    expect((await alice(gate, "open_loops_post", "someone-else")).status).toBe(403);
    expect((await alice(gate)).body.person).toMatchObject({ name: "alice" });
    expect((await team({ ...gate, key: "ORC-2", person: "bob@example.test" })).body.person).toMatchObject({ name: "bob" });

    const [mine] = await items(gateway, "alice");
    expect((await items(gateway, "alice")).map(({ key }) => key)).toEqual(["ORC-1"]);
    expect((await items(gateway, "bob")).map(({ key }) => key)).toEqual(["ORC-2"]);
    expect((await exchange(gateway, mine!.id, "bob")).status).toBe(404);
    expect((await close(gateway, mine!, true, "bob")).status).toBe(404);
    expect((await team({ key: "ORC-1", person: "nobody@example.test", reason: "Settled." }, "open_loops_withdraw")).body.error).toBe("No item has this key.");

    // A member of the room starts the run: the item is theirs, in the room.
    const room = await createRoom(gateway, "alice");
    gateway.script({ tool: "open_loops_post", args: { ...gate, key: "room" } }, "Posted.");
    await say(gateway, room.path, "@pilot Post the gate question.", "alice");
    await lastText(gateway, room.path, "Posted.", "alice");
    const inRoom = (await items(gateway, "alice")).find(({ key }) => key === "room");
    expect(inRoom).toMatchObject({ place: { kind: "room", room: { id: room.id } } });
    // Bob is not in the room: the item has no chat.
    await team({ ...gate, key: "ORC-3", person: gateway.accountId("bob") });
    gateway.script({ tool: "open_loops_post", args: { ...gate, key: "for-bob", person: "bob@example.test" } }, "Asked bob.");
    await say(gateway, room.path, "@pilot Ask bob.", "alice");
    await lastText(gateway, room.path, "Asked bob.", "alice");
    expect((await items(gateway, "bob")).find(({ key }) => key === "for-bob")).toMatchObject({ place: { kind: "none" } });

    // Bob joins and posts from his own turn: his item is in the room.
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    gateway.script({ tool: "open_loops_post", args: { ...gate, key: "bob-room" } }, "Noted for bob.");
    await say(gateway, room.path, "@pilot Post it for me.", "bob");
    await lastText(gateway, room.path, "Noted for bob.", "bob");
    expect((await items(gateway, "bob")).find(({ key }) => key === "bob-room")).toMatchObject({ place: { kind: "room" } });

    const hidden = await gateway.request("alice", "/api/admin/forks/pilot/visibility", json("PATCH", { public: false }));
    expect(hidden.status).toBe(200);
    // Bob loses the agent: nothing of it is listed or counted.
    expect((await items(gateway, "bob")).filter(({ key }) => key)).toEqual([]);
    expect(await activity(gateway, "bob")).toBe(false);
    expect((await team({ ...gate, person: "bob@example.test" })).body.error).toBe("This person cannot use this agent.");
  } finally {
    await gateway.close();
  }
}, 120_000);

it("posts from a legacy run", async () => {
  const gateway = await posting();
  try {
    await list(gateway);
    const { createPiExtensionTools } = await import("../sdk/pi/adapter.js");
    const { getAgent } = await import("../config/index.js");
    const { getExtensionRuntime } = await import("../extensions/registry.js");
    const { tools } = await createPiExtensionTools(getAgent("pilot")!, new Set(), {
      sessionId: "legacy", extensionRuntime: getExtensionRuntime(), abortSignal: new AbortController().signal, onEvent() {},
    } as never);
    await tools.find(({ name }) => name === "open_loops_post")!.execute("call", gate, undefined);
    expect((await items(gateway)).map(({ key, place }) => [key, place.kind])).toEqual([["ORC-1", "none"]]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("posts from a CLI runtime through the runtime tool server", async () => {
  const request = async (mcp: RuntimeMcp, name: string, args: object) => (await fetch(mcp.url, {
    method: "POST", headers: { authorization: `Bearer ${mcp.token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  })).json();
  const gateway = await start({ extraYaml: "sdk: echo", fixtureExtensions: async () => [...await openLoops(),
    runtimeFixture(async ({ host, onEvent, onHistoryEvent }) => {
      await request((await host.mcp!())!, "open_loops_post", gate);
      onEvent({ type: "text", data: "Posted." });
      onHistoryEvent({ type: "assistant_text", text: "Posted.", timestamp: Date.now() });
      return { text: "Posted." };
    })] });
  try {
    await stubCheck(() => ({ kind: "none" }));
    await list(gateway);
    expect((await gateway.send("local", "Post it.", { clientSendId: "post" })).status).toBe(202);
    await vi.waitFor(async () => expect((await items(gateway)).filter(({ key }) => key).map(({ key, place }) => [key, place.kind]))
      .toEqual([["ORC-1", "main"]]));
  } finally {
    await gateway.close();
  }
}, 60_000);

it("posts from a private job run, keeps agents apart, and takes over a checked question with the same text", async () => {
  const gateway = await posting({ additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" } }] });
  try {
    await stubCheck(shed);
    await list(gateway);
    gateway.script({ tool: "open_loops_post", args: gate }, "Posted.");
    await (await gateway.host()).runJobTick({ agentId: "pilot", jobId: "beds", jobName: "Beds", tickTime: Date.now(),
      prompt: "Check the gates.", owner: "local", signal: new AbortController().signal });
    expect((await items(gateway)).map(({ key, place, agent }) => [key, place.kind, agent.id])).toEqual([["ORC-1", "none", "pilot"]]);

    const scout = await script(gateway, undefined, "scout");
    expect((await scout({ ...gate, question: "Scout asks." })).body.status).toBe("new");
    expect((await scout({ key: "ORC-9", reason: "Settled." }, "open_loops_withdraw")).status).toBe(400);
    await scout({ key: "ORC-1", reason: "Settled." }, "open_loops_withdraw");
    expect((await items(gateway)).map(({ agent, text }) => [agent.id, text])).toEqual([["pilot", gate.question]]);

    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await settled(gateway, [gate.question, colour]);
    const [, checked] = await waiting(gateway);
    gateway.script({ tool: "open_loops_post", args: { ...gate, key: "paint", question: colour } }, "Noted.");
    expect((await gateway.send("local", "Post the colour.", { clientSendId: "paint" })).status).toBe(202);
    expect((await waiting(gateway)).map(({ id, key, at }) => [id, key, at]).at(-1)).toEqual([checked!.id, "paint", checked!.at]);
    expect(await waiting(gateway)).toHaveLength(2);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("shows a question posted and asked in a room once, and ignores the same text of another agent", async () => {
  const gateway = await posting({ additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" } }] });
  try {
    const check = await stubCheck(({ agentReply }) => agentReply.startsWith("Which gate")
      ? { kind: "question", question: gate.question } : {});
    await list(gateway);
    const room = await createRoom(gateway);
    await call(gateway, "local", room.path + "/agents", "POST", { agentId: "scout" });
    gateway.script({ tool: "open_loops_post", args: gate }, "Which gate do you want?");
    await say(gateway, room.path, "@pilot Open a gate.");
    await lastText(gateway, room.path, "Which gate do you want?");
    await check.checked("Which gate do you want?");
    await vi.waitFor(async () => expect((await items(gateway)).map(({ key, type, place }) => [key, type, place.kind]))
      .toEqual([["ORC-1", "question", "room"]]));
    const [posted] = await items(gateway);

    await turn(gateway, room.path, "@scout Which gate?", "Which gate, then?");
    await vi.waitFor(async () => expect(await waiting(gateway)).toHaveLength(2));
    expect((await waiting(gateway)).map(({ id, agent }) => [id === posted!.id, agent.id]))
      .toEqual([[true, "pilot"], [false, "scout"]]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives the memory keeper no posted item of a room, and no posted loop that does not wait", async () => {
  const gateway = await posting({ keeper: { turns: 1 } });
  const prompts: { openQuestions?: string[]; messages: { text: string }[] }[] = [];
  try {
    const { MaintenanceCompletion } = await import("../maintenance/completion.js");
    vi.spyOn(MaintenanceCompletion, "complete").mockImplementation(async ({ system, prompt }) => {
      if (system.startsWith("You read the last turn of a chat")) return null;
      const parsed = JSON.parse(prompt);
      if (parsed.messages) prompts.push(parsed);
      return '{"topics":[],"drift":[]}';
    });
    const keeperSaw = async (text: string) => vi.waitFor(() => {
      const found = prompts.find(({ messages }) => messages.some((message) => message.text.includes(text)));
      expect(found).toBeTruthy();
      return found!;
    });
    await list(gateway);
    const room = await createRoom(gateway);
    gateway.script({ tool: "open_loops_post", args: gate }, "Posted.");
    await say(gateway, room.path, "@pilot Open a gate.");
    await lastText(gateway, room.path, "Posted.");
    // A private job run updates the item, which keeps its room.
    const job = await script(gateway, "local");
    expect((await job({ ...gate, question: "Private gate code 4417?" })).body).toMatchObject({ status: "updated" });
    // A posted loop that does not wait, and one that does, of the private chat.
    gateway.script({ tool: "open_loops_post", args: { key: "seeds", question: "Private seeds are late.", context: "", waiting: false } },
      { tool: "open_loops_post", args: { key: "fence", question: "Which private fence?", context: "" } }, "Posted two.");
    expect((await gateway.send("local", "Note two things.", { clientSendId: "note-two" })).status).toBe(202);
    expect((await keeperSaw("Note two things.")).openQuestions).toEqual(["Which private fence?"]);
    await turn(gateway, room.path, "@pilot Count the pears.", "Eight pears.");
    expect((await keeperSaw("Count the pears.")).openQuestions).toBeUndefined();
    expect((await items(gateway)).map(({ text }) => text)).toContain("Private gate code 4417?");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps the words of a posted item that its agent asks again with other words", async () => {
  const gateway = await posting();
  try {
    const check = await stubCheck(({ agentReply }) => agentReply.startsWith("And which")
      ? { kind: "question", question: "Which gate opens, and when?", due: "2999-03-01", repeats: gate.question } : {});
    await list(gateway);
    gateway.script({ tool: "open_loops_post", args: gate }, "Posted.");
    expect((await gateway.send("local", "Open a gate.", { clientSendId: "open" })).status).toBe(202);
    await settled(gateway, [gate.question]);
    const [posted] = await waiting(gateway);

    await ask(gateway, "Count the jars first.", "And which gate, and when?");
    // A later check in the same queue shows that the repeat ended.
    await ask(gateway, "Water the herbs.", "Herbs watered.");
    await check.checked("Herbs watered.");
    expect((await waiting(gateway)).map(({ id, key, text, due }) => [id, key, text, due]))
      .toEqual([[posted!.id, "ORC-1", gate.question, undefined]]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("lists a question that repeats a posted loop that does not wait", async () => {
  const gateway = await posting();
  try {
    const late = "Private seeds are late.";
    const check = await stubCheck(({ agentReply }) => agentReply.startsWith("Shall I")
      ? { kind: "question", question: seeds, repeats: late } : {});
    await list(gateway);
    gateway.script({ tool: "open_loops_post", args: { key: "seeds", question: late, context: "", waiting: false } }, "Noted.");
    expect((await gateway.send("local", "Note the seeds.", { clientSendId: "note" })).status).toBe(202);
    await check.checked("Noted.");

    await ask(gateway, "Restock the nursery.", "Shall I order seeds?");
    await settled(gateway, [seeds]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps a posted item that changes while a slow check of an older reply runs", async () => {
  const gateway = await posting();
  try {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const check = await stubCheck(async ({ agentReply, openQuestions }) => {
      if (agentReply !== "Noted.") return {};
      await held;
      return { answers: openQuestions.map(({ question }) => question) };
    });
    await list(gateway);
    gateway.script({ tool: "open_loops_post", args: gate }, "Posted.");
    expect((await gateway.send("local", "Open a gate.", { clientSendId: "open" })).status).toBe(202);
    await ask(gateway, "North.", "Noted.");
    await check.checked("Noted.");
    await (await script(gateway, undefined))({ ...gate, question: "Which gate opens tomorrow?" });
    release();
    // A later check in the same queue shows that the held one ended.
    await ask(gateway, "Count the jars.", "Twelve.");
    await check.checked("Twelve.");
    expect(await texts(gateway)).toEqual(["Which gate opens tomorrow?"]);
  } finally {
    await gateway.close();
  }
}, 60_000);

/** A shell outside a run: the account of the request and the route of `mage open-loops`. */
async function outside(gateway: Gateway, user: User, body: object, method = "POST") {
  const response = await gateway.request(user, "/api/me/open-loops/posts", json(method, body));
  return { status: response.status, body: await response.json() as { error?: string; status?: string; person?: { name: string } } };
}

it("posts, updates and withdraws through the route outside a run, also an item of a job script", async () => {
  const gateway = await posting({ extraConfig: {} });
  try {
    await list(gateway);
    const body = { agent: "pilot", ...gate };
    expect((await outside(gateway, "local", { ...body, source })).body).toEqual({ person: { id: "local", name: expect.any(String) }, status: "new" });
    expect((await outside(gateway, "local", { ...body, question: "Which gate opens today?" })).body).toMatchObject({ status: "updated" });
    expect((await items(gateway)).map(({ key, text, agent }) => [key, text, agent.id])).toEqual([["ORC-1", "Which gate opens today?", "pilot"]]);
    expect((await outside(gateway, "local", { agent: "pilot", key: "ORC-1", reason: "Settled." }, "DELETE")).body).toEqual({ status: "withdrawn" });
    expect(await items(gateway)).toEqual([]);

    await (await script(gateway, undefined))({ ...gate, key: "ORC-2" });
    expect((await outside(gateway, "local", { ...body, key: "ORC-2", person: "local" })).body).toMatchObject({ status: "updated" });

    expect(await outside(gateway, "local", { ...body, agent: "nobody" })).toEqual({ status: 404, body: { error: "No agent that you can use has this ID." } });
    expect(await outside(gateway, "local", { ...body, person: "bob@example.test" })).toEqual({ status: 403, body: { error: "Outside a run, an item goes to you only." } });
    expect((await outside(gateway, "local", { agent: "pilot", key: "ORC-9", reason: "Settled." }, "DELETE")).body).toEqual({ error: "No item has this key." });
    expect((await outside(gateway, "local", { ...body, question: "" })).status).toBe(400);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("lets a signed-in person post only to their own list with an agent that they can use", async () => {
  const gateway = await posting({ multiUser: true });
  try {
    for (const user of ["alice", "bob"] as const) await list(gateway, user);
    const body = { agent: "pilot", ...gate };
    expect((await outside(gateway, "alice", body)).body).toMatchObject({ status: "new", person: { name: "alice" } });
    expect((await outside(gateway, "alice", { ...body, person: "alice@example.test", question: "Which gate opens today?" })).body)
      .toMatchObject({ status: "updated" });
    expect((await items(gateway, "alice")).map(({ key, text }) => [key, text])).toEqual([["ORC-1", "Which gate opens today?"]]);

    const refused = { status: 403, body: { error: "Outside a run, an item goes to you only." } };
    expect(await outside(gateway, "alice", { ...body, person: "bob@example.test" })).toEqual(refused);
    expect(await outside(gateway, "alice", { ...body, person: "nobody@example.test" })).toEqual(refused);
    expect(await outside(gateway, "bob", { agent: "pilot", key: "ORC-1", person: gateway.accountId("alice"), reason: "Settled." }, "DELETE")).toEqual(refused);
    expect((await outside(gateway, "bob", { agent: "pilot", key: "ORC-1", reason: "Settled." }, "DELETE")).body).toEqual({ error: "No item has this key." });
    expect(await items(gateway, "bob")).toEqual([]);
    expect((await outside(gateway, "carol", body)).body).toEqual({ error: "This person does not use Open loops." });
    expect((await outside(gateway, "local", body)).status).toBe(401);
    expect((await outside(gateway, "local", { agent: "pilot", key: "ORC-1", reason: "Settled." }, "DELETE")).status).toBe(401);

    await (await script(gateway, gateway.accountId("alice")))({ ...gate, key: "ORC-2" });
    expect((await outside(gateway, "alice", { ...body, key: "ORC-2" })).body).toMatchObject({ status: "updated" });
    expect((await outside(gateway, "alice", { agent: "pilot", key: "ORC-1", reason: "Settled." }, "DELETE")).body).toEqual({ status: "withdrawn" });
    expect((await items(gateway, "alice")).map(({ key }) => key)).toEqual(["ORC-2"]);

    const hidden = await gateway.request("alice", "/api/admin/forks/pilot/visibility", json("PATCH", { public: false }));
    expect(hidden.status).toBe(200);
    // Bob cannot use the agent now: it looks like an unknown agent.
    expect(await outside(gateway, "bob", body)).toEqual({ status: 404, body: { error: "No agent that you can use has this ID." } });
    expect(await outside(gateway, "bob", { ...body, agent: "nobody" })).toEqual({ status: 404, body: { error: "No agent that you can use has this ID." } });
  } finally {
    await gateway.close();
  }
}, 120_000);

it("runs no question check for a reply in a hidden thread of an extension", async () => {
  let context!: ExtensionContext;
  const gateway = await start({
    fixtureExtensions: [fixtureThreadOwner], startChannels(ctx) { context = bindExtensionContext(ctx, { id: "fixture" }); },
  });
  try {
    const check = await stubCheck(() => ({ kind: "question", question: "Which colour should the shed get?" }));
    const hidden = await context.createPrivateThread!("pilot", "local", { title: "Orchard", hiddenFromSidebar: true });
    await ask(gateway, "Paint the pears.", "Which pear colour?", hidden);
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await check.checked("Which colour do you want?");
    expect(check.inputs.map(({ agentReply }) => agentReply)).toEqual(["Which colour do you want?"]);
  } finally {
    await gateway.close();
  }
}, 30_000);

const mark = (gateway: Gateway, item: Pick<Loop, "id" | "text">, done = true, user: User = "local") =>
  gateway.request(user, "/api/me/open-loops/read", json("PUT", { id: item.id, text: item.text, read: done }));
const reads = async (gateway: Gateway, user: User = "local") =>
  (await waiting(gateway, user)).map(({ text, read }) => [text, read]);

it("marks a question of a chat, a private thread, a room and a room thread as read, and the flag follows the unread ones", async () => {
  const gateway = await start();
  try {
    await stubCheck(({ agentReply }) => ({ kind: "question", question: agentReply }));
    await list(gateway);
    const nursery = await thread(gateway, "Nursery");
    const room = await createRoom(gateway);
    const roomThread = (await call(gateway, "local", room.path + "/threads", "POST", {})).id as string;
    await ask(gateway, "Paint the shed.", "Main?");
    await ask(gateway, "Restock the nursery.", "Private thread?", nursery);
    await turn(gateway, room.path, "@pilot Count the pears.", "Room?");
    await turn(gateway, room.path + "/threads/" + roomThread, "@pilot Check the lanterns.", "Room thread?");
    const items = await vi.waitFor(async () => {
      const items = await waiting(gateway);
      expect(items).toHaveLength(4);
      return items;
    });
    const order = items.map(({ text }) => text);
    expect(items.map(({ read }) => read)).toEqual([false, false, false, false]);
    const events = await gateway.socket("local");
    events.send({ type: "subscribeStatus" });
    await events.flush();
    const frames = () => events.events.filter(({ type }) => type === "agent_activity").length;

    for (const item of items.slice(0, 3)) {
      const before = frames();
      const response = await mark(gateway, item);
      expect([response.status, await response.json()]).toEqual([200, { ok: true }]);
      await vi.waitFor(() => expect(frames()).toBeGreaterThan(before));
      expect(await activity(gateway)).toBe(true);
    }
    expect((await mark(gateway, items[3]!)).status).toBe(200);
    expect(await reads(gateway)).toEqual(order.map((text) => [text, true]));
    expect(await activity(gateway)).toBe(false);
    // Only a waiting item has the field.
    expect((await list(gateway)).items.filter((item) => item.status !== "waiting" && "read" in item)).toEqual([]);

    // Each kind of place goes back to unread by itself.
    for (const question of ["Main?", "Private thread?", "Room?", "Room thread?"]) {
      const item = items.find(({ text }) => text === question)!;
      expect((await mark(gateway, item, false)).status).toBe(200);
      expect(await reads(gateway)).toEqual(order.map((text) => [text, text !== question]));
      expect(await activity(gateway)).toBe(true);
      expect((await mark(gateway, item)).status).toBe(200);
      expect(await activity(gateway)).toBe(false);
    }

    expect((await mark(gateway, { id: "q_nothing", text: "Main?" })).status).toBe(404);
    expect((await gateway.request("local", "/api/me/open-loops/read", json("PUT", { id: items[0]!.id, read: true }))).status).toBe(400);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("keeps a posted item read for the same text, and unread after a new text, a stale mark or a new ask", async () => {
  const gateway = await posting({ extraConfig: {} });
  try {
    await list(gateway);
    const post = await script(gateway, undefined);
    await post(gate);
    const [first] = await items(gateway);
    expect((await mark(gateway, first!)).status).toBe(200);
    expect((await reads(gateway)).map(([, read]) => read)).toEqual([true]);
    expect((await mark(gateway, first!, false)).status).toBe(200);
    expect((await reads(gateway)).map(([, read]) => read)).toEqual([false]);
    // A reply removes the mark, also of a posted item that Undo puts back.
    expect((await mark(gateway, first!)).status).toBe(200);
    for (const done of [true, false]) {
      const body = { id: first!.id, at: first!.at, handled: done, reply: done };
      expect((await gateway.request("local", "/api/me/open-loops/handled", json("PUT", body))).status).toBe(200);
    }
    expect((await reads(gateway)).map(([, read]) => read)).toEqual([false]);
    expect((await mark(gateway, first!)).status).toBe(200);

    // The same question, with other letters and spaces, stays read.
    await post({ ...gate, question: "  which gate SHOULD open?", context: "Three gates are built." });
    expect((await reads(gateway)).map(([, read]) => read)).toEqual([true]);
    expect(await activity(gateway)).toBe(false);

    await post({ ...gate, question: "Which gate opens today?" });
    expect(await reads(gateway)).toEqual([["Which gate opens today?", false]]);
    expect(await activity(gateway)).toBe(true);
    // The person saw the old question.
    expect((await mark(gateway, first!)).status).toBe(200);
    expect(await reads(gateway)).toEqual([["Which gate opens today?", false]]);

    const [changed] = await items(gateway);
    expect((await mark(gateway, changed!)).status).toBe(200);
    expect((await close(gateway, changed!)).status).toBe(200);
    expect((await mark(gateway, changed!)).status).toBe(404);
    // A close and its Undo keep the mark.
    expect((await close(gateway, changed!, false)).status).toBe(200);
    expect(await reads(gateway)).toEqual([["Which gate opens today?", true]]);

    // The agent asks again after the person handled it.
    expect((await close(gateway, changed!)).status).toBe(200);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60_000);
    await (await script(gateway, undefined))({ ...gate, question: "Which gate opens today?" });
    expect(await reads(gateway)).toEqual([["Which gate opens today?", false]]);
    expect(await activity(gateway)).toBe(true);
  } finally {
    vi.useRealTimers();
    await gateway.close();
  }
}, 60_000);

it("makes a read item unread when its due day arrives, and keeps one that is marked on that day or later", async () => {
  const gateway = await posting({ extraConfig: {} });
  try {
    await list(gateway);
    await (await script(gateway, undefined))({ ...gate, due: "2027-03-10" });
    const [item] = await items(gateway);
    vi.useFakeTimers({ toFake: ["Date"] });
    const flags = async () => [(await reads(gateway)).map(([, read]) => read), await activity(gateway)];

    vi.setSystemTime(new Date(2027, 2, 9, 23, 59));
    expect((await mark(gateway, item!)).status).toBe(200);
    expect(await flags()).toEqual([[true], false]);
    vi.setSystemTime(new Date(2027, 2, 10, 0, 1));
    expect(await flags()).toEqual([[false], true]);

    expect((await mark(gateway, item!)).status).toBe(200);
    expect(await flags()).toEqual([[true], false]);
    vi.setSystemTime(new Date(2027, 2, 12, 9, 0));
    expect(await flags()).toEqual([[true], false]);
  } finally {
    vi.useRealTimers();
    await gateway.close();
  }
}, 60_000);

it("drops a mark older than 30 days when its item does not wait at the next write", async () => {
  const gateway = await posting({ extraConfig: {} });
  try {
    await list(gateway);
    const post = await script(gateway, undefined);
    const other = { key: "ORC-2", question: "Which seeds?", context: "" };
    await post(gate);
    await post(other);
    const find = async (key: string) => (await items(gateway)).find((item) => item.key === key)!;
    const states = async () => (await reads(gateway)).sort();
    expect((await mark(gateway, await find("ORC-1"))).status).toBe(200);

    // It does not wait for a while: a write within 30 days keeps the mark.
    await post({ ...gate, waiting: false });
    expect((await mark(gateway, await find("ORC-2"))).status).toBe(200);
    await post(gate);
    expect(await states()).toEqual([["Which gate should open?", true], ["Which seeds?", true]]);

    await post({ ...gate, waiting: false });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31 * 24 * 60 * 60 * 1000);
    expect((await mark(gateway, await find("ORC-2"))).status).toBe(200);
    await (await script(gateway, undefined))(gate);
    expect(await states()).toEqual([["Which gate should open?", false], ["Which seeds?", true]]);
  } finally {
    vi.useRealTimers();
    await gateway.close();
  }
}, 60_000);

it("marks no room question for a person who loses the room while the loops are read", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await stubCheck(shed);
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    await turn(gateway, room.path, "@pilot Paint the shed.", "Which colour do you want?", "bob");
    await settled(gateway, [colour], "bob");
    const [item] = await waiting(gateway, "bob");
    const { DurableWeb } = await import("../durable/web.js");
    const loopMemory = DurableWeb.prototype.loopMemory;
    // The mark reads the memory too: bob leaves the room during that read.
    const spy = vi.spyOn(DurableWeb.prototype, "loopMemory").mockImplementationOnce(async function (this: InstanceType<typeof DurableWeb>, ...args) {
      await call(gateway, "alice", `${room.path}/members/${gateway.accountId("bob")}`, "DELETE");
      return loopMemory.apply(this, args);
    });
    expect((await mark(gateway, item!, true, "bob")).status).toBe(404);
    expect(spy).toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await gateway.close();
  }
}, 60_000);

const bedBlock = '```openui-lang\nroot = Compare([{name: "Raised bed"}], [{point: "Drainage", values: ["good: fast"]}])\n```';
const bedText = "**Raised bed**\n- Drainage: ✓ fast";

it("asks the check about plain text in private and room chats, and keeps the source in the exchange", async () => {
  const gateway = await start();
  try {
    const check = await stubCheck(({ agentReply }) => agentReply.startsWith("Which bed")
      ? { kind: "question", question: "Which bed should get water?\n\n" + bedBlock } : {});
    await ask(gateway, "Compare the beds.", "Which bed?\n\n" + bedBlock);
    await vi.waitFor(() => expect(check.inputs).toHaveLength(1));
    expect(check.inputs[0]!.agentReply).toBe("Which bed?\n\n" + bedText);
    await vi.waitFor(async () => expect(await waiting(gateway)).toHaveLength(1));
    const [item] = await waiting(gateway);
    expect(await (await exchange(gateway, item!.id)).json()).toMatchObject({ reply: { text: "Which bed?\n\n" + bedBlock } });
    await ask(gateway, bedBlock, "Noted.");
    await vi.waitFor(() => expect(check.inputs).toHaveLength(2));
    expect(check.inputs[1]).toMatchObject({ messagesBeforeReply: bedText, openQuestions: [{ question: "Which bed should get water?" }] });

    const room = await createRoom(gateway);
    // A long text before the block puts the end of the block after the cut at 600 characters.
    await turn(gateway, room.path, "@pilot Compare the beds.", "w".repeat(560) + "\n\n" + bedBlock);
    await turn(gateway, room.path, "@pilot And now?", "The beds are ready.\n\n" + bedBlock);
    await vi.waitFor(() => expect(check.inputs).toHaveLength(4));
    expect(check.inputs[3]!.agentReply).toBe("The beds are ready.\n\n" + bedText);
    expect(check.inputs[3]!.messagesBeforeReply).toContain("[pilot] " + "w".repeat(560) + "\n\n**Raised bed**\n- Drainage");
    expect(check.inputs[3]!.messagesBeforeReply).not.toContain("openui");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("does not ask a person whose name is only in the source of a block", async () => {
  const gateway = await start({ multiUser: true });
  try {
    const check = await stubCheck(() => ({}));
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    await say(gateway, room.path, "The beds look dry.", "bob");
    const reply = '```openui-lang\nroot = Stack([bob])\nbob = Text("Beds are ready.")\n```';
    await turn(gateway, room.path, "@pilot Check the beds.", reply, "alice");
    await vi.waitFor(() => expect(check.inputs).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(check.inputs.map(({ person }) => person)).toEqual(["alice"]);
  } finally {
    await gateway.close();
  }
}, 60_000);

type Exchange = { request?: { text: string }; reply: { text: string; at: number; message?: string }; mark?: number };
const page = "Two gates are built.\n\n```openui-lang\nroot = Stack([north])\nnorth = Button(\"Open the north gate\")\n```\n\nWhich gate should open?";
const gateQuestion = "Which gate should open?";
const asksGate = ({ agentReply }: CheckInput): Verdict => agentReply.startsWith("Two gates") ? { kind: "question", question: gateQuestion } : {};
const feedOf = async (gateway: Gateway, threadId?: string) =>
  (await call(gateway, "local", "/api/agents/pilot/feed" + (threadId ? "?thread=" + threadId : ""))).items as
    { id: string; role: string; toolCallCount?: number }[];
const replyId = async (gateway: Gateway, threadId?: string) =>
  (await feedOf(gateway, threadId)).filter(({ role }) => role === "assistant").at(-1)!.id;
const waitingOne = (gateway: Gateway) => vi.waitFor(async () => {
  const found = await waiting(gateway);
  expect(found).toHaveLength(1);
  return found[0]! as Loop & { page?: true };
});

it("says that a question of Main and of a private thread has a page, and names the reply that holds it", async () => {
  const gateway = await posting();
  try {
    await stubCheck(asksGate);
    await list(gateway);
    gateway.script({ tool: "open_loops_list", args: {} }, page);
    expect((await gateway.send("local", "Look at the gates.", { clientSendId: "gates" })).status).toBe(202);
    const main = await waitingOne(gateway);
    expect(main).toMatchObject({ page: true, place: { kind: "main" } });
    const inMain = (await feedOf(gateway)).filter(({ role }) => role === "assistant").at(-1)!;
    expect(inMain.toolCallCount).toBe(1);
    expect(await read(gateway, main.id)).toMatchObject({ reply: { text: page, message: inMain.id } });

    const nursery = await thread(gateway, "Nursery");
    await ask(gateway, "And here?", page, nursery);
    await vi.waitFor(async () => expect(await waiting(gateway)).toHaveLength(2));
    const inThread = (await waiting(gateway)).find(({ place }) => place.kind === "thread")!;
    expect(inThread).toMatchObject({ page: true });
    expect(await read(gateway, inThread.id)).toMatchObject({ reply: { message: await replyId(gateway, nursery) } });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("names the reply of a reply item of a private chat", async () => {
  const gateway = await start();
  try {
    await stubCheck(() => ({}));
    await list(gateway);
    await ask(gateway, "Count the gates.", "Two gates.");
    const item = await vi.waitFor(async () => {
      const found = (await list(gateway)).items.find(({ type }) => type === "reply");
      expect(found).toBeDefined();
      return found!;
    });
    expect(item).not.toHaveProperty("page");
    expect(await (await exchange(gateway, item.id)).json()).toMatchObject({ reply: { text: "Two gates.", message: await replyId(gateway) } });
  } finally {
    await gateway.close();
  }
}, 60_000);

const answerTo = (message: string, clientSendId: string, threadId?: string) => ({
  message: "Open the north gate", clientSendId, ...(threadId && { sessionId: "thread:" + threadId }),
  answer: { to: { message }, values: {} },
});
const answer = (gateway: Gateway, message: string, clientSendId: string, threadId?: string) =>
  gateway.request("local", "/api/agents/pilot/messages", json("POST", answerTo(message, clientSendId, threadId)));

it("takes a question out of Open loops at once when the person answers its page in the chat", async () => {
  const gateway = await start();
  try {
    await stubCheck(asksGate);
    await list(gateway);
    const nursery = await thread(gateway, "Nursery");
    await ask(gateway, "Look at the gates.", page);
    await ask(gateway, "And here?", page, nursery);
    await vi.waitFor(async () => expect(await waiting(gateway)).toHaveLength(2));
    let release!: (reply: string) => void;
    const held = new Promise<string>((resolve) => { release = resolve; });
    gateway.script(() => held);
    const main = await replyId(gateway);
    try {
      expect((await answer(gateway, main, "north")).status).toBe(202);
      // The agent did not reply yet, so no question check ran.
      expect((await waiting(gateway)).map(({ place }) => place.kind)).toEqual(["thread"]);
      // A retry is accepted and changes nothing.
      expect((await answer(gateway, main, "north")).status).toBe(202);
      expect((await waiting(gateway)).map(({ place }) => place.kind)).toEqual(["thread"]);
    } finally {
      release("Opened.");
    }
    await gateway.waitForIdle("local");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("asks nothing when the check of a reply ends after the person answered its page", async () => {
  const gateway = await posting();
  try {
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    const check = await stubCheck(async (input) => {
      if (input.agentReply.startsWith("Two gates")) await slow;
      return asksGate(input);
    });
    await list(gateway);
    gateway.script({ tool: "open_loops_list", args: {} }, page, "Opened.");
    expect((await gateway.send("local", "Look at the gates.", { clientSendId: "gates" })).status).toBe(202);
    await vi.waitFor(() => expect(check.inputs).toHaveLength(1));
    expect((await answer(gateway, await replyId(gateway), "north")).status).toBe(202);
    await gateway.waitForIdle("local");
    finish();
    // The check of the next reply runs after the slow one.
    await check.checked("Opened.");
    expect(await waiting(gateway)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps the question of Main after a typed message and after an answer in a thread from Main", async () => {
  const gateway = await start();
  try {
    await stubCheck(asksGate);
    await list(gateway);
    await ask(gateway, "Look at the gates.", page);
    const main = await waitingOne(gateway);
    const reply = await replyId(gateway);
    const fork = (await call(gateway, "local", "/api/agents/pilot/threads", "POST", { messageId: reply })).id as string;
    let release!: (reply: string) => void;
    const held = new Promise<string>((resolve) => { release = resolve; });
    gateway.script(() => held, "Noted.");
    try {
      expect((await answer(gateway, reply, "in-thread", fork)).status).toBe(202);
      expect((await waiting(gateway)).map(({ id }) => id)).toContain(main.id);
      // The same words, typed: no record, and the question waits for the next check.
      expect((await gateway.postMessage("local", "Open the north gate", { clientSendId: "typed" })).status).toBe(202);
      expect((await waiting(gateway)).map(({ id }) => id)).toContain(main.id);
    } finally {
      release("Noted.");
    }
    await gateway.waitForIdle("local");
    // The send ID of the typed message again, now as an answer: refused with 409.
    expect((await answer(gateway, reply, "typed")).status).toBe(409);
    expect((await waiting(gateway)).map(({ id }) => id)).toContain(main.id);
    expect((await feedOf(gateway)).find(({ id }) => id === reply)).not.toHaveProperty("answered");
  } finally {
    await gateway.close();
  }
}, 60_000);

const button = "```openui-lang\nroot = Button(\"Yes\")\n```";
const offAtStart = "```openui-lang\nroot = Stack([name, send])\n$name = \"\"\nname = Input(\"Name\", $name)\nsend = Button(\"Send\", @ToAssistant($name))\n```";

it("marks a posted item with a page, by the tool and by a job script, and no other item", async () => {
  const gateway = await posting();
  try {
    await stubCheck(() => ({}));
    await list(gateway);
    const post = await script(gateway, undefined);
    const contexts = {
      button: "Two gates.\n\n" + button,
      "off at start": offAtStart,
      "no button": "```openui-lang\nroot = Text(\"Two gates\")\n```",
      quoted: "> ```openui-lang\n> root = Button(\"Yes\")\n> ```",
      listed: "- Example:\n\n  ```openui-lang\n  root = Button(\"Yes\")\n  ```",
      plain: "Two gates are built.",
    };
    for (const [key, context] of Object.entries(contexts)) await post({ key, question: key + "?", context });
    await post({ key: "loop", question: "loop?", context: button, waiting: false });
    gateway.script({ tool: "open_loops_post", args: { key: "tool", question: "tool?", context: button } }, "Posted.");
    expect((await gateway.send("local", "Post it.", { clientSendId: "post" })).status).toBe(202);
    await gateway.waitForIdle("local");
    const posted = (await items(gateway)).filter(({ key }) => key) as (Loop & { page?: true })[];
    expect(posted).toHaveLength(8);
    expect(posted.filter(({ page }) => page).map(({ key }) => key).sort()).toEqual(["button", "off at start", "tool"]);
    expect(posted.filter((item) => "page" in item && item.page !== true)).toEqual([]);
    for (const item of posted.filter(({ page }) => page)) {
      expect((await read(gateway, item.id) as Exchange).reply).not.toHaveProperty("message");
    }
  } finally {
    await gateway.close();
  }
}, 60_000);

it("takes a context of 16,000 characters from the tool and a script, and refuses a longer one", async () => {
  const gateway = await posting();
  try {
    await stubCheck(() => ({}));
    await list(gateway);
    const post = await script(gateway, undefined);
    const context = "x".repeat(16_000);
    expect((await post({ key: "script", question: "Script?", context })).status).toBe(200);
    gateway.script({ tool: "open_loops_post", args: { key: "tool", question: "Tool?", context } }, "Posted.");
    expect((await gateway.send("local", "Post it.", { clientSendId: "post" })).status).toBe(202);
    await gateway.waitForIdle("local");
    const posted = (await items(gateway)).filter(({ key }) => key);
    expect(posted.map(({ key }) => key).sort()).toEqual(["script", "tool"]);
    for (const item of posted) expect((await read(gateway, item.id) as Exchange).reply.text).toBe(context);

    const refused = await post({ key: "long", question: "Long?", context: context + "x" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/context.*16000/);
    gateway.script({ tool: "open_loops_post", args: { key: "long-tool", question: "Long?", context: context + "x" } }, "Refused.");
    expect((await gateway.send("local", "Post it again.", { clientSendId: "again" })).status).toBe(202);
    await gateway.waitForIdle("local");
    const result = gateway.requests.at(-1)!.messages.filter(({ role }) => role === "toolResult").at(-1);
    expect(JSON.stringify(result)).toMatch(/context.*16000/);
    expect((await items(gateway)).filter(({ key }) => key)).toHaveLength(2);
  } finally {
    await gateway.close();
  }
}, 60_000);

const roomFeed = async (gateway: Gateway, path: string, user: User = "local") =>
  (await call(gateway, user, path + "/feed")).items as { id: string; role: string; text: string; answered?: { by: { name: string } } }[];
/** The ID of the last message of the agent in a room or room thread with this text. */
const roomMessage = async (gateway: Gateway, path: string, text: string, user: User = "local") =>
  (await roomFeed(gateway, path, user)).filter((item) => item.role === "assistant" && item.text === text).at(-1)!.id;

it("says that a room question has a page, and gives a project question as plain text", async () => {
  let context!: ExtensionContext;
  const gateway = await posting({
    fixtureExtensions: async () => [...await openLoops(), fixtureThreadOwner],
    startChannels(ctx) { context = bindExtensionContext(ctx, { id: "fixture" }); },
  });
  try {
    await stubCheck(asksGate);
    await list(gateway);
    const room = await createRoom(gateway);
    const side = room.path + "/threads/" + (await call(gateway, "local", room.path + "/threads", "POST", {})).id;
    const sidePage = page.replace("Which gate should open?", "Which side gate?");
    await turn(gateway, room.path, "@pilot Look at the gates.\n\n" + button, page);
    await waitingOne(gateway);
    await turn(gateway, side, "@pilot Look at the side gates.", sidePage);
    const hidden = await context.createPrivateThread!("pilot", "local", { title: "Orchard", hiddenFromSidebar: true });
    await context.postThreadQuestion!("pilot", "local", hidden, { key: "plan", question: "Project gate?", context: page });
    await ask(gateway, "Show the plan.", page, hidden);

    const found = await vi.waitFor(async () => {
      const items = await waiting(gateway) as (Loop & { page?: true })[];
      expect(items).toHaveLength(3);
      return items;
    });
    const inRoom = found.find(({ place }) => place.kind === "room")!;
    const inSide = found.find(({ place }) => place.kind === "room-thread")!;
    const project = found.find(({ place }) => place.kind === "thread")!;
    expect(inRoom).toMatchObject({ page: true });
    expect(inSide).toMatchObject({ page: true });
    expect(await read(gateway, inRoom.id)).toMatchObject({ reply: { text: page, message: await roomMessage(gateway, room.path, page) } });
    expect(await read(gateway, inSide.id)).toMatchObject({ reply: { text: sidePage, message: await roomMessage(gateway, side, sidePage) } });
    // A request of a room can be a message of another agent: the page draws no request.
    expect((await read(gateway, inRoom.id)).request.text).toBe("@pilot Look at the gates.\n\n[Yes]");

    expect(project).not.toHaveProperty("page");
    for (const id of [project.id, Buffer.from(JSON.stringify(["a", "pilot", hidden])).toString("base64url")]) {
      const body = JSON.stringify(await read(gateway, id));
      expect(body).toContain("[Open the north gate]");
      expect(body).not.toContain("openui-lang");
    }
    expect((await answer(gateway, await replyId(gateway, hidden), "project", hidden)).status).toBe(202);
    await gateway.waitForIdle("local");
  } finally {
    await gateway.close();
  }
}, 60_000);

const roomAnswer = (gateway: Gateway, path: string, message: string, clientSendId: string, user: User = "local") =>
  gateway.request(user, path + "/messages", json("POST", { clientSendId, message: "Open the north gate", answer: { to: { message }, values: {} } }));
const loopOf = (...where: (string | null)[]) => Buffer.from(JSON.stringify(where)).toString("base64url");

it("names the message of a room reply item, and who answered its page", async () => {
  const gateway = await posting({ multiUser: true });
  try {
    await stubCheck(() => ({}));
    await list(gateway, "alice");
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    // The first list of bob starts his read mark: the reply after it is new to him.
    await list(gateway, "bob");
    await turn(gateway, room.path, "@pilot Look at the gates.", page, "alice");
    const message = await roomMessage(gateway, room.path, page, "alice");
    const item = loopOf("r", room.id, null);
    expect(await read(gateway, item, "bob")).toMatchObject({ reply: { text: page, message } });
    expect((await read(gateway, item, "bob")).reply).not.toHaveProperty("answered");

    // The agent does not reply yet, so the page stays the newest reply of the room.
    let release!: (reply: string) => void;
    const held = new Promise<string>((resolve) => { release = resolve; });
    gateway.script(() => held);
    try {
      expect((await roomAnswer(gateway, room.path, message, "north", "alice")).ok).toBe(true);
      expect((await read(gateway, item, "bob")).reply).toMatchObject({ message, answered: { by: { name: "alice" }, values: {} } });
    } finally {
      release("Opened.");
    }
    await lastText(gateway, room.path, "Opened.", "alice");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("takes a room question out for each person who has it when one of them answers its page", async () => {
  const gateway = await posting({ multiUser: true });
  try {
    await stubCheck(asksGate);
    await list(gateway, "alice");
    const room = await createRoom(gateway, "alice");
    await call(gateway, "alice", room.path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" });
    await say(gateway, room.path, "I watch.", "bob");
    await turn(gateway, room.path, "@pilot Look at the gates.", "Bob, see the plan.", "alice");
    await turn(gateway, room.path, "@pilot Show the gates.", page.replace("Which gate should open?", "Bob and Alice, which gate?"), "alice");
    const [item] = await vi.waitFor(async () => {
      expect(await waiting(gateway, "alice")).toHaveLength(1);
      expect(await waiting(gateway, "bob")).toHaveLength(1);
      return waiting(gateway, "bob");
    });
    const { reply } = await read(gateway, item!.id, "bob");

    gateway.script("Opened.");
    expect((await roomAnswer(gateway, room.path, reply.message, "north", "alice")).ok).toBe(true);
    await vi.waitFor(async () => {
      expect(await waiting(gateway, "alice")).toEqual([]);
      expect(await waiting(gateway, "bob")).toEqual([]);
    });
    await lastText(gateway, room.path, "Opened.", "alice");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("asks nothing when the check of a room reply ends after its page was answered", async () => {
  const gateway = await posting();
  try {
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    const check = await stubCheck(async (input) => {
      if (input.agentReply.startsWith("Two gates")) await slow;
      return asksGate(input);
    });
    await list(gateway);
    const room = await createRoom(gateway);
    await turn(gateway, room.path, "@pilot Look at the gates.", page);
    await vi.waitFor(() => expect(check.inputs).toHaveLength(1));
    const message = await roomMessage(gateway, room.path, page);
    gateway.script("Opened.");
    expect((await roomAnswer(gateway, room.path, message, "north")).ok).toBe(true);
    await lastText(gateway, room.path, "Opened.");
    finish();
    // The check of the next reply runs after the slow one.
    await check.checked("Opened.");
    expect(await waiting(gateway)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives the place of a posted item with its exchange, and no place for a question of the check", async () => {
  const gateway = await posting();
  try {
    await stubCheck(asksGate);
    await list(gateway);
    const room = await createRoom(gateway);
    const threadId = (await call(gateway, "local", room.path + "/threads", "POST", {})).id as string;
    gateway.script({ tool: "open_loops_post", args: { key: "room-post", question: "Posted in a room?", context: page } }, "Posted.");
    await say(gateway, room.path + "/threads/" + threadId, "@pilot Post the gate question.");
    await lastText(gateway, room.path + "/threads/" + threadId, "Posted.");
    const posted = await waitingOne(gateway);
    expect(posted).toMatchObject({ page: true, key: "room-post" });
    expect(await read(gateway, posted.id)).toMatchObject({
      reply: { text: page }, place: { kind: "room-thread", room: room.id, thread: threadId },
    });

    await turn(gateway, room.path, "@pilot Look at the gates.", page);
    const asked = await vi.waitFor(async () => (await waiting(gateway)).find(({ key }) => !key)!);
    expect(await read(gateway, asked!.id)).not.toHaveProperty("place");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("takes a posted item that the check joined with a room reply out when a member answers that page", async () => {
  const gateway = await posting();
  try {
    await stubCheck(asksGate);
    await list(gateway);
    const room = await createRoom(gateway);
    gateway.script({ tool: "open_loops_post", args: { ...gate, context: "Posted words." } }, page);
    await say(gateway, room.path, "@pilot Look at the gates.");
    await lastText(gateway, room.path, page);
    const item = await vi.waitFor(async () => {
      const found = await waitingOne(gateway);
      expect(found).toMatchObject({ key: "ORC-1", place: { kind: "room" } });
      return found;
    });
    gateway.script("Opened.");
    expect((await roomAnswer(gateway, room.path, await roomMessage(gateway, room.path, page), "north")).ok).toBe(true);
    await vi.waitFor(async () => expect((await waiting(gateway)).map(({ id }) => id)).not.toContain(item.id));
    await lastText(gateway, room.path, "Opened.");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("takes a posted item that the check joined with a reply out when the person answers that reply", async () => {
  const gateway = await posting();
  try {
    await stubCheck(asksGate);
    await list(gateway);
    gateway.script({ tool: "open_loops_post", args: { ...gate, context: "Posted words." } }, page, "Opened.");
    expect((await gateway.send("local", "Look at the gates.", { clientSendId: "gates" })).status).toBe(202);
    const item = await vi.waitFor(async () => {
      const found = await waitingOne(gateway);
      expect(found).toMatchObject({ key: "ORC-1", place: { kind: "main" } });
      return found;
    });
    expect(item).not.toHaveProperty("page");
    await gateway.waitForIdle("local");
    expect((await answer(gateway, await replyId(gateway), "north")).status).toBe(202);
    expect(await waiting(gateway)).toEqual([]);
    await gateway.waitForIdle("local");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps the send a success when the question cannot be handled, and handles it on a retry", async () => {
  const gateway = await start();
  const { getUserSessionsPath } = await import("@mage/extension-multi-user/isolation");
  const marks = path.join(path.dirname(getUserSessionsPath(undefined, gateway.home)), "agent-handled.json");
  const errors = vi.spyOn(console, "error");
  try {
    await stubCheck(asksGate);
    await list(gateway);
    await ask(gateway, "Look at the gates.", page);
    const item = await waitingOne(gateway);
    const reply = await replyId(gateway);
    // The mark file cannot be read or written while a directory has its name.
    await fs.mkdir(marks, { recursive: true });
    gateway.script("Opened.");
    expect((await answer(gateway, reply, "north")).status).toBe(202);
    await gateway.waitForIdle("local");
    expect(errors.mock.calls.flat().join(" ")).toContain("Could not handle the question of an answered reply");
    await fs.rm(marks, { recursive: true });
    expect((await waiting(gateway)).map(({ id }) => id)).toEqual([item.id]);
    expect((await answer(gateway, reply, "north")).status).toBe(202);
    expect(await waiting(gateway)).toEqual([]);
  } finally {
    errors.mockRestore();
    await gateway.close();
  }
}, 60_000);

it("gives no page to a stored question that has no reply ID, and a memory note with a block as text", async () => {
  const gateway = await start();
  const { getUserSessionsPath } = await import("@mage/extension-multi-user/isolation");
  const file = path.join(path.dirname(getUserSessionsPath(undefined, gateway.home)), "agent-questions.json");
  try {
    await stubCheck(asksGate);
    await list(gateway);
    await ask(gateway, "Look at the gates.", page);
    expect(await waitingOne(gateway)).toMatchObject({ page: true });
    const stored = JSON.parse(await fs.readFile(file, "utf8")) as { exchange: Exchange }[];
    delete stored[0]!.exchange.reply.message;
    await fs.writeFile(file, JSON.stringify(stored));
    expect(await waitingOne(gateway)).not.toHaveProperty("page");

    gateway.script({ tool: "topics_update", args: { action: "save", title: "Gate plan", note: page } }, "Saved.");
    expect((await gateway.send("local", "Note the plan.", { clientSendId: "note" })).status).toBe(202);
    await gateway.waitForIdle("local");
    const loop = (await list(gateway)).items.find(({ type }) => type === "loop")!;
    expect(loop).not.toHaveProperty("page");
    const body = JSON.stringify(await read(gateway, loop.id));
    expect(body).toContain("[Open the north gate]");
    expect(body).not.toContain("openui-lang");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("saves a post with an empty optional field as a post without that field", async () => {
  const gateway = await posting();
  try {
    await list(gateway);
    const post = await script(gateway, undefined);
    const saved = async (key: string, extra: object) => {
      expect(await post({ ...gate, key, ...extra })).toMatchObject({ status: 200 });
      const item = (await items(gateway)).find((found) => found.key === key)!;
      return { due: item.due, source: item.source, text: (await read(gateway, item.id) as Exchange).reply.text };
    };
    const bare = { due: undefined, source: undefined, text: gate.context };
    expect(await saved("empty", { suggestedAnswer: "", due: "", source: { url: "", title: "" } })).toEqual(bare);
    expect(await saved("blank", { suggestedAnswer: " \n ", due: "  ", source: { url: " \n", title: "Beds" } })).toEqual(bare);
    expect(await saved("no title", { source: { url: source.url, title: " " } })).toEqual({ ...bare, source: { url: source.url } });

    // An update with an empty field takes the stored value away, like an update without the field.
    await saved("update", { suggestedAnswer: "North.", due: "2999-03-01", source });
    expect(await saved("update", { suggestedAnswer: "", due: "", source: { url: "" } })).toEqual(bare);

    for (const wrong of [{ due: "2027-02-30" }, { source: { url: "file:///etc/hosts" } }, { source: { title: "Beds" } }, { source: { url: "", title: 1 }, due: 5 }]) {
      expect(await post({ ...gate, key: "wrong", ...wrong })).toMatchObject({ status: 400 });
    }
  } finally {
    await gateway.close();
  }
}, 60_000);

it("tells the agent when to leave out the due date and the source", async () => {
  const gateway = await posting();
  try {
    await list(gateway);
    await ask(gateway, "Paint the shed.", "Done.");
    await gateway.waitForIdle("local");
    const post = getCurrentTools(gateway.requests.at(-1)!.messages).find(({ name }) => name === "open_loops_post")!;
    expect(post.parameters).toMatchObject({ properties: {
      due: { description: "YYYY-MM-DD. Only a date that you were given. Else leave it out." },
      source: { description: "Only a page that you were given or have read. Else leave it out.",
        properties: { url: { description: "http or https" } } },
    } });
  } finally {
    await gateway.close();
  }
}, 40_000);

const undrawable = "Seats.\n\n```openui-lang\nroot = Stack([$seat = \"Folding mats\"])\n```";
const drawable = "Seats.\n\n```openui-lang\nroot = Text(\"Folding mats\")\n```";

it("refuses a block that cannot be drawn, from the tool and the route, and saves the corrected post", async () => {
  const gateway = await posting({ extraConfig: {} });
  try {
    await list(gateway);
    const post = await script(gateway, undefined);
    const error = /^context: .*openui-lang block cannot be drawn/;
    const ways = {
      script: async (context: string) => await post({ ...gate, key: "script", context }),
      route: async (context: string) => await outside(gateway, "local", { agent: "pilot", ...gate, key: "route", context }),
    };
    for (const way of Object.values(ways)) {
      expect(await way(undrawable)).toMatchObject({ status: 400, body: { error: expect.stringMatching(error) } });
    }
    gateway.script({ tool: "open_loops_post", args: { ...gate, key: "tool", context: undrawable } }, "Refused.");
    expect((await gateway.send("local", "Post it.", { clientSendId: "post" })).status).toBe(202);
    await gateway.waitForIdle("local");
    expect(JSON.stringify(gateway.requests.at(-1)!.messages.filter(({ role }) => role === "toolResult").at(-1)))
      .toMatch(/context: .*openui-lang block cannot be drawn/);
    expect((await items(gateway)).filter(({ key }) => key)).toEqual([]);

    for (const way of Object.values(ways)) expect(await way(drawable)).toMatchObject({ status: 200 });
    const [item] = (await items(gateway)).filter(({ key }) => key === "script");
    // A refused update leaves the stored item as it was.
    expect(await post({ ...gate, key: "script", question: "Which seat?", context: undrawable })).toMatchObject({ status: 400 });
    expect((await items(gateway)).find(({ key }) => key === "script")).toEqual(item);
    expect((await read(gateway, item!.id) as Exchange).reply.text).toBe(drawable);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses a block without its fence lines, from the tool and the route", async () => {
  const gateway = await posting({ extraConfig: {} });
  try {
    await list(gateway);
    const post = await script(gateway, undefined);
    const block = 'root = Stack([a])\na = Text("Folding mats")';
    const error = /^context: .*no fence lines.*```openui-lang/;
    // The apostrophe opens a string for a parser that starts at the first line.
    for (const context of [block, "I don't know.\n\n" + block]) {
      expect(await post({ ...gate, context })).toMatchObject({ status: 400, body: { error: expect.stringMatching(error) } });
      expect(await outside(gateway, "local", { agent: "pilot", ...gate, context }))
        .toMatchObject({ status: 400, body: { error: expect.stringMatching(error) } });
    }
    expect(await items(gateway)).toEqual([]);

    const accepted = {
      plain: "Two gates are built.",
      table: "| Gate | Side |\n| -- | -- |\n| One | North |",
      code: "```sh\nsow --crop kale\n```",
      "code with root": '```\nroot = Text("x")\n```',
      quoted: '> ```openui-lang\n> root = Text("Yes")\n> ```',
      listed: '- Example:\n\n  ```openui-lang\n  root = Stack([send]\n  ```',
      "lost part": '```openui-lang\nroot = Stack([a, b])\na = Text("Kept")\nb = Nothing()\n```',
      device: "The disk is\nroot = /dev/sda1",
      truth: "root = true",
      call: "root = Max(a, b)",
      words: "root = the base of the tree",
      indented: 'Example:\n  root = Text("x")',
      "indented code": '    root = Text("x")',
      "space and tab": '  \troot = Text("x")',
      "after an empty line": '\r\n    root = Text("x")',
    };
    for (const [key, context] of Object.entries(accepted)) {
      expect(await post({ ...gate, key, context }), key).toMatchObject({ status: 200 });
    }
  } finally {
    await gateway.close();
  }
}, 60_000);
