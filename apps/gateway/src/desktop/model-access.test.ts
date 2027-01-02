import { stubDesktopTestEnv } from "../test-utils/desktop-test-env.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AuthInteraction } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let root: string;
let home: string;
beforeEach(async () => {
  vi.resetModules();
  root = await fs.mkdtemp(path.join(os.tmpdir(), "model-access-"));
  home = path.join(root, "mage");
  await fs.mkdir(home);
  stubDesktopTestEnv(root, home);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

it("checks a new key alone before replacement", async () => {
  const { createModelAuth } = await import("./model-auth.js");
  const { createModelAccess } = await import("./model-access.js");
  const file = path.join(home, "auth.json");
  await fs.writeFile(file, JSON.stringify({ openai: { type: "api_key", key: "fake-old-key" } }));
  const checkKey = vi.fn(async (_provider: string, key: string) => key === "fake-new-key" ? "valid" as const : "key_rejected" as const);
  const { routes } = createModelAccess(home, { createAuth: createModelAuth, checkKey });
  const post = (body: Record<string, unknown>) => routes.request("/api-key", { method: "POST", body: JSON.stringify({ provider: "openai", ...body }) });
  for (const key of ["!cmd", "$VAR", "${VAR}"]) expect((await post({ key })).status).toBe(400);
  expect((await post({ key: "fake-new-key" })).status).toBe(409);
  expect(checkKey).not.toHaveBeenCalled();
  expect((await post({ key: "fake-bad-key", replace: true })).status).toBe(422);
  expect((await post({ key: "fake-new-key", checkOnly: true })).status).toBe(200);
  expect(JSON.parse(await fs.readFile(file, "utf8")).openai.key === "fake-old-key").toBe(true);
  const saved = await post({ key: "fake-new-key", replace: true });
  expect(await saved.json()).toMatchObject({ provider: "openai", ready: true, saved: true });
  expect(JSON.parse(await fs.readFile(file, "utf8")).openai.key === "fake-new-key").toBe(true);
  expect((await (await routes.request("/")).text()).includes("fake-new-key")).toBe(false);
  expect((await routes.request("/openai", { method: "DELETE" })).status).toBe(204);
});

it("lists the six CLI runtimes with what the device has and what is installed", async () => {
  const bin = path.join(root, "bin");
  await fs.mkdir(bin);
  vi.stubEnv("PATH", bin);
  // pi prints its version on stderr; agy exits non-zero; codex hangs past the probe limit.
  await fs.writeFile(path.join(bin, "pi"), '#!/bin/sh\nprintf "pi 1.6.0\\n" >&2\n', { mode: 0o700 });
  await fs.writeFile(path.join(bin, "grok"), '#!/bin/sh\nprintf "grok 0.9.1\\n"\n', { mode: 0o700 });
  await fs.writeFile(path.join(bin, "agy"), "#!/bin/sh\nexit 2\n", { mode: 0o700 });
  await fs.writeFile(path.join(bin, "codex"), "#!/bin/sh\ntrap '' TERM\n/bin/sleep 5\n", { mode: 0o700 });
  // macOS checks a new executable on its first run. Under a full test run that
  // takes longer than the probe limit, so run the quick scripts once beforehand.
  const { execFile } = await import("node:child_process");
  for (const name of ["pi", "grok", "agy"]) {
    await new Promise((resolve) => execFile(path.join(bin, name), ["--version"], resolve));
  }
  const { getExtensionRuntime } = await import("../extensions/registry.js");
  const { runtimeFixture } = await import("../test-utils/durable-runtime.js");
  const { createModelAccess } = await import("./model-access.js");
  const { routes } = createModelAccess(home);
  const read = async () => (await routes.request("/")).json() as Promise<Record<string, unknown> & { cliRuntimes: Array<Record<string, unknown>> }>;
  const before = await read();
  expect(before).not.toHaveProperty("external");
  expect(before.cliRuntimes).toEqual([
    { id: "codex", name: "Codex CLI", detected: false, installed: false, enabled: false },
    { id: "claude-code", name: "Claude Code", detected: false, installed: false, enabled: false },
    { id: "opencode", name: "OpenCode CLI", detected: false, installed: false, enabled: false },
    { id: "pi-cli", name: "Pi CLI", detected: true, installed: false, enabled: false, version: "1.6.0" },
    { id: "grok", name: "Grok", detected: true, installed: false, enabled: false, version: "0.9.1" },
    { id: "antigravity", name: "Antigravity", detected: false, installed: false, enabled: false },
  ]);
  // An extension that registers the runtime, however it got there, reads as installed and on.
  getExtensionRuntime().publish([runtimeFixture(async () => ({ text: "Fixture reply" }), { id: "grok", listModels: async () => [{ id: "orchid" }] })]);
  expect((await read()).cliRuntimes.find((row) => row.id === "grok")).toEqual(
    { id: "grok", name: "Grok", detected: true, installed: true, enabled: true, version: "0.9.1" },
  );
}, 6_000);

it("keeps the old login files out of the model list and the old routes gone", async () => {
  await fs.mkdir(path.join(root, ".codex"), { recursive: true });
  await fs.writeFile(path.join(root, ".codex/auth.json"), JSON.stringify({ tokens: { access_token: "fake.e30.sig", account_id: "fake" } }));
  await fs.mkdir(path.join(root, ".pi/agent"), { recursive: true });
  await fs.writeFile(path.join(root, ".pi/agent/auth.json"), JSON.stringify({ "opencode-go": { type: "api_key", key: "fake-pi-go" } }));
  await fs.writeFile(path.join(home, "desktop-model-sources.json"), JSON.stringify({ pi: "enabled", codex: "enabled" }));
  const { createModelAccess } = await import("./model-access.js");
  const { routes, listModels } = createModelAccess(home);
  const legacy = new Set(["pi", "codex", "claude-code", "opencode"]);
  expect((await listModels()).filter((row) => legacy.has(row.source))).toEqual([]);
  expect((await routes.request("/external/pi", { method: "POST", body: JSON.stringify({ enabled: true }) })).status).toBe(404);
});

it("hides a CLI runtime's models without uninstalling it, and keeps that choice across restarts", async () => {
  const { getExtensionRuntime } = await import("../extensions/registry.js");
  const { runtimeFixture } = await import("../test-utils/durable-runtime.js");
  const { createModelAccess } = await import("./model-access.js");
  getExtensionRuntime().publish([runtimeFixture(async () => ({ text: "Fixture reply" }), { id: "opencode", listModels: async () => [{ id: "kite" }] })]);
  const toggle = (access: ReturnType<typeof createModelAccess>, enabled: boolean) =>
    access.routes.request("/cli-runtimes/opencode", { method: "POST", body: JSON.stringify({ enabled }) });
  const rows = async (access: ReturnType<typeof createModelAccess>) => (await access.listModels()).filter((row) => row.runtime === "opencode").map((row) => row.model);
  const first = createModelAccess(home);
  expect(await rows(first)).toEqual(["kite"]);
  const off = await toggle(first, false);
  expect(off.status).toBe(200);
  expect(await off.json()).toMatchObject({ id: "opencode", installed: true, enabled: false });
  expect(await rows(first)).toEqual([]);
  expect(getExtensionRuntime().getAgentRuntimes().has("opencode")).toBe(true);
  const restarted = createModelAccess(home);
  expect(await rows(restarted)).toEqual([]);
  // Already installed: switching on only clears the choice. It does not call the catalog.
  const on = await toggle(restarted, true);
  expect(await on.json()).toMatchObject({ installed: true, enabled: true });
  expect(await rows(restarted)).toEqual(["kite"]);
});

it.each(["anthropic", "openai"])("rejects Claude subscription tokens in the public %s API-key form", async (provider) => {
  const call = vi.fn(async () => new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", call);
  const { createModelAccess } = await import("./model-access.js");
  const { routes } = createModelAccess(home);
  const credentialFiles = await fs.readdir(home);
  const response = await routes.request("/api-key", {
    method: "POST",
    body: JSON.stringify({ provider, key: "fixture-sk-ant-oat-subscription", replace: true }),
  });
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ error: "subscription_credential", message: expect.stringContaining("Sign in with Claude") });
  expect(call).not.toHaveBeenCalled();
  expect(await fs.readdir(home)).toEqual(credentialFiles);
});

it("opens an approved browser URL and drops prompts on either abort signal", async () => {
  const { createOAuthAttempts } = await import("./oauth-attempts.js");
  const opener = vi.fn(async (_url: string) => {});
  const prompt = new AbortController();
  let interaction!: AuthInteraction;
  let saves = 0;
  const login = vi.fn(async (_provider, input: AuthInteraction) => {
    interaction = input;
    expect(await input.prompt({ type: "select", message: "test", options: [{ id: "browser", label: "Browser" }] })).toBe("browser");
    input.notify({ type: "auth_url", url: "https://auth.openai.com/login?state=fake-state" });
    try {
      await input.prompt({ type: "manual_code", message: "test", signal: prompt.signal });
      input.signal?.throwIfAborted();
      saves += 1;
    } catch {
      if (!input.signal?.aborted && !prompt.signal.aborted) throw new Error("fake-error");
    }
  });
  const attempts = createOAuthAttempts(login, opener);
  const { handle } = attempts.start("openai-codex");
  await vi.waitFor(() => expect(attempts.status(handle)?.state).toBe("waiting-code"));
  expect(attempts.busy("openai-codex")).toBe(true);
  expect(opener).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(attempts.status(handle)).includes("fake-state")).toBe(false);
  attempts.answer(handle, "fake-code");
  await vi.waitFor(() => expect(attempts.status(handle)?.state).toBe("done"));
  expect(saves).toBe(1);
  await expect(interaction.prompt({ type: "manual_code", message: "test" })).rejects.toThrow();
  const cancelled = attempts.start("openai-codex");
  await vi.waitFor(() => expect(attempts.status(cancelled.handle)?.state).toBe("waiting-code"));
  expect(attempts.cancel(cancelled.handle)?.state).toBe("cancelled");
  await vi.waitFor(() => expect(attempts.busy("openai-codex")).toBe(false));
  expect(saves).toBe(1);
  const callback = attempts.start("openai-codex");
  await vi.waitFor(() => expect(attempts.status(callback.handle)?.state).toBe("waiting-code"));
  prompt.abort();
  expect(attempts.answer(callback.handle, "fake-late-code")).toBeUndefined();
  await vi.waitFor(() => expect(attempts.status(callback.handle)?.state).toBe("done"));
  expect(saves).toBe(1);
});

