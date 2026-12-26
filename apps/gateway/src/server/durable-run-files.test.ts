import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { AgentRun, AgentRunDetail } from "@mage/shared";
import { PassThrough, type Readable, type Writable } from "node:stream";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { afterEach, expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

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

/** A container whose /workspace is a folder of the test. */
async function fakeContainer(cwd: string) {
  const serverPath = new URL("../../../../container/agent-runner/src/env-server.ts", import.meta.url).pathname;
  const { serveExecutionEnv }: { serveExecutionEnv(env: ExecutionEnv, input: Readable, output: Writable): Promise<void> } =
    await import(serverPath);
  await fs.mkdir(cwd, { recursive: true });
  const local = (file: string) => file.startsWith("/workspace/") ? path.join(cwd, file.slice("/workspace/".length)) : file;
  class FixtureEnv extends NodeExecutionEnv {
    override openBinaryReader(...[file, options, context]: Parameters<ExecutionEnv["openBinaryReader"]>) {
      return super.openBinaryReader(local(file), options, context);
    }
  }
  const input = new PassThrough(), output = new PassThrough();
  const done = serveExecutionEnv(new FixtureEnv({ cwd }), input, output).finally(() => output.end());
  return { input, output, async close() { input.end(); await done; } };
}

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
let gateway: Gateway | undefined;
afterEach(async () => { await gateway?.close(); gateway = undefined; });

const scout = { id: "scout", model: { provider: "faux", model: "fixture" } };
const ask = (files: string[], more: Record<string, unknown> = {}) =>
  ({ tool: "ask_agent", args: { action: "start", agent: "scout", message: "Check the list.", files, ...more } });

async function start(files: Record<string, string>) {
  gateway = await startDurableTestGateway({ additionalAgents: [scout] });
  const workspace = path.join(gateway.home, "agents", "pilot");
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(workspace, name)), { recursive: true });
    await fs.writeFile(path.join(workspace, name), content);
  }
  return { gateway, workspace };
}

const say = async (running: Gateway, clientSendId: string) => {
  expect((await running.send("local", "Go.", { clientSendId })).status).toBe(202);
  await running.waitForIdle("local");
};

async function toolTexts(running: Gateway, agent: string, tool: string) {
  const { messages } = await (await running.request("local", `/api/agents/${agent}/history?view=full`)).json() as
    { messages: { role: string; toolName?: string; content?: { text?: string }[] }[] };
  return messages.filter((message) => message.role === "toolResult" && message.toolName === tool)
    .map((message) => message.content!.map((part) => part.text).join(""));
}

const runs = async (running: Gateway) =>
  (await (await running.request("local", "/api/agents/pilot/agent-runs")).json() as { items: AgentRun[] }).items;
const detail = async (running: Gateway, id: string) =>
  await (await running.request("local", `/api/agents/pilot/agent-runs/${id}`)).json() as AgentRunDetail;
