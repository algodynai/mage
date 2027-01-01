import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubDesktopTestEnv } from "../test-utils/desktop-test-env.js";
import { writeTestV3Config } from "../test-utils/v3-config.js";

// Public HTTP and files-on-disk seam from the Testing Decisions of ALG-1155 (approved by Pom on the issue).
const features = "/api/admin/features";
let root: string;
let home: string;
let file: string;
let origin: string;
const closers: (() => void | Promise<void>)[] = [];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "features-"));
  home = path.join(root, "mage");
  stubDesktopTestEnv(root, home);
  file = path.join(home, "mage.json");
});

const servers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await stopGateway();
  for (const close of servers.splice(0)) await close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

/** A real gateway with the extension activator and the config hot reload. */
async function startGateway() {
  vi.resetModules();
  const config = await import("../config/index.js");
  const { resolveStartupConfig } = await import("../config/validate.js");
  const registry = await import("../extensions/registry.js");
  const { createExtensionContext, bindExtensionContext } = await import("../extensions/context.js");
  const { startGatewayHotReload } = await import("../config/hot-reload.js");
  const { buildInnerApi } = await import("./api.core.js");
  const initial = await resolveStartupConfig(config.loadConfig());
  config.setLoadedConfig(initial);
  const extensions = await registry.loadExtensions(initial);
  const context = createExtensionContext(initial);
  for (const extension of extensions) await extension.start(bindExtensionContext(context, extension));
  closers.push(registry.stopCurrentExtensions);
  registry.setExtensionActivator(
    async (extension) => { await extension.start(bindExtensionContext(context, extension)); },
    buildInnerApi, buildInnerApi(extensions));
  const reload = startGatewayHotReload(initial, { intervalMs: 100 });
  closers.push(() => clearInterval(reload));
  const signals = ["SIGTERM", "SIGINT"] as const;
  const previous = signals.map((signal) => process.listeners(signal));
  const { startServer } = await import("./index.js");
  const server = startServer(0, "127.0.0.1");
  closers.push(async () => {
    signals.forEach((signal, index) => {
      for (const listener of process.listeners(signal)) {
        if (!previous[index].includes(listener)) process.off(signal, listener);
      }
    });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  if (!server.listening) await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function stopGateway() {
  for (const close of closers.splice(0).reverse()) await close();
}

function request(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  return fetch(origin + url, {
    method,
    headers: { connection: "close", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const get = async (url: string) => (await request("GET", url)).json();
const toggle = (id: string, enabled: boolean) => request("PUT", `${features}/${id}`, { enabled });
const readConfig = async () => JSON.parse(await fs.readFile(file, "utf8"));
const capabilities = async () => Object.keys((await get("/api/capabilities")).extensions);

const hour = 3_600_000;
function job(id: string, agentId: string, schedule: object, enabled = true) {
  return { id, name: id, agentId, enabled, schedule, payload: { message: "hi" }, createdAt: "2026-01-01T00:00:00.000Z", state: {} };
}
async function writeJobs(agentId: string, jobs: object[]) {
  const dir = path.join(home, "agents", agentId);
  const { getAgentJobsPath } = await import("@mage/extension-scheduler");
  const jobsPath = getAgentJobsPath(dir);
  await fs.mkdir(path.dirname(jobsPath), { recursive: true });
  await fs.writeFile(jobsPath, JSON.stringify({ version: 1, jobs }));
  return jobsPath;
}

it("lists each feature with the enabled jobs and their agents", async () => {
  const later = { runAt: new Date(Date.now() + hour).toISOString() };
  await writeTestV3Config(home, { agents: [{ id: "a" }, { id: "b" }, { id: "c" }] });
  await writeJobs("a", [job("1", "a", later), job("2", "a", later)]);
  await writeJobs("b", [job("3", "b", later), job("4", "b", later, false)]);
  await writeJobs("c", [job("5", "c", later, false)]);
  await startGateway();

  const response = await request("GET", features);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ scheduler: { state: "on", jobs: 3, agents: 2 }, subagents: { state: "on" },
    agentConversations: { state: "on" }, projects: { state: "off", projects: 0, naturalConversations: false },
    orchestrator: { state: "needs_setup", projects: 0, settings: { projects: [], concurrency: 3 } },
    langfuse: { state: "needs_setup", host: "cloud.langfuse.com", settings: { secretKeySet: false, baseUrl: "https://cloud.langfuse.com", locked: [] } },
    multiUser: { state: "off", hasSuperadmin: false, linkedGateways: [], cliAgents: false, googleRedirectUrl: redirectUrl() } });
}, 30_000);

it("saves each switch, applies it without a restart and keeps it after one", async () => {
  await writeTestV3Config(home, {
    extensions: { scheduler: { jobTimeoutMs: 1000, mine: { keep: true } }, subagents: { maxActiveRuns: 2, mine: 1 } },
    extraConfig: { unknownRoot: "stays" },
  });
  await startGateway();
  expect(await capabilities()).toEqual(expect.arrayContaining(["scheduler", "subagents"]));

  const schedulerOff = await toggle("scheduler", false);
  expect(schedulerOff.status).toBe(200);
  expect(await schedulerOff.json()).toEqual({ state: "off", jobs: 0, agents: 0 });
  const subagentsOff = await toggle("subagents", false);
  expect(subagentsOff.status).toBe(200);
  expect(await subagentsOff.json()).toEqual({ state: "off" });

  const saved = await readConfig();
  expect(saved.unknownRoot).toBe("stays");
  expect(saved.extensions).toEqual({
    scheduler: { jobTimeoutMs: 1000, mine: { keep: true }, enabled: false },
    subagents: { maxActiveRuns: 2, mine: 1, enabled: false },
  });
  // The scheduler stays loaded while it is off.
  expect(await capabilities()).toContain("scheduler");
  expect(await capabilities()).not.toContain("subagents");
  expect((await request("GET", "/api/subagents")).status).toBe(404);

  await stopGateway();
  await startGateway();
  expect(await get(features)).toEqual({ scheduler: { state: "off", jobs: 0, agents: 0 }, subagents: { state: "off" }, agentConversations: { state: "on" },
    projects: { state: "off", projects: 0, naturalConversations: false }, orchestrator: { state: "needs_setup", projects: 0, settings: { projects: [], concurrency: 3 } }, langfuse: expect.objectContaining({ state: "needs_setup" }),
    multiUser: expect.objectContaining({ state: "off" }) });
  expect(await capabilities()).not.toContain("subagents");

  expect((await toggle("subagents", true)).status).toBe(200);
  expect((await readConfig()).extensions.subagents).toEqual({ maxActiveRuns: 2, mine: 1, enabled: true });
  expect(await capabilities()).toContain("subagents");
  expect((await request("GET", "/api/subagents")).status).toBe(200);
}, 30_000);

// ALG-1158: the seams are in its Testing Decisions (HTTP, files on disk), approved by Pom on the issue.
it("turns Agent Conversations off and on without a restart, keeps the hop limit and survives a restart", async () => {
  await writeTestV3Config(home, { extraConfig: { agentConversations: { hopLimit: 7 } } });
  await startGateway();
  const state = async () => (await get(features)).agentConversations;
  expect(await state()).toEqual({ state: "on" });
  expect(await capabilities()).toContain("agentConversations");

  const off = await toggle("agentConversations", false);
  expect(off.status).toBe(200);
  expect(await off.json()).toEqual({ state: "off" });
  expect((await readConfig()).agentConversations).toEqual({ enabled: false, hopLimit: 7 });
  expect((await readConfig()).extensions?.agentConversations).toBeUndefined();
  expect(await capabilities()).not.toContain("agentConversations");

  await stopGateway();
  await startGateway();
  expect(await state()).toEqual({ state: "off" });
  expect(await capabilities()).not.toContain("agentConversations");

  expect(await (await toggle("agentConversations", true)).json()).toEqual({ state: "on" });
  expect((await readConfig()).agentConversations).toEqual({ enabled: true, hopLimit: 7 });
  expect(await capabilities()).toContain("agentConversations");

  expect((await request("PUT", features + "/agentConversations", { enabled: "no" })).status).toBe(400);
  expect((await request("PUT", features + "/agentConversations", { enabled: false }, { Origin: "https://evil.example" })).status).toBe(403);
  const { listSettingsChanges } = await import("../audit/store.js");
  expect(listSettingsChanges().entries.map(({ action, targetId, changes }) => ({ action, targetId, changes }))).toEqual(
    [true, false].map((after) => ({ action: "features.update", targetId: "agentConversations",
      changes: [{ field: "enabled", before: !after, after }] })));
}, 30_000);

it("treats a hand edit of the Agent Conversations setting like the switch", async () => {
  await writeTestV3Config(home);
  await startGateway();
  const config = await readConfig();
  await fs.writeFile(file, JSON.stringify({ ...config, agentConversations: { enabled: false } }));
  await vi.waitFor(async () => expect(await capabilities()).not.toContain("agentConversations"), { timeout: 6000 });
  expect((await get(features)).agentConversations).toEqual({ state: "off" });
}, 30_000);

it("changes Projects without a restart, keeps the registry and settings, and signals the sidebar", async () => {
  const settings = { use: "anyone", chooseFolder: "anyone", projectsFolder: root, mine: { keep: true } };
  await writeTestV3Config(home, { extensions: { projects: settings } });
  const dir = path.join(home, "extensions", "projects");
  const registry = path.join(dir, "registry.json");
  await fs.mkdir(dir, { recursive: true });
  const records = JSON.stringify([
    { id: "one", title: "One", owner: "local", status: "active", leadAgentId: "pilot", threadId: "one" },
    { id: "two", title: "Two", owner: "another", status: "active", leadAgentId: "pilot", threadId: "two" },
    { id: "three", title: "Three", owner: "local", status: "archived", leadAgentId: "pilot", threadId: "three" },
  ]);
  await fs.writeFile(registry, records);
  await startGateway();
  const state = async () => (await get(features)).projects;
  const sidebar = async () => (await get("/api/me/sidebar-extensions")).extensions.find(({ id }: { id: string }) => id === "projects");
  expect(await state()).toEqual({ state: "off", projects: 2, naturalConversations: false });
  expect(await sidebar()).toBeUndefined();
  expect((await request("PUT", "/api/me/durable-mode", { enabled: true })).status).toBe(200);
  const { onSidebarChanged } = await import("../extensions/sidebar.js");
  const signal = vi.fn();
  closers.push(onSidebarChanged(signal));

  for (const enabled of [true, false, true]) {
    const response = await toggle("projects", enabled);
    expect(response.status).toBe(200);
    const expected = { state: enabled ? "on" : "off", projects: 2, naturalConversations: true };
    expect(await response.json()).toEqual(expected);
    expect(await state()).toEqual(expected);
    expect((await readConfig()).extensions.projects).toEqual({ ...settings, enabled });
    expect((await capabilities()).includes("projects")).toBe(enabled);
    if (enabled) expect(await sidebar()).toMatchObject({ newProject: true });
    else expect(await sidebar()).toBeUndefined();
    expect(await fs.readFile(registry, "utf8")).toBe(records);
  }
  expect(signal.mock.calls).toEqual([[undefined], [undefined], [undefined]]);
  signal.mockClear();
  expect((await toggle("projects", true)).status).toBe(200);
  expect((await toggle("subagents", false)).status).toBe(200);

  const broken = JSON.stringify({ ...await readConfig(), gateway: { port: "not-a-port" } });
  await fs.writeFile(file, broken);
  expect((await toggle("projects", false)).status).toBe(500);
  expect(await fs.readFile(file, "utf8")).toBe(broken);
  expect(signal).not.toHaveBeenCalled();
}, 30_000);

it("uses zero for a missing or unreadable Projects registry without changing the files", async () => {
  await writeTestV3Config(home);
  await startGateway();
  const dir = path.join(home, "extensions", "projects");
  const expected = { state: "off", projects: 0, naturalConversations: false };
  expect((await get(features)).projects).toEqual(expected);
  await expect(fs.stat(dir)).rejects.toMatchObject({ code: "ENOENT" });

  await fs.mkdir(dir, { recursive: true });
  const registry = path.join(dir, "registry.json");
  await fs.writeFile(registry, "{");
  const logged = gatewayLog();
  expect((await get(features)).projects).toEqual(expected);
  expect(logged.find((line) => line.includes("Cannot read the Projects registry."))).toMatch(/reason.*JSON/);
  expect(await fs.readFile(registry, "utf8")).toBe("{");
}, 30_000);

it("reads and saves Projects when the Natural conversations file is damaged", async () => {
  await writeTestV3Config(home);
  await startGateway();
  const mode = path.join(home, "durable-mode.json");
  await fs.writeFile(mode, "{");
  const logged = gatewayLog();

  const before = await request("GET", features);
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({
    subagents: { state: "on" },
    projects: { state: "off", projects: 0, naturalConversations: false },
  });
  const saved = await toggle("projects", true);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ state: "on", projects: 0, naturalConversations: false });
  expect((await readConfig()).extensions.projects.enabled).toBe(true);
  expect(await fs.readFile(mode, "utf8")).toBe("{");
  const warnings = logged.filter((line) => line.includes("Cannot read the Natural conversations setting."));
  expect(warnings).toHaveLength(2);
  for (const warning of warnings) expect(warning).toMatch(/reason.*JSON/);
}, 30_000);

it("refuses a wrong body, an unknown feature and another origin, and audits each change once", async () => {
  await writeTestV3Config(home);
  await startGateway();
  const before = await fs.readFile(file, "utf8");

  for (const body of [{}, { enabled: "no" }, undefined]) {
    const response = await request("PUT", features + "/scheduler", body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_body" });
  }
  expect((await toggle("tracing", true)).status).toBe(404);
  expect((await toggle("toString", true)).status).toBe(404);
  expect((await request("PUT", features + "/scheduler", { enabled: false }, { Origin: "https://evil.example" })).status).toBe(403);
  expect(await fs.readFile(file, "utf8")).toBe(before);

  const { listSettingsChanges } = await import("../audit/store.js");
  expect(await (await toggle("scheduler", true)).json()).toMatchObject({ state: "on" });
  expect.soft(listSettingsChanges().entries).toEqual([]);

  await toggle("scheduler", false);
  expect(await (await toggle("scheduler", false)).json()).toMatchObject({ state: "off" });
  await toggle("subagents", false);
  expect(listSettingsChanges().entries.map(({ action, targetType, targetId, actorUserId, changes }) =>
    ({ action, targetType, targetId, actorUserId, changes })).sort((a, b) => a.targetId!.localeCompare(b.targetId!))).toEqual(
    ["scheduler", "subagents"].map((targetId) => ({ action: "features.update", targetType: "feature", targetId,
      actorUserId: "local", changes: [{ field: "enabled", before: true, after: false }] })));
}, 30_000);

it("restores mage.json and gives the reason when the reload fails", async () => {
  await writeTestV3Config(home);
  await startGateway();
  // A hand edit that the gateway cannot load. The reload after the save fails on it.
  const broken = JSON.stringify({ ...await readConfig(), gateway: { port: "not-a-port" } }, null, 2);
  await fs.writeFile(file, broken);

  const response = await toggle("scheduler", false);
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: "apply_failed", message: expect.stringContaining("port") });
  expect(await fs.readFile(file, "utf8")).toBe(broken);
  const { listSettingsChanges } = await import("../audit/store.js");
  expect(listSettingsChanges().entries).toEqual([]);
}, 30_000);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Script jobs write their id, so the file shows each run. */
async function scriptJobs(jobs: { id: string; schedule: object }[]) {
  const dir = path.join(home, "agents", "a");
  await writeJobs("a", jobs.map(({ id, schedule }) => ({
    ...job(id, "a", schedule), payload: { script: `${id}.sh`, noAgent: true, quietOutput: true },
  })));
  for (const { id } of jobs) await fs.writeFile(path.join(dir, `${id}.sh`), `#!/bin/sh\necho ${id} >> runs.log\n`, { mode: 0o755 });
  return async (id: string) => (await fs.readFile(path.join(dir, "runs.log"), "utf8").catch(() => ""))
    .split("\n").filter((line) => line === id).length;
}

const everySecond = { cron: "* * * * * *", tz: "UTC" };
const at = (ms: number) => ({ runAt: new Date(Date.now() + ms).toISOString() });
const jobEnabled = async (id: string) =>
  ((await get("/api/schedules?agentId=a")) as { id: string; enabled: boolean }[]).find((item) => item.id === id)?.enabled;

async function heartbeats() {
  const { onHeartbeatEvent } = await import("@mage/extension-heartbeat");
  let count = 0;
  closers.push(onHeartbeatEvent(() => { count += 1; }));
  return () => count;
}

it("stops and resumes jobs and heartbeats at once, also when the gateway started with them off", async () => {
  await writeTestV3Config(home, {
    agents: [{ id: "a", extraYaml: "heartbeat:\n  every: 1s" }],
    extensions: { scheduler: { enabled: false } },
  });
  const runs = await scriptJobs([
    { id: "tick", schedule: everySecond }, { id: "old", schedule: at(-hour) }, { id: "future", schedule: at(5000) },
  ]);
  await startGateway();
  const beats = await heartbeats();
  await sleep(1200);
  expect([await runs("tick"), beats()]).toEqual([0, 0]);

  expect((await toggle("scheduler", true)).status).toBe(200);
  await vi.waitFor(async () => {
    expect(await runs("tick")).toBeGreaterThan(0);
    expect(await runs("future")).toBe(1);
    expect(beats()).toBeGreaterThan(0);
  }, { timeout: 6000 });
  expect(await runs("old")).toBe(0);
  expect(await jobEnabled("old")).toBe(false);

  expect((await toggle("scheduler", false)).status).toBe(200);
  await sleep(300); // A run that started before the switch finishes.
  const stopped = [await runs("tick"), beats()];
  const missed = await (await request("POST", "/api/schedules", {
    agentId: "a", name: "missed", schedule: at(500), payload: { script: "old.sh", noAgent: true },
  })).json() as { id: string };
  await sleep(2200);
  expect([await runs("tick"), beats()]).toEqual(stopped);

  expect((await toggle("scheduler", true)).status).toBe(200);
  await vi.waitFor(async () => {
    expect(await runs("tick")).toBeGreaterThan(stopped[0]);
    expect(beats()).toBeGreaterThan(stopped[1]);
  }, { timeout: 4000 });
  expect(await runs("old")).toBe(0);
  expect(await jobEnabled(missed.id)).toBe(false);
}, 40_000);

it("treats a hand edit of mage.json like the switch", async () => {
  await writeTestV3Config(home, { agents: [{ id: "a" }], extensions: { scheduler: { enabled: false } } });
  const runs = await scriptJobs([{ id: "old", schedule: at(-hour) }, { id: "future", schedule: at(2000) }]);
  await startGateway();

  const config = await readConfig();
  config.extensions.scheduler.enabled = true;
  await fs.writeFile(file, JSON.stringify(config));

  await vi.waitFor(async () => expect(await runs("future")).toBe(1), { timeout: 6000 });
  expect(await runs("old")).toBe(0);
  expect(await jobEnabled("old")).toBe(false);
}, 30_000);

it("keeps both changes of two writes at once, and runs a job on Run now while off", async () => {
  await writeTestV3Config(home, { agents: [{ id: "a" }] });
  const runs = await scriptJobs([{ id: "manual", schedule: at(hour) }]);
  await startGateway();

  const responses = await Promise.all([toggle("scheduler", false), toggle("subagents", false)]);
  expect(responses.map((response) => response.status)).toEqual([200, 200]);
  expect((await readConfig()).extensions).toEqual({ scheduler: { enabled: false }, subagents: { enabled: false } });

  expect((await request("POST", "/api/schedules/a/manual/run")).status).toBeLessThan(300);
  await vi.waitFor(async () => expect(await runs("manual")).toBe(1), { timeout: 4000 });
}, 30_000);

it("stays off when the old one-time jobs cannot be turned off, and marks the first start when it goes on", async () => {
  await writeTestV3Config(home, { agents: [{ id: "a" }], extensions: { scheduler: { enabled: false } } });
  const runs = await scriptJobs([{ id: "old", schedule: at(-hour) }]);
  await startGateway();
  const cron = path.join(home, "agents", "a", "cron");
  const before = await fs.readFile(file, "utf8");
  const marker = path.join(home, "scheduler-state.json");

  await fs.chmod(cron, 0o555);
  const refused = await toggle("scheduler", true);
  await fs.chmod(cron, 0o755);
  expect(refused.status).toBe(500);
  expect(await refused.json()).toEqual({ error: "apply_failed", message: expect.stringContaining("one-shot") });
  expect(await fs.readFile(file, "utf8")).toBe(before);
  await sleep(500);
  expect(await runs("old")).toBe(0);
  await expect(fs.access(marker)).rejects.toThrow();

  expect((await toggle("scheduler", true)).status).toBe(200);
  await expect(fs.access(marker)).resolves.toBeUndefined();
}, 30_000);

it("starts no old job after a hand edit that could not turn the old one-time jobs off", async () => {
  // With the key, the first start keeps the past one-time jobs.
  await writeTestV3Config(home, { agents: [{ id: "a" }], extensions: { scheduler: { enabled: true } } });
  const runs = await scriptJobs([{ id: "old", schedule: at(5000) }]);
  await startGateway();
  expect((await toggle("scheduler", false)).status).toBe(200);
  await sleep(5000); // The time of the job passes while the scheduler is off.
  const cron = path.join(home, "agents", "a", "cron");

  await fs.chmod(cron, 0o555);
  const config = await readConfig();
  config.extensions.scheduler.enabled = true;
  await fs.writeFile(file, JSON.stringify(config));
  await sleep(800); // The hot reload runs, and cannot save the jobs.
  await fs.chmod(cron, 0o755);
  // A new job arms the timer again.
  expect((await request("POST", "/api/schedules", {
    agentId: "a", name: "new", schedule: at(hour), payload: { script: "old.sh", noAgent: true },
  })).status).toBeLessThan(300);
  await sleep(800);
  expect(await runs("old")).toBe(0);
}, 30_000);

/** A project folder whose tracker points to a closed port, so no call leaves the machine. */
async function projectFolder(name: string, slug = name) {
  const dir = path.join(root, "projects", name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "WORKFLOW.md"), `---
tracker:
  kind: linear
  api_key: test-key
  endpoint: http://127.0.0.1:9/graphql
  project_slug: ${slug}
---
Do {{issue.identifier}}
`);
  return dir;
}
const orchestrator = (body: unknown) => request("PUT", `${features}/orchestrator`, body);

it("sets up and switches the orchestrator, keeps its settings and the other keys", async () => {
  await writeTestV3Config(home, { extraConfig: { unknownRoot: "stays" } });
  const alpha = await projectFolder("alpha");
  await startGateway();
  expect((await get(features) as { orchestrator: unknown }).orchestrator)
    .toEqual({ state: "needs_setup", projects: 0, settings: { projects: [], concurrency: 3 } });
  const refused = await orchestrator({ enabled: true });
  expect([refused.status, await refused.json()]).toEqual([400, { error: "needs_setup" }]);

  const saved = await orchestrator({ settings: { projects: [` ${alpha} `, ""], concurrency: 5 } });
  expect([saved.status, await saved.json()])
    .toEqual([200, { state: "off", projects: 1, settings: { projects: [alpha], concurrency: 5 } }]);
  expect((await readConfig()).extensions.orchestrator).toEqual({ projects: [alpha], concurrency: { global: 5 }, enabled: false });
  expect(await capabilities()).not.toContain("orchestrator");

  const config = await readConfig();
  config.extensions.orchestrator.notifyChannel = "ops";
  config.extensions.orchestrator.concurrency.mine = 1;
  await fs.writeFile(file, JSON.stringify(config));
  const on = await orchestrator({ enabled: true, settings: { projects: [] } });
  expect([on.status, await on.json()])
    .toEqual([200, { state: "on", projects: 1, settings: { projects: [alpha], concurrency: 5 } }]);
  expect(await capabilities()).toContain("orchestrator");
  expect(await get("/api/orchestrator/projects")).toMatchObject({ items: [{ id: "alpha", path: alpha }] });

  await stopGateway();
  await startGateway();
  expect((await get(features) as { orchestrator: { state: string } }).orchestrator.state).toBe("on");

  const off = await orchestrator({ enabled: false });
  expect(await off.json()).toEqual({ state: "off", projects: 1, settings: { projects: [alpha], concurrency: 5 } });
  expect(await capabilities()).not.toContain("orchestrator");
  const after = await readConfig();
  expect(after.unknownRoot).toBe("stays");
  expect(after.extensions.orchestrator).toEqual({ projects: [alpha], concurrency: { global: 5, mine: 1 }, notifyChannel: "ops", enabled: false });
}, 30_000);

it("refuses a bad orchestrator body or folder by name and leaves mage.json", async () => {
  await writeTestV3Config(home);
  const alpha = await projectFolder("alpha");
  const twin = await projectFolder("twin", "alpha");
  const broken = await projectFolder("broken");
  await fs.writeFile(path.join(broken, "WORKFLOW.md"), "no frontmatter");
  const missing = path.join(root, "projects", "missing");
  const empty = path.join(root, "projects", "empty");
  await fs.mkdir(empty);
  await startGateway();
  const before = await fs.readFile(file, "utf8");

  for (const body of [{ enabled: "yes" }, { settings: { concurrency: 0 } }, { settings: { concurrency: 1.5 } },
    { settings: { projects: "alpha" } }, { other: 1 }, undefined]) {
    const response = await orchestrator(body);
    expect([response.status, await response.json()]).toEqual([400, { error: "invalid_body" }]);
  }
  for (const [projects, named] of [
    [[missing, empty], [missing, empty]], [[alpha, alpha], [alpha]], [[alpha, broken], [broken]], [[alpha, twin], [twin]],
  ]) {
    const response = await orchestrator({ enabled: true, settings: { projects } });
    const answer = await response.json() as { error: string; issues: string[] };
    expect([response.status, answer.error, answer.issues.length]).toEqual([400, "invalid_projects", named.length]);
    named.forEach((folder, index) => expect(answer.issues[index]).toContain(folder));
  }
  expect(await fs.readFile(file, "utf8")).toBe(before);
}, 30_000);

it("keeps the old folders after a bad hand edit, and applies a new folder without a restart", async () => {
  await writeTestV3Config(home);
  const alpha = await projectFolder("alpha");
  const beta = await projectFolder("beta");
  await startGateway();
  expect((await orchestrator({ enabled: true, settings: { projects: [alpha] } })).status).toBe(200);
  const listed = async () => ((await get("/api/orchestrator/projects")) as { items: { path: string }[] }).items.map((item) => item.path);

  expect((await orchestrator({ settings: { projects: [alpha, beta] } })).status).toBe(200);
  expect(await listed()).toEqual([alpha, beta]);

  const config = await readConfig();
  config.extensions.orchestrator.projects = [path.join(root, "projects", "gone")];
  await fs.writeFile(file, JSON.stringify(config));
  await sleep(500); // The hot reload runs.

  expect(await listed()).toEqual([alpha, beta]);
  expect((await toggle("scheduler", false)).status).toBe(200);
  expect((await orchestrator({ settings: { concurrency: 2 } })).status).toBe(200);
}, 30_000);

const dotenv = () => path.join(home, ".env");
const good = { publicKey: "pk-one", secretKey: "sk-one-secret" };
const basic = (publicKey: string, secretKey: string) => `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString("base64")}`;

/** A fake Langfuse server: it knows some key pairs and records each request. */
async function fakeLangfuse(keys: [string, string][] = [["pk-one", "sk-one-secret"], ["pk-two", "sk-two-secret"]]) {
  const requests: { method: string; url: string; auth: string }[] = [];
  const known = new Set(keys.map(([publicKey, secretKey]) => basic(publicKey, secretKey)));
  const server = http.createServer((req, res) => {
    req.resume().on("end", () => {
      requests.push({ method: req.method!, url: req.url!, auth: req.headers.authorization ?? "" });
      if (!known.has(req.headers.authorization ?? "")) return void res.writeHead(401).end(JSON.stringify({ message: "Invalid credentials" }));
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(req.method === "GET" ? { data: [{ id: "p" }] } : {}));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  // Closes after the gateway, which flushes its traces on stop.
  servers.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const exports = () => requests.filter((entry) => entry.method === "POST");
  return { url: `http://${host}`, host, requests, exports };
}

const put = (body: unknown) => request("PUT", `${features}/langfuse`, body);
const langfuse = async () => (await get(features)).langfuse;

/** The events of an agent run, as a runtime emits them. */
async function agentRun(sessionId: string) {
  const { agentEventBus } = await import("@mage/shared");
  const base = { agentId: "a", sessionId, sessionKey: "main", source: "web" as const };
  return {
    start: () => agentEventBus.emitStreamEvent({ ...base, type: "text", data: "hello" }),
    end: () => agentEventBus.emitStreamEvent({ ...base, type: "done" }),
  };
}

/** Runs one traced run and gives the keys that its export used. */
async function tracedWith(server: Awaited<ReturnType<typeof fakeLangfuse>>, sessionId: string) {
  const before = server.exports().length;
  const run = await agentRun(sessionId);
  run.start();
  run.end();
  await vi.waitFor(() => expect(server.exports().length).toBeGreaterThan(before), { timeout: 8000 });
  return server.exports().slice(before).map(({ url, auth }) => ({ url, auth }));
}
const traces = (publicKey: string, secretKey: string) => [{ url: "/api/public/otel/v1/traces", auth: basic(publicKey, secretKey) }];

it("sets up Langfuse, traces without a restart and keeps the state after one", async () => {
  const server = await fakeLangfuse();
  await writeTestV3Config(home, { extraConfig: { unknownRoot: "stays" } });
  await fs.writeFile(dotenv(), "OTHER=kept\n", { mode: 0o644 });
  await startGateway();
  expect(await langfuse()).toEqual({ state: "needs_setup", host: "cloud.langfuse.com",
    settings: { secretKeySet: false, baseUrl: "https://cloud.langfuse.com", locked: [] } });

  const on = { state: "on", host: server.host,
    settings: { publicKey: "pk-one", secretKeySet: true, baseUrl: server.url, locked: [] } };
  const response = await put({ enabled: true, settings: { ...good, baseUrl: server.url } });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(on);
  expect(server.requests[0]).toEqual({ method: "GET", url: "/api/public/projects", auth: basic("pk-one", "sk-one-secret") });
  expect(await tracedWith(server, "first")).toEqual(traces("pk-one", "sk-one-secret"));

  const saved = await readConfig();
  expect(saved.unknownRoot).toBe("stays");
  expect(saved.extensions.langfuse).toEqual({ enabled: true, publicKey: "pk-one", secretKey: "$env:LANGFUSE_SECRET_KEY", baseUrl: server.url });
  expect(await fs.readFile(dotenv(), "utf8")).toBe("OTHER=kept\nLANGFUSE_SECRET_KEY=sk-one-secret\n");
  expect((await fs.stat(dotenv())).mode & 0o777).toBe(0o600);

  await stopGateway();
  vi.stubEnv("LANGFUSE_SECRET_KEY", undefined);
  await startGateway();
  expect(await langfuse()).toEqual(on);
  expect(await tracedWith(server, "after-restart")).toEqual(traces("pk-one", "sk-one-secret"));

  // Off and on again, with no key in the body.
  expect(await (await put({ enabled: false })).json()).toEqual({ ...on, state: "off" });
  expect(await capabilities()).not.toContain("langfuse");
  expect(await (await put({ enabled: true })).json()).toEqual(on);
  expect(await tracedWith(server, "on-again")).toEqual(traces("pk-one", "sk-one-secret"));

  const { listSettingsChanges } = await import("../audit/store.js");
  const audit = listSettingsChanges().entries;
  expect(audit).toHaveLength(3);
  expect(audit.at(-1)).toMatchObject({ action: "features.update", targetType: "feature", targetId: "langfuse", actorUserId: "local" });
  expect(audit.at(-1)!.changes).toContainEqual({ field: "secretKey", secret: "set" });
  expect(JSON.stringify(audit)).not.toContain("sk-one-secret");
}, 60_000);

/** A gateway with Langfuse on, set up with the first key pair. */
async function startWithLangfuse(server: Awaited<ReturnType<typeof fakeLangfuse>>, extensions?: Record<string, unknown>) {
  await writeTestV3Config(home, { extensions });
  await startGateway();
  expect((await put({ enabled: true, settings: { ...good, baseUrl: server.url } })).status).toBe(200);
}
const files = async () => [await fs.readFile(file, "utf8"), await fs.readFile(dotenv(), "utf8").catch(() => null)];

it("refuses a wrong body, missing keys, wrong keys and a server that does not answer, and saves nothing", async () => {
  const server = await fakeLangfuse();
  const answers = http.createServer((req, res) => {
    if (req.url!.startsWith("/moved")) return void res.writeHead(308, { Location: server.url + "/api/public/projects" }).end();
    res.writeHead(200, { "Content-Type": "text/html" }).end("<html></html>");
  });
  answers.listen(0, "127.0.0.1");
  await once(answers, "listening");
  servers.push(() => new Promise<void>((resolve) => { answers.closeAllConnections(); answers.close(() => resolve()); }));
  const other = `http://127.0.0.1:${(answers.address() as AddressInfo).port}`;
  await writeTestV3Config(home);
  await startGateway();
  const before = await files();
  const refused = async (body: unknown, error: string) => {
    const response = await put(body);
    expect([response.status, await response.json()]).toEqual([400, { error }]);
  };

  for (const body of [{}, undefined, { enabled: "yes" }, { keys: good }, { settings: { publicKey: 1 } },
    { settings: { publicKey: "$env:HOME" } }, { settings: { secretKey: " $secret:x" } }, { settings: { baseUrl: "$env:HOME" } }]) {
    await refused(body, "invalid_body");
  }
  await refused({ enabled: true }, "needs_setup");
  await refused({ enabled: true, settings: { publicKey: "pk-one", secretKey: "  " } }, "needs_setup");
  await refused({ enabled: true, settings: { ...good, secretKey: "wrong", baseUrl: server.url } }, "langfuse_refused");
  for (const baseUrl of ["http://127.0.0.1:1", "not a url", other, other + "/moved"]) {
    await refused({ settings: { ...good, baseUrl } }, "langfuse_unreachable");
  }
  expect(await files()).toEqual(before);
  expect(server.requests.map((entry) => entry.method)).toEqual(["GET"]);

  // One key alone is saved without a check, and the feature stays off.
  const response = await put({ settings: { publicKey: " pk-one ", baseUrl: "not a url" } });
  expect(await response.json()).toEqual({ state: "needs_setup", host: "not a url",
    settings: { publicKey: "pk-one", secretKeySet: false, baseUrl: "not a url", locked: [] } });
  expect((await readConfig()).extensions.langfuse).toEqual({ enabled: false, publicKey: "pk-one", baseUrl: "not a url" });
  expect(server.requests).toHaveLength(1);
}, 60_000);

it("uses new keys after an edit, keeps the others and does not restart the tracer without a change", async () => {
  const server = await fakeLangfuse();
  await startWithLangfuse(server);

  // An open run: a restart of the tracer would end it and export it.
  const run = await agentRun("open");
  run.start();
  expect((await toggle("scheduler", false)).status).toBe(200);
  expect((await put({ settings: { publicKey: "pk-one", secretKey: "", baseUrl: server.url + "/" } })).status).toBe(200);
  await sleep(500);
  expect(server.exports()).toEqual([]);
  run.end();
  await vi.waitFor(() => expect(server.exports().length).toBe(1), { timeout: 8000 });

  // An empty secret key keeps the saved one, so this pair is wrong.
  expect(await (await put({ settings: { publicKey: "pk-two", secretKey: "" } })).json()).toEqual({ error: "langfuse_refused" });
  expect((await put({ settings: { publicKey: "pk-two", secretKey: "sk-two-secret" } })).status).toBe(200);
  expect(await tracedWith(server, "edited")).toEqual(traces("pk-two", "sk-two-secret"));
}, 60_000);

it("removes slashes at the end of the server, also from a hand-written one", async () => {
  const server = await fakeLangfuse();
  await writeTestV3Config(home);
  await startGateway();
  expect((await put({ enabled: true, settings: { ...good, baseUrl: server.url + "//" } })).status).toBe(200);
  expect((await readConfig()).extensions.langfuse.baseUrl).toBe(server.url);
  expect(await tracedWith(server, "saved")).toEqual(traces("pk-one", "sk-one-secret"));

  const config = await readConfig();
  config.extensions.langfuse.baseUrl = server.url + "/";
  config.extensions.langfuse.debug = false;
  await fs.writeFile(file, JSON.stringify(config));
  await sleep(500);
  expect(await tracedWith(server, "hand-written")).toEqual(traces("pk-one", "sk-one-secret"));
  expect(server.requests.every((entry) => !entry.url.startsWith("//"))).toBe(true);
}, 30_000);

it("locks the fields that the environment sets", async () => {
  const server = await fakeLangfuse();
  vi.stubEnv("LANGFUSE_BASEURL", server.url);
  vi.stubEnv("LANGFUSE_SECRET_KEY", "sk-one-secret");
  vi.stubEnv("MY_PUBLIC_KEY", "pk-one");
  // The secret key of mage.json wins, but a saved one would lose to the variable after a restart.
  await writeTestV3Config(home, { extensions: { langfuse: { publicKey: "$env:MY_PUBLIC_KEY", secretKey: "sk-two-secret" } } });
  await fs.writeFile(dotenv(), "LANGFUSE_SECRET_KEY=other\n");
  await startGateway();
  const locked = ["publicKey", "secretKey", "baseUrl"];
  const state = { state: "on", host: server.host,
    settings: { publicKey: "pk-one", secretKeySet: true, baseUrl: server.url, locked } };
  expect(await langfuse()).toEqual(state);
  const before = await files();

  for (const [field, settings] of [["publicKey", { publicKey: "pk-two" }], ["secretKey", { secretKey: "sk-two-secret" }],
    ["baseUrl", { baseUrl: "https://elsewhere.example" }]] as const) {
    const response = await put({ settings });
    expect([response.status, await response.json()]).toEqual([400, { error: "locked", field }]);
  }
  expect(await files()).toEqual(before);

  // Values equal to the ones in use are not a change, and the reference stays.
  // They pass the lock, so Mage checks them: the secret key of mage.json is not the one of this public key.
  const equal = await put({ enabled: false, settings: { publicKey: "pk-one", baseUrl: server.url + "/" } });
  expect(await equal.json()).toEqual({ error: "langfuse_refused" });
  expect(server.requests).toHaveLength(1);
  expect((await put({ enabled: false })).status).toBe(200);
  expect((await readConfig()).extensions.langfuse).toEqual({ enabled: false, publicKey: "$env:MY_PUBLIC_KEY", secretKey: "sk-two-secret" });
}, 30_000);

it("does not lock a variable that $MAGE_HOME/.env holds", async () => {
  const server = await fakeLangfuse();
  await fs.mkdir(home, { recursive: true });
  await writeTestV3Config(home);
  await fs.writeFile(dotenv(), `LANGFUSE_PUBLIC_KEY=pk-one\nLANGFUSE_SECRET_KEY=sk-one-secret\nLANGFUSE_BASE_URL=${server.url}\n`);
  await startGateway();
  expect(await langfuse()).toEqual({ state: "off", host: server.host,
    settings: { publicKey: "pk-one", secretKeySet: true, baseUrl: server.url, locked: [] } });
  expect((await put({ enabled: true, settings: { publicKey: "pk-two", secretKey: "sk-two-secret" } })).status).toBe(200);
  expect(await tracedWith(server, "from-dotenv")).toEqual(traces("pk-two", "sk-two-secret"));
}, 30_000);

it("restores mage.json, .env and the environment when a reload fails, and traces with the old keys", async () => {
  const server = await fakeLangfuse();
  await startWithLangfuse(server);
  const before = await files();
  const { schedulerExtension } = await import("@mage/extension-scheduler");
  // Another extension fails its reload, after the tracer took the new keys.
  const failure = vi.spyOn(schedulerExtension as Required<typeof schedulerExtension>, "onConfigReload").mockRejectedValue(new Error("Reload rejected."));

  const response = await put({ settings: { publicKey: "pk-two", secretKey: "sk-two-secret" } });
  const body = await response.text();
  expect([response.status, JSON.parse(body)]).toEqual([500, { error: "apply_failed", message: expect.stringContaining("Reload rejected.") }]);
  expect(body).not.toContain("sk-two-secret");
  expect(await files()).toEqual(before);
  expect(process.env.LANGFUSE_SECRET_KEY).toBe("sk-one-secret");
  failure.mockRestore();

  await sleep(500);
  expect(await tracedWith(server, "restored")).toEqual(traces("pk-one", "sk-one-secret"));
}, 30_000);

it("removes the new .env when mage.json cannot be written", async () => {
  const server = await fakeLangfuse();
  await writeTestV3Config(home);
  // mage.json is a link into a folder that does not take new files.
  const locked = path.join(root, "locked");
  await fs.mkdir(locked);
  await fs.rename(file, path.join(locked, "mage.json"));
  await fs.symlink(path.join(locked, "mage.json"), file);
  await startGateway();
  await fs.chmod(locked, 0o555);

  const response = await put({ enabled: true, settings: { ...good, baseUrl: server.url } });
  await fs.chmod(locked, 0o755);
  expect(response.status).toBe(500);
  await expect(fs.access(dotenv())).rejects.toThrow();
  expect(process.env.LANGFUSE_SECRET_KEY).toBeUndefined();
}, 30_000);

/** The lines that the gateway logs from now. */
function gatewayLog() {
  const logged: string[] = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => { logged.push(args.map((arg) => String(arg instanceof Error ? arg.stack : JSON.stringify(arg))).join(" ")); });
  }
  return logged;
}

it("keeps the secret key out of the answers and the gateway log", async () => {
  const logged = gatewayLog();
  const server = await fakeLangfuse();
  await startWithLangfuse(server, { langfuse: { enabled: false, debug: true } });
  await tracedWith(server, "logged");
  const answers = [await (await put({ settings: { secretKey: "sk-refused-secret" } })).text(), await (await request("GET", features)).text()];
  vi.restoreAllMocks();
  expect(logged.length).toBeGreaterThan(0);
  for (const secret of ["sk-one-secret", "sk-refused-secret", Buffer.from("pk-one:sk-one-secret").toString("base64")]) {
    expect([...answers, ...logged].join("\n")).not.toContain(secret);
  }
}, 30_000);

it("replaces each repeated secret key line in .env", async () => {
  const server = await fakeLangfuse();
  await writeTestV3Config(home);
  // The last line wins when Node reads the file.
  await fs.writeFile(dotenv(), "LANGFUSE_SECRET_KEY=old\nOTHER=kept\nexport LANGFUSE_SECRET_KEY = older\n");
  await startGateway();
  expect((await put({ enabled: true, settings: { ...good, baseUrl: server.url } })).status).toBe(200);
  expect(await fs.readFile(dotenv(), "utf8")).toBe("LANGFUSE_SECRET_KEY=sk-one-secret\nOTHER=kept\nexport LANGFUSE_SECRET_KEY =sk-one-secret\n");
}, 30_000);

it("keeps a .env link whose file is not there", async () => {
  const server = await fakeLangfuse();
  await writeTestV3Config(home);
  // A link to a link to the file.
  await fs.symlink(path.join(root, "shared.env"), dotenv());
  await fs.symlink("secrets.env", path.join(root, "shared.env"));
  await startGateway();
  expect((await put({ enabled: true, settings: { ...good, baseUrl: server.url } })).status).toBe(200);
  expect((await fs.lstat(dotenv())).isSymbolicLink()).toBe(true);
  expect((await fs.lstat(path.join(root, "shared.env"))).isSymbolicLink()).toBe(true);
  expect(await fs.readFile(path.join(root, "secrets.env"), "utf8")).toBe("LANGFUSE_SECRET_KEY=sk-one-secret\n");
}, 30_000);

it("traces with the fallback variable when the key of mage.json is empty", async () => {
  const server = await fakeLangfuse();
  vi.stubEnv("LANGFUSE_PUBLIC_KEY", "pk-one");
  vi.stubEnv("EMPTY", "");
  await writeTestV3Config(home, { extensions: { langfuse: { enabled: false, publicKey: "$env:EMPTY" } } });
  await startGateway();
  expect((await langfuse()).settings).toMatchObject({ publicKey: "pk-one", locked: ["publicKey"] });
  expect((await put({ enabled: true, settings: { secretKey: "sk-one-secret", baseUrl: server.url } })).status).toBe(200);
  expect(await tracedWith(server, "empty-key")).toEqual(traces("pk-one", "sk-one-secret"));
}, 30_000);

// ALG-1156: HTTP answers and files on disk, the seam of its Testing Decisions (approved by Pom on the issue).
const setupPath = "/api/admin/multi-user/setup";
const setUp = (body: unknown, headers: Record<string, string> = {}) => request("POST", setupPath, body, headers);
const email = { emailAndPassword: true };
const envValue = async (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(await fs.readFile(dotenv(), "utf8"))?.[1];
const cookiesOf = (response: Response) => response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
const password = "multi-user-fixture-password";
async function account(mode: "sign-up" | "sign-in", name: string) {
  const response = await request("POST", `/api/auth/${mode}/email`, { name, email: `${name}@example.test`, password });
  expect(response.status).toBe(200);
  const Cookie = cookiesOf(response);
  const session = await (await request("GET", "/api/auth/get-session", undefined, { Cookie })).json() as { user: { role: string } };
  return { Cookie, role: session.user.role };
}
const as = (who: { Cookie: string }, url: string) => request("GET", url, undefined, { Cookie: who.Cookie });
const socketState = () => new Promise<string>((resolve) => {
  const socket = new WebSocket(origin.replace("http", "ws") + "/ws");
  socket.onopen = () => { socket.close(); resolve("open"); };
  socket.onerror = socket.onclose = () => resolve("refused");
});
/** The variables that a setup sets in this process. A test must not see those of another. */
function freshSecrets() {
  vi.stubEnv("MAGE_SESSION_SECRET", undefined);
  vi.stubEnv("MAGE_GOOGLE_CLIENT_SECRET", undefined);
}

it("reads Natural conversations for the requesting superadmin and refuses admins and members", async () => {
  freshSecrets();
  await writeTestV3Config(home);
  await startGateway();
  expect((await setUp({ webAddress: "http://127.0.0.1:3000", ...email })).status).toBe(200);
  const owner = await account("sign-up", "owner");
  await account("sign-up", "other");
  const member = await account("sign-up", "member");
  const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
  const setRole = getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE email = ?");
  setRole.run("superadmin", "other@example.test");
  const other = await account("sign-in", "other");
  expect((await request("PUT", "/api/me/durable-mode", { enabled: true }, { Cookie: owner.Cookie })).status).toBe(200);

  const save = (who: { Cookie: string }, enabled: boolean) => request("PUT", features + "/projects", { enabled }, { Cookie: who.Cookie });
  expect((await (await as(owner, features)).json()).projects).toEqual({ state: "off", projects: 0, naturalConversations: true });
  expect((await (await as(other, features)).json()).projects).toEqual({ state: "off", projects: 0, naturalConversations: false });
  expect(await (await save(owner, true)).json()).toEqual({ state: "on", projects: 0, naturalConversations: true });
  expect(await (await save(other, false)).json()).toEqual({ state: "off", projects: 0, naturalConversations: false });

  setRole.run("admin", "other@example.test");
  const admin = await account("sign-in", "other");
  for (const who of [admin, member]) {
    expect((await as(who, features)).status).toBe(403);
    expect((await save(who, true)).status).toBe(403);
  }
  expect((await readConfig()).extensions.projects.enabled).toBe(false);
}, 30_000);

it("sets up multi-user without a restart, keeps subagents and jobs on, and keeps the state after one", async () => {
  freshSecrets();
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "agent-connections-secret");
  await writeTestV3Config(home, { agents: [{ id: "a" }], extensions: { multiUser: { enabled: false, autoApprove: false } }, extraConfig: { unknownRoot: "stays" } });
  const runs = await scriptJobs([{ id: "tick", schedule: everySecond }]);
  const logged = gatewayLog();
  await startGateway();
  expect((await get(features)).multiUser).toEqual({ state: "off", hasSuperadmin: false, linkedGateways: [], cliAgents: false, googleRedirectUrl: redirectUrl() });
  expect(await socketState()).toBe("open");

  const response = await setUp({ webAddress: "http://127.0.0.1:3000/mage/", ...email,
    google: { clientId: "client-one", clientSecret: "google-fixture-secret" }, allowedDomains: ["example.test"] });
  const answer = await response.text();
  expect([response.status, answer]).toEqual([200, '{"ok":true}']);

  const sessionSecret = (await envValue("MAGE_SESSION_SECRET"))!;
  expect(sessionSecret.length).toBeGreaterThanOrEqual(32);
  expect(await envValue("MAGE_GOOGLE_CLIENT_SECRET")).toBe("google-fixture-secret");
  expect((await fs.stat(dotenv())).mode & 0o777).toBe(0o600);
  expect(process.env.GOOGLE_CLIENT_SECRET).toBe("agent-connections-secret");
  const saved = await readConfig();
  expect(saved.unknownRoot).toBe("stays");
  expect(saved.server).toEqual({ baseUrl: "http://127.0.0.1:3000/mage" });
  expect(saved.extensions).toEqual({
    multiUser: { autoApprove: false, enabled: true, emailAndPassword: { enabled: true }, allowedDomains: ["example.test"],
      sessionSecret: "$env:MAGE_SESSION_SECRET", oauth: { google: { clientId: "client-one", clientSecret: "$env:MAGE_GOOGLE_CLIENT_SECRET" } } },
    subagents: { enabled: true },
  });

  expect((await request("GET", features)).status).toBe(401);
  expect((await setUp(email)).status).toBe(401);
  expect(await socketState()).toBe("refused");
  const owner = await account("sign-up", "iman");
  const second = await account("sign-up", "mira");
  expect([owner.role, second.role]).toEqual(["superadmin", "user"]);
  expect((await (await as(owner, features)).json()).multiUser).toEqual({ state: "on" });
  const again = await setUp(email, { Cookie: owner.Cookie });
  expect([again.status, await again.json()]).toEqual([409, { error: "already_on" }]);
  expect((await setUp(email, { Cookie: second.Cookie })).status).toBe(403);
  const listed = async (who: { Cookie: string }) => Object.keys((await (await as(who, "/api/capabilities")).json()).extensions);
  expect(await listed(owner)).toEqual(expect.arrayContaining(["multiUser", "scheduler", "subagents"]));

  const { listSettingsChanges } = await import("../audit/store.js");
  const audit = listSettingsChanges().entries.filter((entry) => entry.action === "multi_user.setup");
  expect(audit).toHaveLength(1);
  expect(audit[0]).toMatchObject({ actorUserId: "local" });
  expect(audit[0]!.changes).toEqual([
    { field: "webAddress", after: "http://127.0.0.1:3000/mage" }, { field: "emailAndPassword", after: true }, { field: "google", after: true },
    { field: "googleClientId", after: "client-one" }, { field: "allowedDomains", after: ["example.test"] },
    { field: "sessionSecret", secret: "set" }, { field: "googleClientSecret", secret: "set" },
  ]);
  expect(logged.length).toBeGreaterThan(0);
  const shown = answer + JSON.stringify(audit) + logged.join("\n");
  vi.restoreAllMocks();
  console.log(`gateway log scan: ${logged.length} lines, session secret found: ${shown.includes(sessionSecret)}, Google secret found: ${shown.includes("google-fixture-secret")}`);
  expect(shown).not.toContain(sessionSecret);
  expect(shown).not.toContain("google-fixture-secret");

  await stopGateway();
  freshSecrets();
  await startGateway();
  const before = await runs("tick");
  await vi.waitFor(async () => expect(await runs("tick")).toBeGreaterThan(before), { timeout: 6000 });
  const returning = await account("sign-in", "iman");
  expect(await listed(returning)).toEqual(expect.arrayContaining(["multiUser", "scheduler", "subagents"]));
}, 60_000);

// ALG-1167: the same seam, from the Testing Decisions of ALG-1167 (approved by Pom on the issue).
const google = { clientId: "client-one", clientSecret: "google-fixture-secret" };
const redirectUrl = () => `${origin}/api/auth/callback/google`;

it("gives the Mac app its redirect URL, and saves the running port with Google", async () => {
  freshSecrets();
  await writeTestV3Config(home);
  await startGateway();
  expect((await get(features)).multiUser.googleRedirectUrl).toBe(redirectUrl());
  const port = Number(new URL(origin).port);
  expect((await setUp({ emailAndPassword: false, google })).status).toBe(200);
  expect((await readConfig()).gateway.port).toBe(port);
}, 60_000);

it("does not save the port with email only", async () => {
  freshSecrets();
  await writeTestV3Config(home);
  const before = (await readConfig()).gateway;
  await startGateway();
  expect((await setUp(email)).status).toBe(200);
  expect((await readConfig()).gateway).toEqual(before);
}, 60_000);

it.each<[string, Record<string, unknown>, string | undefined]>([
  ["a server.baseUrl", { server: { baseUrl: "https://mage.example.test" } }, "1"],
  ["a web.baseUrl", { web: { baseUrl: "https://mage.example.test" } }, "1"],
  ["no Mac app", {}, undefined],
])("has no redirect URL and saves no port with %s", async (_name, extraConfig, desktop) => {
  freshSecrets();
  vi.stubEnv("MAGE_DESKTOP", desktop);
  await writeTestV3Config(home, { extraConfig });
  const before = (await readConfig()).gateway;
  await startGateway();
  expect((await get(features)).multiUser).not.toHaveProperty("googleRedirectUrl");
  expect((await setUp({ emailAndPassword: false, google })).status).toBe(200);
  expect((await readConfig()).gateway).toEqual(before);
}, 60_000);

it("signs in with Google after a setup with Google only", async () => {
  freshSecrets();
  await writeTestV3Config(home, { extensions: { subagents: { enabled: false } } });
  await startGateway();
  const web = "http://127.0.0.1:3000";
  expect((await setUp({ webAddress: web, emailAndPassword: false, google: { clientId: "client-one", clientSecret: "google-fixture-secret" } })).status).toBe(200);
  expect((await readConfig()).extensions.multiUser.emailAndPassword).toEqual({ enabled: false });
  expect((await readConfig()).extensions.subagents).toEqual({ enabled: false });
  expect((await request("POST", "/api/auth/sign-up/email", { name: "a", email: "a@example.test", password })).status).toBe(400);

  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) !== "https://oauth2.googleapis.com/token") return real(input, init);
    const profile = Buffer.from(JSON.stringify({ sub: "google-1", name: "Iman", email: "iman@example.test", email_verified: true })).toString("base64url");
    return Response.json({ access_token: "access", token_type: "Bearer", expires_in: 3600, id_token: `eyJhbGciOiJub25lIn0.${profile}.test` });
  });
  const start = await request("POST", "/api/auth/sign-in/social", { provider: "google", callbackURL: `${web}/` }, { Origin: web });
  const url = new URL((await start.json() as { url: string }).url);
  expect(url.searchParams.get("redirect_uri")).toBe(`${web}/api/auth/callback/google`);
  const callback = await fetch(`${origin}/api/auth/callback/google?code=code&state=${url.searchParams.get("state")}`,
    { headers: { cookie: cookiesOf(start), connection: "close" }, redirect: "manual" });
  expect([callback.status, callback.headers.get("location")]).toEqual([302, `${web}/`]);
  const session = await (await as({ Cookie: cookiesOf(callback) }, "/api/auth/get-session")).json() as { user: { role: string } };
  expect(session.user.role).toBe("superadmin");
  vi.unstubAllGlobals();
}, 60_000);