it("resumes an open attempt and requires the Claude warning for a new attempt", async () => {
  const { createModelAuth } = await import("./model-auth.js");
  const { createModelAccess } = await import("./model-access.js");
  const auth = await createModelAuth({ home });
  const login = vi.spyOn(auth.runtime, "login").mockImplementation(async (_provider, _type, io) => {
    await io.prompt({ type: "manual_code", message: "test" });
    throw new Error("fake-provider-private-error");
  });
  const { routes } = createModelAccess(home, { createAuth: async () => auth, open: async () => {} });
  const start = (provider: string, body = {}) => routes.request(`/oauth/${provider}`, { method: "POST", body: JSON.stringify(body) });
  expect((await start("anthropic")).status).toBe(409);
  expect(login).not.toHaveBeenCalled();
  const res = await start("anthropic", { warningAccepted: true });
  expect(res.status).toBe(202);
  const { handle } = await res.json();
  const listing = async () => (await routes.request("/")).json();
  await vi.waitFor(async () => expect(await listing()).toMatchObject({ attempts: [{ handle, provider: "anthropic", state: "waiting-code" }] }));
  const resumed = await start("anthropic");
  expect(resumed.status).toBe(200);
  expect(await resumed.json()).toEqual({ handle, provider: "anthropic", state: "waiting-code", resumed: true });
  expect(login).toHaveBeenCalledTimes(1);
  const answer = await routes.request(`/oauth/attempts/${handle}/answer`, { method: "POST", body: '{"code":"fake-code"}' });
  expect(answer.status).toBe(200);
  const status = async () => (await routes.request(`/oauth/attempts/${handle}`)).text();
  await vi.waitFor(async () => expect(await status()).toContain('"failed"'));
  expect((await status()).includes("fake-provider-private-error")).toBe(false);
  expect(await listing()).toMatchObject({ attempts: [] });
});

