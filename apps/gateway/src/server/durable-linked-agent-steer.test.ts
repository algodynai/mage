import { randomUUID } from "node:crypto";
import type { AgentRun, AgentRunDetail, AgentRuntime, FeedWindow } from "@mage/shared";
import { afterEach, expect, it, vi } from "vitest";
import { runtimeFixture } from "../test-utils/durable-runtime.js";
import { json, latch, linkedGateways } from "../test-utils/linked-rooms.js";

// ALG-1181, seams from the Testing Decisions of the issue: two linked gateways, scripted model answers,
// the run routes and the feed.
type Linked = Awaited<ReturnType<typeof linkedGateways>>;
let linked: Linked | undefined;

afterEach(async () => {
  await linked?.desktop.close();
  linked?.transport?.close();
  await linked?.hub.close();
  linked = undefined;
});

async function start(options: Parameters<typeof linkedGateways>[0] = {}) {
  linked = await linkedGateways({ switchable: true, lends: false, ...options });
  const { desktop } = linked;
  expect((await desktop.request("/api/me/durable-mode", json("PUT", { enabled: true }))).status).toBe(200);
  await until(async () => expect(JSON.stringify(await (await desktop.request("/api/agents/pilot/askable-agents")).json()))
    .toContain("iris@ridge"));
  return { ...linked, transport: linked.transport! };
}

const until = (check: () => Promise<unknown>) => vi.waitFor(check, { timeout: 20_000, interval: 150 });

const send = async ({ desktop }: Linked, message: string) => {
  const response = await desktop.request("/api/agents/pilot/messages", json("POST", { message, clientSendId: randomUUID() }));
  expect(response.status).toBe(202);
};

const items = async ({ desktop }: Linked) =>
  (await (await desktop.request("/api/agents/pilot/feed")).json() as FeedWindow).items;
const feedText = async (gateways: Linked) => JSON.stringify(await items(gateways));
const reports = async (gateways: Linked) => (await items(gateways))
  .flatMap((item) => item.role === "event" && item.kind === "agent-reports" ? [item] : []);
const history = async ({ desktop }: Linked) =>
  JSON.stringify(await (await desktop.request("/api/agents/pilot/history?view=full")).json());
const runs = async ({ desktop }: Linked) =>
  (await (await desktop.request("/api/agents/pilot/agent-runs")).json() as { items: AgentRun[] }).items;
const here = async ({ desktop }: Linked, runId: string) =>
  await (await desktop.request(`/api/agents/pilot/agent-runs/${runId}`)).json() as AgentRunDetail;
const there = async ({ hub }: Linked, runId: string) =>
  await (await hub.request("alice", `/api/agents/iris/agent-runs/${runId}`)).json() as AgentRunDetail;

const ask = (args: Record<string, unknown>) => ({ tool: "ask_agent", args: { action: "start", agent: "iris@ridge", mode: "async", ...args } });
const steer = (runId: string, message: string) => ({ tool: "ask_agent", args: { action: "steer", runId, message } });
const readAt = expect.any(Number);
const addition = (text: string) => ({ id: expect.any(String), text, sentAt: expect.any(Number), readAt });

/** The linked agent holds its first step, then does one more step, then answers with `reply`. */
function busyIris({ hub }: Linked, reply: string) {
  const step = latch<void>();
  hub.script(async () => { await step.promise; return { tool: "ask_agent", args: { action: "list" } }; }, reply);
  return step.resolve;
}

/** The first agent hands off to Iris, and Iris starts to work. */
async function handOff(gateways: Linked, task: string, ...after: Parameters<Linked["desktop"]["script"]>) {
  await gateways.desktop.script(ask({ message: task }), "I asked Iris.", ...after);
  await send(gateways, "Hand it off.");
  await until(async () => expect(gateways.hub.callCount()).toBe(1));
  await until(async () => expect(await feedText(gateways)).toContain("I asked Iris."));
  return (await runs(gateways))[0]!.id;
}

it("adds to a live run on the linked gateway, with one report and no hop", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const go = busyIris(gateways, "Plums and figs counted.");
  const runId = await handOff(gateways, "Count the plum crates.");
  await desktop.script(steer(runId, "Also count the figs."), "I added it.", "Iris counted both.");
  await send(gateways, "Also the figs.");
  await until(async () => expect(await feedText(gateways)).toContain("I added it."));
  expect(await history(gateways)).toContain('\\"addition\\":\\"next_step\\"');
  go();
  await until(async () => expect(await feedText(gateways)).toContain("Iris counted both."));

  const request = JSON.stringify(hub.requests.at(-1)?.messages);
  expect(request).toContain("[from pilot (agent) on orchard-desktop, adding to the request that is in progress]");
  expect(request).toContain("Also count the figs.");
  expect((await reports(gateways)).map((report) => report.reports.map((entry) => entry.text))).toEqual([["Plums and figs counted."]]);
  expect((await runs(gateways)).map((run) => [run.id, run.status, run.hop])).toEqual([[runId, "done", 1]]);
  await until(async () => expect((await here(gateways, runId)).additions).toEqual([addition("Also count the figs.")]));
  expect((await there(gateways, runId)).additions).toEqual([addition("Also count the figs.")]);
}, 90_000);

