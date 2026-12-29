import type { JobTickInput } from "@mage/shared";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createConnection, createServer, type AddressInfo, type Socket } from "node:net";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { DEVICE_PROTOCOL_VERSION, parseDeviceLinkMessage, type DeviceLinkMessage, type Extension, type FeedWindow } from "@mage/shared";
import { expect, vi } from "vitest";
import { WebSocket } from "ws";
import { createFileRemoteGatewayStore } from "../relay/store.js";
import { startDurableTestGateway } from "./durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type Steps = Parameters<Gateway["script"]>;

/**
 * A dropped device link reconnects within milliseconds instead of backing off for seconds, and a gateway re-reads
 * its links four times a second. Both gateways read these at startup: the hub while it boots, the desktop child
 * from the environment it inherits.
 */
function fastDeviceLinks() {
  vi.stubEnv("MAGE_DEVICE_LINK_RECONNECT_MIN_MS", "100");
  vi.stubEnv("MAGE_DEVICE_LINK_RECONNECT_MAX_MS", "500");
  vi.stubEnv("MAGE_DEVICE_LINK_CHECK_MS", "250");
}

export function latch<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

export async function startDesktop(origin: string, key: string, linkName: string, extraConfig?: Record<string, unknown>, pilotName = "pilot") {
  fastDeviceLinks();
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "mage-room-desktop-"));
  await fs.mkdir(path.join(home, ".mage"));
  const links = createFileRemoteGatewayStore(path.join(home, ".mage", "remote-gateways.json"));
  links.save({ name: linkName, url: origin, token: key });
  const boot = async () => {
    const child = spawn(process.execPath, ["--conditions=development", "--import", "tsx",
      fileURLToPath(new URL("../relay/remote-gateway.fixture.ts", import.meta.url))], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: { ...process.env, FIXTURE_HOME: home, FIXTURE_AGENTS: `pilot:${pilotName},scout,Iris`, FIXTURE_LEND_ROOMS: "1",
        FIXTURE_REPLY: "Checked by the local pilot.", FIXTURE_CONFIG: JSON.stringify(extraConfig ?? {}) },
    });
    const exited = once(child, "exit");
    const stop = async () => {
      if (child.connected) child.disconnect();
      child.kill("SIGTERM");
      const deadline = setTimeout(() => child.kill("SIGKILL"), 4_000);
      try { await exited; }
      finally { clearTimeout(deadline); }
    };
    try {
      let output = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        for (const line of chunk.toString().split("\n")) if (/^\[(rooms|agent-runs)\]/.test(line)) console.warn(line);
      });
      const port = await new Promise<number>((resolve, reject) => {
        child.stdout?.on("data", (chunk: Buffer) => {
          output += chunk.toString();
          const match = /PORT (\d+)/.exec(output);
          if (match) resolve(Number(match[1]));
        });
        void exited.then(() => reject(new Error("Room desktop exited before listening: " + output)), reject);
      });
      return { child, port, stop };
    } catch (error) {
      await stop();
      throw error;
    }
  };
  const remove = () => fs.rm(home, { recursive: true, force: true });
  let running = await boot().catch(async (error: unknown) => { await remove(); throw error; });
  const loadScript = async (script: Steps, gate?: string, held?: Steps[number]) => {
    const answer = once(running.child, "message", { signal: AbortSignal.timeout(3_000) });
    running.child.send({ script, gate, held });
    await answer;
  };
  return {
    close: async () => { try { await running.stop(); } finally { await remove(); } },
    /** Stops the desktop process. `start` boots it again with the same home. */
    stop: () => running.stop(),
    async start() { running = await boot(); },
    links, dataDir: path.join(home, ".mage"),
    request: (pathname: string, init?: RequestInit) => fetch("http://127.0.0.1:" + running.port + pathname, init),
    /** A page socket of the desktop. */
    async socket() {
      const socket = new WebSocket("ws://127.0.0.1:" + running.port + "/ws");
      await once(socket, "open", { signal: AbortSignal.timeout(3_000) });
      return socket;
    },
    script: (...script: Steps) => loadScript(script),
    /** Runs a job of the desktop. It needs `FIXTURE_JOBS=1`. */
    tick: (input: Omit<Extract<JobTickInput, { owner: string }>, "signal">) => { running.child.send({ tick: input }); },
    /** The messages of each model request of this run of the process. */
    async prompts() {
      const answer = once(running.child, "message", { signal: AbortSignal.timeout(3_000) });
      running.child.send({ prompts: true });
      return (await answer)[0].prompts as string;
    },
    async callCount() {
      const answer = once(running.child, "message", { signal: AbortSignal.timeout(3_000) });
      running.child.send({ count: true });
      return (await answer)[0].count as number;
    },
    /** Holds the next model call until the returned function runs, and then answers it with `held`. */
    async hold(held: Steps[number]) {
      const gate = path.join(home, randomUUID());
      await loadScript([], gate, held);
      return () => fs.writeFile(gate, "");
    },
    async pauseAfter(...script: Steps) {
      const gate = path.join(home, randomUUID());
      await loadScript(script, gate);
      return () => fs.writeFile(gate, "");
    },
  };
}