it("expires attempts after ten minutes and refuses other browser hosts", async () => {
  const { createOAuthAttempts } = await import("./oauth-attempts.js");
  vi.useFakeTimers();
  const opener = vi.fn(async (_url: string) => {});
  const attempts = createOAuthAttempts(async (provider, io) => {
    if (provider === "anthropic") io.notify({ type: "auth_url", url: "https://claude.ai.example.test/?state=fake-state" });
    await io.prompt({ type: "manual_code", message: "test" });
  }, opener);
  const wrong = attempts.start("anthropic");
  const expired = attempts.start("openai-codex");
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts.status(wrong.handle)?.state).toBe("failed");
  await vi.advanceTimersByTimeAsync(599_999);
  expect(attempts.status(expired.handle)).toMatchObject({ state: "failed", message: "The sign-in took too long. Try again." });
  expect(attempts.answer(expired.handle, "fake-late-code")).toBeUndefined();
  expect(opener).not.toHaveBeenCalled();
});

it("lists models for the registered Device runtime", async () => {
  const { getExtensionRuntime } = await import("../extensions/registry.js");
  const { createModelAccess } = await import("./model-access.js");
  const { runtimeFixture } = await import("../test-utils/durable-runtime.js");
  const { listModels } = createModelAccess(home);
  const loginRows = await listModels();
  const status = vi.fn(async () => { throw new Error("Status must not run while listing models"); });
  getExtensionRuntime().publish([runtimeFixture(async () => ({ text: "Fixture reply" }), {
    id: "claude-code", displayName: "Fixture CLI", status,
    listModels: async () => [{ id: "orchid", label: "Orchid" }, { id: "default" }],
  })]);
  expect(await listModels()).toEqual([...loginRows,
    { provider: "claude-code", model: "orchid", name: "Orchid", source: "claude-code", runtime: "claude-code", ready: false, free: false, credentialType: "oauth" },
    { provider: "claude-code", model: "default", name: "default", source: "claude-code", runtime: "claude-code", ready: false, free: false, credentialType: "oauth" },
  ]);
  expect(status).not.toHaveBeenCalled();
});

