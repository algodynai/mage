import type { Context, Hono } from "hono";
import { platformName } from "@mage/shared/branding";
import { connected, escapeHtml, notice, renderPage } from "@mage/shared/page";
import { getSlackContextIfInitialized } from "./context.js";
import { getSlackPairingService, SlackPairingError } from "./pairing.js";

export function slackPage(c: Context, content: string): string {
  const branding = getSlackContextIfInitialized()?.getConfig().branding;
  return renderPage({ surface: "Slack", branding, cookie: c.req.header("Cookie"), content });
}

/** Same-origin or configured-base-URL Origin header required on state-changing requests. */
export function isTrustedOrigin(c: Context, baseUrl: string): boolean {
  const origin = c.req.header("origin");
  return !!origin && [new URL(c.req.url).origin, new URL(baseUrl).origin].includes(origin);
}

export function registerSlackPairingRoutes(app: Hono): void {
  app.on(["GET", "DELETE"], ["/slack/pairings", "/slack/pairings/:workspaceId/:slackUserId"], async (c) => {
    c.header("Cache-Control", "no-store");
    const service = getSlackPairingService();
    if (!service) return c.json({ error: "slack_unavailable" }, 503);
    const { getMultiUserRuntime, getEligibleAccount, getRequestAuthContext, isVerifiedBearerRequest } = await import("@mage/extension-multi-user");
    const runtime = getMultiUserRuntime();
    // A gateway with no multi-user identity cannot own a pairing. Say so, so a remote page can show the cause.
    if (!runtime) return c.json({ error: "multi_user_required" }, 409);
    // The bearer branch uses the identity that the outer middleware bound after it verified the bearer. The marker comes
    // from the in-process binding only. A header, a session string, or a role never sets it, and a failed bearer never
    // reaches this handler because the outer middleware answers it first.
    const bearer = isVerifiedBearerRequest(c) ? getRequestAuthContext(c) : null;
    let userId: string;
    if (bearer) userId = bearer.user.id;
    else {
      const session = await runtime.auth.api.getSession({ headers: c.req.raw.headers });
      if (!session) return c.json({ error: "login_required" }, 401);
      userId = session.user.id;
    }
    // Fresh eligibility for both kinds of identity.
    if (!getEligibleAccount(runtime.db, userId)) return c.json({ error: "forbidden" }, 403);
    if (c.req.method === "GET") return c.json({ pairings: service.list(userId) });
    const workspaceId = c.req.param("workspaceId");
    const slackUserId = c.req.param("slackUserId");
    if (!workspaceId || !slackUserId) return c.json({ error: "missing_identity" }, 400);
    // The cookie branch needs a same-origin or configured Origin. A verified bearer request carries no cookie, so it has none.
    if (!bearer && !isTrustedOrigin(c, service.baseUrl)) return c.json({ error: "invalid_origin" }, 403);
    service.unpair(userId, workspaceId, slackUserId);
    return c.json({ ok: true });
  });
  app.on(["GET", "POST"], "/slack/pair/:token", async (c) => {
    c.header("Cache-Control", "no-store");
    // no-referrer would make browsers send `Origin: null` on the form POST.
    c.header("Referrer-Policy", "same-origin");
    c.header("Content-Security-Policy", "default-src 'none'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    const service = getSlackPairingService();
    if (!service) return c.html(slackPage(c, "<p class=\"lead\">Slack pairing is unavailable.</p>"), 503);
    try {
      const token = c.req.param("token");
      const { getMultiUserRuntime, getEligibleAccount } = await import("@mage/extension-multi-user");
      const runtime = getMultiUserRuntime();
      if (!runtime) return c.html(slackPage(c, "<p class=\"lead\">Slack pairing requires multi-user sign-in.</p>"), 503);
      const session = await runtime.auth.api.getSession({ headers: c.req.raw.headers });
      // A pairing stays after Sign out all devices, so a device signed in with a link makes none.
      if (c.req.method === "POST" && (session?.session as { viaLink?: boolean } | undefined)?.viaLink) return c.json({ error: "computer_only" }, 403);
      const identity = service.inspect(token);
      const description = `<p class="lead">Slack account: <strong>${escapeHtml(identity.identity)}</strong></p><p class="meta">${escapeHtml(identity.slackUserId)} · workspace ${escapeHtml(identity.workspaceId)}</p>`;
      if (!session) {
        const returnTo = `/api/slack/pair/${encodeURIComponent(token)}`;
        const login = new URL("/login", service.baseUrl);
        login.searchParams.set("returnTo", returnTo);
        return c.html(slackPage(c, `${description}<p class="body">Sign in to your existing ${escapeHtml(platformName(getSlackContextIfInitialized()?.getConfig().branding))} account to connect Slack.</p><a class="btn" href="${escapeHtml(login.href)}">Sign in</a>`), c.req.method === "POST" ? 401 : 200);
      }
      const user = getEligibleAccount(runtime.db, session.user.id);
      if (!user) {
        return c.html(slackPage(c, "<p class=\"lead\">Your account does not have access.</p>"), 403);
      }
      if (c.req.method === "GET") {
        return c.html(slackPage(c, `${description}<p class="body">Connect to <strong>${escapeHtml(user.email)}</strong>.</p><form method="post"><button class="btn" type="submit">Connect Slack</button></form>`));
      }
      if (!isTrustedOrigin(c, service.baseUrl)) return c.html(slackPage(c, notice("Invalid request origin.")), 403);
      await service.redeem(token, user);
      return c.html(slackPage(c, connected("Slack connected. Return to Slack and retry your message.")));
    } catch (error) {
      const message = error instanceof SlackPairingError ? error.message : "Slack pairing is unavailable. Please try again.";
      return c.html(slackPage(c, notice(message)), error instanceof SlackPairingError ? 400 : 503);
    }
  });
}
