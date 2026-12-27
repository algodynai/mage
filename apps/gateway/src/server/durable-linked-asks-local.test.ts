import { randomUUID } from "node:crypto";
import type { AgentConversationDetail, AgentConversationRunsResponse, AgentConversationsResponse, AgentRun, AgentRunDetail, ExtensionContext, FeedWindow, WsDeviceApprovalRequest } from "@mage/shared";
import { afterEach, expect, it, vi } from "vitest";
import { json, linkedGateways } from "../test-utils/linked-rooms.js";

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

const say = async ({ desktop }: Linked, message: string, sessionId?: string, agent = "pilot") => {
  const response = await desktop.request(`/api/agents/${agent}/messages`,
    json("POST", { message, clientSendId: randomUUID(), ...(sessionId && { sessionId }) }));
  expect(response.status).toBeLessThan(300);
};

const settings = async ({ desktop }: Linked, agentId: string, body?: Record<string, unknown>, chat = "session:durable-main") => {
  const query = `agentId=${agentId}&chat=${encodeURIComponent(chat)}${agentId.includes("@") ? "" : "&gateway=ridge"}`;
  return await desktop.request(`/api/relay/device-settings?${query}`, body && json("PUT", body));
};

it("asks in the chat of a laptop conversation, starts the agent once after Allow, and answers both chats", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const iris = await page(gateways, "pilot");
  expect((await hubAskable(gateways)).instructions).toContain("The user must approve each request to them. The answer can take up to 1 hour.");

  hub.script(askTool(LODE, "Count the loaves."), "Pom got: nine loaves.");
  await desktop.script(askTool(POM, "Ask Lode."), "Nine loaves.", "Iris reports nine.");
  await say(gateways, "Ask Pom.");
  const card = await iris.card();
  expect(card).toMatchObject({
    tool: "ask_agent", cwd: "", arguments: {}, gateway: "ridge", agentId: "pilot", chat: "session:durable-main", toolCallId: card.ask.runId,
    ask: { asking: { id: "iris@ridge", name: "Iris" }, asked: { id: "scout", name: "scout" }, message: "Count the loaves.", connected: true },
  });
  expect(card.ask.endsAt - card.ask.requestedAt).toBe(3_600_000);
  expect(card.ask.parentRunId).toBe((await localRuns(gateways)).find((run) => run.agentId === POM)!.id);
  // Nothing ran and nothing is stored or shown before the answer.
  expect(await localRuns(gateways, "scout")).toEqual([]);
  expect(await hubRuns(gateways, "iris")).toMatchObject([{ agentId: "iris", status: "waiting", needsOk: true }]);
  expect((await hubRuns(gateways))[0]!.waitingFor).toBeUndefined();
  await until(async () => expect(await localRuns(gateways)).toMatchObject([{ agentId: POM, needsOk: true }]));
  // The run of Pom shows no run below it before the answer.
  const [pom] = (await localRuns(gateways)).filter((run) => run.agentId === POM);
  const hubPom = await (await hub.request("alice", `/api/agents/iris/agent-runs/${pom!.id}`)).json() as AgentRunDetail;
  expect(hubPom).toMatchObject({ agentId: "iris", needsOk: true, children: [] });

  const other = await page(gateways, "pilot");
  expect((await other.card()).approvalId).toBe(card.approvalId);
  iris.answer(card, true);
  other.answer(card, true);
  await until(async () => expect(await localFeed(gateways)).toContain("Iris reports nine."));
  expect(JSON.stringify(hub.requests.at(-1)?.messages)).toContain("Nine loaves.");
  expect(await localRuns(gateways, "scout")).toHaveLength(1);
  expect((await localRuns(gateways))[0]).not.toHaveProperty("needsOk");
  expect((await hubRuns(gateways)).map((run) => run.agentId).sort()).toEqual(["iris", LODE]);
  expect(iris.resolved.get(card.approvalId)).toBe("approved");
  iris.close();
  other.close();
}, 90_000);

it("asks in the chat of a laptop thread", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const thread = await (await desktop.request("/api/agents/pilot/threads", json("POST", { title: "Loaves" }))).json() as { id: string };
  const main = await page(gateways, "pilot");
  const inThread = await page(gateways, "pilot", thread.id);
  hub.script(askTool(LODE, "Count in the thread."), "Pom is done.");
  await desktop.script(askTool(POM, "Ask Lode."), "Twelve.", "Thread answer.");
  await say(gateways, "Ask Pom.", `thread:${thread.id}`);
  const card = await inThread.card();
  expect(card.chat).toBe(`session:thread:${thread.id}`);
  expect(main.cards()).toEqual([]);
  inThread.answer(card, true);
  await until(async () => expect(await localFeed(gateways, `?thread=${thread.id}`)).toContain("Thread answer."));
  main.close();
  inThread.close();
}, 90_000);

