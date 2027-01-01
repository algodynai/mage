import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { AgentConversationDetail, AgentConversationsResponse, AgentRun, AgentRunDetail, FeedItem, FeedWindow } from "@mage/shared";
import type { ScriptedFunction } from "../durable/faux.js";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { runtimeFixture } from "../test-utils/durable-runtime.js";
import { linkedGateways, threadRoom } from "../test-utils/linked-rooms.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];
type Options = NonNullable<Parameters<typeof startDurableTestGateway>[0]>;
type Request = Parameters<ScriptedFunction>[2];
type Line = string | { tool: string } | { errorMessage: string };

const IDS = ["pom", "jony", "lode"];

function startGateway(options: Options = {}) {
  return startDurableTestGateway({
    enableDurableMode: false,
    additionalAgents: IDS.map((id) => ({ id, name: id[0]!.toUpperCase() + id.slice(1), model: { provider: "faux", model: "fixture" } })),
    ...options,
  });
}

async function post(gateway: Gateway, user: User, path: string, body: object = {}) {
  const response = await gateway.request(user, path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  expect(response.ok).toBe(true);
  return response.json();
}

async function room(gateway: Gateway, user: User = "local", agents = IDS) {
  const { id } = await post(gateway, user, "/api/chat-projects", { name: "Launch review" }) as { id: string };
  for (const agentId of agents) await post(gateway, user, `/api/rooms/${id}/agents`, { agentId });
  return { id, path: "/api/rooms/" + id };
}

let sends = 0;
const say = (gateway: Gateway, user: User, path: string, message: string) =>
  post(gateway, user, path + "/messages", { clientSendId: "send-" + ++sends, message });

async function feed(gateway: Gateway, user: User, path: string) {
  return (await (await gateway.request(user, path + "/feed")).json() as FeedWindow).items;
}

const texts = (items: FeedItem[]) => items.map((item) => ("sender" in item ? item.sender + ": " : "") + ("text" in item ? item.text : ""));

const userInputs = (request: Request) => request.messages.filter((item) => item.role === "user").map((item) =>
  typeof item.content === "string" ? item.content : item.content.map((block) => block.type === "text" ? block.text : "").join(""));

/** The agent of a model request: the one that its room block does not list. */
function readerOf(prompt: string) {
  const block = /<room_agents>[\s\S]*<\/room_agents>/.exec(prompt)?.[0] ?? "";
  return IDS.find((id) => !block.includes(`- ${id}:`))!;
}

/**
 * Answers each agent from its own list, in order, so that concurrent turns need no shared order.
 * Returns the inputs that each turn of each agent read.
 */
function play(gateway: Gateway, lines: Record<string, (Line | ((signal?: AbortSignal) => Promise<Line>))[]>) {
  const read: Record<string, string[][]> = { pom: [], jony: [], lode: [] };
  const answer: ScriptedFunction = async (_model, signal, request) => {
    const prompt = request.messages.filter((item) => item.role === "system")
      .map((item) => JSON.stringify(item)).join("") || JSON.stringify(request);
    const reader = readerOf(prompt.replaceAll("\\n", "\n"));
    read[reader]!.push(userInputs(request));
    const next = lines[reader]?.shift() ?? "NO_REPLY";
    return typeof next === "function" ? next(signal) : next;
  };
  gateway.script(...Array<ScriptedFunction>(40).fill(answer));
  return read;
}

const settled = (gateway: Gateway, user: User, path: string, check: (items: FeedItem[]) => void) =>
  vi.waitFor(async () => check(await feed(gateway, user, path)), { timeout: 20_000, interval: 50 });

it("starts an agent that another agent mentions, and resumes the asking agent once with the result", async () => {
  const gateway = await startGateway();
  try {
    const { path } = await room(gateway);
    const read = play(gateway, {
      pom: ["@jony can you check the picker?", "The picker is fine."],
      jony: ["It works."],
    });
    await say(gateway, "local", path, "@pom check the launch.");
    await settled(gateway, "local", path, (items) => expect(texts(items)).toEqual([
      "Local user: @pom check the launch.", "Pom: @jony can you check the picker?", "Jony: It works.", "Pom: The picker is fine.",
    ]));
    const [asked, request, answer, last] = await feed(gateway, "local", path);
    expect(asked).toMatchObject({ mentions: [{ agentId: "pom", state: "replied", replyId: last!.id }] });
    expect(request).toMatchObject({ agentId: "pom", mentions: [{ agentId: "jony", state: "replied", replyId: answer!.id }] });
    expect(read.jony).toHaveLength(1);
    expect(read.pom).toHaveLength(2);
    expect(read.pom[1]!.at(-1)).toBe([
      "[from Mage]",
      "The agents that you mentioned in this room are done. Their messages are above.",
      "- Jony: answered",
      "You and Jony: hop 1 of 3.",
      "Write a message if you have something to add or to finish. If not, reply with exactly NO_REPLY.",
    ].join("\n"));
    expect(read.pom[1]!.join("\n")).toContain("[from Jony via web]\nIt works.");
  } finally {
    await gateway.close();
  }
}, 40_000);

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => { resolve = release; });
  return { promise, resolve };
}