it("connects an agent to Google with GOOGLE_CLIENT_SECRET after a setup with Google sign-in", async () => {
  freshSecrets();
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "agent-connections-secret");
  await writeTestV3Config(home, { agents: [{ id: "a" }], extraConfig: { oauth: {
    encryptionKey: "an-oauth-encryption-key-of-32-characters",
    providers: { google: { clientId: "agents-client", clientSecret: "$env:GOOGLE_CLIENT_SECRET" } },
  } } });
  const sent: (string | null)[][] = [];
  const real = globalThis.fetch;
  // The OAuth service takes `fetch` at start, so the fake Google is here before it.
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://oauth2.googleapis.com/token") {
      const form = new URLSearchParams(String(init?.body));
      sent.push([form.get("client_id"), form.get("client_secret")]);
      return Response.json({ access_token: "access", refresh_token: "refresh", token_type: "Bearer", expires_in: 3600 });
    }
    return url.includes("googleapis.com") ? Response.json({ email: "iman@example.test" }) : real(input, init);
  });
  await startGateway();
  // A Google extension registers this descriptor at its start.
  const { registerOAuthProvider } = await import("@mage/shared");
  const { googleProvider } = await import("../../../../packages/shared/src/oauth/__tests__/providers.fixture.js");
  registerOAuthProvider(googleProvider);
  expect((await setUp({ ...email, google: { clientId: "login-client", clientSecret: "google-fixture-secret" } })).status).toBe(200);
  const owner = await account("sign-up", "iman");

  const start = await fetch(`${origin}/api/oauth/google/authorize?agent=a&scope=team`,
    { headers: { cookie: owner.Cookie, connection: "close" }, redirect: "manual" });
  expect(start.status).toBe(302);
  const state = new URL(start.headers.get("location")!).searchParams.get("state");
  expect((await as(owner, `/api/oauth/google/callback?code=code&state=${state}`)).status).toBe(200);
  expect(sent).toEqual([["agents-client", "agent-connections-secret"]]);
  expect(await (await as(owner, "/api/oauth/google/status?agent=a&scope=team")).json()).toMatchObject({ connected: true });
  vi.unstubAllGlobals();
}, 60_000);

