import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

const expired = { type: "oauth", access: "fake-access", refresh: "fake-refresh", expires: 0 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([
  { source: "owned" as const, saved: { anthropic: expired }, text: "Mage can’t use your Claude subscription. Sign in again, or pick another model.", page: "providers" },
  { source: "environment" as const, saved: {}, text: "Environment credential is not available. Check your configuration or pick another source.", page: undefined },
])("marks a failed $source login for the Providers page, also after a restart", async ({ source, saved, text, page }) => {
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    String(input instanceof Request ? input.url : input).startsWith("https://platform.claude.com/")
      ? Promise.resolve(Response.json({ error: "invalid_grant" }, { status: 400 }))
      : realFetch(input, init)));
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  vi.stubEnv("ANTHROPIC_OAUTH_TOKEN", "");
  const gateway = await startDurableTestGateway({ realModel: { provider: "anthropic", model: "claude-sonnet-4-6" } });
  try {
    await gateway.configure("claude-sonnet-4-6", "", source);
    await fs.writeFile(path.join(gateway.home, "auth.json"), JSON.stringify(saved), { mode: 0o600 });
    await gateway.postMessage("local", "Count the pears", { clientSendId: "count" });
    const item = (await gateway.waitForIdle("local")).items.at(-1)!;
    expect(item).toMatchObject({ role: "failure", text });
    expect((item as { page?: string }).page).toBe(page);
    await gateway.restart();
    const history = await gateway.history("local", "?view=full");
    expect(history.messages.at(-1)?.meta?.failure?.page).toBe(page);
  } finally {
    await gateway.close();
  }
}, 30_000);