it("gives one answer to a member and an agent who mention a busy agent", async () => {
  const gateway = await startGateway();
  const release = latch();
  try {
    const { path } = await room(gateway);
    const started = latch();
    const read = play(gateway, {
      pom: [async () => { started.resolve(); await release.promise; return { tool: "room_files_list" }; }, "Both done."],
      jony: [async () => { await started.promise; return "@pom turn the scheduled jobs off first."; }],
    });
    await say(gateway, "local", path, "@pom and @jony, look.");
    await settled(gateway, "local", path, (items) => expect(texts(items)).toContain("Jony: @pom turn the scheduled jobs off first."));
    await vi.waitFor(async () => {
      const jony = (await feed(gateway, "local", path)).at(-1) as Extract<FeedItem, { role: "assistant" }>;
      expect(jony.mentions).toMatchObject([{ agentId: "pom", state: "received" }]);
    }, { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    release.resolve();
    await settled(gateway, "local", path, (items) => expect(texts(items)).toContain("Pom: Both done."));
    // Jony asked Pom, so his run waits for this answer and ends after its resume.
    await settled(gateway, "local", path, (items) => expect(items[0]).toMatchObject({ mentions: [{ state: "replied" }, { state: "replied" }] }));
    const items = await feed(gateway, "local", path);
    const final = items.find((item) => "text" in item && item.text === "Both done.")!;
    expect(items[0]).toMatchObject({ mentions: [{ agentId: "jony", state: "replied" }, { agentId: "pom", state: "replied", replyId: final.id }] });
    expect(read.pom).toHaveLength(2);
    expect(final).toMatchObject({ replyTo: ["r_1", "r_2"] });
    expect(read.pom[1]!.filter((input) => input.includes("turn the scheduled jobs off")).length).toBe(1);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("counts a mention that joined a run as a hop, so the next ask in that conversation starts nobody", async () => {
  const gateway = await startGateway({ extraConfig: { agentConversations: { hopLimit: 1 } } });
  const release = latch();
  try {
    const { path } = await room(gateway);
    const started = latch();
    const read = play(gateway, {
      pom: [async () => { started.resolve(); await release.promise; return { tool: "room_files_list" }; }, "Both done."],
      jony: [async () => { await started.promise; return "@pom turn the jobs off first."; }, "@pom and the alerts?", "NO_REPLY"],
    });
    await say(gateway, "local", path, "@pom and @jony, look.");
    await settled(gateway, "local", path, (items) => expect(texts(items)).toContain("Jony: @pom turn the jobs off first."));
    await vi.waitFor(async () => {
      const ask = (await feed(gateway, "local", path)).find((item) => "text" in item && item.text === "@pom turn the jobs off first.");
      expect(ask).toMatchObject({ mentions: [{ agentId: "pom", state: "received" }] });
    }, { timeout: 10_000 });
    release.resolve();
    await vi.waitFor(() => expect(read.jony).toHaveLength(3), { timeout: 20_000 });
    await settled(gateway, "local", path, (items) => expect(items[0]).toMatchObject({ mentions: [{ state: "replied" }, { state: "replied" }] }));
    const items = await feed(gateway, "local", path);
    const final = items.find((item) => "text" in item && item.text === "Both done.")!;
    expect(items.find((item) => "text" in item && item.text === "@pom turn the jobs off first."))
      .toMatchObject({ mentions: [{ agentId: "pom", state: "replied", replyId: final.id }] });
    expect(items.find((item) => "text" in item && item.text === "@pom and the alerts?")).toMatchObject({
      mentions: [{ agentId: "pom", state: "ended", notStarted: {
        reason: "hop_limit", text: "Jony and Pom used all 1 hops in this conversation.",
      } }],
    });
    expect(read.jony[2]!.at(-1)).toContain("- Pom: did not start. You used all 1 hops with Pom.");
    // One turn of Pom, with its two model requests. The second ask starts no new turn.
    expect(read.pom).toHaveLength(2);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("ends all runs when agents ask each other in a circle", async () => {
  const gateway = await startGateway();
  try {
    const { path } = await room(gateway);
    const read = play(gateway, {
      pom: ["@jony start.", "Red.", "Pom is done."],
      jony: ["@lode go on.", "Jony is done."],
      lode: ["@pom which color?", "Lode is done."],
    });
    await say(gateway, "local", path, "@pom pick a color.");
    await settled(gateway, "local", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Pom is done."));
    expect(texts(await feed(gateway, "local", path))).toEqual([
      "Local user: @pom pick a color.", "Pom: @jony start.", "Jony: @lode go on.", "Lode: @pom which color?",
      "Pom: Red.", "Lode: Lode is done.", "Jony: Jony is done.", "Pom: Pom is done.",
    ]);
    expect([read.pom.length, read.jony.length, read.lode.length]).toEqual([3, 2, 2]);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("stops two agents at the hop limit, says why and posts nothing for NO_REPLY", async () => {
  const gateway = await startGateway({ extraConfig: { agentConversations: { hopLimit: 2 } } });
  try {
    const { path } = await room(gateway);
    const read = play(gateway, {
      pom: ["@jony one.", "@jony two.", "@jony three.", "NO_REPLY"],
      jony: ["Answer one.", "Answer two."],
    });
    await say(gateway, "local", path, "@pom go.");
    await vi.waitFor(() => expect(read.pom).toHaveLength(4), { timeout: 20_000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const items = await feed(gateway, "local", path);
    expect(texts(items)).toEqual([
      "Local user: @pom go.", "Pom: @jony one.", "Jony: Answer one.", "Pom: @jony two.", "Jony: Answer two.", "Pom: @jony three.",
    ]);
    expect(items.at(-1)).toMatchObject({ mentions: [{ agentId: "jony", state: "ended", notStarted: {
      reason: "hop_limit", text: "Pom and Jony used all 2 hops in this conversation.",
    } }] });
    expect(items[0]).toMatchObject({ mentions: [{ agentId: "pom", state: "replied", replyId: items.at(-1)!.id }] });
    expect(read.pom[3]!.at(-1)).toContain(
      "- Jony: did not start. You used all 2 hops with Jony. Answer with what you have and say what is missing.");
    expect([read.pom.length, read.jony.length]).toEqual([4, 2]);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("lists the agents of the room in the prompt and does not offer ask_agent", async () => {
  const gateway = await startGateway();
  try {
    const { path } = await room(gateway);
    play(gateway, { pom: ["Hello."] });
    await say(gateway, "local", path, "@pom hello.");
    await settled(gateway, "local", path, (items) => expect(items).toHaveLength(2));
    const prompt = JSON.stringify(gateway.requests[0]!.messages);
    expect(prompt).toContain("<room_agents>");
    expect(prompt).toContain("- jony: Jony");
    expect(prompt).not.toContain("- pom: Pom");
    expect(prompt).toContain("You can go back and forth with the same agent 3 times in one conversation.");
    expect(gateway.offeredTools(0)).not.toContain("ask_agent");
  } finally {
    await gateway.close();
  }
}, 40_000);

it("stops a waiting run and the runs below it, for the member who started it and not for another member", async () => {
  const gateway = await startGateway({ multiUser: true });
  const release = latch();
  try {
    const { path, id } = await room(gateway, "alice", ["pom", "jony"]);
    for (const user of ["bob", "carol"] as const) await post(gateway, "alice", path + "/members", { userId: gateway.accountId(user), mode: "read" });
    const read = play(gateway, {
      pom: ["@jony check.", "Never."],
      jony: [async (signal) => {
        await Promise.race([release.promise, new Promise((resolve) => signal?.addEventListener("abort", resolve))]);
        return "Late.";
      }],
    });
    await say(gateway, "bob", path, "@pom go.");
    let runId = "";
    await settled(gateway, "bob", path, (items) => {
      const live = (items[0] as Extract<FeedItem, { role: "user" }>).mentions![0]!.live!;
      expect(live).toMatchObject({ status: "waiting", waitingFor: [{ agentId: "jony", name: "Jony" }] });
      runId = live.runId!;
    });
    const stop = (user: User) => gateway.request(user, `${path}/agents/pom/stop`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runId }),
    });
    expect((await stop("carol")).status).toBe(403);
    expect(await (await stop("bob")).json()).toEqual({ status: "stopped" });
    release.resolve();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(texts(await feed(gateway, "bob", path))).toEqual(["bob: @pom go.", "Pom: @jony check."]);
    expect([read.pom.length, read.jony.length]).toEqual([1, 1]);
    expect(id).toBeTruthy();
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 60_000);

it("resumes once after a restart while the agent waits", async () => {
  const gateway = await startGateway();
  const block = latch();
  try {
    const { path } = await room(gateway);
    const read = play(gateway, {
      pom: ["@jony check.", "Thanks."],
      jony: [async (signal) => {
        await Promise.race([block.promise, new Promise((resolve) => signal?.addEventListener("abort", resolve))]);
        return "Lost.";
      }],
    });
    await say(gateway, "local", path, "@pom go.");
    await vi.waitFor(() => expect(read.jony).toHaveLength(1), { timeout: 10_000 });
    const after = { pom: ["Thanks."], jony: ["Checked."] };
    await gateway.restart(undefined, async () => { block.resolve(); });
    const again = play(gateway, after);
    await settled(gateway, "local", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Thanks."));
    expect(texts(await feed(gateway, "local", path)).filter((text) => text.startsWith("Pom: Thanks"))).toHaveLength(1);
    expect(again.pom.length).toBeLessThanOrEqual(1);
  } finally {
    block.resolve();
    await gateway.close();
  }
}, 60_000);

const agentRuns = async (gateway: Gateway, user: User, path: string) =>
  (await (await gateway.request(user, path + "/agent-runs")).json() as { items: AgentRun[] }).items;
const conversations = async (gateway: Gateway, user: User, query = "") =>
  await (await gateway.request(user, "/api/agent-conversations" + query)).json() as AgentConversationsResponse;

it("shows the runs to the people who can open the room, in every place, and to nobody else", async () => {
  const gateway = await startGateway({ multiUser: true, enableDurableMode: true });
  try {
    const { path, id } = await room(gateway, "alice", ["pom", "jony"]);
    await post(gateway, "alice", path + "/members", { userId: gateway.accountId("bob"), mode: "read" });
    for (const user of ["alice", "bob"] as const) await gateway.setDurableMode(user, true);
    const watchers = { alice: await gateway.socket("alice"), bob: await gateway.socket("bob"), carol: await gateway.socket("carol") };
    play(gateway, { pom: ["@jony check the picker.", "Fine."], jony: ["It works."] });
    await say(gateway, "alice", path, "@pom check the launch.");
    await settled(gateway, "alice", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Fine."));
    await vi.waitFor(async () => expect(await agentRuns(gateway, "bob", path)).toMatchObject([{ status: "done" }]));

    const [run] = await agentRuns(gateway, "bob", path);
    expect(run).toMatchObject({
      agentId: "jony", callerAgentId: "pom", task: "Check the picker.", hop: 1,
      origin: { kind: "room", roomId: id, room: "Launch review", agentId: "pom", request: "Check the launch.", user: { name: "alice" } },
    });
    for (const detailPath of [`${path}/agent-runs/${run!.id}`, `/api/agents/jony/agent-runs/${run!.id}`]) {
      const member = await gateway.request("bob", detailPath);
      expect(member.status).toBe(200);
      expect.soft(await member.json()).toMatchObject({
        fullView: false, reply: "It works.", canStop: false, user: { name: "alice" },
        path: [{ agentId: "pom" }, { agentId: "jony" }],
      });
      const admin = await gateway.request("alice", detailPath);
      expect(admin.status).toBe(200);
      expect(await admin.json()).not.toHaveProperty("fullView");
    }
    const page = await conversations(gateway, "bob");
    expect(page.items).toMatchObject([{ origin: { room: { id, name: "Launch review" }, user: { name: "alice" } }, runs: [{ agentId: "jony" }] }]);
    expect((await conversations(gateway, "bob", "?q=picker")).items).toHaveLength(1);
    expect((await conversations(gateway, "bob", "?agent=jony")).items).toHaveLength(1);
    const received = (user: keyof typeof watchers) => watchers[user].events.filter((event) => event.type === "agent_run_changed");
    expect(received("bob")).toContainEqual(expect.objectContaining({ roomId: id, runId: run!.id }));
    expect(received("carol")).toEqual([]);

    const hidden = async (user: User) => {
      expect((await gateway.request(user, path + "/agent-runs")).status).toBe(404);
      expect((await gateway.request(user, `${path}/agent-runs/${run!.id}`)).status).toBe(404);
      const none = await conversations(gateway, user);
      expect([none.items, none.running, none.agents, none.counts]).toEqual([[], [], [], { conversations: 0, agents: 0 }]);
      expect((await conversations(gateway, user, "?q=picker")).items).toEqual([]);
    };
    await gateway.setDurableMode("carol", true);
    await hidden("carol");
    expect((await gateway.request("alice", `${path}/members/${gateway.accountId("bob")}`, { method: "DELETE" })).ok).toBe(true);
    await hidden("bob");
    // A new access key makes the page drop the older pages that it loaded.
    expect((await conversations(gateway, "bob")).access).not.toBe(page.access);
    expect((await gateway.request("alice", path, { method: "DELETE" })).ok).toBe(true);
    expect((await conversations(gateway, "alice")).items).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("answers a mention that arrives as the turn ends with one later turn", async () => {
  const gateway = await startGateway();
  const release = latch();
  try {
    const { path } = await room(gateway);
    const started = latch();
    const read = play(gateway, {
      pom: [async () => { started.resolve(); await release.promise; return "Draft."; }, "Read it."],
      jony: [async () => { await started.promise; return "@pom wait."; }],
    });
    await say(gateway, "local", path, "@pom and @jony, look.");
    await settled(gateway, "local", path, (items) => expect(texts(items)).toContain("Jony: @pom wait."));
    await new Promise((resolve) => setTimeout(resolve, 300));
    release.resolve();
    await settled(gateway, "local", path, (items) => expect(texts(items).slice(2)).toEqual(["Pom: Draft.", "Pom: Read it."]));
    expect(read.pom[1]!.filter((input) => input.includes("@pom wait.")).length).toBe(1);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("tells the asking agent that a run failed", async () => {
  const gateway = await startGateway();
  try {
    const { path } = await room(gateway);
    const read = play(gateway, {
      pom: ["@jony check.", "Noted."],
      jony: [async () => ({ errorMessage: "invalid request: bad crate" })],
    });
    await say(gateway, "local", path, "@pom go.");
    await settled(gateway, "local", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Noted."));
    expect(read.pom[1]!.at(-1)).toMatch(/- Jony: failed: .+/);
    expect(await agentRuns(gateway, "local", path)).toMatchObject([{ status: "failed" }]);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("fails the run of an asked agent that leaves the room, and keeps mentions in an archived room as text", async () => {
  const gateway = await startGateway();
  const release = latch();
  try {
    const { path, id } = await room(gateway);
    const read = play(gateway, {
      pom: ["@jony check.", "Noted."],
      jony: [async (signal) => {
        await Promise.race([release.promise, new Promise((resolve) => signal?.addEventListener("abort", resolve))]);
        return "Late.";
      }],
    });
    await say(gateway, "local", path, "@pom go.");
    await vi.waitFor(() => expect(read.jony).toHaveLength(1), { timeout: 10_000 });
    expect((await gateway.request("local", `${path}/agents/jony`, { method: "DELETE" })).ok).toBe(true);
    await settled(gateway, "local", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Noted."));
    expect(read.pom[1]!.at(-1)).toContain("failed: Jony left the room");

    play(gateway, { pom: [async () => {
      expect((await gateway.request("local", `${path}/archive`, { method: "PUT" })).ok).toBe(true);
      return "@lode take over.";
    }] });
    await say(gateway, "local", path, "@pom once more.");
    await settled(gateway, "local", path, (items) => expect(texts(items).at(-1)).toBe("Pom: @lode take over."));
    expect((await feed(gateway, "local", path)).at(-1)).not.toHaveProperty("mentions");
    expect(id).toBeTruthy();
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

// ALG-1158: the gateway that hosts the room decides.
it("wakes no agent for an agent mention while Agent Conversations is off, in the room and in a thread", async () => {
  const gateway = await startGateway();
  try {
    const { path } = await room(gateway);
    const thread = path + "/threads/" + (await post(gateway, "local", path + "/threads") as { id: string }).id;
    const off = await gateway.request("local", "/api/admin/features/agentConversations", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }),
    });
    expect(off.status).toBe(200);
    const read = play(gateway, { pom: ["@jony here.", "@jony there."], jony: ["It works."] });
    await say(gateway, "local", path, "@pom go.");
    await settled(gateway, "local", path, (items) => expect(texts(items)).toEqual(["Local user: @pom go.", "Pom: @jony here."]));
    await say(gateway, "local", thread, "@pom go.");
    await settled(gateway, "local", thread, (items) => expect(texts(items)).toEqual(["Local user: @pom go.", "Pom: @jony there."]));
    expect(JSON.stringify(gateway.requests.map((request) => request.messages))).not.toContain("<room_agents>");
    expect(await agentRuns(gateway, "local", path)).toEqual([]);
    expect((await feed(gateway, "local", path)).at(-1)).not.toHaveProperty("mentions.0");
    expect(read.jony).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("lets a person mention an agent while Agent Conversations is off", async () => {
  const gateway = await startGateway({ extraConfig: { agentConversations: { enabled: false } } });
  try {
    const { path } = await room(gateway);
    gateway.script("Here.");
    await say(gateway, "local", path, "@jony are you there?");
    await settled(gateway, "local", path, (items) => expect(texts(items)).toEqual(["Local user: @jony are you there?", "Jony: Here."]));
  } finally {
    await gateway.close();
  }
}, 40_000);

it("keeps one run of an agent in the room and one in a thread", async () => {
  const gateway = await startGateway();
  const release = latch();
  try {
    const { path } = await room(gateway);
    const thread = path + "/threads/" + (await post(gateway, "local", path + "/threads") as { id: string }).id;
    let turns = 0;
    const held = async () => { turns++; await release.promise; return "Done."; };
    play(gateway, { pom: ["@jony here.", "@jony there.", "Ok.", "Ok."], jony: [held, held] });
    await say(gateway, "local", path, "@pom go.");
    await say(gateway, "local", thread, "@pom go.");
    await vi.waitFor(() => expect(turns).toBe(2), { timeout: 15_000 });
    release.resolve();
    await vi.waitFor(async () => expect((await agentRuns(gateway, "local", path)).map((run) => run.status)).toEqual(["done", "done"]), { timeout: 15_000 });
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it.each([false, true])("keeps the other requests of a queued batch when one is cancelled, restart=%s", async (restart) => {
  const release = latch();
  const hold = latch();
  const held = latch();
  const batched = latch();
  const gateway = await startGateway({
    async beforeRoomCommit({ lastSeq }) {
      if (lastSeq === 2) { held.resolve(); await hold.promise; }
    },
    afterRoomCommit({ lastSeq }) { if (lastSeq === 4) batched.resolve(); },
  });
  try {
    const { path } = await room(gateway, "local", ["pom"]);
    const hanging = async (signal?: AbortSignal) => {
      await Promise.race([release.promise, new Promise((resolve) => signal?.addEventListener("abort", resolve))]);
      return "First.";
    };
    const read = play(gateway, { pom: [hanging, "Second."] });
    await say(gateway, "local", path, "@pom one.");
    await vi.waitFor(() => expect(read.pom).toHaveLength(1), { timeout: 10_000 });
    await say(gateway, "local", path, "Some context.");
    await held.promise;
    await say(gateway, "local", path, "@pom two.");
    await say(gateway, "local", path, "@pom three.");
    hold.resolve();
    await batched.promise;
    expect((await gateway.request("local", `${path}/messages/r_3/mentions/pom`, { method: "DELETE" })).status).toBe(200);
    if (restart) {
      await gateway.restart(undefined, async () => { release.resolve(); });
      play(gateway, { pom: ["First.", "Second."] });
    } else release.resolve();
    await settled(gateway, "local", path, (items) => expect(items[3]).toMatchObject({ mentions: [{ agentId: "pom", state: "replied" }] }));
    expect((await feed(gateway, "local", path))[2]).toMatchObject({ mentions: [{ agentId: "pom", state: "ended" }] });
  } finally {
    hold.resolve();
    release.resolve();
    await gateway.close();
  }
}, 60_000);

it("lets the member who started the conversation cancel a queued agent request, and shows no run for it", async () => {
  const gateway = await startGateway({ multiUser: true });
  const release = latch();
  try {
    const { path } = await room(gateway, "alice");
    for (const user of ["bob", "carol"] as const) await post(gateway, "alice", path + "/members", { userId: gateway.accountId(user), mode: "read" });
    const read = play(gateway, {
      jony: [async (signal) => {
        await Promise.race([release.promise, new Promise((resolve) => signal?.addEventListener("abort", resolve))]);
        return "Done for carol.";
      }],
      lode: ["@pom ask jony."],
      pom: ["@jony check.", "@jony check again."],
    });
    await say(gateway, "carol", path, "@jony count.");
    await vi.waitFor(() => expect(read.jony).toHaveLength(1), { timeout: 10_000 });
    await say(gateway, "bob", path, "@lode go.");
    await settled(gateway, "bob", path, (items) => expect(texts(items)).toContain("Pom: @jony check."));
    await say(gateway, "bob", path, "@pom also this.");
    await settled(gateway, "bob", path, (items) => expect(texts(items)).toContain("Pom: @jony check again."));

    const items = await feed(gateway, "bob", path);
    const asked = items.find((item) => "text" in item && item.text === "@jony check.") as Extract<FeedItem, { role: "assistant" }>;
    expect(asked.mentions).toEqual([{ agentId: "jony", state: "received", cancelBy: gateway.accountId("bob") }]);
    await vi.waitFor(async () => expect((await agentRuns(gateway, "bob", path)).find((run) => run.agentId === "pom")?.waitingFor)
      .toEqual([{ agentId: "jony", name: "Jony" }]), { timeout: 10_000 });

    const cancel = (user: User) => gateway.request(user, `${path}/messages/${asked.id}/mentions/jony`, { method: "DELETE" });
    expect((await cancel("carol")).status).toBe(403);
    expect((await cancel("bob")).status).toBe(200);
    const after = (await feed(gateway, "bob", path)).find((item) => item.id === asked.id);
    expect(after).toMatchObject({ mentions: [{ agentId: "jony", state: "ended" }] });
    expect((after as Extract<FeedItem, { role: "assistant" }>).mentions![0]).not.toHaveProperty("agentRunId");
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 60_000);

it("does not start a CLI agent for a conversation of a member who may not use it", async () => {
  const run = vi.fn(async () => ({ text: "Never." }));
  const gateway = await startGateway({
    multiUser: true, fixtureExtensions: [runtimeFixture(run, { singleUserOnly: true })],
    additionalAgents: [{ id: "pom", model: { provider: "faux", model: "fixture" } }, { id: "lode", name: "Lode", extraYaml: "sdk: echo", model: { provider: "faux", model: "fixture" } }],
  });
  try {
    await fs.writeFile(path.join(gateway.home, "cli-runtimes.json"), JSON.stringify({ level: "superadmin", acceptances: [] }));
    const { path: room_ } = await room(gateway, "alice", ["pom", "lode"]);
    await post(gateway, "alice", room_ + "/members", { userId: gateway.accountId("bob"), mode: "read" });
    gateway.script("@lode check.", "Noted.");
    await say(gateway, "bob", room_, "@pom go.");
    await settled(gateway, "bob", room_, (items) => expect(texts(items).at(-1)).toBe("pom: Noted."));
    expect((await feed(gateway, "bob", room_))[1]).toMatchObject({
      mentions: [{ agentId: "lode", state: "ended", notStarted: { reason: "not_allowed", text: "bob can’t use Lode." } }],
    });
    expect(run).not.toHaveBeenCalled();
  } finally {
    await gateway.close();
  }
}, 40_000);

/** Where the gateway stops between an agent's message and the resume of that agent. */
const stops = {
  "after the append and before the row": async () => {
    const { AgentRunsService } = await import("../durable/agent-runs.js");
    return vi.spyOn(AgentRunsService.prototype, "insertRoomRun").mockImplementation(() => { throw new Error("Stopped."); });
  },
  "after the row and before the start": async () => {
    const { AgentRunsService } = await import("../durable/agent-runs.js");
    const insert = AgentRunsService.prototype.insertRoomRun;
    return vi.spyOn(AgentRunsService.prototype, "insertRoomRun").mockImplementation(function (this: InstanceType<typeof AgentRunsService>, run) {
      insert.call(this, run);
      throw new Error("Stopped.");
    });
  },
  "before the agent is resumed": async () => {
    const { MentionLog } = await import("../rooms/mention-log.js");
    return vi.spyOn(MentionLog.prototype, "resumes").mockReturnValue([]);
  },
};

it.each(Object.keys(stops) as (keyof typeof stops)[])("gives one run, one delivery and one resume after a restart %s", async (when) => {
  const gateway = await startGateway();
  try {
    const { path } = await room(gateway);
    const read = play(gateway, { pom: ["@jony check.", "Thanks."], jony: ["Checked."] });
    const stop = await stops[when]();
    await say(gateway, "local", path, "@pom go.");
    await vi.waitFor(() => expect(stop).toHaveBeenCalled(), { timeout: 10_000 });
    await gateway.restart(undefined, async () => { stop.mockRestore(); });
    await settled(gateway, "local", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Thanks."));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(texts(await feed(gateway, "local", path))).toEqual(["Local user: @pom go.", "Pom: @jony check.", "Jony: Checked.", "Pom: Thanks."]);
    expect([read.pom.length, read.jony.length]).toEqual([2, 1]);
    expect(await agentRuns(gateway, "local", path)).toMatchObject([{ agentId: "jony", status: "done", hop: 1 }]);
  } finally {
    vi.restoreAllMocks();
    await gateway.close();
  }
}, 40_000);

it("does not let a stopped run go on with a resume that was queued behind its turn, and keeps other requests", async () => {
  const gateway = await startGateway();
  const release = latch();
  try {
    const { path } = await room(gateway);
    const busy = latch();
    const read = play(gateway, {
      pom: ["@jony check.", async (signal) => {
        busy.resolve();
        await new Promise((resolve) => signal?.addEventListener("abort", resolve));
        return "Never.";
      }, "Fresh start."],
      jony: [async () => { await release.promise; return "Checked."; }],
    });
    await say(gateway, "local", path, "@pom go.");
    await settled(gateway, "local", path, (items) => expect(texts(items)).toContain("Pom: @jony check."));
    await say(gateway, "local", path, "@pom more.");
    await busy.promise;
    release.resolve();
    await settled(gateway, "local", path, (items) => expect(texts(items)).toContain("Jony: Checked."));
    // The resume of Pom is now queued behind the turn that runs.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await post(gateway, "local", path + "/agents/pom/stop");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(read.pom).toHaveLength(2);
    expect(texts(await feed(gateway, "local", path))).not.toContain("Pom: Fresh start.");
    await say(gateway, "local", path, "@pom again.");
    await settled(gateway, "local", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Fresh start."));
    expect(read.pom[2]!.join("\n")).not.toContain("The agents that you mentioned in this room are done.");
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 60_000);

it("says where the request of a run names the asked agent, and nothing when the mention was at its start", async () => {
  const gateway = await startGateway();
  try {
    const { path } = await room(gateway);
    play(gateway, { pom: ["Please, @jony, look. @lode check what Lode wrote."], jony: ["Looked."], lode: ["Checked."] });
    await say(gateway, "local", path, "@pom go.");
    await vi.waitFor(async () => expect(await agentRuns(gateway, "local", path)).toHaveLength(2), { timeout: 10_000 });
    const runs = await agentRuns(gateway, "local", path);
    const origin = (agentId: string) => runs.find((run) => run.agentId === agentId)!.origin;
    expect(runs.find((run) => run.agentId === "jony")!.task).toBe("Please, Jony, look. Lode check what Lode wrote.");
    expect(origin("jony")).toMatchObject({ mentionAt: 8 });
    expect(origin("lode")).toMatchObject({ mentionAt: 20 });
  } finally {
    await gateway.close();
  }
}, 40_000);

it("names no place in the request for a mention at its start", async () => {
  const gateway = await startGateway();
  try {
    const { path } = await room(gateway);
    play(gateway, { pom: ["@jony check what Jony wrote."], jony: ["Checked."] });
    await say(gateway, "local", path, "@pom go.");
    await vi.waitFor(async () => expect(await agentRuns(gateway, "local", path)).toHaveLength(1), { timeout: 10_000 });
    const [run] = await agentRuns(gateway, "local", path);
    expect(run!.task).toBe("Check what Jony wrote.");
    expect(run!.origin).not.toHaveProperty("mentionAt");
  } finally {
    await gateway.close();
  }
}, 40_000);

it("answers the first mention after a restart between the last refusal notice and the end of the run", async () => {
  const gateway = await startGateway({ extraConfig: { agentConversations: { hopLimit: 1 } } });
  try {
    const { path } = await room(gateway);
    play(gateway, { pom: ["@jony one.", "@jony two.", "@jony three."], jony: ["Answer."] });
    const { MentionLog } = await import("../rooms/mention-log.js");
    const finish = MentionLog.prototype.finishRun;
    let stopped = false;
    const stop = vi.spyOn(MentionLog.prototype, "finishRun").mockImplementation(function (this: InstanceType<typeof MentionLog>, ...args) {
      if (args[2] !== "pom") return finish.apply(this, args);
      stopped = true;
      throw new Error("Stopped.");
    });
    await say(gateway, "local", path, "@pom go.");
    await vi.waitFor(() => expect(stopped).toBe(true), { timeout: 20_000 });
    await gateway.restart(undefined, async () => { stop.mockRestore(); });
    await settled(gateway, "local", path, (items) => expect(items[0]).toMatchObject({ mentions: [{ agentId: "pom", state: "replied" }] }));
  } finally {
    vi.restoreAllMocks();
    await gateway.close();
  }
}, 60_000);

it("tells an agent that joined a turn who stopped it", async () => {
  const gateway = await startGateway();
  const release = latch();
  try {
    const { path } = await room(gateway);
    const started = latch();
    const read = play(gateway, {
      pom: [async () => { started.resolve(); await release.promise; return { tool: "room_files_list" }; },
        async (signal) => {
          await new Promise((resolve) => signal?.addEventListener("abort", resolve));
          return "Never.";
        }],
      lode: [async () => { await started.promise; return "@pom which shed?"; }, "Noted."],
    });
    await say(gateway, "local", path, "@pom and @lode, look.");
    await settled(gateway, "local", path, (items) => expect(texts(items)).toContain("Lode: @pom which shed?"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    release.resolve();
    // The second request of the turn has the message of Lode, so the turn took the mention in.
    await vi.waitFor(() => expect(read.pom[1]?.join("\n")).toContain("@pom which shed?"), { timeout: 10_000 });
    await post(gateway, "local", path + "/agents/pom/stop");
    await vi.waitFor(() => expect(read.lode).toHaveLength(2), { timeout: 15_000 });
    expect(read.lode[1]!.at(-1)).toContain("- Pom: stopped by ");
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("resumes an agent after a refusal when a member also started the turn that got the notice", async () => {
  const gateway = await startGateway({ extraConfig: { agentConversations: { hopLimit: 1 } } });
  const release = latch();
  try {
    const { path } = await room(gateway);
    const started = latch();
    const read = play(gateway, {
      pom: ["@jony one.", "@jony two.", async () => { started.resolve(); await release.promise; return { tool: "room_files_list" }; },
        "@jony three.", "Done."],
      jony: ["Answer."],
    });
    await say(gateway, "local", path, "@pom go.");
    await started.promise;
    await say(gateway, "local", path, "@pom status?");
    await new Promise((resolve) => setTimeout(resolve, 500));
    release.resolve();
    await settled(gateway, "local", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Done."));
    expect(read.pom[3]!.join("\n")).toContain("@pom status?");
    expect(read.pom[4]!.at(-1)).toContain("- Jony: did not start.");
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("shows the steps of a turn that ended without a message in the run detail, and posts nothing for it", async () => {
  const gateway = await startGateway();
  try {
    const { path } = await room(gateway);
    play(gateway, {
      pom: ["@jony check.", "Thanks."],
      jony: ["@lode check.", { tool: "room_files_list" }, "NO_REPLY"],
      lode: ["Checked."],
    });
    await say(gateway, "local", path, "@pom go.");
    await settled(gateway, "local", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Thanks."));
    const run = (await agentRuns(gateway, "local", path)).find((item) => item.agentId === "jony")!;
    const detail = await (await gateway.request("local", `${path}/agent-runs/${run.id}`)).json() as AgentRunDetail;
    expect(detail.steps.items.flatMap((item) => item.toolCalls.map((call) => call.name))).toEqual(["room_files_list"]);
    expect(JSON.stringify(detail.steps.items.map((item) => item.parts))).not.toContain("NO_REPLY");
    expect(detail.reply).toBe("@lode check.");
    // The run that Jony asked for names the step of the turn that asked.
    expect(detail.children).toMatchObject([{ agentId: "lode", turnId: detail.steps.items[0]!.id }]);
    expect(detail.steps.items).toHaveLength(2);
    expect(texts(await feed(gateway, "local", path))).toEqual([
      "Local user: @pom go.", "Pom: @jony check.", "Jony: @lode check.", "Lode: Checked.", "Pom: Thanks.",
    ]);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("serves the page of a room conversation by room access, and lets only its starter and the room owner stop it", async () => {
  const gateway = await startGateway({ multiUser: true, enableDurableMode: true });
  const release = latch();
  try {
    const { path, id } = await room(gateway, "alice", ["pom", "jony"]);
    for (const user of ["bob", "carol"] as const) await post(gateway, "alice", path + "/members", { userId: gateway.accountId(user), mode: "read" });
    for (const user of ["alice", "bob", "carol"] as const) await gateway.setDurableMode(user, true);
    const held = async (signal?: AbortSignal) => {
      await Promise.race([release.promise, new Promise((resolve) => signal?.addEventListener("abort", resolve))]);
      return "Late.";
    };
    play(gateway, { pom: ["@jony check the picker."], jony: [held] });
    await say(gateway, "bob", path, "@pom check the launch.");
    let conversationId = "";
    let runId = "";
    await vi.waitFor(async () => {
      const [run] = await agentRuns(gateway, "carol", path);
      expect(run).toMatchObject({ status: "working" });
      ({ conversationId, id: runId } = run!);
    }, { timeout: 15_000 });
    const url = "/api/agent-conversations/" + conversationId;
    const get = async <T>(user: User, at = "") => await (await gateway.request(user, url + at)).json() as T;
    const stop = (user: User, at = "") => gateway.request(user, url + at + "/stop", { method: "POST" });

    await vi.waitFor(async () => expect(await get("carol")).toMatchObject({
      origin: { room: { id, name: "Launch review" }, user: { name: "bob" }, conversation: "main" },
      user: { name: "bob" }, canStop: false,
      first: { agentId: "pom", status: "waiting", task: "Check the launch.", waitingFor: [{ agentId: "jony" }] },
      runs: [{ id: runId, agentId: "jony" }],
    }), { timeout: 15_000 });
    expect(await get("bob", "?view=timeline")).toMatchObject({ canStop: true, origin: { user: { name: "bob", viewer: true } } });
    expect((await get<AgentConversationDetail>("carol", "?view=timeline")).origin.user).not.toHaveProperty("viewer");
    expect((await get<AgentConversationDetail>("bob")).origin.user).not.toHaveProperty("viewer");
    expect(await get("alice")).toMatchObject({ canStop: true });
    const first = await get<AgentRunDetail>("carol", "/first");
    expect(first).toMatchObject({ agentId: "pom", children: [{ id: runId }] });
    expect(first.steps.items).toMatchObject([{ text: "@jony check the picker." }]);
    // A member has no Full view, so the page shows the simple view.
    expect(first).toMatchObject({ fullView: false });
    expect(await get("carol", "/runs/" + runId)).toMatchObject({ id: runId, canStop: false, fullView: false });
    expect((await stop("carol")).status).toBe(403);
    expect((await stop("carol", "/runs/" + runId)).status).toBe(403);

    // The member who started it loses the room, and with it the page.
    expect((await gateway.request("alice", `${path}/members/${gateway.accountId("bob")}`, { method: "DELETE" })).ok).toBe(true);
    for (const at of ["", "?view=timeline", "/first", "/runs/" + runId]) expect((await gateway.request("bob", url + at)).status).toBe(404);
    expect((await stop("bob")).status).toBe(404);
    expect((await stop("bob", "/runs/" + runId)).status).toBe(404);

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await (await stop("alice")).json()).toEqual({ status: "stopped" });
    await vi.waitFor(async () => expect(await get("carol")).toMatchObject({
      endedAt: expect.any(Number), first: { status: "stopped" }, runs: [{ status: "stopped" }],
    }), { timeout: 15_000 });
    const stoppedPage = await get<AgentConversationDetail>("carol", "?view=timeline");
    const wait = stoppedPage.timeline!.bars.first!.find((bar) => bar.kind === "wait");
    // The lane ends where its last bar ends, not at the message that asked.
    expect(stoppedPage.first.endedAt).toBe(wait!.endedAt);
    expect(wait).toMatchObject({ runs: [{ runId, name: "Jony" }] });
    expect(wait!.endedAt! - wait!.startedAt).toBeGreaterThanOrEqual(300);
    expect(await (await stop("alice")).json()).toEqual({ status: "already_finished" });
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 60_000);

it("claims no stop time for a stopped room agent when no record holds it", async () => {
  const gateway = await startGateway({ multiUser: true, enableDurableMode: true });
  const release = latch();
  try {
    const { path } = await room(gateway, "alice", ["pom", "jony"]);
    await gateway.setDurableMode("alice", true);
    // Jony finishes. Pom then works on the answer and is stopped before it writes a message.
    let woken = false;
    play(gateway, {
      pom: ["@jony check the picker.", (signal?: AbortSignal) => { woken = true; return holds(release.promise, "Late.")(signal); }],
      jony: [later("Checked.")],
    });
    await say(gateway, "alice", path, "@pom check the launch.");
    let conversationId = "";
    await vi.waitFor(async () => {
      const [run] = await agentRuns(gateway, "alice", path);
      expect(run).toMatchObject({ status: "done" });
      expect(woken).toBe(true);
      conversationId = run!.conversationId;
    }, { timeout: 15_000 });
    expect(await stopConversation(gateway, "alice", conversationId)).toEqual({ status: "stopped" });

    let page: AgentConversationDetail | undefined;
    await vi.waitFor(async () => {
      page = await (await gateway.request("alice", `/api/agent-conversations/${conversationId}?view=timeline`)).json() as AgentConversationDetail;
      expect(page.first.status).toBe("stopped");
    }, { timeout: 15_000 });
    expect(page!.timeline!.bars.first).toEqual([{ kind: "unknown", startedAt: expect.any(Number), endedAt: expect.any(Number) }]);
    expect(page!.first.endedAt).toBeUndefined();
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 60_000);

it("cuts the waits of a room conversation into the bars of its timeline", async () => {
  const gateway = await startGateway({ multiUser: true, enableDurableMode: true });
  const release = latch();
  try {
    const { path } = await room(gateway, "alice");
    await gateway.setDurableMode("alice", true);
    play(gateway, {
      // The last turns take time, so that they have a bar.
      pom: ["@jony check the picker.", later("Fine.")],
      jony: ["@lode check the mockup.", later("It works.")],
      lode: [holds(release.promise, "It matches.")],
    });
    await say(gateway, "alice", path, "@pom check the launch.");
    let runs: AgentRun[] = [];
    await vi.waitFor(async () => {
      runs = await agentRuns(gateway, "alice", path);
      expect(runs.map((run) => run.status).sort()).toEqual(["waiting", "working"]);
    }, { timeout: 15_000 });
    const jony = runs.find((run) => run.agentId === "jony")!;
    const lode = runs.find((run) => run.agentId === "lode")!;
    const url = `/api/agent-conversations/${jony.conversationId}?view=timeline`;
    const get = async () => await (await gateway.request("alice", url)).json() as AgentConversationDetail;

    await vi.waitFor(async () => {
      const { timeline } = await get();
      expect(timeline?.bars[jony.id]?.at(-1)).toEqual({ kind: "wait", startedAt: expect.any(Number), runs: [{ runId: lode.id, name: "Lode" }] });
      expect(timeline?.bars.first?.at(-1)).toEqual({ kind: "wait", startedAt: expect.any(Number), runs: [{ runId: jony.id, name: "Jony" }] });
      expect(timeline?.bars.first?.[0]).toMatchObject({ kind: "work" });
    }, { timeout: 15_000 });

    release.resolve();
    await vi.waitFor(async () => {
      const body = await get();
      expect(body.endedAt).toEqual(expect.any(Number));
      for (const id of [jony.id, "first"]) {
        expect(body.timeline!.bars[id]!.map((bar) => bar.kind)).toEqual(["work", "wait", "work"]);
        expect(body.timeline!.bars[id]!.every((bar) => bar.endedAt !== undefined)).toBe(true);
      }
      expect(body.timeline!.bars[lode.id]!.map((bar) => bar.kind)).toEqual(["work"]);
    }, { timeout: 15_000 });
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 60_000);

/** A turn that runs until it is released or stopped. */
const holds = (release: Promise<void>, text: string, onStop?: () => void) => async (signal?: AbortSignal) => {
  await Promise.race([release, new Promise<void>((resolve) => signal?.addEventListener("abort", () => { onStop?.(); resolve(); }))]);
  return text;
};

const later = (text: string) => () => new Promise<string>((resolve) => setTimeout(() => resolve(text), 100));

const stopConversation = async (gateway: Gateway, user: User, conversationId: string) =>
  (await gateway.request(user, `/api/agent-conversations/${conversationId}/stop`, { method: "POST" })).json();

it("stops the runs below a run that ended because its agent left the room", async () => {
  const gateway = await startGateway({ enableDurableMode: true });
  const release = latch();
  try {
    await gateway.setDurableMode("local", true);
    const { path } = await room(gateway);
    const stopped = vi.fn();
    const read = play(gateway, {
      pom: ["@jony check.", "Noted."],
      jony: ["@lode check.", "Never."],
      lode: [holds(release.promise, "Late.", stopped)],
    });
    await say(gateway, "local", path, "@pom go.");
    await vi.waitFor(() => expect(read.lode).toHaveLength(1), { timeout: 10_000 });
    expect((await gateway.request("local", `${path}/agents/jony`, { method: "DELETE" })).ok).toBe(true);
    await settled(gateway, "local", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Noted."));
    const { conversationId } = (await agentRuns(gateway, "local", path))[0]!;

    expect(await stopConversation(gateway, "local", conversationId)).toEqual({ status: "stopped" });
    await vi.waitFor(() => expect(stopped).toHaveBeenCalled(), { timeout: 10_000 });
    await vi.waitFor(async () => expect((await agentRuns(gateway, "local", path)).find((run) => run.agentId === "lode"))
      .toMatchObject({ status: "stopped" }), { timeout: 10_000 });
    expect(texts(await feed(gateway, "local", path))).not.toContain("Lode: Late.");
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 40_000);

it("keeps the resume of another starter's conversation when one conversation of the same agent is stopped", async () => {
  const gateway = await startGateway({ multiUser: true, enableDurableMode: true });
  const release = latch();
  try {
    const { path } = await room(gateway, "alice");
    for (const user of ["bob", "carol"] as const) await post(gateway, "alice", path + "/members", { userId: gateway.accountId(user), mode: "read" });
    for (const user of ["bob", "carol"] as const) await gateway.setDurableMode(user, true);
    const stopped = vi.fn();
    const read = play(gateway, {
      pom: ["@jony check.", "Noted.", "@lode check for Carol.", "Carol, Lode is done."],
      jony: ["@lode check.", "Never."],
      lode: [holds(release.promise, "Late.", stopped), "Lode checked."],
    });
    // Bob's conversation goes on below Pom after Jony left, so Pom is free for Carol's request.
    await say(gateway, "bob", path, "@pom go.");
    await vi.waitFor(() => expect(read.lode).toHaveLength(1), { timeout: 10_000 });
    expect((await gateway.request("alice", `${path}/agents/jony`, { method: "DELETE" })).ok).toBe(true);
    await settled(gateway, "bob", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Noted."));
    const { conversationId } = (await agentRuns(gateway, "bob", path))[0]!;
    await say(gateway, "carol", path, "@pom and you.");
    await settled(gateway, "carol", path, (items) => expect(texts(items)).toContain("Pom: @lode check for Carol."));

    expect(await stopConversation(gateway, "bob", conversationId)).toEqual({ status: "stopped" });
    await vi.waitFor(() => expect(stopped).toHaveBeenCalled(), { timeout: 10_000 });
    await settled(gateway, "carol", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Carol, Lode is done."));
    expect(read.pom[3]!.at(-1)).toContain("- Lode: answered");
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 60_000);

it("shows the step label of a room run, and `unknown` while a trace of the row is missing", async () => {
  const gateway = await startGateway({ enableDurableMode: true });
  try {
    const { path } = await room(gateway, "local", ["pom", "jony"]);
    play(gateway, {
      pom: ["@jony check the picker.", "Fine."],
      jony: [async () => { await new Promise((resolve) => setTimeout(resolve, 100)); return { tool: "room_files_list" }; }, later("It works.")],
    });
    await say(gateway, "local", path, "@pom check the launch.");
    await settled(gateway, "local", path, (items) => expect(texts(items).at(-1)).toBe("Pom: Fine."));
    await vi.waitFor(async () => expect(await agentRuns(gateway, "local", path)).toMatchObject([{ status: "done" }]));
    const [run] = await agentRuns(gateway, "local", path);
    const get = async () => (await (await gateway.request("local",
      `/api/agent-conversations/${run!.conversationId}?view=timeline`)).json() as AgentConversationDetail).timeline!.bars;

    const { DurableWeb } = await import("../durable/web.js");
    const missing = vi.spyOn(DurableWeb.prototype, "roomDetail").mockResolvedValue(undefined);
    const without = await get();
    expect(without[run!.id]).toEqual([{ kind: "unknown", startedAt: expect.any(Number), endedAt: expect.any(Number) }]);
    expect(without.first).toEqual([{ kind: "unknown", startedAt: expect.any(Number), endedAt: expect.any(Number) }]);
    missing.mockRestore();
    expect((await get())[run!.id]).toEqual([expect.objectContaining({ kind: "work", label: "Room files list" })]);
  } finally {
    vi.restoreAllMocks();
    await gateway.close();
  }
}, 40_000);

it("adds a CLI agent that is accepted after the wait began to that wait", async () => {
  const release = latch();
  const authorize = latch();
  const gateway = await startGateway({
    multiUser: true, enableDurableMode: true,
    fixtureExtensions: [runtimeFixture(async () => { await release.promise; return { text: "Checked." }; }, { singleUserOnly: true })],
    additionalAgents: [...["pom", "jony"].map((id) => ({ id, model: { provider: "faux", model: "fixture" } })),
      { id: "lode", name: "Lode", extraYaml: "sdk: echo", model: { provider: "faux", model: "fixture" } }],
  });
  try {
    await fs.writeFile(path.join(gateway.home, "cli-runtimes.json"), JSON.stringify({ level: "superadmin", acceptances: [] }));
    const { path: room_ } = await room(gateway, "alice");
    await gateway.setDurableMode("alice", true);
    // Held from the turn of Jony on, so that only the check of his mention waits.
    const cli = await import("../agent-management/cli-runtimes.js");
    const check = cli.assertCliRuntimeRun;
    play(gateway, { pom: ["@jony check."], jony: [async () => {
      vi.spyOn(cli, "assertCliRuntimeRun").mockImplementation((...args) => authorize.promise.then(() => check(...args)));
      return "@lode check.";
    }] });
    await say(gateway, "alice", room_, "@pom go.");
    let jony: AgentRun | undefined;
    await vi.waitFor(async () => {
      jony = (await agentRuns(gateway, "alice", room_)).find((run) => run.agentId === "jony");
      expect(jony).toMatchObject({ status: "waiting" });
    }, { timeout: 15_000 });
    const get = async () => (await (await gateway.request("alice",
      `/api/agent-conversations/${jony!.conversationId}?view=timeline`)).json() as AgentConversationDetail).timeline!.bars[jony!.id]!;
    const before = (await get()).at(-1)!;
    expect(before).toEqual({ kind: "wait", startedAt: expect.any(Number) });
    const { startedAt } = before;
    authorize.resolve();
    await vi.waitFor(async () => expect((await get()).at(-1)).toEqual({
      kind: "wait", startedAt, runs: [{ runId: expect.any(String), name: "Lode" }],
    }), { timeout: 15_000 });
  } finally {
    vi.restoreAllMocks();
    authorize.resolve();
    release.resolve();
    await gateway.close();
  }
}, 60_000);

it("answers 404 for a run of another room conversation and to a non-member, and lets the run go on", async () => {
  const gateway = await startGateway({ multiUser: true, enableDurableMode: true });
  const release = latch();
  try {
    await gateway.setDurableMode("carol", true);
    const held = async (signal?: AbortSignal) => {
      await Promise.race([release.promise, new Promise((resolve) => signal?.addEventListener("abort", resolve))]);
      return "Late.";
    };
    // The fake model tells the agents apart only in a room that has all three.
    const first = await room(gateway, "alice");
    const second = await room(gateway, "alice");
    play(gateway, { pom: ["@jony check the picker.", "@lode check the jobs."], jony: [held], lode: [held] });
    await say(gateway, "alice", first.path, "@pom check the launch.");
    await vi.waitFor(async () => expect(await agentRuns(gateway, "alice", first.path)).toMatchObject([{ status: "working" }]), { timeout: 15_000 });
    await say(gateway, "alice", second.path, "@pom check the jobs.");
    await vi.waitFor(async () => expect(await agentRuns(gateway, "alice", second.path)).toMatchObject([{ status: "working" }]), { timeout: 15_000 });
    const [mine] = await agentRuns(gateway, "alice", first.path);
    const [other] = await agentRuns(gateway, "alice", second.path);
    const answers = async (user: User, conversationId: string, runId: string) => Promise.all(([["", "GET"], ["/stop", "POST"]] as const)
      .map(async ([suffix, method]) => {
        const response = await gateway.request(user, `/api/agent-conversations/${conversationId}/runs/${runId}${suffix}`, { method });
        return [response.status, await response.json()];
      }));
    const notFound = [[404, { error: "Not found" }], [404, { error: "Not found" }]];
    expect(await answers("alice", mine!.conversationId, other!.id)).toEqual(notFound);
    expect(await answers("carol", other!.conversationId, other!.id)).toEqual(notFound);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await agentRuns(gateway, "alice", second.path)).toMatchObject([{ status: "working" }]);
  } finally {
    release.resolve();
    await gateway.close();
  }
}, 60_000);

it("shows a borrowed agent the same in the list, the outline, the first agent and the run detail of a thread", async () => {
  const { hub, desktop } = await linkedGateways();
  try {
    expect((await desktop.request("/api/me/durable-mode", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true }),
    })).status).toBe(200);
    const thread = await threadRoom(desktop, ["pilot", "iris@ridge"]);
    await desktop.script("@iris count the crates.", "Three, as said.");
    hub.script("There are three.");
    await thread.post("first", "@pilot check the crates.");
    await thread.answered("Three, as said.");
    await vi.waitFor(async () => expect((await (await desktop.request(thread.room + "/agent-runs")).json() as { items: AgentRun[] }).items
      .map((run) => run.status)).toEqual(["done"]), { timeout: 15_000 });
    const get = async <T>(at = "") => {
      const response = await desktop.request("/api/agent-conversations" + at);
      expect(response.status).toBe(200);
      return await response.json() as T;
    };

    const [listed] = (await get<AgentConversationsResponse>()).items;
    const [run] = listed!.runs;
    expect(run).toMatchObject({ agentId: "iris@ridge", name: "Iris", callerAgentId: "pilot",
      origin: { kind: "room", thread: expect.any(String), threadId: thread.thread } });
    expect((await get<{ items: AgentRun[] }>("/runs")).items).toEqual([run]);
    const outline = await get<AgentConversationDetail>(`/${listed!.id}`);
    const { replyPreview, ...row } = outline.runs[0]!;
    expect(replyPreview).toBe("There are three.");
    expect(row).toEqual(run);
    const first = await get<AgentRunDetail>(`/${listed!.id}/first`);
    expect(first.children).toEqual([{ ...run, turnId: expect.any(String) }]);
    const detail = await get<AgentRunDetail>(`/${listed!.id}/runs/${run!.id}`);
    expect(detail).toMatchObject({ ...run, reply: "There are three." });
    expect(detail.path!.map((step) => step.agentId)).toEqual(["pilot", "iris@ridge"]);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

it("wakes nobody for an @name inside a drawn block", async () => {
  const gateway = await startGateway();
  try {
    const { path } = await room(gateway);
    const reply = 'The plan.\n\n```openui-lang\nroot = Text("@jony waters the beds")\n```';
    const read = play(gateway, { pom: [reply], jony: ["It works."] });
    await say(gateway, "local", path, "@pom plan the beds.");
    await settled(gateway, "local", path, (items) => expect(texts(items)).toEqual(["Local user: @pom plan the beds.", "Pom: " + reply]));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(read.jony).toHaveLength(0);
  } finally {
    await gateway.close();
  }
}, 40_000);