it("answers after_turn for a runtime without steering, with one report that has the second answer", async () => {
  const turn = latch<void>(), entered = latch<void>();
  const inputs: string[] = [];
  const run: AgentRuntime["run"] = async ({ message }) => {
    inputs.push(message);
    if (inputs.length > 1) return { text: "Figs counted too." };
    entered.resolve();
    await turn.promise;
    return { text: "Plums counted." };
  };
  const gateways = await start({ irisYaml: "sdk: echo\n", hubExtensions: [runtimeFixture(run)] });
  const { desktop } = gateways;
  await desktop.script(ask({ message: "Count the plum crates." }), "I asked Iris.");
  await send(gateways, "Hand it off.");
  await entered.promise;
  await until(async () => expect(await feedText(gateways)).toContain("I asked Iris."));
  const [{ id: runId }] = await runs(gateways) as [AgentRun];
  await desktop.script(steer(runId, "Also count the figs."), "I added it.", "Iris counted both.");
  await send(gateways, "Also the figs.");
  await until(async () => expect(await history(gateways)).toContain('\\"addition\\":\\"after_turn\\"'));
  turn.resolve();
  await until(async () => expect(await feedText(gateways)).toContain("Iris counted both."));
  expect(inputs).toHaveLength(2);
  expect((await reports(gateways)).map((report) => report.reports.map((entry) => entry.text))).toEqual([["Figs counted too."]]);
}, 90_000);

/** How often the text is in the messages of the last model request of the linked gateway. */
const timesRead = ({ hub }: Linked, text: string) => JSON.stringify(hub.requests.at(-1)?.messages).split(text).length - 1;

/** The computer adds to the run, and the link loses the message or only the answer. */
async function addWithBadLink(gateways: Awaited<ReturnType<typeof start>>, runId: string, lost: "replies" | undefined,
  ...after: string[]) {
  const { desktop, transport } = gateways;
  await desktop.script(steer(runId, "Also count the figs."), "I added it.", ...after);
  transport.swallow(true, lost);
  await send(gateways, "Also the figs.");
  await until(async () => expect(await history(gateways)).toContain('\\"addition\\":\\"not_confirmed\\"'));
  transport.setOnline(false);
  transport.swallow(false);
}

it("sends a lost addition again after the reconnect, and the agent gets it once", async () => {
  const gateways = await start();
  const { transport } = gateways;
  const go = busyIris(gateways, "Plums and figs counted.");
  const runId = await handOff(gateways, "Count the plum crates.");
  await addWithBadLink(gateways, runId, undefined, "Iris counted both.");
  expect((await here(gateways, runId)).additions).toEqual([
    { id: expect.any(String), text: "Also count the figs.", sentAt: expect.any(Number) }]);
  transport.setOnline(true);
  await until(async () => expect((await there(gateways, runId)).additions).toHaveLength(1));
  go();
  await until(async () => expect(await feedText(gateways)).toContain("Iris counted both."));
  expect(timesRead(gateways, "Also count the figs.")).toBe(1);
  await until(async () => expect((await here(gateways, runId)).additions).toEqual([addition("Also count the figs.")]));
}, 90_000);

it("does not repeat an addition whose answer was lost, also when the run ended first", async () => {
  const gateways = await start();
  const { hub, transport } = gateways;
  const go = busyIris(gateways, "Plums and figs counted.");
  const runId = await handOff(gateways, "Count the plum crates.");
  await addWithBadLink(gateways, runId, "replies", "Iris counted both.");
  go();
  await until(async () => expect((await there(gateways, runId)).status).toBe("done"));
  const calls = hub.callCount();
  transport.setOnline(true);
  await until(async () => expect(await feedText(gateways)).toContain("Iris counted both."));
  expect(hub.callCount()).toBe(calls);
  expect(timesRead(gateways, "Also count the figs.")).toBe(1);
  expect((await reports(gateways)).map((report) => report.reports.map((entry) => entry.text))).toEqual([["Plums and figs counted."]]);
  const report = await gateways.desktop.prompts();
  expect(report).toContain("Plums and figs counted.");
  expect(report).not.toContain("Addition not delivered");
  expect((await here(gateways, runId)).additions).toEqual([addition("Also count the figs.")]);
}, 90_000);

it("names in the report an addition that did not arrive before the run ended", async () => {
  const gateways = await start();
  const { transport } = gateways;
  const go = busyIris(gateways, "Plums counted.");
  const runId = await handOff(gateways, "Count the plum crates.");
  await addWithBadLink(gateways, runId, undefined, "Iris missed the figs.");
  go();
  await until(async () => expect((await there(gateways, runId)).status).toBe("done"));
  transport.setOnline(true);
  await until(async () => expect(await feedText(gateways)).toContain("Iris missed the figs."));
  expect(await gateways.desktop.prompts()).toContain("Addition not delivered: “Also count the figs.”: Iris had already finished.");
  expect((await here(gateways, runId)).additions).toEqual([
    { id: expect.any(String), text: "Also count the figs.", sentAt: expect.any(Number), error: "Iris had already finished." }]);
  expect((await there(gateways, runId)).additions).toBeUndefined();
}, 90_000);
