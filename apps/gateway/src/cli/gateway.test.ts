import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

let home: string;

const loadConfig = vi.fn();
const getAgent = vi.fn();
const setSingleAgentMode = vi.fn();
const setLoadedConfig = vi.fn();
const startServer = vi.fn();
const loadExtensions = vi.fn();
const getExtensionRuntime = vi.fn(() => ({ runtime: true }));
const createExtensionContext = vi.fn();
const bindExtensionContext = vi.fn((context: Record<string, unknown>, extension: { id: string }) => ({ ...context, extensionId: extension.id }));
const setExtensionActivator = vi.fn();
const prepareStartupConfig = vi.fn();
const logComponentSummary = vi.fn();
const resolveStartupConfig = vi.fn();
const startGatewayHotReload = vi.fn();

vi.mock("../config/index.js", () => ({
  get CONFIG_DIR() { return home; },
  loadConfig,
  getAgent,
  setSingleAgentMode,
  setLoadedConfig,
  resolveWorkspaceDir: (dir: string) => dir,
}));

vi.mock("../server/index.js", () => ({
  startServer,
}));

vi.mock("../server/api.core.js", () => ({
  buildInnerApi: (extensions: { registerRoutes: (app: object) => void }[]) => {
    const app = {};
    for (const extension of extensions) extension.registerRoutes(app);
    return app;
  },
}));

vi.mock("../extensions/registry.js", () => ({
  loadExtensions,
  getExtensionRuntime,
  setExtensionActivator,
  stopCurrentExtensions: vi.fn(),
}));

vi.mock("../extensions/context.js", () => ({
  createExtensionContext,
  bindExtensionContext,
}));

vi.mock("../config/validate.js", () => ({
  prepareStartupConfig,
  logComponentSummary,
  resolveStartupConfig,
}));

vi.mock("../config/hot-reload.js", () => ({
  startGatewayHotReload,
}));

const cleanup = { blocking: vi.fn(), background: vi.fn(async () => {}) };
vi.mock("../agents/container.js", () => ({
  cleanupOrphanScriptContainers: () => cleanup.blocking(),
  cleanupOrphanScriptContainersInBackground: () => cleanup.background(),
}));

// Quota polling follows config reloads through config/index.js, which is mocked above.
vi.mock("../model-quota/runtime.js", () => ({
  startModelQuotaPollers: vi.fn(),
  modelQuotaEnabled: () => true,
  followModelQuotaConfig: vi.fn(),
}));