it("keeps the catalog usable when Device runtime discovery fails or is restricted", async () => {
  const { getExtensionRuntime } = await import("../extensions/registry.js");
  const { runtimeFixture } = await import("../test-utils/durable-runtime.js");
  const { multiUserExtension } = await import("@mage/extension-multi-user");
  const { createModelAccess } = await import("./model-access.js");
  const reply = async () => ({ text: "Fixture reply" });
  const fixtures = [
    runtimeFixture(reply, { id: "pi-cli" }),
    runtimeFixture(reply, { id: "opencode", listModels: async () => [{ id: "kite" }] }),
    runtimeFixture(reply, { id: "codex", listModels: async () => [{ id: "heron" }] }),
    runtimeFixture(reply, { id: "claude-code", singleUserOnly: true, listModels: async () => [{ id: "wren" }, { id: "finch" }] }),
    runtimeFixture(reply, { id: "grok", listModels: async () => [{ id: "orchid", label: "Orchid" }] }),
    runtimeFixture(reply, { id: "antigravity", singleUserOnly: true, listModels: async () => [{ id: "aster" }] }),
    runtimeFixture(reply, { id: "offline", listModels: async () => { throw new Error("Offline fixture"); } }),
    runtimeFixture(reply, { id: "empty", listModels: async () => [] }),
    runtimeFixture(reply, { id: "unmapped" }),
  ];
  const extension = { ...fixtures[0], getRuntimes: () => fixtures.flatMap((fixture) => fixture.getRuntimes?.() ?? []) };
  const registry = getExtensionRuntime();
  const { listModels } = createModelAccess(home);
  const loginRows = await listModels();
  const deviceRows = async () => (await listModels()).filter((row) => row.runtime)
    .map(({ provider, model, name, source, runtime }) => ({ provider, model, name, source, runtime }));
  const availableInMultiUser = [
    { provider: "pi-cli", model: "default", name: "default", source: "pi", runtime: "pi-cli" },
    { provider: "opencode", model: "kite", name: "kite", source: "opencode", runtime: "opencode" },
    { provider: "codex", model: "heron", name: "heron", source: "codex", runtime: "codex" },
    { provider: "grok", model: "orchid", name: "Orchid", source: "cli", runtime: "grok" },
  ];
  registry.publish([extension, multiUserExtension]);
  expect(await deviceRows()).toEqual(availableInMultiUser);
  expect((await listModels()).filter((row) => !row.runtime)).toEqual(loginRows);
  registry.publish([extension]);
  const unrestrictedRows = await deviceRows();
  expect(unrestrictedRows).toHaveLength(7);
  expect(unrestrictedRows).toEqual(expect.arrayContaining([...availableInMultiUser,
    { provider: "claude-code", model: "wren", name: "wren", source: "claude-code", runtime: "claude-code" },
    { provider: "claude-code", model: "finch", name: "finch", source: "claude-code", runtime: "claude-code" },
    { provider: "antigravity", model: "aster", name: "aster", source: "cli", runtime: "antigravity" },
  ]));
});

it("reads each CLI runtime's models once until the extension runtime changes", async () => {
  const { getExtensionRuntime } = await import("../extensions/registry.js");
  const { runtimeFixture } = await import("../test-utils/durable-runtime.js");
  const { createModelAccess } = await import("./model-access.js");
  const reply = async () => ({ text: "Fixture reply" });
  const codex = vi.fn(async () => [{ id: "heron" }]);
  let opencodeReady = false;
  const opencode = vi.fn(async () => opencodeReady ? [{ id: "kite" }] : []);
  const publish = () => {
    const fixtures = [runtimeFixture(reply, { id: "codex", listModels: codex }), runtimeFixture(reply, { id: "opencode", listModels: opencode })];
    getExtensionRuntime().publish([{ ...fixtures[0], getRuntimes: () => fixtures.flatMap((fixture) => fixture.getRuntimes?.() ?? []) }]);
  };
  const { listModels } = createModelAccess(home);
  const cli = async () => (await listModels()).filter((row) => row.runtime).map((row) => row.model);
  publish();
  // Two pickers open at once share one read.
  const [first, second] = await Promise.all([cli(), cli()]);
  expect(first).toEqual(["heron"]);
  expect(second).toEqual(["heron"]);
  expect(codex).toHaveBeenCalledTimes(1);
  // An empty list is not kept: a CLI that was not ready is asked again.
  opencodeReady = true;
  expect(await cli()).toEqual(["heron", "kite"]);
  expect(codex).toHaveBeenCalledTimes(1);
  expect(opencode).toHaveBeenCalledTimes(2);
  // A reconcile (install, update, binary path change) publishes new runtimes and drops the cache.
  publish();
  expect(await cli()).toEqual(["heron", "kite"]);
  expect(codex).toHaveBeenCalledTimes(2);
  expect(opencode).toHaveBeenCalledTimes(3);
});

