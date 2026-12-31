import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { getOrThrow, type ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import type { ConversationId } from "@earendil-works/pi-durable";
import { AgentConfigSchema, GatewayConfigSchema } from "@mage/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { updateAgentExtensionConfig } from "../../extensions/agent-config-writer.js";
import { prepareDurableStore } from "../store-path.js";
import { DurableSandboxPool } from "./pool.js";

let home: string;
const pools: DurableSandboxPool[] = [];
const envMask = "type=bind,source=/dev/null,target=/workspace/.env,readonly";

beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "sandbox-pool-")); });
afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
  await rm(home, { recursive: true, force: true });
});

async function fixture(agentId: string, yaml = "") {
  const serverPath = fileURLToPath(new URL("../../../../../container/agent-runner/src/env-server.ts", import.meta.url));
  const { serveExecutionEnv }: { serveExecutionEnv(env: ExecutionEnv, input: Readable, output: Writable): Promise<void> } =
    await import(serverPath);
  const workspace = join(home, "agents", agentId);
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "agent.yaml"), `id: ${agentId}\nname: Pilot\nmodel: { provider: openai, model: fixture }\n${yaml}`);
  const agent = AgentConfigSchema.parse({
    id: agentId, name: "Pilot", workspace,
    model: { provider: "openai", model: "fixture" },
    sandbox: { enabled: true, durable: true, network: "none" },
  });
  const close = vi.fn();
  const launch = vi.fn((_args: string[], name: string) => {
    const input = new PassThrough();
    const output = new PassThrough();
    const done = serveExecutionEnv(new NodeExecutionEnv({ cwd: workspace }), input, output);
    return { input, output, async close() { input.end(); await done; output.end(); close(name); } };
  });
  const pool = new DurableSandboxPool(home, agentId, launch);
  pools.push(pool);
  const config = GatewayConfigSchema.parse({ version: 3, agents: [agent] });
  const environment = (id = 1 as ConversationId, project?: { folder?: string }) => pool.environment(id, agent, config, {
    conversationFiles: join(home, "conversation-files", agentId, String(id)), project,
  });
  return { workspace, environment, launch, close };
}

async function run(env: ReturnType<DurableSandboxPool["environment"]>) {
  expect(getOrThrow(await env.exec("printf ready", undefined, BACKGROUND_CONTEXT)).exitCode).toBe(0);
}

it("replaces a running sandbox with a masked one after the first secret save via a workspace alias", async () => {
  const pilot = await fixture("pilot");
  const alias = join(home, "pilot-alias");
  await symlink(pilot.workspace, alias);
  const first = pilot.environment();
  await run(first);
  expect(pilot.launch.mock.lastCall?.[0]).not.toContain(envMask);

  await updateAgentExtensionConfig(alias, "example", { secrets: { token: "invented-token" } });
  const next = pilot.environment();
  await run(next);

  expect(next.id).not.toBe(first.id);
  expect(pilot.close).toHaveBeenCalledWith(first.id);
  expect(pilot.launch.mock.lastCall?.[0]).toContain(envMask);
});

it("keeps .env masked when settings removes a saved secret", async () => {
  const pilot = await fixture("pilot", "extensions: { example: { token: '$env:EXAMPLE_TOKEN' } }\n");
  await writeFile(join(pilot.workspace, ".env"), "EXAMPLE_TOKEN=invented-token\nKEEP=fixture\n");
  const first = pilot.environment();
  await run(first);

  await updateAgentExtensionConfig(pilot.workspace, "example", { removeSecrets: ["token"] });
  const next = pilot.environment();
  await run(next);

  expect(next.id).not.toBe(first.id);
  expect(pilot.close).toHaveBeenCalledWith(first.id);
  expect(pilot.launch.mock.lastCall?.[0]).toContain(envMask);
});

it("restarts the sandbox if .env was saved before the agent config write failed", async () => {
  const pilot = await fixture("pilot");
  const first = pilot.environment();
  await run(first);

  const agentPath = join(pilot.workspace, "agent.yaml");
  await expect(updateAgentExtensionConfig(pilot.workspace, "example", {
    secrets: { token: "invented-token" },
  }, () => {
    // Let .env be replaced but prevent the later file rename onto agent.yaml.
    rmSync(agentPath);
    mkdirSync(agentPath);
  })).rejects.toMatchObject({ code: "EISDIR" });

  const next = pilot.environment();
  await run(next);
  expect(next.id).not.toBe(first.id);
  expect(pilot.close).toHaveBeenCalledWith(first.id);
  expect(pilot.launch.mock.lastCall?.[0]).toContain(envMask);
});

it("restarts every conversation for the agent whose .env was rewritten", async () => {
  const pilot = await fixture("pilot");
  const other = await fixture("other");
  await writeFile(join(pilot.workspace, ".env"), "EXAMPLE_TOKEN=previous-fixture\n");
  const roomId = 2 as ConversationId;
  const main = pilot.environment();
  const room = pilot.environment(roomId);
  const unrelated = other.environment();
  await Promise.all([run(main), run(room), run(unrelated)]);
  expect(pilot.launch.mock.lastCall?.[0]).toContain(envMask);

  await updateAgentExtensionConfig(pilot.workspace, "example", { secrets: { token: "next-fixture" } });
  const nextMain = pilot.environment();
  const nextRoom = pilot.environment(roomId);
  await Promise.all([run(nextMain), run(nextRoom), run(other.environment())]);

  expect(nextMain.id).not.toBe(main.id);
  expect(nextRoom.id).not.toBe(room.id);
  expect(pilot.close).toHaveBeenCalledWith(main.id);
  expect(pilot.close).toHaveBeenCalledWith(room.id);
  expect(pilot.launch.mock.calls.slice(2)).toHaveLength(2);
  for (const [args] of pilot.launch.mock.calls.slice(2)) expect(args).toContain(envMask);
  expect(other.launch).toHaveBeenCalledTimes(1);
  expect(other.close).not.toHaveBeenCalled();
});

