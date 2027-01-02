import type { getManagedKeyState, RequestAuthContext } from "@mage/extension-multi-user";
import type { Context, MiddlewareHandler } from "hono";
import { hasJsonBodyOrNone } from "./guard.js";
import type { Superadmin } from "./oauth-attempts.js";

export const MODEL_ACCESS_PATH = "/api/model-access";

/** The routes that Settings > Providers calls. Every other route of the model access routes stays closed. */
const OPEN_ROUTES: readonly [method: string, path: RegExp][] = [
  ["GET", /^\/$/],
  ["POST", /^\/oauth\/[^/]+$/],
  ["GET", /^\/oauth\/attempts\/[^/]+$/],
  ["POST", /^\/oauth\/attempts\/[^/]+\/(?:answer|cancel)$/],
  ["POST", /^\/api-key$/],
  ["DELETE", /^\/[^/]+$/],
];

/**
 * Who has Settings > Providers on a multi-user gateway: a superadmin with a normal signed-in session, or
 * with the active key of their gateway link. A link device, another API key and an impersonation get no way
 * to the logins of the gateway. The sign-in check reads the role of each request.
 */
export function mayUseModelAccess(auth: RequestAuthContext | null | undefined, keyState: typeof getManagedKeyState): auth is RequestAuthContext {
  if (!auth || auth.impersonator || auth.session.viaLink || ![auth.user.role ?? []].flat().includes("superadmin")) return false;
  // Only a managed link key is `active`: a key that a user made is `unmanaged`.
  return !auth.session.id.startsWith("apikey:") || keyState(auth.session.id.slice("apikey:".length), auth.user.id) === "active";
}

/** The access rule of a multi-user gateway. Mount it after the sign-in check. */
export function multiUserModelAccessGuard(deps: {
  authContext: (c: Context) => Promise<RequestAuthContext | null>;
  allowsWriteOrigin: (origin: string | undefined) => boolean;
  keyState: typeof getManagedKeyState;
}): MiddlewareHandler {
  return async (c, next) => {
    const auth = await deps.authContext(c);
    if (!auth) return c.json({ error: "unauthorized" }, 401);
    const path = c.req.path.slice(MODEL_ACCESS_PATH.length) || "/";
    if (!mayUseModelAccess(auth, deps.keyState) || !OPEN_ROUTES.some(([method, open]) => method === c.req.method && open.test(path))) {
      return c.json({ error: "forbidden" }, 403);
    }
    if (c.req.method !== "GET") {
      if (!deps.allowsWriteOrigin(c.req.header("origin"))) return c.json({ error: "untrusted_origin" }, 403);
      if (!await hasJsonBodyOrNone(c)) return c.json({ error: "json_required" }, 415);
    }
    c.set("superadmin", { actorUserId: auth.user.id, actorEmail: auth.user.email ?? undefined } satisfies Superadmin);
    await next();
  };
}