it("shares a slow CLI read past the TTL and starts the TTL when the read ends", async () => {
  const { getExtensionRuntime } = await import("../extensions/registry.js");
  const { runtimeFixture } = await import("../test-utils/durable-runtime.js");
  const { createModelAccess } = await import("./model-access.js");
  const reply = async () => ({ text: "Fixture reply" });
  const finish: Array<(models: Array<{ id: string }>) => void> = [];
  const codex = vi.fn(() => new Promise<Array<{ id: string }>>((resolve) => { finish.push(resolve); }));
  const publish = () => getExtensionRuntime().publish([runtimeFixture(reply, { id: "codex", listModels: codex })]);
  const { listModels } = createModelAccess(home);
  const cli = async (options?: { fresh?: string[] }) => (await listModels(options)).filter((row) => row.runtime).map((row) => row.model);
  let now = 1_000_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    publish();
    const first = cli();
    await vi.waitFor(() => expect(codex).toHaveBeenCalledTimes(1));
    // The read is still running two minutes later: a new picker joins it.
    now += 120_000;
    const second = cli();
    await Promise.resolve();
    expect(codex).toHaveBeenCalledTimes(1);
    finish[0]([{ id: "heron" }]);
    expect(await first).toEqual(["heron"]);
    expect(await second).toEqual(["heron"]);
    // The minute counts from the answer, not from the start of the read.
    now += 59_000;
    expect(await cli()).toEqual(["heron"]);
    expect(codex).toHaveBeenCalledTimes(1);
    now += 2_000;
    const expired = cli();
    await vi.waitFor(() => expect(codex).toHaveBeenCalledTimes(2));
    finish[1]([{ id: "egret" }]);
    expect(await expired).toEqual(["egret"]);
    // A write asks for a fresh read even within the minute.
    const write = cli({ fresh: ["codex"] });
    await vi.waitFor(() => expect(codex).toHaveBeenCalledTimes(3));
    finish[2]([{ id: "ibis" }]);
    expect(await write).toEqual(["ibis"]);
    expect(await cli()).toEqual(["ibis"]);
    // A reconcile during a read starts a new read; the old answer does not land in the new cache.
    const stale = cli({ fresh: ["codex"] });
    await vi.waitFor(() => expect(codex).toHaveBeenCalledTimes(4));
    publish();
    const current = cli();
    await vi.waitFor(() => expect(codex).toHaveBeenCalledTimes(5));
    finish[3]([{ id: "old" }]);
    finish[4]([{ id: "new" }]);
    expect(await stale).toEqual(["old"]);
    expect(await current).toEqual(["new"]);
    expect(await cli()).toEqual(["new"]);
    expect(codex).toHaveBeenCalledTimes(5);
  } finally {
    clock.mockRestore();
  }
});

it("names each extra CLI's tab and gives it the icon its extension ships", async () => {
  const { GatewayConfigSchema } = await import("@mage/shared");
  const { getExtensionRuntime, loadExtensions } = await import("../extensions/registry.js");
  const { createModelAccess } = await import("./model-access.js");
  const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>';
  const extensionsPath = path.join(root, "extensions");
  const write = async (folder: string, runtimeId: string, displayName: string, withIcon: boolean) => {
    const dir = path.join(extensionsPath, folder);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
    if (withIcon) await fs.writeFile(path.join(dir, "icon.svg"), icon);
    await fs.writeFile(path.join(dir, "index.js"), `export default {
      id: ${JSON.stringify(folder)}, displayName: "Fixture", description: "A CLI fixture.", dependencies: [],
      configSchema: { parse: (value) => value, safeParse: (value) => ({ success: true, data: value }) },
      routePrefixes: [], validateConfig: () => ({ valid: true, errors: [] }),
      registerRoutes: () => undefined, start: async () => undefined, stop: async () => undefined, capabilities: () => [],
      getRuntimes: () => [{
        id: ${JSON.stringify(runtimeId)}, displayName: ${JSON.stringify(displayName)},
        capabilities: { queueWhileStreaming: false, interrupt: false, toolEvents: false, fullHistory: false },
        resolveDisplayModel: ({ model }) => model, run: async () => ({ text: "" }),
        listModels: async () => ${runtimeId === "grok" ? '[{ id: "orchid" }, { id: "willow" }]' : '[{ id: "orchid" }]'},
      }],
    };`);
  };
  await write("grok", "grok", "Grok CLI", true);
  await write("antigravity", "antigravity", "Antigravity", false);
  // A CLI with a dedicated Device tab uses the tab's built-in mark, not its extension icon.
  await write("codex", "codex", "Codex CLI", true);
  try {
    await loadExtensions(GatewayConfigSchema.parse({ version: 3, extensionsPath, agents: [] }));
    const { routes } = createModelAccess(home);
    const body = await (await routes.request("/models")).json() as { models: Array<Record<string, unknown>>; runtimeIcons: Record<string, string> };
    const rows = body.models.filter((row) => row.runtime);
    expect(rows.map(({ runtime, source, runtimeName }) => ({ runtime, source, runtimeName }))).toEqual(expect.arrayContaining([
      { runtime: "grok", source: "cli", runtimeName: "Grok CLI" },
      { runtime: "antigravity", source: "cli", runtimeName: "Antigravity" },
      { runtime: "codex", source: "codex", runtimeName: undefined },
    ]));
    expect(rows).toHaveLength(4);
    // The icon is sent once per CLI, not on each of its model rows.
    expect(body.runtimeIcons).toEqual({ grok: `data:image/svg+xml;base64,${Buffer.from(icon).toString("base64")}` });
    expect(rows.some((row) => "runtimeIcon" in row)).toBe(false);
  } finally {
    getExtensionRuntime().publish([]);
  }
});