it.each([
  { label: "only the enabled flag changes", patch: { enabled: false } },
  { label: "the removed key is absent from .env", patch: { removeSecrets: ["token"] } },
])("keeps the existing sandbox when $label", async ({ patch }) => {
  const pilot = await fixture("pilot", "extensions: { example: { token: '$env:EXAMPLE_TOKEN' } }\n");
  await writeFile(join(pilot.workspace, ".env"), "KEEP=fixture\n");
  await run(pilot.environment());

  await updateAgentExtensionConfig(pilot.workspace, "example", patch);
  await run(pilot.environment());

  expect(pilot.launch).toHaveBeenCalledTimes(1);
  expect(pilot.close).not.toHaveBeenCalled();
});

it("closes the outer sandbox when an inner agent appears, and keeps the old inner store masked", async () => {
  const outer = await fixture("outer");
  const agent = (id: string, workspace: string) => AgentConfigSchema.parse({
    id, name: id, workspace, model: { provider: "openai", model: "fixture" },
    sandbox: { enabled: true, durable: true, network: "none" },
  });
  const self = agent("outer", outer.workspace);
  const scope = { conversationFiles: join(home, "conversation-files", "outer", "1") };
  const pool = new DurableSandboxPool(home, "outer", outer.launch);
  pools.push(pool);
  const environment = (...inner: ReturnType<typeof agent>[]) =>
    pool.environment(1 as ConversationId, self, GatewayConfigSchema.parse({ version: 3, agents: [self, ...inner] }), scope);
  const mask = (folder: string) => `type=bind,source=${join(realpathSync(home), "run", "durable-sandbox-mask")},target=/workspace/${folder},readonly`;

  const first = environment();
  await run(first);
  expect(outer.launch.mock.lastCall?.[0]).not.toContain(mask("inner/durable"));

  const inner = agent("inner", join(outer.workspace, "inner"));
  await mkdir(inner.workspace, { recursive: true });
  const second = environment(inner);
  await run(second);
  expect(outer.close).toHaveBeenCalledWith(first.id);
  expect(outer.launch.mock.lastCall?.[0]).toContain(mask("inner/durable"));

  // The open host of the inner agent keeps its store until a restart.
  await prepareDurableStore(home, inner);
  const moved = agent("inner", join(outer.workspace, "moved", "inner"));
  await mkdir(moved.workspace, { recursive: true });
  const third = environment(moved);
  await run(third);
  expect(outer.close).toHaveBeenCalledWith(second.id);
  expect(outer.launch.mock.lastCall?.[0]).toContain(mask("inner/durable"));
  expect(outer.launch.mock.lastCall?.[0]).toContain(mask("moved/inner/durable"));
});

it("replaces a project container when another agent gets a workspace in the project folder", async () => {
  const folder = realpathSync.native(await mkdtemp(join(tmpdir(), "sandbox-project-")));
  const serverPath = fileURLToPath(new URL("../../../../../container/agent-runner/src/env-server.ts", import.meta.url));
  const { serveExecutionEnv }: { serveExecutionEnv(env: ExecutionEnv, input: Readable, output: Writable): Promise<void> } =
    await import(serverPath);
  const pool = new DurableSandboxPool(home, "pilot", () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const done = serveExecutionEnv(new NodeExecutionEnv({ cwd: home }), input, output);
    return { input, output, async close() { input.end(); await done; output.end(); } };
  });
  pools.push(pool);
  const agent = (id: string, workspace: string) => AgentConfigSchema.parse({
    id, name: id, workspace, model: { provider: "openai", model: "fixture" }, sandbox: { enabled: true, durable: true },
  });
  try {
    await mkdir(join(home, "agents", "pilot"), { recursive: true });
    const pilot = agent("pilot", join(home, "agents", "pilot"));
    const environment = (other: string) => pool.environment(1 as ConversationId, pilot,
      GatewayConfigSchema.parse({ version: 3, agents: [pilot, agent("grug", other)] }),
      { conversationFiles: join(home, "conversation-files", "thread"), project: { folder } });
    const first = environment(join(home, "agents", "grug"));
    await run(first);
    const second = environment(join(folder, "grug"));
    expect(second).not.toBe(first);
    await expect(second.exec("true", undefined, BACKGROUND_CONTEXT)).resolves.toMatchObject({
      ok: false, error: { message: expect.stringContaining("overlaps the data of Mage") },
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it("replaces the container for a new project scope and starts it in the folder of the project", async () => {
  const pilot = await fixture("pilot");
  const folder = realpathSync.native(await mkdtemp(join(tmpdir(), "sandbox-project-")));
  const workdir = (call: number) => {
    const args = pilot.launch.mock.calls[call]![0];
    return args[args.indexOf("--workdir") + 1];
  };
  try {
    const main = pilot.environment();
    await run(main);
    expect([main.cwd, workdir(0)]).toEqual(["/workspace", "/workspace"]);

    const project = pilot.environment(1 as ConversationId, { folder });
    await run(project);
    expect([project.cwd, workdir(1)]).toEqual(["/project", "/project"]);
    await vi.waitFor(() => expect(pilot.close).toHaveBeenCalledTimes(1));
    expect(pilot.environment(1 as ConversationId, { folder })).toBe(project);

    const bare = pilot.environment(1 as ConversationId, {});
    await run(bare);
    expect([bare.cwd, workdir(2)]).toEqual(["/workspace/files", "/workspace/files"]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
