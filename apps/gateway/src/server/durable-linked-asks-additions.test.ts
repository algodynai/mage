import { randomUUID } from "node:crypto";
import type { AgentConversationDetail, AgentConversationsResponse, AgentRun, AgentRunDetail, FeedWindow, WsDeviceApprovalRequest } from "@mage/shared";
import { afterEach, expect, it, vi } from "vitest";
import { json, latch, linkedGateways } from "../test-utils/linked-rooms.js";

// ALG-1183, seams from the Testing Decisions of the issue: two linked gateways, scripted model answers,
// a page socket that gets and answers the cards, the run routes and the feed.

/**
 * Two gateways joined by a link. The desktop opened it: it has pilot (Iris), scout (Lode) and Iris (Connie).
 * The other gateway has iris (Pom) and pilot (Grug) for alice.
 */
type Linked = Awaited<ReturnType<typeof linkedGateways>>;
type Card = WsDeviceApprovalRequest & { ask: NonNullable<WsDeviceApprovalRequest["ask"]> };
let linked: Linked | undefined;

afterEach(async () => {
  await linked?.desktop.close();
  linked?.transport?.close();
  await linked?.hub.close();
  linked = undefined;
  vi.unstubAllEnvs();
});

const LODE = "scout@orchard-desktop";
const POM = "iris@ridge";
const until = (check: () => Promise<unknown> | unknown) => vi.waitFor(check, { timeout: 20_000, interval: 100 });
const askTool = (agent: string, message: string, more: Record<string, unknown> = {}) =>
  ({ tool: "ask_agent", args: { action: "start", agent, message, ...more } });

async function start(options: Parameters<typeof linkedGateways>[0] = {}) {
  linked = await linkedGateways({ switchable: true, lends: false, ...options });
  const { desktop } = linked;
  expect((await desktop.request("/api/me/durable-mode", json("PUT", { enabled: true }))).status).toBe(200);
  await until(async () => expect((await hubAskable(linked!)).agents.map((agent) => agent.id)).toContain(LODE));
  await until(async () => expect(JSON.stringify(await (await desktop.request("/api/agents/pilot/askable-agents")).json())).toContain(POM));
  return { ...linked, transport: linked.transport! };
}

const hubAskable = async ({ hub }: Linked) =>
  await (await hub.request("alice", "/api/agents/iris/askable-agents")).json() as { agents: { id: string }[]; instructions: string };
const hubRuns = async ({ hub }: Linked, agent = "iris") =>
  (await (await hub.request("alice", `/api/agents/${agent}/agent-runs`)).json() as { items: AgentRun[] }).items;
const hubHistory = async ({ hub }: Linked, agent = "iris") =>
  JSON.stringify(await (await hub.request("alice", `/api/agents/${agent}/history?view=full`)).json());
const hubFeed = async ({ hub }: Linked) =>
  JSON.stringify((await (await hub.request("alice", "/api/agents/iris/feed")).json() as FeedWindow).items);
const localRuns = async ({ desktop }: Linked, agent = "pilot") =>
  (await (await desktop.request(`/api/agents/${agent}/agent-runs`)).json() as { items: AgentRun[] }).items;
const localFeed = async ({ desktop }: Linked, query = "") =>
  JSON.stringify((await (await desktop.request("/api/agents/pilot/feed" + query)).json() as FeedWindow).items);

/** A page that shows one chat. It keeps the cards that the gateway sends. */
async function page({ desktop }: Linked, agentId: string, threadId?: string) {
  const socket = await desktop.socket();
  const cards = new Map<string, Card>();
  const resolved = new Map<string, string>();
  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString()) as { type: string; approvalId: string; outcome?: string };
    if (message.type === "device_approval_request") cards.set(message.approvalId, message as unknown as Card);
    if (message.type === "device_approval_resolved") {
      cards.delete(message.approvalId);
      resolved.set(message.approvalId, message.outcome!);
    }
  });
  socket.send(JSON.stringify({ type: "subscribe", agentId, sessionId: "durable-main", sessionKey: "main",
    ...(threadId && { deviceChat: `session:thread:${threadId}` }) }));
  return {
    cards: () => [...cards.values()],
    resolved,
    async card(message?: string) {
      let card: Card | undefined;
      await until(() => {
        card = [...cards.values()].find((candidate) => message === undefined || candidate.ask.message === message);
        expect(card, "a card").toBeDefined();
      });
      return card!;
    },
    answer: (card: Card, approve: boolean) => socket.send(JSON.stringify({ type: "device_approval_answer", approvalId: card.approvalId, approve })),
    send: (message: string) => socket.send(JSON.stringify({ type: "send", agentId, sessionId: "durable-main", message, clientSendId: randomUUID() })),
    close: () => socket.terminate(),
  };
}

