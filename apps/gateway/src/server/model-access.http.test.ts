import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

// ALG-1324 Testing Decisions: real HTTP on a multi-user gateway, with a real account for each role.
// The key check is the only fake: no test calls a provider.
const WEB = "http://localhost:3000";
const AUTH = { origin: WEB, "content-type": "application/json" };

let gateway: Awaited<ReturnType<typeof startDurableTestGateway>>;
let superadmin: Record<string, string>;
let admin: Record<string, string>;
let member: Record<string, string>;

async function call(method: string, target: string, headers: Record<string, string> = {}, body?: unknown) {
  const response = await fetch(gateway.url(target), {
    method, headers: { ...(body !== undefined && { "content-type": "application/json" }), ...headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* A text body stays text. */ }
  return { status: response.status, headers: response.headers, body: parsed };
}

const cookies = (headers: Headers) => headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
async function login(user: string) {
  const reply = await call("POST", "/api/auth/sign-in/email", AUTH, { email: `${user}@example.test`, password: "fixture-password-123" });
  expect(reply.status).toBe(200);
  return { cookie: cookies(reply.headers) };
}
const capability = async (headers: Record<string, string>) => (await call("GET", "/api/capabilities", headers)).body;

const base = "/api/model-access";
const openRoutes: [string, string, unknown?][] = [
  ["GET", base],
  ["POST", `${base}/oauth/anthropic`, {}],
  ["GET", `${base}/oauth/attempts/none`],
  ["POST", `${base}/oauth/attempts/none/answer`, { code: "fake-code" }],
  ["POST", `${base}/oauth/attempts/none/cancel`, {}],
  ["POST", `${base}/api-key`, { provider: "openai", key: "fake-new-key" }],
  ["DELETE", `${base}/openai`],
];
const closedRoutes: [string, string, unknown?][] = [
  ["GET", `${base}/models`],
  ["POST", `${base}/models/check`, { provider: "openai", model: "gpt-4o-mini" }],
  ["POST", `${base}/cli-runtimes/codex`, { enabled: false }],
  ["GET", `${base}/cli-runtimes/codex`],
];
const expectPrivate = (reply: { headers: Headers }, what: string) => {
  expect(reply.headers.get("cache-control"), what).toBe("no-store");
  expect([...reply.headers.keys()].filter((name) => name.startsWith("access-control-")), what).toEqual([]);
};

beforeAll(async () => {
  vi.doMock("../desktop/model-auth.js", async (load) => ({
    ...await load<typeof import("../desktop/model-auth.js")>(),
    checkLiteralModelKey: async () => "valid",
  }));
  gateway = await startDurableTestGateway({ multiUser: true, enableDurableMode: false, extraConfig: { server: { baseUrl: "https://mage.example.ts.net" } } });
  superadmin = await login("alice");
  expect((await call("PATCH", `/api/admin/users/${gateway.accountId("bob")}`, superadmin, { role: "admin" })).status).toBe(200);
  admin = await login("bob");
  member = await login("carol");
}, 60_000);

afterAll(async () => {
  await gateway?.close();
  vi.doUnmock("../desktop/model-auth.js");
});

describe("model access on a multi-user gateway", () => {
  it("gives a superadmin the logins, without the CLI runtimes, and says so in the capabilities", async () => {
    const read = await call("GET", base, superadmin);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ owned: [], attempts: [], cliRuntimes: [] });
    expectPrivate(read, "read");
    expect(await capability(superadmin)).toMatchObject({ modelAccess: true, desktopSetup: false });
  });

  it("sends no CORS header for another spelling of the path", async () => {
    for (const method of ["GET", "OPTIONS"]) {
      const reply = await call(method, "/api/model%2Daccess", { ...superadmin, origin: WEB });
      expectPrivate(reply, method);
    }
  });

  it("refuses an admin and a member on each route", async () => {
    for (const account of [admin, member]) {
      for (const [method, target, body] of openRoutes) {
        const reply = await call(method, target, account, body);
        expect(reply.status, `${method} ${target}`).toBe(403);
        expectPrivate(reply, target);
      }
      expect(await capability(account)).not.toHaveProperty("modelAccess");
    }
  });

  it("asks a request without a session to sign in", async () => {
    for (const [method, target, body] of openRoutes) {
      const reply = await call(method, target, {}, body);
      expect(reply.status, `${method} ${target}`).toBe(401);
      expectPrivate(reply, target);
    }
  });

  it("opens no other route, also not to a superadmin", async () => {
    for (const [method, target, body] of closedRoutes) {
      expect((await call(method, target, superadmin, body)).status, `${method} ${target}`).toBe(403);
    }
  });

  it("refuses a link device, an API key and an impersonation of a superadmin", async () => {
    const made = await call("POST", "/api/remote-access/link", superadmin);
    const address = { host: "mage.example.ts.net", origin: "https://mage.example.ts.net", "x-forwarded-for": "100.64.0.9", "x-forwarded-proto": "https" };
    const used = await fetchAs("/api/remote-access/sign-in", address, { secret: new URL(made.body.url).hash.slice(1) });
    expect(used.status).toBe(204);
    const device = { ...address, cookie: used.cookie };
    const key = await call("POST", "/api/auth/api-key/create", { ...superadmin, origin: WEB }, { name: "script" });
    const viewing = await login("alice");
    expect((await call("POST", "/api/admin/impersonate/start", viewing, { targetUserId: gateway.accountId("dave") })).status).toBe(204);
    for (const [kind, headers] of [["device", device], ["API key", { authorization: `Bearer ${key.body.key}` }], ["impersonation", viewing]] as const) {
      for (const [method, target, body] of openRoutes) {
        const reply = await call(method, target, headers, body);
        expect(reply.status, `${kind}: ${method} ${target}`).toBe(403);
      }
      expect(await capability(headers), kind).not.toHaveProperty("modelAccess");
    }
  }, 30_000);

  it("refuses a write from an untrusted origin and a body that is not JSON", async () => {
    for (const [method, target, body] of openRoutes.filter(([method]) => method !== "GET")) {
      const reply = await call(method, target, { ...superadmin, origin: "https://evil.example" }, body);
      expect([reply.status, reply.body], `${method} ${target}`).toEqual([403, { error: "untrusted_origin" }]);
      expectPrivate(reply, target);
    }
    const form = await fetch(gateway.url(`${base}/api-key`), { method: "POST", headers: { ...superadmin, "content-type": "text/plain" }, body: "key=fake-new-key" });
    expect(form.status).toBe(415);
  });

  it("saves and removes a key, and records each change once with the superadmin", async () => {
    const key = "fake-new-api-key-1234567890";
    const save = (body: Record<string, unknown>) => call("POST", `${base}/api-key`, { ...superadmin, origin: WEB }, { provider: "openai", key, ...body });
    // A check without a save, and a delete with nothing saved, change nothing.
    expect((await save({ checkOnly: true })).status).toBe(200);
    expect((await call("DELETE", `${base}/openai`, superadmin)).status).toBe(204);
    const saved = await save({});
    expect(saved.body).toMatchObject({ saved: true });
    expectPrivate(saved, "save");
    expect((await save({ replace: true })).status).toBe(200);
    const read = await call("GET", base, superadmin);
    expect(read.body.owned).toMatchObject([{ providerId: "openai", type: "api_key", keyHint: "fake…7890" }]);
    expect(JSON.stringify(read.body)).not.toContain(key);
    expect((await call("DELETE", `${base}/openai`, superadmin)).status).toBe(204);

    const audit = await call("GET", "/api/audit/settings", superadmin);
    const entries = audit.body.entries.filter((entry: { targetType: string }) => entry.targetType === "provider").reverse();
    expect(entries.map(({ action, actorUserId, actorEmail, targetId, changes }: Record<string, unknown>) => ({ action, actorUserId, actorEmail, targetId, changes }))).toEqual(
      ["key_save", "key_save", "key_remove"].map((action) => ({
        action: `model_access.${action}`, actorUserId: gateway.accountId("alice"), actorEmail: "alice@example.test", targetId: "openai",
        changes: [{ field: "api_key", secret: action === "key_remove" ? "removed" : "set" }],
      })),
    );
    expect(JSON.stringify(audit.body)).not.toContain(key);
    expect(await fs.readFile(path.join(gateway.home, "auth.json"), "utf8")).not.toContain(key);
  }, 30_000);

  it("records the removal of a sign-in as a sign-out", async () => {
    await fs.writeFile(path.join(gateway.home, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "fake", refresh: "fake", expires: 0 } }), { mode: 0o600 });
    expect((await call("DELETE", `${base}/anthropic`, superadmin)).status).toBe(204);
    const audit = await call("GET", "/api/audit/settings?action=model_access.sign_out", superadmin);
    expect(audit.body.entries).toMatchObject([{ targetId: "anthropic", actorUserId: gateway.accountId("alice"), actorEmail: "alice@example.test", changes: [{ field: "oauth", secret: "removed" }] }]);
  });

  it("gives the link key of a superadmin the same routes, and refuses that of a member", async () => {
    const owner = await linkKey(superadmin);
    const read = await call("GET", base, owner.headers);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ owned: [], attempts: [], cliRuntimes: [] });
    expectPrivate(read, "read");
    expect(await capability(owner.headers)).toMatchObject({ modelAccess: true });
    for (const [method, target, body] of closedRoutes) {
      expect((await call(method, target, owner.headers, body)).status, `${method} ${target}`).toBe(403);
    }
    for (const account of [admin, member]) {
      const other = await linkKey(account);
      for (const [method, target, body] of openRoutes) {
        expect((await call(method, target, other.headers, body)).status, `${method} ${target}`).toBe(403);
      }
      expect(await capability(other.headers)).not.toHaveProperty("modelAccess");
    }
  }, 30_000);

  it("refuses a link key that was revoked, and one whose owner is no longer a superadmin", async () => {
    const owner = await linkKey(await login("alice"));
    const role = (next: string) => call("PATCH", `/api/admin/users/${gateway.accountId("dave")}`, superadmin, { role: next });
    expect((await role("superadmin")).status).toBe(200);
    const promoted = await linkKey(await login("dave"));
    expect((await call("GET", base, promoted.headers)).status).toBe(200);
    expect((await role("user")).status).toBe(200);
    expect((await call("GET", base, promoted.headers)).status).toBe(403);
    expect(await capability(promoted.headers)).not.toHaveProperty("modelAccess");

    expect((await call("POST", "/api/auth/gateway-link/revoke", owner.headers, {})).status).toBe(200);
    for (const [method, target, body] of openRoutes) {
      expect((await call(method, target, owner.headers, body)).status, `${method} ${target}`).toBe(401);
    }
  }, 30_000);

  it("records a change through a link with its owner, the same as in their browser", async () => {
    const owner = await linkKey(superadmin);
    const key = "fake-linked-api-key-1234567890";
    expect((await call("POST", `${base}/api-key`, owner.headers, { provider: "openai", key })).status).toBe(200);
    expect((await call("DELETE", `${base}/openai`, owner.headers)).status).toBe(204);
    const audit = await call("GET", "/api/audit/settings", superadmin);
    const entries = audit.body.entries.filter((entry: { targetType: string }) => entry.targetType === "provider").slice(0, 2);
    expect(entries).toMatchObject(["key_remove", "key_save"].map((action) => ({
      action: `model_access.${action}`, actorUserId: gateway.accountId("alice"), actorEmail: "alice@example.test",
    })));
  }, 30_000);
});

