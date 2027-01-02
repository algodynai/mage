import path from "node:path";
import type { Context, MiddlewareHandler } from "hono";
import { configuredHostName, isLoopbackHostHeader, isLoopbackName, readEnv, type GatewayConfig } from "@mage/shared";
import { ownsLinkPath } from "@mage/shared/secret-paths";
import { isEnvRef, resolveEnvRefSync } from "../config/secrets.js";
import { isLoopbackAddress, isRelayEnabled } from "../relay/state.js";
import { loopbackForwarding } from "../server/loopback-request.js";
import { createAddressCheck } from "./address-check.js";
import { createRemoteAccessStore, type RemoteAccessStore } from "./store.js";

/**
 * The request check of Remote access. It applies to a single-user gateway that listens on loopback, and it
 * answers the same question for HTTP and for a WebSocket upgrade: who sends this request.
 * The answer travels inside the process, never in a header.
 */

export type Access =
  /** A request of this computer. */
  | { class: "computer" }
  /** A signed-in device on the configured host name. */
  | { class: "device"; sessionId: string; token: string }
  /** A path that needs no device session. */
  | { class: "public"; token?: string }
  /** The base URL of a gateway that never used Remote access. The gateway handles it as before. */
  | { class: "legacy" };

export type Refusal = { status: 401 | 403; error: "forbidden_host" | "device_sign_in_required" | "untrusted_origin" };

export type AccessRequest = {
  peer: string | undefined;
  headers: Headers;
  method: string;
  /** The path as the client sent it, without the query. An encoded alias of a public path is not public. */
  pathname: string;
  upgrade?: boolean;
};

export type RemoteAccessBindings = { remoteAccess?: RemoteAccess; access?: Access };
export type RemoteAccess = ReturnType<typeof createRemoteAccess>;

const COOKIE = "__Host-mage_device";
const COOKIE_ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Lax";

export const deviceCookie = (token: string) => `${COOKIE}=${token}; Max-Age=${400 * 24 * 60 * 60}; ${COOKIE_ATTRIBUTES}`;
export const clearedDeviceCookie = `${COOKIE}=; Max-Age=0; ${COOKIE_ATTRIBUTES}`;

function deviceToken(headers: Headers): string | undefined {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === COOKIE && value) return value;
  }
  return undefined;
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Paths that sandboxed frames call. They send `Origin: null`. */
const SANDBOX_PATH = /^\/(?:d|d-assets|x)\/|^\/api\/relay\/(?:dashboard-views|extension-views)(?:\/|$)/;

/**
 * The requests of an open linked view that carry no cookie. The view handlers check the handle and the device
 * session that made the view.
 */
const VIEW_WRITE = /^\/api\/relay\/(?:dashboard-views\/[A-Za-z0-9_-]{43}\/(?:edit|add)|extension-views\/[A-Za-z0-9_-]{43}\/x\/.+\/[A-Za-z0-9_-]{1,64})$/;
const VIEW_PAGE = /^\/api\/relay\/extension-views\/[A-Za-z0-9_-]{43}\/x\//;

/** Public at any host: each has its own secret, or holds nothing private. */
function isOpenPath(method: string, pathname: string): boolean {
  if (pathname.startsWith("/hooks/") || pathname.startsWith("/internal/")) return true;
  if (method !== "GET" && method !== "HEAD") return false;
  return pathname === "/health" || pathname === "/api/mcp/oauth/client-metadata.json" ||
    pathname === "/api/mcp/oauth/callback" || /^\/api\/oauth\/[^/%]+\/callback$/.test(pathname);
}

/** Public on the configured host name only: what a device needs before it has a session, and the address ping. */
function isSignInPath(method: string, pathname: string): boolean {
  if (method === "POST") return pathname === "/api/remote-access/sign-in";
  if (method !== "GET" && method !== "HEAD") return false;
  return pathname.startsWith("/d-assets/") || pathname === "/api/theme.css" || pathname === "/api/manifest.webmanifest" ||
    pathname === "/api/remote-access/ping" ||
    /^\/api\/branding\/(?:logo|icon|apple-touch-icon|default\/[^/%]+)$/.test(pathname);
}

