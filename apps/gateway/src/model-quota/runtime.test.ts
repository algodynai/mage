import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({ multiUser: false, runtimes: new Map<string, { runtime: { quota?: () => Promise<unknown> } }>([["grok", { runtime: {} }]]) }));
vi.mock("../extensions/registry.js", () => ({
  getExtensionRuntime: () => ({
    isMultiUserEnabled: () => runtime.multiUser,
    getAgentRuntimes: () => runtime.runtimes,
  }),
}));
const cliDetected = vi.hoisted(() => ({ value: true }));
const cliBinary = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("../extensions/runtime-status.js", () => ({
  runtimeCliDetected: async () => cliDetected.value,
  runtimeCliBinary: async () => cliBinary.value,
  loadedRuntime: (id: string) => runtime.runtimes.get(id)?.runtime,
}));
const keychain = vi.hoisted(() => ({ read: undefined as undefined | (() => Promise<unknown>) }));
vi.mock("./cli-oauth-login.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cli-oauth-login.js")>();
  return {
    ...actual,
    createClaudeCodeCliLoginReader: () => async () => (keychain.read ? keychain.read() : undefined),
  };
});
const mageLogins = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readStoredCredential: (provider: string) => mageLogins.get(provider),
}));
const mageToken = vi.hoisted(() => ({ value: "" }));
vi.mock("../sdk/container/oauth-tokens.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveOAuthToken: async () => ({ status: "ok", accessToken: mageToken.value }),
}));
const grokUsage = vi.hoisted(() => ({ run: vi.fn<(binary: string, signal: AbortSignal) => Promise<unknown>>() }));
vi.mock("./grok-cli-usage.js", () => ({ runGrokUsage: grokUsage.run }));
vi.mock("../logging.js", () => ({ logError: vi.fn(), logInfo: vi.fn(), logWarn: vi.fn() }));

const T0 = 1790000000000;
const day = 86400000;
const billing = {
  config: {
    creditUsagePercent: 30,
    currentPeriod: { start: new Date(T0 - 5 * day).toISOString(), end: new Date(T0 + 2 * day).toISOString() },
  },
};

