import { afterEach, expect, test, vi } from "vitest";
import { fetchAgentMcpConnections, fetchMcpStatus } from "./connections";

afterEach(() => vi.unstubAllGlobals());

function mockServers(team: unknown[], personal: unknown[]) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/mcp/oauth/status")) {
      return Response.json({ servers: url.includes("scope=personal") ? personal : team });
    }
    if (url.includes("/api/mcp/servers")) return Response.json({ servers: [], canConfigureTeam: true });
    return new Response(null, { status: 404 });
  }));
}

test("drops unconnected OAuth servers and static-only servers, and keeps connected ones", async () => {
  mockServers([
    { name: "hollow", auth: "oauth", state: "disconnected" },
    { name: "atlas", auth: "oauth", state: "connected" },
    { name: "local", auth: "static", state: "static" },
  ], [
    { name: "hollow", auth: "oauth", state: "disconnected" },
    { name: "atlas", auth: "oauth", state: "connected" },
    { name: "local", auth: "static", state: "static" },
  ]);
  const rows = await fetchAgentMcpConnections("scribe", true);
  expect(rows.map((row) => [row.id, row.personal, row.team])).toEqual([["atlas", true, true]]);
  expect(rows[0]?.needsReconnect).toEqual({ personal: false, team: false });
});

test("fills needsReconnect per scope for MCP grants", async () => {
  mockServers([
    { name: "atlas", auth: "oauth", state: "needs_reconnect" },
    { name: "cedar", auth: "oauth", state: "connected" },
  ], [
    { name: "atlas", auth: "oauth", state: "connected" },
    { name: "cedar", auth: "oauth", state: "needs_reconnect" },
  ]);
  const rows = await fetchAgentMcpConnections("scribe", true);
  expect(rows.map(({ id, personal, team, needsReconnect }) => ({ id, personal, team, needsReconnect }))).toEqual([
    { id: "atlas", personal: true, team: true, needsReconnect: { personal: false, team: true } },
    { id: "cedar", personal: true, team: true, needsReconnect: { personal: true, team: false } },
  ]);
});

test("counts a static team scope as connected for an OAuth server", async () => {
  mockServers([
    { name: "atlas", auth: "oauth", state: "static" },
  ], [
    { name: "atlas", auth: "oauth", state: "disconnected" },
  ]);
  const rows = await fetchAgentMcpConnections("scribe", true);
  expect(rows.map(({ id, personal, team, needsReconnect }) => ({ id, personal, team, needsReconnect }))).toEqual([
    { id: "atlas", personal: false, team: true, needsReconnect: { personal: false, team: false } },
  ]);
});

test("reports an MCP status timeout", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("timeout", "TimeoutError"); }));
  await expect(fetchMcpStatus("scribe", "team")).rejects.toThrow("MCP connection status timed out");
});