it("asks in Pom's chat, also for a turn that a report woke and for another agent of that conversation", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  // Pom hands off, the report wakes him, and the woken turn asks again. Then Pom asks Grug, who asks Lode.
  hub.script(askTool(LODE, "First.", { mode: "async" }), "I asked Lode.",
    askTool(LODE, "After the report."), askTool("pilot", "Ask Lode for me."), askTool(LODE, "From Grug."), "Grug got it.", "All three done.");
  await desktop.script("One.", "Two.", "Three.");
  pom.send("Ask Lode.");
  pom.answer(await pom.card("First."), true);
  const woken = await pom.card("After the report.");
  expect(woken).toMatchObject({ agentId: POM, chat: "session:durable-main" });
  pom.answer(woken, true);
  const grug = await pom.card("From Grug.");
  expect(grug.ask.asking).toEqual({ id: "pilot@ridge", name: "pilot" });
  expect(grug.agentId).toBe(POM);
  pom.answer(grug, true);
  await until(async () => expect(await hubFeed(gateways)).toContain("All three done."));
  pom.close();
}, 90_000);

it("gives different errors for a refusal and for no answer, and stores and counts no run", async () => {
  vi.stubEnv("MAGE_ASK_APPROVAL_MS", "4000");
  const gateways = await start();
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "Refuse me."), "Going on.", askTool(LODE, "Ignore me."), "Going on again.",
    askTool(LODE, "Third."), askTool(LODE, "Fourth."), askTool(LODE, "Fifth."), "Enough.");
  await desktop.script("Unused.");
  pom.send("One.");
  pom.answer(await pom.card("Refuse me."), false);
  await until(async () => expect(await hubFeed(gateways)).toContain("Going on."));
  pom.send("Two.");
  const ignored = await pom.card("Ignore me.");
  await until(async () => expect(await hubFeed(gateways)).toContain("Going on again."));
  expect(pom.resolved.get(ignored.approvalId)).toBe("timeout");
  const text = await hubHistory(gateways);
  expect(text).toContain("alice refused this request. scout did not get it. Go on without scout.");
  expect(text).toContain("alice didn't answer within 1 hour. scout did not get the request. Go on without scout.");
  expect(await hubRuns(gateways)).toEqual([]);
  expect(await localRuns(gateways, "scout")).toEqual([]);
  // Three more requests of the same pair still get a card: the ended ones used no hop.
  pom.send("Three.");
  for (const message of ["Third.", "Fourth.", "Fifth."]) pom.answer(await pom.card(message), false);
  await until(async () => expect(await hubFeed(gateways)).toContain("Enough."));
  expect(await hubHistory(gateways)).not.toContain("hops in this conversation");
  pom.close();
}, 90_000);

it("refuses a request with no chat, unless the scheduled jobs switch of the asking agent is on", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  // A conversation that started in the web page of the other gateway has no chat on this computer.
  hub.script(askTool(LODE, "From the Mac."), "No luck.");
  await desktop.script("Lode ran.");
  expect((await hub.send("alice", "Ask.", { clientSendId: randomUUID() })).status).toBe(202);
  hub.script(askTool(LODE, "x"), "Grug stops.");
  await hub.waitForIdle("alice");
  await until(async () => expect(await hubHistory(gateways, "pilot")).toContain(
    "Nobody is there to approve a request to an agent on orchard-desktop. The user can allow it for pilot's scheduled jobs in “Access to this Mac”."));
  expect(await localRuns(gateways, "scout")).toEqual([]);

  expect((await desktop.request("/api/relay/agent-settings?agentId=pilot@ridge", json("PUT", { fullBackground: true }))).status).toBe(200);
  hub.script(askTool(LODE, "Allowed job."), "Got it.");
  expect((await hub.send("alice", "Again.", { clientSendId: randomUUID() })).status).toBe(202);
  await until(async () => expect(await localRuns(gateways, "scout")).toMatchObject([{ task: "Allowed job." }]));
}, 90_000);

it("refuses a request that the user cannot read on the card", async () => {
  const gateways = await start();
  const { hub } = gateways;
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "x".repeat(20_001)), "Too long.");
  pom.send("Send it.");
  await until(async () => expect(await hubHistory(gateways)).toContain(
    "The message has 20,001 characters. The user can approve at most 20,000. Send a shorter message."));
  expect(pom.cards()).toEqual([]);
  pom.close();
}, 90_000);

it.each(["the laptop", "the other gateway"])("removes the card when the turn stops on %s", async (side) => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const local = side === "the laptop";
  const chat = await page(gateways, local ? "pilot" : POM);
  hub.script(askTool(LODE, "Stop me."), "Unused.");
  await desktop.script(...(local ? [askTool(POM, "Ask Lode.")] : ["Unused."]));
  if (local) await say(gateways, "Ask Pom.");
  else chat.send("Ask Lode.");
  const card = await chat.card();
  if (local) await say(gateways, "/stop");
  else await say(gateways, "/stop", undefined, POM);
  await until(() => expect(chat.resolved.get(card.approvalId)).toBe("cancelled"));
  expect(await localRuns(gateways, "scout")).toEqual([]);
  await until(async () => expect((await hubRuns(gateways)).map((run) => run.agentId)).not.toContain(LODE));
  chat.close();
}, 90_000);