/** The paths in the file list of a message. */
const listed = (text: string) => [...text.matchAll(/- [\w.-]+ \([\d.]+ [KM]?B\): ([^"\\\n]+)/g)].map((match) => match[1]!);

it("gives each agent its own copies of the request and reply files, and never replaces a file", async () => {
  const { gateway } = await start({ "list.md": "rooms", "old/list.md": "older rooms" });
  let requested: string[] = [];
  gateway.script(
    ask(["list.md", "old/list.md"]),
    async () => {
      const message = JSON.stringify(gateway.requests.at(-1)!.messages);
      requested = listed(message);
      expect(message).toContain("- list.md (5 B): ");
      expect(message).toContain("- list.md (11 B): ");
      await fs.writeFile(path.join(path.dirname(requested[0]!), "result.md"), "all checked");
      return { tool: "send_file", args: { path: path.join(path.dirname(requested[0]!), "result.md") } };
    },
    "Done.",
    "Scout is done.",
  );
  await say(gateway, "one");

  expect(await Promise.all(requested.map((file) => fs.readFile(file, "utf8")))).toEqual(["rooms", "older rooms"]);
  expect(await toolTexts(gateway, "pilot", "ask_agent")).toEqual([expect.stringContaining("result.md")]);
  const [result] = await toolTexts(gateway, "pilot", "ask_agent");
  const { files } = JSON.parse(result!) as { files: { name: string; size: number; path: string }[] };
  expect(files).toEqual([{ name: "result.md", size: 11, path: expect.any(String) }]);
  expect(await fs.readFile(files[0]!.path, "utf8")).toBe("all checked");

  const run = await detail(gateway, (await runs(gateway))[0]!.id);
  expect(run.files).toMatchObject([{ name: "list.md", size: 5, mimeType: "text/markdown" }, { name: "list.md", size: 11 }]);
  expect(run.replyFiles).toMatchObject([{ name: "result.md", size: 11 }]);
  const download = await gateway.request("local", `/api/media/download/${run.replyFiles![0]!.fileId}`);
  expect(await download.text()).toBe("all checked");
}, 60_000);

it("attaches files on resume", async () => {
  const { gateway } = await start({ "list.md": "rooms" });
  let runId = "";
  gateway.script(ask([]), "Which list?", "Ok.");
  await say(gateway, "one");
  runId = (await runs(gateway))[0]!.id;
  gateway.script(
    { tool: "ask_agent", args: { action: "resume", runId, message: "This one.", files: ["list.md"] } },
    async () => {
      const [file] = listed(JSON.stringify(gateway.requests.at(-1)!.messages));
      return `Read: ${await fs.readFile(file!, "utf8")}`;
    },
    "Ok.",
  );
  await say(gateway, "two");
  expect((await toolTexts(gateway, "pilot", "ask_agent")).at(-1)).toContain("Read: rooms");
}, 60_000);

it.each([
  ["a file over the limit", "recording.mp4", "“recording.mp4” is larger than 25 MB, the limit per file. Nothing was sent."],
  ["a type that can't be uploaded", "build.exe", "“build.exe” has a file type that can't be sent. Nothing was sent."],
  ["a missing file", "gone.md", "“gone.md”: File not found. Nothing was sent."],
  ["a secret file", ".env", "“.env”: Secret files cannot be attached. Nothing was sent."],
  ["a path outside the workspace", "../../outside.md",
    "“outside.md”: Attach a file inside your workspace or this conversation's files folder. Copy it there first. Nothing was sent."],
  ["a symlink that points outside", "link.md",
    "“link.md”: Attach a file inside your workspace or this conversation's files folder. Copy it there first. Nothing was sent."],
])("refuses %s, so no run starts and no hop is used", async (_case, requested, error) => {
  const { gateway, workspace } = await start({ "good.md": "fine", ".env": "A=1" });
  await fs.writeFile(path.join(workspace, "recording.mp4"), Buffer.alloc(25 * 1024 * 1024 + 1));
  await fs.writeFile(path.join(workspace, "build.exe"), "x");
  await fs.writeFile(path.join(gateway.home, "outside.md"), "private");
  await fs.symlink(path.join(gateway.home, "outside.md"), path.join(workspace, "link.md"));
  gateway.script(ask(["good.md", requested]), "Noted.");
  await say(gateway, "one");
  expect((await toolTexts(gateway, "pilot", "ask_agent"))[0]).toContain(error);
  expect(await runs(gateway)).toEqual([]);
}, 60_000);

it("deletes its snapshots when the hop limit refuses the call", async () => {
  const { gateway } = await start({ "list.md": "rooms" });
  gateway.script(ask([]), "1", ask([]), "2", ask([]), "3", ask(["list.md"]), "Done.");
  await say(gateway, "one");
  expect((await toolTexts(gateway, "pilot", "ask_agent")).at(-1)).toContain("used all 3 hops");
  expect(await fs.readdir(path.join(gateway.home, "media", "outbound")).catch(() => [])).toEqual([]);
}, 60_000);

it("reads from the sandbox of the caller, and names sandbox paths to a sandboxed agent", async () => {
  const sandbox = "sandbox: { enabled: true, durable: true }\n";
  gateway = await startDurableTestGateway({ extraYaml: sandbox, additionalAgents: [{ ...scout, extraYaml: sandbox }] });
  const container = path.join(gateway.home, "fake-container");
  const pipes = await fakeContainer(container);
  launch.mockReset().mockReturnValue(pipes);
  await fs.writeFile(path.join(gateway.home, "agents", "pilot", "list.md"), "host");
  await fs.writeFile(path.join(container, "list.md"), "sand");
  gateway.script(ask(["list.md"]), "Read.", "Ok.");
  await say(gateway, "one");
  expect(JSON.stringify(gateway.requests.map((request) => request.messages))).toContain("- list.md (4 B): /workspace/files/list.md");
  const run = await detail(gateway, (await runs(gateway))[0]!.id);
  expect(await (await gateway.request("local", `/api/media/download/${run.files![0]!.fileId}`)).text()).toBe("sand");
}, 60_000);

it("never writes through a symlink in the folder of the asked agent", async () => {
  const { gateway } = await start({ "list.md": "rooms" });
  const key = createHash("sha256").update(JSON.stringify(["scout", null, "durable-main"])).digest("hex");
  const folder = path.join(gateway.home, "conversation-files", key);
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(gateway.home, "private.md"), "private");
  await fs.symlink(path.join(gateway.home, "private.md"), path.join(folder, "list.md"));
  gateway.script(ask(["list.md"]), "Read.", "Ok.");
  await say(gateway, "one");
  expect(await fs.readFile(path.join(gateway.home, "private.md"), "utf8")).toBe("private");
  expect(await fs.readFile(path.join(folder, "list-2.md"), "utf8")).toBe("rooms");
}, 60_000);

it.each([
  ["a missing file", "gone.md", "“gone.md”: File not found. Nothing was sent."],
  ["a file over the limit", "recording.mp4", "“recording.mp4” is larger than 25 MB, the limit per file. Nothing was sent."],
  ["a type that can't be uploaded", "build.exe", "“build.exe” has a file type that can't be sent. Nothing was sent."],
])("refuses %s from send_file in an agent run", async (_case, name, error) => {
  const { gateway } = await start({});
  gateway.script(
    ask([]),
    async () => {
      const key = createHash("sha256").update(JSON.stringify(["scout", null, "durable-main"])).digest("hex");
      const folder = path.join(gateway.home, "conversation-files", key);
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(path.join(folder, "recording.mp4"), Buffer.alloc(25 * 1024 * 1024 + 1));
      await fs.writeFile(path.join(folder, "build.exe"), "x");
      return { tool: "send_file", args: { path: path.join(folder, name) } };
    },
    "Done.",
    "Ok.",
  );
  await say(gateway, "one");
  expect(JSON.stringify(gateway.requests.map((request) => request.messages))).toContain(error);
  expect((await detail(gateway, (await runs(gateway))[0]!.id)).replyFiles).toBeUndefined();
}, 60_000);
