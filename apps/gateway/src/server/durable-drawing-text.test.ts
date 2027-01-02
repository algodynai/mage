import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { getCurrentTools } from "@earendil-works/pi-ai-durable";
import type { AgentRuntime, ChannelMessageInput, DmChannelInput, ExtensionContext, JobTickInput } from "@mage/shared";
import { drawingText } from "@mage/shared/ui-drawing";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { newProject, request, startGateway as startProjectsGateway } from "../test-utils/projects-gateway.js";
import { runtimeFixture } from "../test-utils/durable-runtime.js";

type Options = NonNullable<Parameters<typeof startDurableTestGateway>[0]>;

const post = (body: object, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const openLoops = async () => [(await import("../durable-mode/open-loops-extension.js")).openLoopsExtension];

const dm: DmChannelInput = {
  agentId: "pilot", owner: "local", surface: "slack", requestId: "slack:T-garden:D-orchard:Ev-1",
  actor: { surface: "slack", team: "T-garden", id: "U-gardener", name: "Morgan" },
  route: { sink: "slack", destination: { channel: "D-orchard" }, ingress: {
    surface: "slack", team: "T-garden", botKey: "pilot", channel: "D-orchard",
  } },
  text: "Check the seedlings.",
};

/** The gateway with Slack channels, and the context that a channel and the scheduler use. */
async function start(options: Options = {}) {
  let ctx!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    ...options,
    drawing: true,
    startChannels(context) {
      ctx = context;
      context.registerChannelOwnerResolver!("slack", () => "local");
      context.registerChannelVerifier?.("slack", () => true);
      context.registerChannelPlaceVerifier?.("slack", () => true);
      context.registerDeliverySink("slack", async () => ({ receipt: "receipt" }));
    },
  });
  /** The prompt of the first model request that a new input causes. */
  async function promptOf(input: () => Promise<unknown>) {
    const index = gateway.callCount();
    gateway.script("Noted.");
    await input();
    await vi.waitFor(() => expect(gateway.callCount()).toBeGreaterThan(index), { timeout: 20_000 });
    return gateway.prompt(index);
  }
  return Object.assign(gateway, { ctx: () => ctx, promptOf });
}

