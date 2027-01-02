import fs from "node:fs/promises";
import path from "node:path";
import type { AgentRuntime } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { runtimeFixture } from "../test-utils/durable-runtime.js";
import { call, sendId, startGateway, type Gateway, type User } from "../test-utils/projects-gateway.js";

// ALG-1314: the seams of the issue's "Testing Decisions" (Pom on the issue: "go").
// The scripted provider has no login, so the test gives the list of the gateway its two models. The mock stays over
// `vi.resetModules`, so it reads the runtimes of the gateway that runs now.
const cached = new WeakMap<object, { id: string }[]>();
vi.mock("../desktop/model-access.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../desktop/model-access.js")>();
  return {
    ...original,
    createModelAccess: (home: string) => ({
      ...original.createModelAccess(home),
      async listModels(options?: { singleUserOnly?: boolean; fresh?: Iterable<string> }) {
        const { getExtensionRuntime } = await import("../extensions/registry.js");
        const extensions = getExtensionRuntime();
        // As the real list: a single-user runtime shows only to a person at the CLI level.
        const runtimes = [...extensions.getAgentRuntimes().values()].map(({ runtime }) => runtime)
          .filter((runtime) => !extensions.isMultiUserEnabled() || !runtime.singleUserOnly || options?.singleUserOnly);
        // As the real list: the list of a CLI is cached until a caller asks for it fresh.
        const fresh = new Set(options?.fresh);
        const cli = await Promise.all(runtimes.map(async (runtime) => {
          if (fresh.has(runtime.id) || !cached.has(runtime)) cached.set(runtime, await runtime.listModels?.() ?? []);
          return cached.get(runtime)!.map(({ id }) => ({ provider: runtime.id, model: id, name: id, source: "cli" as const, runtime: runtime.id }));
        }));
        return [
          ...["fixture", "fixture-alternate"].map((model) => ({ provider: "faux", model, name: model, source: "owned" as const, ready: true })),
          ...cli.flat(),
        ];
      },
    }),
  };
});

const fixture = { provider: "faux", model: "fixture", source: "owned" };
const alternate = { provider: "faux", model: "fixture-alternate", source: "owned" };

const large = { provider: "echo", model: "echo-large", runtime: "echo" };

/** A CLI fixture. It records the model and the message of each turn that it gets. */
function cli(answer: (turn: number, signal?: AbortSignal) => Promise<void> | void = () => {}) {
  const seen: { model: string; message: string; thinking?: string; native: unknown }[] = [];
  const run: AgentRuntime["run"] = async (params) => {
    const native = await params.host.sessionMeta.read("native");
    seen.push({ model: params.model!.model, message: params.message, thinking: params.thinkLevel, native });
    await params.host.sessionMeta.write("native", "handle-" + seen.length);
    await answer(seen.length, params.abortSignal);
    return { text: "cli " + params.model!.model + " " + seen.length };
  };
  const extension = runtimeFixture(run, { listModels: async () => [{ id: "echo-large" }, { id: "echo-small" }] });
  return { seen, extension };
}
/** The project gateway with the CLI fixture in it. */
async function startWithCli(echo: ReturnType<typeof cli>, options: Parameters<typeof startGateway>[0] = {}) {
  // With a Project Lead from the start, no agent create publishes the extensions again without the fixture.
  const gateway = await startGateway({
    ...options, additionalAgents: [{ id: "project-lead", model: { provider: "faux", model: "fixture" } }], extraExtensions: [echo.extension],
  });
  await gateway.setDurableMode("local", true);
  return gateway;
}

type Project = { id: string; threadId: string; sessionId: string; leadModel?: unknown; error?: string };

