import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { DEVICE_PROTOCOL_VERSION } from "@mage/shared";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

it("closes old sockets and serves signed-in ones after a live switch to multi-user", async () => {
  const gateway = await startDurableTestGateway({ enableDurableMode: false, recheckMs: 30 });
  const sockets: WebSocket[] = [];
  const registry = await import("../extensions/registry.js");
  try {
    const { loadConfig } = await import("../config/index.js");
    const { createExtensionContext, bindExtensionContext } = await import("../extensions/context.js");
    const { reloadAfterExtensionWrite } = await import("../extensions/reload.js");
    const { buildInnerApi } = await import("./api.core.js");
    const context = createExtensionContext(loadConfig());
    registry.setExtensionActivator(async (extension) => { await extension.start(bindExtensionContext(context, extension)); }, buildInnerApi, buildInnerApi([]));
    const { url } = await gateway.request("local", "/api/capabilities");
    const connect = (pathname: string, cookie = "") => {
      const ws = new WebSocket(`ws://${new URL(url).host}${pathname}`, { headers: { cookie } });
      sockets.push(ws);
      return new Promise<WebSocket>((resolve, reject) => ws.once("open", () => resolve(ws)).once("error", reject));
    };
    const closeCode = (ws: WebSocket) => new Promise<number>((resolve) => ws.once("close", resolve));
    const chat = await connect("/ws");
    const device = await connect("/ws/device");
    device.send(JSON.stringify({ type: "hello", protocolVersion: DEVICE_PROTOCOL_VERSION, deviceName: "laptop" }));
    const codes = Promise.all([closeCode(chat), closeCode(device)]);

    const configPath = path.join(gateway.home, "mage.json");
    const config = JSON.parse(await fs.readFile(configPath, "utf8")) as object;
    await fs.writeFile(configPath, JSON.stringify({ ...config, extensions: { multiUser: {
      enabled: true, emailAndPassword: { enabled: true }, sessionSecret: "invented-session-secret-for-this-test",
    } } }));
    await reloadAfterExtensionWrite();

    expect(await codes).toEqual([1008, 1008]);
    await expect(connect("/ws")).rejects.toThrow("401");
    await expect(connect("/ws/device")).rejects.toThrow("401");

    const signUp = await gateway.request("local", "/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
      body: JSON.stringify({ name: "Robin", email: "robin@example.test", password: "fixture-password-123" }),
    });
    expect(signUp.status).toBe(200);
    const cookie = signUp.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    // `gateway.request` sends the cookie of its own test user, so this request goes out directly.
    const durable = await fetch(new URL("/api/me/durable-mode", url), {
      method: "PUT", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ enabled: true }),
    });
    expect(durable.status).toBe(200);

    const signedIn = await connect("/ws", cookie);
    const events: { type: string; data?: string }[] = [];
    signedIn.on("message", (data) => events.push(JSON.parse(data.toString())));
    signedIn.send(JSON.stringify({ type: "send", agentId: "pilot", message: "How are the seedlings?", clientSendId: "after-switch" }));
    await vi.waitFor(() => expect(events.some((event) => event.type === "done" || event.type === "error")).toBe(true), { timeout: 10_000 });
    expect(events).toContainEqual(expect.objectContaining({ type: "text", data: "The seedlings are ready." }));
    expect(events).toContainEqual(expect.objectContaining({ type: "done" }));
  } finally {
    for (const ws of sockets) ws.terminate();
    await registry.stopCurrentExtensions();
    await gateway.close();
  }
}, 30_000);