it("keeps the card over a lost connection, ignores Allow meanwhile, and lists no agent as offline", async () => {
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  const chat = await page(gateways, "pilot");
  hub.script(askTool(LODE, "Wait for the link."), "Pom got it.");
  await desktop.script(askTool(POM, "Ask Lode."), "Lode answers.", "Iris is done.");
  await say(gateways, "Ask Pom.");
  const card = await chat.card();
  transport.setOnline(false);
  await until(() => expect(chat.cards()[0]?.ask.connected).toBe(false));
  chat.answer(card, true);
  const reloaded = await page(gateways, "pilot");
  expect((await reloaded.card()).ask).toMatchObject({ connected: false, requestedAt: card.ask.requestedAt, endsAt: card.ask.endsAt });
  expect(await localRuns(gateways, "scout")).toEqual([]);
  transport.setOnline(true);
  await until(() => expect(chat.cards()[0]?.ask.connected).toBe(true));
  chat.answer(card, true);
  await until(async () => expect(await localFeed(gateways)).toContain("Iris is done."));
  chat.close();
  reloaded.close();
}, 90_000);

it("says that the computer is offline at once", async () => {
  const gateways = await start();
  const { hub, transport } = gateways;
  transport.setOnline(false);
  await until(async () => expect((await hubAskable(gateways)).agents.map((agent) => agent.id)).not.toContain(LODE));
  hub.script(askTool(LODE, "Hello."), "Offline then.");
  expect((await hub.send("alice", "Ask.", { clientSendId: randomUUID() })).status).toBe(202);
  await until(async () => expect(await hubHistory(gateways, "pilot")).toContain("orchard-desktop is offline"));
}, 90_000);

it("reports that the laptop restarted when the card is gone", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "Lost.", { mode: "async" }), "I asked Lode.", "Lode never got it.");
  pom.send("Ask.");
  await pom.card();
  await until(async () => expect(await hubFeed(gateways)).toContain("I asked Lode."));
  pom.close();
  await desktop.stop();
  await desktop.start();
  await until(async () => expect(await hubFeed(gateways)).toContain("Lode never got it."));
  expect(JSON.stringify(hub.requests.at(-1)?.messages))
    .toContain("orchard-desktop restarted before alice answered. scout did not get the request.");
  expect(await hubRuns(gateways)).toEqual([]);
}, 90_000);

it("keeps the card when the other gateway restarts, and reports the answer", async () => {
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "Outlive me.", { mode: "async" }), "I asked Lode.");
  await desktop.script("Lode outlived it.");
  pom.send("Ask.");
  const card = await pom.card();
  await until(async () => expect(await hubFeed(gateways)).toContain("I asked Lode."));
  pom.close();
  transport.setOnline(false);
  await hub.restart();
  transport.setTarget(new URL((await hub.request("alice", "/health")).url));
  transport.setOnline(true);
  hub.script("Lode answered late.");
  const again = await page(gateways, POM);
  await until(() => expect(again.cards()[0]).toMatchObject({ approvalId: card.approvalId, ask: { connected: true } }));
  again.answer(again.cards()[0]!, true);
  await until(async () => expect(await hubFeed(gateways)).toContain("Lode answered late."));
  again.close();
}, 90_000);

it("asks again for a resume, and lets the switch of one chat decide only that chat", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  const iris = await page(gateways, "pilot");
  hub.script(askTool(LODE, "Waiting request."), "Done one.", askTool(LODE, "Free request."), "Done two.");
  await desktop.script("A.", "B.", "C.");
  pom.send("Ask.");
  const card = await pom.card();
  // Another chat and another agent keep their own switch.
  expect(await (await settings(gateways, "pilot", { askAgents: true })).json()).toEqual(
    { agentId: "pilot", chat: "session:durable-main", askAgents: true });
  expect((await settings(gateways, "pilot", { full: true })).status).toBe(400);
  expect(pom.cards()).toHaveLength(1);
  expect(await (await settings(gateways, POM, { askAgents: true })).json()).toMatchObject({ askAgents: true, mode: "ask" });
  await until(() => expect(pom.resolved.get(card.approvalId)).toBe("approved"));
  await until(async () => expect(await hubFeed(gateways)).toContain("Done one."));
  pom.send("Once more.");
  await until(async () => expect(await hubFeed(gateways)).toContain("Done two."));
  expect(await localRuns(gateways, "scout")).toHaveLength(2);

  await settings(gateways, POM, { askAgents: false });
  const [first] = (await hubRuns(gateways)).filter((run) => run.task === "Waiting request.");
  hub.script({ tool: "ask_agent", args: { action: "resume", runId: first!.id, message: "Again." } }, "Resumed.");
  pom.send("Resume.");
  const resume = await pom.card("Again.");
  // Full access lets the waiting request through.
  expect((await settings(gateways, POM, { full: true })).status).toBe(200);
  await until(() => expect(pom.resolved.get(resume.approvalId)).toBe("approved"));
  await until(async () => expect(await hubFeed(gateways)).toContain("Resumed."));
  expect(iris.cards()).toEqual([]);
  pom.close();
  iris.close();
}, 90_000);

it("lets Lode ask a local agent and Pom without a card, and asks again when Pom then asks Connie", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const iris = await page(gateways, "pilot");
  // Iris -> Pom -> Lode. Lode asks Connie (local) and Pom. Pom, for that request, asks Connie on the laptop.
  hub.script(askTool(LODE, "Work."), askTool("Iris@orchard-desktop", "Pom needs Connie."), "Pom answers Lode.", "Pom is done.");
  await desktop.script(askTool(POM, "Ask Lode."),
    askTool("Iris", "Lode needs Connie."), "Connie here.", askTool(POM, "Lode needs Pom."), "Connie again.", "Lode done.", "Iris done.");
  await say(gateways, "Ask Pom.");
  const card = await iris.card("Work.");
  iris.answer(card, true);
  const connie = await iris.card("Pom needs Connie.");
  expect(connie.ask.asked.id).toBe("Iris");
  expect(iris.cards()).toHaveLength(1);
  iris.answer(connie, true);
  await until(async () => expect(await localFeed(gateways)).toContain("Iris done."));
  iris.close();
}, 90_000);