it("names each saved key and hints only at literal API keys", async () => {
  const { createModelAccess } = await import("./model-access.js");
  const file = path.join(home, "auth.json");
  const long = "sk-or-invented-000000007f2c";
  await fs.writeFile(file, JSON.stringify({ openrouter: { type: "api_key", key: long } }));
  const { routes } = createModelAccess(home);
  const read = async () => {
    const text = await (await routes.request("/")).text();
    return { text, owned: (JSON.parse(text) as { owned: unknown[] }).owned };
  };
  const first = await read();
  expect(first.owned).toEqual([{ providerId: "openrouter", type: "api_key", name: "OpenRouter", keyHint: "sk-o…7f2c" }]);
  expect(first.text).not.toContain(long);
});

it("shortens or drops the hint of short keys, references, commands and sign-ins", async () => {
  const { createModelAccess } = await import("./model-access.js");
  const keys = {
    openai: "invented-key-00wxyz7", // 20
    openrouter: "invented-19-chars-q",
    google: "invented12ab",
    zai: "invented11c",
  };
  const variableValue = "invented-variable-value-9999";
  const commandOutput = "invented-command-output-8888";
  const signIn = "invented-signin-access-token-7777";
  const subscription = "sk-ant-oat-invented-subscription-6666";
  vi.stubEnv("MAGE_TEST_SAVED_KEY", variableValue);
  const saved = (key?: string) => ({ type: "api_key", ...(key !== undefined && { key }) });
  await fs.writeFile(path.join(home, "auth.json"), JSON.stringify({
    ...Object.fromEntries(Object.entries(keys).map(([provider, key]) => [provider, saved(key)])),
    deepseek: saved("$MAGE_TEST_SAVED_KEY"),
    mistral: saved("${MAGE_TEST_SAVED_KEY}"),
    opencode: saved(`!printf ${commandOutput}`),
    groq: saved(),
    anthropic: saved(subscription),
    "openai-codex": { type: "oauth", access: signIn, refresh: `${signIn}-refresh`, expires: 4_102_444_800_000 },
  }));
  const { routes } = createModelAccess(home);
  const text = await (await routes.request("/")).text();
  const owned = (JSON.parse(text) as { owned: { providerId: string; name: string; keyHint?: string }[] }).owned;
  expect(Object.fromEntries(owned.map((row) => [row.providerId, [row.name, row.keyHint]]))).toEqual({
    openai: ["OpenAI", "inve…xyz7"],
    openrouter: ["OpenRouter", "…-q"],
    google: ["Google", "…ab"],
    zai: ["Z.AI", undefined],
    deepseek: ["DeepSeek", undefined],
    mistral: ["Mistral", undefined],
    opencode: ["OpenCode Zen", undefined],
    groq: ["Groq", undefined],
    anthropic: ["Anthropic", undefined],
    "openai-codex": ["OpenAI Codex", undefined],
  });
  for (const secret of [...Object.values(keys), variableValue, commandOutput, signIn, subscription]) expect(text).not.toContain(secret);
});

it("shows the new hint after a key is replaced", async () => {
  const { createModelAccess } = await import("./model-access.js");
  await fs.writeFile(path.join(home, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "invented-old-key-000001111" } }));
  const { routes } = createModelAccess(home, { checkKey: vi.fn(async () => "valid" as const) });
  const hint = async () => ((await (await routes.request("/")).json()) as { owned: { keyHint?: string }[] }).owned[0].keyHint;
  expect(await hint()).toBe("inve…1111");
  const saved = await routes.request("/api-key", { method: "POST", body: JSON.stringify({ provider: "openai", key: "fresh-replacement-key-2222", replace: true }) });
  expect(saved.status).toBe(200);
  expect(await hint()).toBe("fres…2222");
});

type OwnedRow = { providerId: string; type: string; status?: string };

/** The status route with the real token resolver. Only the provider's refresh is a fake. */
async function statusRoutes(getAuth: (provider: string) => Promise<unknown>) {
  await fs.writeFile(path.join(home, "auth.json"), JSON.stringify({
    anthropic: { type: "oauth", access: "fake-claude-access", refresh: "fake-claude-refresh", expires: 0 },
    "openai-codex": { type: "oauth", access: "fake-chatgpt-access", refresh: "fake-chatgpt-refresh", expires: 0 },
    openai: { type: "api_key", key: "fake-openai-key-0123456789" },
  }));
  const { resolveOAuthToken } = await import("../sdk/container/oauth-tokens.js");
  const { createModelAccess } = await import("./model-access.js");
  const { routes } = createModelAccess(home, {
    resolveToken: (provider, allowed, deps) => resolveOAuthToken(provider, allowed, { ...deps!, createRuntime: async () => ({ getAuth }) }),
  });
  return async () => {
    const response = await routes.request("/");
    expect(response.status).toBe(200);
    const text = await response.text();
    for (const secret of ["fake-claude-access", "fake-claude-refresh", "fake-chatgpt-access", "fake-chatgpt-refresh", "fake-openai-key-0123456789"]) {
      expect(text).not.toContain(secret);
    }
    const { owned } = JSON.parse(text) as { owned: OwnedRow[] };
    return Object.fromEntries(owned.map((row) => [row.providerId, row]));
  };
}

