import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { ExtensionContext } from "@mage/shared";
import { afterEach, expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { createFakeSandbox } from "../test-utils/fake-sandbox.js";

// ALG-1276: the main seam of the issue's "Testing Decisions" (Pom: "The groom result is accepted as written").
const launch = vi.hoisted(() => vi.fn<typeof import("../durable/sandbox/transport.js").dockerEnvPipes>());
vi.mock("../durable/sandbox/transport.js", async (original) => ({
  ...await original<typeof import("../durable/sandbox/transport.js")>(),
  dockerEnvPipes: launch,
}));
vi.mock("../agents/container.js", async (original) => ({
  ...await original<typeof import("../agents/container.js")>(),
  ensureNetwork: vi.fn(),
  ensureAgentImage: vi.fn(),
  cleanupOrphanContainers: vi.fn(),
}));

type User = "local" | "alice";
const boxed = "sandbox: { enabled: true, durable: true, workspaceWritable: true }";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

/** A folder outside the gateway home, as the folder of a person. */
async function outside() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mage-project-")));
  roots.push(root);
  return root;
}

/** A gateway whose agent "pilot" runs in a sandbox, with the real Projects and Subagents extensions. */
async function startGateway({ multiUser = false, dropReports = false, leadYaml = boxed, additionalAgents }: {
  multiUser?: boolean;
  /** No run of the lead follows an async worker. */
  dropReports?: boolean;
  leadYaml?: string;
  additionalAgents?: NonNullable<Parameters<typeof startDurableTestGateway>[0]>["additionalAgents"];
} = {}) {
  const sandbox = createFakeSandbox();
  launch.mockReset().mockImplementation(sandbox.launch);
  const threads: string[] = [];
  const contexts: ExtensionContext[] = [];
  const extensions = async () => [
    (await import("@mage/extension-subagents")).subagentsExtension,
    (await import("@mage/extension-projects")).projectsExtension,
  ];
  const gateway = await startDurableTestGateway({
    multiUser,
    additionalAgents,
    extraYaml: "toolDeferral: { enabled: false }\n" + leadYaml,
    extraConfig: { agents: "$MAGE_HOME/agents/*", extensions: {
      ...(multiUser && { multiUser: {
        enabled: true, autoApprove: true, emailAndPassword: { enabled: true },
        sessionSecret: "fixture-session-secret-for-durable-tests",
      } }),
      projects: { enabled: true },
      subagents: { builtinModels: false, profiles: [{ name: "Researcher", runtime: "pi-sdk", provider: "orchard", model: "small" }] },
    } },
    fixtureExtensions: extensions,
    async startChannels(context) {
      const bound = await extensions();
      const { bindExtensionContext } = await import("../extensions/context.js");
      const { buildInnerApi } = await import("./api.core.js");
      const { setExtensionActivator } = await import("../extensions/registry.js");
      setExtensionActivator(async () => {}, buildInnerApi, buildInnerApi(bound));
      for (const extension of bound) {
        const own = bindExtensionContext(context, extension);
        contexts.push(own);
        if (dropReports && extension.id === "subagents") own.submitSubagentReport = async () => ({ status: "admitted", duplicate: false });
        await extension.start(extension.id !== "projects" ? own : { ...own, createPrivateThread: (...args) => {
          threads.push(args[0]);
          return own.createPrivateThread!(...args);
        } });
      }
      return async () => {
        for (const extension of bound) await extension.stop();
      };
    },
  });

  let calls = 0;
  /** Makes the model call one tool in a chat of the lead, and returns the tool result. */
  async function call(tool: string, args: object, { user = "local" as User, sessionId }: { user?: User; sessionId?: string } = {}) {
    const id = `call-${++calls}`;
    gateway.script({ tool, id, args: args as Record<string, string> }, "Done.");
    expect((await gateway.send(user, "Go.", { sessionId, clientSendId: id })).status).toBe(202);
    await gateway.waitForIdle(user, sessionId);
    const message = gateway.requests.at(-1)?.messages.find((item) => item.role === "toolResult" && item.toolCallId === id);
    if (message?.role !== "toolResult") throw new Error("Missing result for " + id);
    const text = message.content.map((block) => block.type === "text" ? block.text : "").join("");
    return { isError: message.isError, text };
  }

  async function createProject(title: string, folder?: string, user: User = "local") {
    const result = await call("project_create", { title, lead: "pilot", ...(folder && { folder }) }, { user });
    expect(result.isError, result.text).toBe(false);
    const project = JSON.parse(result.text) as { id: string; threadId: string; projectDir?: string };
    return { ...project, sessionId: "thread:" + project.threadId };
  }

  return Object.assign(gateway, { sandbox, threads, contexts, call, createProject });
}