it("keeps the card of a laptop conversation when the other gateway restarts, and answers after Allow", async () => {
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  const iris = await page(gateways, "pilot");
  hub.script(askTool(LODE, "Survive."), "Pom is done.");
  await desktop.script(askTool(POM, "Ask Lode."), "Lode survived.", "Iris is done.", "Iris woke.");
  await say(gateways, "Ask Pom.");
  const card = await iris.card("Survive.");
  transport.setOnline(false);
  await hub.restart();
  transport.setTarget(new URL((await hub.request("alice", "/health")).url));
  hub.script("Pom is done.", "Pom is done.");
  transport.setOnline(true);
  await until(() => expect(iris.cards()[0]).toMatchObject({ approvalId: card.approvalId, ask: { connected: true } }));
  iris.answer(iris.cards()[0]!, true);
  await until(async () => expect(await localRuns(gateways, "scout")).toHaveLength(1));
  await until(async () => expect((await hubRuns(gateways)).map((run) => run.status)).toEqual(["done", "done"]));
  await until(async () => expect((await localRuns(gateways))[0]).toMatchObject({ status: "done" }));
  iris.close();
}, 90_000);

it("ends a waiting request of a laptop conversation when the laptop restarts", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const iris = await page(gateways, "pilot");
  hub.script(askTool(LODE, "Lost here."), "Pom goes on.");
  await desktop.script(askTool(POM, "Ask Lode."), "Iris is done.");
  await say(gateways, "Ask Pom.");
  await iris.card("Lost here.");
  iris.close();
  await desktop.stop();
  await desktop.start();
  await desktop.script("Iris is done.", "Iris woke.");
  await until(async () => expect(JSON.stringify(hub.requests.map((request) => request.messages)))
    .toContain("orchard-desktop restarted before alice answered. scout did not get the request."));
  await until(async () => expect((await hubRuns(gateways)).map((run) => [run.agentId, run.status])).toEqual([["iris", "done"]]));
  const after = await page(gateways, "pilot");
  expect(await localRuns(gateways, "scout")).toEqual([]);
  expect(after.cards()).toEqual([]);
  after.close();
}, 90_000);

it("lets a live run go on and stop after the switch goes off, and asks for the next request", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  await settings(gateways, POM, { askAgents: true });
  hub.script(askTool(LODE, "Long work."), "Unused.");
  await desktop.pauseAfter();
  pom.send("Ask.");
  await until(async () => expect(await localRuns(gateways, "scout")).toMatchObject([{ status: "working" }]));
  await settings(gateways, POM, { askAgents: false });
  expect(await localRuns(gateways, "scout")).toMatchObject([{ status: "working" }]);
  await say(gateways, "/stop", undefined, POM);
  await until(async () => expect(await localRuns(gateways, "scout")).toMatchObject([{ status: "stopped" }]));
  hub.script(askTool(LODE, "Next."), "Unused.");
  pom.send("Again.");
  await pom.card("Next.");
  expect(await localRuns(gateways, "scout")).toHaveLength(1);
  pom.close();
}, 90_000);

it("keeps a thread asking when Main has the switch on", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const thread = await (await desktop.request("/api/agents/pilot/threads", json("POST", { title: "Loaves" }))).json() as { id: string };
  expect((await settings(gateways, "pilot", { askAgents: true })).status).toBe(200);
  expect(await (await settings(gateways, "pilot", undefined, `session:thread:${thread.id}`)).json()).toMatchObject({ askAgents: false });
  const inThread = await page(gateways, "pilot", thread.id);
  hub.script(askTool(LODE, "Thread request."), "Unused.");
  await desktop.script(askTool(POM, "Ask Lode."), "Unused.");
  await say(gateways, "Ask Pom.", `thread:${thread.id}`);
  await inThread.card("Thread request.");
  expect(await localRuns(gateways, "scout")).toEqual([]);
  inThread.close();
}, 90_000);

it("holds the hop limit of the other gateway for a pair that asks in both directions", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  await settings(gateways, POM, { askAgents: true });
  // Pom -> Lode -> Pom -> Lode are the 3 hops. Lode then asks Pom a fourth time.
  hub.script(askTool(LODE, "Hop 1."), askTool(LODE, "Hop 3."), "Pom answers Lode.", "Chain done.");
  await desktop.script(askTool(POM, "Hop 2."), askTool(POM, "Hop 4."), "No hop left.", "Lode done.");
  pom.send("Start.");
  await until(async () => expect(await hubFeed(gateways)).toContain("Chain done."));
  expect((await hubRuns(gateways)).map((run) => run.task).sort()).toEqual(["Hop 1.", "Hop 2.", "Hop 3."]);
  const lodeRuns = await Promise.all((await localRuns(gateways, "scout")).map(async (run) =>
    JSON.stringify(await (await desktop.request(`/api/agents/scout/agent-runs/${run.id}`)).json())));
  expect(lodeRuns.join()).toContain("used all 3 hops");
  pom.close();
}, 90_000);

