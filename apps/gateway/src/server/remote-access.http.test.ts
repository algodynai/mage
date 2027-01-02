import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Extension } from "@mage/shared";
import { WebSocket } from "ws";
import { z } from "zod";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

/**
 * Remote access through the real gateway server. The requests go through `node:http`, so a forged
 * `Host` and forged forwarding headers arrive as written.
 */
const HOST = "desk.example.ts.net";
const DEVICE_ADDRESS = "100.64.0.9";

type Headers = Record<string, string>;
type Reply = { status: number; headers: http.IncomingHttpHeaders; body: any };

let gateway: Awaited<ReturnType<typeof startDurableTestGateway>>;
let port: number;

async function start(options: Parameters<typeof startDurableTestGateway>[0] = {}) {
  gateway = await startDurableTestGateway({ enableDurableMode: false, ...options });
  port = Number(new URL((await gateway.request("local", "/health")).url).port);
}

function call(method: string, target: string, headers: Headers = {}, body?: unknown): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const request = http.request({
      host: "127.0.0.1", port, method, path: target,
      headers: { ...(payload && { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }), ...headers },
    }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () => {
        let parsed: unknown = text;
        try { parsed = JSON.parse(text); } catch { /* A text body stays text. */ }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: parsed });
      });
    });
    request.on("error", reject);
    request.end(payload);
  });
}

/** The headers that an HTTPS proxy on the computer adds for a request of another device. */
function proxied(cookie?: string, extra: Headers = {}): Headers {
  return { host: HOST, "x-forwarded-for": DEVICE_ADDRESS, "x-forwarded-proto": "https", origin: `https://${HOST}`, ...(cookie && { cookie }), ...extra };
}

async function setHost(hostName = HOST) {
  expect((await call("PUT", "/api/remote-access/host", {}, { hostName })).status).toBe(200);
}

async function makeSecret(): Promise<string> {
  const link = await call("POST", "/api/remote-access/link");
  expect(link.status).toBe(200);
  return new URL(link.body.url).hash.slice(1);
}

async function signIn(secret?: string, cookie?: string) {
  return call("POST", "/api/remote-access/sign-in", proxied(cookie), { secret: secret ?? await makeSecret() });
}

const cookieOf = (reply: Reply) => reply.headers["set-cookie"]![0]!.split(";")[0]!;
const signedIn = async () => cookieOf(await signIn());

const sockets: WebSocket[] = [];

/** The upgrade with the headers as given. It gives the open socket, or the status of the refusal. */
function upgrade(headers: Headers, pathname = "/ws"): Promise<{ status: 101; socket: WebSocket } | { status: number; error: string }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${pathname}`, { headers });
    sockets.push(socket);
    socket.once("open", () => resolve({ status: 101, socket }));
    socket.once("unexpected-response", (_request, response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () => {
        // The sign-in check of the multi-user mode answers an upgrade with plain text.
        const error = text.startsWith("{") ? JSON.parse(text).error : text;
        resolve({ status: response.statusCode ?? 0, error });
      });
    });
    socket.once("error", reject);
  });
}

async function openSocket(headers: Headers, pathname = "/ws"): Promise<WebSocket> {
  const result = await upgrade(headers, pathname);
  if (!("socket" in result)) throw new Error(`Upgrade refused: ${result.status} ${result.error}`);
  return result.socket;
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await gateway?.close();
  gateway = undefined!;
});

describe("a device signs in with a one-time link", () => {
  beforeEach(() => start());

  it("uses the API of this computer", async () => {
    const before = await call("GET", "/api/remote-access");
    expect(before.body).toEqual({ hostName: null, uiPort: 3000, devices: 0, link: null, reachable: null });
    expect((await call("POST", "/api/remote-access/link")).status).toBe(409);

    await setHost(" https://Desk.Example.ts.net/ ");
    const link = await call("POST", "/api/remote-access/link");
    expect(link.body.url).toMatch(new RegExp(`^https://${HOST}/sign-in#[A-Za-z0-9_-]{22}$`));
    expect(Date.parse(link.body.expiresAt) - Date.now()).toBeGreaterThan(9 * 60_000);

    const signIn = await call("POST", "/api/remote-access/sign-in", proxied(), { secret: new URL(link.body.url).hash.slice(1) });
    expect(signIn.status).toBe(204);
    const [setCookie] = signIn.headers["set-cookie"]!;
    for (const part of ["__Host-mage_device=", "HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=34560000"]) expect(setCookie).toContain(part);
    expect(setCookie).not.toContain("Domain");

    const cookie = cookieOf(signIn);
    const agents = await call("GET", "/api/agents", proxied(cookie));
    expect(agents.status).toBe(200);
    expect(agents.body.map((agent: { id: string }) => agent.id)).toEqual(["pilot"]);
    const capabilities = await call("GET", "/api/capabilities", proxied(cookie));
    expect(capabilities.body.remoteAccess).toBe("device");
    expect(capabilities.headers["set-cookie"]![0]).toContain("Max-Age=34560000");
    expect((await call("GET", "/api/capabilities")).body.remoteAccess).toBe("computer");
    const saved = await call("PATCH", "/api/me/profile", proxied(cookie), { name: "Robin" });
    expect(saved.status).toBe(200);

    expect((await call("GET", "/api/remote-access")).body).toMatchObject({ hostName: HOST, devices: 1, link: { state: "used" } });
  }, 30_000);
});

it("sends a device the events of a message to a local agent", async () => {
  await start({ enableDurableMode: true });
  await setHost();
  const cookie = await signedIn();
  const socket = await openSocket(proxied(cookie));
  const events: { type: string; data?: string }[] = [];
  socket.on("message", (data) => events.push(JSON.parse(data.toString())));
  socket.send(JSON.stringify({ type: "send", agentId: "pilot", message: "How are the seedlings?", clientSendId: "from-device" }));
  await vi.waitFor(() => expect(events.some((event) => event.type === "done")).toBe(true), { timeout: 10_000 });
  expect(events).toContainEqual(expect.objectContaining({ type: "text", data: "The seedlings are ready." }));
}, 30_000);

describe("who gets in with a host name set", () => {
  let cookie: string;
  beforeEach(async () => {
    await start();
    await setHost();
    cookie = await signedIn();
  });

  const evil = "https://evil.example";
  /** Name, headers for a device cookie, and the answer. A status 200 means that the request gets in. */
  const cases: [string, (cookie: string) => Headers, number, string?][] = [
    ["a request of this computer", () => ({}), 200],
    ["a localhost name with a loopback origin", () => ({ host: "mage.localhost:4000", origin: "http://[::1]:3000" }), 200],
    ["a signed-in device", (c) => proxied(c), 200],
    ["a signed-in device behind a proxy that rewrites Host", (c) => proxied(c, { host: "127.0.0.1:4000", "x-forwarded-host": HOST }), 200],
    ["another host name", (c) => proxied(c, { host: "other.example.ts.net" }), 403, "forbidden_host"],
    ["another forwarded host", (c) => proxied(c, { "x-forwarded-host": "other.example" }), 403, "forbidden_host"],
    ["no session", () => proxied(), 401, "device_sign_in_required"],
    ["a wrong cookie", () => proxied("__Host-mage_device=nope"), 401, "device_sign_in_required"],
    ["a forged loopback Host with a remote address", () => proxied(undefined, { host: "localhost", origin: "http://localhost" }), 403, "forbidden_host"],
    ["a forged loopback forwarded host", () => ({ host: "127.0.0.1", "x-forwarded-host": "localhost", "x-forwarded-for": DEVICE_ADDRESS }), 403, "forbidden_host"],
    ["a forged loopback address before the real one", (c) => ({ host: "localhost", "x-forwarded-for": `127.0.0.1, ${DEVICE_ADDRESS}`, cookie: c }), 403, "forbidden_host"],
    ["a remote Forwarded header", () => ({ forwarded: `for=${DEVICE_ADDRESS}` }), 403, "forbidden_host"],
    ["a remote X-Real-IP header", () => ({ "x-real-ip": DEVICE_ADDRESS }), 403, "forbidden_host"],
    ["a remote Host with no forwarding header", () => ({ host: "evil.example" }), 403, "forbidden_host"],
    ["a loopback Host with a remote forwarded host", () => ({ "x-forwarded-host": "evil.example" }), 403, "forbidden_host"],
    ["a web page of another origin on this computer", () => ({ origin: evil }), 403, "untrusted_origin"],
    ["an opaque origin on this computer", () => ({ origin: "null" }), 403, "untrusted_origin"],
    ["an opaque origin on the device", (c) => proxied(c, { origin: "null" }), 403, "untrusted_origin"],
  ];

  it.each(cases)("HTTP: %s", async (_name, headers, status, error) => {
    const reply = await call("GET", "/api/agents", headers(cookie));
    expect(reply.status).toBe(status);
    if (error) expect(reply.body).toEqual({ error });
  });

  it.each(cases)("WebSocket: %s", async (_name, headers, status, error) => {
    const reply = await upgrade(headers(cookie));
    expect(reply.status).toBe(status === 200 ? 101 : status);
    if (error) expect(reply).toMatchObject({ error });
  });

  it("refuses a write and an upgrade with another origin or none, also with a session", async () => {
    for (const origin of [evil, `http://${HOST}`]) {
      const headers = proxied(cookie, { origin });
      expect((await call("PATCH", "/api/me/profile", headers, { name: "Eve" })).body).toEqual({ error: "untrusted_origin" });
      expect(await upgrade(headers)).toMatchObject({ status: 403, error: "untrusted_origin" });
    }
    const headers = proxied(cookie);
    delete headers.origin;
    expect((await call("PATCH", "/api/me/profile", headers, { name: "Eve" })).status).toBe(403);
    expect(await upgrade(headers)).toMatchObject({ status: 403, error: "untrusted_origin" });
    expect((await call("GET", "/api/agents", headers)).status).toBe(200);
  });

  it("checks the device socket path too", async () => {
    expect(await upgrade(proxied(), "/ws/device")).toMatchObject({ status: 401 });
    expect(await upgrade(proxied(cookie), "/ws/device")).toMatchObject({ status: 101 });
  });
});

