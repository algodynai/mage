import { once } from "node:events";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { writeTestV3Config } from "../test-utils/v3-config.js";

// Public HTTP and raw config seam approved by Pom on ALG-991.
const settings = "/api/admin/subagents";
let home: string;
let file: string;
let origin: string;
let server: ReturnType<typeof import("./index.js").startServer>;

beforeAll(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "mage-subagent-settings-"));
  vi.stubEnv("MAGE_HOME", home);
  file = await writeTestV3Config(home, { extensions: { subagents: { maxActiveRuns: 2 } } });
  vi.resetModules();
  const { getExtensionRuntime } = await import("../extensions/registry.js");
  const { subagentsExtension } = await import("@mage/extension-subagents");
  const runtime = getExtensionRuntime();
  runtime.load([subagentsExtension]);
  const { startServer } = await import("./index.js");
  server = startServer(0, "127.0.0.1", runtime);
  if (!server.listening) await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 30_000);

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.unstubAllEnvs();
  if (home) await fs.rm(home, { recursive: true, force: true });
});

function request(method: string, url: string, body?: unknown) {
  return fetch(origin + url, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

it("saves the built-in switch and drops the key when restored to its default", async () => {
  const read = () => request("GET", settings);
  const toggle = (enabled: boolean) => request("PUT", settings + "/builtin-models", { enabled });
  const first = await read();
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({
    available: true, builtinModels: true, profiles: [], builtin: expect.any(Array),
    clis: { codex: "unknown", claude: "unknown", pi: "unknown" },
  });
  expect((await toggle(false)).status).toBe(200);
  expect(JSON.parse(await fs.readFile(file, "utf8")).extensions.subagents).toEqual({ maxActiveRuns: 2, builtinModels: false });
  expect(await (await read()).json()).toMatchObject({ builtinModels: false });
  expect((await toggle(true)).status).toBe(200);
  expect(JSON.parse(await fs.readFile(file, "utf8")).extensions.subagents).toEqual({ maxActiveRuns: 2 });
});

it("adds, edits and removes profiles while keeping hand-written fields", async () => {
  const subagents = async () => JSON.parse(await fs.readFile(file, "utf8")).extensions.subagents;
  const legacy = {
    name: "legacy.name", cli: "codex", provider: "old-provider", model: "old-model",
    thinking: "low", reasoning: "medium", reasoningEffort: "high",
    type: "review", runMode: "sync", labelPrefix: "keep", customKey: { keep: true },
  };
  const raw = JSON.parse(await fs.readFile(file, "utf8"));
  raw.extensions.subagents.profiles = [legacy];
  await fs.writeFile(file, JSON.stringify(raw));

  const profiles = settings + "/profiles";
  const add = (profile: unknown) => request("POST", profiles, { profile });
  const pi = { name: "writer", runtime: "pi-sdk", provider: "anthropic", model: "claude-sonnet-4-6" };
  expect((await add(pi)).status).toBe(200);
  expect((await add({ name: "reviewer", cli: "claude" })).status).toBe(200);
  expect((await subagents()).profiles).toEqual([legacy, pi, { name: "reviewer", cli: "claude" }]);

  const edit = await request("PUT", profiles + "?name=legacy.name", { profile: {
    name: "legacy.name", runtime: "pi-sdk", provider: "openrouter", model: "deepseek/deepseek-v3.2",
  } });
  expect(edit.status).toBe(200);
  const updated = {
    name: "legacy.name", runtime: "pi-sdk", provider: "openrouter", model: "deepseek/deepseek-v3.2",
    type: "review", runMode: "sync", labelPrefix: "keep", customKey: { keep: true },
  };
  expect(await (await request("GET", settings)).json()).toMatchObject({ profiles: [updated, pi, { name: "reviewer", cli: "claude" }] });
  expect((await subagents()).profiles[0]).toEqual(updated);

  const switchBack = await request("PUT", profiles + "?name=legacy.name", { profile: { name: "legacy.name", cli: "pi", model: "test-model" } });
  expect(switchBack.status).toBe(200);
  expect((await subagents()).profiles[0]).toEqual({
    name: "legacy.name", cli: "pi", model: "test-model",
    type: "review", runMode: "sync", labelPrefix: "keep", customKey: { keep: true },
  });

  expect((await request("DELETE", profiles + "?name=writer")).status).toBe(200);
  expect((await request("DELETE", profiles + "?name=writer")).status).toBe(404);
  expect((await request("PUT", profiles + "?name=writer", { profile: pi })).status).toBe(404);
  expect((await subagents()).profiles.map(({ name }: { name: string }) => name)).toEqual(["legacy.name", "reviewer"]);
});

it("reports all invalid fields and preserves the exact file for rejected writes", async () => {
  const raw = JSON.parse(await fs.readFile(file, "utf8"));
  raw.extensions.subagents.profiles = [{ name: "existing", cli: "codex", thinking: "max" }];
  await fs.writeFile(file, JSON.stringify(raw, null, 2));
  const before = await fs.readFile(file, "utf8");
  const profiles = settings + "/profiles";
  for (const [profile, fields] of [
    [{ name: "", runtime: "pi-sdk" }, { name: "Give the profile a name.", model: "Pick a model." }],
    [{ name: "space name", runtime: "pi-sdk", provider: "", model: "" }, { name: "Use letters, digits, - and _ only.", model: "Pick a model." }],
    [{ name: "wrong-description", cli: "codex", description: 17 }, {}],
    [{ name: "space name", cli: "codex" }, { name: "Use letters, digits, - and _ only." }],
    [{ name: "existing", cli: "codex" }, { name: "A profile named existing already exists." }],
    [{ name: "new", cli: "codex", reasoningEffort: "max" }, { model: "Pick a model." }],
  ]) {
    const response = await request("POST", profiles, { profile });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_profile", fields });
    expect(await fs.readFile(file, "utf8")).toBe(before);
  }
  expect((await request("PUT", profiles + "?name=existing", { profile: {
    name: "existing", cli: "codex", description: "Updated", reasoningEffort: "max",
  } })).status).toBe(200);
  expect(JSON.parse(await fs.readFile(file, "utf8")).extensions.subagents.profiles)
    .toEqual([{ name: "existing", cli: "codex", description: "Updated", thinking: "max" }]);
});

it("offers gateway models and only installed, supported Device runtimes", async () => {
  const { getExtensionRuntime } = await import("../extensions/registry.js");
  const { runtimeFixture } = await import("../test-utils/durable-runtime.js");
  vi.stubEnv("ANTHROPIC_API_KEY", "fixture-key");
  const installed = ["codex", "pi-cli", "opencode", "antigravity", "grok"];
  const fixture = (id: string, detected: boolean) => runtimeFixture(async () => ({ text: "" }), {
    id, displayName: id, singleUserOnly: true,
    listModels: id === "pi-cli" ? undefined : async () => [{ id: "fixture-model" }],
    status: async () => ({ installed: detected, signedIn: false }),
  });
  const fixtures = [...installed.map((id) => fixture(id, true)), fixture("claude-code", false)];
  const runtime = getExtensionRuntime();
  const extensions = runtime.getLoadedExtensions();
  runtime.load([...extensions, ...fixtures.map((extension, index) => ({ ...extension, id: `fixture-${index}` }))]);
  try {
    const response = await request("GET", settings + "/models");
    expect(response.status).toBe(200);
    const { models } = await response.json() as { models: { provider: string; model: string; runtime?: string }[] };
    expect(models).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider: "anthropic" }),
      expect.objectContaining({ runtime: "pi-cli", model: "default" }),
    ]));
    expect(models.flatMap(({ runtime }) => runtime ? [runtime] : []).sort())
      .toEqual(["antigravity", "codex", "grok", "opencode", "pi-cli"]);
    expect(await (await request("GET", settings)).json()).toMatchObject({
      clis: {
        antigravity: "installed", codex: "installed", grok: "installed",
        opencode: "installed", pi: "installed", claude: "not-installed",
      },
    });
  } finally {
    runtime.load(extensions);
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);
  }
});