/** The page of a linked chat loses its socket with the link, so new pages read the card until one shows this state. */
async function pageWithCard(gateways: Linked, card: Card, connected: boolean) {
  let after: Awaited<ReturnType<typeof page>> | undefined;
  await until(async () => {
    after?.close();
    const next = after = await page(gateways, POM);
    await vi.waitFor(() => expect(next.cards().map((entry) => [entry.approvalId, entry.ask.connected]))
      .toEqual([[card.approvalId, connected]]));
  });
  return after!;
}

const say = async ({ desktop }: Linked, message: string, sessionId?: string, agent = "pilot") => {
  const response = await desktop.request(`/api/agents/${agent}/messages`,
    json("POST", { message, clientSendId: randomUUID(), ...(sessionId && { sessionId }) }));
  expect(response.status).toBeLessThan(300);
};

const settings = async ({ desktop }: Linked, agentId: string, body?: Record<string, unknown>, chat = "session:durable-main") => {
  const query = `agentId=${agentId}&chat=${encodeURIComponent(chat)}${agentId.includes("@") ? "" : "&gateway=ridge"}`;
  return await desktop.request(`/api/relay/device-settings?${query}`, body && json("PUT", body));
};


const detail = async (response: Response) => {
  expect(response.status).toBe(200);
  return await response.json() as AgentRunDetail;
};
const there = async ({ hub }: Linked, runId: string, agent = "iris") =>
  detail(await hub.request("alice", `/api/agents/${agent}/agent-runs/${runId}`));
const here = async ({ desktop }: Linked, runId: string) => detail(await desktop.request(`/api/agents/scout/agent-runs/${runId}`));
/** The mark of the first agent in the newest conversation that a gateway lists. */
const firstMark = async (request: (path: string) => Promise<Response>) => {
  const list = await (await request("/api/agent-conversations")).json() as AgentConversationsResponse;
  const { id } = [...list.running, ...list.items][0]!;
  return (await (await request(`/api/agent-conversations/${id}`)).json() as AgentConversationDetail).first.needsOk;
};
const firstMarks = async ({ hub, desktop }: Linked) =>
  [await firstMark((path) => hub.request("alice", path)), await firstMark((path) => desktop.request(path))];
const steer = (runId: string, message: string) => ({ tool: "ask_agent", args: { action: "steer", runId, message } });
const ADD = "Also count the figs.";

/**
 * Pom asked Lode from the chat of this computer, the user allowed it, and Lode holds its first step.
 * `release` lets Lode do one more step and answer.
 */
async function busyLode(options: Parameters<typeof linkedGateways>[0] = {}) {
  const gateways = await start(options);
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  const release = await desktop.hold({ tool: "ask_agent", args: { action: "list" } });
  hub.script(askTool(LODE, "Count the loaves.", { mode: "async" }), "I asked Lode.");
  pom.send("Ask Lode.");
  pom.answer(await pom.card("Count the loaves."), true);
  await until(async () => expect(await hubFeed(gateways)).toContain("I asked Lode."));
  await until(async () => expect(await localRuns(gateways, "scout")).toHaveLength(1));
  const runId = (await localRuns(gateways, "scout"))[0]!.id;
  await until(async () => expect(await desktop.callCount()).toBe(1));
  await desktop.script("Loaves and figs counted.");
  return { ...gateways, pom, runId, release };
}

/** Pom adds to the run of Lode, and then says `answer`. */
function addFromPom({ hub, pom, runId }: Awaited<ReturnType<typeof busyLode>>, message = ADD, answer = "I asked to add it.", ...after: string[]) {
  hub.script(steer(runId, message), answer, ...after);
  pom.send("Also the figs.");
}

