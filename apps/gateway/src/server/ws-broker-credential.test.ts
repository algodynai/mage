import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentEventBus, DEVICE_OFFLINE_CALL_TEXT, DEVICE_PROTOCOL_VERSION } from "@mage/shared";
import type { ExtensionRuntime } from "../extensions/runtime.js";
import { getDeviceRegistry, resetDeviceRegistry } from "../relay/device-registry.js";
import { waitFor } from "../relay/device-test-server.js";

const { runAgent } = vi.hoisted(() => ({ runAgent: vi.fn() }));
vi.mock("../config/index.js", () => ({ getAgent: () => ({ id: "alpha" }), isAgentActive: () => true }));
vi.mock("../agents/index.js", () => ({
  runAgent, agentEventBus: new AgentEventBus(), isStreaming: () => false, getSessionCurrentTurn: () => null,
}));
vi.mock("../sessions/index.js", () => ({ getSessionEntry: vi.fn() }));
vi.mock("./run-request.js", () => ({ normalizeRunRequest: async (params: unknown) => ({ type: "run", params }) }));

/** A key that the remote can revoke at any time. The tests flip `keyActive` the way a revoke would. */
let keyActive: boolean;
/** The live multi-user setting and the session of the next upgrade request. The live-switch tests flip them. */
let multiUser: boolean;
let session: object | null;
let activity: (agentId: string, owner: string) => void;
/** The access check of an agent. A test can hold it to keep a send in flight. */
let access: () => Promise<boolean>;
let server: Server;
let broker: InstanceType<typeof import("./ws-broker.js").WsBroker>;
let port: number;
const sockets: WebSocket[] = [];

const bearerContext = { user: { id: "user-1" }, session: { id: "apikey:key-1", userId: "user-1" } };
const cookieContext = { user: { id: "user-1" }, session: { id: "session-1", userId: "user-1" } };

