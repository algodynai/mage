// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { capabilities, resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { subscribeToRealtime } from "./realtime-client";

beforeEach(() => {
  resetCapabilitiesForTests();
  setCapabilitiesForTests({ multiUser: false });
});

afterEach(() => vi.unstubAllGlobals());

/** Opens a realtime subscription and closes its socket with `code`. The gateway now reports multi-user. */
async function closeRealtimeSocket(code: number) {
  const reads = vi.fn(async () => new Response(JSON.stringify({ version: 2, extensions: { multiUser: true }, agents: [], multiUser: true })));
  vi.stubGlobal("fetch", reads);
  const socket = { readyState: WebSocket.OPEN, send() {}, close() {} } as unknown as WebSocket;
  const stop = subscribeToRealtime({ interests: [{ type: "status" }], onEvent() {}, socketFactory: () => socket });
  socket.onclose?.({ code } as CloseEvent);
  await new Promise((resolve) => setTimeout(resolve, 0));
  stop();
  return reads;
}

describe("realtime socket close", () => {
  it("reads the capabilities again after the gateway refuses a single-user socket", async () => {
    await closeRealtimeSocket(1008);
    await vi.waitFor(() => expect(capabilities.multiUser).toBe(true));
  });

  it("does not read them after another close code", async () => {
    const reads = await closeRealtimeSocket(1006);
    expect(reads).not.toHaveBeenCalled();
    expect(capabilities.multiUser).toBe(false);
  });
});
