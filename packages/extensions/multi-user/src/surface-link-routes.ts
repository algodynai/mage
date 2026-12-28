import type { Context, Hono } from "hono";
import { getSurfaceLinkService, type GatewayConfig } from "@mage/shared";
import { connected, escapeHtml, notice, renderPage } from "@mage/shared/page";
import { getRequestAuthContext, isVerifiedBearerRequest } from "./middleware.js";
import { getMultiUserRuntime } from "./runtime-state.js";
import { getEligibleAccount } from "./users.js";
import { SurfaceLinkError } from "./surface-links.js";

function isTrustedOrigin(c: Context, baseUrl: string): boolean {
  const origin = c.req.header("origin");
  return !!origin && [new URL(c.req.url).origin, new URL(baseUrl).origin].includes(origin);
}

export function registerSurfaceLinkRoutes(app: Hono, getBranding: () => GatewayConfig["branding"] = () => undefined): void {
  const page = (c: Context, content: string, surface = "surface account") =>
    renderPage({ surface, branding: getBranding(), cookie: c.req.header("Cookie"), content });
  const manage = async (c: Context) => {
    c.header("Cache-Control", "no-store");
    const service = getSurfaceLinkService();
    const runtime = getMultiUserRuntime();
    if (!service || !runtime) return c.json({ error: "linking_unavailable" }, 503);
    // A verified bearer is a linked gateway. The outer middleware bound its identity, and the request has no cookie.
    const bearer = isVerifiedBearerRequest(c) ? getRequestAuthContext(c) : null;
    let userId: string;
    if (bearer) userId = bearer.user.id;
    else {
      const session = await runtime.auth.api.getSession({ headers: c.req.raw.headers });
      if (!session) return c.json({ error: "login_required" }, 401);
      userId = session.user.id;
    }
    const user = getEligibleAccount(runtime.db, userId);
    if (!user) return c.json({ error: "forbidden" }, 403);
    if (c.req.method === "GET") return c.json({ links: service.list(user.id) });
    // The cookie branch needs a same-origin or configured Origin. A verified bearer request has no cookie.
    if (!bearer && !isTrustedOrigin(c, service.baseUrl)) return c.json({ error: "invalid_origin" }, 403);
    service.unlink(user.id, c.req.param("id")!);
    return c.json({ ok: true });
  };
  app.get("/surface-links", manage);
  app.delete("/surface-links/:id", manage);
  app.on(["GET", "POST"], "/surface-links/pair/:token", async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "same-origin");
    c.header("Content-Security-Policy", "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    const service = getSurfaceLinkService();
    if (!service) return c.html(page(c, "<p class=\"lead\">Account linking requires multi-user sign-in.</p>"), 503);
    try {
      const token = c.req.param("token");
      const runtime = getMultiUserRuntime();
      const session = await runtime?.auth.api.getSession({ headers: c.req.raw.headers });
      // A pairing stays after Sign out all devices, so a device signed in with a link makes none.
      if (c.req.method === "POST" && (session?.session as { viaLink?: boolean } | undefined)?.viaLink) return c.json({ error: "computer_only" }, 403);
      const identity = service.inspect(token);
      const surface = identity.surface === "threadit" ? "Threadit" : "Mattermost";
      const description = `<p class="lead">${surface} account: <strong>@${escapeHtml(identity.username)}</strong></p><p class="meta">${escapeHtml(identity.scope)}</p>`;
      if (!session || !runtime) {
        const login = new URL("/login", service.baseUrl);
        login.searchParams.set("returnTo", `/api/surface-links/pair/${encodeURIComponent(token)}`);
        return c.html(page(c, `${description}<p class="body">Sign in to connect your account.</p><a class="btn" href="${escapeHtml(login.href)}">Sign in</a>`, surface), c.req.method === "POST" ? 401 : 200);
      }
      const user = getEligibleAccount(runtime.db, session.user.id);
      if (!user) return c.html(page(c, "<p class=\"lead\">Your account does not have access.</p>", surface), 403);
      if (c.req.method === "GET") {
        return c.html(page(c, `${description}<p class="body">Connect to <strong>${escapeHtml(user.email)}</strong>.</p><form method="post"><button class="btn" type="submit">Connect</button></form>`, surface));
      }
      if (!isTrustedOrigin(c, service.baseUrl)) return c.html(page(c, notice("Invalid request origin."), surface), 403);
      await service.redeem(token, user);
      return c.html(page(c, connected(`Connected. Return to ${surface} and retry your message.`), surface));
    } catch (error) {
      const message = error instanceof SurfaceLinkError ? error.message : "Account linking is unavailable. Please try again.";
      return c.html(page(c, notice(message)), error instanceof SurfaceLinkError ? 400 : 503);
    }
  });
}
