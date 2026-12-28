import type { Context } from "hono";
import { requestAccess, type Access, type RemoteAccessBindings } from "../remote-access/gate.js";
import { isLoopbackForwardedFor, isTrustedRequest } from "./state.js";

/**
 * What a request may do with linked gateways. The one reader of `Origin` and `X-Forwarded-For` for this.
 * `full`: use them. `client`: the sender is on this computer, but its page is not one that loads from a
 * loopback name. Only a route with its own origin check takes that. `none`: nothing, but an open view.
 */
export type LinkTrust = "full" | "client" | "none";

export function linkTrust(access: Access | undefined, origin: string | null | undefined, forwardedFor: string | null | undefined): LinkTrust {
  if (access?.class === "computer" || access?.class === "device") return "full";
  if (access?.class === "public") return "none";
  if (isTrustedRequest(origin, forwardedFor)) return "full";
  return isLoopbackForwardedFor(forwardedFor) ? "client" : "none";
}

export function requestLinkTrust(c: Context): LinkTrust {
  return linkTrust(requestAccess(c), c.req.header("origin"), c.req.header("x-forwarded-for"));
}

export const mayUseLinks = (c: Context): boolean => requestLinkTrust(c) === "full";

/** Who calls a linked dashboard or extension view. */
export type ViewCaller = {
  /** False for a forwarded client that is not a signed-in device and not a request of an open view. */
  reaches: boolean;
  /** The device session that owns a view that this request prepares. Undefined: this computer owns it. */
  session?: string;
  /** A request on the host name can use only a view of a device session that is still active. */
  mayUse(owner: string | undefined): boolean;
  /**
   * True when the session of a view ended. A handler asks again after each wait, because a sign-out can come
   * while a body arrives or while the linked gateway answers.
   */
  ended(owner: string | undefined): boolean;
};

export function viewCaller(c: Context): ViewCaller {
  const access = requestAccess(c);
  // The request check lets a `public` request reach a view path only on the host name, for an open view.
  const onHostName = access?.class === "device" || access?.class === "public";
  const store = (c.env as RemoteAccessBindings | undefined)?.remoteAccess?.store;
  const ended = (owner: string | undefined) => owner !== undefined && !store!.isActive(owner);
  return {
    ended,
    reaches: onHostName || requestLinkTrust(c) !== "none",
    session: access?.class === "device" ? access.sessionId : undefined,
    mayUse: (owner) => !onHostName || (owner !== undefined && !ended(owner)),
  };
}
