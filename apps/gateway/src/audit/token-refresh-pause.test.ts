import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExtensionContext, GatewayConfig } from "@mage/shared";

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "refresh-pause-"));
  vi.stubEnv("MAGE_HOME", home);
  vi.resetModules();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

it("keeps a paused job paused through a token refresh, and resumes it on a connect", async () => {
  const { agentEventBus } = await import("../agents/events.js");
  const { recordSettingsChange } = await import("./store.js");
  const { OAuthService } = await import("../oauth/service.js");
  const { OAuthConnectionStore } = await import("../oauth/store.js");
  const { TokenCipher } = await import("../oauth/crypto.js");
  const { schedulerExtension, getScheduler } = await import("@mage/extension-scheduler");

  const { registerOAuthProvider } = await import("@mage/shared");
  registerOAuthProvider({ id: "google", displayName: "Google", authorizeUrl: "https://idp.test.invalid/authorize", tokenUrl: "https://idp.test.invalid/token", defaultScopes: [] });
  const workspace = path.join(home, "atlas");
  const pausedReason = { kind: "credentials", integration: "Google", connectPath: "/chat/atlas", at: "2026-12-01T08:00:00.000Z" };
  fs.mkdirSync(path.join(workspace, "cron"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "cron/jobs.json"), JSON.stringify({ version: 1, jobs: [{
    id: "digest", name: "Morning digest", enabled: false, pausedReason,
    schedule: { cron: "0 8 * * *", tz: "UTC" }, payload: { message: "Digest" },
  }] }));
  const agent = { id: "atlas", name: "Atlas", workspace };
  const config = {
    version: 3, agents: [agent], extensions: { scheduler: { enabled: true } },
    oauth: { redirectBaseUrl: "http://localhost:4000", providers: { google: { clientId: "id", clientSecret: "secret" } } },
  } as unknown as GatewayConfig;
  const ctx = {
    getConfig: () => config,
    getDataDir: () => home,
    getAgents: () => config.agents,
    getAgent: () => config.agents[0],
    resolveWorkspaceDir: () => workspace,
    isAgentActive: () => true,
    subscribe: (event: string, handler: (payload: unknown) => void) => {
      agentEventBus.on(event, handler);
      return () => agentEventBus.off(event, handler);
    },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as ExtensionContext;
  try {
    await schedulerExtension.start(ctx);
    const scheduler = getScheduler();
    const store = new OAuthConnectionStore(path.join(home, "oauth"), new TokenCipher("refresh-test-key"));
    store.save({
      agentId: "atlas", provider: "google", accessToken: "old", refreshToken: "refresh", scopes: [],
      expiresAt: Date.now() - 1000, connectedAt: Date.now(), updatedAt: Date.now(),
    });
    const oauth = new OAuthService({
      store,
      loadConfig: () => config,
      fetchImpl: async () => Response.json({ access_token: "new", expires_in: 3600, token_type: "Bearer" }),
    });

    expect(await oauth.resolveToken("atlas", { provider: "google" })).toMatchObject({ connected: true, accessToken: "new" });
    expect((await scheduler.list("atlas"))[0]).toMatchObject({ enabled: false, pausedReason });

    recordSettingsChange({
      action: "oauth.connect", agentId: "atlas", targetType: "oauth", targetId: "google", scope: "team",
      changes: [{ field: "credentials", secret: "set" }],
    });
    await vi.waitFor(async () => expect((await scheduler.list("atlas"))[0]).toMatchObject({ enabled: true }));
  } finally {
    await schedulerExtension.stop();
  }
});