const refused = (body: string) => new Error("OAuth refresh failed", { cause: new Error(`token refresh failed (400): ${body}`) });

it("says which saved sign-in the provider rejects, and gives API keys no status", async () => {
  const read = await statusRoutes(async (provider) => {
    if (provider === "anthropic") throw refused('{"error":"invalid_grant"}');
    return {};
  });
  const owned = await read();
  expect(owned.anthropic!.status).toBe("expired");
  expect(owned["openai-codex"]!.status).toBe("ok");
  expect(owned.openai).not.toHaveProperty("status");
});

it.each(["refresh_token_expired", "refresh_token_reused", "refresh_token_invalidated"])("shows a ChatGPT sign-in refused with %s as expired", async (code) => {
  const read = await statusRoutes(async (provider) => {
    if (provider === "openai-codex") throw refused(`{"error":{"code":"${code}"}}`);
    return {};
  });
  const owned = await read();
  expect(owned["openai-codex"]!.status).toBe("expired");
  expect(owned.anthropic!.status).toBe("ok");
});

it.each([
  ["a network error", new Error("fetch failed", { cause: new Error("ENOTFOUND auth.openai.com") })],
  ["a timeout", new DOMException("The operation was aborted due to timeout", "TimeoutError")],
  ["a 503", new Error("token refresh failed (503): Service Unavailable")],
  ["a 503 that quotes a rejection code", new Error('token refresh failed (503): {"error":"invalid_grant"}')],
  ["a 502 with a status field", new Error("HTTP request failed. status=502; body=refresh_token_expired")],
  ["a longer code that only starts like a rejection", new Error('token refresh failed (400): {"error":"invalid_grant_type"}')],
  ["a token that expires too soon", new Error("OAuth refresh returned a token that expires too soon")],
])("keeps a sign-in as ok after %s", async (_name, failure) => {
  const read = await statusRoutes(async () => { throw failure; });
  const owned = await read();
  expect(owned.anthropic!.status).toBe("ok");
  expect(owned["openai-codex"]!.status).toBe("ok");
});

it("answers ok at five seconds for a refresh that does not end, and lets that refresh finish", async () => {
  let refreshes = 0;
  let finishRefresh!: () => void;
  let refreshSettled = false;
  const read = await statusRoutes((provider) => {
    refreshes += 1;
    if (provider === "anthropic") return Promise.resolve({});
    return new Promise((resolve) => { finishRefresh = () => resolve({}); }).then((auth) => { refreshSettled = true; return auth; });
  });
  const started = Date.now();
  const owned = await read();
  expect(Date.now() - started).toBeGreaterThanOrEqual(4_900);
  expect(Date.now() - started).toBeLessThan(7_000);
  expect(owned["openai-codex"]!.status).toBe("ok");
  expect(refreshes).toBe(2);
  // The same refresh still runs: a second read joins it and does not start another one for this login.
  const again = read();
  await vi.waitFor(() => expect(refreshes).toBe(3));
  finishRefresh();
  expect((await again)["openai-codex"]!.status).toBe("ok");
  expect(refreshSettled).toBe(true);
}, 15_000);

// Pi's real sign-in and refresh run here. Only the provider's token endpoint and the browser are fake.
async function signInAgain(tokenEndpoint: (body: { grant_type: string }) => Response) {
  const file = path.join(home, "auth.json");
  await fs.writeFile(file, JSON.stringify({ anthropic: { type: "oauth", access: "fake-old-access", refresh: "fake-old-refresh", expires: 0 } }));
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => tokenEndpoint(JSON.parse(String(init.body)))));
  const { createModelAccess } = await import("./model-access.js");
  let state = "";
  const { routes } = createModelAccess(home, { open: async (url) => { state = new URL(url).searchParams.get("state")!; } });
  const status = async () => ((await (await routes.request("/")).json()) as { owned: OwnedRow[] }).owned[0]!.status;
  expect(await status()).toBe("expired");
  const post = async (url: string, body?: unknown) => (await routes.request(url, {
    method: "POST", ...(body ? { body: JSON.stringify(body) } : {}),
  })).json() as Promise<{ handle: string; state: string }>;
  const { handle } = await post("/oauth/anthropic", { warningAccepted: true, replace: true });
  const read = async () => (await (await routes.request(`/oauth/attempts/${handle}`)).json()) as { state: string };
  await vi.waitFor(async () => expect((await read()).state).toBe("waiting-code"));
  return {
    status, read,
    cancel: () => post(`/oauth/attempts/${handle}/cancel`),
    submitCode: () => post(`/oauth/attempts/${handle}/answer`, { code: `fake-code#${state}` }),
    saved: async () => JSON.parse(await fs.readFile(file, "utf8")).anthropic as { access: string; refresh: string },
  };
}
const invalidGrant = () => new Response('{"error":"invalid_grant"}', { status: 400 });