/** The key that a linked gateway of this account holds, made as `mage connect` does. */
let links = 0;
async function linkKey(account: Record<string, string>) {
  const verifier = randomBytes(32).toString("base64url");
  const callbackUri = "http://127.0.0.1:4555/api/relay/link/callback";
  // A loopback peer may name the sender, so the start limit does not block the tests.
  const started = await call("POST", "/api/auth/gateway-link/requests", { "x-forwarded-for": `10.0.0.${++links}` }, {
    challenge: createHash("sha256").update(verifier).digest("base64url"), state: randomBytes(32).toString("base64url"), callbackUri, deviceLabel: "Laptop",
  });
  expect(started.status).toBe(201);
  const consent = await call("GET", `/api/auth/gateway-link/requests/${started.body.requestId}`, account);
  const approved = await call("POST", "/api/auth/gateway-link/approve", { ...account, origin: WEB }, { requestId: started.body.requestId, nonce: consent.body.nonce });
  expect(approved.status).toBe(200);
  const code = new URLSearchParams(new URL(approved.body.redirectUrl).hash.slice(1)).get("code");
  const exchanged = await call("POST", "/api/auth/gateway-link/token", {}, { code, verifier, callbackUri });
  expect(exchanged.status).toBe(200);
  return { headers: { authorization: `Bearer ${exchanged.body.key}` } };
}

async function fetchAs(target: string, headers: Record<string, string>, body: unknown) {
  const { request } = await import("node:http");
  const url = new URL(gateway.url(target));
  return new Promise<{ status: number; cookie: string }>((resolve, reject) => {
    const payload = JSON.stringify(body);
    const sent = request({ host: url.hostname, port: url.port, path: url.pathname, method: "POST", headers: { ...headers, "content-type": "application/json", "content-length": Buffer.byteLength(payload) } }, (response) => {
      response.resume();
      response.on("end", () => resolve({ status: response.statusCode ?? 0, cookie: (response.headers["set-cookie"] ?? []).map((value) => value.split(";")[0]).join("; ") }));
    });
    sent.on("error", reject);
    sent.end(payload);
  });
}