it("asks before an addition, and gives it to the live run once after Allow", async () => {
  const gateways = await busyLode();
  const { desktop, pom, runId } = gateways;
  addFromPom(gateways, ADD, "I asked to add it.", "Pom has both.");
  const card = await pom.card(ADD);
  expect(card).toMatchObject({ tool: "ask_agent", agentId: POM, chat: "session:durable-main", ask: {
    asking: { id: "iris@ridge", name: "Iris" }, asked: { id: "scout", name: "scout" }, message: ADD,
    addsTo: "Count the loaves.", runId, connected: true,
  } });
  await until(async () => expect(await hubHistory(gateways)).toContain('\\"addition\\":\\"waiting_for_ok\\"'));
  await until(async () => expect(await hubFeed(gateways)).toContain("I asked to add it."));
  expect((await there(gateways, runId)).additions).toEqual([
    { id: card.toolCallId, text: ADD, sentAt: expect.any(Number), waitsForOk: true }]);
  expect((await here(gateways, runId)).additions).toBeUndefined();
  expect(await desktop.prompts()).not.toContain(ADD);
  await until(async () => expect(await firstMarks(gateways)).toEqual([true, true]));

  pom.answer(card, true);
  await until(async () => expect(await firstMarks(gateways)).toEqual([undefined, undefined]));
  await until(async () => expect((await there(gateways, runId)).additions).toEqual([
    { id: card.toolCallId, text: ADD, sentAt: expect.any(Number) }]));
  await gateways.release();
  await until(async () => expect(await hubFeed(gateways)).toContain("Pom has both."));
  expect((await desktop.prompts()).split("adding to the request that is in progress]").length - 1).toBeGreaterThan(0);
  expect((await localRuns(gateways, "scout")).map((run) => [run.id, run.status, run.hop])).toEqual([[runId, "done", 1]]);
  expect((await there(gateways, runId)).additions).toEqual([
    { id: card.toolCallId, text: ADD, sentAt: expect.any(Number), readAt: expect.any(Number) }]);
  expect((await here(gateways, runId)).additions).toEqual([
    { id: card.toolCallId, text: ADD, sentAt: expect.any(Number), readAt: expect.any(Number) }]);
  expect(pom.cards()).toEqual([]);
  pom.close();
}, 90_000);

/** The messages of the last model request of the asking gateway. */
const prompted = (gateways: Linked) => JSON.stringify(gateways.hub.requests.at(-1)?.messages);

it("needs no card with the switch on, and turning the switch on admits an addition that waits", async () => {
  const gateways = await busyLode();
  const { pom, runId } = gateways;
  addFromPom(gateways, ADD, "I asked to add it.");
  await pom.card(ADD);
  // The switch of the chat admits the addition that waits, with no answer on its card.
  expect((await settings(gateways, POM, { askAgents: true })).status).toBe(200);
  await until(async () => expect((await here(gateways, runId)).additions).toHaveLength(1));
  expect(pom.cards()).toEqual([]);

  addFromPom(gateways, "Also the dates.", "Added at once.", "Pom has all.");
  await until(async () => expect(await hubHistory(gateways)).toContain('\\"addition\\":\\"next_step\\"'));
  expect(pom.cards()).toEqual([]);
  await until(async () => expect(await hubFeed(gateways)).toContain("Added at once."));
  await gateways.release();
  await until(async () => expect(await hubFeed(gateways)).toContain("Pom has all."));
  pom.close();
}, 90_000);

it("needs no card with Full access alone", async () => {
  const gateways = await busyLode();
  const { pom } = gateways;
  const full = await settings(gateways, POM, { full: true });
  expect(await full.json()).not.toHaveProperty("askAgents", true);
  addFromPom(gateways, ADD, "Added at once.");
  await until(async () => expect(await hubHistory(gateways)).toContain('\\"addition\\":\\"next_step\\"'));
  expect(pom.cards()).toEqual([]);
  await gateways.release();
  pom.close();
}, 90_000);

/** The tool results of the asking gateway that failed, as its model got them in the last request. */
const failedCalls = ({ hub }: Linked) => JSON.stringify((hub.requests.at(-1)!.messages as { role: string; isError?: boolean }[])
  .filter((message) => message.role === "toolResult" && message.isError));

/** The run of Lode did not end. */
const working = async (gateways: Linked) => expect((await localRuns(gateways, "scout")).map((run) => run.status)).toEqual(["working"]);

it("fails an addition of more than 20,000 characters, and the run goes on", async () => {
  const gateways = await busyLode();
  const { pom, runId } = gateways;
  addFromPom(gateways, "f".repeat(20_001), "Too long then.");
  await until(() => expect(failedCalls(gateways)).toContain(
    "The message has 20,001 characters. The user can approve at most 20,000. Send a shorter message."));
  expect(pom.cards()).toEqual([]);
  expect((await there(gateways, runId)).additions).toBeUndefined();
  await working(gateways);
  await gateways.release();
  pom.close();
}, 90_000);