describe("one-time links and sign-out", () => {
  beforeEach(async () => {
    // A long recheck time shows that a sign-out closes sockets without the timer.
    await start({ recheckMs: 60_000 });
    await setHost();
  });

  const closed = (socket: WebSocket) => new Promise<number>((resolve) => socket.once("close", resolve));
  const agents = (cookie: string) => call("GET", "/api/agents", proxied(cookie)).then((reply) => reply.status);
  const state = () => call("GET", "/api/remote-access").then((reply) => reply.body);

  it("uses each link once, also for two devices at the same time", async () => {
    const secret = await makeSecret();
    const replies = await Promise.all([signIn(secret), signIn(secret)]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([204, 410]);
    expect(replies.find((reply) => reply.status === 410)!.body).toEqual({ error: "link_used" });
    expect((await state()).devices).toBe(1);
  });

  it("ends the old link when it makes a new one, and refuses an unknown secret", async () => {
    const old = await makeSecret();
    const next = await makeSecret();
    for (const secret of [old, "unknown", ""]) {
      const reply = await signIn(secret);
      expect([reply.status, reply.body]).toEqual([410, { error: "link_expired" }]);
      expect(reply.headers["set-cookie"]).toBeUndefined();
    }
    expect((await signIn(next)).status).toBe(204);
  });

  it("refuses a sign-in from another origin or host", async () => {
    const secret = await makeSecret();
    const other = await call("POST", "/api/remote-access/sign-in", proxied(undefined, { origin: "https://evil.example" }), { secret });
    expect(other.body).toEqual({ error: "untrusted_origin" });
    const elsewhere = await call("POST", "/api/remote-access/sign-in", proxied(undefined, { host: "other.example" }), { secret });
    expect(elsewhere.body).toEqual({ error: "forbidden_host" });
    expect((await signIn(secret)).status).toBe(204);
  });

  it("gives a signed-in device a new session in place of its old one", async () => {
    const first = await signedIn();
    const second = cookieOf(await signIn(undefined, first));
    expect(await agents(first)).toBe(401);
    expect(await agents(second)).toBe(200);
    expect((await state()).devices).toBe(1);
  });

  it("signs out only the device that asks", async () => {
    const phone = await signedIn();
    const tablet = await signedIn();
    const socket = await openSocket(proxied(phone));
    const code = closed(socket);
    const reply = await call("POST", "/api/remote-access/sign-out", proxied(phone));
    expect(reply.status).toBe(204);
    expect(reply.headers["set-cookie"]![0]).toContain("Max-Age=0");
    expect(await code).toBe(1008);
    expect(await agents(phone)).toBe(401);
    expect(await agents(tablet)).toBe(200);
  });

  it("signs out all devices, closes their sockets, and voids the open link", async () => {
    const phone = await signedIn();
    const computer = await openSocket({});
    const codes = [closed(await openSocket(proxied(phone))), closed(await openSocket(proxied(phone), "/ws/device"))];
    const secret = await makeSecret();
    expect((await call("POST", "/api/remote-access/sign-out-all")).body).toEqual({ devices: 0 });
    expect(await Promise.all(codes)).toEqual([1008, 1008]);
    expect(computer.readyState).toBe(WebSocket.OPEN);
    expect(await agents(phone)).toBe(401);
    expect((await signIn(secret)).body).toEqual({ error: "link_expired" });
    expect((await state()).link.state).toBe("expired");
  });

  it("keeps the host name and the sessions after a restart", async () => {
    const phone = await signedIn();
    await gateway.restart();
    port = Number(new URL((await gateway.request("local", "/health")).url).port);
    expect(await agents(phone)).toBe(200);
    expect(await state()).toMatchObject({ hostName: HOST, devices: 1 });
  });

  it("ends each session when the host name changes", async () => {
    const phone = await signedIn();
    const code = closed(await openSocket(proxied(phone)));
    const secret = await makeSecret();
    await setHost("other.example.ts.net");
    expect(await code).toBe(1008);
    expect((await state()).devices).toBe(0);
    await setHost();
    expect(await agents(phone)).toBe(401);
    expect((await signIn(secret)).body).toEqual({ error: "link_expired" });
  });

  it("gives nothing at the old address after Remove", async () => {
    const phone = await signedIn();
    const code = closed(await openSocket(proxied(phone)));
    expect((await call("DELETE", "/api/remote-access/host")).body).toMatchObject({ hostName: null, devices: 0 });
    expect(await code).toBe(1008);
    expect((await call("GET", "/api/agents", proxied(phone))).body).toEqual({ error: "forbidden_host" });
    expect(await upgrade(proxied(phone))).toMatchObject({ status: 403 });
    expect((await call("GET", "/api/agents")).status).toBe(200);
  });

  it("refuses a port, a path, an address and a loopback name as a host name", async () => {
    for (const hostName of ["desk.example:8443", "desk.example/app", "192.168.1.4", "100.64.0.1", "[::1]", "localhost", "a.localhost", "http://desk.example", "0x7f000001", ""]) {
      const reply = await call("PUT", "/api/remote-access/host", {}, { hostName });
      expect([hostName, reply.status]).toEqual([hostName, 400]);
    }
    expect((await state()).hostName).toBe(HOST);
  });
});

describe("the address ping", () => {
  beforeEach(() => start());
  const ping = (query: string, headers: Headers) => call("GET", `/api/remote-access/ping${query}`, headers);
  const remote = { host: HOST, "x-forwarded-for": DEVICE_ADDRESS };

  it("answers on the host name only, with no session", async () => {
    await setHost();
    const first = await ping("?challenge=pear", remote);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ answer: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect((await ping("?challenge=pear", remote)).body).toEqual(first.body);
    expect((await ping("?challenge=plum", remote)).body).not.toEqual(first.body);
    expect((await ping("?challenge=pear", { ...remote, host: "other.example" })).status).toBe(403);
    expect((await ping("?challenge=pear", {})).status).toBe(404);
    for (const query of ["", "?challenge=", `?challenge=${"a".repeat(129)}`]) expect((await ping(query, remote)).status).toBe(400);
    expect((await ping(`?challenge=${"a".repeat(128)}`, remote)).status).toBe(200);
  });
});

it("saves the UI port with the host name, and tells when the computer reaches it", async () => {
  await start({ extraConfig: { ui: { port: 3111 } } });
  // The address that an HTTPS proxy serves: it reaches the gateway with the headers of another device.
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    const reply = await call("GET", url.pathname + url.search, { host: url.host, "x-forwarded-for": DEVICE_ADDRESS });
    return Response.json(reply.body, { status: reply.status });
  });
  try {
    const saved = async () => JSON.parse(await fs.readFile(path.join(gateway.home, "mage.json"), "utf8")).remoteAccess;
    const put = await call("PUT", "/api/remote-access/host", {}, { hostName: HOST });
    expect(put.body).toEqual({ hostName: HOST, uiPort: 3111, devices: 0, link: null, reachable: null });
    expect(await saved()).toEqual({ hostName: HOST, uiPort: 3111 });
    await vi.waitFor(async () => expect((await call("GET", "/api/remote-access")).body.reachable).toBe(true));
    const removed = await call("DELETE", "/api/remote-access/host");
    expect(removed.body).toMatchObject({ hostName: null, reachable: null });
    expect(await saved()).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
}, 30_000);

it("refuses each computer-only action on a signed-in device", async () => {
  await start();
  await setHost();
  const cookie = await signedIn();
  const actions: [string, string][] = [
    ["GET", "/api/remote-access"], ["PUT", "/api/remote-access/host"], ["DELETE", "/api/remote-access/host"],
    ["POST", "/api/remote-access/link"], ["POST", "/api/remote-access/sign-out-all"],
    ["POST", "/api/relay/link/start"], ["POST", "/api/relay/link/metadata"], ["POST", "/api/relay/%6Cink/start"],
    ["GET", "/api/desktop-setup"], ["POST", "/api/desktop-setup/agent"], ["GET", "/api/model-access"],
    ["POST", "/api/agents"], ["POST", "/api/agent-management/agents"], ["POST", "/api/agent-management/%61gents"],
    ["POST", "/api/admin/multi-user/setup"],
  ];
  for (const [method, path] of actions) {
    // The multi-user setup accepts an https page of the same origin, which a device is.
    const reply = await call(method, path, proxied(cookie, { "sec-fetch-site": "same-origin" }), method === "GET" ? undefined : {});
    expect([method, path, reply.status, reply.body]).toEqual([method, path, 403, { error: "computer_only" }]);
  }
  expect((await call("GET", "/api/agent-management/permissions", proxied(cookie))).body.canCreate).toBe(false);
  expect((await call("GET", "/api/agent-management/permissions")).body.canCreate).toBe(true);
}, 30_000);