it("keeps the original bytes and mode after a reload failure or a write from an untrusted origin", async () => {
  const valid = await fs.readFile(file, "utf8");
  const invalid = valid.replace(/"version"\s*:\s*3/, '"version": 99');
  expect(invalid).not.toBe(valid);
  await fs.chmod(file, 0o640);
  const url = settings + "/builtin-models";
  const refused = await fetch(origin + url, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Origin: "https://untrusted.example" },
    body: JSON.stringify({ enabled: false }),
  });
  expect(refused.status).toBe(403);
  expect(await fs.readFile(file, "utf8")).toBe(valid);

  await fs.writeFile(file, invalid);
  try {
    expect((await request("PUT", url, { enabled: false })).status).toBe(500);
    expect(await fs.readFile(file, "utf8")).toBe(invalid);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
  } finally {
    await fs.writeFile(file, valid);
  }
  expect((await request("PUT", url, { enabled: false })).status).toBe(200);
  expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
});

// ALG-1158 and ALG-1166: the seams are in their Testing Decisions (HTTP, files on disk), approved by Pom on the issues.
it("saves the hop limit on its own route, keeps the switch, drops the default and has no old route", async () => {
  const url = "/api/admin/agent-conversations";
  const config = async () => JSON.parse(await fs.readFile(file, "utf8"));
  const { listSettingsChanges } = await import("../audit/store.js");
  const audited = () => listSettingsChanges().entries.filter(({ action }) => action === "agent_conversations.update");
  const count = audited().length;
  // The limit belongs to the gateway, so it shows also without Natural conversations.
  expect((await request("PUT", "/api/me/durable-mode", { enabled: false })).status).toBe(200);
  const first = await request("GET", url);
  expect(first.status).toBe(200);
  expect(first.headers.get("cache-control")).toBe("no-store");
  expect(await first.json()).toEqual({ hopLimit: 3 });
  expect((await request("PUT", "/api/admin/features/agentConversations", { enabled: false })).status).toBe(200);

  const saved = await request("PUT", url, { hopLimit: 7 });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ ok: true });
  expect((await config()).agentConversations).toEqual({ enabled: false, hopLimit: 7 });
  expect(await (await request("GET", url)).json()).toEqual({ hopLimit: 7 });
  expect((await request("PUT", url, { hopLimit: 3 })).status).toBe(200);
  expect((await config()).agentConversations).toEqual({ enabled: false });
  // Natural conversations on or off, the subagent settings have no hop limit.
  expect((await request("PUT", "/api/me/durable-mode", { enabled: true })).status).toBe(200);
  expect(await (await request("GET", settings)).json()).not.toHaveProperty("hopLimit");
  expect((await request("PUT", settings + "/hop-limit", { hopLimit: 5 })).status).toBe(404);
  expect((await config()).agentConversations).toEqual({ enabled: false });

  for (const hopLimit of [0, 11, 2.5, "4", undefined]) {
    const response = await request("PUT", url, { hopLimit });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_body" });
  }
  const foreign = await fetch(origin + url, { method: "PUT",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: JSON.stringify({ hopLimit: 4 }) });
  expect(foreign.status).toBe(403);
  expect((await config()).agentConversations).toEqual({ enabled: false });
  // Only the two saves of the new route have this action.
  expect(audited().length).toBe(count + 2);
});