describe("Grok quota runtime wiring", () => {
  let home: string;
  let fetcher: ReturnType<typeof vi.fn>;
  const writeLogin = (userId: string) =>
    fs.writeFileSync(
      path.join(home, "auth.json"),
      JSON.stringify({ key: "dummy-grok-key", user_id: userId, expires_at: new Date(T0 + day).toISOString() })
    );

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    home = fs.mkdtempSync(path.join(os.tmpdir(), "grok-runtime-"));
    vi.stubEnv("GROK_HOME", home);
    runtime.multiUser = false;
    runtime.runtimes = new Map([["grok", { runtime: {} }]]);
    cliBinary.value = undefined;
    grokUsage.run.mockReset();
    fetcher = vi.fn(async () => new Response(JSON.stringify(billing)));
    vi.stubGlobal("fetch", fetcher);
    writeLogin("user-1");
  });

  afterEach(async () => {
    (await import("./runtime.js")).stopModelQuotaPollers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const grokCalls = () => fetcher.mock.calls.filter(([url]) => String(url).includes("cli-chat-proxy.grok.com"));

  it("polls Grok and shows the ring for a login on a single-user gateway with the grok runtime", async () => {
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(grokCalls()).toHaveLength(1);
    expect(mod.modelQuotaStore.list()).toMatchObject([{ provider: "grok", source: "grok-billing" }]);
  });

  it("reads the Grok ring from `grok usage --json` when the grok CLI is detected", async () => {
    cliBinary.value = "/opt/grok/bin/grok";
    grokUsage.run.mockResolvedValue({ status: "ok", plan: "Premium", period: "weekly", usedPercent: 6.6, resetsAt: new Date(T0 + 3 * day).toISOString() });
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(grokUsage.run).toHaveBeenCalledWith("/opt/grok/bin/grok", expect.any(AbortSignal));
    expect(grokCalls()).toHaveLength(0);
    expect(mod.modelQuotaStore.list()).toMatchObject([{ provider: "grok", source: "grok-usage", planLabel: "Premium" }]);
  });

  it("drops a CLI reading when the grok runtime is replaced while the CLI runs", async () => {
    cliBinary.value = "/opt/grok/bin/grok";
    grokUsage.run.mockImplementation(async () => {
      runtime.runtimes = new Map([["grok", { runtime: {} }]]); // reinstalled: a new runtime object
      return { status: "ok", plan: "Premium", period: "weekly", usedPercent: 6.6, resetsAt: new Date(T0 + 3 * day).toISOString() };
    });
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(grokUsage.run).toHaveBeenCalledTimes(1);
    expect(mod.modelQuotaStore.list()).toEqual([]);
    expect(grokCalls()).toHaveLength(0); // no billing fallback either
  });

  it("sends no billing request when the grok runtime is replaced and then the CLI fails", async () => {
    cliBinary.value = "/opt/grok/bin/grok";
    grokUsage.run.mockImplementation(async () => {
      runtime.runtimes = new Map([["grok", { runtime: {} }]]);
      throw new Error("cli_error");
    });
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(grokCalls()).toHaveLength(0);
    expect(mod.modelQuotaStore.list()).toEqual([]);
  });

  it("still falls back to billing when the CLI fails with nothing changed", async () => {
    cliBinary.value = "/opt/grok/bin/grok";
    grokUsage.run.mockRejectedValue(new Error("cli_error"));
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(grokCalls()).toHaveLength(1);
    expect(mod.modelQuotaStore.list()).toMatchObject([{ source: "grok-billing" }]);
  });

  it("sends no billing request when the grok runtime is replaced during the CLI probe", async () => {
    cliBinary.value = undefined;
    const runtimeStatus = await import("../extensions/runtime-status.js");
    vi.spyOn(runtimeStatus, "runtimeCliBinary").mockImplementationOnce(async () => {
      runtime.runtimes = new Map([["grok", { runtime: {} }]]);
      return undefined;
    });
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(grokCalls()).toHaveLength(0);
    expect(mod.modelQuotaStore.list()).toEqual([]);
  });

  it.each([
    ["multi-user gateway with the CLIs policy Off", () => { runtime.multiUser = true; }],
    ["grok runtime not registered", () => { runtime.runtimes = new Map(); }],
  ])("never runs the grok CLI on a %s", async (_name, close) => {
    cliBinary.value = "/opt/grok/bin/grok";
    grokUsage.run.mockResolvedValue({});
    close();
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(grokUsage.run).not.toHaveBeenCalled();
  });

  it.each([
    ["multi-user gateway with the CLIs policy Off", () => { runtime.multiUser = true; }],
    ["grok runtime not registered", () => { runtime.runtimes = new Map(); }],
  ])("makes no Grok request with a login present on %s", async (_name, close) => {
    close();
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(grokCalls()).toHaveLength(0);
    expect(mod.modelQuotaStore.list()).toEqual([]);
  });

  it("makes no request when quota polling is disabled", async () => {
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(grokCalls()).toHaveLength(0);
  });

  it("is on unless the config sets enabled to false", async () => {
    const { modelQuotaEnabled } = await import("./runtime.js");
    expect(modelQuotaEnabled({})).toBe(true);
    expect(modelQuotaEnabled({ modelQuota: { enabled: true } })).toBe(true);
    expect(modelQuotaEnabled({ modelQuota: { enabled: false } })).toBe(false);
  });

  it("starts and stops polling when a config reload flips modelQuota.enabled", async () => {
    const mod = await import("./runtime.js");
    const { setLoadedConfig } = await import("../config/index.js");
    mod.startModelQuotaPollers(false);
    mod.followModelQuotaConfig();
    setLoadedConfig({ modelQuota: { enabled: true } } as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(grokCalls()).toHaveLength(1);
    setLoadedConfig({ modelQuota: { enabled: false } } as never);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(grokCalls()).toHaveLength(1);
    mod.stopModelQuotaPollers();
    setLoadedConfig({} as never);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(grokCalls()).toHaveLength(1);
  });

  it("empties the visible store once the login that had a reading is gone", async () => {
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(mod.modelQuotaStore.list()).toHaveLength(1);
    fs.rmSync(path.join(home, "auth.json"));
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(mod.modelQuotaStore.list()).toEqual([]);
  });

  it("replaces the ring when the user id changes", async () => {
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    const [before] = mod.modelQuotaStore.list();
    writeLogin("user-2");
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    const after = mod.modelQuotaStore.list();
    expect(after).toHaveLength(1);
    expect(after[0].accountRef).not.toBe(before.accountRef);
  });

  it("shows an Antigravity ring from the loaded runtime's quota hook, and drops it when the runtime unloads", async () => {
    runtime.runtimes = new Map([["antigravity", { runtime: { quota: async () => ({
      groups: [{ id: "gemini", label: "Gemini", windows: [{ kind: "weekly", usedPercent: 12, resetAt: T0 / 1000 + 3600, windowSeconds: 604800 }] }],
    }) } }]]);
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(mod.modelQuotaStore.list()).toMatchObject([{ provider: "antigravity", accountRef: "gemini", planLabel: "Gemini", source: "agy-usage", status: "known" }]);
    runtime.runtimes = new Map();
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(mod.modelQuotaStore.list()).toEqual([]);
  });
});

describe("Codex CLI login fallback wiring", () => {
  let codexHome: string;
  let fetcher: ReturnType<typeof vi.fn>;
  const token = `e30.${Buffer.from(JSON.stringify({
    exp: T0 / 1000 + 3600,
    "https://api.openai.com/auth": { chatgpt_account_id: "fixture-account" },
  })).toString("base64url")}.sig`;
  const usage = { plan_type: "plus", rate_limit: { primary_window: { used_percent: 10, reset_at: T0 / 1000 + 3600, limit_window_seconds: 18000 } } };
  const codexCalls = () => fetcher.mock.calls.filter(([url]) => String(url).includes("chatgpt.com"));

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    codexHome = fs.mkdtempSync(path.join(os.tmpdir(), "codex-runtime-"));
    vi.stubEnv("CODEX_HOME", codexHome);
    vi.stubEnv("GROK_HOME", codexHome);
    fs.writeFileSync(path.join(codexHome, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: token } }));
    runtime.multiUser = false;
    runtime.runtimes = new Map([["codex", { runtime: {} }]]);
    cliDetected.value = true;
    fetcher = vi.fn(async () => new Response(JSON.stringify(usage)));
    vi.stubGlobal("fetch", fetcher);
    (await import("../config/index.js")).setLoadedConfig({} as never);
  });

  afterEach(async () => {
    (await import("./runtime.js")).stopModelQuotaPollers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fs.rmSync(codexHome, { recursive: true, force: true });
  });

  it("polls Codex usage with the CLI login when the codex CLI is detected", async () => {
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(codexCalls()).toHaveLength(1);
  });

  it.each([
    ["the codex CLI is not detected", () => { cliDetected.value = false; }],
    ["the codex runtime is not registered", () => { runtime.runtimes = new Map(); }],
  ])("makes no Codex request with a CLI login present when %s", async (_name, close) => {
    close();
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(codexCalls()).toHaveLength(0);
  });

  it("makes no Codex request once the loaded config turns multi-user on, before extensions reconcile", async () => {
    const mod = await import("./runtime.js");
    const { setLoadedConfig } = await import("../config/index.js");
    mod.followModelQuotaConfig();
    // The runtime still reports single-user; only the new config says multi-user.
    setLoadedConfig({ extensions: { multiUser: { enabled: true } } } as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.multiUser).toBe(false);
    expect(codexCalls()).toHaveLength(0);
  });
});