const hopLimits = (hub: number, desktop: number) =>
  ({ hubConfig: { agentConversations: { hopLimit: hub } }, desktopConfig: { agentConversations: { hopLimit: desktop } } });
const prompts = (gateway: { requests: { messages: unknown }[] }) => JSON.stringify(gateway.requests.map((request) => request.messages));

it("uses the limit of the laptop when the other gateway asks back in a laptop conversation", async () => {
  const gateways = await start(hopLimits(5, 1));
  const { hub, desktop } = gateways;
  await settings(gateways, "pilot", { askAgents: true });
  hub.script(askTool("pilot@orchard-desktop", "Back."), "Pom is done.");
  await desktop.script(askTool(POM, "Ask me back."), "Iris is done.");
  await say(gateways, "Ask Pom.");
  await until(async () => expect(await localFeed(gateways)).toContain("Iris is done."));
  expect(prompts(hub)).toContain("used all 1 hops");
}, 90_000);

it("uses the limit of the other gateway when a laptop agent asks back in its conversation", async () => {
  const gateways = await start(hopLimits(1, 5));
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  await settings(gateways, POM, { askAgents: true });
  hub.script(askTool(LODE, "Hop 1."), "Pom is done.");
  await desktop.script(askTool(POM, "Back."), "Lode is done.");
  pom.send("Start.");
  await until(async () => expect(await hubFeed(gateways)).toContain("Pom is done."));
  expect(await desktop.prompts()).toContain("used all 1 hops");
  pom.close();
}, 90_000);

it("starts a request that waited for the user with the limit that applies at that time", async () => {
  const gateways = await start(hopLimits(2, 9));
  const { hub, desktop, transport } = gateways;
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "Count."), "Pom is done.");
  await desktop.script("Lode is done.");
  pom.send("Start.");
  const card = await pom.card("Count.");
  expect((await hub.request("alice", "/api/admin/subagents/hop-limit", json("PUT", { hopLimit: 6 }))).status).toBe(200);
  // The hub sends the new limit at its next tick.
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  // The run starts before the laptop can read the limit again.
  transport.swallow(true);
  pom.answer(card, true);
  await until(async () => expect(await desktop.prompts()).toContain("the same agent 6 times"));
  transport.swallow(false);
  pom.close();
}, 90_000);

it("shows no hop line for a request that the user refused", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const iris = await page(gateways, "pilot");
  hub.script(askTool(LODE, "Refused.", { mode: "async" }), "I asked Lode.", "Pom is done.");
  await desktop.script(askTool(POM, "Ask Lode."), "Iris is done.");
  await say(gateways, "Ask Pom.");
  iris.answer(await iris.card("Refused."), false);
  await until(async () => expect(await localFeed(gateways)).toContain("Iris is done."));
  expect(prompts(hub)).toContain("I asked Lode.");
  expect(prompts(hub)).not.toContain("You and scout");
  iris.close();
}, 90_000);

const job = { agentId: "pilot", jobId: "loaves", jobName: "Loaf count", tickTime: 1_790_000_000_000, prompt: "Ask Pom.", schedule: { cron: "15 10 * * 1-5", tz: "UTC" } };
const nobody = (agent: string) =>
  `Nobody is there to approve a request to an agent on orchard-desktop. The user can allow it for ${agent}'s scheduled jobs in “Access to this Mac”.`;
const allowJobs = async ({ desktop }: Linked, agentId: string) =>
  expect((await desktop.request(`/api/relay/agent-settings?agentId=${agentId}`, json("PUT", { fullBackground: true }))).status).toBe(200);

it.each(["off", "on"])("runs a job of the other gateway that asks an agent on the laptop, with the scheduled jobs switch %s and no card", async (state) => {
  let ctx!: ExtensionContext;
  const gateways = await start({ startChannels(context) { ctx = context; } });
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  if (state === "on") await allowJobs(gateways, "iris@ridge");
  hub.script(askTool(LODE, "Count the loaves."), "Job done.");
  await desktop.script("Nine loaves.");
  const result = await ctx.runJobTick!({ ...job, agentId: "iris", owner: hub.accountId("alice"), signal: new AbortController().signal });
  expect(result).toMatchObject({ status: "done", result: { payloads: [{ text: "Job done." }] } });
  const asked = JSON.stringify(hub.requests.at(-1)?.messages);
  if (state === "on") expect(asked).toContain("Nine loaves.");
  else expect(asked).toContain(nobody("Iris").replaceAll('"', '\\"'));
  expect(await localRuns(gateways, "scout")).toHaveLength(state === "on" ? 1 : 0);
  expect(pom.cards()).toEqual([]);
  pom.close();
}, 90_000);