// ALG-1262: HTTP and raw config seam, from the Testing Decisions of the issue.
const picksUrl = settings + "/model-picks";
const storedSubagents = async () => JSON.parse(await fs.readFile(file, "utf8")).extensions.subagents;
const pickRow = async (provider: string) => {
  const { builtin } = await (await request("GET", settings)).json() as { builtin: { provider: string }[] };
  return builtin.find((row) => row.provider === provider);
};

it("saves a model pick and shows it in the row of its provider", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "fixture-key");
  try {
    const saved = await request("PUT", picksUrl, { provider: "anthropic", tier: "fast", model: "claude-haiku-5-5" });
    expect(saved.status).toBe(200);
    expect((await storedSubagents()).modelPicks).toEqual({ anthropic: { fast: "claude-haiku-5-5" } });
    expect(await pickRow("anthropic")).toEqual({ provider: "anthropic", fast: { model: "claude-haiku-5-5", name: "Claude Haiku 5.5" } });
    expect((await request("PUT", picksUrl, { provider: "anthropic", tier: "fast", model: null })).status).toBe(200);
  } finally {
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);
  }
});

it("changes and clears a pick, drops empty entries from the file and audits each change", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "fixture-key");
  const save = async (tier: string, model: string | null) =>
    expect((await request("PUT", picksUrl, { provider: "anthropic", tier, model })).status).toBe(200);
  const { listSettingsChanges } = await import("../audit/store.js");
  try {
    await save("fast", "claude-haiku-4-5");
    await save("strong", "claude-haiku-4-5");
    expect((await storedSubagents()).modelPicks).toEqual({ anthropic: { fast: "claude-haiku-4-5", strong: "claude-haiku-4-5" } });
    await save("fast", null);
    expect((await storedSubagents()).modelPicks).toEqual({ anthropic: { strong: "claude-haiku-4-5" } });
    await save("strong", null);
    expect(await storedSubagents()).not.toHaveProperty("modelPicks");
    expect(listSettingsChanges().entries.find(({ action }) => action === "subagents.update")?.changes)
      .toEqual([{ field: "modelPicks.anthropic.strong", before: "claude-haiku-4-5" }]);
  } finally {
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);
  }
});

