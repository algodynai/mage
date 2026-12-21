// @vitest-environment jsdom
import { expect, test } from "vitest";
import { countNeedingReconnect } from "./agent-connections";

const row = (kind: "oauth" | "extension" | "mcp", personal: boolean, team: boolean) => ({
  kind, needsReconnect: { personal, team },
});

test("counts personal reconnects for a multi-user member and team reconnects only for a team admin", () => {
  const rows = [row("oauth", true, false), row("mcp", false, true), row("oauth", true, true), row("extension", true, true)];
  expect(countNeedingReconnect({ ready: true, singleUser: false, rows, canConfigureExtensionsTeam: false, canConfigureMcpTeam: false })).toBe(2);
  expect(countNeedingReconnect({ ready: true, singleUser: false, rows, canConfigureExtensionsTeam: true, canConfigureMcpTeam: true })).toBe(3);
});

test("uses the catalog permission for sign-in rows and the MCP list permission for MCP rows", () => {
  const rows = [row("oauth", false, true), row("mcp", false, true)];
  expect(countNeedingReconnect({ ready: true, singleUser: false, rows, canConfigureExtensionsTeam: true, canConfigureMcpTeam: false })).toBe(1);
  expect(countNeedingReconnect({ ready: true, singleUser: false, rows, canConfigureExtensionsTeam: false, canConfigureMcpTeam: true })).toBe(1);
});

test("always counts a team reconnect on single-user and never counts a personal one", () => {
  const rows = [row("oauth", true, false), row("mcp", false, true)];
  expect(countNeedingReconnect({ ready: true, singleUser: true, rows, canConfigureExtensionsTeam: false, canConfigureMcpTeam: false })).toBe(1);
});

test("counts nothing while the list is not ready", () => {
  const rows = [row("oauth", true, true)];
  expect(countNeedingReconnect({ ready: false, singleUser: false, rows, canConfigureExtensionsTeam: true, canConfigureMcpTeam: true })).toBe(0);
});