it.each(["off", "on"])("gives no card for a job on the laptop whose linked agent asks the laptop back, with the switch %s", async (state) => {
  vi.stubEnv("FIXTURE_JOBS", "1");
  const gateways = await start();
  const { hub, desktop } = gateways;
  const iris = await page(gateways, "pilot");
  const pom = await page(gateways, POM);
  if (state === "on") await allowJobs(gateways, "iris@ridge");
  hub.script(askTool(LODE, "Count the loaves."), "Pom is done.");
  await desktop.script(askTool(POM, "Ask Lode."), ...(state === "on" ? ["Nine loaves."] : []), "The job is done.");
  desktop.tick({ ...job, owner: "local" });
  await until(async () => expect(await localFeed(gateways)).toContain("The job is done."));
  const asked = JSON.stringify(hub.requests.at(-1)?.messages);
  if (state === "on") expect(asked).toContain("Nine loaves.");
  else expect(asked).toContain("Nobody is there to approve a request to an agent on orchard-desktop.");
  await until(async () => expect((await localRuns(gateways)).filter((run) => run.agentId === POM)).toMatchObject([{ status: "done" }]));
  expect((await localRuns(gateways, "scout")).filter((run) => run.agentId === "scout")).toHaveLength(state === "on" ? 1 : 0);
  expect([...iris.cards(), ...pom.cards()]).toEqual([]);
  iris.close();
  pom.close();
}, 90_000);

const conversationOn = async (request: () => Promise<Response>) => {
  let id: string | undefined;
  await until(async () => {
    const body = await (await request()).json() as AgentConversationsResponse;
    id = [...body.running, ...body.items][0]?.id;
    expect(id).toBeDefined();
  });
  return id!;
};
const stopOnDesktop = async ({ desktop }: Linked) => {
  const id = await conversationOn(() => desktop.request("/api/agent-conversations"));
  return desktop.request(`/api/agent-conversations/${id}/stop`, json("POST", {}));
};

it("ends a waiting request with Stop conversation, and only the home gateway has that stop", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const iris = await page(gateways, "pilot");
  hub.script(askTool(LODE, "Count the loaves."), "Must not be written.");
  await desktop.script(askTool(POM, "Ask Lode."), "Must not be written.");
  await say(gateways, "Ask Pom.");
  const card = await iris.card();
  const id = await conversationOn(() => hub.request("alice", "/api/agent-conversations"));
  expect((await hub.request("alice", `/api/agent-conversations/${id}/stop`, json("POST", {}))).status).toBe(409);
  expect(await (await hub.request("alice", `/api/agent-conversations/${id}`)).json()).toMatchObject({ origin: { gateway: expect.any(String) } });

  expect(await (await stopOnDesktop(gateways)).json()).toEqual({ status: "stopped" });
  await until(() => expect(iris.cards()).toEqual([]));
  expect(iris.resolved.get(card.approvalId)).toBeDefined();
  await until(async () => expect((await hubRuns(gateways)).map((run) => run.status)).toEqual(["stopped"]));
  expect(await localRuns(gateways, "scout")).toEqual([]);
  expect(await localFeed(gateways)).not.toContain("Must not be written.");
  iris.close();
}, 90_000);

it("stops a linked run at once with its gateway offline, and tells that gateway later", async () => {
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  const iris = await page(gateways, "pilot");
  hub.script(askTool(LODE, "Count the loaves."), "Must not be written.");
  await desktop.script(askTool(POM, "Ask Lode."), "Must not be written.");
  await say(gateways, "Ask Pom.");
  await iris.card();
  transport.setOnline(false);
  await until(() => expect(iris.cards()[0]?.ask.connected).toBe(false));
  expect(await (await stopOnDesktop(gateways)).json()).toEqual({ status: "stopped" });
  expect((await localRuns(gateways)).map((run) => run.status)).toEqual(["stopped"]);
  transport.setOnline(true);
  await until(async () => expect((await hubRuns(gateways)).map((run) => run.status)).toEqual(["stopped"]));
  iris.close();
}, 90_000);

const timelineOf = async ({ desktop }: Linked) => {
  const list = await (await desktop.request("/api/agent-conversations")).json() as AgentConversationsResponse;
  const { id } = [...list.running, ...list.items][0]!;
  return await (await desktop.request(`/api/agent-conversations/${id}?view=timeline`)).json() as AgentConversationDetail;
};

it("shows on the home gateway that a linked run waits for the OK, then for the start, then for the run", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const iris = await page(gateways, "pilot");
  let finish!: () => void;
  const counting = new Promise<void>((resolve) => { finish = resolve; });
  hub.script(askTool(LODE, "Count the loaves.", { mode: "async" }), "I asked Lode.", "Pom got: nine loaves.");
  await desktop.script(askTool(POM, "Ask Lode.", { mode: "async" }), "I asked Pom.",
    async () => { await counting; return "Nine loaves."; }, "Iris reports nine.");
  await say(gateways, "Ask Pom.");
  const card = await iris.card();
  const pomBars = async () => {
    const page = await timelineOf(gateways);
    return { row: page.runs.find((run) => run.agentId === POM)!, bars: page.timeline!.bars[page.runs.find((run) => run.agentId === POM)!.id]! };
  };
  await until(async () => {
    const { row, bars } = await pomBars();
    expect(row.needsOk).toBe(true);
    expect(bars.at(-1)).toEqual({ kind: "wait", startedAt: expect.any(Number) });
  });
  await new Promise((resolve) => setTimeout(resolve, 3_500));

  iris.answer(card, true);

  await until(async () => {
    const { bars } = await pomBars();
    const waits = bars.filter((bar) => bar.kind === "wait");
    expect(waits.map((bar) => [bar.beforeStart, bar.runs?.map((run) => run.name)])).toEqual([[true, ["scout"]], [undefined, ["scout"]]]);
  });
  finish();
  await until(async () => expect((await timelineOf(gateways)).endedAt).toBeDefined());
  expect((await pomBars()).bars.every((bar) => bar.endedAt !== undefined && bar.label === undefined)).toBe(true);
  iris.close();
}, 90_000);

