import { once } from "node:events";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { writeTestV3Config } from "../test-utils/v3-config.js";

// The main seam of ALG-1239: the admin routes over HTTP, on a multi-user gateway with a real account for each role.
type Account = { cookie: string; id: string };
const route = "/api/admin/gateway-update";
let home: string;
let origin: string;
let server: ReturnType<typeof import("./index.js").startServer>;
let stopAuth: (() => Promise<void>) | undefined;
let activeWork: typeof import("../agents/active-turns.js");
let superadmin: Account;
let admin: Account;
let member: Account;

const get = (url: string, account: Account) => fetch(origin + url, { headers: { Cookie: account.cookie } });
const post = (url: string, account: Account, method = "POST", body?: unknown) => fetch(origin + url, {
  method, headers: { Cookie: account.cookie, ...(body ? { "Content-Type": "application/json" } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});
const session = (response: Response) => response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");

async function sign(kind: "sign-up" | "sign-in", name: string): Promise<Account> {
  const response = await fetch(`${origin}/api/auth/${kind}/email`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email: `${name}@example.test`, password: "gateway-update-fixture-password" }),
  });
  expect(response.status).toBe(200);
  const { user } = await response.json() as { user: { id: string } };
  return { id: user.id, cookie: session(response) };
}

async function selfUpdate(value: boolean) {
  const file = path.join(home, "mage.json");
  await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, "utf8")), selfUpdate: value }));
  const { reloadConfig, setLoadedConfig } = await import("../config/index.js");
  setLoadedConfig(reloadConfig());
}

beforeAll(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "mage-gateway-update-"));
  const source = path.join(home, "release.json");
  await fs.writeFile(source, JSON.stringify({
    tag_name: "v99.0.0", html_url: "https://example.test/notes/v99.0.0", repository: path.join(home, "none"),
  }));
  vi.stubEnv("MAGE_HOME", home);
  vi.stubEnv("MAGE_DESKTOP", undefined);
  vi.stubEnv("MAGE_UPDATE_SOURCE", source);
  await writeTestV3Config(home, {
    agents: [{ id: "sales", name: "Sales" }],
    extensions: { multiUser: { enabled: true, autoApprove: true, emailAndPassword: { enabled: true }, sessionSecret: "gateway-update-fixture-session-secret" } },
    extraConfig: { agents: "agents/*" },
  });
  vi.resetModules();
  const { loadConfig } = await import("../config/index.js");
  const { createExtensionContext } = await import("../extensions/context.js");
  const { getExtensionRuntime } = await import("../extensions/registry.js");
  const { multiUserExtension } = await import("@mage/extension-multi-user");
  const runtime = getExtensionRuntime();
  runtime.load([multiUserExtension]);
  await multiUserExtension.start(createExtensionContext(loadConfig()));
  stopAuth = () => multiUserExtension.stop();
  const { api } = await import("./api.core.js");
  multiUserExtension.registerRoutes(api);
  activeWork = await import("../agents/active-turns.js");
  const { startServer } = await import("./index.js");
  server = startServer(0, "127.0.0.1", runtime);
  if (!server.listening) await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  superadmin = await sign("sign-up", "iman");
  admin = await sign("sign-up", "javon");
  member = await sign("sign-up", "mira");
  expect((await post(`/api/admin/users/${admin.id}`, superadmin, "PATCH", { role: "admin" })).status).toBe(200);
  admin = await sign("sign-in", "javon");
}, 30_000);

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await stopAuth?.();
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true, maxRetries: 3 });
});

it("refuses admins and members, and hides the capability from them", async () => {
  for (const account of [admin, member]) {
    expect((await get(route, account)).status).toBe(403);
    expect((await post(`${route}/start`, account)).status).toBe(403);
    expect((await post(`${route}/cancel`, account)).status).toBe(403);
    expect(await (await get("/api/capabilities", account)).json()).not.toHaveProperty("gatewayUpdate");
  }
  expect((await (await get("/api/capabilities", superadmin)).json()).gatewayUpdate).toBe(true);
});

it("is managed by its host until the owner sets selfUpdate", async () => {
  const status = await get(route, superadmin);
  expect(status.status).toBe(200);
  expect(await status.json()).toEqual({
    current: expect.stringMatching(/^\d+\.\d+\.\d+/), selfUpdate: false, available: false, phase: "idle", workingAgents: [], busy: false,
  });
  const refused = await post(`${route}/start`, superadmin);
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({ error: "managed_by_host", message: expect.any(String) });
});

it("reports the release and the running work, and refuses to start a development run", async () => {
  await selfUpdate(true);
  const install = activeWork.beginActiveWork({ kind: "extensionInstall", startedAt: new Date().toISOString() });
  expect(await (await get(route, superadmin)).json()).toMatchObject({
    selfUpdate: true, available: true, latest: { version: "99.0.0", notesUrl: "https://example.test/notes/v99.0.0" },
    busy: true, workingAgents: [],
  });
  const script = activeWork.beginActiveWork({ kind: "script", agentId: "sales", startedAt: new Date().toISOString() });
  expect((await (await get(route, superadmin)).json()).workingAgents).toEqual([{ id: "sales", name: "Sales" }]);
  install();
  script();
  for (const kind of ["turn", "durable", "subagent", "worker"] as const) {
    const end = activeWork.beginActiveWork({ kind, agentId: "sales", startedAt: new Date().toISOString() });
    expect(await (await get(route, superadmin)).json()).toMatchObject({ busy: true, workingAgents: [{ id: "sales", name: "Sales" }] });
    end();
  }

  const refused = await post(`${route}/start`, superadmin);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: "not_a_checkout", message: expect.any(String) });
  expect(await (await get(route, superadmin)).json()).toMatchObject({ phase: "idle" });
  expect((await post(`${route}/cancel`, superadmin)).status).toBe(200);
});