/** Webhook settings of one agent, also at a linked gateway. Its answers hold URL secrets. The call history holds none. */
const WEBHOOK_SETTINGS = /^(?:\/api\/relay\/gateways\/[^/]+)?\/api\/agents\/[^/]+\/webhooks(?:\/[^/]+(?:\/rotate)?)?$/;

/** The logins and API keys of a gateway, also of a linked one. */
const MODEL_ACCESS = /^(?:\/api\/relay\/gateways\/[^/]+)?\/api\/model-access(?:\/|$)/;

/** A skill import token works without a session, so it outlives Sign out all devices. Also at a linked gateway. */
const SKILL_IMPORT_TOKEN = /^(?:\/api\/relay\/gateways\/[^/]+)?\/api\/skills\/import-token$/;

/** True for a device session when the request is a computer-only action. `route` is the path that Hono routes. */
function isComputerOnly(method: string, route: string, pathname: string): boolean {
  if (route === "/api/remote-access/sign-out" || route === "/api/remote-access/sign-in") return false;
  if (/^\/api\/(?:remote-access|desktop-setup)(?:\/|$)/.test(route)) return true;
  if (ownsLinkPath(pathname) || WEBHOOK_SETTINGS.test(route) || MODEL_ACCESS.test(route)) return true;
  return method === "POST" &&
    (SKILL_IMPORT_TOKEN.test(route) || route === "/api/agents" || route === "/api/agent-management/agents" || route === "/api/admin/multi-user/setup");
}

/** The configured base URLs that another device can reach: `server.baseUrl` first, then `web.baseUrl`. */
function publicBaseUrls(config: GatewayConfig): URL[] {
  return [config.server?.baseUrl, config.web?.baseUrl].flatMap((value) => {
    const resolved = value && isEnvRef(value) ? resolveEnvRefSync(value, process.env) : value;
    if (!resolved || !URL.canParse(resolved)) return [];
    const url = new URL(resolved);
    return isLoopbackName(url.hostname) ? [] : [url];
  });
}