it("ends the wait of a linked run for a refused request, without a lane for it", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const iris = await page(gateways, "pilot");
  hub.script(askTool(LODE, "Refuse me.", { mode: "async" }), "I asked Lode.", "Going on.");
  await desktop.script(askTool(POM, "Ask Lode.", { mode: "async" }), "I asked Pom.", "Iris reports.");
  await say(gateways, "Ask Pom.");

  iris.answer(await iris.card("Refuse me."), false);

  await until(async () => expect((await timelineOf(gateways)).endedAt).toBeDefined());
  const page_ = await timelineOf(gateways);
  expect(page_.runs.map((run) => run.agentId)).toEqual([POM]);
  const bars = page_.timeline!.bars[page_.runs[0]!.id]!;
  expect(bars.every((bar) => bar.endedAt !== undefined && !bar.runs)).toBe(true);
  iris.close();
}, 90_000);

/** The routes of the other gateway, read on the laptop through the relay. */
const relayed = ({ desktop }: Linked, path: string, init?: RequestInit) =>
  desktop.request(`/api/relay/gateways/ridge/api/agent-conversations${path}`, init);
const startedThere = async (gateways: Linked, query = "") =>
  await (await relayed(gateways, `?started=here${query}`)).json() as AgentConversationsResponse;

it("lists and opens a conversation of Pom through the relay, and names the conversation on each card", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  const events: { type: string }[] = [];
  const listener = await desktop.socket();
  listener.on("message", (raw) => events.push(JSON.parse(raw.toString()) as { type: string }));
  listener.send(JSON.stringify({ type: "subscribeStatus" }));
  hub.script(askTool(LODE, "Count for Pom."), askTool("pilot", "Ask Lode for me."), askTool(LODE, "Count for Grug."),
    "Grug got it.", "Both counted.");
  await desktop.script("Nine.", "Ten.");
  pom.send("Ask Lode, then Grug.");

  const own = await pom.card("Count for Pom.");
  pom.answer(own, true);
  const nested = await pom.card("Count for Grug.");
  const grugRun = (await hubRuns(gateways, "pilot"))[0]!;
  expect(nested.ask).toMatchObject({ conversationId: own.ask.conversationId, parentRunId: grugRun.id });
  const id = own.ask.conversationId!;

  const list = await startedThere(gateways);
  expect(list.live).toEqual([id]);
  expect(list.counts.conversations).toBe(1);
  expect(list.running[0]).toMatchObject({ id, origin: { agentId: POM, name: "Iris" } });
  expect(list.running[0]!.runs.map((run) => [run.agentId, run.gateway])).toEqual([["scout", undefined], ["pilot@ridge", "ridge"]]);
  expect(list.agents.map((agent) => [agent.agentId, agent.gateway]).sort()).toEqual(
    [[POM, "ridge"], ["pilot@ridge", "ridge"], ["scout", undefined]]);
  expect(list.agents.find((agent) => agent.agentId === POM)).not.toHaveProperty("working");
  // A linked, a local and a third agent, and the same query without the prefix.
  expect((await startedThere(gateways, `&agent=${POM}`)).running).toHaveLength(1);
  expect((await startedThere(gateways, "&agent=scout")).running).toHaveLength(1);
  expect((await startedThere(gateways, "&agent=iris%40elsewhere")).running).toEqual([]);
  const unprefixed = await desktop.request(`/api/agent-conversations?agent=${POM}`);
  // The laptop has only its own part: the run of Lode, without the run of Grug.
  const part = await unprefixed.json() as AgentConversationsResponse;
  expect([...part.running, ...part.items][0]!.runs.map((run) => run.agentId)).toEqual(["scout"]);
  const runList = await (await relayed(gateways, "/runs?started=here")).json() as AgentConversationRunsResponse;
  expect(runList.items.map((run) => run.agentId).sort()).toEqual(["pilot@ridge", "scout"]);
  expect(runList.live).toEqual([id]);

  const detail = await (await relayed(gateways, `/${id}`)).json() as AgentConversationDetail;
  expect(detail.first).toMatchObject({ agentId: POM, gateway: "ridge", callerAgentId: "user" });
  expect(detail.origin).toMatchObject({ agentId: POM, place: "Main" });
  expect(detail.origin).not.toHaveProperty("gateway");
  const first = await (await relayed(gateways, `/${id}/first`)).json() as AgentRunDetail;
  expect(first).toMatchObject({ agentId: POM, path: [{ agentId: POM }] });
  const grug = await (await relayed(gateways, `/${id}/runs/${grugRun.id}`)).json() as AgentRunDetail;
  expect(grug).toMatchObject({ agentId: "pilot@ridge", callerAgentId: POM });
  expect((await relayed(gateways, `/${id}`, { method: "DELETE" })).status).toBe(405);
  expect((await relayed(gateways, `/${id}/timeline`)).status).toBe(405);

  pom.answer(nested, true);
  await until(async () => expect(await hubFeed(gateways)).toContain("Both counted."));
  // The event of the run of Grug reaches the laptop with the names of the linked gateway.
  await until(() => expect(events).toContainEqual(expect.objectContaining(
    { type: "agent_run_changed", runId: grugRun.id, agentId: "pilot@ridge" })));
  listener.terminate();
  pom.close();
}, 90_000);

