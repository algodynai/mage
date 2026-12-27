import { expect, test } from "vitest";
import type { ExtensionCatalogEntry } from "../../api/extensions";
import { deriveAgentExtensions } from "./agent-extensions";
import { EMPTY_TOP_EXTENSIONS } from "../../api/top-extensions";

test("an enabled MCP with expired credentials needs reconnection before it can show as a row", () => {
  const panel = deriveAgentExtensions({
    agentId: "pif",
    catalog: [],
    mcp: { canConfigureTeam: true, servers: [{
      name: "atlas", title: "Atlas MCP", type: "http", auth: "oauth",
      state: "needs_reconnect", personalState: "needs_reconnect", readOnly: false,
    }] },
    top: EMPTY_TOP_EXTENSIONS,
  });
  expect(panel.rows).toEqual([]);
  expect(panel.onCount).toBe(0);
  expect(panel.attention).toBe("Atlas MCP needs you to reconnect");
  expect(panel.notices).toEqual([expect.objectContaining({
    message: "Atlas MCP needs you to reconnect.",
    label: "Reconnect",
  })]);
});

function extension(id: string, displayName: string, overrides: Partial<ExtensionCatalogEntry> = {}): ExtensionCatalogEntry {
  return {
    id, displayName, description: "Search and retrieval", enabled: true, configured: true,
    builtIn: false, configurable: true, missingConfig: [], managedAtRoot: false, configJsonSchema: null,
    requiredSecrets: [], advancedConfigFields: [], configValues: {}, configRoutePath: null,
    oauth: null, tier: "auto-form", ...overrides,
  };
}

test("filters and orders the catalog, preserving configured off rows and describing missing settings", () => {
  const panel = deriveAgentExtensions({
    agentId: "pif@studio",
    requester: { ready: true, unknown: false, multiUser: true, isSuperadmin: false,
      isExtensionEnabled: (id) => ["amber", "scheduler", "webhooks"].includes(id) },
    catalog: [
      extension("echo", "Echo", { enabled: false }),
      extension("amber", "Amber", { tier: "bespoke-route", configRoutePath: "/agents/pif/amber", configured: false, canConfigureTeam: false }),
      extension("cedar", "Cedar", { enabled: false, requiredSecrets: ["key"], configValues: { key: "present" } }),
      extension("grove", "Grove", { managedAtRoot: true }),
      extension("system", "Admin tools"),
      extension("webhooks", "Webhooks"),
    ],
    mcp: { canConfigureTeam: true, servers: [
      { name: "atlas", title: "Atlas MCP", url: "https://atlas.example/mcp", type: "http", auth: "oauth",
        state: "connected", teamState: "connected", readOnly: false, shared: true, enabled: true },
      { name: "hidden", title: "Hidden", type: "stdio", auth: "stdio", state: "disconnected", readOnly: true, shared: true, enabled: false },
    ] },
    top: { extensions: ["grove"], mcp: [], system: { extensions: ["system"], mcp: [] } },
  });
  expect(panel.notices).toEqual([]);
  expect(panel.onCount).toBe(5);
  expect(panel.rows.map(({ name, status }) => [name, status])).toEqual([
    ["Grove", "Search and retrieval"], ["Amber", "Needs configuration"], ["Atlas MCP", "https://atlas.example/mcp"],
    ["Cedar", "Off"], ["Scheduler", "Runs scheduled jobs"], ["Webhooks", "Search and retrieval"],
  ]);
  expect(panel.rows[0].toggle?.disabled).toBe("Configured in agent.yaml — edit the file to change.");
  expect(panel.rows[1]).toMatchObject({ toggle: { disabled: "Ask an agent manager" } });
  expect(panel.rows.map((row) => row.href)).toEqual([undefined, undefined, undefined, undefined,
    "/chat/pif%40studio?panel=jobs", "/chat/pif%40studio?panel=webhooks"]);
  expect(panel.rows.slice(-2).map((row) => row.toggle)).toEqual([undefined, undefined]);
});

test("shows system items and counts account notices for a superadmin", () => {
  const catalog = [
    extension("system", "Audit trail"),
    extension("atlas", "Atlas", { oauth: { provider: "atlas", scopes: [] } }),
    extension("cedar", "Cedar", { oauth: { provider: "cedar", scopes: [] } }),
  ];
  const panel = deriveAgentExtensions({
    agentId: "pif",
    catalog,
    requester: { ready: true, unknown: false, multiUser: true, isSuperadmin: true, isExtensionEnabled: () => false },
    top: { ...EMPTY_TOP_EXTENSIONS, system: { extensions: ["system"], mcp: [] } },
  });
  expect(panel.rows.map((row) => row.name)).toEqual(["Audit trail"]);
  expect(panel.onCount).toBe(1);
  expect(panel.notices.map((notice) => notice.id)).toEqual(["atlas", "cedar"]);
  expect(panel.attention).toBe("2 extensions need your account");
});

