// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { capabilities, resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { deviceSignedOut, resetDeviceSignInForTests } from "../lib/device-sign-in";
import { subscribeToRealtime } from "./realtime-client";

beforeEach(() => {
  resetCapabilitiesForTests();
  resetDeviceSignInForTests();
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

describe("a refused reconnect", () => {
  /** A browser gives a refused upgrade as code 1006, with no status. The gateway refuses the device. */
  async function closeSocket(remoteAccess: "device" | "computer", { opened = false, down = false } = {}) {
    setCapabilitiesForTests({ multiUser: false, remoteAccess });
    const reads = vi.fn(async () => {
      if (down) throw new TypeError("Failed to fetch");
      return Response.json({ error: "device_sign_in_required" }, { status: 401 });
    });
    vi.stubGlobal("fetch", reads);
    const socket = { readyState: WebSocket.OPEN, send() {}, close() {} } as unknown as WebSocket;
    const stop = subscribeToRealtime({ interests: [{ type: "status" }], onEvent() {}, socketFactory: () => socket });
    if (opened) socket.onopen?.({} as Event);
    socket.onclose?.({ code: 1006 } as CloseEvent);
    await new Promise((resolve) => setTimeout(resolve, 0));
    stop();
    return reads;
  }

  it("finds that a device is signed out when its socket never opened", async () => {
    await closeSocket("device");
    await vi.waitFor(() => expect(deviceSignedOut()).toBe(true));
  });

  it("changes nothing on a device without a network", async () => {
    const reads = await closeSocket("device", { down: true });
    expect(reads).toHaveBeenCalledOnce();
    expect(deviceSignedOut()).toBe(false);
    expect(capabilities.remoteAccess).toBe("device");
  });

  it.each([["a socket that opened", "device", true], ["the computer", "computer", false]] as const)("asks nothing for %s", async (_case, remoteAccess, opened) => {
    const reads = await closeSocket(remoteAccess, { opened });
    expect(reads).not.toHaveBeenCalled();
    expect(deviceSignedOut()).toBe(false);
  });
});