async function switchableLink(target: URL) {
  let online = true;
  let swallowing: "all" | "replies" | undefined;
  const sockets = new Set<Socket>();
  const requests: string[] = [];
  const server = createServer((client) => {
    if (!online) { client.destroy(); return; }
    const upstream = createConnection({ host: "127.0.0.1", port: Number(target.port) });
    sockets.add(client);
    sockets.add(upstream);
    const forward = (from: Socket, to: Socket, reply: boolean) => from.on("data", (chunk) => {
      if (!reply) requests.push(chunk.toString().split("\r\n")[0]!);
      if (swallowing !== "all" && !(reply && swallowing === "replies")) to.write(chunk);
    });
    forward(client, upstream, false);
    forward(upstream, client, true);
    const close = () => {
      for (const socket of [client, upstream]) {
        sockets.delete(socket);
        socket.destroy();
      }
    };
    for (const socket of [client, upstream]) {
      socket.on("error", close);
      socket.on("close", close);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    /** The first line of each chunk that the computer sent, so it holds each request line. */
    requests,
    setOnline(value: boolean) {
      online = value;
      if (!online) for (const socket of sockets) socket.destroy();
    },
    /**
     * Reads and discards what either side sends while the connection stays up, so frames sent now are lost.
     * `replies`: only what the gateway sends to the computer.
     */
    swallow(value: boolean, only?: "replies") { swallowing = value ? only ?? "all" : undefined; },
    setTarget(value: URL) { target = value; },
    close: () => { server.close(); for (const socket of sockets) socket.destroy(); },
  };
}

export async function deviceKey(hub: Gateway, user: "alice" | "bob") {
  const origin = new URL((await hub.request(user, "/health")).url).origin;
  const response = await hub.request(user, "/api/auth/api-key/create", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ name: "Orchard desktop" }),
  });
  expect(response.status).toBe(200);
  const { key } = await response.json() as { key: string };
  return { origin, key };
}

type LinkFixtureOptions = Pick<NonNullable<Parameters<typeof startDurableTestGateway>[0]>, "afterRoomCommit" | "fixture" | "startChannels">
  & { user?: "alice" | "bob"; switchable?: boolean; lends?: boolean; linkName?: string; irisYaml?: string; irisFiles?: Record<string, Buffer>;
    hubAgents?: string[]; pilotName?: string; hubExtensions?: Extension[]; hubConfig?: Record<string, unknown>; desktopConfig?: Record<string, unknown> };

export async function linkedGateways(
  { user = "alice", switchable, lends = true, linkName = "ridge", irisYaml = "", irisFiles = {}, hubAgents = [], hubExtensions = [], hubConfig, desktopConfig, pilotName,
    ...options }: LinkFixtureOptions = {},
) {
  fastDeviceLinks();
  const hub = await startDurableTestGateway({
    multiUser: true,
    extraConfig: { ...(lends && { rooms: { lendAgents: true } }), ...hubConfig },
    ...options,
    fixtureExtensions: async () => [(await import("../session-history/index.js")).sessionHistoryExtension, ...hubExtensions],
    additionalAgents: [{
      id: "iris", name: "Iris", model: { provider: "faux", model: "fixture" }, extraYaml: "toolDeferral: { enabled: false }\n" + irisYaml,
    }, ...hubAgents.map((id) => ({ id, model: { provider: "faux", model: "fixture" } }))],
  });
  for (const [name, data] of Object.entries(irisFiles)) await fs.writeFile(path.join(hub.home, "agents", "iris", name), data);
  let desktop: Awaited<ReturnType<typeof startDesktop>> | undefined;
  let transport: Awaited<ReturnType<typeof switchableLink>> | undefined;
  try {
    const { origin, key } = await deviceKey(hub, user);
    transport = switchable ? await switchableLink(new URL(origin)) : undefined;
    desktop = await startDesktop(transport?.url ?? origin, key, linkName, desktopConfig, pilotName);
    return { hub, desktop, links: desktop.links, transport };
  } catch (error) {
    await desktop?.close();
    transport?.close();
    await hub.close();
    throw error;
  }
}

export function json(method: string, value: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) };
}