it("keeps webhook management on the computer", async () => {
  await start();
  await setHost();
  const cookie = await signedIn();
  const base = "/api/agents/pilot/webhooks";
  const hook = { name: "triage", prompt: "Sort the event.", credentialMode: "team" };
  const created = await call("POST", base, {}, hook);
  expect(created.status).toBe(201);
  expect(created.body.url).toContain("/hooks/pilot/triage/");

  const actions: [string, string, unknown?][] = [
    ["GET", base], ["POST", base, { ...hook, name: "other" }], ["PATCH", `${base}/triage`, { enabled: false }],
    ["DELETE", `${base}/triage`], ["POST", `${base}/triage/rotate`],
    ["GET", "/api/agents/pilot/%77ebhooks"], ["POST", `${base}/triage/%72otate`],
    ["GET", `/api/relay/gateways/orchard${base}`], ["POST", `/api/relay/gateways/orchard${base}/triage/rotate`],
  ];
  for (const [method, target, body] of actions) {
    const reply = await call(method, target, proxied(cookie), body);
    expect([method, target, reply.status, reply.body]).toEqual([method, target, 403, { error: "computer_only" }]);
  }
  // Nothing was written.
  expect((await call("GET", base)).body).toEqual([created.body]);

  const history = await call("GET", `${base}/triage/calls`, proxied(cookie));
  expect([history.status, history.body]).toEqual([200, { calls: [] }]);

  expect((await call("PATCH", `${base}/triage`, {}, { prompt: "Sort it." })).status).toBe(200);
  const rotated = await call("POST", `${base}/triage/rotate`);
  expect(rotated.body.url).toContain("/hooks/pilot/triage/");
  expect(rotated.body.url).not.toBe(created.body.url);
  expect((await call("DELETE", `${base}/triage`)).status).toBe(200);
}, 30_000);

it("keeps the logins of a linked gateway from a device", async () => {
  await start();
  await setHost();
  const cookie = await signedIn();
  const prefix = "/api/relay/gateways/orchard/api";
  const actions: [string, string][] = [
    ["GET", `${prefix}/model-access`], ["GET", `${prefix}/model%2Daccess`], ["POST", `${prefix}/model-access/oauth/anthropic`],
    ["GET", `${prefix}/model-access/oauth/attempts/h1`], ["POST", `${prefix}/model-access/oauth/attempts/h1/answer`],
    ["POST", `${prefix}/model-access/oauth/attempts/h1/cancel`], ["POST", `${prefix}/model-access/api-key`], ["DELETE", `${prefix}/model-access/openai`],
  ];
  for (const [method, target] of actions) {
    const reply = await call(method, target, proxied(cookie), method === "GET" ? undefined : {});
    expect([method, target, reply.status, reply.body]).toEqual([method, target, 403, { error: "computer_only" }]);
    // This computer passes the request check: no gateway of that name is linked here.
    expect((await call(method, target, {}, method === "GET" ? undefined : {})).body).not.toEqual({ error: "computer_only" });
  }
}, 30_000);

it("keeps skill import tokens on the computer", async () => {
  await start();
  await setHost();
  const cookie = await signedIn();
  for (const target of [
    "/api/skills/import-token", "/api/skills/%69mport-token", "/api/relay/gateways/orchard/api/skills/import-token",
  ]) {
    const reply = await call("POST", target, proxied(cookie), {});
    expect([target, reply.status, reply.body]).toEqual([target, 403, { error: "computer_only" }]);
  }
  expect((await call("GET", "/api/skills/import-token", proxied(cookie))).body).toEqual({ tokens: [] });
  expect((await call("POST", "/api/skills/import-token")).status).toBe(201);
}, 30_000);