it("fails an addition while 20 wait for the OK, and the run goes on", async () => {
  const gateways = await busyLode();
  const { hub, pom, runId } = gateways;
  hub.script(...Array.from({ length: 21 }, (_, index) => steer(runId, `Addition ${index + 1}.`)), "Too many.");
  pom.send("Add a lot.");
  await until(() => expect(failedCalls(gateways)).toContain(
    "Too many requests wait for alice on orchard-desktop. scout did not get the addition."));
  await until(() => expect(pom.cards()).toHaveLength(20));
  expect((await there(gateways, runId)).additions).toHaveLength(20);
  await working(gateways);
  await gateways.release();
  pom.close();
}, 90_000);

it("names a refused addition and a late one in the report, without a wake of the asking agent", async () => {
  vi.stubEnv("MAGE_ASK_APPROVAL_MS", "6000");
  const gateways = await busyLode();
  const { hub, desktop, pom, runId } = gateways;
  addFromPom(gateways, ADD, "I asked to add it.");
  pom.answer(await pom.card(ADD), false);
  await until(async () => expect((await there(gateways, runId)).additions).toMatchObject([
    { text: ADD, error: "alice refused this addition. scout did not get it." }]));
  addFromPom(gateways, "Also the dates.", "I asked again.", "Pom reports the misses.");
  const late = await pom.card("Also the dates.");
  await until(() => expect(pom.resolved.get(late.approvalId)).toBe("timeout"));
  await until(async () => expect((await there(gateways, runId)).additions?.[1]?.error)
    .toBe("alice didn't answer within 1 hour. scout did not get the addition."));
  // Neither denial woke Pom.
  expect(await hubFeed(gateways)).not.toContain("Pom reports the misses.");
  await gateways.release();
  await until(async () => expect(await hubFeed(gateways)).toContain("Pom reports the misses."));
  expect(prompted(gateways)).toContain("Addition not delivered: “Also count the figs.”: alice refused this addition. scout did not get it.");
  expect(prompted(gateways)).toContain("Addition not delivered: “Also the dates.”: alice didn't answer within 1 hour.");
  expect(await desktop.prompts()).not.toContain(ADD);
  expect(hub.callCount()).toBeGreaterThan(0);
  pom.close();
}, 90_000);

it("removes the card when the run ends, and an Allow after the end starts nothing", async () => {
  const gateways = await busyLode();
  const { desktop, pom, runId } = gateways;
  addFromPom(gateways, ADD, "I asked to add it.", "Lode missed the figs.");
  const card = await pom.card(ADD);
  await until(async () => expect(await hubFeed(gateways)).toContain("I asked to add it."));
  await gateways.release();
  await until(async () => expect(await hubFeed(gateways)).toContain("Lode missed the figs."));
  expect(pom.cards()).toEqual([]);
  const calls = await desktop.callCount();
  pom.answer(card, true);
  expect(prompted(gateways)).toMatch(/Addition not delivered: “Also count the figs\.”: (scout had already finished|The run ended before scout got it)\./);
  expect((await localRuns(gateways, "scout")).map((run) => [run.id, run.status])).toEqual([[runId, "done"]]);
  expect(await desktop.callCount()).toBe(calls);
  expect(await desktop.prompts()).not.toContain(ADD);
  pom.close();
}, 90_000);

// The page of a linked chat loses its socket with the link, so a new page reads the cards after it.
it("keeps the card over a lost connection, ignores Allow meanwhile, and gives the addition once after it", async () => {
  const gateways = await busyLode();
  const { desktop, transport, pom, runId } = gateways;
  addFromPom(gateways, ADD, "I asked to add it.", "Pom has both.");
  const card = await pom.card(ADD);
  await until(async () => expect(await hubFeed(gateways)).toContain("I asked to add it."));
  transport.setOnline(false);
  (await pageWithCard(gateways, card, false)).close();
  // The server closes this page too, so the answer goes right after the subscription.
  const offline = await page(gateways, POM);
  offline.answer(card, true);
  await offline.card(ADD);
  expect((await here(gateways, runId)).additions).toBeUndefined();
  transport.setOnline(true);
  offline.close();
  const after = await pageWithCard(gateways, card, true);
  expect((await here(gateways, runId)).additions).toBeUndefined();
  after.answer(card, true);
  await until(async () => expect((await here(gateways, runId)).additions).toHaveLength(1));
  await gateways.release();
  await until(async () => expect(await hubFeed(gateways)).toContain("Pom has both."));
  const requests = JSON.parse(await desktop.prompts()) as unknown[];
  expect(JSON.stringify(requests.at(-1)).split(ADD).length - 1).toBe(1);
  after.close();
}, 90_000);