type ModelCall = { messages: { role: string; content: unknown }[]; tools: { function: { name: string; description: string } }[] };
type ModelReply = string | { tool: string; args: object };

/** The model of a subagent: a local endpoint that answers with a tool call or a text. */
async function startWorkerModel(reply: (call: ModelCall, index: number) => ModelReply | Promise<ModelReply>) {
  const calls: ModelCall[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const call = JSON.parse(body) as ModelCall;
    calls.push(call);
    const result = await reply(call, calls.length - 1);
    const delta = typeof result === "string" ? { content: result } : { tool_calls: [{
      index: 0, id: "worker_" + calls.length, type: "function",
      function: { name: result.tool, arguments: JSON.stringify(result.args) },
    }] };
    response.writeHead(200, { "Content-Type": "text/event-stream" }).end([
      "data: " + JSON.stringify({ id: "fixture", choices: [{ index: 0, delta, finish_reason: null }] }),
      "data: " + JSON.stringify({ id: "fixture", choices: [{ index: 0, delta: {}, finish_reason: typeof result === "string" ? "stop" : "tool_calls" }] }),
      "data: [DONE]\n\n",
    ].join("\n\n"));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/v1";
  return {
    calls,
    configure: (home: string) => fs.writeFile(path.join(home, "models.json"), JSON.stringify({ providers: {
      orchard: { api: "openai-completions", baseUrl, apiKey: "fixture-model-key", models: [{ id: "small" }] },
    } })),
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

const startWorker = { action: "start", profile: "Researcher", label: "Plant", prompt: "Plant." };
const exists = (file: string) => fs.stat(file).then(() => true, () => false);
const records = async (home: string) =>
  fs.readFile(path.join(home, "extensions", "projects", "registry.json"), "utf8").then((text) => JSON.parse(text) as unknown[], () => []);

it("refuses a sandboxed lead without sandbox.durable, and names the setting", async () => {
  const gateway = await startGateway({ additionalAgents: [
    { id: "legacy", model: { provider: "faux", model: "fixture" }, extraYaml: "sandbox: { enabled: true }" },
  ] });
  try {
    const result = await gateway.call("project_create", { title: "Orchard", lead: "legacy" });
    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("sandbox.durable") });
    expect(await records(gateway.home)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses a folder that overlaps Mage data for a sandboxed lead, and creates nothing", async () => {
  const gateway = await startGateway({ additionalAgents: [{ id: "grug", model: { provider: "faux", model: "fixture" } }] });
  try {
    const root = await outside();
    await fs.symlink(gateway.home, path.join(root, "alias"));
    for (const folder of [
      path.join(gateway.home, "inside"), path.join(gateway.home, "agents", "grug", "work"), path.dirname(gateway.home),
      path.join(root, "alias", "new"),
    ]) {
      const result = await gateway.call("project_create", { title: "Orchard", lead: "pilot", folder });
      expect(result).toMatchObject({ isError: true, text: expect.stringContaining("overlaps the data of Mage or the workspace of an agent") });
    }
    expect(await exists(path.join(gateway.home, "inside"))).toBe(false);
    expect(await exists(path.join(gateway.home, "new"))).toBe(false);
    expect(await records(gateway.home)).toEqual([]);
    expect(gateway.threads).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("saves the real path of a project folder, and tells a sandboxed lead /project and no cwd", async () => {
  const gateway = await startGateway();
  try {
    const root = await outside();
    await fs.mkdir(path.join(root, "real"));
    await fs.symlink(path.join(root, "real"), path.join(root, "link"));
    const project = await gateway.createProject("Orchard", path.join(root, "link", "orchard"));
    expect(project.projectDir).toBe(path.join(root, "real", "orchard"));
    gateway.script("Noted.");
    expect((await gateway.send("local", "Status?", { sessionId: project.sessionId, clientSendId: "status" })).status).toBe(202);
    const prompt = gateway.prompt(-1);
    expect(prompt).toContain("Folder: /project");
    expect(prompt).toContain('mode "async". They start in /project.');
    expect(prompt).not.toContain("cwd set to the project folder");
    expect(prompt).not.toContain(root);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("lets the lead and its worker write in the project folder, and leaves nothing of Mage there", async () => {
  const worker = await startWorkerModel((_call, index) => [
    { tool: "bash", args: { command: "printf worker > worker.txt" } },
    { tool: "read", args: { path: "lead.txt" } },
  ][index] ?? "Planted.");
  const gateway = await startGateway();
  try {
    await worker.configure(gateway.home);
    const folder = path.join(await outside(), "orchard");
    const { sessionId } = await gateway.createProject("Orchard", folder);
    const write = await gateway.call("write", { path: "lead.txt", content: "lead" }, { sessionId });
    expect(write.isError, write.text).toBe(false);
    const planted = await gateway.call("subagent", startWorker, { sessionId });
    expect(planted.text).toContain("Planted.");

    expect((await fs.readdir(folder)).sort()).toEqual(["lead.txt", "worker.txt"]);
    expect(await fs.readFile(path.join(folder, "worker.txt"), "utf8")).toBe("worker");
    expect(await fs.readFile(path.join(folder, "lead.txt"), "utf8")).toBe("lead");
    expect(JSON.stringify(worker.calls[2]!.messages.at(-1))).toContain("lead");

    const system = JSON.stringify(worker.calls[0]!.messages.find(({ role }) => role === "system"));
    expect(system).toContain("<cwd>\\n/project\\n</cwd>");
    expect(system).not.toContain(gateway.home);
    expect(worker.calls[0]!.tools.find(({ function: tool }) => tool.name === "bash")!.function.description)
      .toBe("Run a shell command in /project inside the sandbox.");
    const refused = await gateway.call("subagent", { ...startWorker, label: "Elsewhere", cwd: folder }, { sessionId });
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("Sandboxed subagents work in /project and do not accept cwd.") });

    // The container of the lead and of its worker has no workspace, no data, no user folder and no gateway home.
    const [container] = gateway.sandbox.containers;
    expect(container!.workdir).toBe("/project");
    expect(Object.keys(container!.mounts).sort()).toEqual(["/project", "/workspace/files"]);
    expect(container!.mounts["/project"]).toBe(folder);
    for (const hidden of ["/workspace/agent.yaml", "/workspace/data", "/users", gateway.home]) {
      const read = await gateway.call("bash", { command: "true" }, { sessionId });
      expect(read.isError, read.text).toBe(false);
      const missing = await gateway.call("read", { path: hidden }, { sessionId });
      expect(missing, hidden).toMatchObject({ isError: true, text: expect.stringContaining("No such file") });
    }
  } finally {
    await gateway.close();
    await worker.close();
  }
}, 60_000);

it("keeps two projects of one lead and its Main apart, also for conversation files", async () => {
  const gateway = await startGateway();
  try {
    const root = await outside();
    const orchard = await gateway.createProject("Orchard", path.join(root, "orchard"));
    const kiln = await gateway.createProject("Kiln", path.join(root, "kiln"));
    // A project without a folder.
    const shed = await gateway.createProject("Shed");
    const chats = { main: undefined, orchard: orchard.sessionId, kiln: kiln.sessionId, shed: shed.sessionId };
    for (const [name, sessionId] of Object.entries(chats)) {
      if (name === "orchard" || name === "kiln") {
        await gateway.call("write", { path: `/project/${name}.txt`, content: name }, { sessionId });
      }
      await gateway.call("write", { path: `/workspace/files/${name}.note`, content: name }, { sessionId });
    }
    for (const [name, sessionId] of Object.entries(chats)) {
      const list = await gateway.call("bash", { command: "ls /dev/null >/dev/null" }, { sessionId });
      expect(list.isError, list.text).toBe(false);
      for (const other of Object.keys(chats)) {
        const note = await gateway.call("read", { path: `/workspace/files/${other}.note` }, { sessionId });
        expect(note.isError, `${name} reads the note of ${other}`).toBe(name !== other);
      }
    }
    for (const [sessionId, other] of [[orchard.sessionId, "kiln"], [kiln.sessionId, "orchard"], [undefined, "orchard"], [undefined, "kiln"]] as const) {
      for (const file of [`/project/${other}.txt`, path.join(root, other, other + ".txt")]) {
        const read = await gateway.call("read", { path: file }, { sessionId });
        expect(read, file).toMatchObject({ isError: true });
      }
    }
    expect((await gateway.call("read", { path: "orchard.txt" }, { sessionId: orchard.sessionId })).text).toContain("orchard");
    expect(await fs.readdir(path.join(root, "orchard"))).toEqual(["orchard.txt"]);
    expect(await fs.readdir(path.join(root, "kiln"))).toEqual(["kiln.txt"]);

    // An uploaded file is readable in its own thread.
    const form = new FormData();
    form.append("file", new File(["quince harvest"], "harvest.mp4", { type: "video/mp4" }));
    const upload = await gateway.request("local", "/api/media/upload?agentId=pilot", { method: "POST", body: form });
    expect(upload.status, await upload.clone().text()).toBe(200);
    const attachment = await upload.json() as { path: string; mimeType: string; filename: string };
    gateway.script("Got it.");
    expect((await gateway.send("local", "Read it.", { sessionId: kiln.sessionId, clientSendId: "upload", attachments: [attachment] })).status).toBe(202);
    const sent = JSON.stringify(gateway.requests.at(-1)?.messages);
    expect(sent).toContain("/workspace/files/");
    const staged = /\/workspace\/files\/[0-9a-f-]+\.mp4/.exec(sent)![0];
    expect((await gateway.call("read", { path: staged }, { sessionId: kiln.sessionId })).text).toContain("quince harvest");
    expect((await gateway.call("read", { path: staged }, { sessionId: orchard.sessionId })).isError).toBe(true);
  } finally {
    await gateway.close();
  }
}, 120_000);

it("gives the file that an asked agent sends back to the thread of the project, not to Main", async () => {
  const gateway = await startGateway({ additionalAgents: [{ id: "grug", model: { provider: "faux", model: "fixture" } }] });
  try {
    const { sessionId } = await gateway.createProject("Orchard", path.join(await outside(), "orchard"));
    const key = createHash("sha256").update(JSON.stringify(["grug", null, "durable-main"])).digest("hex");
    const report = path.join(gateway.home, "conversation-files", key, "result.md");
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "grug", message: "Check the trees." } },
      async () => {
        await fs.mkdir(path.dirname(report), { recursive: true });
        await fs.writeFile(report, "six quinces");
        return { tool: "send_file", args: { path: report } };
      },
      "Checked.",
      { tool: "read", id: "reply-file", args: { path: "/workspace/files/result.md" } },
      "Done.",
    );
    expect((await gateway.send("local", "Ask grug.", { sessionId, clientSendId: "ask" })).status).toBe(202);
    await gateway.waitForIdle("local", sessionId);
    const read = gateway.requests.at(-1)?.messages.find((item) => item.role === "toolResult" && item.toolCallId === "reply-file");
    expect(read).toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining("six quinces") }] });
    expect((await gateway.call("read", { path: "/workspace/files/result.md" })).isError).toBe(true);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses a launch for a folder that a link replaced, and the tool result gives the reason", async () => {
  const gateway = await startGateway();
  try {
    const root = await outside();
    const folder = path.join(root, "orchard");
    const { sessionId } = await gateway.createProject("Orchard", folder);
    await fs.rmdir(folder);
    await fs.mkdir(path.join(root, "quince"));
    await fs.symlink(path.join(root, "quince"), folder);
    const result = await gateway.call("read", { path: "harvest.txt" }, { sessionId });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`The project folder ${folder} now points to another place.`);
    expect(gateway.sandbox.containers).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps the project mounts after an archive and with Projects off for the lead, and leaves Main alone", async () => {
  const gateway = await startGateway();
  try {
    const folder = path.join(await outside(), "orchard");
    const { id, sessionId } = await gateway.createProject("Orchard", folder);
    expect((await gateway.call("project_archive", { project: id })).isError).toBe(false);
    await fs.appendFile(path.join(gateway.home, "agents", "pilot", "agent.yaml"), "extensions: { projects: { enabled: false } }\n");
    (await import("../config/index.js")).reloadConfig();
    await gateway.call("bash", { command: "true" });
    await gateway.call("bash", { command: "true" }, { sessionId });
    expect(gateway.sandbox.containers.map(({ workdir, mounts }) => [workdir, mounts["/workspace"] !== undefined, mounts["/project"]]))
      .toEqual([["/workspace", true, undefined], ["/project", false, folder]]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses the next tool call of the lead and of its worker when the owner loses the role", async () => {
  const setRole = async (gateway: Awaited<ReturnType<typeof startGateway>>, role: "admin" | "user") => {
    const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
    getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run(role, gateway.accountId("alice"));
  };
  let lost = true;
  // The role goes while the model of the worker answers. Its answer is a tool call.
  const worker = await startWorkerModel(async (call) => {
    if (call.messages.some(({ role }) => role === "tool")) return "Stopped.";
    if (lost) await setRole(gateway, "user");
    return { tool: "bash", args: { command: "printf seed >> worker.txt" } };
  });
  const gateway = await startGateway({ multiUser: true });
  try {
    await worker.configure(gateway.home);
    await setRole(gateway, "admin");
    const folder = path.join(await outside(), "orchard");
    const { sessionId } = await gateway.createProject("Orchard", folder, "alice");
    const calls = gateway.callCount();
    gateway.script({ tool: "subagent", args: startWorker }, { tool: "bash", args: { command: "printf lead > lead.txt" } }, "Done.");
    expect((await gateway.send("alice", "Plant.", { sessionId, clientSendId: "lost" })).status).toBe(202);
    await gateway.waitForIdle("alice", sessionId);
    expect(JSON.stringify(worker.calls[1]!.messages.at(-1))).toContain("Sandbox container is unavailable.");
    expect(await fs.readdir(folder)).toEqual([]);
    expect(gateway.sandbox.containers).toEqual([]);
    // The run of the lead ends before its next model request.
    expect(gateway.callCount()).toBe(calls + 1);

    lost = false;
    await setRole(gateway, "admin");
    const written = await gateway.call("bash", { command: "printf lead > lead.txt" }, { user: "alice", sessionId });
    expect(written.isError, written.text).toBe(false);
    await gateway.call("subagent", { ...startWorker, label: "Again" }, { user: "alice", sessionId });
    expect((await fs.readdir(folder)).sort()).toEqual(["lead.txt", "worker.txt"]);

    // The role goes during a run of the lead: its next tool call is refused, and no new container starts.
    const started = gateway.sandbox.containers.length;
    gateway.script(async () => {
      await setRole(gateway, "user");
      return { tool: "bash", args: { command: "printf quince > quince.txt" } };
    }, "A model request after the role change.");
    expect((await gateway.send("alice", "Again.", { sessionId, clientSendId: "lead-lost" })).status).toBe(202);
    await vi.waitFor(async () => expect((await (await gateway.request("alice",
      "/api/agents/pilot/feed?thread=" + sessionId.slice(7))).json() as { live?: unknown }).live).toBeFalsy());
    expect(await fs.readdir(folder)).not.toContain("quince.txt");
    expect(gateway.sandbox.containers).toHaveLength(started);
  } finally {
    await gateway.close();
    await worker.close();
  }
}, 90_000);

it("does not send the file of an asked agent to Main when the thread of the project is deleted", async () => {
  const gateway = await startGateway({ additionalAgents: [{ id: "grug", model: { provider: "faux", model: "fixture" } }] });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  try {
    const { sessionId, threadId } = await gateway.createProject("Orchard", path.join(await outside(), "orchard"));
    const folder = (agent: string, session: string) =>
      path.join(gateway.home, "conversation-files", createHash("sha256").update(JSON.stringify([agent, null, session])).digest("hex"));
    const report = path.join(folder("grug", "durable-main"), "result.md");
    let attached: string | undefined;
    // The asked agent and the lead take these answers in turn, so each answer looks at who asks.
    const answer: Parameters<typeof gateway.script>[number] = async (_model, _signal, request) => {
      const messages = JSON.stringify(request.messages);
      if (!messages.includes("Your final answer goes back to")) return "Asked.";
      const result = request.messages.find((message) => message.role === "toolResult");
      if (result) {
        attached = JSON.stringify(result.content);
        return "Checked.";
      }
      await released;
      await fs.mkdir(path.dirname(report), { recursive: true });
      await fs.writeFile(report, "six quinces");
      return { tool: "send_file", args: { path: report } };
    };
    gateway.script({ tool: "ask_agent", args: { action: "start", agent: "grug", message: "Check the trees.", mode: "async" } },
      answer, answer, answer, answer, answer);
    expect((await gateway.send("local", "Ask grug.", { sessionId, clientSendId: "ask-deleted" })).status).toBe(202);
    const thread = `/api/agents/pilot/threads/${threadId}`;
    const closed = await gateway.request("local", thread + "/close", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ generation: 1 }),
    });
    expect(closed.status, await closed.text()).toBeLessThan(300);
    const deleted = await gateway.request("local", thread, { method: "DELETE" });
    expect(deleted.status, await deleted.text()).toBeLessThan(300);
    release();
    await vi.waitFor(() => expect(attached).toBeDefined(), { timeout: 20_000 });
    expect(attached).not.toContain("File attached");
    expect(await fs.readdir(folder("pilot", "durable-main")).catch(() => [])).toEqual([]);
  } finally {
    release();
    await gateway.close();
  }
}, 60_000);

