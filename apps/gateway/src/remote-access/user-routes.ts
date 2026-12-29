import { parseHostName } from "@mage/shared";
import { Hono, type Context } from "hono";
import type { LinkSessions, RequestAuthContext } from "@mage/extension-multi-user";
import type { RemoteAccess, RemoteAccessBindings } from "./gate.js";
import { readField, saveHostName } from "./routes.js";

/** Remote access of a multi-user gateway: each user makes links and signs devices in as themselves. */

export type UserSignIn = (c: Context, remoteAccess: RemoteAccess, secret: string) => Promise<Response>;

type MultiUser = () => Promise<typeof import("@mage/extension-multi-user")>;

/**
 * `POST /sign-in` of a multi-user gateway. The device gets its own session, of the user who made the link.
 */
export function createUserSignIn(multiUser: MultiUser): UserSignIn {
  return async (c, remoteAccess, secret) => {
    // The address is read first, so a change of the host name ends the link before its use.
    const address = remoteAccess.publicAddress();
    const origin = c.req.header("origin");
    if (origin !== undefined && origin !== address?.url.origin) return c.json({ error: "untrusted_origin" }, 403);
    if (!address) return c.json({ error: "link_expired" }, 410);
    const link = remoteAccess.store.linkOwner(secret);
    if ("error" in link) return c.json(link, 410);
    const { getLinkSessions } = await multiUser();
    const sessions = getLinkSessions()!;
    if (!sessions.mayOwn(link.owner)) return c.json({ error: "link_expired" }, 410);
    const current = await sessions.read(c.req.raw.headers);
    // A browser that is already signed in as this user does not become a device.
    if (current && current.userId === link.owner && !current.viaLink) return c.body(null, 204);
    const used = remoteAccess.store.useLink(secret);
    if ("error" in used) return c.json(used, 410);
    const cookies = await sessions.signIn(used.owner, c.req.raw.headers, address.url.protocol === "https:");
    if (current?.viaLink) sessions.end(current.sessionId);
    for (const cookie of cookies) c.header("set-cookie", cookie, { append: true });
    return c.body(null, 204);
  };
}

const isSuperadmin = (auth: RequestAuthContext) => [auth.user.role ?? []].flat().includes("superadmin");

/** What `GET /api/capabilities` says about Remote access to a user of a multi-user gateway. */
export function userRemoteAccess(remoteAccess: RemoteAccess | undefined, auth: RequestAuthContext | null): "computer" | "device" | undefined {
  if (!remoteAccess?.isMultiUser() || !auth || auth.impersonator || auth.session.id.startsWith("apikey:")) return undefined;
  if (auth.session.viaLink) return "device";
  return isSuperadmin(auth) || remoteAccess.publicAddress() ? "computer" : undefined;
}

type Env = {
  Variables: { remoteAccess: RemoteAccess; auth: RequestAuthContext; sessions: LinkSessions };
};

/**
 * The routes of a signed-in user. Mount them after the sign-in check of the multi-user mode. Each route needs the
 * cookie session of a normal sign-in: a link device, an API key and an impersonation get no new way in.
 */
export function createUserRemoteAccessRoutes(deps: {
  multiUser: MultiUser;
  allowsWriteOrigin: (origin: string | undefined) => boolean;
}): Hono<Env> {
  const routes = new Hono<Env>();
  routes.use("*", async (c, next) => {
    const remoteAccess = (c.env as RemoteAccessBindings | undefined)?.remoteAccess;
    if (!remoteAccess?.isMultiUser()) return next();
    const { getRequestAuthContext, getLinkSessions } = await deps.multiUser();
    const auth = getRequestAuthContext(c);
    const sessions = getLinkSessions();
    if (!sessions) return c.notFound();
    if (!auth) return c.json({ error: "unauthorized" }, 401);
    if (auth.impersonator || auth.session.viaLink || auth.session.id.startsWith("apikey:")) {
      return c.json({ error: "computer_only" }, 403);
    }
    c.set("remoteAccess", remoteAccess);
    c.set("auth", auth);
    c.set("sessions", sessions);
    c.header("cache-control", "no-store");
    await next();
  });

  function status(c: Context<Env>) {
    const remoteAccess = c.get("remoteAccess");
    // The address is read first: a change of the host name ends links and sessions.
    const address = remoteAccess.publicAddress();
    const userId = c.get("auth").user.id;
    const own = { devices: c.get("sessions").count(userId), link: remoteAccess.store.link(userId) };
    if (!isSuperadmin(c.get("auth"))) return c.json(own);
    return c.json({
      ...own,
      hostName: address?.url.hostname ?? null,
      hostNameFrom: address?.from ?? null,
      uiPort: remoteAccess.uiPort(),
      reachable: remoteAccess.addressCheck.read(remoteAccess.hostName()),
    });
  }

  routes.get("/", status);

  // The rules of the other gateway settings.
  routes.use("/host", async (c, next) => {
    if (!c.get("remoteAccess")) return next();
    if (!isSuperadmin(c.get("auth"))) return c.json({ error: "forbidden" }, 403);
    if (!deps.allowsWriteOrigin(c.req.header("origin"))) return c.json({ error: "untrusted_origin" }, 403);
    await next();
  });
  routes.put("/host", async (c) => {
    const hostName = parseHostName((await readField(c, "hostName")) ?? "");
    if (!hostName) return c.json({ error: "invalid_host_name" }, 400);
    await saveHostName(c.get("remoteAccess"), hostName);
    return status(c);
  });
  routes.delete("/host", async (c) => {
    await saveHostName(c.get("remoteAccess"), undefined);
    return status(c);
  });

  routes.post("/link", (c) => {
    const address = c.get("remoteAccess").publicAddress();
    if (!address) return c.json({ error: "no_host_name" }, 409);
    const { secret, expiresAt } = c.get("remoteAccess").store.createLink(c.get("auth").user.id);
    // A config address keeps its scheme, port and path.
    return c.json({ url: `${address.url.origin}${address.url.pathname.replace(/\/$/, "")}/sign-in#${secret}`, expiresAt });
  });
  routes.post("/sign-out-all", (c) => {
    const userId = c.get("auth").user.id;
    c.get("remoteAccess").store.endLink(userId);
    c.get("sessions").endAll(userId);
    return c.json({ devices: 0 });
  });
  return routes;
}