it("marks the first row while a request of Pom waits for the OK, and stops that conversation from the laptop", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "Count the crates."), askTool(LODE, "Count the loaves."), "Must not be written.");
  await desktop.script("Nine.");
  pom.send("Ask Lode.");
  pom.answer(await pom.card("Count the crates."), true);
  const card = await pom.card("Count the loaves.");
  const id = card.ask.conversationId!;
  await until(async () => expect((await (await relayed(gateways, `/${id}`)).json() as AgentConversationDetail).first)
    .toMatchObject({ needsOk: true }));

  const release = await desktop.hold("Too late.");
  pom.answer(card, true);
  await until(async () => expect((await localRuns(gateways, "scout")).map((run) => run.status)).toContain("working"));
  const hubRequests = hub.requests.length;

  expect(await (await relayed(gateways, `/${id}/stop`, { method: "POST" })).json()).toEqual({ status: "stopped" });
  const ended = async (runs: Promise<AgentRun[]>) => (await runs).map((run) => run.status).sort();
  await until(async () => expect(await ended(localRuns(gateways, "scout"))).toEqual(["done", "stopped"]));
  await until(async () => expect(await ended(hubRuns(gateways))).toEqual(["done", "stopped"]));
  await release();
  // No report wakes Pom.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(hub.requests).toHaveLength(hubRequests);
  expect(await hubFeed(gateways)).not.toContain("Must not be written.");
  pom.close();
}, 90_000);

it("leaves a conversation of the laptop out of `started=here`, and hides what the account cannot see", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  hub.script("Twelve.");
  await desktop.script(askTool(POM, "Count the figs."), "Iris heard twelve.");
  await say(gateways, "Ask Pom.");
  await until(async () => expect(await localFeed(gateways)).toContain("Iris heard twelve."));
  const read = async (path: string) => await (await hub.request("alice", `/api/agent-conversations${path}`)).json();

  const all = await read("") as AgentConversationsResponse;
  expect(all.items).toHaveLength(1);
  expect(all.agents.map((agent) => agent.agentId).sort()).toEqual(["iris", "pilot@orchard-desktop"]);
  for (const query of ["?started=here", "?started=here&before=9999999999999_a"]) {
    expect(await read(query)).toMatchObject({ running: [], items: [], agents: [], live: [], counts: { conversations: 0, agents: 0 } });
    expect(await read(`/runs${query}`)).toMatchObject({ items: [], agents: [], live: [] });
  }
  const id = all.items[0]!.id;
  expect((await relayed(gateways, `/${id}`)).status).toBe(200);
  expect((await hub.request("bob", `/api/agent-conversations/${id}`)).status).toBe(404);
  expect(await (await hub.request("bob", "/api/agent-conversations")).json()).toMatchObject({ running: [], items: [] });
  expect((await relayed(gateways, `/${randomUUID()}`)).status).toBe(404);
}, 90_000);

it("hides Grug from an account that lost access to him", async () => {
  linked = await linkedGateways({ user: "bob", lends: false });
  const { hub, desktop } = linked;
  expect((await desktop.request("/api/me/durable-mode", json("PUT", { enabled: true }))).status).toBe(200);
  await until(async () => expect(JSON.stringify(await (await desktop.request("/api/agents/pilot/askable-agents")).json())).toContain(POM));
  const pom = await page(linked, POM);
  hub.script(askTool("pilot", "Count the figs."), "Eight.", "Grug said eight.");
  pom.send("Ask Grug.");
  let id = "";
  await until(async () => {
    const [conversation] = (await startedThere(linked!)).items;
    expect(conversation?.runs.map((run) => run.agentId)).toEqual(["pilot@ridge"]);
    id = conversation!.id;
  });
  const runId = (await startedThere(linked)).items[0]!.runs[0]!.id;
  expect((await relayed(linked, `/${id}/runs/${runId}`)).status).toBe(200);

  expect((await hub.request("alice", "/api/admin/forks/pilot/visibility", json("PATCH", { public: false }))).status).toBe(200);
  expect(await startedThere(linked)).toMatchObject({ running: [], items: [], agents: [] });
  expect((await relayed(linked, `/${id}`)).status).toBe(404);
  expect((await relayed(linked, `/${id}/runs/${runId}`)).status).toBe(404);
  pom.close();
}, 90_000);

// ALG-1158: a card that nobody can use must not stay.
it("closes a waiting card when Agent Conversations goes off, and gives the asking agent the reason", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "Count the loaves."), "Pom goes on alone.");
  pom.send("Ask Lode.");
  const card = await pom.card();

  expect((await desktop.request("/api/admin/features/agentConversations", json("PUT", { enabled: false }))).status).toBe(200);
  await until(() => expect(pom.cards()).toEqual([]));
  expect(pom.resolved.has(card.approvalId)).toBe(true);
  await until(async () => expect(await hubHistory(gateways)).toContain(
    "Agent Conversations is off on the other gateway. Go on without this agent."));
  expect(await localRuns(gateways, "scout")).toEqual([]);
  pom.close();
}, 90_000);