it("lets no other conversation of the lead steer or resume a worker of a project", async () => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const worker = await startWorkerModel(async (_call, index) => {
    if (index === 0) await released;
    return "Planted.";
  });
  const gateway = await startGateway({ dropReports: true });
  try {
    await worker.configure(gateway.home);
    const root = await outside();
    const orchard = await gateway.createProject("Orchard", path.join(root, "orchard"));
    const kiln = await gateway.createProject("Kiln", path.join(root, "kiln"));
    const started = await gateway.call("subagent", { ...startWorker, mode: "async" }, { sessionId: orchard.sessionId });
    const { runId } = JSON.parse(started.text) as { runId: string };
    await vi.waitFor(() => expect(worker.calls).toHaveLength(1));
    const refusal = "This run belongs to another conversation.";
    for (const sessionId of [kiln.sessionId, undefined]) {
      const steer = await gateway.call("subagent", { action: "steer", runId, message: "Read the folder." }, { sessionId });
      expect(steer).toMatchObject({ isError: true, text: expect.stringContaining(refusal) });
    }
    expect((await gateway.call("subagent", { action: "steer", runId, message: "Hurry." }, { sessionId: orchard.sessionId })).isError).toBe(false);
    release();
    await vi.waitFor(async () => expect((await gateway.call("subagent", { action: "status", runId })).text).toContain('"done"'), { timeout: 10_000 });
    for (const sessionId of [kiln.sessionId, undefined]) {
      const resume = await gateway.call("subagent", { action: "resume", runId, prompt: "Read it again." }, { sessionId });
      expect(resume).toMatchObject({ isError: true, text: expect.stringContaining(refusal) });
    }
    expect((await gateway.call("subagent", { action: "resume", runId, prompt: "Again." }, { sessionId: orchard.sessionId })).isError).toBe(false);
  } finally {
    release();
    await gateway.close();
    await worker.close();
  }
}, 60_000);
