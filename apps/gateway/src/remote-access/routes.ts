import { Hono, type Context } from "hono";
import { writeConfig } from "../server/config-writer.js";
import { clearedDeviceCookie, deviceCookie, requestAccess, type RemoteAccess, type RemoteAccessBindings } from "./gate.js";
import { parseHostName } from "./host-name.js";

type Env = { Variables: { remoteAccess: RemoteAccess } };

function status(c: Context<Env>) {
  const remoteAccess = c.get("remoteAccess");
  const hostName = remoteAccess.hostName();
  return c.json({
    hostName,
    uiPort: remoteAccess.uiPort(),
    devices: remoteAccess.store.devices(),
    link: remoteAccess.store.link(),
    reachable: remoteAccess.addressCheck.read(hostName),
  });
}

async function saveHostName(c: Context<Env>, hostName: string | undefined) {
  await writeConfig((config) => {
    if (hostName === undefined) delete config.remoteAccess;
    // The desktop app starts on this UI port, so the HTTPS proxy of the user keeps its target.
    else config.remoteAccess = { ...config.remoteAccess, hostName, uiPort: c.get("remoteAccess").uiPort() };
  });
  // Reading the new name ends the sessions of the old one, and that closes their sockets now.
  return status(c);
}

async function field(c: Context, name: string): Promise<string | undefined> {
  const body: unknown = await c.req.json().catch(() => undefined);
  const value = body && typeof body === "object" ? (body as Record<string, unknown>)[name] : undefined;
  return typeof value === "string" ? value : undefined;
}

/** `/api/remote-access`. Each route answers 404 where Remote access is not available. */
export function createRemoteAccessRoutes(): Hono<Env> {
  const routes = new Hono<Env>();
  routes.use("*", async (c, next) => {
    const remoteAccess = (c.env as RemoteAccessBindings | undefined)?.remoteAccess;
    if (!remoteAccess || !requestAccess(c)) return c.notFound();
    c.set("remoteAccess", remoteAccess);
    c.header("cache-control", "no-store");
    await next();
  });

  routes.post("/sign-in", async (c) => {
    const access = requestAccess(c)!;
    const secret = await field(c, "secret");
    const previous = access.class === "public" || access.class === "device" ? access.token : undefined;
    // The host name is read first, so a change of the name ends the link before its use.
    c.get("remoteAccess").hostName();
    const result = c.get("remoteAccess").store.signIn(secret ?? "", previous);
    if ("error" in result) return c.json(result, 410);
    c.header("set-cookie", deviceCookie(result.token));
    return c.body(null, 204);
  });

  routes.post("/sign-out", (c) => {
    const access = requestAccess(c)!;
    if (access.class !== "device") return c.json({ error: "device_sign_in_required" }, 401);
    c.get("remoteAccess").store.signOut(access.sessionId);
    c.header("set-cookie", clearedDeviceCookie);
    return c.body(null, 204);
  });

  // Public on the host name: the address check of this gateway asks itself.
  routes.get("/ping", (c) => {
    if (requestAccess(c)!.class !== "public") return c.notFound();
    const challenge = c.req.query("challenge");
    if (!challenge || challenge.length > 128) return c.json({ error: "invalid_challenge" }, 400);
    return c.json({ answer: c.get("remoteAccess").addressCheck.answer(challenge) });
  });

  // Each route below changes who gets in.
  routes.use("*", async (c, next) => {
    if (requestAccess(c)!.class !== "computer") return c.json({ error: "computer_only" }, 403);
    await next();
  });
  routes.get("/", status);
  routes.put("/host", async (c) => {
    const hostName = parseHostName((await field(c, "hostName")) ?? "");
    if (!hostName) return c.json({ error: "invalid_host_name" }, 400);
    return saveHostName(c, hostName);
  });
  routes.delete("/host", (c) => saveHostName(c, undefined));
  routes.post("/link", (c) => {
    const hostName = c.get("remoteAccess").hostName();
    if (!hostName) return c.json({ error: "no_host_name" }, 409);
    const { secret, expiresAt } = c.get("remoteAccess").store.createLink();
    return c.json({ url: `https://${hostName}/sign-in#${secret}`, expiresAt });
  });
  routes.post("/sign-out-all", (c) => {
    c.get("remoteAccess").store.signOutAll();
    return c.json({ devices: 0 });
  });
  return routes;
}