async function send(gateway: Gateway, method: string, url: string, body: unknown, user: User = "local", origin = "http://localhost:3000") {
  const response = await gateway.request(user, url, {
    method, headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as Project };
}
async function create(gateway: Gateway, title: string, leadModel?: object): Promise<Project> {
  const made = await send(gateway, "POST", "/api/projects", { title, lead: "pilot", ...(leadModel && { leadModel }) });
  expect(made.status, made.body.error).toBe(200);
  return { ...made.body, sessionId: "thread:" + made.body.threadId };
}
/** One turn of a conversation. The reply names the model that answered it. */
async function turn(gateway: Gateway, sessionId?: string) {
  gateway.script((model: string) => model);
  const id = sendId("turn");
  expect((await gateway.send("local", "Which model?", { sessionId, clientSendId: id })).status).toBe(202);
  const window = await gateway.waitForIdle("local", sessionId);
  return window.items.filter((item) => item.role === "assistant").at(-1)?.text;
}
const agentYaml = (gateway: Gateway) => fs.readFile(path.join(gateway.home, "agents", "pilot", "agent.yaml"), "utf8");

it("runs each project of one lead on its own model, and leaves the agent and its Main", async () => {
  const gateway = await startGateway();
  try {
    await gateway.setDurableMode("local", true);
    const before = await agentYaml(gateway);
    const orchard = await create(gateway, "Orchard", { model: alternate, thinking: "high" });
    const kiln = await create(gateway, "Kiln", { model: fixture, thinking: "low" });
    expect(orchard.leadModel).toEqual({ model: alternate, thinking: "high" });
    expect(await turn(gateway, orchard.sessionId)).toBe("fixture-alternate");
    expect(gateway.reasonings.at(-1)).toBe("high");
    expect(await turn(gateway, kiln.sessionId)).toBe("fixture");
    expect(gateway.reasonings.at(-1)).toBe("low");
    expect(await turn(gateway)).toBe("fixture");
    expect(await agentYaml(gateway)).toBe(before);
  } finally {
    await gateway.close();
  }
}, 60_000);

const change = (gateway: Gateway, project: Project, leadModel: object | null, user?: User, origin?: string) =>
  send(gateway, "PATCH", "/api/projects/" + project.id, { leadModel }, user, origin);
/** Sends a message and does not wait for the answer. `gateway.send` waits. */
const say = async (gateway: Gateway, sessionId: string, message = "Go on.") =>
  expect((await send(gateway, "POST", "/api/agents/pilot/messages", { message, sessionId, clientSendId: sendId("say") })).status).toBe(202);
const answers = async (gateway: Gateway, sessionId: string) =>
  (await gateway.waitForIdle("local", sessionId)).items.filter((item) => item.role === "assistant").map((item) => item.text);
/** A scripted answer that waits for `open`. `asked` resolves when the model gets the request. */
function held() {
  let open!: () => void;
  let start!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const asked = new Promise<void>((resolve) => { start = resolve; });
  return { open, asked, answer: async (model: string) => { start(); await gate; return model; } };
}

it("applies a change to the next turn, also to a queued message, and keeps it after a restart", async () => {
  const gateway = await startGateway({ extraConfig: { agentChat: { queueMode: "queue" } } });
  let running: ReturnType<typeof held> | undefined;
  try {
    await gateway.setDurableMode("local", true);
    const project = await create(gateway, "Orchard");
    running = held();
    gateway.script(running.answer, (model: string) => model);
    await say(gateway, project.sessionId, "First.");
    await running.asked;
    await say(gateway, project.sessionId, "Second.");
    const changed = await change(gateway, project, { model: alternate });
    expect(changed).toEqual({ status: 200, body: { leadModel: { model: alternate }, leadDefault: { model: { provider: "faux", model: "fixture" }, thinking: null } } });
    running.open();
    await vi.waitFor(async () => expect(await answers(gateway, project.sessionId)).toEqual(["fixture", "fixture-alternate"]), { timeout: 10_000 });
    await gateway.restart();
    expect(await turn(gateway, project.sessionId)).toBe("fixture-alternate");
  } finally {
    running?.open();
    await gateway.close();
  }
}, 60_000);

it("follows the model of the agent with a thinking level alone, and follows the agent again after null", async () => {
  const gateway = await startGateway();
  try {
    await gateway.setDurableMode("local", true);
    const project = await create(gateway, "Orchard", {});
    expect(project.leadModel).toBeUndefined();
    expect((await change(gateway, project, { thinking: "high" })).body.leadModel).toEqual({ thinking: "high" });
    await gateway.restart();
    expect(await turn(gateway, project.sessionId)).toBe("fixture");
    expect(gateway.reasonings.at(-1)).toBe("high");
    await gateway.configure("fixture-alternate", "reasoning: low\ntoolDeferral: { enabled: false }");
    expect(await turn(gateway, project.sessionId)).toBe("fixture-alternate");
    expect(gateway.reasonings.at(-1)).toBe("high");
    expect((await change(gateway, project, null)).body.leadModel).toBeUndefined();
    expect(await turn(gateway, project.sessionId)).toBe("fixture-alternate");
    expect(gateway.reasonings.at(-1)).toBe("low");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps the setting of a turn through a tool round", async () => {
  const gateway = await startGateway();
  const running = held();
  try {
    await gateway.setDurableMode("local", true);
    const project = await create(gateway, "Orchard", { model: fixture });
    gateway.script(async (model: string) => { await running.answer(model); return { tool: "project_get", id: "round", args: {} }; }, (model: string) => model);
    await say(gateway, project.sessionId);
    await running.asked;
    expect((await change(gateway, project, null)).status).toBe(200);
    expect((await change(gateway, project, { model: alternate })).status).toBe(200);
    running.open();
    await vi.waitFor(async () => expect((await answers(gateway, project.sessionId)).at(-1)).toBe("fixture"), { timeout: 10_000 });
    expect(await turn(gateway, project.sessionId)).toBe("fixture-alternate");
  } finally {
    running.open();
    await gateway.close();
  }
}, 60_000);

it("moves a project from a gateway model to a CLI and back, and the CLI learns the turns between", async () => {
  const echo = cli();
  const gateway = await startWithCli(echo);
  try {
    const project = await create(gateway, "Orchard");
    expect(await turn(gateway, project.sessionId)).toBe("fixture");
    expect((await change(gateway, project, { model: large })).status).toBe(200);
    expect(await turn(gateway, project.sessionId)).toBe("cli echo-large 1");
    expect(await turn(gateway)).toBe("fixture");
    expect((await change(gateway, project, { model: alternate })).status).toBe(200);
    gateway.script("The periwinkles are blue.");
    await say(gateway, project.sessionId, "What colour?");
    await vi.waitFor(async () => expect((await answers(gateway, project.sessionId)).at(-1)).toBe("The periwinkles are blue."), { timeout: 10_000 });
    expect(JSON.stringify(gateway.requests.at(-1))).toContain("cli echo-large 1");
    await change(gateway, project, { model: large });
    expect(await turn(gateway, project.sessionId)).toBe("cli echo-large 2");
    expect(echo.seen[1].native).toBeUndefined();
    expect(echo.seen[1].message).toContain("The periwinkles are blue.");
    expect(await turn(gateway, project.sessionId)).toBe("cli echo-large 3");
    expect(echo.seen[2].native).toBe("handle-2");
    expect(echo.seen[2].message).not.toContain("The periwinkles are blue.");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("runs a project on a gateway model while its lead and Main are on a CLI", async () => {
  const echo = cli();
  const gateway = await startWithCli(echo);
  try {
    await gateway.configure("echo-large", "sdk: echo\ntoolDeferral: { enabled: false }");
    const project = await create(gateway, "Orchard", { model: alternate });
    expect(await turn(gateway, project.sessionId)).toBe("fixture-alternate");
    expect(await turn(gateway)).toBe("cli echo-large 1");
    await change(gateway, project, null);
    expect(await turn(gateway, project.sessionId)).toBe("cli echo-large 2");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("runs a configured turn on its own CLI after a change before the CLI starts", async () => {
  const echo = cli();
  let hold: ReturnType<typeof held> | undefined;
  const gateway = await startWithCli(echo, {
    wrapModels: (factory) => (agent, policy, runtime) => factory(agent, policy, runtime && Object.assign(async (sessionId: string | undefined) => {
      await hold?.answer("");
      return runtime(sessionId);
    }, { turnOf: runtime.turnOf })),
  });
  try {
    const project = await create(gateway, "Orchard", { model: large });
    hold = held();
    gateway.script((model: string) => model);
    await say(gateway, project.sessionId);
    await hold.asked;
    expect((await change(gateway, project, { model: alternate })).status).toBe(200);
    hold.open();
    hold = undefined;
    await vi.waitFor(async () => expect(await answers(gateway, project.sessionId)).toEqual(["cli echo-large 1"]), { timeout: 10_000 });
    expect(await turn(gateway, project.sessionId)).toBe("fixture-alternate");
  } finally {
    hold?.open();
    await gateway.close();
  }
}, 60_000);

it.each(["fails", "is cut by a restart"])("runs a CLI turn that %s one time", async (end) => {
  const running = held();
  const echo = cli(async (_turn, signal) => {
    if (end === "fails") throw new Error("429 rate limit: overloaded");
    // A gateway that stops aborts the CLI.
    signal?.addEventListener("abort", () => running.open());
    await running.answer("");
  });
  const gateway = await startWithCli(echo);
  try {
    const project = await create(gateway, "Orchard", { model: large });
    await say(gateway, project.sessionId);
    if (end !== "fails") {
      await running.asked;
      await gateway.restart();
    }
    await gateway.waitForIdle("local", project.sessionId);
    expect(echo.seen).toHaveLength(1);
  } finally {
    running.open();
    await gateway.close();
  }
}, 60_000);

it("compacts a long project on a gateway model while the lead is on a CLI, and no project on a CLI", async () => {
  const echo = cli();
  const gateway = await startWithCli(echo);
  try {
    await gateway.configure("echo-large", "sdk: echo\ntoolDeferral: { enabled: false }");
    const onGateway = await create(gateway, "Orchard", { model: fixture });
    const onCli = await create(gateway, "Kiln");
    const feed = async (sessionId: string) => (await gateway.waitForIdle("local", sessionId)).items.map((item) => item.role);
    for (const [project, reply] of [[onGateway, "Noted."], [onCli, undefined]] as const) {
      for (const index of [1, 2, 3, 4, 5]) {
        if (reply) gateway.script(() => reply, () => reply, () => reply);
        await say(gateway, project.sessionId, `Row ${index}. ` + "periwinkle ".repeat(900));
        await vi.waitFor(async () => expect((await answers(gateway, project.sessionId)).length).toBe(index), { timeout: 10_000 });
      }
    }
    expect(await feed(onGateway.sessionId)).toContain("seam");
    expect(await feed(onCli.sessionId)).not.toContain("seam");
  } finally {
    await gateway.close();
  }
}, 60_000);

const registry = (gateway: Gateway) => fs.readFile(path.join(gateway.home, "extensions", "projects", "registry.json"), "utf8");
const models = async (gateway: Gateway, lead: string, user: User = "local") => {
  const response = await gateway.request(user, "/api/projects/models?lead=" + lead);
  return { status: response.status, body: await response.json() as { models?: { provider: string; model: string }[]; leadDefault?: unknown; error?: string } };
};
const names = (rows: { provider: string; model: string }[] = []) => rows.map(({ provider, model }) => provider + "/" + model);

it("offers the models of the gateway, and refuses a model, a sandboxed lead with a CLI and a wrong origin", async () => {
  const echo = cli();
  const gateway = await startWithCli(echo, {});
  try {
    const project = await create(gateway, "Orchard", { model: alternate });
    const offered = await models(gateway, "pilot");
    expect(offered.status).toBe(200);
    expect(names(offered.body.models)).toEqual(["faux/fixture", "faux/fixture-alternate", "echo/echo-large", "echo/echo-small"]);
    expect(offered.body.leadDefault).toEqual({ model: { provider: "faux", model: "fixture" }, thinking: null });
    await fs.appendFile(path.join(gateway.home, "agents", "project-lead", "agent.yaml"), "sandbox: { enabled: true, durable: true }\n");
    (await import("../config/index.js")).reloadConfig();
    expect(names((await models(gateway, "project-lead")).body.models)).toEqual(["faux/fixture", "faux/fixture-alternate"]);

    const before = await registry(gateway);
    const threads = gateway.threads.length;
    const unknown = await change(gateway, project, { model: { provider: "faux", model: "nothing" } });
    expect(unknown).toEqual({ status: 400, body: {
      error: 'You cannot give this project the model "faux/nothing". Models of faux: fixture, fixture-alternate.',
    } });
    expect((await change(gateway, project, { model: { ...fixture, source: "environment" } })).status).toBe(400);
    expect((await change(gateway, project, { model: fixture }, "local", "https://evil.test")).status).toBe(403);
    const boxed = await send(gateway, "POST", "/api/projects", { title: "Kiln", lead: "project-lead", leadModel: { model: large } });
    expect(boxed.status).toBe(400);
    expect(boxed.body.error).toContain("Providers: faux.");
    expect((await change(gateway, { ...project, id: "nothing-000000" }, { model: fixture })).status).toBe(404);
    expect(await registry(gateway)).toBe(before);
    expect(gateway.threads).toHaveLength(threads);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("takes leadModel from project_create, and shows it in the tools and the feed", async () => {
  const gateway = await startGateway();
  try {
    const refused = await call(gateway, "project_create", { title: "Kiln", lead: "pilot", leadModel: { model: { provider: "nobody", model: "x" } } });
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("Providers: faux.") });
    expect(gateway.threads).toEqual([]);

    const leadModel = { model: alternate, thinking: "high" };
    const created = (await call(gateway, "project_create", { title: "Orchard", lead: "pilot", leadModel })).json() as { id: string; threadId: string; leadModel?: unknown };
    expect(created.leadModel).toEqual(leadModel);
    const got = (await call(gateway, "project_get", { project: created.id })).json() as { leadModel?: unknown };
    expect(got.leadModel).toEqual(leadModel);
    expect((await call(gateway, "project_list", {})).text).toContain('"fixture-alternate"');
    const feed = await (await gateway.request("local", `/api/agents/pilot/feed?thread=${created.threadId}`)).json() as { project?: unknown };
    expect(feed.project).toEqual({
      id: created.id, title: "Orchard", archived: false, leadModel,
      leadDefault: { model: { provider: "faux", model: "fixture" }, thinking: null },
    });
    const details = await (await gateway.request("local", `/api/agents/pilot/context?thread=${created.threadId}`)).json() as { model?: { id: string; contextWindow: number } };
    expect(details.model).toMatchObject({ id: "fixture-alternate", contextWindow: 5100 });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps another person's project, and a CLI above the level of the person, out of reach", async () => {
  const run = vi.fn(async () => ({ text: "cli answer" }));
  const gateway = await startGateway({
    multiUser: true, additionalAgents: [{ id: "project-lead", model: { provider: "faux", model: "fixture" } }],
    extraExtensions: [runtimeFixture(run, { singleUserOnly: true, listModels: async () => [{ id: "echo-large" }] })],
  });
  try {
    const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
    for (const user of ["alice", "bob"] as const) {
      getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run("admin", gateway.accountId(user));
    }
    const level = (value: string) => fs.writeFile(path.join(gateway.home, "cli-runtimes.json"), JSON.stringify({ level: value, acceptances: [] }));
    const make = async (user: User, body: object) => send(gateway, "POST", "/api/projects", { title: "Orchard", lead: "pilot", ...body }, user);
    await level("superadmin");
    const bobs = (await make("bob", {})).body;
    expect(names((await models(gateway, "pilot", "bob")).body.models)).toEqual(["faux/fixture", "faux/fixture-alternate"]);
    const before = await registry(gateway);
    expect((await change(gateway, bobs, { model: large }, "bob")).status).toBe(400);
    expect((await change(gateway, bobs, { model: fixture }, "alice")).status).toBe(404);
    expect(await registry(gateway)).toBe(before);

    // Below the level, the CLI of the project refuses a message before it is stored.
    await level("admin");
    expect((await change(gateway, bobs, { model: large }, "bob")).status).toBe(200);
    await level("superadmin");
    const sessionId = "thread:" + bobs.threadId;
    const refused = await gateway.postMessage("bob", "hello", { sessionId, clientSendId: "bob-cli" });
    expect(await refused.json()).toEqual({ error: "Your account can't use local CLI runtimes on this gateway. Ask a superadmin." });
    expect((await gateway.waitForIdle("bob", sessionId)).items).toEqual([]);
    expect(run).not.toHaveBeenCalled();

    // The agent is on the CLI, and the project is not: the person can write.
    await fs.appendFile(path.join(gateway.home, "agents", "pilot", "agent.yaml"), "sdk: echo\n");
    (await import("../config/index.js")).reloadConfig();
    expect((await change(gateway, bobs, { model: fixture }, "bob")).status).toBe(200);
    gateway.script("gateway answer");
    expect((await gateway.send("bob", "hello", { sessionId, clientSendId: "bob-gateway" })).status).toBe(202);
    expect((await gateway.waitForIdle("bob", sessionId)).items.at(-1)).toMatchObject({ role: "assistant", text: "gateway answer" });
    expect(run).not.toHaveBeenCalled();
  } finally {
    await gateway.close();
  }
}, 60_000);

it("reads the list of the CLI again at a save, and checks the thinking level with the runtime", async () => {
  const account = [{ id: "echo-large" }];
  const extension = runtimeFixture(async () => ({ text: "ok" }), {
    listModels: async () => [...account],
    validateAgentConfig: (agent) => agent.thinkLevel === "max"
      ? { valid: false, errors: ["Echo has no max effort."] } : { valid: true, errors: [] },
  });
  const gateway = await startGateway({ additionalAgents: [{ id: "project-lead", model: { provider: "faux", model: "fixture" } }], extraExtensions: [extension] });
  try {
    await gateway.setDurableMode("local", true);
    const project = await create(gateway, "Orchard");
    await models(gateway, "pilot");
    account.push({ id: "echo-new" });
    const added = { provider: "echo", model: "echo-new", runtime: "echo" };
    expect((await change(gateway, project, { model: added })).status).toBe(200);
    const before = await registry(gateway);
    expect((await change(gateway, project, { model: added, thinking: "max" })).status).toBe(400);
    await change(gateway, project, { model: added });
    await gateway.configure("echo-large", "sdk: echo\ntoolDeferral: { enabled: false }");
    const onAgent = await create(gateway, "Kiln");
    expect((await change(gateway, onAgent, { thinking: "max" })).status).toBe(400);
    expect(await registry(gateway)).toContain(before.slice(2, 200));
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses the models and the change for a lead that cannot lead now", async () => {
  const gateway = await startGateway({ additionalAgents: [{ id: "grug", model: { provider: "faux", model: "fixture" } }] });
  try {
    await gateway.setDurableMode("local", true);
    const made = await send(gateway, "POST", "/api/projects", { title: "Orchard", lead: "grug" });
    await fs.appendFile(path.join(gateway.home, "agents", "grug", "agent.yaml"), "extensions: { projects: { enabled: false } }\n");
    (await import("../config/index.js")).reloadConfig();
    const refusal = 'The agent "grug" has Projects turned off. Choose another lead.';
    expect(await models(gateway, "grug")).toEqual({ status: 400, body: { error: refusal } });
    const before = await registry(gateway);
    expect(await change(gateway, made.body, { model: alternate })).toEqual({ status: 400, body: { error: refusal } });
    expect(await registry(gateway)).toBe(before);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives no server path when the change cannot be saved", async () => {
  const gateway = await startGateway();
  const data = path.join(gateway.home, "extensions", "projects");
  try {
    await gateway.setDurableMode("local", true);
    const project = await create(gateway, "Orchard");
    await fs.chmod(data, 0o500);
    const failed = await change(gateway, project, { model: alternate });
    expect(failed).toEqual({ status: 400, body: { error: "Projects cannot save this now. Ask a superadmin for help." } });
  } finally {
    await fs.chmod(data, 0o700);
    await gateway.close();
  }
}, 60_000);