test("offers unused extensions and shared servers in Top order with gateway permissions", () => {
  const panel = deriveAgentExtensions({
    agentId: "pif",
    requester: { ready: true, unknown: false, multiUser: true, isSuperadmin: false,
      isExtensionEnabled: (id) => id === "workbench" },
    catalog: [
      extension("mcp", "MCP", { enabled: false }),
      extension("webhooks", "Webhooks", { enabled: false }),
      extension("audit", "Audit", { enabled: false }),
      extension("active", "Active"),
      extension("configured", "Configured", { enabled: false, requiredSecrets: ["key"], configValues: { key: true } }),
      extension("grove", "Grove", { enabled: false, tier: "toggle-only", managedAtRoot: true }),
      extension("birch", "birch", { enabled: false, tier: "toggle-only", oauth: { provider: "birch", scopes: [] } }),
      extension("workbench", "Workbench", { enabled: false, tier: "bespoke-route", configRoutePath: "/agents/pif/workbench" }),
    ],
    mcp: { canConfigureTeam: false, servers: [{
      name: "atlas", title: "Atlas MCP", url: "https://atlas.example/mcp", type: "http", auth: "none",
      state: "disconnected", readOnly: false, shared: true, enabled: false,
    }] },
    top: { extensions: ["workbench"], mcp: [], system: { extensions: ["audit"], mcp: [] } },
  });
  expect(panel.addable).toMatchObject([
    { name: "Workbench", mode: "in-place" },
    { name: "Atlas MCP", mode: "in-place", description: "https://atlas.example/mcp", disabled: "Ask an agent manager" },
    { name: "birch", mode: "setup" },
    { name: "Grove", mode: "in-place", disabled: "Configured in agent.yaml — edit the file to change." },
  ]);
});

test("marks system extensions, MCP servers, Scheduler and Webhooks for a multi-user superadmin only", () => {
  const catalog = [
    extension("system", "Audit trail"),
    extension("plain", "Plain"),
    extension("webhooks", "Webhooks"),
  ];
  const mcp = { canConfigureTeam: true, servers: [
    { name: "atlas", title: "Atlas MCP", url: "https://atlas.test/mcp/", type: "http" as const, auth: "none" as const, state: "connected" as const, readOnly: true },
    { name: "birch", title: "Birch MCP", url: "https://birch.test/mcp", type: "http" as const, auth: "none" as const, state: "connected" as const, readOnly: true },
  ] };
  const top = { extensions: ["system", "scheduler", "webhooks"], mcp: ["https://atlas.test/mcp"], system: { extensions: ["system", "scheduler", "webhooks"], mcp: ["https://atlas.test/mcp"] } };
  const base = { agentId: "pif", catalog, mcp, top, requester: {
    ready: true, unknown: false, multiUser: true, isSuperadmin: true,
    isExtensionEnabled: (id: string) => ["scheduler", "webhooks"].includes(id),
  } };
  const rows = deriveAgentExtensions(base).rows;
  const systemOf = (name: string) => rows.find((row) => row.name === name)?.system;
  expect([systemOf("Audit trail"), systemOf("Atlas MCP"), systemOf("Scheduler"), systemOf("Webhooks"), systemOf("Plain"), systemOf("Birch MCP")])
    .toEqual([true, true, true, true, false, false]);

  const single = deriveAgentExtensions({ ...base, requester: { ...base.requester, multiUser: false } }).rows;
  expect(single.some((row) => row.system === true)).toBe(false);

  const member = deriveAgentExtensions({ ...base, requester: { ...base.requester, isSuperadmin: false } }).rows;
  expect(member.map((row) => row.name)).toEqual(["Birch MCP", "Plain"]);
  expect(member.some((row) => row.system === true)).toBe(false);
});

test.each([
  { loaded: true, mode: "in-place" },
  { loaded: false, mode: "setup" },
])("an extension with its own config page is added with mode $mode when loaded is $loaded", ({ loaded, mode }) => {
  const panel = deriveAgentExtensions({
    agentId: "pif",
    requester: { ready: true, unknown: false, multiUser: false, isSuperadmin: false, isExtensionEnabled: () => loaded },
    catalog: [extension("workbench", "Workbench", { enabled: false, tier: "bespoke-route", configRoutePath: "/agents/pif/workbench" })],
    top: EMPTY_TOP_EXTENSIONS,
  });
  expect(panel.addable).toMatchObject([{ name: "Workbench", mode }]);
});