it("accepts a page of this gateway at an unsaved address, and refuses other pages and the relay", async () => {
  freshSecrets();
  await writeTestV3Config(home);
  await fs.writeFile(path.join(home, "remote-gateways.json"),
    JSON.stringify([{ name: "studio", url: "https://studio.example.test", token: "linked-fixture-token" }]));
  await startGateway();
  expect((await get(features)).multiUser).toMatchObject({ linkedGateways: ["studio"] });
  // A single-user gateway on loopback refuses another host name before this check (Remote access).
  const before = await fs.readFile(file, "utf8");
  const refused: Record<string, string>[] = [
    { Origin: "https://evil.example" },
    { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
    // DNS rebinding: a host name over http, also when it is the host of the request.
    { Origin: "http://rebound.example:3000", "X-Forwarded-Host": "rebound.example:3000" },
    { Origin: "http://192.0.2.10:3000", "X-Forwarded-Host": "192.0.2.11:3000" },
    { Origin: "http://192.0.2.10:3000" },
    { Origin: "null" },
  ];
  for (const headers of refused) {
    const response = await setUp(email, headers);
    const error = headers["X-Forwarded-Host"] ? "forbidden_host" : "untrusted_origin";
    expect([headers, response.status, await response.json()]).toEqual([headers, 403, { error }]);
  }
  const relayed = await request("POST", "/api/relay/gateways/studio/api/admin/multi-user/setup", email);
  expect([relayed.status, await relayed.json()]).toMatchObject([405, { error: "relay_route_not_allowed" }]);
  // The check of the other routes does not change.
  expect((await request("PUT", `${features}/scheduler`, { enabled: false },
    { Origin: "http://192.0.2.10:3000", "X-Forwarded-Host": "192.0.2.10:3000" })).status).toBe(403);
  expect(await fs.readFile(file, "utf8")).toBe(before);

  // The computer itself sets the web address.
  expect((await setUp({ ...email, webAddress: "http://192.0.2.10:3000" })).status).toBe(200);
}, 60_000);

it.each<[string, Record<string, string>]>([
  ["an https page that the browser calls same-origin", { Origin: "https://new.example.test", "Sec-Fetch-Site": "same-origin" }],
  ["an IPv6 address that is the host", { Origin: "http://[2001:db8::1]:3000", "X-Forwarded-Host": "[2001:db8::1]:3000" }],
  ["an IPv4 address that is the host", { Origin: "http://192.0.2.10:3000", "X-Forwarded-Host": "192.0.2.10:3000" }],
])("sets up from %s", async (_name, headers) => {
  freshSecrets();
  // A new server that is open at its address has a UI on the LAN, where Remote access does not apply.
  await writeTestV3Config(home, { extraConfig: { ui: { bind: "lan" } } });
  await startGateway();
  expect((await setUp(email, headers)).status).toBe(200);
}, 30_000);

it("keeps the old accounts and the saved session secret on a second setup", async () => {
  freshSecrets();
  await writeTestV3Config(home);
  await startGateway();
  expect((await setUp(email)).status).toBe(200);
  await account("sign-up", "iman");
  await stopGateway();
  const config = await readConfig();
  config.extensions.multiUser = { ...config.extensions.multiUser, enabled: false, sessionSecret: "a-saved-session-secret-of-32-characters",
    oauth: { google: { clientId: "old", clientSecret: "old" } }, allowedDomains: ["old.example"] };
  await fs.writeFile(file, JSON.stringify(config));
  freshSecrets();
  await startGateway();
  expect((await get(features)).multiUser).toMatchObject({ state: "off", hasSuperadmin: true });

  expect((await setUp(email)).status).toBe(200);
  expect((await readConfig()).extensions.multiUser).toEqual(
    { enabled: true, emailAndPassword: { enabled: true }, sessionSecret: "a-saved-session-secret-of-32-characters" });
  expect((await account("sign-in", "iman")).role).toBe("superadmin");
}, 60_000);

it.each<[string, string | null]>([
  ["without .env", null],
  ["with a filled .env", "OTHER=kept\nMAGE_GOOGLE_CLIENT_SECRET=old-google-secret\n"],
])("restores the files and stays single-user when the start fails, %s", async (_name, env) => {
  freshSecrets();
  await writeTestV3Config(home);
  await fs.writeFile(path.join(home, "auth.db"), "not a database".repeat(100));
  if (env) await fs.writeFile(dotenv(), env);
  const logged = gatewayLog();
  await startGateway();
  expect((await get(features)).multiUser).toMatchObject({ hasSuperadmin: false });
  const before = await files();
  const secrets = () => [process.env.MAGE_SESSION_SECRET, process.env.MAGE_GOOGLE_CLIENT_SECRET];
  const environment = secrets();

  const response = await setUp({ ...email, google: { clientId: "client-one", clientSecret: "google-fixture-secret" } });
  const body = await response.text();
  expect([response.status, JSON.parse(body)]).toEqual([500, { error: "apply_failed", message: expect.stringContaining("database") }]);
  expect([body, ...logged].join("\n")).not.toContain("google-fixture-secret");
  expect(await files()).toEqual(before);
  if (env === null) await expect(fs.access(dotenv())).rejects.toMatchObject({ code: "ENOENT" });
  else expect(before[1]).toBe(env);
  expect(secrets()).toEqual(environment);
  expect((await get(features)).multiUser).toMatchObject({ state: "off" });
  const { listSettingsChanges } = await import("../audit/store.js");
  expect(listSettingsChanges().entries).toEqual([]);
}, 30_000);

it("refuses a wrong setup body and saves nothing", async () => {
  freshSecrets();
  await writeTestV3Config(home);
  await startGateway();
  const before = await fs.readFile(file, "utf8");
  const google = { clientId: "client-one", clientSecret: "secret" };
  for (const body of [undefined, {}, { emailAndPassword: false }, { ...email, other: 1 },
    { ...email, google: { ...google, clientId: " " } }, { ...email, google: { ...google, clientSecret: "" } },
    { ...email, google: { ...google, clientSecret: "$env:HOME" } }, { ...email, google: { ...google, clientId: "$secret:x" } },
    { ...email, allowedDomains: ["not a domain"] }, { ...email, allowedDomains: ["user@example.com"] },
    ...["mage.example.com", "https:mage.example", "https:/mage.example", "ftp://example.com", "http://user:pw@example.com", "http://example.com/?a=1", "http://example.com/#a", "$env:HOME"]
      .map((webAddress) => ({ ...email, webAddress }))]) {
    const response = await setUp(body);
    expect([body, response.status, await response.json()]).toEqual([body, 400, { error: "invalid_body", message: expect.any(String) }]);
  }
  expect(await fs.readFile(file, "utf8")).toBe(before);
  await expect(fs.access(dotenv())).rejects.toThrow();
}, 30_000);

it("gives 409 to a second setup at the same time", async () => {
  freshSecrets();
  await writeTestV3Config(home);
  await startGateway();
  const responses = await Promise.all([setUp(email), setUp(email)]);
  expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
}, 30_000);

it("says which web address is saved and that a CLI agent stops", async () => {
  await writeTestV3Config(home, { agents: [{ id: "a", extraYaml: "sdk: cli-fake" }], extraConfig: { web: { baseUrl: "https://web.example.test" } } });
  vi.resetModules();
  const config = await import("../config/index.js");
  config.setLoadedConfig(config.loadConfig());
  const { getExtensionRuntime } = await import("../extensions/registry.js");
  const { runtimeFixture } = await import("../test-utils/durable-runtime.js");
  getExtensionRuntime().load([runtimeFixture(async () => ({ text: "" }), { id: "cli-fake", singleUserOnly: true })]);
  const { startServer } = await import("./index.js");
  const server = startServer(0, "127.0.0.1", getExtensionRuntime());
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  expect((await get(features)).multiUser).toMatchObject({ webAddress: "https://web.example.test", cliAgents: true });
}, 30_000);