describe("startGatewayCommand", () => {
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "gateway-startup-"));
    vi.clearAllMocks();
    delete process.env.MAGE_UI_PORT;
  });

  afterEach(async () => { await fs.rm(home, { recursive: true, force: true }); });

  it("initializes dashboard storage before extensions and opens the HTTP server last", async () => {
    const order: string[] = [];
    const rawConfig = { agents: [{ id: "alpha" }] };
    const config = {
      agents: [{ id: "alpha" }],
      gateway: { port: 4003 },
      ui: { enabled: true, port: 3003 },
    };
    const extensions = [
      {
        id: "multiUser",
        registerRoutes: vi.fn(() => {
          order.push("register:multiUser");
        }),
        start: vi.fn(async () => {
          expect(JSON.parse(await fs.readFile(path.join(home, "canvas", "schema.json"), "utf8"))).toEqual({ version: 1, migrationComplete: true });
          order.push("start:multiUser");
        }),
      },
      {
        id: "scheduler",
        registerRoutes: vi.fn(() => {
          order.push("register:scheduler");
        }),
        start: vi.fn(async () => {
          order.push("start:scheduler");
        }),
      },
    ];

    loadConfig.mockReturnValue(rawConfig);
    resolveStartupConfig.mockResolvedValue(rawConfig);
    loadExtensions.mockResolvedValue(extensions);
    prepareStartupConfig.mockResolvedValue({
      resolvedConfig: config,
      summary: { loaded: [], skipped: [] },
    });
    createExtensionContext.mockReturnValue({ ctx: true });
    startServer.mockImplementation(() => {
      order.push("startServer");
      return { listening: true, closeStores: async () => {} };
    });

    const { startGatewayCommand } = await import("./gateway.js");
    const result = await startGatewayCommand({});

    expect(order).toEqual([
      "register:multiUser",
      "register:scheduler",
      "start:multiUser",
      "start:scheduler",
      "startServer",
    ]);
    expect(createExtensionContext).toHaveBeenCalledWith({
      ...config,
      gateway: { port: 4003 },
      ui: { enabled: true, port: 3003 },
    });
    expect(startServer).toHaveBeenCalledWith(undefined, undefined, { runtime: true }, expect.objectContaining({ channelContext: { ctx: true } }));
    expect(setLoadedConfig).toHaveBeenCalledWith(config);
    expect(result.actualPort).toBe(4003);
    expect(result.uiPort).toBe(3003);
    expect(extensions[0].start).toHaveBeenCalledWith({ ctx: true, extensionId: "multiUser" });
    expect(extensions[1].start).toHaveBeenCalledWith({ ctx: true, extensionId: "scheduler" });
    const activated = { id: "external", registerRoutes: vi.fn(), start: vi.fn(async () => {}) };
    await setExtensionActivator.mock.calls[0][0](activated);
    expect(activated.start).toHaveBeenCalledWith({ ctx: true, extensionId: "external" });
    await result.closeDurableHosts();
  });

  it("registers a dashboard that was in the gateway data folder of a sandboxed external agent", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "gateway-startup-workspace-"));
    const old = path.join(home, "agents", "alpha", "data", "dashboards");
    await fs.mkdir(old, { recursive: true });
    await fs.writeFile(path.join(old, "rows.html"), "<title>Rows</title>");
    // Run history marks an old home, which reads the dashboard folders one time.
    await fs.mkdir(path.join(home, "history"));
    await fs.writeFile(path.join(home, "history", "earlier.jsonl"), "");
    const config = {
      agents: [{ id: "alpha", name: "Alpha", workspace, sandbox: { enabled: true } }],
      gateway: { port: 4000 },
      ui: { enabled: false, port: 3000 },
    };
    loadConfig.mockReturnValue(config);
    resolveStartupConfig.mockResolvedValue(config);
    loadExtensions.mockResolvedValue([]);
    prepareStartupConfig.mockResolvedValue({ resolvedConfig: config, summary: { loaded: [], skipped: [] } });
    startServer.mockReturnValue({ listening: true, closeStores: async () => {} });

    try {
      const { startGatewayCommand } = await import("./gateway.js");
      const result = await startGatewayCommand({});

      const { getDashboardRegistry } = await import("../canvas/store.js");
      expect(await getDashboardRegistry(path.join(home, "canvas", "registry.json")).list("alpha"))
        .toEqual([expect.objectContaining({ agentId: "alpha", slug: "rows.html" })]);
      await result.closeDurableHosts();
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  it("sets single-agent mode before starting extensions", async () => {
    const order: string[] = [];
    const rawConfig = { agents: [{ id: "alpha" }] };
    const config = {
      agents: [{ id: "alpha", name: "Alpha" }],
      gateway: { port: 4000 },
      ui: { enabled: false, port: 3000 },
    };
    const extensions = [
      {
        id: "multiUser",
        registerRoutes: vi.fn(),
        start: vi.fn(async () => {
          expect(JSON.parse(await fs.readFile(path.join(home, "canvas", "schema.json"), "utf8"))).toEqual({ version: 1, migrationComplete: true });
          order.push("start:multiUser");
        }),
      },
    ];

    loadConfig.mockReturnValue(rawConfig);
    resolveStartupConfig.mockResolvedValue(rawConfig);
    loadExtensions.mockResolvedValue(extensions);
    prepareStartupConfig.mockResolvedValue({
      resolvedConfig: config,
      summary: { loaded: [], skipped: [] },
    });
    createExtensionContext.mockReturnValue({ ctx: true });
    getAgent.mockReturnValue({ id: "alpha", name: "Alpha" });
    setSingleAgentMode.mockImplementation(() => {
      order.push("singleAgent");
    });
    startServer.mockImplementation(() => {
      order.push("startServer");
      return { listening: true, closeStores: async () => {} };
    });

    const { startGatewayCommand } = await import("./gateway.js");
    const result = await startGatewayCommand({ agentId: "alpha" });

    expect(order).toEqual(["singleAgent", "start:multiUser", "startServer"]);
    expect(setSingleAgentMode).toHaveBeenCalledWith("alpha");
    await result.closeDurableHosts();
  });

  it.each([
    { name: "without a sandbox agent, does not wait for Docker", sandbox: undefined, blocking: 0, background: 1 },
    { name: "with a sandbox agent, cleans up before the scheduler starts", sandbox: { enabled: true }, blocking: 1, background: 0 },
  ])("$name", async ({ sandbox, blocking, background }) => {
    const config = { agents: [{ id: "alpha", sandbox }], gateway: { port: 4000 }, ui: { enabled: false } };
    cleanup.background.mockReturnValue(new Promise(() => {}));
    loadConfig.mockReturnValue(config);
    resolveStartupConfig.mockResolvedValue(config);
    prepareStartupConfig.mockResolvedValue({ resolvedConfig: config, summary: { loaded: [], skipped: [] } });
    loadExtensions.mockResolvedValue([{
      id: "scheduler", registerRoutes: vi.fn(),
      start: vi.fn(async () => { expect(cleanup.blocking).toHaveBeenCalledTimes(blocking); }),
    }]);
    startServer.mockReturnValue({ listening: true, closeStores: async () => {} });

    const { startGatewayCommand } = await import("./gateway.js");
    const result = await startGatewayCommand({});

    expect(cleanup.blocking).toHaveBeenCalledTimes(blocking);
    expect(cleanup.background).toHaveBeenCalledTimes(background);
    await result.closeDurableHosts();
  });
});