it("gives the next run the new login after Sign in again, without a restart", async () => {
  const flow = await signInAgain((body) => body.grant_type === "refresh_token" ? invalidGrant()
    : Response.json({ access_token: "fake-new-access", refresh_token: "fake-new-refresh", expires_in: 3600 }));
  await flow.submitCode();
  await vi.waitFor(async () => expect((await flow.read()).state).toBe("done"));
  expect(await flow.status()).toBe("ok");
  const { resolveOAuthTokens } = await import("../sdk/container/oauth-tokens.js");
  const tokens = await resolveOAuthTokens({ id: "sage", auth: { mode: "oauth" }, model: { provider: "anthropic", model: "haiku" } } as never);
  expect(tokens?.anthropic?.accessToken).toBe("fake-new-access");
});

it.each(["cancelled", "failed", "timed out"])("leaves the saved login as it was when the sign-in is %s", async (end) => {
  if (end === "timed out") vi.useFakeTimers({ shouldAdvanceTime: true });
  const flow = await signInAgain(invalidGrant);
  if (end === "cancelled") await flow.cancel();
  if (end === "failed") await flow.submitCode();
  if (end === "timed out") await vi.advanceTimersByTimeAsync(600_000);
  await vi.waitFor(async () => expect((await flow.read()).state).toBe(end === "cancelled" ? "cancelled" : "failed"));
  expect(await flow.saved()).toMatchObject({ access: "fake-old-access", refresh: "fake-old-refresh" });
  expect(await flow.status()).toBe("expired");
});

it("lists a sign-in that ends during the status checks as still open, so the page reads the new login", async () => {
  await fs.writeFile(path.join(home, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "fake-anthropic-key-0123456789" }, "openai-codex": { type: "oauth", access: "a", refresh: "r", expires: 0 } }));
  const { createModelAuth } = await import("./model-auth.js");
  const { createModelAccess } = await import("./model-access.js");
  let finishLogin!: () => void;
  let finishCheck!: () => void;
  const resolveToken = vi.fn(() => new Promise<never>((_resolve, reject) => { finishCheck = () => reject(new Error("offline")); }));
  const { routes } = createModelAccess(home, {
    resolveToken,
    createAuth: async (options) => {
      const auth = await createModelAuth(options);
      auth.runtime.login = () => new Promise((resolve) => { finishLogin = () => resolve(undefined as never); });
      return auth;
    },
  });
  const started = await (await routes.request("/oauth/anthropic", { method: "POST", body: JSON.stringify({ warningAccepted: true, replace: true }) })).json() as { handle: string };
  await vi.waitFor(() => expect(finishLogin).toBeTypeOf("function"));
  const reading = routes.request("/");
  await vi.waitFor(() => expect(resolveToken).toHaveBeenCalled());
  finishLogin();
  await vi.waitFor(async () => expect(await (await routes.request(`/oauth/attempts/${started.handle}`)).json()).toMatchObject({ state: "done" }));
  finishCheck();
  const { attempts } = await (await reading).json() as { attempts: { handle: string }[] };
  expect(attempts.map((row) => row.handle)).toEqual([started.handle]);
});

// ALG-1308: seams from the issue "Testing Decisions".
it.each([
  { outcome: "done", polls: [["openai-codex"]] },
  { outcome: "failed", polls: [] },
  { outcome: "cancelled", polls: [] },
])("asks for one quota poll after a sign-in that ends $outcome", async ({ outcome, polls }) => {
  const { createModelAuth } = await import("./model-auth.js");
  const { createModelAccess } = await import("./model-access.js");
  const auth = await createModelAuth({ home });
  const credential = { type: "oauth" as const, access: "fake-access", refresh: "fake-refresh", expires: 0 };
  vi.spyOn(auth.runtime, "login").mockImplementation(async (_provider, _type, io) => {
    await io.prompt({ type: "manual_code", message: "test" });
    if (outcome === "failed") throw new Error("fake-refused");
    return credential;
  });
  // A poll that fails must not fail the sign-in.
  const refreshQuota = vi.fn(async () => { throw new Error("fake-poll-error"); });
  const { routes } = createModelAccess(home, { createAuth: async () => auth, open: async () => {}, refreshQuota });
  const { handle } = await (await routes.request("/oauth/openai-codex", { method: "POST", body: "{}" })).json();
  const state = async () => (await (await routes.request(`/oauth/attempts/${handle}`)).json()).state;
  await vi.waitFor(async () => expect(await state()).toBe("waiting-code"));
  if (outcome === "cancelled") await routes.request(`/oauth/attempts/${handle}/cancel`, { method: "POST" });
  else await routes.request(`/oauth/attempts/${handle}/answer`, { method: "POST", body: '{"code":"fake-code"}' });
  await vi.waitFor(async () => expect(await state()).toBe(outcome));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(refreshQuota.mock.calls).toEqual(polls);
});
