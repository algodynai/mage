import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsAuditEntry } from "@mage/shared";

const entry = {
  action: "oauth.connect", agentId: "atlas", targetType: "oauth", targetId: "google", scope: "team" as const,
  actorUserId: "alice", actorEmail: "alice@test.invalid", changes: [{ field: "credentials", secret: "set" as const }],
};

describe("account connected event", () => {
  let home: string;
  let record: (entry: SettingsAuditEntry) => void;
  let events: unknown[];

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "connect-event-"));
    vi.stubEnv("MAGE_HOME", home);
    vi.resetModules();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { agentEventBus } = await import("../agents/events.js");
    record = (await import("./store.js")).recordSettingsChange;
    events = [];
    agentEventBus.on("account.connected", (event: unknown) => events.push(event));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it.each(["oauth.connect", "mcp.connect", "extension.personal_update", "extension.update"])("sends one event for %s", (action) => {
    record({ ...entry, action });
    expect(events).toEqual([{ agentId: "atlas", scope: "team" }]);
  });

  it("names the user of a personal connect and holds no secret", () => {
    record({ ...entry, scope: "personal" });
    expect(events).toEqual([{ agentId: "atlas", scope: "personal", userId: "alice" }]);
  });

  it.each<[string, Partial<SettingsAuditEntry>]>([
    ["a removed secret", { action: "extension.update", changes: [{ field: "apiKey", secret: "removed" }] }],
    ["a plain setting", { action: "extension.update", changes: [{ field: "region", before: "eu", after: "us" }] }],
    ["an MCP server change", { action: "mcp.server.update" }],
  ])("sends nothing for %s", (_name, change) => {
    record({ ...entry, ...change });
    expect(events).toEqual([]);
  });

  it("sends the event when the audit database write fails", () => {
    fs.mkdirSync(path.join(home, "audit.db"));
    record(entry);
    expect(console.warn).toHaveBeenCalledWith("[audit] Failed to record settings change");
    expect(events).toHaveLength(1);
  });
});
