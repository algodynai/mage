import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];
type Loop = { id: string; type: string; status: string; text: string; at: number; due?: string; href: string;
  agent: { id: string; name: string }; place: { kind: string; room?: { id: string }; thread?: { id: string; title: string } } };
type CheckInput = { agent: string; person: string; today: string; openQuestions: { id: string; question: string }[];
  messagesBeforeReply: string; agentReply: string };
/** What the model says about one reply. `answers` names open questions by their text. */
type Verdict = { kind?: "question" | "offer" | "none"; question?: string; due?: string; answers?: string[] };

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
    const answered = input.openQuestions.filter((open) => answers.includes(open.question)).map(({ id }) => id);
    return "```json\n" + JSON.stringify({ kind, question, due, answered }) + "\n```";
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
        : agentReply.startsWith("Shall I order") ? { kind: "question", question: "Should the agent order seeds?", due: "2027-03-01" }
          : agentReply.startsWith("Done") ? { kind: "offer", question: "Do you want more detail?" }
            : {});
    await ask(gateway, "Paint the shed.", "Which colour do you want?");
    await ask(gateway, "Restock the nursery.", "Shall I order seeds by 1 March 2027?", nursery);
    await ask(gateway, "Count the jars.", "Done. Want more detail?");

    const items = await vi.waitFor(async () => {
      const items = await waiting(gateway);
      expect(items).toHaveLength(2);
      return items;
    });
    await check.checked("Done. Want more detail?");
    expect(items.map(({ type, text, due, place, href }) => [type, text, due, place.kind, href])).toEqual([
      ["question", "Should the agent order seeds?", "2027-03-01", "thread", "/chat/pilot?thread=" + nursery],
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
      reply: { text: "Which colour do you want?", at: items[1]!.at },
      mark: items[1]!.at,
    });
    await call(gateway, "local", "/api/me/agent-read", "PUT", { agentId: "pilot", seenAt: items[1]!.at, thread: null });
    expect((await list(gateway)).items.filter(({ status }) => status === "new").map(({ text }) => text)).toContain("Herbs watered.");
  } finally {
    await gateway.close();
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
  } finally {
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
    expect((await list(gateway, "alice")).items.map(({ status, text }) => [status, text])).toEqual([["quiet", "Nursery"]]);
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