/** `name:443` and `name` are one HTTPS address. */
const effectiveHost = (headers: Headers) =>
  (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").toLowerCase().replace(/:443$/, "");

function isLoopbackOrigin(origin: string): boolean {
  return URL.canParse(origin) && isLoopbackName(new URL(origin).hostname);
}

export function createRemoteAccess(deps: {
  dataDir: string;
  getConfig: () => GatewayConfig;
  /** True for a declared extension route that checks its own signed token. */
  isExtensionTokenRoute: (method: string, pathname: string) => boolean;
  /** Multi-user mode has accounts, so the request check of this file does not apply there. */
  isMultiUser: () => boolean;
  /** The saved host name changed or was removed. */
  onHostNameChanged: () => void;
  now?: () => number;
}) {
  const store: RemoteAccessStore = createRemoteAccessStore(path.join(deps.dataDir, "remote-access.json"), deps.now);

  /** The configured host name. A change in the config file reaches the store here. */
  function hostName(): string | null {
    const name = configuredHostName(deps.getConfig().remoteAccess?.hostName);
    if (store.useHostName(name)) deps.onHostNameChanged();
    return name;
  }

  /** The address that a link of a multi-user gateway opens: the saved host name, else a public base URL. */
  function publicAddress(): { url: URL; from: "saved" | "config" } | null {
    const name = hostName();
    if (name) return { url: new URL(`https://${name}`), from: "saved" };
    const url = publicBaseUrls(deps.getConfig())[0];
    return url ? { url, from: "config" } : null;
  }

  function isSignedPageWrite(method: string, pathname: string): boolean {
    if (method !== "POST") return false;
    if (/^\/d\/[^/%]+\/(?:edit|add)$/.test(pathname)) return true;
    return pathname.startsWith("/x/") && !pathname.includes("%") && deps.isExtensionTokenRoute(method, pathname);
  }

  /** Undefined where Remote access is not available. The gateway then behaves as before. */
  function check(request: AccessRequest): Access | Refusal | undefined {
    if (deps.isMultiUser()) {
      // Each request reads the name, so a change in the config file ends the link sessions.
      hostName();
      return undefined;
    }
    if (!isRelayEnabled()) return undefined;
    const { headers, method, pathname, upgrade } = request;
    const name = hostName();
    const origin = headers.get("origin");
    const host = headers.get("host");
    const forwardedHost = headers.get("x-forwarded-host");
    const sandboxed = origin === "null" && !upgrade && SANDBOX_PATH.test(pathname);
    const local = !!request.peer && isLoopbackAddress(request.peer) && loopbackForwarding(headers) &&
      !!host && isLoopbackHostHeader(host) && (forwardedHost === null || isLoopbackHostHeader(forwardedHost));
    if (local && (origin === null || sandboxed || isLoopbackOrigin(origin))) return { class: "computer" };
    if (!upgrade && isOpenPath(method, pathname)) return { class: "public" };

    const effective = effectiveHost(headers);
    const refuse = (status: Refusal["status"], error: Refusal["error"]): Refusal => ({ status, error });
    if (name !== null && effective === name) {
      const ownOrigin = `https://${name}`;
      const token = deviceToken(headers);
      if (!upgrade && isSignInPath(method, pathname)) {
        if (method === "POST" && origin !== null && origin !== ownOrigin) return refuse(403, "untrusted_origin");
        return { class: "public", token };
      }
      const opaqueWrite = origin === "null" && (isSignedPageWrite(method, pathname) || (method === "POST" && VIEW_WRITE.test(pathname)));
      if (!upgrade && opaqueWrite && store.devices() > 0) return { class: "public" };
      if (origin === "null" && !sandboxed) return refuse(403, "untrusted_origin");
      const sessionId = token && store.session(token);
      if (!token || !sessionId) {
        // An extension page that reloads itself sends no cookie and no `Origin`.
        if (!upgrade && method === "GET" && origin === null && VIEW_PAGE.test(pathname) && store.devices() > 0) return { class: "public" };
        return refuse(401, "device_sign_in_required");
      }
      if ((upgrade || !READ_METHODS.has(method)) && origin !== ownOrigin) return refuse(403, "untrusted_origin");
      return { class: "device", sessionId, token };
    }
    if (local) return refuse(403, "untrusted_origin");
    const bare = effective.replace(/:\d+$/, "");
    if (!store.everUsed() && publicBaseUrls(deps.getConfig()).some((url) => url.hostname === bare)) return { class: "legacy" };
    return refuse(403, "forbidden_host");
  }

  return {
    store,
    addressCheck: createAddressCheck(),
    check,
    hostName,
    publicAddress,
    isMultiUser: deps.isMultiUser,
    /** True when the client sent its request to the saved host name. */
    isOnHostName: (headers: Headers): boolean => effectiveHost(headers) === hostName(),
    /** The host name while Remote access is available, for the packaged UI listener. */
    activeHostName: (): string | null => deps.isMultiUser() || isRelayEnabled() ? hostName() : null,
    /** The effective UI port, for the command that the user runs. */
    uiPort: (): number => Number(readEnv("UI_PORT")) || deps.getConfig().ui?.port || 3000,
  };
}

/** Runs before CORS and each route. It refuses a request, or records who sends it. */
export const remoteAccessCheck: MiddlewareHandler = async (c, next) => {
  const env = c.env as (RemoteAccessBindings & { incoming?: { socket?: { remoteAddress?: string } } }) | undefined;
  // A call inside the process has no socket. It is the gateway itself.
  if (!env?.remoteAccess || !env.incoming) return next();
  const pathname = new URL(c.req.url).pathname;
  const access = env.remoteAccess.check({
    peer: env.incoming.socket?.remoteAddress,
    headers: c.req.raw.headers,
    method: c.req.method,
    pathname,
  });
  if (access && "status" in access) return c.json({ error: access.error }, access.status);
  if (access?.class === "device" && isComputerOnly(c.req.method, c.req.path, pathname)) {
    return c.json({ error: "computer_only" }, 403);
  }
  env.access = access;
  return next();
};

export function requestAccess(c: Context): Access | undefined {
  return (c.env as RemoteAccessBindings | undefined)?.access;
}

/** A signed-in device. It cannot make a new way in. */
export function isDeviceRequest(c: Context): boolean {
  return requestAccess(c)?.class === "device";
}
