import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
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

type User = "local" | "alice" | "bob" | "carol" | "dave";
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
async function startGateway({ multiUser = false, dropReports = false, leadYaml = boxed, additionalAgents, agentFolders = [] }: {
  /** Agent folders outside the gateway home. */
  agentFolders?: string[];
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
    extraConfig: { agents: ["$MAGE_HOME/agents/*", ...agentFolders], extensions: {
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

// ALG-1268: the main seam of the issue's "Testing Decisions" (Pom: "the groom result is accepted as written").
// The first account is the superadmin (alice). The others are members.
type Settled = Awaited<ReturnType<typeof startGateway>>;
const put = (gateway: Settled, body: object, user: User = "alice") => gateway.request(user, "/api/admin/projects", {
  method: "PUT", headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify(body),
});
const settings = async (gateway: Settled) => (await gateway.request("alice", "/api/admin/projects")).json() as Promise<Record<string, string>>;
const configFile = (gateway: Settled) => fs.readFile(path.join(gateway.home, "mage.json"), "utf8");

it("lets only a superadmin set who uses Projects and where the folders go, and records it", async () => {
  const elsewhere = await outside();
  await fs.mkdir(path.join(elsewhere, "grug"));
  await fs.writeFile(path.join(elsewhere, "grug", "agent.yaml"),
    "id: grug\nname: Grug\nmodel: { provider: faux, model: fixture }\n");
  const gateway = await startGateway({ multiUser: true, agentFolders: [path.join(elsewhere, "grug")] });
  try {
    expect(await settings(gateway)).toEqual({ use: "admin", chooseFolder: "admin" });
    const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
    getMultiUserRuntime()!.db.prepare("UPDATE user SET role = 'admin' WHERE id = ?").run(gateway.accountId("carol"));
    for (const user of ["bob", "carol"] as const) {
      expect((await gateway.request(user, "/api/admin/projects")).status).toBe(403);
      expect((await put(gateway, { use: "anyone" }, user)).status).toBe(403);
    }

    const root = await outside();
    await fs.writeFile(path.join(root, "file"), "");
    const before = await configFile(gateway);
    const bad: string[] = [gateway.home, path.join(gateway.home, "inside"), path.dirname(gateway.home), path.join(elsewhere, "grug", "work")];
    for (const [index, target] of [gateway.home, path.join(gateway.home, "agents"), path.dirname(gateway.home)].entries()) {
      await fs.symlink(target, path.join(root, "alias" + index));
      bad.push(path.join(root, "alias" + index));
    }
    for (const folder of bad) {
      const response = await put(gateway, { use: "anyone", projectsFolder: folder });
      expect(response.status, folder).toBe(400);
      expect(await response.json()).toEqual({ error: expect.stringContaining("overlaps the data of Mage or the workspace of an agent") });
    }
    for (const [folder, message] of [
      ["projects", "absolute path or start with ~/"],
      [path.join(root, "file"), "is a file"],
      [path.join(root, "file", "below"), "cannot create the folder"],
    ] as const) {
      const response = await put(gateway, { projectsFolder: folder });
      expect(response.status, folder).toBe(400);
      expect(await response.json()).toEqual({ error: expect.stringContaining(message) });
    }
    for (const body of [{}, { use: "everyone" }, { enabled: false }]) expect((await put(gateway, body)).status).toBe(400);
    expect(await configFile(gateway)).toBe(before);
    expect(await exists(path.join(gateway.home, "inside"))).toBe(false);
    expect(await exists(path.join(elsewhere, "grug", "work"))).toBe(false);

    await fs.symlink(root, path.join(elsewhere, "link"));
    const saved = await put(gateway, { use: "anyone", projectsFolder: path.join(elsewhere, "link", "projects") });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const folder = path.join(root, "projects");
    expect(await saved.json()).toEqual({ use: "anyone", chooseFolder: "admin", projectsFolder: folder, projectsFolderShort: folder });
    expect((await fs.stat(folder)).isDirectory()).toBe(true);
    expect(await settings(gateway)).toMatchObject({ use: "anyone", projectsFolder: folder });
    const audit = JSON.stringify(await (await gateway.request("alice", "/api/audit/settings")).json());
    expect(audit).toContain("projects.update");
    expect(audit).toContain(folder);

    vi.stubEnv("HOME", root);
    expect(await (await put(gateway, { projectsFolder: "~/mine" })).json())
      .toMatchObject({ projectsFolder: path.join(root, "mine"), projectsFolderShort: "~/mine" });
  } finally {
    await gateway.close();
  }
}, 120_000);

/** A multi-user gateway where alice saved the given Projects settings. */
async function open(change: Record<string, string>, options: Parameters<typeof startGateway>[0] = {}) {
  const root = await outside();
  const gateway = await startGateway({ multiUser: true, ...options });
  const projects = path.join(root, "projects");
  expect((await put(gateway, { use: "anyone", projectsFolder: projects, ...change })).status).toBe(200);
  const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
  const update = (column: "name" | "role", value: string, user: User) =>
    getMultiUserRuntime()!.db.prepare(`UPDATE user SET ${column} = ? WHERE id = ?`).run(value, gateway.accountId(user));
  update("name", "Maria", "bob");
  update("name", "Maria", "carol");
  await gateway.setDurableMode("carol", true);
  const create = async (user: User, title: string, folder?: string) => {
    const project = await gateway.createProject(title, folder, user);
    return { ...project, user, chat: { user, sessionId: project.sessionId } };
  };
  return { gateway, root, projects, update, create };
}

type Stored = { id: string; projectDir?: string; folderMade?: boolean };
const folderOf = async (home: string, id: string) => (await records(home) as Stored[]).find((record) => record.id === id)!.projectDir!;

it("gives a member who creates a project by title its own folder, and keeps each project apart", async () => {
  const reads: string[] = [];
  const worker = await startWorkerModel((_call, index) => {
    if (index === 0) return { tool: "bash", args: { command: "printf worker > worker.txt" } };
    if (index <= reads.length) return { tool: "read", args: { path: reads[index - 1]! } };
    return "Planted.";
  });
  const { gateway, projects, update, create } = await open({});
  try {
    await worker.configure(gateway.home);
    // A former admin chose a folder below the folder that the name of carol would give.
    update("role", "admin", "dave");
    await gateway.setDurableMode("dave", true);
    const chosen = await create("dave", "Old", path.join(projects, "maria", "old"));
    update("role", "user", "dave");

    const first = await create("bob", "Pricing page!");
    const second = await create("bob", "Pricing page!");
    const other = await create("carol", "Pricing page");
    expect(await folderOf(gateway.home, first.id)).toBe(path.join(projects, "maria-2", "pricing-page"));
    expect(await folderOf(gateway.home, second.id)).toBe(path.join(projects, "maria-2", "pricing-page-2"));
    expect(await folderOf(gateway.home, other.id)).toBe(path.join(projects, "maria-3", "pricing-page"));
    expect((await records(gateway.home) as Stored[]).map((record) => record.folderMade)).toEqual([undefined, true, true, true]);
    update("name", "Maria", "dave");
    const former = await create("dave", "New");
    expect(await folderOf(gateway.home, former.id)).toBe(path.join(projects, "maria-4", "new"));

    for (const [tool, args, chat] of [
      ["project_list", {}, { user: "bob" }],
      ["project_get", {}, first.chat],
      ["project_archive", { project: second.id }, { user: "bob" }],
      ["project_get", { project: chosen.id }, { user: "dave" }],
      ["project_get", { project: other.id }, { user: "bob" }],
    ] as const) {
      const result = await gateway.call(tool, args, chat);
      expect(result.text, tool).not.toContain(path.dirname(projects));
      expect(result.text, tool).not.toContain(gateway.home);
    }
    const write = await gateway.call("write", { path: "lead.txt", content: "lead" }, first.chat);
    expect(write.isError, write.text).toBe(false);
    await gateway.call("write", { path: "secret.txt", content: "kumquat-second" }, second.chat);
    await gateway.call("write", { path: "secret.txt", content: "kumquat-carol" }, other.chat);
    const hidden = ["maria-2/pricing-page-2", "maria-3/pricing-page"].map((folder) => path.join(projects, folder, "secret.txt"));
    expect(await Promise.all(hidden.map((file) => fs.readFile(file, "utf8")))).toEqual(["kumquat-second", "kumquat-carol"]);
    reads.push("/project/lead.txt", ...hidden, "/project/secret.txt", "/project/../pricing-page-2/secret.txt");
    expect((await gateway.call("subagent", startWorker, first.chat)).text).toContain("Planted.");
    expect((await fs.readdir(path.join(projects, "maria-2", "pricing-page"))).sort()).toEqual(["lead.txt", "worker.txt"]);
    // The last message of each later request of the worker is the result of its read.
    const [own, ...others] = worker.calls.slice(2).map((call) => JSON.stringify(call.messages.at(-1)));
    expect(own).toContain("lead");
    expect(others).toHaveLength(4);
    for (const result of others) expect(result).toMatch(/no such file/i);
    expect(JSON.stringify(worker.calls)).not.toContain("kumquat");
    for (const folder of ["maria-2/pricing-page-2", "maria-3/pricing-page"]) {
      const read = await gateway.call("read", { path: path.join(projects, folder, "secret.txt") }, first.chat);
      expect(read, folder).toMatchObject({ isError: true });
    }
    expect((await gateway.call("read", { path: "/project/secret.txt" }, first.chat)).isError).toBe(true);
  } finally {
    await gateway.close();
    await worker.close();
  }
}, 120_000);

it("refuses a member a folder, a lead and a missing Projects folder before anything is created", async () => {
  const { gateway, root, projects } = await open({}, { additionalAgents: [
    { id: "bare", model: { provider: "faux", model: "fixture" }, extraYaml: "toolDeferral: { enabled: false }" },
    { id: "hidden", model: { provider: "faux", model: "fixture" }, extraYaml: boxed },
  ] });
  try {
    const member = { user: "bob" } as const;
    expect((await gateway.request("alice", "/api/admin/forks/hidden/visibility", {
      method: "PATCH", headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify({ public: false }),
    })).status).toBeLessThan(300);
    await fs.symlink(root, path.join(projects, "link"));
    for (const folder of [path.join(root, "own"), `${projects}/x/../../own`, path.join(projects, "link", "own"), path.join(projects, "mine")]) {
      const result = await gateway.call("project_create", { title: "Orchard", lead: "pilot", folder }, member);
      // The gateway refuses the input that the tool does not offer, whatever its value is.
      expect(result).toMatchObject({ isError: true, text: expect.stringContaining("folder: unknown field") });
    }
    for (const [args, message] of [
      [{}, 'The agent "project-lead" has no sandbox'],
      [{ lead: "hidden" }, 'You cannot use the agent "hidden" as lead'],
      [{ lead: "bare" }, "sandbox.enabled and sandbox.durable: true"],
    ] as const) {
      const result = await gateway.call("project_create", { title: "Orchard", ...args }, member);
      expect(result).toMatchObject({ isError: true, text: expect.stringContaining(message) });
    }
    // A folder that a person wrote into mage.json by hand is checked again, and the error has no path.
    const edit = async (projectsFolder?: string) => {
      const file = path.join(gateway.home, "mage.json");
      const config = JSON.parse(await fs.readFile(file, "utf8")) as { extensions: { projects: { projectsFolder?: string } } };
      config.extensions.projects.projectsFolder = projectsFolder;
      await fs.writeFile(file, JSON.stringify(config));
      (await import("../config/index.js")).reloadConfig();
    };
    await edit(path.join(gateway.home, "inside"));
    const unsafe = await gateway.call("project_create", { title: "Orchard", lead: "pilot" }, member);
    expect(unsafe).toMatchObject({ isError: true, text: expect.stringContaining("Ask a superadmin") });
    expect(unsafe.text).not.toContain(gateway.home);
    await edit(undefined);
    const none = await gateway.call("project_create", { title: "Orchard", lead: "pilot" }, member);
    expect(none).toMatchObject({ isError: true, text: expect.stringContaining("Ask a superadmin to set the Projects folder") });

    expect(await fs.readdir(projects)).toEqual(["link"]);
    expect(await exists(path.join(root, "own"))).toBe(false);
    expect(await exists(path.join(gateway.home, "inside"))).toBe(false);
    expect(await records(gateway.home)).toEqual([]);
    expect(gateway.threads).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 120_000);

const rows = async (gateway: Settled, user: User) => {
  const body = await (await gateway.request(user, "/api/me/sidebar-extensions")).json() as { extensions: { id: string; items: { id: string }[] }[] };
  return (body.extensions.find((extension) => extension.id === "projects")?.items ?? []).map((item) => item.id).filter((id) => id !== "all");
};
let refusals = 0;
const refused = async (gateway: Settled, chat: { user: User; sessionId: string }) => {
  const response = await gateway.send(chat.user, "Go.", { sessionId: chat.sessionId, clientSendId: "refused-" + ++refusals });
  return { status: response.status, body: await response.json() as { error: string } };
};

it("stops the lead and its worker at their next call when a member loses Projects during a run", async () => {
  const started: Settled[] = [];
  const worker = await startWorkerModel(async (_call, index) => {
    if (index === 0) expect((await put(started[0]!, { use: "admin" })).status).toBe(200);
    return index === 0 ? { tool: "bash", args: { command: "printf late > late.txt" } } : "Planted.";
  });
  const opened = await open({});
  const { gateway, projects, create } = opened;
  started.push(gateway);
  try {
    await worker.configure(gateway.home);
    const project = await create("bob", "Orchard");
    const folder = path.join(projects, "maria", "orchard");
    const socket = await gateway.socket("bob");
    socket.send({ type: "subscribeStatus" });
    await socket.flush();
    gateway.script({ tool: "subagent", id: "plant", args: startWorker }, "Done.");
    expect((await gateway.send("bob", "Go.", { sessionId: project.sessionId, clientSendId: "plant" })).status).toBe(202);
    await vi.waitFor(async () => expect(await refused(gateway, project.chat)).toMatchObject({ status: 403 }), { timeout: 10_000 });
    // The save of the setting tells each sidebar to read again.
    await vi.waitFor(() => expect(socket.events.map((event) => event.type)).toContain("sidebar_changed"));
    expect(await exists(path.join(folder, "late.txt"))).toBe(false);
    expect(await refused(gateway, project.chat)).toEqual({ status: 403, body: { error: "You cannot use Projects now. Ask an admin for access." } });
    expect(await rows(gateway, "bob")).toEqual([]);
    gateway.script("Noted.");
    expect((await gateway.send("bob", "Status?", { clientSendId: "main" })).status).toBe(202);
    await gateway.waitForIdle("bob");
    expect(gateway.offeredTools(-1).filter((name) => name.startsWith("project_"))).toEqual([]);
    expect(await exists(folder)).toBe(true);
    expect(await records(gateway.home)).toHaveLength(1);

    expect((await put(gateway, { use: "anyone" })).status).toBe(200);
    expect(await rows(gateway, "bob")).toEqual([project.id]);
    const write = await gateway.call("write", { path: "again.txt", content: "again" }, project.chat);
    expect(write.isError, write.text).toBe(false);

    // The same change during a run of the lead: the tool call of its next answer is refused.
    const containers = gateway.sandbox.containers.length;
    const calls = gateway.callCount();
    gateway.script(async () => {
      expect((await put(gateway, { use: "admin" })).status).toBe(200);
      return { tool: "bash", args: { command: "printf quince > quince.txt" } };
    }, "A model request after the change.");
    expect((await gateway.send("bob", "Again.", { sessionId: project.sessionId, clientSendId: "lead-use" })).status).toBe(202);
    await vi.waitFor(async () => expect((await (await gateway.request("bob",
      "/api/agents/pilot/feed?thread=" + project.threadId)).json() as { live?: unknown }).live).toBeFalsy());
    expect((await fs.readdir(folder)).sort()).toEqual(["again.txt"]);
    expect(gateway.sandbox.containers).toHaveLength(containers);
    expect(gateway.callCount()).toBe(calls + 1);
  } finally {
    await gateway.close();
    await worker.close();
  }
}, 120_000);

it("stops a project in a chosen folder, and continues one that Mage made, when an admin becomes a member", async () => {
  const { gateway, root, update, create } = await open({});
  try {
    const made = await create("bob", "Made");
    update("role", "admin", "bob");
    const chosen = await create("bob", "Chosen", path.join(root, "repo"));
    update("role", "user", "bob");
    const refusal = { status: 403, body: { error: "You cannot use the folder of this project now. Ask a superadmin for access." } };
    expect(await refused(gateway, chosen.chat)).toEqual(refusal);
    const write = await gateway.call("write", { path: "made.txt", content: "made" }, made.chat);
    expect(write.isError, write.text).toBe(false);
    expect(await rows(gateway, "bob")).toHaveLength(2);
    // A lead without a sandbox can read the whole server.
    await gateway.configure("fixture", "toolDeferral: { enabled: false }");
    expect(await refused(gateway, made.chat)).toEqual(refusal);
    update("role", "admin", "bob");
    expect((await gateway.send("bob", "Go.", { sessionId: chosen.sessionId, clientSendId: "back" })).status).toBe(202);
  } finally {
    await gateway.close();
  }
}, 120_000);

/** A folder with a git repo that has one file and a remote, as a repo of a person. */
async function repository(root: string) {
  const folder = path.join(root, "repo");
  await fs.mkdir(folder);
  const git = (...args: string[]) => promisify(execFile)("git", ["-C", folder, ...args]);
  await git("init", "--quiet");
  await git("remote", "add", "origin", "https://example.com/orchard.git");
  await fs.writeFile(path.join(folder, "README.md"), "Six quinces.\n");
  return folder;
}

it("lets a person with the folder permission use an existing repo, with and without a sandboxed lead", async () => {
  const { gateway, root, update, create } = await open({}, { additionalAgents: [
    { id: "bare", model: { provider: "faux", model: "fixture" }, extraYaml: "toolDeferral: { enabled: false }" },
  ] });
  try {
    update("role", "admin", "bob");
    const folder = await repository(root);
    const boxedProject = await create("bob", "Boxed", folder);
    expect(boxedProject).toMatchObject({ projectDir: folder, repoUrl: "https://example.com/orchard.git" });
    expect((await gateway.call("read", { path: "README.md" }, boxedProject.chat)).text).toContain("Six quinces.");

    const made = await gateway.call("project_create", { title: "Bare", lead: "bare", folder }, { user: "bob" });
    expect(made.isError, made.text).toBe(false);
    const bare = JSON.parse(made.text) as { threadId: string };
    expect(bare).toMatchObject({ leadAgentId: "bare", projectDir: folder, repoUrl: "https://example.com/orchard.git" });
    gateway.script({ tool: "read", id: "bare-read", args: { path: path.join(folder, "README.md") } }, "Done.");
    expect((await gateway.request("bob", "/api/agents/bare/messages", {
      method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
      body: JSON.stringify({ message: "Read it.", sessionId: "thread:" + bare.threadId, clientSendId: "bare" }),
    })).status).toBe(202);
    const result = () => gateway.requests.at(-1)?.messages.find((item) => item.role === "toolResult" && item.toolCallId === "bare-read");
    await vi.waitFor(() => expect(result()).toMatchObject({ isError: false, content: [{ text: expect.stringContaining("Six quinces.") }] }));
    expect(gateway.prompt(-1)).toContain("Folder: " + folder);
    expect(await fs.readdir(path.join(root, "projects"))).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 120_000);

it("works as before on a single-user gateway that has the three keys", async () => {
  const gateway = await startGateway();
  try {
    const root = await outside();
    const file = path.join(gateway.home, "mage.json");
    const config = JSON.parse(await fs.readFile(file, "utf8")) as { extensions: { projects: object } };
    Object.assign(config.extensions.projects, { use: "off", chooseFolder: "off", projectsFolder: path.join(root, "projects") });
    await fs.writeFile(file, JSON.stringify(config));
    const { reloadConfig, loadConfig } = await import("../config/index.js");
    reloadConfig();
    expect(loadConfig().extensions?.projects).toMatchObject({ use: "off", chooseFolder: "off" });

    const folder = await repository(root);
    const chosen = await gateway.createProject("Orchard", folder);
    expect(chosen.projectDir).toBe(folder);
    expect((await gateway.call("read", { path: "README.md" }, { sessionId: chosen.sessionId })).text).toContain("Six quinces.");
    const bare = await gateway.createProject("Shed");
    expect(bare.projectDir).toBeUndefined();
    expect((await gateway.call("project_list", {})).text).toContain(folder);
    expect(await exists(path.join(root, "projects"))).toBe(false);
  } finally {
    await gateway.close();
  }
}, 120_000);

it("puts no server path into the Open loops of a member", async () => {
  const { gateway, create } = await open({});
  try {
    const project = await create("bob", "Orchard");
    const result = await gateway.call("project_task", {
      action: "add", title: "Read /srv/title", status: "needs_you", note: "See /srv/note.", question: "Keep /srv/question?",
    }, project.chat);
    expect(result.isError, result.text).toBe(false);
    const { items } = await (await gateway.request("bob", "/api/me/open-loops")).json() as { items: { id: string; type: string; text: string }[] };
    const question = items.find((item) => item.type === "question")!;
    const exchange = await (await gateway.request("bob", "/api/me/open-loops/exchange?id=" + question.id)).text();
    expect(exchange).toContain("Task:");
    expect(JSON.stringify(items) + exchange).not.toContain("/srv/");
  } finally {
    await gateway.close();
  }
}, 120_000);
