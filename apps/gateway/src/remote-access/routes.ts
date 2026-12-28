import { parseHostName } from "@mage/shared";
import { Hono, type Context, type Next } from "hono";
import { writeConfig } from "../server/config-writer.js";
import { clearedDeviceCookie, deviceCookie, requestAccess, type RemoteAccess, type RemoteAccessBindings } from "./gate.js";
import type { UserSignIn } from "./user-routes.js";

type Env = { Variables: { remoteAccess: RemoteAccess } };

function status(c: Context<Env>): Response {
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

/** Saves or removes the host name. Reading the new name ends the sessions of the old one. */
export async function saveHostName(remoteAccess: RemoteAccess, hostName: string | undefined): Promise<void> {
  await writeConfig((config) => {
    if (hostName === undefined) delete config.remoteAccess;
    // The desktop app starts on this UI port, so the HTTPS proxy of the user keeps its target.
    else config.remoteAccess = { ...config.remoteAccess, hostName, uiPort: remoteAccess.uiPort() };
  });
  // This read ends the sessions of the old name, and that closes their sockets now.
  remoteAccess.hostName();
}

export async function readField(c: Context, name: string): Promise<string | undefined> {
  const body: unknown = await c.req.json().catch(() => undefined);
  const value = body && typeof body === "object" ? (body as Record<string, unknown>)[name] : undefined;
  return typeof value === "string" ? value : undefined;
}

/**
 * `/api/remote-access` before each sign-in check. A route answers 404 where Remote access is not available.
 * In multi-user mode it holds the public routes. Each other route goes on to `createUserRemoteAccessRoutes`.
 */
export function createRemoteAccessRoutes(users: UserSignIn): Hono<Env> {
  const routes = new Hono<Env>();
  routes.use("*", async (c, next) => {
    const remoteAccess = (c.env as RemoteAccessBindings | undefined)?.remoteAccess;
    if (!remoteAccess || !(remoteAccess.isMultiUser() || requestAccess(c))) return c.notFound();
    c.set("remoteAccess", remoteAccess);
    c.header("cache-control", "no-store");
    await next();
  });

  routes.post("/sign-in", async (c) => {
    const secret = await readField(c, "secret");
    const remoteAccess = c.get("remoteAccess");
    if (remoteAccess.isMultiUser()) return users(c, remoteAccess, secret ?? "");
    const access = requestAccess(c)!;
    const previous = access.class === "public" || access.class === "device" ? access.token : undefined;
    // The host name is read first, so a change of the name ends the link before its use.
    remoteAccess.hostName();
    const result = remoteAccess.store.signIn(secret ?? "", previous);
    if ("error" in result) return c.json(result, 410);
    c.header("set-cookie", deviceCookie(result.token));
    return c.body(null, 204);
  });

  // Public on the host name: the address check of this gateway asks itself.
  routes.get("/ping", (c) => {
    const remoteAccess = c.get("remoteAccess");
    const onHostName = remoteAccess.isMultiUser() ? remoteAccess.isOnHostName(c.req.raw.headers) : requestAccess(c)!.class === "public";
    if (!onHostName) return c.notFound();
    const challenge = c.req.query("challenge");
    if (!challenge || challenge.length > 128) return c.json({ error: "invalid_challenge" }, 400);
    return c.json({ answer: remoteAccess.addressCheck.answer(challenge) });
  });

  /** A route of a single-user gateway. In multi-user mode the request goes on to the sign-in check of the gateway. */
  const single = (handler: (c: Context<Env>) => Response | Promise<Response>) => (c: Context<Env>, next: Next) =>
    c.get("remoteAccess").isMultiUser() ? next() : handler(c);
  /** A route of this computer: each one changes who gets in. */
  const computer = (handler: (c: Context<Env>) => Response | Promise<Response>) => single((c) =>
    requestAccess(c)!.class === "computer" ? handler(c) : c.json({ error: "computer_only" }, 403));

  routes.post("/sign-out", single((c) => {
    const access = requestAccess(c)!;
    if (access.class !== "device") return c.json({ error: "device_sign_in_required" }, 401);
    c.get("remoteAccess").store.signOut(access.sessionId);
    c.header("set-cookie", clearedDeviceCookie);
    return c.body(null, 204);
  }));
  routes.get("/", computer(status));
  routes.put("/host", computer(async (c) => {
    const hostName = parseHostName((await readField(c, "hostName")) ?? "");
    if (!hostName) return c.json({ error: "invalid_host_name" }, 400);
    await saveHostName(c.get("remoteAccess"), hostName);
    return status(c);
  }));
  routes.delete("/host", computer(async (c) => {
    await saveHostName(c.get("remoteAccess"), undefined);
    return status(c);
  }));
  routes.post("/link", computer((c) => {
    const hostName = c.get("remoteAccess").hostName();
    if (!hostName) return c.json({ error: "no_host_name" }, 409);
    const { secret, expiresAt } = c.get("remoteAccess").store.createLink();
    return c.json({ url: `https://${hostName}/sign-in#${secret}`, expiresAt });
  }));
  routes.post("/sign-out-all", computer((c) => {
    c.get("remoteAccess").store.signOutAll();
    return c.json({ devices: 0 });
  }));
  return routes;
}