it("tells Main, for a turn from the web and from a paired DM", async () => {
  const gateway = await start();
  try {
    const web = await gateway.promptOf(() => gateway.send("local", "Hello.", { clientSendId: "web" }));
    const paired = await gateway.promptOf(() => gateway.ctx().submitChannelInput!(dm));
    expect(web).toContain(drawingText);
    expect(web).toContain("Draw without being asked when they get the point faster by looking than by reading:");
    expect(web).toContain("Write only text for a yes or no, one fact, a path,");
    expect(paired).toContain(drawingText);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("tells a private thread, also one from a thread of a paired DM", async () => {
  const gateway = await start();
  try {
    const { id } = await (await gateway.request("local", "/api/agents/pilot/threads", post({}))).json() as { id: string };
    expect(await gateway.promptOf(() => gateway.send("local", "Hello.", { sessionId: "thread:" + id, clientSendId: "thread" })))
      .toContain(drawingText);
    const threaded: DmChannelInput = { ...dm, route: { ...dm.route, ingress: { ...dm.route.ingress, thread: "seed-topic" } } };
    expect(await gateway.promptOf(() => gateway.ctx().submitChannelInput!(threaded))).toContain(drawingText);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("drops the text for Main and a room on the next turn when drawing is off", async () => {
  const gateway = await start();
  try {
    expect(await gateway.promptOf(() => gateway.send("local", "Hello.", { clientSendId: "web" }))).toContain("## Drawing");
    const file = path.join(gateway.home, "mage.json");
    await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, "utf8")), drawing: { enabled: false } }));
    // The hot reload of a running gateway does this when the file changes.
    (await import("../config/index.js")).reloadConfig();
    expect(await gateway.promptOf(() => gateway.send("local", "Again.", { clientSendId: "off" }))).not.toContain("## Drawing");
    const prompt = await gateway.promptOf(() => askInRoom(gateway));
    expect(prompt).not.toContain("## Drawing");
    expect(prompt).not.toContain("openui-lang");
  } finally {
    await gateway.close();
  }
}, 60_000);

const tick = { agentId: "pilot", owner: "local", jobId: "orchard", jobName: "Orchard inventory", tickTime: 1_790_000_000_000,
  prompt: "Count the trees.", signal: new AbortController().signal } satisfies JobTickInput;

it.each<[string, JobTickInput]>([["private", tick], ["team", { ...tick, owner: undefined, team: true }]])("tells a %s job of an agent that has Open loops on", async (_name, job) => {
  const gateway = await start({ fixtureExtensions: openLoops, multiUser: job.team === true });
  try {
    expect(await gateway.promptOf(() => gateway.ctx().runJobTick!(job))).toContain(drawingText);
  } finally {
    await gateway.close();
  }
}, 60_000);

it.each([
  ["off for the agent", { fixtureExtensions: openLoops, extraYaml: "extensions: { openLoops: { enabled: false } }" }],
  ["off in the gateway", {}],
] as const)("does not tell a job when Open loops is %s", async (_name, options) => {
  const gateway = await start(options);
  try {
    expect(await gateway.promptOf(() => gateway.ctx().runJobTick!(tick))).not.toContain(drawingText);
    expect(await gateway.promptOf(() => gateway.send("local", "Hello.", { clientSendId: "web" }))).toContain(drawingText);
  } finally {
    await gateway.close();
  }
}, 60_000);

/** A CLI runtime that keeps the prompt of each turn. */
function cliRuntime() {
  const prompts: string[] = [];
  const run = vi.fn<AgentRuntime["run"]>(async ({ host }) => {
    prompts.push((await host.systemPrompt?.())?.text ?? "");
    return { text: "CLI reply." };
  });
  return { prompts, extension: runtimeFixture(run) };
}

/** A room with the agent, and one message that asks it there. */
async function askInRoom(gateway: Awaited<ReturnType<typeof start>>, place: "room" | "thread" = "room") {
  const { id } = await (await gateway.request("local", "/api/chat-projects", post({ name: "Orchard" }))).json() as { id: string };
  const room = "/api/rooms/" + id;
  expect((await gateway.request("local", room + "/agents", post({ agentId: "pilot" }))).ok).toBe(true);
  const path = place === "room" ? room
    : room + "/threads/" + (await (await gateway.request("local", room + "/threads", post({}))).json() as { id: string }).id;
  expect((await gateway.request("local", path + "/messages", post({ clientSendId: "room-ask", message: "@pilot Count the pears." }))).ok).toBe(true);
}

it("tells Main and a room of a CLI runtime", async () => {
  const cli = cliRuntime();
  const gateway = await start({ extraYaml: "sdk: echo\ntoolDeferral: { enabled: false }", fixtureExtensions: [cli.extension] });
  try {
    expect((await gateway.postMessage("local", "Hello.", { clientSendId: "web" })).status).toBe(202);
    await vi.waitFor(() => expect(cli.prompts).toHaveLength(1), { timeout: 20_000 });
    await askInRoom(gateway);
    await vi.waitFor(() => expect(cli.prompts).toHaveLength(2), { timeout: 20_000 });
    expect(cli.prompts[0]).toContain(drawingText);
    expect(cli.prompts[1]).toContain(drawingText);
  } finally {
    await gateway.close();
  }
}, 60_000);

it.each(["pi", "cli"])("keeps the drawing text before the text of the extensions in a project chat (%s)", async (runtime) => {
  const cli = cliRuntime();
  const gateway = await startProjectsGateway({ drawing: true });
  try {
    const project = await newProject(gateway);
    if (runtime === "cli") {
      // Projects loads the extensions from the config again, without the fixture runtime.
      const loaded = (await import("../extensions/registry.js")).getExtensionRuntime();
      loaded.load([...loaded.getLoadedExtensions(), cli.extension]);
      await gateway.configure("fixture", "sdk: echo\ntoolDeferral: { enabled: false }");
    }
    async function promptOfTurn() {
      if (runtime === "pi") {
        await request(gateway, project.sessionId);
        return gateway.prompt(-1);
      }
      const turns = cli.prompts.length;
      await gateway.postMessage("local", "Status?", { sessionId: project.sessionId, clientSendId: "turn-" + turns });
      await vi.waitFor(() => expect(cli.prompts).toHaveLength(turns + 1), { timeout: 20_000 });
      await gateway.waitForIdle("local", project.sessionId);
      return cli.prompts.at(-1)!;
    }
    const before = await promptOfTurn();
    const rules = path.join(gateway.home, "extensions", "projects", project.id, "preferences.md");
    await fs.mkdir(path.dirname(rules), { recursive: true });
    await fs.writeFile(rules, "Keep the pear labels short.\n");
    const after = await promptOfTurn();
    expect(before).not.toContain("Keep the pear labels short.");
    expect(after).toContain("Keep the pear labels short.");
    for (const prompt of [before, after]) {
      expect(prompt).toContain(drawingText);
      expect(prompt.indexOf(drawingText)).toBeLessThan(prompt.indexOf("<project>"));
    }
    // The cache holds up to the end of the drawing text.
    expect(after.slice(0, after.indexOf(drawingText))).toBe(before.slice(0, before.indexOf(drawingText)));
  } finally {
    await gateway.close();
  }
}, 90_000);

const channelInput = (kind: ChannelMessageInput["kind"], overrides: Partial<ChannelMessageInput> = {}, thread?: string): ChannelMessageInput => ({
  kind, agentId: "pilot", surface: "slack", requestId: "slack:T-garden:C-planning:" + kind, mentioned: true,
  message: { id: "orchard-1", timestamp: Date.now() + 1000 },
  actor: { surface: "slack", team: "T-garden", id: "U-morgan", name: "Morgan" },
  route: { sink: "slack", destination: { channel: "C-planning" }, ingress: {
    surface: "slack", team: "T-garden", botKey: "pilot", channel: "C-planning", ...(thread && { thread }),
  } },
  text: "Count the pears.", ...overrides,
});

it.each<[string, (gateway: Awaited<ReturnType<typeof start>>) => Promise<unknown>]>([
  ["a room", (gateway) => askInRoom(gateway)],
  ["a room thread", (gateway) => askInRoom(gateway, "thread")],
  ["a channel thread of a room", async (gateway) => {
    const { id } = await (await gateway.request("local", "/api/chat-projects", post({ name: "Orchard" }))).json() as { id: string };
    const room = "/api/rooms/" + id;
    expect((await gateway.request("local", room + "/agents", post({ agentId: "pilot" }))).ok).toBe(true);
    const binding = await gateway.request("local", room + "/channels", post({ surface: "slack", workspace: "T-garden", channelId: "C-planning" }, "PUT"));
    const { createdAt } = await binding.json() as { createdAt: number };
    await gateway.ctx().submitChannelInput!(channelInput(undefined, { message: { id: "orchard-1", timestamp: createdAt + 1000 } }, "pear-topic"));
  }],
])("tells %s", async (_name, input) => {
  const gateway = await start();
  try {
    const prompt = await gateway.promptOf(() => input(gateway));
    expect(prompt).toContain(drawingText);
    expect(prompt).toContain("In a room, any member can answer. The first answer counts, and the answer mentions you.");
  } finally {
    await gateway.close();
  }
}, 60_000);

it.each<[string, (gateway: Awaited<ReturnType<typeof start>>) => Promise<unknown>]>([
  ["a shared channel", (gateway) => gateway.ctx().submitChannelInput!(channelInput("channel"))],
  ["a group DM", (gateway) => gateway.ctx().submitChannelInput!(channelInput("group"))],
  ["an unpaired DM", (gateway) => gateway.ctx().submitChannelInput!(channelInput("dm", { route: {
    sink: "slack", destination: { channel: "D-U-morgan" }, ingress: { surface: "slack", team: "T-garden", botKey: "pilot", channel: "D-U-morgan" },
  } }))],
  ["a webhook run", (gateway) => gateway.ctx().submitWebhookInput!({ agentId: "pilot", owner: "local", name: "mail", requestId: "one", text: "An email arrived." })],
])("does not tell %s", async (_name, input) => {
  const gateway = await start({ fixtureExtensions: openLoops });
  try {
    const prompt = await gateway.promptOf(() => input(gateway));
    expect(prompt).toContain("Conversation files:");
    expect(prompt).not.toContain(drawingText);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("does not tell a run for another agent", async () => {
  const gateway = await startDurableTestGateway({ drawing: true, additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" } }] });
  try {
    gateway.script({ tool: "ask_agent", args: { action: "start", agent: "scout", message: "Count the pears." } }, "Seven.", "Scout counted seven.");
    expect((await gateway.send("local", "Ask scout.", { clientSendId: "ask" })).status).toBe(202);
    await gateway.waitForIdle("local");
    expect(gateway.prompt(0)).toContain(drawingText);
    expect(gateway.prompt(1)).toContain("You are an AI agent");
    expect(gateway.prompt(1)).not.toContain(drawingText);
  } finally {
    await gateway.close();
  }
}, 60_000);

type ModelCall = { messages: Array<{ role: string; content: unknown }> };

/** An OpenAI server that keeps each request, for a run that does not use the scripted model. */
async function recordingProvider() {
  const calls: ModelCall[] = [];
  const server = createServer(async (incoming, response) => {
    let body = "";
    for await (const chunk of incoming) body += chunk;
    calls.push(JSON.parse(body) as ModelCall);
    response.writeHead(200, { "Content-Type": "text/event-stream" }).end([
      "data: " + JSON.stringify({ id: "fixture", choices: [{ index: 0, delta: { content: "Seven seedlings." }, finish_reason: null }] }),
      "data: " + JSON.stringify({ id: "fixture", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
      "data: [DONE]\n\n",
    ].join("\n\n"));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    calls,
    model: { provider: "orchard", model: "small", apiKey: "fixture-key", baseUrl: "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/v1" },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

it("does not tell a chat of the old runner", async () => {
  const provider = await recordingProvider();
  const gateway = await startDurableTestGateway({ drawing: true, enableDurableMode: false, customModel: provider.model });
  try {
    expect((await gateway.postMessage("local", "Hello.", { clientSendId: "web" })).status).toBeLessThan(300);
    await vi.waitFor(() => expect(provider.calls.length).toBeGreaterThan(0), { timeout: 20_000 });
    const sent = JSON.stringify(provider.calls[0]);
    expect(sent).toContain("Hello.");
    expect(sent).not.toContain("## Drawing");
  } finally {
    await gateway.close();
    await provider.close();
  }
}, 60_000);

it("does not tell a subagent", async () => {
  const provider = await recordingProvider();
  const gateway = await startDurableTestGateway({
    drawing: true,
    extraYaml: "toolDeferral: { enabled: false }",
    extraConfig: { extensions: { subagents: { builtinModels: false, profiles: [{ name: "Researcher", runtime: "pi-sdk", provider: "orchard", model: "small" }] } } },
    fixtureExtensions: async () => [(await import("@mage/extension-subagents")).subagentsExtension],
    async startChannels(context) {
      const { subagentsExtension } = await import("@mage/extension-subagents");
      const { bindExtensionContext } = await import("../extensions/context.js");
      const { buildInnerApi } = await import("./api.core.js");
      const { setExtensionActivator } = await import("../extensions/registry.js");
      setExtensionActivator(async () => {}, buildInnerApi, buildInnerApi([subagentsExtension]));
      await subagentsExtension.start(bindExtensionContext(context, subagentsExtension));
      return () => subagentsExtension.stop();
    },
  });
  try {
    await fs.writeFile(path.join(gateway.home, "models.json"), JSON.stringify({ providers: {
      orchard: { api: "openai-completions", baseUrl: provider.model.baseUrl, apiKey: "fixture-key", models: [{ id: "small" }] },
    } }));
    gateway.script({ tool: "subagent", args: { action: "start", profile: "Researcher", label: "Count", prompt: "Count the pear trees." } }, "Done.", "Noted.");
    expect((await gateway.send("local", "Count with a subagent.", { clientSendId: "sub" })).status).toBe(202);
    await vi.waitFor(() => expect(provider.calls.length).toBeGreaterThan(0), { timeout: 20_000 });
    expect(gateway.prompt(0)).toContain(drawingText);
    const sent = JSON.stringify(provider.calls[0]);
    expect(sent).toContain("Count the pear trees.");
    expect(sent).not.toContain("## Drawing");
  } finally {
    await gateway.close();
    await provider.close();
  }
}, 60_000);

it("says in the tool and the project text where a page goes", async () => {
  const gateway = await startProjectsGateway({ drawing: true });
  try {
    const project = await newProject(gateway);
    await request(gateway, project.sessionId);
    expect(gateway.prompt(-1)).toContain("The text of project_task holds no openui-lang block. Draw a page in this chat when your instructions describe it.");
    const tool = getCurrentTools(gateway.requests.at(-1)!.messages).find(({ name }) => name === "open_loops_post");
    expect(tool?.description).toContain("`context` can hold one openui-lang block when your instructions describe it.");
  } finally {
    await gateway.close();
  }
}, 60_000);
