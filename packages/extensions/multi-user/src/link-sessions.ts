import type Database from "better-sqlite3";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { MultiUserAuth } from "./auth.js";
import { getEligibleAccount } from "./users.js";

/**
 * A link session is a normal Better Auth session of a device that signed in with a one-time link.
 * The `viaLink` field of its row marks it.
 */

/**
 * Server-only: the endpoint has no path, so no request reaches it. Better Auth signs and names the cookie.
 */
export const linkSignInPlugin: BetterAuthPlugin = {
  id: "mage-link-sign-in",
  endpoints: {
    signInWithLink: createAuthEndpoint({ method: "POST" }, async (ctx) => {
      const { userId, secure } = ctx.body as { userId: string; secure: boolean };
      const user = await ctx.context.internalAdapter.findUserById(userId);
      const session = user && await ctx.context.internalAdapter.createSession(userId, false, { viaLink: true });
      if (!user || !session) throw ctx.error("UNAUTHORIZED");
      await setSessionCookie(ctx, { session, user }, false, secure ? { secure: true } : undefined);
      return ctx.json(null);
    }),
  },
};

const listeners = new Set<(sessionIds: string[]) => void>();

/** Tells which link sessions just ended, so their sockets close at once. */
export function onLinkSessionsEnded(listener: (sessionIds: string[]) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function reportEndedLinkSessions(sessionIds: string[]): void {
  if (sessionIds.length === 0) return;
  for (const listener of listeners) listener(sessionIds);
}

export type LinkSessions = ReturnType<typeof createLinkSessions>;

export function createLinkSessions(db: Database.Database, auth: MultiUserAuth) {
  const ended = (rows: unknown[]) => reportEndedLinkSessions((rows as { id: string }[]).map((row) => row.id));

  return {
    /** True while this user may sign a device in: not removed, not banned, and approved or staff. */
    mayOwn: (userId: string): boolean => getEligibleAccount(db, userId) !== undefined,

    /** The session of a request, read from the database. It does not extend the session. */
    async read(headers: Headers) {
      const result = await auth.api.getSession({ headers, query: { disableCookieCache: true, disableRefresh: true } });
      if (!result) return undefined;
      const session = result.session as { id: string; viaLink?: boolean | null };
      return { sessionId: session.id, userId: result.user.id, viaLink: session.viaLink === true };
    },

    /** Makes a link session and gives its `Set-Cookie` values. */
    async signIn(userId: string, headers: Headers, secure: boolean): Promise<string[]> {
      const result = await auth.api.signInWithLink({ body: { userId, secure }, headers, returnHeaders: true });
      const cookies = result.headers.getSetCookie();
      // Better Auth secures the token cookie only. The cache cookie holds the session too.
      return secure ? cookies.map((cookie) => /;\s*secure(;|$)/i.test(cookie) ? cookie : `${cookie}; Secure`) : cookies;
    },

    /** The link sessions of a user that did not expire. */
    count(userId: string): number {
      const rows = db.prepare("SELECT expiresAt FROM session WHERE userId = ? AND viaLink = 1").all(userId) as { expiresAt: string | number }[];
      return rows.filter((row) => new Date(row.expiresAt).getTime() > Date.now()).length;
    },

    isActive(sessionId: string): boolean {
      const row = db.prepare("SELECT expiresAt FROM session WHERE id = ?").get(sessionId) as { expiresAt: string | number } | undefined;
      return row !== undefined && new Date(row.expiresAt).getTime() > Date.now();
    },

    end(sessionId: string): void {
      ended(db.prepare("DELETE FROM session WHERE id = ? AND viaLink = 1 RETURNING id").all(sessionId));
    },

    /** Ends the link sessions of one user, or of all users. */
    endAll(userId?: string): void {
      ended(userId === undefined
        ? db.prepare("DELETE FROM session WHERE viaLink = 1 RETURNING id").all()
        : db.prepare("DELETE FROM session WHERE viaLink = 1 AND userId = ? RETURNING id").all(userId));
    },
  };
}