export async function offered(desktop: Awaited<ReturnType<typeof startDesktop>>, agentId = "iris@ridge") {
  await vi.waitFor(async () => {
    const result = await desktop.request("/api/rooms/borrowable-agents");
    expect(await result.json()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id: agentId })]) });
  }, { timeout: 12_000, interval: 200 });
}

export async function threadRoom(desktop: Awaited<ReturnType<typeof startDesktop>>, agentIds = ["iris@ridge"]) {
  await offered(desktop);
  const creation = await desktop.request("/api/rooms", json("POST", { name: "Orchard thread link", agentIds }));
  expect(creation.status).toBe(201);
  const room = "/api/rooms/" + (await creation.json()).id;
  const present = (count: number) => vi.waitFor(async () => {
    expect((await (await desktop.request(room)).json()).agents).toHaveLength(count);
  }, { timeout: 8_000, interval: 150 });
  await present(agentIds.length);
  const thread = await (await desktop.request(room + "/threads", json("POST", {}))).json() as { id: string };
  const path = room + "/threads/" + thread.id;
  const feed = async () => await (await desktop.request(path + "/feed")).json() as FeedWindow;
  const post = async (clientSendId: string, message: string) => {
    const response = await desktop.request(path + "/messages", json("POST", { clientSendId, message }));
    expect(response.status).toBe(200);
    return await response.json() as { id: string };
  };
  const answered = (text: string) => vi.waitFor(async () => expect((await feed()).items).toContainEqual(
    expect.objectContaining({ role: "assistant", text }),
  ), { timeout: 12_000, interval: 200 });
  return { room, path, thread: thread.id, present, feed, post, answered };
}

export async function roomDevice(origin: string, agent: string, key?: string, { agentRuns, agentMentions, answer }: { agentRuns?: true; agentMentions?: true;
  /** Answers the requests of the host, like `room_run`. Without a value, the device stays silent. */
  answer?: (frame: { op: string; [key: string]: unknown }) => unknown } = {}) {
  const socket = new WebSocket(origin.replace(/^http/, "ws") + "/ws/device", {
    headers: key ? { Authorization: "Bearer " + key } : undefined,
  });
  const messages: DeviceLinkMessage[] = [];
  socket.on("message", (raw) => {
    const message = parseDeviceLinkMessage(raw.toString());
    if (message) messages.push(message);
    if (message?.type === "room" && message.payload.kind === "frame" && message.payload.frame.op === "room_attach_check") {
      socket.send(JSON.stringify({ type: "room", requestId: message.requestId, payload: { kind: "result", value: true } }));
    }
    if (answer && message?.type === "room" && message.payload.kind === "frame") {
      const { requestId, payload: { frame } } = message;
      void Promise.resolve(answer(frame as { op: string })).then((value) => {
        if (value !== undefined) socket.send(JSON.stringify({ type: "room", requestId, payload: { kind: "result", value } }));
      });
    }
    // With `agentRuns`, the device lists its agent and takes each request to run it.
    if (message?.type === "room" && message.payload.kind === "frame") {
      const value = message.payload.frame.op === "ask_list" ? [{ id: agent, name: agent }]
        : message.payload.frame.op === "ask_start" ? { ok: true } : undefined;
      if (value) socket.send(JSON.stringify({ type: "room", requestId: message.requestId, payload: { kind: "result", value } }));
    }
  });
  await once(socket, "open", { signal: AbortSignal.timeout(3_000) });
  const send = (value: unknown) => socket.send(JSON.stringify(value));
  send({
    type: "hello", protocolVersion: DEVICE_PROTOCOL_VERSION, deviceName: "orchard-desktop",
    rooms: { agents: [{ id: agent, name: agent }], agentRuns, agentMentions },
  });
  const hello = await vi.waitFor(() => {
    const frame = messages.find((message) => message.type === "hello");
    expect(frame).toBeDefined();
    return frame!;
  });
  return {
    hello,
    send,
    close: () => socket.terminate(),
    async waitForFrame(op: string) {
      return vi.waitFor(() => {
        const message = messages.find((message) => message.type === "room" &&
          message.payload.kind === "frame" && message.payload.frame.op === op);
        if (message?.type !== "room") throw new Error("Missing room frame: " + op);
        return message;
      }, { timeout: 10_000 });
    },
    async request(frame: { op: string; [key: string]: unknown }) {
      const requestId = randomUUID();
      send({ type: "room", requestId, payload: { kind: "frame", frame } });
      return await vi.waitFor(() => {
        const response = messages.find((message) => message.type === "room" && message.requestId === requestId);
        if (response?.type !== "room") throw new Error("Missing room response");
        return response.payload;
      });
    },
  };
}