describe("Claude Code CLI login wiring", () => {
  let fetcher: ReturnType<typeof vi.fn>;
  const claudeCalls = () => fetcher.mock.calls.filter(([url]) => String(url).includes("anthropic.com"));

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.stubEnv("CODEX_HOME", path.join(os.tmpdir(), "no-codex-home"));
    vi.stubEnv("GROK_HOME", path.join(os.tmpdir(), "no-grok-home"));
    runtime.multiUser = false;
    runtime.runtimes = new Map([["claude-code", { runtime: {} }]]);
    cliDetected.value = true;
    fetcher = vi.fn(async () => new Response(JSON.stringify({ five_hour: { utilization: 10, resets_at: "2026-11-03T06:00:00Z" } })));
    vi.stubGlobal("fetch", fetcher);
    (await import("../config/index.js")).setLoadedConfig({} as never);
  });

  afterEach(async () => {
    (await import("./runtime.js")).stopModelQuotaPollers();
    keychain.read = undefined;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("drops a Keychain login that returns after the gateway went multi-user", async () => {
    let release!: (login: unknown) => void;
    keychain.read = () => new Promise((resolve) => { release = resolve; });
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    // The prompt is still open when a reload turns multi-user on; polling stays enabled.
    runtime.multiUser = true;
    release({ accessToken: "dummy-claude-cli", expired: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(claudeCalls()).toHaveLength(0);
  });

  it("drops a Keychain login that returns after the claude-code runtime was replaced", async () => {
    let release!: (login: unknown) => void;
    keychain.read = () => new Promise((resolve) => { release = resolve; });
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    // Reinstalled while the prompt is open: a new runtime object whose probe has not run.
    runtime.runtimes = new Map([["claude-code", { runtime: {} }]]);
    release({ accessToken: "dummy-claude-cli", expired: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(claudeCalls()).toHaveLength(0);
  });

  it("polls with the Keychain login on a single-user gateway", async () => {
    keychain.read = async () => ({ accessToken: "dummy-claude-cli", expired: false });
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(claudeCalls()).toHaveLength(1);
  });
});

describe("CLI quota sources on a multi-user gateway", () => {
  let home: string;
  let fetcher: ReturnType<typeof vi.fn>;
  const jwt = (account: string) => `e30.${Buffer.from(JSON.stringify({
    exp: T0 / 1000 + 3600,
    "https://api.openai.com/auth": { chatgpt_account_id: account },
  })).toString("base64url")}.sig`;
  const window = { used_percent: 10, reset_at: T0 / 1000 + 3600, limit_window_seconds: 18000 };
  const answers: Record<string, unknown> = {
    "chatgpt.com": { plan_type: "plus", rate_limit: { primary_window: window, secondary_window: null } },
    "api.anthropic.com": { five_hour: { utilization: 10, resets_at: new Date(T0 + day / 24).toISOString() } },
    "cli-chat-proxy.grok.com": billing,
    "opencode.ai": { usage: { rolling: { status: "ok", percent: 10, resetsAt: new Date(T0 + day / 24).toISOString() } } },
  };
  const respond = async (url: unknown) => new Response(JSON.stringify(answers[new URL(String(url)).hostname]));
  const hosts = () => fetcher.mock.calls.map(([url]) => new URL(String(url)).hostname).sort();
  const hook = vi.fn(async () => ({
    groups: [{ id: "gemini", label: "Gemini", windows: [{ kind: "weekly", usedPercent: 12, resetAt: T0 / 1000 + 3600, windowSeconds: 604800 }] }],
  }));
  const savePolicy = (level: string) => fs.writeFileSync(path.join(home, "cli-runtimes.json"), JSON.stringify({ level, acceptances: [] }));
  const config = async (cliRuntimes?: unknown) =>
    (await import("../config/index.js")).setLoadedConfig({ extensions: { multiUser: { enabled: true } }, cliRuntimes } as never);

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    home = fs.mkdtempSync(path.join(os.tmpdir(), "cli-quota-"));
    for (const name of ["MAGE_HOME", "GROK_HOME", "CODEX_HOME", "XDG_DATA_HOME"]) vi.stubEnv(name, home);
    vi.stubEnv("OPENCODE_DB", undefined);
    vi.stubEnv("OPENCODE_API_KEY", undefined);
    fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({
      // Grok (xAI) and Codex share this fixture file.
      key: "dummy-grok-key", user_id: "user-1", expires_at: new Date(T0 + day).toISOString(),
      auth_mode: "chatgpt", tokens: { access_token: jwt("cli-account") },
    }));
    fs.mkdirSync(path.join(home, "opencode"));
    fs.writeFileSync(path.join(home, "opencode", "auth.json"), JSON.stringify({ "opencode-go": { type: "api", key: "sk-dummy-cli" } }));
    keychain.read = vi.fn(async () => ({ accessToken: "dummy-claude-cli", expired: false }));
    hook.mockClear();
    mageLogins.clear();
    runtime.multiUser = true;
    runtime.runtimes = new Map<string, { runtime: { quota?: () => Promise<unknown> } }>([
      ["grok", { runtime: {} }], ["codex", { runtime: {} }], ["claude-code", { runtime: {} }], ["opencode", { runtime: {} }],
      ["antigravity", { runtime: { quota: hook } }],
    ]);
    cliDetected.value = true;
    cliBinary.value = undefined;
    grokUsage.run.mockReset();
    fetcher = vi.fn(respond);
    vi.stubGlobal("fetch", fetcher);
    await config();
  });

  afterEach(async () => {
    (await import("./runtime.js")).stopModelQuotaPollers();
    keychain.read = undefined;
    mageLogins.clear();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const start = async (enabled = true) => {
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(enabled);
    // The environment key lookup imports lazily; fake timers do not wait for that.
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    return mod;
  };
  const cycle = async () => {
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
  };
  const providers = (mod: Awaited<ReturnType<typeof start>>) => mod.modelQuotaStore.list().map((s) => s.provider).sort();
  const everyProvider = ["anthropic", "antigravity", "grok", "openai-codex", "opencode-go"];

  it.each(["superadmin", "admin", "anyone"])("reads every CLI source at the saved level %s", async (level) => {
    savePolicy(level);
    const mod = await start();
    expect(hosts()).toEqual(["api.anthropic.com", "chatgpt.com", "cli-chat-proxy.grok.com", "opencode.ai"]);
    expect(providers(mod)).toEqual(everyProvider);
  });

  it("lets a mage.json value win over the saved file", async () => {
    savePolicy("anyone");
    await config({ multiUser: false });
    const off = await start();
    expect(providers(off)).toEqual([]);
    savePolicy("off");
    await config({ multiUser: "admin" });
    await cycle();
    expect(providers(off)).toEqual(everyProvider);
  });

  it("touches no CLI login while Off, but still polls Mage's own login", async () => {
    mageLogins.set("openai-codex", { type: "oauth", access: jwt("mage-account") });
    mageToken.value = jwt("mage-account");
    cliBinary.value = "/opt/grok/bin/grok";
    const mod = await start();
    expect(hosts()).toEqual(["chatgpt.com"]);
    expect(keychain.read).not.toHaveBeenCalled();
    expect(grokUsage.run).not.toHaveBeenCalled();
    expect(hook).not.toHaveBeenCalled();
    expect(providers(mod)).toEqual(["openai-codex"]);
  });

  it("drops the CLI readings after a switch to Off, and reads them again when back on", async () => {
    savePolicy("anyone");
    const mod = await start();
    savePolicy("off");
    await cycle();
    expect(providers(mod)).toEqual([]);
    savePolicy("superadmin");
    await cycle();
    expect(providers(mod)).toEqual(everyProvider);
  });

  it("removes the CLI readings during an Off cycle, even when nobody looks", async () => {
    savePolicy("anyone");
    const mod = await start();
    savePolicy("off");
    await cycle();
    savePolicy("anyone");
    fetcher.mockImplementation(async () => new Response("{}", { status: 500 }));
    hook.mockRejectedValueOnce(new Error("agy_down"));
    await cycle();
    expect(mod.modelQuotaStore.list().filter((s) => s.updatedAt !== undefined)).toEqual([]);
  });

  it.each(["off", "superadmin", "anyone"])("polls nothing with model quota disabled at level %s", async (level) => {
    savePolicy(level);
    await start(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(hook).not.toHaveBeenCalled();
  });
});

describe("CLI quota turned off while a read is running", () => {
  let home: string;
  let fetcher: ReturnType<typeof vi.fn>;
  const jwt = `e30.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "cli-account" } })).toString("base64url")}.sig`;
  const switchOff = () => fs.writeFileSync(path.join(home, "cli-runtimes.json"), JSON.stringify({ level: "off", acceptances: [] }));
  const report = { groups: [{ id: "gemini", label: "Gemini", windows: [{ kind: "weekly", usedPercent: 12, resetAt: T0 / 1000 + 3600, windowSeconds: 604800 }] }] };
  const answers: Record<string, unknown> = {
    "chatgpt.com": { plan_type: "plus", rate_limit: { primary_window: { used_percent: 10, reset_at: T0 / 1000 + 3600, limit_window_seconds: 18000 }, secondary_window: null } },
    "api.anthropic.com": { five_hour: { utilization: 10, resets_at: new Date(T0 + day / 24).toISOString() } },
    "cli-chat-proxy.grok.com": billing,
    "opencode.ai": { usage: { rolling: { status: "ok", percent: 10, resetsAt: new Date(T0 + day / 24).toISOString() } } },
  };

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    home = fs.mkdtempSync(path.join(os.tmpdir(), "cli-quota-off-"));
    for (const name of ["MAGE_HOME", "GROK_HOME", "CODEX_HOME", "XDG_DATA_HOME"]) vi.stubEnv(name, home);
    vi.stubEnv("OPENCODE_DB", undefined);
    vi.stubEnv("OPENCODE_API_KEY", undefined);
    fs.writeFileSync(path.join(home, "cli-runtimes.json"), JSON.stringify({ level: "anyone", acceptances: [] }));
    mageLogins.clear();
    runtime.multiUser = true;
    runtime.runtimes = new Map();
    cliDetected.value = true;
    cliBinary.value = undefined;
    grokUsage.run.mockReset();
    // Every provider answer arrives after the policy went Off.
    fetcher = vi.fn(async (url: unknown) => {
      switchOff();
      return new Response(JSON.stringify(answers[new URL(String(url)).hostname]));
    });
    vi.stubGlobal("fetch", fetcher);
    (await import("../config/index.js")).setLoadedConfig({ extensions: { multiUser: { enabled: true } } } as never);
  });

  afterEach(async () => {
    (await import("./runtime.js")).stopModelQuotaPollers();
    keychain.read = undefined;
    mageLogins.clear();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const load = (id: string, value: { quota?: () => Promise<unknown> } = {}) => runtime.runtimes.set(id, { runtime: value });
  const writeAuth = (body: unknown) => fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify(body));
  const writeOpenCodeKey = () => {
    fs.mkdirSync(path.join(home, "opencode"));
    fs.writeFileSync(path.join(home, "opencode", "auth.json"), JSON.stringify({ "opencode-go": { type: "api", key: "sk-dummy-cli" } }));
  };
  const read = async () => {
    const mod = await import("./runtime.js");
    mod.startModelQuotaPollers(true);
    // The environment key lookup imports lazily; fake timers do not wait for that.
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    return mod.modelQuotaStore.list();
  };

  it.each([
    ["the Grok billing endpoint", () => { load("grok"); writeAuth({ key: "dummy-grok-key", user_id: "user-1", expires_at: new Date(T0 + day).toISOString() }); }],
    ["a Codex usage request", () => { load("codex"); writeAuth({ auth_mode: "chatgpt", tokens: { access_token: jwt } }); }],
    ["a Claude Code usage request", () => { load("claude-code"); keychain.read = async () => ({ accessToken: "dummy-claude-cli", expired: false }); }],
    ["a request with the OpenCode CLI key", () => { load("opencode"); writeOpenCodeKey(); }],
  ])("keeps no reading from %s", async (_name, prepare) => {
    prepare();
    expect(await read()).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps no reading and starts no billing fallback after `grok usage`", async () => {
    load("grok");
    writeAuth({ key: "dummy-grok-key", user_id: "user-1", expires_at: new Date(T0 + day).toISOString() });
    cliBinary.value = "/opt/grok/bin/grok";
    grokUsage.run.mockImplementation(async () => {
      switchOff();
      throw new Error("cli_error");
    });
    expect(await read()).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("keeps no reading from the Antigravity hook", async () => {
    load("antigravity", { quota: async () => { switchOff(); return report; } });
    expect(await read()).toEqual([]);
  });

  it("does not delay the next poll for a refusal that arrives after Off", async () => {
    load("codex");
    writeAuth({ auth_mode: "chatgpt", tokens: { access_token: jwt } });
    fetcher.mockImplementationOnce(async () => {
      switchOff();
      return new Response("{}", { status: 401 });
    });
    const mod = await import("./runtime.js");
    await read();
    fs.writeFileSync(path.join(home, "cli-runtimes.json"), JSON.stringify({ level: "anyone", acceptances: [] }));
    fetcher.mockImplementation(async () => new Response(JSON.stringify(answers["chatgpt.com"])));
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(mod.modelQuotaStore.list()).toMatchObject([{ provider: "openai-codex", status: "known" }]);
  });

  it("keeps the reading of a saved OpenCode key", async () => {
    mageLogins.set("opencode-go", { type: "api_key", key: "sk-dummy-saved" });
    expect(await read()).toMatchObject([{ provider: "opencode-go", status: "known" }]);
  });
});
