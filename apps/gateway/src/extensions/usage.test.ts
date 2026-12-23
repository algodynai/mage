import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { GatewayConfigSchema, type Extension } from "@mage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let home: string;
const original = process.env.MAGE_HOME;

function fakeExtension(id: string, dependencies: string[] = []): Extension {
  return {
    id,
    displayName: id,
    description: id,
    dependencies,
    routePrefixes: [],
    configSchema: z.object({}),
    validateConfig: () => ({ valid: true, errors: [] }),
    registerRoutes: () => {},
    capabilities: () => [],
    start: async () => {},
    stop: async () => {},
  };
}

describe("extension usage", () => {
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "mage-usage-"));
    process.env.MAGE_HOME = home;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (original === undefined) delete process.env.MAGE_HOME;
    else process.env.MAGE_HOME = original;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("matches direct enablement, transitive dependents, runtimes, and MCP via mcp.json", async () => {
    vi.resetModules();
    const { beginActiveWork } = await import("../agents/active-turns.js");
    const { getExtensionRuntime } = await import("./registry.js");
    const { collectAgentRuntimes } = await import("./runtime.js");
    const { getExtensionUsers } = await import("./usage.js");

    const wsDirect = path.join(home, "direct");
    const wsDep = path.join(home, "dep");
    const wsRuntime = path.join(home, "runtime");
    const wsMcpOwn = path.join(home, "mcp-own");
    const wsMcpShared = path.join(home, "mcp-shared");
    const wsMcpOff = path.join(home, "mcp-off");
    const wsIdle = path.join(home, "idle");
    const wsOther = path.join(home, "other");
    for (const dir of [wsDirect, wsDep, wsRuntime, wsMcpOwn, wsMcpShared, wsMcpOff, wsIdle, wsOther]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(path.join(wsMcpOwn, "mcp.json"), JSON.stringify({ mcpServers: { linear: { url: "https://mcp.example/linear" } } }));
    fs.writeFileSync(path.join(wsMcpShared, "mcp.json"), JSON.stringify({ mcpServers: {}, sharedServers: ["notion"] }));
    fs.writeFileSync(path.join(wsMcpOff, "mcp.json"), JSON.stringify({ mcpServers: { linear: { url: "https://mcp.example/linear" } } }));

    const config = GatewayConfigSchema.parse({
      version: 3,
      agents: [
        { id: "direct", name: "Direct", workspace: wsDirect, extensions: { base: { enabled: true } }, model: { provider: "openai", model: "gpt-4o" } },
        { id: "dep", name: "Dep", workspace: wsDep, extensions: { leaf: { enabled: true } }, model: { provider: "openai", model: "gpt-4o" } },
        { id: "rt", name: "Rt", workspace: wsRuntime, sdk: "echo" },
        { id: "mcp-own", name: "McpOwn", workspace: wsMcpOwn, model: { provider: "openai", model: "gpt-4o" } },
        { id: "mcp-shared", name: "McpShared", workspace: wsMcpShared, model: { provider: "openai", model: "gpt-4o" } },
        { id: "mcp-off", name: "McpOff", workspace: wsMcpOff, extensions: { mcp: { enabled: false } }, model: { provider: "openai", model: "gpt-4o" } },
        { id: "idle", name: "Idle", workspace: wsIdle, extensions: { base: { enabled: true } }, model: { provider: "openai", model: "gpt-4o" } },
        { id: "other", name: "Other", workspace: wsOther, model: { provider: "openai", model: "gpt-4o" } },
      ],
    });

    const baseExt = fakeExtension("base");
    const midExt = fakeExtension("mid", ["base"]);
    const leafExt = fakeExtension("leaf", ["mid"]);
    const rtExt: Extension = {
      ...fakeExtension("echo-ext"),
      getRuntimes: () => [
        {
          id: "echo",
          displayName: "Echo",
          capabilities: { streaming: false, queueWhileStreaming: false, interrupt: false, toolEvents: false, fullHistory: false },
          resolveDisplayModel: () => ({ provider: "echo", model: "echo" }),
          run: async () => ({ text: "" }),
        },
      ],
    };
    const runtime = getExtensionRuntime();
    const loaded = [baseExt, midExt, leafExt, rtExt];
    runtime.publish(loaded, undefined, collectAgentRuntimes(loaded));

    const cleanups = ["direct", "dep", "rt", "mcp-own", "mcp-shared", "mcp-off", "other"].map((agentId) =>
      beginActiveWork({ kind: "script", agentId, startedAt: "2026-12-23T00:00:00.000Z" }),
    );
    try {
      expect(getExtensionUsers(config, "base")).toEqual([
        { id: "direct", name: "Direct" },
        { id: "dep", name: "Dep" },
      ]);
      expect(getExtensionUsers(config, "echo-ext")).toEqual([{ id: "rt", name: "Rt" }]);
      expect(getExtensionUsers(config, "mcp")).toEqual([
        { id: "mcp-own", name: "McpOwn" },
        { id: "mcp-shared", name: "McpShared" },
      ]);
      expect(getExtensionUsers(config, "unused")).toEqual([]);
    } finally {
      for (const end of cleanups) end();
    }
  });
});