it("removes the card after the reconnect when the run was stopped there meanwhile", async () => {
  const gateways = await busyLode();
  const { hub, transport, pom, runId } = gateways;
  addFromPom(gateways, ADD, "I asked to add it.");
  const card = await pom.card(ADD);
  await until(async () => expect(await hubFeed(gateways)).toContain("I asked to add it."));
  transport.setOnline(false);
  (await pageWithCard(gateways, card, false)).close();
  pom.close();
  expect((await hub.request("alice", `/api/agents/iris/agent-runs/${runId}/stop`, { method: "POST" })).status).toBeLessThan(300);
  transport.setOnline(true);
  await until(async () => expect((await localRuns(gateways, "scout"))[0]!.status).toBe("stopped"));
  const after = await page(gateways, POM);
  // The page gets the waiting cards with its subscription, before the run list answers.
  await localRuns(gateways, "scout");
  expect(after.cards()).toEqual([]);
  expect((await here(gateways, runId)).additions).toBeUndefined();
  after.close();
}, 90_000);

it("shows one card again after a restart of the computer", async () => {
  const gateways = await busyLode();
  const { desktop, pom } = gateways;
  addFromPom(gateways, ADD, "I asked to add it.");
  await pom.card(ADD);
  await until(async () => expect(await hubFeed(gateways)).toContain("I asked to add it."));
  pom.close();
  await desktop.stop();
  await desktop.start();
  await desktop.hold("Held again.");
  const after = await page(gateways, POM);
  await after.card(ADD);
  expect(after.cards()).toHaveLength(1);
  after.close();
}, 90_000);

it("refuses an addition from a conversation with no chat, and the run goes on", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const jobs = (fullBackground: boolean) => desktop.request("/api/relay/agent-settings?agentId=pilot@ridge", json("PUT", { fullBackground }));
  expect((await jobs(true)).status).toBe(200);
  const release = await desktop.hold("Loaves counted.");
  const steered = latch<void>();
  let runId = "";
  hub.script(askTool(LODE, "Count the loaves.", { mode: "async" }), async () => { await steered.promise; return steer(runId, ADD); },
    "No figs then.", "Unused.");
  const sent = hub.send("alice", "Ask.", { clientSendId: randomUUID() });
  await until(async () => expect(await desktop.callCount()).toBe(1));
  runId = (await localRuns(gateways, "scout"))[0]!.id;
  expect((await jobs(false)).status).toBe(200);
  steered.resolve();
  await until(async () => expect(await hubHistory(gateways, "pilot")).toContain(
    "Nobody is there to approve an addition to a request on orchard-desktop. The user can allow it for pilot's scheduled jobs in “Access to this Mac”."));
  expect((await there(gateways, runId, "pilot")).additions).toBeUndefined();
  expect((await localRuns(gateways, "scout"))[0]!.status).toBe("working");
  expect((await sent).status).toBe(202);
  await release();
}, 90_000);

it.each([["Allow", true], ["Refuse", false]] as const)(
  "marks the asking run as needing the OK on both gateways until %s", async (_, approve) => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const iris = await page(gateways, "pilot");
  const steered = latch<void>();
  let runId = "";
  hub.script(askTool(LODE, "Count the loaves.", { mode: "async" }), async () => { await steered.promise; return steer(runId, ADD); },
    "Pom waits.", "Pom done.");
  await desktop.script(askTool(POM, "Ask Lode.", { mode: "async" }), "I asked Pom.");
  await say(gateways, "Ask Pom.");
  const first = await iris.card("Count the loaves.");
  await until(async () => expect(await localFeed(gateways)).toContain("I asked Pom."));
  const release = await desktop.hold("Loaves counted.");
  iris.answer(first, true);
  await until(async () => expect(await desktop.callCount()).toBe(3));
  runId = (await localRuns(gateways, "scout"))[0]!.id;
  // The run of Pom on each gateway, so that a run that is not in a list never reads as a cleared mark.
  const pomMarks = async () => [
    (await hubRuns(gateways)).find((run) => run.agentId === "iris"),
    (await localRuns(gateways)).find((run) => run.agentId === POM),
  ].map((run) => run ? run.needsOk ?? false : "no run");
  await until(async () => expect(await pomMarks()).toEqual([false, false]));
  await desktop.script("Pom reported.", "More.");
  steered.resolve();
  const card = await iris.card(ADD);
  await until(async () => expect(await pomMarks()).toEqual([true, true]));
  iris.answer(card, approve);
  await until(async () => expect(await pomMarks()).toEqual([false, false]));
  await working(gateways);
  await release();
  iris.close();
}, 90_000);
