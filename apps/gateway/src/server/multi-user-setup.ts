import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { isCliRuntimeAgent, readCliRuntimesMode } from "../agent-management/cli-runtimes.js";
import { recordSettingsChange } from "../audit/store.js";
import { CONFIG_DIR, loadConfig } from "../config/index.js";
import { isEnvRef, resolveEnvRefSync } from "../config/secrets.js";
import { desktopEnabled } from "../desktop/guard.js";
import { getGatewayListener, getLinkedGateways } from "../relay/state.js";
import { writeConfig } from "./subagents-settings.js";

const SESSION_SECRET = "MAGE_SESSION_SECRET";
/** Not `GOOGLE_CLIENT_SECRET`: the Google connections of agents use that name. */
const GOOGLE_SECRET = "MAGE_GOOGLE_CLIENT_SECRET";

/**
 * The port that Google returns to in the Mac app. None in a browser setup, or with a web address,
 * because the callback then goes to that address and not to the app.
 */
function appCallbackPort(config: { server?: { baseUrl?: string }; web?: { baseUrl?: string } }): number | undefined {
  if (!desktopEnabled() || config.server?.baseUrl || config.web?.baseUrl) return undefined;
  return getGatewayListener()?.port;
}

/** The `multiUser` value of the Features answer. */
export async function readMultiUserFeature() {
  const config = loadConfig();
  if (config.extensions?.multiUser?.enabled) return { state: "on" as const };
  const { hasSuperadmin } = await import("@mage/extension-multi-user");
  const port = appCallbackPort(config);
  return {
    state: "off" as const,
    ...(port ? { googleRedirectUrl: `http://127.0.0.1:${port}/api/auth/callback/google` } : {}),
    webAddress: config.server?.baseUrl ?? config.web?.baseUrl,
    hasSuperadmin: hasSuperadmin(CONFIG_DIR),
    linkedGateways: getLinkedGateways().map((gateway) => gateway.name),
    cliAgents: readCliRuntimesMode(config).mode === "off" && config.agents.some(isCliRuntimeAgent),
  };
}

/** A value that a person typed. A reference would read another variable of the gateway. */
const typed = z.string().trim().min(1, "A value is empty.")
  .refine((value) => !/^\$(env|secret):/.test(value), "A value cannot start with $env: or $secret:.");

const domain = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i;

const webAddress = typed.transform((value, ctx) => {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  // The URL parser repairs `https:host`, but a browser reads the typed text as a path.
  if (!url || !/^https?:\/\//i.test(value) || url.username || url.password || /[?#]/.test(value)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "The web address must be a plain http or https URL." });
    return z.NEVER;
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
});

const SetupBody = z.object({
  webAddress: webAddress.optional(),
  emailAndPassword: z.boolean(),
  google: z.object({ clientId: typed, clientSecret: typed }).strict().optional(),
  allowedDomains: z.array(typed.refine((value) => domain.test(value), "A domain is not valid.")).optional(),
}).strict().refine((body) => body.emailAndPassword || body.google, "Turn on at least one way to sign in.");

/**
 * A browser proves that the page comes from this gateway. A new server is open at an address that is not saved yet.
 * A host name over `http` proves nothing, because of DNS rebinding.
 */
function fromThisGateway(c: Context): boolean {
  const origin = c.req.header("Origin");
  if (!origin || !URL.canParse(origin)) return false;
  const url = new URL(origin);
  if (url.protocol === "https:") return c.req.header("Sec-Fetch-Site") === "same-origin";
  return url.protocol === "http:" && isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0
    && url.host === (c.req.header("X-Forwarded-Host") ?? c.req.header("Host"));
}

/** Whether the saved session secret still gives a value. */
function resolves(secret: unknown): boolean {
  if (typeof secret !== "string" || !secret || secret.startsWith("$secret:")) return false;
  return !isEnvRef(secret) || Boolean(resolveEnvRefSync(secret, process.env));
}

class AlreadyOn extends Error {}

async function setUp(c: Context) {
  const parsed = SetupBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_body", message: parsed.error.issues[0]!.message }, 400);
  const { webAddress, emailAndPassword, google, allowedDomains = [] } = parsed.data;
  try {
    await writeConfig((config) => {
      const current = loadConfig().extensions;
      const saved = config.extensions?.multiUser;
      // Read under the lock, so a second setup at the same time sees the first one.
      if (current?.multiUser?.enabled || saved?.enabled === true) throw new AlreadyOn();
      // The dialog decides these two, so the saved ones go.
      const rest = { ...saved };
      delete rest.oauth;
      delete rest.allowedDomains;
      const vars: Record<string, string> = {};
      let sessionSecret = rest.sessionSecret;
      if (!resolves(sessionSecret)) {
        sessionSecret = `$env:${SESSION_SECRET}`;
        if (!resolves(sessionSecret)) vars[SESSION_SECRET] = randomBytes(32).toString("base64url");
      }
      if (google) vars[GOOGLE_SECRET] = google.clientSecret;
      if (webAddress) config.server = { ...config.server, baseUrl: webAddress };
      // The Mac app starts on this port again, so the redirect URL in Google Cloud stays correct.
      const port = google ? appCallbackPort(config) : undefined;
      if (port) config.gateway = { ...config.gateway, port };
      // Without a key, multi-user turns subagents off.
      const keepSubagents = !config.extensions?.subagents && current?.subagents?.enabled !== false;
      config.extensions = {
        ...config.extensions,
        multiUser: {
          ...rest,
          enabled: true,
          emailAndPassword: { enabled: emailAndPassword },
          sessionSecret,
          ...(google ? { oauth: { google: { clientId: google.clientId, clientSecret: `$env:${GOOGLE_SECRET}` } } } : {}),
          ...(allowedDomains.length ? { allowedDomains } : {}),
        },
        ...(keepSubagents ? { subagents: { enabled: true } } : {}),
      };
      return Object.keys(vars).length ? vars : undefined;
    });
  } catch (error) {
    if (error instanceof AlreadyOn) return c.json({ error: "already_on" }, 409);
    return c.json({ error: "apply_failed", message: error instanceof Error ? error.message : String(error) }, 500);
  }
  recordSettingsChange({ actorUserId: "local", action: "multi_user.setup", targetType: "multi_user", changes: [
    ...(webAddress ? [{ field: "webAddress", after: webAddress }] : []),
    { field: "emailAndPassword", after: emailAndPassword },
    { field: "google", after: Boolean(google) },
    ...(google ? [{ field: "googleClientId", after: google.clientId }] : []),
    ...(allowedDomains.length ? [{ field: "allowedDomains", after: allowedDomains }] : []),
    { field: "sessionSecret", secret: "set" as const },
    ...(google ? [{ field: "googleClientSecret", secret: "set" as const }] : []),
  ] });
  return c.json({ ok: true });
}

/** Turn multi-user on from Settings. A gateway is set up on itself, so the relay does not have this route. */
export function createMultiUserSetupRoutes(deps: {
  isSuperadmin: (c: Context) => Promise<boolean>;
  checkWriteOrigin: MiddlewareHandler;
}) {
  const routes = new Hono().basePath("/admin/multi-user");
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!await deps.isSuperadmin(c)) return c.json({ error: "forbidden" }, 403);
    await next();
  });
  routes.use("*", (c, next) => fromThisGateway(c) ? next() : deps.checkWriteOrigin(c, next));
  routes.post("/setup", setUp);
  return routes;
}
