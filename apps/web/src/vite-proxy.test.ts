import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, preview, type Logger } from "vite";

describe("vite dev proxy", () => {
  const closers: Array<() => Promise<void>> = [];
  let home: string;
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "mage-vite-proxy-"));
    for (const name of Object.keys(process.env)) {
      if (!/^(?:PATH|TMPDIR|TMP|TEMP|LANG|LC_[A-Z_]+|TZ|CI|NODE_ENV|VITEST(?:_.*)?)$/.test(name)) vi.stubEnv(name, undefined);
    }
    vi.stubEnv("HOME", home);
    vi.stubEnv("MAGE_HOME", path.join(home, "mage"));
  });
  afterEach(async () => {
    try {
      await Promise.all(closers.splice(0).map((close) => close()));
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(home, { recursive: true, force: true });
    }
  });

  it("adds the client address to X-Forwarded-For for a request and a socket upgrade", async () => {
    const seen: Array<string | string[] | undefined> = [];
    let upgradeHeaders: http.IncomingHttpHeaders | undefined;
    const gateway = http.createServer((req, res) => {
      seen.push(req.headers["x-forwarded-for"]);
      res.end("ok");
    });
    gateway.on("upgrade", (req, socket) => {
      upgradeHeaders = req.headers;
      seen.push(req.headers["x-forwarded-for"]);
      socket.destroy();
    });
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => { gateway.closeAllConnections(); gateway.close(() => resolve()); }));
    const gatewayPort = (gateway.address() as AddressInfo).port;
    vi.stubEnv("MAGE_GATEWAY_PORT", String(gatewayPort));
    const ui = await createServer({
      configFile: new URL("../vite.config.ts", import.meta.url).pathname,
      logLevel: "silent",
      server: { port: 0, host: "127.0.0.1" },
    });
    closers.push(() => ui.close());
    await ui.listen();
    const uiPort = (ui.httpServer?.address() as AddressInfo).port;

    await fetch(`http://127.0.0.1:${uiPort}/api/agents`, { headers: { "x-forwarded-for": "10.0.0.5" } });
    await new Promise<void>((resolve) => {
      const upgrade = http.request({
        port: uiPort,
        host: "127.0.0.1",
        path: "/ws",
        headers: {
          connection: "Upgrade",
          upgrade: "websocket",
          origin: `http://127.0.0.1:${uiPort}`,
          "sec-websocket-version": "13",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
          "x-forwarded-for": "10.0.0.5",
        },
      });
      upgrade.on("error", () => resolve());
      upgrade.on("close", () => resolve());
      upgrade.end();
    });
    expect(seen).toEqual(["10.0.0.5,127.0.0.1", "10.0.0.5,127.0.0.1"]);
    expect(upgradeHeaders).toMatchObject({
      host: `127.0.0.1:${gatewayPort}`,
      origin: `http://127.0.0.1:${uiPort}`,
    });
  });

  it("keeps a viewer grant out of the proxy error log when the gateway connection fails", async () => {
    // An ephemeral port with no listener stands for a gateway that is down.
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("MAGE_GATEWAY_PORT", String((closed.address() as AddressInfo).port));
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const errors: string[] = [];
    const customLogger: Logger = {
      info: () => undefined,
      warn: () => undefined,
      warnOnce: () => undefined,
      error: (message) => { errors.push(message); },
      clearScreen: () => undefined,
      hasErrorLogged: () => false,
      hasWarned: false,
    };
    const ui = await createServer({
      configFile: new URL("../vite.config.ts", import.meta.url).pathname,
      customLogger,
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { port: 0, host: "127.0.0.1" },
    });
    closers.push(() => ui.close());
    await ui.listen();
    const uiPort = (ui.httpServer?.address() as AddressInfo).port;

    const grant = "synthetic-grant-not-a-real-credential-0000";
    const id = "A".repeat(32);
    const viewerRequests = [
      `/api/relay/dashboard-views/${grant}/${id}/`,
      `/api/relay/dashboard-views/${grant}/${id}/?region=emea`,
      `/api/relay/dashboard-views/${grant}/current`,
      `/api/relay/dashboard-views%2F${grant}/${id}/`,
      `/api/relay/dashboard-views%252F${grant}/${id}/`,
      `/api/relay/dashboard%2Dviews/${grant}/${id}/`,
      `/api/Relay/Dashboard-Views/${grant}/${id}/`,
      `/api/relay/dashboard-views%2F${grant}%zz/${id}/`,
    ];
    for (const path of viewerRequests) {
      const response = await fetch(`http://127.0.0.1:${uiPort}${path}`);
      expect(response.status).toBe(500);
    }
    expect(errors).toHaveLength(viewerRequests.length);
    for (const message of errors) {
      expect(message).toContain("http proxy error");
      expect(message).not.toContain(grant);
    }

    // The status path of a browser link holds an attempt ID, in every spelling.
    errors.length = 0;
    const attempt = "SyntheticAttemptNotReal0123456789abcdefghi";
    const linkRequests = [
      `/api/relay/link/status/${attempt}`,
      `/api/relay/link%2Fstatus%2F${attempt}`,
      `/api/Relay/Link/status/${attempt}`,
      `/api/relay/link/status/${attempt}?x=1`,
    ];
    for (const path of linkRequests) {
      expect((await fetch(`http://127.0.0.1:${uiPort}${path}`)).status).toBe(500);
    }
    expect(errors).toHaveLength(linkRequests.length);
    for (const message of errors) {
      expect(message).toContain("http proxy error");
      expect(message).not.toContain(attempt);
    }

    // The remote link paths hold request IDs, and a stray request can hold a verifier. The whole target is hidden.
    errors.length = 0;
    const requestId = "SyntheticRequestNotReal0123456789abcdefghi";
    const remoteLinkRequests = [
      `/api/auth/gateway-link/requests/${requestId}`,
      `/api/auth/gateway-link/token?verifier=${requestId}`,
      `/api/auth/gateway%2Dlink/requests/${requestId}`,
      `/api/auth/gateway-link%2Frequests%2F${requestId}`,
      `/api/Auth/Gateway-Link/requests/${requestId}`,
      `/api/auth/gateway-link%3Fverifier=${requestId}`,
    ];
    for (const path of remoteLinkRequests) {
      expect((await fetch(`http://127.0.0.1:${uiPort}${path}`)).status).toBe(500);
    }
    expect(errors).toHaveLength(remoteLinkRequests.length);
    for (const message of errors) {
      expect(message).toContain("http proxy error");
      expect(message).not.toContain(requestId);
    }

    errors.length = 0;
    const handle = "fake-model-attempt-handle";
    const query = "fake-model-access-query";
    const modelAccessRequests = [
      `/api/model-access/oauth/attempts/${handle}/answer?code=${query}`,
      `/api/model%2Daccess/oauth/attempts%2F${handle}?other=${query}`,
      `/api/model-access?other=${query}`,
    ];
    for (const path of modelAccessRequests) {
      expect((await fetch(`http://127.0.0.1:${uiPort}${path}`)).status).toBe(500);
    }
    expect(errors).toHaveLength(modelAccessRequests.length);
    for (const message of errors) {
      expect(message).toContain("http proxy error: /api/model-access/[redacted]");
      expect(message).not.toContain(handle);
      expect(message).not.toContain(query);
    }

    errors.length = 0;
    const hookKey = "sample-hook-key";
    for (const prefix of ["/hooks", "/api/hooks"]) {
      const response = await fetch(`http://127.0.0.1:${uiPort}${prefix}/sales/incoming/${hookKey}?label=sample`, { method: "POST" });
      expect(response.status).toBe(500);
      expect(errors.at(-1)).toContain(`http proxy error: ${prefix}/[redacted]`);
      expect(errors.at(-1)).not.toContain(hookKey);
    }

    // Pass raw paths to http.request so the client does not normalize backslashes.
    const rawWebhookTargets = [
      [`/hooks\\sales\\incoming\\${hookKey}?label=sample`, "/hooks"],
      [`/api/hooks\\sales\\incoming\\${hookKey}?label=sample`, "/api/hooks"],
      [`/api\\hooks/sales/incoming/${hookKey}?label=sample`, "/api/hooks"],
      [`/api%5chooks/sales/incoming/${hookKey}?label=sample`, "/api/hooks"],
    ];
    for (const [path, namespace] of rawWebhookTargets) {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const request = http.request({
          host: "127.0.0.1",
          port: uiPort,
          method: "POST",
          path,
        }, (response) => {
          response.resume();
          resolve(response.statusCode);
        });
        request.on("error", reject);
        request.end();
      });
      expect(status).toBe(500);
      const message = errors.at(-1);
      expect(message).toContain(`http proxy error: ${namespace}/[redacted]`);
      expect(message).toContain("ECONNREFUSED");
      for (const hidden of ["sales", "incoming", hookKey, "label="]) {
        expect(message).not.toContain(hidden);
      }
    }
    expect(errors).toHaveLength(2 + rawWebhookTargets.length);

    // Other proxy errors keep their request URL.
    errors.length = 0;
    expect((await fetch(`http://127.0.0.1:${uiPort}/api/agents?agent=pom`)).status).toBe(500);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("http proxy error: /api/agents?agent=pom");
    expect(errors[0]).toContain("ECONNREFUSED");
  });

  it("accepts a new host name and sends the gateway the address of the client", async () => {
    const seen: Array<[string | undefined, string | string[] | undefined]> = [];
    const gateway = http.createServer((req, res) => {
      seen.push([req.url, req.headers["x-forwarded-host"]]);
      res.end("ok");
    });
    gateway.on("upgrade", (req, socket) => {
      seen.push([req.url, req.headers["x-forwarded-host"]]);
      socket.destroy();
    });
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => { gateway.closeAllConnections(); gateway.close(() => resolve()); }));
    vi.stubEnv("MAGE_GATEWAY_PORT", String((gateway.address() as AddressInfo).port));
    const ui = await createServer({
      configFile: new URL("../vite.config.ts", import.meta.url).pathname,
      logLevel: "silent",
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { port: 0, host: "127.0.0.1" },
    });
    closers.push(() => ui.close());
    await ui.listen();
    const uiPort = (ui.httpServer?.address() as AddressInfo).port;
    const send = (path: string, headers: Record<string, string>, upgrade = false) => new Promise<number>((resolve) => {
      const request = http.request({ port: uiPort, host: "127.0.0.1", path, headers: upgrade
        ? { ...headers, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" }
        : headers }, (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      request.on("error", () => resolve(0));
      request.end();
    });

    for (const path of ["/api/agents", "/x/fixture/form", "/d/board"]) {
      expect(await send(path, { host: "desk.example" })).toBe(200);
      expect(seen.at(-1)).toEqual([path, "desk.example"]);
    }
    await send("/ws", { host: "desk.example" }, true);
    expect(seen.at(-1)).toEqual(["/ws", "desk.example"]);
    // A proxy before Vite rewrote Host to loopback.
    await send("/api/agents", { host: `127.0.0.1:${uiPort}`, "x-forwarded-host": "desk.example" });
    expect(seen.at(-1)).toEqual(["/api/agents", "desk.example"]);
    // A browser page at another name cannot pass as this computer with its own forwarded host.
    await send("/api/agents", { host: "evil.example", "x-forwarded-host": "localhost" });
    expect(seen.at(-1)).toEqual(["/api/agents", "evil.example"]);
  });

  /** A multi-user home with a saved host name, and a gateway that answers each request. */
  async function multiUserHome() {
    const gateway = http.createServer((_req, res) => res.end("ok"));
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => { gateway.closeAllConnections(); gateway.close(() => resolve()); }));
    vi.stubEnv("MAGE_GATEWAY_PORT", String((gateway.address() as AddressInfo).port));
    await fs.mkdir(path.join(home, "mage"), { recursive: true });
    await fs.writeFile(path.join(home, "mage", "mage.json"), JSON.stringify({
      extensions: { multiUser: { enabled: true } }, remoteAccess: { hostName: "desk.example" },
    }));
  }
  const statusOf = (port: number, host: string) => new Promise<number>((resolve) => {
    http.get({ port, host: "127.0.0.1", path: "/api/agents", headers: { host } }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
  });

  it("lets the dev server of a multi-user gateway serve the saved host name only", async () => {
    await multiUserHome();
    const ui = await createServer({
      configFile: new URL("../vite.config.ts", import.meta.url).pathname,
      logLevel: "silent",
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { port: 0, host: "127.0.0.1" },
    });
    closers.push(() => ui.close());
    await ui.listen();
    const port = (ui.httpServer?.address() as AddressInfo).port;
    expect(await statusOf(port, "desk.example")).toBe(200);
    expect(await statusOf(port, "other.example")).toBe(403);
  });

  it("lets the preview of a multi-user gateway serve each host, so a new name needs no restart", async () => {
    await multiUserHome();
    const ui = await preview({
      configFile: new URL("../vite.config.ts", import.meta.url).pathname,
      logLevel: "silent",
      preview: { port: 0, host: "127.0.0.1" },
    });
    closers.push(() => new Promise((resolve) => ui.httpServer.close(() => resolve())));
    const port = (ui.httpServer.address() as AddressInfo).port;
    expect(await statusOf(port, "new.example")).toBe(200);
  });

  it.each([
    ["a multi-user gateway", { extensions: { multiUser: { enabled: true } } }],
    ["a LAN gateway", { gateway: { bind: "lan" } }],
    ["Tailscale serve", { ui: { tailscale: { mode: "serve" } } }],
  ])("keeps the present host list for %s", async (_name, config) => {
    await fs.mkdir(path.join(home, "mage"), { recursive: true });
    await fs.writeFile(path.join(home, "mage", "mage.json"), JSON.stringify(config));
    const ui = await createServer({
      configFile: new URL("../vite.config.ts", import.meta.url).pathname,
      logLevel: "silent",
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { port: 0, host: "127.0.0.1" },
    });
    closers.push(() => ui.close());
    await ui.listen();
    const status = await new Promise<number>((resolve) => {
      http.get({ port: (ui.httpServer?.address() as AddressInfo).port, host: "127.0.0.1", path: "/", headers: { host: "desk.example" } }, (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
    });
    expect(status).toBe(403);
  });
});