it("gives a signed-in device the linked gateways, and a request without a session nothing", async () => {
  // A linked gateway with one agent. Each of its answers holds the word "orchard".
  const received: { url: string; headers: http.IncomingHttpHeaders }[] = [];
  const linked = http.createServer((request, response) => {
    const url = request.url ?? "";
    received.push({ url, headers: request.headers });
    const body = url.startsWith("/api/agents/status") ? { statuses: { far: "idle" } }
      : url === "/api/agents" || url.startsWith("/api/agents?") ? [{ id: "far", name: "orchard agent" }]
      : { note: "orchard" };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => linked.listen(0, "127.0.0.1", resolve));
  try {
    await start({ enableDurableMode: true });
    await setHost();
    const cookie = await signedIn();
    await fs.writeFile(path.join(gateway.home, "remote-gateways.json"), JSON.stringify([
      { name: "orchard", url: `http://127.0.0.1:${(linked.address() as { port: number }).port}`, token: "orchard-secret-token" },
    ]), { mode: 0o600 });
    const reads = ["/api/agents", "/api/agents/status", "/api/relay/gateways", "/api/admin/features", "/api/agents/far@orchard"];
    const textOf = async (target: string, headers: Headers) => JSON.stringify((await call("GET", target, headers)).body);
    for (const headers of [{}, proxied(cookie), { host: HOST, cookie }]) {
      for (const target of reads) {
        const text = await textOf(target, headers);
        expect([target, text]).toEqual([target, expect.stringContaining("orchard")]);
        expect([target, text]).toEqual([target, expect.not.stringContaining("orchard-secret-token")]);
      }
    }
    // The linked gateway gets its token and nothing of the device.
    for (const { headers } of received) {
      expect([headers.cookie, headers.origin, headers["x-forwarded-for"]]).toEqual([undefined, undefined, undefined]);
    }

    // Requests that are not from a signed-in device. The linked gateway gets none of them.
    received.length = 0;
    const refused: Headers[] = [
      proxied(), proxied(cookie, { host: "other.example.ts.net" }), proxied(cookie, { "x-forwarded-host": "other.example" }),
      { host: "localhost", "x-forwarded-for": `127.0.0.1, ${DEVICE_ADDRESS}`, cookie }, { host: HOST },
    ];
    const writes: Headers[] = [...refused, proxied(cookie, { origin: "https://evil.example" }), proxied(cookie, { origin: "null" })];
    for (const headers of refused) {
      for (const target of reads) expect([target, await textOf(target, headers)]).toEqual([target, expect.not.stringContaining("orchard")]);
    }
    for (const headers of writes) {
      for (const [method, target] of [["POST", "/api/agents/far@orchard/messages"], ["DELETE", "/api/agents/far@orchard"], ["POST", "/api/relay/dashboard-views"]] as const) {
        expect((await call(method, target, headers, {})).status).toBeGreaterThanOrEqual(401);
      }
      expect((await upgrade(headers)).status).toBeGreaterThanOrEqual(401);
    }
    expect(received).toEqual([]);

    expect((await call("POST", "/api/agents/far@orchard/messages", proxied(cookie), { message: "hi" })).status).toBe(200);
    expect(received.map(({ url }) => url)).toContain("/api/agents/far/messages");
  } finally {
    linked.closeAllConnections();
    linked.close();
  }
}, 30_000);

/** An extension with one page write that checks its own token, and one that does not. */
const pageExtension: Extension = {
  id: "fixture-pages", displayName: "Fixture Pages", description: "", dependencies: [], routePrefixes: [],
  configSchema: z.object({}), validateConfig: () => ({ valid: true, errors: [] }), registerRoutes() {},
  async start() {}, async stop() {}, capabilities: () => [],
  tokenAuthenticatedRoutes: [{ method: "POST", path: "/signed/:id" }],
  registerPageRoutes(pages) {
    pages.post("/signed/:id", (c) => c.text("signed page"));
    pages.post("/plain", (c) => c.text("plain page"));
  },
};

describe("paths with no device session", () => {
  beforeEach(() => start({ fixtureExtensions: [pageExtension] }));

  const remote = { host: "elsewhere.example", "x-forwarded-for": DEVICE_ADDRESS };

  /** Status and body of one request. The bodies of a handler are short, so a test names all of them. */
  const answer = async (method: string, target: string, headers: Headers = {}, body?: unknown) => {
    const reply = await call(method, target, headers, body);
    return [reply.status, reply.body] as const;
  };
  const forbidden = [403, { error: "forbidden_host" }];
  const signInFirst = [401, { error: "device_sign_in_required" }];

  it("answers the paths with their own secret at any host, with and without a host name", async () => {
    for (const hostName of [null, HOST]) {
      if (hostName) await setHost(hostName);
      /** Each request gets the answer of its own handler. This gateway loads no webhooks and no MCP extension. */
      const open: [string, string, number, unknown, unknown?][] = [
        ["GET", "/health", 200, { ok: true }],
        ["POST", "/hooks/pilot/build/synthetic", 404, { error: "extension_disabled", extension: "webhooks" }],
        ["POST", "/internal/tools", 403, { error: "Invalid agent token" }, { tool: "none", args: {}, agentId: "pilot", agentToken: "wrong" }],
        ["GET", "/api/oauth/google/callback", 400, expect.stringContaining("Connection failed")],
        ["GET", "/api/mcp/oauth/callback", 404, "404 Not Found"],
        ["GET", "/api/mcp/oauth/client-metadata.json", 404, "404 Not Found"],
      ];
      for (const [method, target, code, expected, body] of open) {
        for (const headers of [remote, { ...remote, origin: "https://elsewhere.example" }]) {
          expect([target, ...await answer(method, target, headers, body)]).toEqual([target, code, expected]);
        }
      }
      // The exact path is public. An encoded alias is not.
      for (const [method, target] of [["GET", "/api/oauth/google%2Fx/callback"], ["GET", "/%68ealth"], ["POST", "/api/oauth/google/callback"]]) {
        expect([target, ...await answer(method, target, remote)]).toEqual([target, ...forbidden]);
      }
    }
  });

  it("answers the sign-in page files on the host name only", async () => {
    await setHost();
    const files: [string, number][] = [["/api/theme.css", 204], ["/api/manifest.webmanifest", 200], ["/d-assets/theme.css", 200],
      ["/api/branding/default/favicon.png", 404]];
    for (const [target, code] of files) {
      expect([target, (await call("GET", target, proxied())).status]).toEqual([target, code]);
      expect([target, ...await answer("GET", target, remote)]).toEqual([target, ...forbidden]);
    }
    expect((await call("GET", "/api/capabilities", proxied())).status).toBe(401);
  });

  it("takes a signed page write with an opaque origin only while a device is signed in", async () => {
    await setHost();
    const sandbox = proxied(undefined, { origin: "null" });
    const writes = ["/d/board/edit", "/d/board/add", "/x/fixture-pages/signed/7"];
    for (const target of writes) expect([target, ...await answer("POST", target, sandbox)]).toEqual([target, ...signInFirst]);

    const cookie = await signedIn();
    // The dashboard handler answers: an empty write is invalid.
    const invalid = [400, { ok: false, error: "Invalid request" }];
    for (const target of writes.slice(0, 2)) expect([target, ...await answer("POST", target, sandbox)]).toEqual([target, ...invalid]);
    expect(await answer("POST", "/x/fixture-pages/signed/7", sandbox)).toEqual([200, "signed page"]);
    expect(await answer("POST", "/x/fixture-pages/plain", sandbox)).toEqual(signInFirst);
    expect(await answer("POST", "/d/board/share", sandbox)).toEqual(signInFirst);

    await call("POST", "/api/remote-access/sign-out-all");
    for (const target of writes) expect([target, ...await answer("POST", target, sandbox)]).toEqual([target, ...signInFirst]);
    expect((await call("GET", "/api/agents", proxied(cookie))).status).toBe(401);
  });

  it("keeps sandboxed frames of this computer working", async () => {
    for (const hostName of [null, HOST]) {
      if (hostName) await setHost(hostName);
      expect((await call("POST", "/x/fixture-pages/plain", { origin: "null" })).body).toBe("plain page");
      expect((await call("GET", "/d-assets/theme.css", { origin: "null" })).status).toBe(200);
      expect(await answer("GET", "/api/relay/dashboard-views/abc", { origin: "null" })).toEqual([404, { error: "invalid_dashboard_view_route" }]);
      expect(await upgrade({ origin: "null" })).toMatchObject({ status: 403, error: "untrusted_origin" });
    }
  });
});

it("keeps the base URL of a gateway open until the first host name", async () => {
  await start({ extraConfig: { server: { baseUrl: "https://old.example.ts.net" } } });
  const old = { host: "old.example.ts.net", "x-forwarded-for": DEVICE_ADDRESS, origin: "https://old.example.ts.net" };
  expect((await call("GET", "/api/agents", old)).status).toBe(200);
  expect(await upgrade(old)).toMatchObject({ status: 101 });
  expect((await call("GET", "/api/capabilities", old)).body.remoteAccess).toBeUndefined();
  // It is not this computer.
  expect((await call("GET", "/api/remote-access", old)).body).toEqual({ error: "computer_only" });
  expect((await call("PUT", "/api/remote-access/host", old, { hostName: HOST })).status).toBe(403);
  expect((await call("GET", "/api/agents", { ...old, host: "other.example" })).body).toEqual({ error: "forbidden_host" });
  const open = await openSocket(old);
  const computer = await openSocket({});
  const code = new Promise<number>((resolve) => open.once("close", resolve));

  // The same name as the base URL, then Remove.
  await setHost("old.example.ts.net");
  expect((await call("GET", "/api/agents", old)).status).toBe(401);
  // A socket from before the host name has no session, so it ends too.
  expect(await code).toBe(1008);
  expect(computer.readyState).toBe(WebSocket.OPEN);
  await call("DELETE", "/api/remote-access/host");
  expect((await call("GET", "/api/agents", old)).body).toEqual({ error: "forbidden_host" });
  for (const socket of sockets.splice(0)) socket.terminate();
  await gateway.restart();
  port = Number(new URL((await gateway.request("local", "/health")).url).port);
  expect((await call("GET", "/api/agents", old)).body).toEqual({ error: "forbidden_host" });
}, 30_000);

it.each([
  ["a LAN-bound UI", { extraConfig: { ui: { bind: "lan" } } }],
  ["Tailscale serve", { extraConfig: { ui: { tailscale: { mode: "serve" } } } }],
])("leaves a gateway with %s as before", async (_name, options) => {
  await start(options);
  const remote = { host: "elsewhere.example", "x-forwarded-for": DEVICE_ADDRESS };
  expect((await call("GET", "/api/agents", remote)).status).toBe(200);
  expect((await call("GET", "/api/remote-access")).status).toBe(404);
  expect((await call("PUT", "/api/remote-access/host", {}, { hostName: HOST })).status).toBe(404);
  expect((await call("GET", "/api/capabilities")).body.remoteAccess).toBeUndefined();
}, 30_000);

it("leaves a gateway with a tailnet-bound UI as before", async () => {
  // The address that `ui.bind: tailnet` gives. CI has no tailnet interface, so the test names it.
  vi.stubEnv("MAGE_UI_HOST", "100.101.102.103");
  try {
    await start({ extraConfig: { ui: { bind: "tailnet" } } });
    const remote = { host: "desk.tailnet.example", "x-forwarded-for": DEVICE_ADDRESS };
    expect((await call("GET", "/api/agents", remote)).status).toBe(200);
    expect((await call("GET", "/api/remote-access")).status).toBe(404);
    expect((await call("GET", "/api/capabilities")).body.remoteAccess).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
}, 30_000);

/** A multi-user gateway: "alice" is the superadmin, "bob" and "carol" are normal users. */
describe("remote access on a multi-user gateway", () => {
  const PUBLIC = "mage.example.ts.net";
  /** A device at the public address, behind the HTTPS proxy. */
  const at = (hostName: string, cookie?: string): Headers =>
    ({ ...proxied(cookie), host: hostName, origin: `https://${hostName}` });
  const cookies = (reply: Reply) => (reply.headers["set-cookie"] ?? []).map((value) => value.split(";")[0]).join("; ");
  const login = async (user: string) => {
    const reply = await call("POST", "/api/auth/sign-in/email", { origin: "http://localhost:3000" },
      { email: `${user}@example.test`, password: "fixture-password-123" });
    expect(reply.status).toBe(200);
    return cookies(reply);
  };
  const link = async (cookie: string) => {
    const reply = await call("POST", "/api/remote-access/link", { cookie });
    expect(reply.status).toBe(200);
    return new URL(reply.body.url).hash.slice(1);
  };
  const scan = (secret: string, cookie?: string, hostName = PUBLIC) =>
    call("POST", "/api/remote-access/sign-in", at(hostName, cookie), { secret });
  const device = async (cookie: string, hostName = PUBLIC) => {
    const reply = await scan(await link(cookie), undefined, hostName);
    expect(reply.status).toBe(204);
    return cookies(reply);
  };
  const state = (cookie: string) => call("GET", "/api/remote-access", { cookie }).then((reply) => reply.body);
  const who = (cookie: string) => call("GET", "/api/auth/get-session", { cookie }).then((reply) => reply.body?.user?.name);

  describe("account pairing", () => {
    const slack = "../../../../packages/extensions/slack/src";

    it("pairs no Slack or surface account from a device, and pairs from a normal sign-in", async () => {
      // Slack itself is the only fake: the routes, the pairing store and the sessions are real.
      await start({
        multiUser: true, recheckMs: 60_000, extraConfig: { server: { baseUrl: `https://${PUBLIC}` } },
        fixtureExtensions: async () => {
          const { api } = await import("./api.core.js");
          const { slackExtension } = await import(`${slack}/index.js`);
          slackExtension.registerRoutes(api);
          // Loaded so that the gateway opens its routes. It starts no bot.
          return [{ ...slackExtension, start: async () => {}, stop: async () => {} }];
        },
      });
      const { SlackPairingService, setSlackPairingService } = await import(`${slack}/pairing.js`);
      const { setSlackContext, clearSlackContext } = await import(`${slack}/context.js`);
      const { trackSlackSender } = await import(`${slack}/requester.js`);
      const { createCredentialConnectLink, clearCredentialConnectRequests } = await import(`${slack}/credential-connect.js`);
      const { getSurfaceLinkService, registerSurfaceIdentityProvider } = await import("@mage/shared");

      const pairing = new SlackPairingService(path.join(gateway.home, "slack-fixture"), `https://${PUBLIC}`);
      setSlackPairingService(pairing);
      const email = "alice@example.test";
      const client = {
        auth: { test: async () => ({ team_id: "T1" }) },
        users: { info: async ({ user }: { user: string }) => ({ ok: true, user: { id: user, profile: { email } } }) },
        chat: { postMessage: async () => ({ ok: true }) },
      };
      const save = vi.fn(async () => {});
      setSlackContext({
        getConfig: () => ({}), resolveSessionId: async () => undefined,
        credentialConnect: { save, fields: async () => [] },
      });
      const sender = { agentId: "pilot", sessionKey: "thread", sessionId: "session", user: "U2", channel: "C1", threadTs: "1", client, pairingLink: undefined as string | undefined };
      const untrack = trackSlackSender(sender);
      const surfaceIdentity = { surface: "threadit" as const, scope: "https://board.example.test", externalId: "17", username: "alice" };
      const unregister = registerSurfaceIdentityProvider({ ...surfaceIdentity, lookup: async () => ({ username: "alice", email, isAgent: false }) });
      try {
        await createCredentialConnectLink({ agent: { id: "pilot" }, sessionId: "session" }, { kind: "token", extensionId: "probe" });
        const pathOf = (url: string) => new URL(url).pathname;
        const slackLink = pathOf(await pairing.issue("T1", "U1", client));
        const connectLink = pathOf(sender.pairingLink!);
        const surfaceLink = pathOf(await getSurfaceLinkService()!.issue(surfaceIdentity));

        const own = await login("alice");
        const phone = await device(own);
        const paired = () => [
          pairing.resolve("T1", "U1"), pairing.resolve("T1", "U2"),
          getSurfaceLinkService()!.resolve("threadit", surfaceIdentity.scope, "17"),
        ];
        for (const target of [slackLink, connectLink, surfaceLink]) {
          const reply = await call("POST", target, at(PUBLIC, phone), {});
          expect([target, reply.status, reply.body]).toEqual([target, 403, { error: "computer_only" }]);
        }
        expect(paired()).toEqual([undefined, undefined, undefined]);
        expect(save).not.toHaveBeenCalled();

        for (const target of [slackLink, connectLink, surfaceLink]) {
          const reply = await call("POST", target, { cookie: own, origin: `https://${PUBLIC}` });
          expect([target, reply.status]).toEqual([target, 200]);
        }
        const account = gateway.accountId("alice");
        expect(paired()).toEqual([account, account, account]);
      } finally {
        untrack();
        unregister();
        clearCredentialConnectRequests();
        clearSlackContext();
        setSlackPairingService(undefined);
        pairing.close();
      }
    }, 30_000);
  });

  describe("with a public base URL", () => {
    let alice: string;
    let bob: string;
    beforeEach(async () => {
      await start({ multiUser: true, recheckMs: 60_000, extraConfig: { server: { baseUrl: `https://${PUBLIC}` } } });
      alice = await login("alice");
      bob = await login("bob");
    });

    it("signs a device in as the user who made the link", async () => {
      expect(await state(bob)).toEqual({ devices: 0, link: null });
      const made = await call("POST", "/api/remote-access/link", { cookie: bob });
      expect(made.body.url).toMatch(new RegExp(`^https://${PUBLIC}/sign-in#[A-Za-z0-9_-]{22}$`));

      const reply = await scan(new URL(made.body.url).hash.slice(1));
      expect(reply.status).toBe(204);
      const token = reply.headers["set-cookie"]!.find((value) => value.includes("session_token="))!;
      for (const part of ["HttpOnly", "Secure"]) expect(token).toContain(part);

      const phone = cookies(reply);
      expect(await who(phone)).toBe("bob");
      for (const [target, status] of [["/api/agents", 200], ["/api/admin/users", 403], ["/api/ops/metrics", 403]] as const) {
        const [first, second] = [await call("GET", target, { cookie: bob }), await call("GET", target, at(PUBLIC, phone))];
        expect([target, first.status, second.status]).toEqual([target, status, status]);
        expect(second.body).toEqual(first.body);
      }
      expect(await state(bob)).toMatchObject({ devices: 1, link: { state: "used" } });
    }, 30_000);

    it("keeps the link and the count of each user apart, and replaces only the own link", async () => {
      const aliceOld = await link(alice);
      const bobLink = await link(bob);
      const aliceNew = await link(alice);
      expect((await state(bob)).link.state).toBe("open");
      expect((await scan(aliceOld)).body).toEqual({ error: "link_expired" });
      expect((await scan(bobLink)).status).toBe(204);
      expect((await scan(bobLink)).body).toEqual({ error: "link_used" });
      expect(await state(alice)).toMatchObject({ devices: 0, link: { state: "open" } });
      expect((await scan(aliceNew)).status).toBe(204);
      expect(await state(bob)).toMatchObject({ devices: 1 });
      expect(await state(alice)).toMatchObject({ devices: 1 });
    }, 30_000);

    it("signs out all devices of one user at once, also with the cached cookie", async () => {
      const carol = await login("carol");
      const phone = await device(bob);
      const carolPhone = await device(carol);
      // The first read fills the cookie cache of a normal session. The device gets a cache cookie too.
      expect(phone).toContain("session_data");
      expect((await call("GET", "/api/agents", at(PUBLIC, phone))).status).toBe(200);
      const closed = (socket: WebSocket) => new Promise<number>((resolve) => socket.once("close", resolve));
      const codes = [closed(await openSocket(at(PUBLIC, phone))), closed(await openSocket(at(PUBLIC, phone), "/ws/device"))];
      const own = await openSocket({ cookie: bob });
      const open = await link(bob);

      expect((await call("POST", "/api/remote-access/sign-out-all", { cookie: bob })).body).toEqual({ devices: 0 });
      expect(await Promise.all(codes)).toEqual([1008, 1008]);
      expect((await call("GET", "/api/agents", at(PUBLIC, phone))).status).toBe(401);
      expect(await upgrade(at(PUBLIC, phone))).toMatchObject({ status: 401 });
      expect((await scan(open)).body).toEqual({ error: "link_expired" });
      expect(own.readyState).toBe(WebSocket.OPEN);
      expect(await who(bob)).toBe("bob");
      expect((await call("GET", "/api/agents", at(PUBLIC, carolPhone))).status).toBe(200);
      expect(await state(carol)).toMatchObject({ devices: 1 });
    }, 30_000);

    it("signs out the device alone", async () => {
      const phone = await device(bob);
      const socket = await openSocket(at(PUBLIC, phone));
      const code = new Promise<number>((resolve) => socket.once("close", resolve));
      expect((await call("POST", "/api/auth/sign-out", at(PUBLIC, phone), {})).status).toBe(200);
      expect(await code).toBe(1008);
      expect((await call("GET", "/api/agents", at(PUBLIC, phone))).status).toBe(401);
      expect(await who(bob)).toBe("bob");
      expect(await state(bob)).toMatchObject({ devices: 0 });
    }, 30_000);

    it("follows the sign-in order", async () => {
      const secret = await link(bob);
      const foreign = await call("POST", "/api/remote-access/sign-in", { ...at(PUBLIC), origin: "https://evil.example" }, { secret });
      expect([foreign.status, foreign.body]).toEqual([403, { error: "untrusted_origin" }]);
      // The browser that is already signed in as bob keeps its cookie, and the link stays open.
      const same = await scan(secret, bob);
      expect([same.status, same.headers["set-cookie"]]).toEqual([204, undefined]);
      expect(await state(bob)).toMatchObject({ devices: 0, link: { state: "open" } });
      // A signed-in device of another user gets the new session, and its old one ends.
      const carol = await login("carol");
      const first = await device(carol);
      const next = await scan(secret, first);
      expect(next.status).toBe(204);
      expect(await who(cookies(next))).toBe("bob");
      expect((await call("GET", "/api/agents", at(PUBLIC, first))).status).toBe(401);
      expect(await state(carol)).toMatchObject({ devices: 0 });
    }, 30_000);

    it("gives no new way in to a device, an API key, or an impersonation", async () => {
      const phone = await device(bob);
      const key = await call("POST", "/api/auth/api-key/create", { cookie: bob, origin: "http://localhost:3000" }, { name: "script" });
      expect(key.status).toBe(200);
      const viewing = await login("alice");
      const started = await call("POST", "/api/admin/impersonate/start", { cookie: viewing }, { targetUserId: gateway.accountId("bob") });
      expect(started.status).toBe(204);
      const callers: Headers[] = [at(PUBLIC, phone), { authorization: `Bearer ${key.body.key}` }, { cookie: viewing }];
      for (const headers of callers) {
        const read = await call("GET", "/api/remote-access", headers);
        expect([read.status, read.body]).toEqual([403, { error: "computer_only" }]);
        for (const [method, target] of [["POST", "/api/remote-access/link"], ["POST", "/api/remote-access/sign-out-all"], ["DELETE", "/api/remote-access/host"]] as const) {
          expect([method, target, (await call(method, target, headers, {})).status]).toEqual([method, target, 403]);
        }
      }
      expect((await call("GET", "/api/remote-access")).status).toBe(401);
      expect((await call("POST", "/api/remote-access/link")).status).toBe(401);
    }, 30_000);

    it("gives no session to a user who was banned, removed or lost the approval", async () => {
      const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
      const carol = await login("carol");
      const dave = await login("dave");
      const links = [await link(bob), await link(carol), await link(dave)];
      const change = (sql: string, user: "bob" | "carol" | "dave") => getMultiUserRuntime()!.db.prepare(sql).run(gateway.accountId(user));
      change("UPDATE user SET banned = 1 WHERE id = ?", "bob");
      change("UPDATE user SET approved = 0 WHERE id = ?", "carol");
      change("DELETE FROM user WHERE id = ?", "dave");
      for (const secret of links) {
        const reply = await scan(secret);
        expect([reply.status, reply.body, reply.headers["set-cookie"]]).toEqual([410, { error: "link_expired" }, undefined]);
      }
    }, 30_000);

    it("reports Remote access by the session: device, computer, or nothing under impersonation and for an API key", async () => {
      const read = async (headers: Headers) => (await call("GET", "/api/capabilities", headers)).body.remoteAccess;
      expect(await read(at(PUBLIC, await device(bob)))).toBe("device");
      expect(await read(at(PUBLIC, await device(alice)))).toBe("device");
      expect(await read({ cookie: alice })).toBe("computer");
      expect(await read({ cookie: bob })).toBe("computer");
      expect(await read({})).toBeUndefined();
      const key = await call("POST", "/api/auth/api-key/create", { cookie: bob, origin: "http://localhost:3000" }, { name: "script" });
      expect(await read({ authorization: `Bearer ${key.body.key}` })).toBeUndefined();
      expect((await call("POST", "/api/admin/impersonate/start", { cookie: alice }, { targetUserId: gateway.accountId("bob") })).status).toBe(204);
      expect(await read({ cookie: alice })).toBeUndefined();
    }, 30_000);

    it("lets a device read its session, sign out, and sign in again, and closes the rest of the auth routes", async () => {
      const phone = await device(alice);
      const headers = at(PUBLIC, phone);
      const refused: [string, string][] = [
        ["POST", "/api/auth/api-key/create"], ["GET", "/api/auth/api-key/list"], ["POST", "/api/auth/api-key/delete"],
        ["GET", "/api/auth/list-sessions"], ["POST", "/api/auth/revoke-session"], ["POST", "/api/auth/revoke-sessions"],
        ["POST", "/api/auth/revoke-other-sessions"], ["GET", "/api/auth/list-accounts"], ["POST", "/api/auth/link-social"],
        ["POST", "/api/auth/unlink-account"], ["POST", "/api/auth/get-access-token"], ["POST", "/api/auth/refresh-token"],
        ["GET", "/api/auth/account-info"], ["POST", "/api/auth/change-password"], ["POST", "/api/auth/change-email"],
        ["POST", "/api/auth/update-user"], ["POST", "/api/auth/delete-user"],
        ["POST", "/api/auth/gateway-link/approve"], ["GET", "/api/auth/gateway-link/links"],
        ["POST", "/api/auth/api-key/%63reate"],
      ];
      for (const [method, target] of refused) {
        const reply = await call(method, target, headers, method === "GET" ? undefined : { name: "lost-phone" });
        expect([method, target, reply.status, reply.body]).toEqual([method, target, 403, { error: "computer_only" }]);
      }
      // The Better Auth admin routes are closed to each caller.
      expect((await call("POST", "/api/auth/admin/impersonate-user", headers, {})).status).toBe(404);
      expect((await call("GET", "/api/auth/api-key/list", { cookie: alice })).body).toMatchObject({ total: 0 });
      const key = await call("POST", "/api/auth/api-key/create", { cookie: alice, origin: "http://localhost:3000" }, { name: "script" });
      expect(key.status).toBe(200);
      expect((await call("GET", "/api/auth/list-sessions", { cookie: alice })).status).toBe(200);

      expect(await who(phone)).toBe("alice");
      expect((await call("POST", "/api/auth/sign-out", headers, {})).status).toBe(200);
      const again = await call("POST", "/api/auth/sign-in/email", at(PUBLIC), { email: "alice@example.test", password: "fixture-password-123" });
      expect(again.status).toBe(200);
      expect((await call("GET", "/api/auth/list-sessions", at(PUBLIC, cookies(again)))).status).toBe(200);
    }, 30_000);

    it("refuses webhook management and an impersonation from a device only", async () => {
      const phone = at(PUBLIC, await device(alice));
      const base = "/api/agents/pilot/webhooks";
      const hook = { name: "triage", prompt: "Sort the event.", credentialMode: "team" };
      const own = { cookie: alice, origin: "http://localhost:3000" };
      const created = await call("POST", base, own, hook);
      expect(created.status).toBe(201);
      const actions: [string, string, unknown?][] = [
        ["GET", base], ["POST", base, { ...hook, name: "other" }], ["PATCH", `${base}/triage`, { enabled: false }],
        ["DELETE", `${base}/triage`], ["POST", `${base}/triage/rotate`], ["GET", "/api/agents/pilot/%77ebhooks"],
        ["POST", "/api/admin/impersonate/start", { targetUserId: gateway.accountId("bob") }],
      ];
      for (const [method, target, body] of actions) {
        const reply = await call(method, target, phone, method === "GET" ? undefined : body ?? {});
        expect([method, target, reply.status, reply.body]).toEqual([method, target, 403, { error: "computer_only" }]);
      }
      expect((await call("GET", base, own)).body).toEqual([created.body]);
      expect((await call("GET", `${base}/triage/calls`, phone)).status).toBe(200);
      expect((await call("GET", "/api/impersonation/status", { cookie: alice })).body).toEqual({ active: false });
      // The normal session reaches each route.
      expect((await call("PATCH", `${base}/triage`, own, { enabled: false })).status).toBe(200);
      expect((await call("POST", `${base}/triage/rotate`, own)).status).toBe(200);
      expect((await call("DELETE", `${base}/triage`, own)).status).toBe(200);
      expect((await call("POST", "/api/admin/impersonate/start", own, { targetUserId: gateway.accountId("bob") })).status).toBe(204);
    }, 30_000);

    it("refuses an account approval and a role change from a device only", async () => {
      const phone = at(PUBLIC, await device(alice));
      const target = `/api/admin/users/${gateway.accountId("bob")}`;
      const bobRow = async (headers: Headers) =>
        (await call("GET", "/api/admin/users", headers)).body.users.find((user: { email: string }) => user.email === "bob@example.test");
      const before = await bobRow(phone);
      const reply = await call("PATCH", target, phone, { role: "admin", approved: false });
      expect([reply.status, reply.body]).toEqual([403, { error: "computer_only" }]);
      expect(await bobRow(phone)).toEqual(before);
      const userPhone = await call("PATCH", target, at(PUBLIC, await device(bob)), { approved: false });
      expect([userPhone.status, userPhone.body]).toEqual([403, { error: "computer_only" }]);
      expect((await call("PATCH", target, { cookie: alice }, { role: "admin" })).status).toBe(200);
      expect((await bobRow({ cookie: alice })).role).toBe("admin");
    }, 30_000);

    it("refuses a skill import token from a device only", async () => {
      const phone = at(PUBLIC, await device(bob));
      const reply = await call("POST", "/api/skills/import-token", phone, {});
      expect([reply.status, reply.body]).toEqual([403, { error: "computer_only" }]);
      expect((await call("GET", "/api/skills/import-token", { cookie: bob })).body).toEqual({ tokens: [] });
      expect((await call("POST", "/api/skills/import-token", { cookie: bob })).status).toBe(201);
    }, 30_000);

    it("refuses an API key removal from a device only", async () => {
      const own = { cookie: bob, origin: "http://localhost:3000" };
      const key = await call("POST", "/api/auth/api-key/create", own, { name: "script" });
      const target = `/api/user/token/${key.body.id}`;
      const reply = await call("DELETE", target, at(PUBLIC, await device(bob)));
      expect([reply.status, reply.body]).toEqual([403, { error: "computer_only" }]);
      expect((await call("GET", "/api/auth/api-key/list", { cookie: bob })).body).toMatchObject({ total: 1 });
      expect((await call("DELETE", target, own)).status).toBe(200);
      expect((await call("GET", "/api/auth/api-key/list", { cookie: bob })).body).toMatchObject({ total: 0 });
    }, 30_000);

    it("shows the public address to the superadmin only, and refuses the host name of a normal user", async () => {
      expect(await state(alice)).toEqual({
        devices: 0, link: null, hostName: PUBLIC, hostNameFrom: "config", uiPort: 3000, reachable: null,
      });
      expect((await call("PUT", "/api/remote-access/host", { cookie: bob }, { hostName: HOST })).body).toEqual({ error: "forbidden" });
      expect((await call("DELETE", "/api/remote-access/host", { cookie: bob })).status).toBe(403);
      const foreign = await call("PUT", "/api/remote-access/host", { cookie: alice, origin: "https://evil.example" }, { hostName: HOST });
      expect([foreign.status, foreign.body]).toEqual([403, { error: "untrusted_origin" }]);
      expect((await call("POST", "/api/remote-access/sign-out", { cookie: bob })).status).toBe(404);
    }, 30_000);
  });

  describe("with a saved host name", () => {
    it("works at once: a link, a device that chats, saves and signs itself out", async () => {
      await start({ multiUser: true, recheckMs: 60_000, enableDurableMode: true });
      const alice = await login("alice");
      const bob = await login("bob");
      const none = await call("POST", "/api/remote-access/link", { cookie: bob });
      expect([none.status, none.body]).toEqual([409, { error: "no_host_name" }]);
      // With no public address, only the superadmin has the menu item.
      expect((await call("GET", "/api/capabilities", { cookie: bob })).body.remoteAccess).toBeUndefined();
      expect((await call("GET", "/api/capabilities", { cookie: alice })).body.remoteAccess).toBe("computer");

      const saved = await call("PUT", "/api/remote-access/host", { cookie: alice }, { hostName: HOST });
      expect(saved.body).toMatchObject({ hostName: HOST, hostNameFrom: "saved", devices: 0 });
      const made = await call("POST", "/api/remote-access/link", { cookie: bob });
      expect(made.body.url).toMatch(new RegExp(`^https://${HOST}/sign-in#`));
      // The base URL is plain http, and the public address is https.
      const scanned = await scan(await link(bob), undefined, HOST);
      for (const value of scanned.headers["set-cookie"]!) expect(value).toContain("Secure");
      const phone = cookies(scanned);

      const socket = await openSocket(at(HOST, phone));
      const events: { type: string }[] = [];
      socket.on("message", (data) => events.push(JSON.parse(data.toString())));
      socket.send(JSON.stringify({ type: "send", agentId: "pilot", message: "How are the seedlings?", clientSendId: "from-device" }));
      await vi.waitFor(() => expect(events.some((event) => event.type === "done")).toBe(true), { timeout: 10_000 });
      expect((await call("PUT", "/api/me/durable-mode", at(HOST, phone), { enabled: true })).status).toBe(200);
      // Better Auth trusts the new origin, and CORS allows it.
      const signOut = await call("POST", "/api/auth/sign-out", at(HOST, phone), {});
      expect([signOut.status, signOut.headers["access-control-allow-origin"]]).toEqual([200, `https://${HOST}`]);

      expect((await call("GET", `/api/remote-access/ping?challenge=pear`, at(HOST))).body).toEqual({ answer: expect.any(String) });
      expect((await call("GET", `/api/remote-access/ping?challenge=pear`)).status).toBe(404);
    }, 30_000);

    it("closes an idle device socket after the name is removed in the config file", async () => {
      await start({ multiUser: true, recheckMs: 100 });
      const alice = await login("alice");
      await call("PUT", "/api/remote-access/host", { cookie: alice }, { hostName: HOST });
      const socket = await openSocket(at(HOST, await device(alice, HOST)));
      const code = new Promise<number>((resolve) => socket.once("close", resolve));
      const file = path.join(gateway.home, "mage.json");
      const config = JSON.parse(await fs.readFile(file, "utf8"));
      delete config.remoteAccess;
      await fs.writeFile(file, JSON.stringify(config));
      (await import("../config/index.js")).reloadConfig();
      expect(await code).toBe(1008);
    }, 30_000);

    it("serves a new host name on the packaged UI listener with no restart", async () => {
      const webDist = await fs.mkdtemp(path.join(os.tmpdir(), "mage-remote-web-"));
      await fs.writeFile(path.join(webDist, "index.html"), "<html>app shell</html>");
      const probe = http.createServer();
      await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
      const uiPort = (probe.address() as { port: number }).port;
      await new Promise((resolve) => probe.close(resolve));
      vi.stubEnv("MAGE_WEB_DIST", webDist);
      try {
        await start({ multiUser: true, appViews: true, extraConfig: { ui: { port: uiPort } } });
        const alice = await login("alice");
        await call("PUT", "/api/remote-access/host", { cookie: alice }, { hostName: HOST });
        // The test gateway has a random port, so this check reads the page files of the listener only.
        const gatewayPort = port;
        port = uiPort;
        const page = await call("GET", "/sign-in", { host: HOST });
        expect([page.status, page.body]).toEqual([200, "<html>app shell</html>"]);
        expect((await call("GET", "/sign-in", { host: "other.example" })).status).toBe(403);
        port = gatewayPort;
      } finally {
        await fs.rm(webDist, { recursive: true, force: true });
      }
    }, 30_000);

    it("ends the links and devices of all users when the name changes, also in the config file", async () => {
      await start({ multiUser: true, recheckMs: 60_000 });
      const alice = await login("alice");
      const bob = await login("bob");
      await call("PUT", "/api/remote-access/host", { cookie: alice }, { hostName: HOST });
      const phone = await device(bob, HOST);
      const open = await link(alice);
      const code = new Promise<number>((resolve) => void openSocket(at(HOST, phone)).then((socket) => socket.once("close", resolve)));
      await openSocket(at(HOST, phone));
      const removed = await call("DELETE", "/api/remote-access/host", { cookie: alice });
      expect(removed.body).toMatchObject({ hostName: null, hostNameFrom: null, devices: 0 });
      expect(await code).toBe(1008);
      expect((await call("GET", "/api/agents", at(HOST, phone))).status).toBe(401);
      await call("PUT", "/api/remote-access/host", { cookie: alice }, { hostName: HOST });
      expect((await scan(open, undefined, HOST)).body).toEqual({ error: "link_expired" });
      expect(await who(bob)).toBe("bob");
    }, 30_000);
  });
});

it("does not let a public prefix carry a request to a private route", async () => {
  await start();
  await setHost();
  const remote = { host: "elsewhere.example", "x-forwarded-for": DEVICE_ADDRESS };
  const targets = ["/hooks/../api/agents", "/hooks/%2e%2e/api/agents", "/internal/%2E%2E/api/agents", "/hooks\\..\\api\\agents", "/hooks/..%2fapi/agents",
    "/d-assets/../api/agents", "http://localhost/api/agents", "//localhost/api/agents"];
  for (const target of targets) {
    for (const headers of [remote, proxied()]) {
      const reply = await call("GET", target, headers);
      expect([target, JSON.stringify(reply.body)]).toEqual([target, expect.not.stringContaining("pilot")]);
    }
  }
}, 30_000);

it("gives a signed-in device the linked agents in rooms, in conversations and in the agents that it can ask", async () => {
  const { linkedGateways, json, threadRoom } = await import("../test-utils/linked-rooms.js");
  const { hub, desktop } = await linkedGateways();
  try {
    port = Number(new URL((await desktop.request("/health")).url).port);
    await setHost();
    const cookie = cookieOf(await signIn());
    const text = async (target: string, headers: Headers = {}) => JSON.stringify((await call("GET", target, headers)).body);
    const offers = "/api/rooms/borrowable-agents";
    await vi.waitFor(async () => expect(await text(offers, proxied(cookie))).toContain("iris@ridge"), { timeout: 12_000, interval: 200 });
    const room = await call("POST", "/api/rooms", proxied(cookie), { name: "Beds", agentIds: ["iris@ridge"] });
    expect(room.status).toBe(201);
    const detail = `/api/rooms/${room.body.id}`;
    for (const target of [offers, detail, "/api/agents/pilot/askable-agents"]) {
      expect([target, await text(target, proxied(cookie))]).toEqual([target, expect.stringContaining("iris@ridge")]);
    }
    expect(await text("/api/rooms", proxied(cookie))).toContain(room.body.id);
    expect((await call("GET", `${detail}/feed`, proxied(cookie))).status).toBe(200);
    const socket = await openSocket(proxied(cookie));
    const events: { type: string; roomId?: string; message?: string }[] = [];
    socket.on("message", (data) => events.push(JSON.parse(data.toString())));
    socket.send(JSON.stringify({ type: "subscribeRoomFeed", roomId: room.body.id }));
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ roomId: room.body.id })));
    expect(events).not.toContainEqual(expect.objectContaining({ type: "error" }));

    // A mention of the borrowed agent makes a run of the room. The device gets it.
    expect((await desktop.request("/api/me/durable-mode", json("PUT", { enabled: true }))).status).toBe(200);
    const deviceSocket = await openSocket(proxied(cookie));
    const changed: unknown[] = [];
    deviceSocket.on("message", (data) => {
      const event = JSON.parse(data.toString());
      if (event.type === "agent_run_changed") changed.push(event);
    });
    const shared = await threadRoom(desktop, ["pilot", "iris@ridge"]);
    await desktop.script("@iris weigh the beans.", "Nine, as said.");
    hub.script("Nine kilos.");
    await shared.post("from-device", "@pilot check the beans.");
    for (const target of ["/api/agent-conversations", "/api/agent-conversations/runs"]) {
      await vi.waitFor(async () => expect(await text(target, proxied(cookie))).toContain("beans"), { timeout: 12_000, interval: 200 });
    }
    await vi.waitFor(() => expect(changed).not.toEqual([]));
    // Search and Open loops also give the device the rooms with a borrowed agent.
    for (const target of ["/api/chat-search?q=beans", "/api/me/open-loops"]) {
      await vi.waitFor(async () => expect([target, await text(target, proxied(cookie))])
        .toEqual([target, expect.stringContaining(shared.room.split("/").pop()!)]), { timeout: 12_000, interval: 200 });
    }
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

it("gives a signed-in device the runs that crossed to a linked gateway", async () => {
  const { linkedGateways, json } = await import("../test-utils/linked-rooms.js");
  const { hub, desktop } = await linkedGateways({ lends: false });
  try {
    port = Number(new URL((await desktop.request("/health")).url).port);
    expect((await desktop.request("/api/me/durable-mode", json("PUT", { enabled: true }))).status).toBe(200);
    await vi.waitFor(async () => expect((await call("GET", "/api/agents/pilot/askable-agents")).body.agents)
      .toContainEqual(expect.objectContaining({ id: "iris@ridge" })), { timeout: 15_000, interval: 200 });
    await setHost();
    const cookie = cookieOf(await signIn());
    const events = async (headers: Headers) => {
      const socket = await openSocket(headers);
      const runIds: string[] = [];
      socket.on("message", (data) => {
        const event = JSON.parse(data.toString());
        if (event.type === "agent_run_changed") runIds.push(event.runId);
      });
      return runIds;
    };
    const computerEvents = await events({});
    const deviceEvents = await events(proxied(cookie));

    const runs = async () => (await call("GET", "/api/agents/pilot/agent-runs")).body.items as { id: string; conversationId: string; agentId: string; status: string }[];
    const delegate = async (agent: string, task: string, count: number) => {
      await desktop.script({ tool: "ask_agent", args: { action: "start", agent, message: task } }, "Done.");
      expect((await call("POST", "/api/agents/pilot/messages", {}, { message: task, clientSendId: `send-${count}` })).status).toBe(202);
      await vi.waitFor(async () => expect((await runs()).filter((run) => run.status === "done")).toHaveLength(count),
        { timeout: 20_000, interval: 150 });
      return (await runs()).find((run) => run.agentId === agent)!;
    };
    hub.script("Twelve pear crates.");
    const linkedRun = await delegate("iris@ridge", "Count the pear crates.", 1);

    const details = (run: typeof linkedRun) => [
      `/api/agents/pilot/agent-runs/${run.id}`, `/api/agent-conversations/${run.conversationId}/runs/${run.id}`,
      `/api/agent-conversations/${run.conversationId}`, `/api/agent-conversations/${run.conversationId}/first`,
    ];
    const lists = ["/api/agents/pilot/agent-runs", "/api/agents/pilot/agent-runs?conversation=main",
      "/api/agent-conversations", "/api/agent-conversations/runs"];
    for (const target of details(linkedRun)) {
      expect([target, (await call("GET", target, proxied(cookie))).status]).toEqual([target, 200]);
      expect([target, (await call("GET", target, proxied())).status]).toEqual([target, 401]);
    }
    for (const target of lists) {
      expect(JSON.stringify((await call("GET", target, proxied(cookie))).body)).toContain(linkedRun.id);
    }
    expect((await call("POST", `/api/agents/pilot/agent-runs/${linkedRun.id}/stop`, proxied(cookie))).status).not.toBe(404);
    expect(computerEvents).toContain(linkedRun.id);
    expect(deviceEvents).toContain(linkedRun.id);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 90_000);

describe("local dashboards on a signed-in device", () => {
  beforeEach(() => start());

  it("use the host name in the page policy, the edit address and the list links", async () => {
    const dashboards = path.join(gateway.home, "agents", "pilot", "data", "dashboards");
    const page = "<!doctype html><html><head><title>Report</title></head><body>PAGE</body></html>";
    await fs.mkdir(dashboards, { recursive: true });
    await fs.writeFile(path.join(dashboards, "report.html"), page);
    const { getDashboardRegistry } = await import("../canvas/store.js");
    const { CONFIG_DIR } = await import("../config/index.js");
    const { id } = await getDashboardRegistry(path.join(CONFIG_DIR, "canvas", "registry.json"))
      .createOwned("pilot", "report.html", "local", page);
    await setHost();
    const phone = await signedIn();
    const local = "http://localhost:3000";

    for (const [headers, origin] of [[proxied(phone), `https://${HOST}`], [{}, local]] as const) {
      const view = await call("GET", `/d/${id}`, headers);
      expect(view.status).toBe(200);
      const policy = String(view.headers["content-security-policy"]);
      expect(policy).toContain(`script-src 'unsafe-inline' ${origin}/d-assets/;`);
      expect(policy).toContain(`connect-src ${origin}/d/;`);
      expect(view.body).toContain(`"editBase":"${origin}/d/${id}"`);
      const all = await call("GET", "/api/dashboards", headers);
      expect(all.body.owned.map((row: { link: string }) => row.link)).toEqual([`${origin}/d/${id}`]);
      const ofAgent = await call("GET", "/api/agents/pilot/dashboards", headers);
      expect(ofAgent.body.map((row: { link: string }) => row.link)).toEqual([`${origin}/d/${id}`]);
    }
  });
});

describe("views of a linked agent on a signed-in device", () => {
  const computer = { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" };
  const device = (cookie: string) => proxied(cookie, { "sec-fetch-site": "same-origin" });
  /** A request of a sandboxed frame: the host name, and no cookie. */
  const framed = (extra: Headers = {}): Headers => ({ host: HOST, "x-forwarded-for": DEVICE_ADDRESS, "content-type": "text/plain", ...extra });
  const opaque = framed({ origin: "null" });
  const navigation = (cookie?: string): Headers => ({ host: HOST, "x-forwarded-for": DEVICE_ADDRESS,
    "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin", ...(cookie && { cookie }) });
  const DASHBOARD = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6";
  const VIEWS = "/api/relay/dashboard-views";
  const PAGES = "/api/relay/extension-views";
  let linked: http.Server;
  let received: string[];
  /** Holds back the next remote page until the test releases it. */
  let held: Promise<void> | undefined;

  beforeEach(async () => {
    const { DASHBOARD_EMBED_HEADERS: names, encodeDashboardEmbedMeta, DASHBOARD_EMBED_VERSION, DASHBOARD_EMBED_ASSET_VERSION, DASHBOARD_EMBED_POLICY_VERSION } =
      await import("../canvas/embed-contract.js");
    received = [];
    held = undefined;
    linked = http.createServer(async (request, response) => {
      const url = request.url ?? "";
      received.push(`${request.method} ${url}`);
      request.resume();
      if (url.includes("/embed")) {
        await held;
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          [names.version]: String(DASHBOARD_EMBED_VERSION), [names.assets]: DASHBOARD_EMBED_ASSET_VERSION, [names.policy]: String(DASHBOARD_EMBED_POLICY_VERSION),
          [names.meta]: encodeDashboardEmbedMeta({ dashboardId: DASHBOARD, agentId: "far", canWrite: true, canEdit: true, chat: null, annotation: false }),
        });
        return response.end("<h1>orchard dashboard</h1>");
      }
      if (request.method === "GET" && url === "/x/notes/board") {
        response.writeHead(200, { "content-type": "text/html" });
        return response.end("<h1>orchard notes</h1>");
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => linked.listen(0, "127.0.0.1", resolve));
    await start();
    await setHost();
    await fs.writeFile(path.join(gateway.home, "remote-gateways.json"), JSON.stringify([
      { name: "orchard", url: `http://127.0.0.1:${(linked.address() as { port: number }).port}`, token: "orchard-secret-token" },
    ]), { mode: 0o600 });
  });

  afterEach(() => {
    linked.closeAllConnections();
    linked.close();
  });

  /** Opens both views, as the app does, and returns the two requests that their pages make. */
  async function openViews(headers: Headers, frame: Headers) {
    const dashboard = await call("POST", VIEWS, headers, { gateway: "orchard", dashboardId: DASHBOARD });
    expect([dashboard.status, dashboard.body.error]).toEqual([201, undefined]);
    expect((await call("GET", `${VIEWS}/${dashboard.body.handle}/shell`, frame)).status).toBe(200);
    expect((await call("GET", `${VIEWS}/${dashboard.body.handle}/frame`, frame)).body).toBe("<h1>orchard dashboard</h1>");
    const page = await call("POST", PAGES, headers, { gateway: "orchard", extensionId: "notes", url: "/x/notes/board" });
    expect([page.status, page.body.error]).toEqual([201, undefined]);
    expect((await call("GET", page.body.pageUrl, frame)).body).toBe("<h1>orchard notes</h1>");
    return {
      handle: dashboard.body.handle as string,
      pageUrl: page.body.pageUrl as string,
      edit: `${VIEWS}/${dashboard.body.handle}/edit`,
      operation: `${page.body.pageUrl}/save`,
      text: JSON.stringify([dashboard.body, page.body]),
    };
  }

  /** The status of the edit, of the operation, and of a reload of the extension page. */
  async function use(view: { edit: string; operation: string; pageUrl: string }, headers: Headers = opaque) {
    const reload: Headers = { ...headers, "sec-fetch-dest": "iframe" };
    delete reload.origin;
    return [
      (await call("POST", view.edit, headers, { token: "edit" })).status,
      (await call("POST", view.operation, headers, {})).status,
      (await call("GET", view.pageUrl, reload)).status,
    ];
  }

  it("opens, edits, runs an operation and reloads with no cookie", async () => {
    const cookie = await signedIn();
    const view = await openViews(device(cookie), navigation(cookie));
    expect(view.text).not.toContain("orchard-secret-token");
    const edit = await call("POST", view.edit, opaque, { token: "edit" });
    expect([edit.status, edit.body, edit.headers["access-control-allow-origin"]]).toEqual([200, { ok: true }, "null"]);
    const operation = await call("POST", view.operation, opaque, {});
    expect([operation.status, operation.headers["access-control-allow-origin"]]).toEqual([200, "null"]);
    expect(await use(view)).toEqual([200, 200, 200]);
    expect(received).toContain(`POST /d/${DASHBOARD}/edit`);
    expect(received).toContain("POST /x/notes/board/save");
  }, 30_000);

  it("refuses an unknown handle and a view of this computer on the host name", async () => {
    const mine = await openViews(computer, { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" });
    await signedIn();
    const unknown = "u".repeat(43);
    received.length = 0;
    for (const view of [mine, { edit: `${VIEWS}/${unknown}/edit`, operation: `${PAGES}/${unknown}/x/notes/board/save`, pageUrl: `${PAGES}/${unknown}/x/notes/board` }]) {
      expect(await use(view)).toEqual([410, 410, 410]);
    }
    expect(received).toEqual([]);
    expect(await use(mine, { origin: "null", "content-type": "text/plain" })).toEqual([200, 200, 200]);
  }, 30_000);

  it("ends the views of a device at its sign-out, and keeps those of this computer", async () => {
    const phone = await signedIn();
    const tablet = await signedIn();
    const local = { origin: "null", "content-type": "text/plain" };
    const mine = await openViews(computer, { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" });
    const phones = await openViews(device(phone), navigation(phone));
    const tablets = await openViews(device(tablet), navigation(tablet));

    expect((await call("POST", "/api/remote-access/sign-out", proxied(phone))).status).toBe(204);
    received.length = 0;
    expect(await use(phones)).toEqual([410, 410, 410]);
    expect((await call("POST", `${VIEWS}/read`, device(tablet), { handle: phones.handle })).status).toBe(410);
    expect(received).toEqual([]);
    expect(await use(tablets)).toEqual([200, 200, 200]);
    expect(await use(mine, local)).toEqual([200, 200, 200]);

    await call("POST", "/api/remote-access/sign-out-all");
    received.length = 0;
    expect(await use(tablets)).toEqual([401, 401, 401]);
    // A new sign-in does not bring an old view back.
    await signedIn();
    expect(await use(tablets)).toEqual([410, 410, 410]);
    expect(received).toEqual([]);
    expect(await use(mine, local)).toEqual([200, 200, 200]);
  }, 30_000);

  it("gives no usable view when the sign-out comes during a prepare", async () => {
    const cookie = await signedIn();
    let release!: () => void;
    held = new Promise((resolve) => { release = resolve; });
    const pending = call("POST", VIEWS, device(cookie), { gateway: "orchard", dashboardId: DASHBOARD });
    await vi.waitFor(() => expect(received.join()).toContain("/embed"));
    await call("POST", "/api/remote-access/sign-out-all");
    release();
    // No view exists, also not one that this computer could use.
    expect(await pending).toMatchObject({ status: 410, body: { error: "dashboard_view_expired" } });
  }, 30_000);

  it("sends no write to the linked gateway when the sign-out comes while the body arrives", async () => {
    const cookie = await signedIn();
    const view = await openViews(device(cookie), navigation(cookie));
    received.length = 0;
    const body = JSON.stringify({ token: "edit" });
    const writes = [view.edit, view.operation].map((target) => {
      const request = http.request({ host: "127.0.0.1", port, method: "POST", path: target, headers: { ...opaque, "content-length": String(body.length) } });
      const status = new Promise<number>((resolve, reject) => {
        request.on("response", (response) => { response.resume(); resolve(response.statusCode ?? 0); });
        request.on("error", reject);
      });
      request.write(body.slice(0, 5));
      return { request, status };
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await call("POST", "/api/remote-access/sign-out-all");
    for (const { request } of writes) request.end(body.slice(5));
    expect(await Promise.all(writes.map(({ status }) => status))).toEqual([410, 410]);
    expect(received).toEqual([]);
  }, 30_000);
});