it("lists each provider that has models, also with no pick, and says that the picks can be edited", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "fixture-key");
  try {
    expect(await (await request("GET", settings)).json()).toMatchObject({ editablePicks: true });
    expect(await pickRow("anthropic")).toEqual({ provider: "anthropic" });
  } finally {
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);
  }
});

it("shows a saved model that is gone, also for a provider with no model left, and clears it", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "fixture-key");
  const save = async (provider: string, tier: string, model: string | null) =>
    expect((await request("PUT", picksUrl, { provider, tier, model })).status).toBe(200);
  try {
    await save("anthropic", "strong", "claude-retired-1");
    await save("orchard", "fast", "small");
    expect(await pickRow("anthropic")).toEqual({ provider: "anthropic",
      strong: { model: "claude-retired-1", name: "claude-retired-1", missing: true } });
    expect(await pickRow("orchard")).toEqual({ provider: "orchard", fast: { model: "small", name: "small", missing: true } });
    await save("anthropic", "strong", null);
    await save("orchard", "fast", null);
    expect(await pickRow("anthropic")).toEqual({ provider: "anthropic" });
    expect(await pickRow("orchard")).toBeUndefined();
  } finally {
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);
  }
});

it("rejects a wrong pick body, an untrusted origin and a write while subagents are off", async () => {
  const before = await fs.readFile(file, "utf8");
  const good = { provider: "anthropic", tier: "fast", model: "claude-haiku-5-5" };
  for (const body of [undefined, null, {}, { ...good, provider: "" }, { ...good, provider: 1 }, { ...good, tier: "cheap" },
    { ...good, model: "" }, { ...good, model: 7 }, { provider: "anthropic", tier: "fast" }]) {
    const response = await request("PUT", picksUrl, body);
    expect(response.status, JSON.stringify(body)).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_body" });
  }
  const foreign = await fetch(origin + picksUrl, { method: "PUT",
    headers: { "Content-Type": "application/json", Origin: "https://untrusted.example" }, body: JSON.stringify(good) });
  expect(foreign.status).toBe(403);
  expect(await fs.readFile(file, "utf8")).toBe(before);

  const off = JSON.parse(before);
  off.extensions.subagents.enabled = false;
  await fs.writeFile(file, JSON.stringify(off));
  try {
    const response = await request("PUT", picksUrl, good);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "subagents_off" });
  } finally {
    await fs.writeFile(file, before);
  }
});
