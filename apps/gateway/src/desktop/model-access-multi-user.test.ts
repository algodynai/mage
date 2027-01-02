import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AuthInteraction } from "@earendil-works/pi-ai";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubDesktopTestEnv } from "../test-utils/desktop-test-env.js";

// ALG-1324 Testing Decisions: the model access routes of a multi-user gateway, with a fake Pi login.
const CLAUDE_LINK = "https://claude.ai/oauth/authorize?state=fake-state";
let root: string;
let home: string;
beforeEach(async () => {
  vi.resetModules();
  root = await fs.mkdtemp(path.join(os.tmpdir(), "model-access-multi-"));
  home = path.join(root, "mage");
  await fs.mkdir(home);
  stubDesktopTestEnv(root, home);
  // A multi-user gateway does not need the desktop mode.
  vi.stubEnv("MAGE_DESKTOP", undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

type Login = (interaction: AuthInteraction, provider: string) => Promise<void>;

/** The routes as the access guard passes them on: `x-user` names the signed-in superadmin. */
async function gateway(pi: Login, resolveToken?: () => Promise<never>) {
  const { createModelAuth } = await import("./model-auth.js");
  const { createModelAccess } = await import("./model-access.js");
  const auth = await createModelAuth({ home });
  vi.spyOn(auth.runtime, "login").mockImplementation(async (provider, type, io) => {
    await pi(io, provider);
    return { type: type as "oauth", access: "fake-access", refresh: "fake-refresh", expires: 0 };
  });
  const open = vi.fn(async () => {});
  const { routes } = createModelAccess(home, { createAuth: async () => auth, open, refreshQuota: async () => {}, ...(resolveToken && { resolveToken }) });
  const app = new Hono<{ Variables: { superadmin: { actorUserId: string; actorEmail: string } } }>();
  app.use("*", async (c, next) => {
    const id = c.req.header("x-user") ?? "ann";
    c.set("superadmin", { actorUserId: id, actorEmail: `${id}@example.test` });
    await next();
  });
  app.route("/", routes);
  const call = async (method: string, url: string, body?: unknown, user = "ann") => {
    const response = await app.request(url, { method, headers: { "x-user": user }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  };
  return { call, open, auth };
}

const claude = (seen: { method?: string; code?: string }): Login => async (io) => {
  seen.method = await io.prompt({ type: "select", message: "test", options: [{ id: "browser", label: "Browser" }, { id: "copy_code", label: "Copy code" }] });
  io.notify({ type: "auth_url", url: CLAUDE_LINK });
  seen.code = await io.prompt({ type: "manual_code", message: "test", signal: io.signal });
};

it("signs in to Claude with a link and a code, and opens no browser", async () => {
  const seen: { method?: string; code?: string } = {};
  const { call, open } = await gateway(claude(seen));
  const started = await call("POST", "/oauth/anthropic", { warningAccepted: true });
  expect(started.status).toBe(202);
  const attempt = `/oauth/attempts/${started.body.handle}`;
  await vi.waitFor(async () => expect((await call("GET", attempt)).body).toMatchObject({ state: "waiting-code", authUrl: CLAUDE_LINK }));
  expect(seen.method).toBe("copy_code");
  const answered = await call("POST", `${attempt}/answer`, { code: "fake-code" });
  expect(answered.body).not.toHaveProperty("authUrl");
  await vi.waitFor(async () => expect((await call("GET", attempt)).body.state).toBe("done"));
  expect(seen.code).toBe("fake-code");
  expect(open).not.toHaveBeenCalled();
});

const CHATGPT_LINK = "https://auth.openai.com/codex/device";

/** Pi shows a code and then polls OpenAI. `approve` is the user who types it there. */
const chatgpt = (seen: { method?: string }, approved: Promise<void>, link = CHATGPT_LINK): Login => async (io) => {
  seen.method = await io.prompt({ type: "select", message: "test", options: [{ id: "browser", label: "Browser" }, { id: "device_code", label: "Device code" }] });
  io.notify({ type: "device_code", userCode: "ABCD-12345", verificationUri: link });
  await approved;
};

it("signs in to ChatGPT with a short code, without another action", async () => {
  const seen: { method?: string } = {};
  let approve!: () => void;
  const { call, open } = await gateway(chatgpt(seen, new Promise<void>((resolve) => { approve = resolve; })));
  const attempt = `/oauth/attempts/${(await call("POST", "/oauth/openai-codex", {})).body.handle}`;
  await vi.waitFor(async () => expect((await call("GET", attempt)).body).toMatchObject({ authUrl: CHATGPT_LINK, userCode: "ABCD-12345" }));
  expect(seen.method).toBe("device_code");
  approve();
  await vi.waitFor(async () => expect((await call("GET", attempt)).body.state).toBe("done"));
  const ended = (await call("GET", attempt)).body;
  expect(ended).not.toHaveProperty("authUrl");
  expect(ended).not.toHaveProperty("userCode");
  expect(open).not.toHaveBeenCalled();
});

it.each([
  ["another host", "https://example.test/codex/device"],
  ["a look-alike host", "https://auth.openai.com.example.test/codex/device"],
  ["http", "http://auth.openai.com/codex/device"],
  ["a user name", "https://ann@auth.openai.com/codex/device"],
])("ends the sign-in on a link with %s, and never passes the link on", async (_name, link) => {
  const { call } = await gateway(chatgpt({}, new Promise<void>(() => {}), link));
  const attempt = `/oauth/attempts/${(await call("POST", "/oauth/openai-codex", {})).body.handle}`;
  await vi.waitFor(async () => expect((await call("GET", attempt)).body).toMatchObject({ state: "failed", message: "Sign-in failed. Try again." }));
  const ended = JSON.stringify((await call("GET", attempt)).body);
  expect(ended).not.toContain("codex/device");
  expect(ended).not.toContain("ABCD-12345");
});

it("says that ChatGPT gave no code when Pi shows none", async () => {
  const { call } = await gateway(async (io) => {
    await io.prompt({ type: "select", message: "test", options: [{ id: "device_code", label: "Device code" }] });
    throw new Error("fake-provider-body-with-token");
  });
  const attempt = `/oauth/attempts/${(await call("POST", "/oauth/openai-codex", {})).body.handle}`;
  await vi.waitFor(async () => expect((await call("GET", attempt)).body).toMatchObject({
    state: "failed", message: "ChatGPT gave no sign-in code. Try again, or use an API key.",
  }));
});

const BUSY = { error: "provider_busy", message: "Another superadmin is signing in to this provider. Try again in a few minutes." };

it("keeps a sign-in with the superadmin who started it", async () => {
  const seen: { code?: string } = {};
  const { call } = await gateway(claude(seen));
  const { handle } = (await call("POST", "/oauth/anthropic", { warningAccepted: true })).body;
  const attempt = `/oauth/attempts/${handle}`;
  await vi.waitFor(async () => expect((await call("GET", attempt)).body.state).toBe("waiting-code"));

  // A second tab, or a reload, of the same superadmin.
  expect((await call("GET", "/")).body.attempts).toEqual([{ handle, provider: "anthropic", state: "waiting-code", authUrl: CLAUDE_LINK }]);
  expect((await call("POST", "/oauth/anthropic")).body).toMatchObject({ handle, authUrl: CLAUDE_LINK, resumed: true });

  expect((await call("GET", "/", undefined, "bo")).body.attempts).toEqual([]);
  for (const [method, url, body] of [["GET", attempt], ["POST", `${attempt}/answer`, { code: "fake-code" }], ["POST", `${attempt}/cancel`]] as const) {
    expect(await call(method, url, body, "bo"), url).toEqual({ status: 404, body: { error: "attempt_not_found" } });
  }
  for (const [method, url, body] of [
    ["POST", "/oauth/anthropic", {}],
    ["POST", "/api-key", { provider: "anthropic", key: "fake-new-key", replace: true }],
    ["DELETE", "/anthropic"],
  ] as const) {
    expect(await call(method, url, body, "bo"), url).toEqual({ status: 409, body: BUSY });
  }
  expect((await call("GET", attempt)).body.state).toBe("waiting-code");
  expect(seen.code).toBeUndefined();
});

it("gives no code of a sign-in that ended while the logins were read", async () => {
  await fs.writeFile(path.join(home, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "fake", refresh: "fake", expires: 0 } }));
  let finishCheck!: () => void;
  let checking = false;
  const { call } = await gateway(chatgpt({}, new Promise<void>(() => {})), () => new Promise<never>((_resolve, reject) => {
    checking = true;
    finishCheck = () => reject(new Error("offline"));
  }));
  const attempt = `/oauth/attempts/${(await call("POST", "/oauth/openai-codex", {})).body.handle}`;
  await vi.waitFor(async () => expect((await call("GET", attempt)).body.userCode).toBe("ABCD-12345"));
  const read = call("GET", "/");
  await vi.waitFor(() => expect(checking).toBe(true));
  await call("POST", `${attempt}/cancel`);
  finishCheck();
  const listed = JSON.stringify((await read).body.attempts);
  expect(listed).not.toContain("ABCD-12345");
  expect(listed).not.toContain(CHATGPT_LINK);
});

const changes = async () => {
  const { listSettingsChanges } = await import("../audit/store.js");
  return listSettingsChanges().entries.map(({ action, actorUserId, actorEmail, targetType, targetId, changes }) =>
    ({ action, actorUserId, actorEmail, targetType, targetId, changes }));
};
const signedIn = {
  action: "model_access.sign_in", actorUserId: "ann", actorEmail: "ann@example.test",
  targetType: "provider", targetId: "anthropic", changes: [{ field: "oauth", secret: "set" }],
};

it("records who signed in, also when the user cancels while Pi saves the login", async () => {
  let save!: () => void;
  const saving = new Promise<void>((resolve) => { save = resolve; });
  const asked: string[] = [];
  const { call } = await gateway(async (io, provider) => {
    asked.push(provider);
    await saving;
  });
  const { handle } = (await call("POST", "/oauth/anthropic", { warningAccepted: true })).body;
  await vi.waitFor(() => expect(asked).toEqual(["anthropic"]));
  expect(await changes()).toEqual([]);
  expect((await call("POST", `/oauth/attempts/${handle}/cancel`)).body.state).toBe("cancelled");
  save();
  await vi.waitFor(async () => expect(await changes()).toEqual([signedIn]));
});

it("records no sign-in that Pi did not save", async () => {
  const { call } = await gateway(async () => { throw new Error("fake-error"); });
  const { handle } = (await call("POST", "/oauth/anthropic", { warningAccepted: true })).body;
  await vi.waitFor(async () => expect((await call("GET", `/oauth/attempts/${handle}`)).body.state).toBe("failed"));
  expect(await changes()).toEqual([]);
});
