import { afterEach, expect, it, vi } from "vitest";
import type { AgentConfig, ExtensionContext } from "@mage/shared";
import { heartbeatExtension } from "./index.js";
import { onHeartbeatEvent } from "./runner.js";

afterEach(async () => {
  await heartbeatExtension.stop();
  vi.useRealTimers();
});

it("starts and stops with the scheduler switch, and keeps its timers on other reloads", async () => {
  vi.useFakeTimers();
  let enabled = false;
  const agent = { id: "a", name: "a", heartbeat: { every: "10m" } } as AgentConfig;
  // No delivery channel: each due heartbeat reports "skipped", with no model run.
  await heartbeatExtension.start({
    getConfig: () => ({ extensions: { scheduler: { enabled } } }),
    getAgents: () => [agent],
    getAgent: () => agent,
    getSessionEntry: async () => undefined,
    isAgentStreaming: () => false,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as ExtensionContext);
  let beats = 0;
  const unsubscribe = onHeartbeatEvent(() => { beats += 1; });
  const minutes = (count: number) => vi.advanceTimersByTimeAsync(count * 60_000);
  const reload = () => heartbeatExtension.onConfigReload!();

  await minutes(20);
  expect(beats).toBe(0);

  enabled = true;
  await reload();
  await minutes(9);
  await reload(); // Same switch: the interval goes on.
  await minutes(1);
  expect(beats).toBe(1);

  enabled = false;
  await reload();
  await minutes(30);
  expect(beats).toBe(1);
  unsubscribe();
});
