import { once } from "node:events";
import fs from "node:fs/promises";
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

afterEach(async () => {
  await stopGateway();
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

/** A real gateway with the extension activator and the config hot reload. */
async function startGateway() {
  vi.resetModules();
  const config = await import("../config/index.js");
  const registry = await import("../extensions/registry.js");
  const { createExtensionContext, bindExtensionContext } = await import("../extensions/context.js");
  const { startGatewayHotReload } = await import("../config/hot-reload.js");
  const { buildInnerApi } = await import("./api.core.js");
  const initial = config.loadConfig();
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
    orchestrator: { state: "needs_setup", projects: 0, settings: { projects: [], concurrency: 3 } } });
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
  expect(await get(features)).toEqual({ scheduler: { state: "off", jobs: 0, agents: 0 }, subagents: { state: "off" },
    orchestrator: { state: "needs_setup", projects: 0, settings: { projects: [], concurrency: 3 } } });
  expect(await capabilities()).not.toContain("subagents");

  expect((await toggle("subagents", true)).status).toBe(200);
  expect((await readConfig()).extensions.subagents).toEqual({ maxActiveRuns: 2, mine: 1, enabled: true });
  expect(await capabilities()).toContain("subagents");
  expect((await request("GET", "/api/subagents")).status).toBe(200);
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
  expect((await toggle("langfuse", true)).status).toBe(404);
  expect((await toggle("toString", true)).status).toBe(404);
  expect((await request("PUT", features + "/scheduler", { enabled: false }, { Origin: "https://evil.example" })).status).toBe(403);
  expect(await fs.readFile(file, "utf8")).toBe(before);

  await toggle("scheduler", false);
  await toggle("subagents", false);
  const { listSettingsChanges } = await import("../audit/store.js");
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