async function start(context: object, recheckMs = 30, { keys = true } = {}) {
  session = context;
  const { WsBroker } = await import("./ws-broker.js");
  server = createServer();
  const durableWeb = { onActivity: (listener: typeof activity) => { activity = listener; return () => {}; } };
  broker = new WsBroker({ recheckMs, durableWeb: durableWeb as never });
  broker.attach(server, {
    isMultiUserEnabled: () => multiUser,
    validateWebSocketRequest: async () => session as never,
    canAccessAgent: () => access(),
    getExtensionRuntime: () => ({} as ExtensionRuntime),
    ...(keys && { isAuthContextActive: (authContext) => !authContext.session.id.startsWith("apikey:") || keyActive }),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
}

function open(pathname: "/ws" | "/ws/device"): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${pathname}`);
  sockets.push(ws);
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

const closeCode = (ws: WebSocket) => new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));

beforeEach(() => {
  keyActive = true;
  multiUser = true;
  access = async () => true;
  resetDeviceRegistry();
  runAgent.mockReset();
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  broker.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("chat socket of a key", () => {
  it("closes an idle socket after the key stops", async () => {
    await start(bearerContext);
    const ws = await open("/ws");
    const closed = closeCode(ws);
    keyActive = false;
    expect(await closed).toBe(1008);
  });

  it("closes at the next client action and runs nothing", async () => {
    // A slow timer shows that the action itself checks the key.
    await start(bearerContext, 60_000);
    const ws = await open("/ws");
    keyActive = false;
    const closed = closeCode(ws);
    ws.send(JSON.stringify({ type: "send", agentId: "alpha", message: "hello" }));
    expect(await closed).toBe(1008);
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("sends no event after the key stops, also right after an earlier send worked", async () => {
    // A slow timer and a send in the same moment show that the send path reads the key state each time.
    await start(bearerContext, 60_000);
    const ws = await open("/ws");
    const messages: string[] = [];
    ws.on("message", (data) => messages.push(data.toString()));
    const { agentEventBus } = await import("../agents/index.js");
    agentEventBus.emit("subagent.changed", { type: "subagent_changed", owner: bearerContext.session.userId, runId: "before", status: "done" });
    await waitFor(() => messages.length === 1);
    const closed = closeCode(ws);
    keyActive = false;
    agentEventBus.emit("subagent.changed", { type: "subagent_changed", owner: bearerContext.session.userId, runId: "after", status: "done" });
    expect(await closed).toBe(1008);
    expect(messages.filter((message) => message.includes("after"))).toEqual([]);
  });

  it("keeps a cookie session open whatever the key state is", async () => {
    await start(cookieContext);
    const ws = await open("/ws");
    keyActive = false;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe("device socket of a key", () => {
  async function hello(ws: WebSocket) {
    ws.send(JSON.stringify({ type: "hello", protocolVersion: DEVICE_PROTOCOL_VERSION, deviceName: "laptop" }));
    await waitFor(() => getDeviceRegistry().has("user-1"));
  }

  it("fails a call and closes the socket after the key stops", async () => {
    await start(bearerContext);
    const ws = await open("/ws/device");
    await hello(ws);
    const closed = closeCode(ws);
    // A call that waits for a result fails when the socket closes.
    const pending = getDeviceRegistry().call("user-1", { tool: "device_read", args: {} } as never);
    const settled = pending.then(() => "result", (error: Error) => error.message);
    keyActive = false;
    expect(await closed).toBe(1008);
    expect(await settled).toContain(DEVICE_OFFLINE_CALL_TEXT);
    await waitFor(() => !getDeviceRegistry().has("user-1"));
    await expect(getDeviceRegistry().call("user-1", { tool: "device_read", args: {} } as never)).rejects.toThrow(DEVICE_OFFLINE_CALL_TEXT);
  });

  it("closes an idle device socket after the key stops", async () => {
    await start(bearerContext);
    const ws = await open("/ws/device");
    await hello(ws);
    keyActive = false;
    expect(await closeCode(ws)).toBe(1008);
  });

  it("keeps a device socket of an active key online", async () => {
    await start(bearerContext);
    const ws = await open("/ws/device");
    await hello(ws);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(getDeviceRegistry().has("user-1")).toBe(true);
  });
});

async function linkLocalDevice() {
  const ws = await open("/ws/device");
  ws.send(JSON.stringify({ type: "hello", protocolVersion: DEVICE_PROTOCOL_VERSION, deviceName: "laptop" }));
  await waitFor(() => getDeviceRegistry().has("local"));
  return ws;
}

describe("live switch of multi-user", () => {
  /** A single-user gateway: no upgrade request has a session. */
  async function startSingleUser(recheckMs = 30, options?: { keys: boolean }) {
    multiUser = false;
    await start(cookieContext, recheckMs, options);
    session = null;
  }

  it.each(["/ws", "/ws/device"] as const)("refuses %s without a session while multi-user is on", async (pathname) => {
    await startSingleUser();
    await open(pathname);
    multiUser = true;
    await expect(open(pathname)).rejects.toThrow("401");
    multiUser = false;
    expect((await open(pathname)).readyState).toBe(WebSocket.OPEN);
  });

  it.each(["adapter with a key check", "adapter without a key check"])("closes idle chat and device sockets without a session (%s)", async (adapter) => {
    await startSingleUser(30, { keys: adapter === "adapter with a key check" });
    const chat = await open("/ws");
    const device = await linkLocalDevice();
    const codes = Promise.all([closeCode(chat), closeCode(device)]);
    multiUser = true;
    expect(await codes).toEqual([1008, 1008]);
  });

  it("gives an old socket no event", async () => {
    // A slow timer shows that the event itself checks the setting.
    await startSingleUser(60_000);
    const ws = await open("/ws");
    const messages: string[] = [];
    ws.on("message", (data) => messages.push(data.toString()));
    const closed = closeCode(ws);
    multiUser = true;
    const { agentEventBus } = await import("../agents/index.js");
    agentEventBus.emit("orchestrator.workflow.changed", { type: "orchestrator.workflow.changed" });
    expect(await closed).toBe(1008);
    expect(messages).toEqual([]);
  });

  it("starts no run for a message of an old socket", async () => {
    // A slow timer shows that the message itself checks the setting.
    await startSingleUser(60_000);
    const ws = await open("/ws");
    const closed = closeCode(ws);
    multiUser = true;
    ws.send(JSON.stringify({ type: "send", agentId: "alpha", message: "hello" }));
    expect(await closed).toBe(1008);
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("starts no run for a send that is still in flight at the switch", async () => {
    await startSingleUser();
    const ws = await open("/ws");
    let allow = () => {};
    const asked = new Promise<void>((resolve) => {
      access = () => new Promise<boolean>((answer) => { allow = () => answer(true); resolve(); });
    });
    ws.send(JSON.stringify({ type: "send", agentId: "alpha", message: "hello" }));
    await asked;
    const closed = closeCode(ws);
    multiUser = true;
    expect(await closed).toBe(1008);
    allow();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("fails a call that waits on an old device socket", async () => {
    await startSingleUser();
    const device = await linkLocalDevice();
    const closed = closeCode(device);
    const pending = getDeviceRegistry().call("local", { tool: "device_read", args: {} } as never);
    const settled = pending.then(() => "result", (error: Error) => error.message);
    multiUser = true;
    expect(await closed).toBe(1008);
    expect(await settled).toContain(DEVICE_OFFLINE_CALL_TEXT);
  });

  it("sends an old socket no activity of the local owner, and a signed-in socket its own only", async () => {
    await startSingleUser(60_000);
    const old = await open("/ws");
    const seen = { old: [] as string[], signedIn: [] as string[] };
    const agents = (data: { toString(): string }) => (JSON.parse(data.toString()) as { agentId: string }).agentId;
    old.on("message", (data) => seen.old.push(agents(data)));
    old.send(JSON.stringify({ type: "subscribeStatus" }));
    await waitFor(() => { activity("before", "local"); return seen.old.length > 0; });
    multiUser = true;
    session = cookieContext;
    const signedIn = await open("/ws");
    signedIn.on("message", (data) => seen.signedIn.push(agents(data)));
    signedIn.send(JSON.stringify({ type: "subscribeStatus" }));
    await waitFor(() => { activity("own", "user-1"); return seen.signedIn.length > 0; });
    activity("of-local", "local");
    activity("of-other", "user-2");
    activity("last", "user-1");
    await waitFor(() => seen.signedIn.includes("last"));
    expect(new Set(seen.signedIn)).toEqual(new Set(["own", "last"]));
    expect(new Set(seen.old)).toEqual(new Set(["before"]));
  });
});
