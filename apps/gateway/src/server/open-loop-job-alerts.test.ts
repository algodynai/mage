import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];
type Loop = { id: string; status: string; text: string; at: number; key?: string; source?: { url: string; title?: string }; place: { kind: string } };
type Job = { id: string; state: { lastStatus?: string; lastRunAtMs?: number; runningForMs?: number; lastDelivery?: { target: string; ok: boolean; error?: string }[] } };

const json = (method: string, body: object) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function call(gateway: Gateway, user: User, pathname: string, method = "GET", body?: object) {
  const response = await gateway.request(user, pathname, body ? json(method, body) : { method });
  expect(response.ok, method + " " + pathname + " " + response.status).toBe(true);
  return response.json();
}
const items = async (gateway: Gateway, user: User = "local") =>
  ((await call(gateway, user, "/api/me/open-loops")) as { items: Loop[] }).items;
const context = async (gateway: Gateway, id: string, user: User = "local") =>
  ((await call(gateway, user, "/api/me/open-loops/exchange?id=" + encodeURIComponent(id))) as { reply: { text: string } }).reply.text;

/** The real scheduler and the real Open loops extension. */
function start(options: Parameters<typeof startDurableTestGateway>[0] = {}) {
  return startDurableTestGateway({
    async fixtureExtensions() {
      const { schedulerExtension } = await import("@mage/extension-scheduler");
      const { openLoopsExtension } = await import("../durable-mode/open-loops-extension.js");
      const { api } = await import("./api.core.js");
      schedulerExtension.registerRoutes(api);
      return [schedulerExtension, openLoopsExtension];
    },
    async startChannels(ctx) {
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
}

/** What the next run of the script does. */
async function next(gateway: Gateway, script: string) {
  const { loadConfig, resolveWorkspaceDir } = await import("../config/index.js");
  const workspace = resolveWorkspaceDir(loadConfig().agents[0]!.workspace);
  await fs.writeFile(path.join(workspace, "beds.sh"), "#!/bin/sh\n" + script + "\n", { mode: 0o755 });
}
const fails = (gateway: Gateway, error = "bed 4 is dry") => next(gateway, `echo '${error}' >&2\nexit 1`);
const says = (gateway: Gateway, text: string) => next(gateway, `echo '${text}'`);
const silent = (gateway: Gateway) => next(gateway, "exit 0");

const toMe = [{ target: "openLoops", user: "local" }];
async function job(gateway: Gateway, deliver: object[] = toMe, user: User = "local", extra: object = {}) {
  await silent(gateway);
  const response = await gateway.request(user, "/api/schedules", json("POST", {
    agentId: "pilot", name: "Water beds", credentialMode: "team", schedule: { cron: "0 0 1 1 *", tz: "Europe/Paris" },
    payload: { script: "beds.sh", noAgent: true }, deliver, ...extra,
  }));
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}
async function stored(gateway: Gateway, id: string, user: User = "local") {
  return ((await call(gateway, user, "/api/schedules?agent=pilot")) as Job[]).find((found) => found.id === id)!;
}
/** Runs the job and waits for its delivery. */
async function run(gateway: Gateway, id: string, user: User = "local") {
  const before = (await stored(gateway, id, user)).state?.lastRunAtMs;
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect((await gateway.request(user, `/api/schedules/pilot/${id}/run`, { method: "POST" })).status).toBe(202);
  return vi.waitFor(async () => {
    const found = await stored(gateway, id, user);
    expect(found.state.lastRunAtMs).not.toBe(before);
    expect(found.state.runningForMs).toBeUndefined();
    return found;
  }, { timeout: 15_000 });
}
const runs = async (gateway: Gateway, id: string) =>
  ((await call(gateway, "local", `/api/schedules/pilot/${id}/runs`)) as { runs: { id: string; startedAt: string }[] }).runs;

it("gives one item for a job that fails three times, with the count, the last error and the last run", async () => {
  const gateway = await start({ extraConfig: { enableCronMonitoring: true } });
  try {
    const id = await job(gateway);
    await fails(gateway, "bed 1 is dry");
    await run(gateway, id);
    const [first] = await items(gateway);
    await run(gateway, id);
    await fails(gateway, "bed 4 is dry");
    await run(gateway, id);

    const list = await items(gateway);
    expect(list).toHaveLength(1);
    const [item] = list;
    expect(item).toMatchObject({ status: "waiting", key: "job:" + id, at: first!.at, place: { kind: "none" } });
    expect(item!.text).toMatch(/^Cron job "Water beds" failed: .*bed 4 is dry/);
    const [last] = (await runs(gateway, id)).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    expect(item!.source).toEqual({ url: expect.stringMatching(new RegExp(`/agents/pilot/schedules/${id}/runs/${last!.id}$`)), title: "Water beds" });
    const text = await context(gateway, item!.id);
    expect(text).toMatch(/^\*\*Failures:\*\* 3 · \*\*Last run:\*\* \d{4}-\d\d-\d\d \d\d:\d\d \(Europe\/Paris\)\n\nCron job "Water beds" failed:\n/);
    expect(text).toContain("bed 4 is dry");
  } finally {
    await gateway.close();
  }
}, 60_000);

const texts = async (gateway: Gateway, user: User = "local") => (await items(gateway, user)).map(({ text }) => text);

it("replaces and removes alerts as the job fails, speaks and works again", async () => {
  const gateway = await start();
  try {
    const id = await job(gateway);
    await run(gateway, id);
    expect(await items(gateway)).toEqual([]);

    await fails(gateway);
    await run(gateway, id);
    expect((await items(gateway))[0]!.source).toEqual({ url: expect.stringMatching(/^https?:\/\/.+\/chat\/pilot\?panel=jobs$/), title: "Water beds" });
    await silent(gateway);
    const worked = await run(gateway, id);
    expect(await items(gateway)).toEqual([]);
    expect(worked.state).toMatchObject({ lastStatus: "ok" });
    expect(worked.state.lastDelivery).toBeUndefined();
    // The job cleared its own item: no agent closed it.
    expect((await call(gateway, "local", "/api/me/open-loops")).closed).toEqual([]);

    await fails(gateway);
    await run(gateway, id);
    await run(gateway, id);
    await says(gateway, "Three **beds** are ready.");
    await run(gateway, id);
    expect(await texts(gateway)).toEqual(["Water beds: Three beds are ready."]);
    const [result] = await items(gateway);
    expect(await context(gateway, result!.id)).toContain("**Alerts:** 1 · ");
    await silent(gateway);
    await run(gateway, id);
    expect(await texts(gateway)).toEqual(["Water beds: Three beds are ready."]);
    await says(gateway, "Four beds are ready.");
    await run(gateway, id);
    expect(await context(gateway, result!.id)).toContain("**Alerts:** 2 · ");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("opens a handled alert again with the count 1, in the thread of its answer", async () => {
  const gateway = await start();
  try {
    const id = await job(gateway);
    await fails(gateway);
    await run(gateway, id);
    await run(gateway, id);
    const [item] = await items(gateway);
    const thread = ((await call(gateway, "local", "/api/agents/pilot/threads", "POST", { title: "Beds" })) as { id: string }).id;
    await call(gateway, "local", "/api/me/open-loops/handled", "PUT", { id: item!.id, at: item!.at, handled: true, thread });
    expect(await items(gateway)).toEqual([]);
    await run(gateway, id);
    const again = (await items(gateway)).filter(({ key }) => key === "job:" + id);
    expect(again).toMatchObject([{ id: item!.id, place: { kind: "thread" } }]);
    expect(await context(gateway, item!.id)).toContain("**Failures:** 1 · ");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps the item of a job apart from an item that an agent posted under its key", async () => {
  const gateway = await start();
  try {
    const id = await job(gateway);
    const key = "job:" + id;
    const room = (await call(gateway, "local", "/api/chat-projects", "POST", { name: "Orchard" })) as { id: string };
    await call(gateway, "local", `/api/rooms/${room.id}/agents`, "POST", { agentId: "pilot" });
    gateway.script({ tool: "open_loops_post", args: { key, question: "Which bed first?", context: "Two are dry." } }, "Asked.");
    await call(gateway, "local", `/api/rooms/${room.id}/messages`, "POST", { clientSendId: "plan", message: "@pilot Plan the beds." });
    await vi.waitFor(async () => expect(await texts(gateway)).toContain("Which bed first?"));
    const posted = (await items(gateway)).find((item) => item.key === key)!;

    await fails(gateway);
    await run(gateway, id);
    const list = (await items(gateway)).filter((item) => item.key === key);
    expect(list).toHaveLength(2);
    expect(list.find((item) => item.id === posted!.id)).toEqual(posted);
    const alert = list.find((item) => item.id !== posted!.id)!;
    expect(alert).toMatchObject({ key, place: { kind: "none" } });
    expect(await context(gateway, alert.id)).toContain("**Failures:** 1 · ");

    const { createExtensionContext } = await import("../extensions/context.js");
    const { loadConfig } = await import("../config/index.js");
    const { token } = createExtensionContext(loadConfig()).mintToolToken!({ agentId: "pilot", sessionId: "scheduler:beds:1", runId: "1" });
    const tool = (name: string, args: object) => call(gateway, "local", "/internal/tools", "POST",
      { tool: name, args, agentId: "pilot", agentToken: token, sessionId: "scheduler:beds:1", runId: "1" });
    await tool("open_loops_post", { key, question: "Which bed second?", context: "", count: 9, failed: true });
    await tool("open_loops_withdraw", { key, reason: "Settled." });
    expect((await items(gateway)).find((item) => item.id === alert.id)).toEqual(alert);
  } finally {
    await gateway.close();
  }
}, 60_000);

const delivery = (found: Job) => found.state.lastDelivery;
const refused = (error: string) => [{ target: "openLoops", ok: false, error }];
const to = (user: string) => [{ target: "openLoops", user }];
/** Each account reads its list once, so that the gateway knows it. */
async function team() {
  const gateway = await start({ multiUser: true });
  for (const user of ["alice", "bob"] as const) await items(gateway, user);
  return gateway;
}

it("delivers a private job to its owner only, also when it changes to Team during the run", async () => {
  const gateway = await team();
  try {
    const mine = await job(gateway, [...to("alice@example.test"), ...to("bob@example.test")], "alice", { credentialMode: "owner" });
    await fails(gateway);
    const first = await run(gateway, mine, "alice");
    expect(delivery(first)).toEqual([{ target: "openLoops", ok: true },
      { target: "openLoops", ok: false, error: "A private job delivers to its owner only." }]);
    expect(first.state.lastStatus).toBe("error");
    expect((await items(gateway, "alice")).map(({ key }) => key)).toEqual(["job:" + mine]);
    expect(await items(gateway, "bob")).toEqual([]);

    const changing = await job(gateway, to(gateway.accountId("bob")), "alice", { credentialMode: "owner" });
    await next(gateway, "sleep 2\nexit 1");
    expect((await gateway.request("alice", `/api/schedules/pilot/${changing}/run`, { method: "POST" })).status).toBe(202);
    await call(gateway, "alice", "/api/schedules/pilot/" + changing, "PATCH", { credentialMode: "team" });
    await vi.waitFor(async () => expect(delivery(await stored(gateway, changing, "alice")))
      .toEqual(refused("A private job delivers to its owner only.")), { timeout: 15_000 });
    expect(await items(gateway, "bob")).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("delivers a Team job to each named person who can use the agent and Open loops", async () => {
  const gateway = await team();
  try {
    const id = await job(gateway, [
      ...to(gateway.accountId("alice")), ...to("BOB@example.test"), ...to("nobody@example.test"), ...to("carol@example.test"),
      { target: "openLoops", channel: "beds" },
    ], "alice");
    await fails(gateway);
    const found = await run(gateway, id, "alice");
    expect(found.state.lastStatus).toBe("error");
    expect(delivery(found)!.map(({ ok, error }) => error ?? ok)).toEqual([
      true, true, "This person cannot use this agent.", "This person does not use Open loops.", "Open loops takes a person, not a channel.",
    ]);
    for (const user of ["alice", "bob"] as const) {
      expect((await items(gateway, user)).map(({ key }) => key)).toEqual(["job:" + id]);
    }

    await call(gateway, "alice", "/api/admin/forks/pilot/visibility", "PATCH", { public: false });
    await call(gateway, "alice", "/api/schedules/pilot/" + id, "PATCH", { deliver: to("bob@example.test") });
    expect(delivery(await run(gateway, id, "alice"))).toEqual(refused("This person cannot use this agent."));
    expect(await items(gateway, "bob")).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses the alert of an agent that cannot run in continuous sessions", async () => {
  const gateway = await start({ extraYaml: "sandbox:\n  enabled: true\n" });
  try {
    const id = await job(gateway);
    await fails(gateway);
    expect(delivery(await run(gateway, id))).toEqual(refused("This agent cannot use Open loops."));
    expect(await items(gateway)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("counts one failure once for a person who has two entries", async () => {
  const gateway = await start();
  try {
    const id = await job(gateway, [...toMe, { target: "openLoops", user: "me@example.test" }]);
    await fails(gateway);
    await run(gateway, id);
    await run(gateway, id);
    const [item] = await items(gateway);
    expect(await context(gateway, item!.id)).toContain("**Failures:** 2 · ");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("checks the agent as it is at the alert, not as it was when the run started", async () => {
  const gateway = await start();
  try {
    const id = await job(gateway);
    await next(gateway, "sleep 2\nexit 1");
    expect((await gateway.request("local", `/api/schedules/pilot/${id}/run`, { method: "POST" })).status).toBe(202);
    const { loadConfig, reloadConfig } = await import("../config/index.js");
    const file = path.join(gateway.home, "agents", "pilot", "agent.yaml");
    expect(loadConfig().agents[0]!.sandbox?.enabled).toBeFalsy();
    await fs.appendFile(file, "\nsandbox:\n  enabled: true\n");
    reloadConfig();
    await vi.waitFor(async () => expect(delivery(await stored(gateway, id))).toEqual(refused("This agent cannot use Open loops.")),
      { timeout: 15_000 });
    expect(await items(gateway)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("leaves a job alert to the job when the question check reads its thread", async () => {
  const gateway = await start({ extraConfig: { maintenance: { provider: "anthropic", model: "claude-sonnet-5-5" } } });
  try {
    const { MaintenanceCompletion } = await import("../maintenance/completion.js");
    const checked: string[][] = [];
    vi.spyOn(MaintenanceCompletion, "complete").mockImplementation(async ({ system, prompt }) => {
      if (!system.startsWith("You read the last turn of a chat")) return null;
      const open = (JSON.parse(prompt) as { openQuestions: { id: string }[] }).openQuestions.map(({ id }) => id);
      checked.push(open);
      return JSON.stringify({ kind: "none", question: null, due: null, answered: open });
    });
    const id = await job(gateway);
    await fails(gateway);
    await run(gateway, id);
    const [item] = await items(gateway);
    const thread = ((await call(gateway, "local", "/api/agents/pilot/threads", "POST", { title: "Beds" })) as { id: string }).id;
    await call(gateway, "local", "/api/me/open-loops/handled", "PUT", { id: item!.id, at: item!.at, handled: true, thread });
    await run(gateway, id);
    gateway.script("I water bed 4 now.");
    expect((await gateway.send("local", "Water it.", { clientSendId: "water", sessionId: "thread:" + thread })).status).toBe(202);
    await vi.waitFor(() => expect(checked).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(checked[0]).toEqual([]);
    expect((await items(gateway)).filter(({ key }) => key === "job:" + id).map(({ id }) => id)).toEqual([item!.id]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("lets an agent set, change and remove the target of a job", async () => {
  const gateway = await start();
  try {
    const id = await job(gateway, []);
    const update = async (deliver: object[]) => {
      expect((await gateway.send("local", "Change the job " + deliver.length + JSON.stringify(deliver).length, {
        clientSendId: "change-" + JSON.stringify(deliver).replace(/\W/g, "-"),
      })).status).toBe(202);
      return ((await stored(gateway, id)) as Job & { deliver?: object[] }).deliver ?? [];
    };
    for (const deliver of [toMe, to("me@example.test"), []]) {
      gateway.script({ tool: "scheduler_update_job", args: { jobId: id, deliver } }, "Done.");
      expect(await update(deliver)).toEqual(deliver);
    }
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps a handled alert handled when the same run delivers to the person again", async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  const gateway = await start({
    async startChannels(ctx) {
      const { schedulerExtension } = await import("@mage/extension-scheduler");
      const { openLoopsExtension } = await import("../durable-mode/open-loops-extension.js");
      await openLoopsExtension.start(ctx);
      ctx.registerDeliverySink("slow", async () => { await slow; });
      await schedulerExtension.start(ctx);
      return () => schedulerExtension.stop();
    },
  });
  try {
    const id = await job(gateway, [...toMe, { target: "slow", channel: "c" }, ...toMe]);
    await fails(gateway);
    expect((await gateway.request("local", `/api/schedules/pilot/${id}/run`, { method: "POST" })).status).toBe(202);
    const [item] = await vi.waitFor(async () => {
      const list = await items(gateway);
      expect(list).toHaveLength(1);
      return list;
    });
    await call(gateway, "local", "/api/me/open-loops/handled", "PUT", { id: item!.id, at: item!.at, handled: true });
    release();
    await vi.waitFor(async () => expect(delivery(await stored(gateway, id))).toHaveLength(3));
    expect(await items(gateway)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps a question of the chat that has the same text as a job alert", async () => {
  const gateway = await start({ extraConfig: { maintenance: { provider: "anthropic", model: "claude-sonnet-5-5" } } });
  try {
    const id = await job(gateway);
    await fails(gateway);
    await run(gateway, id);
    const [item] = await items(gateway);
    const { MaintenanceCompletion } = await import("../maintenance/completion.js");
    vi.spyOn(MaintenanceCompletion, "complete").mockImplementation(async ({ system }) => system.startsWith("You read the last turn of a chat")
      ? JSON.stringify({ kind: "question", question: item!.text, due: null, answered: [] }) : null);
    const thread = ((await call(gateway, "local", "/api/agents/pilot/threads", "POST", { title: "Beds" })) as { id: string }).id;
    await call(gateway, "local", "/api/me/open-loops/handled", "PUT", { id: item!.id, at: item!.at, handled: true, thread });
    gateway.script("Shall I water it?");
    expect((await gateway.send("local", "Look at it.", { clientSendId: "look", sessionId: "thread:" + thread })).status).toBe(202);
    const asked = await vi.waitFor(async () => {
      const [found] = (await items(gateway)).filter(({ text }) => text === item!.text);
      expect(found).toBeTruthy();
      return found!;
    });
    await run(gateway, id);
    expect((await items(gateway)).map(({ id }) => id).sort()).toEqual([asked.id, item!.id].sort());
  } finally {
    await gateway.close();
  }
}, 60_000);
